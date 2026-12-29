// Frame-by-frame MP4 export. The renderer draws one frame, hands over the raw
// RGBA bytes, and waits for this to accept them — so ffmpeg's own pace is the
// backpressure and no queue of frames ever builds up in memory.
import { execFile, spawn } from 'node:child_process';

let current = null;
/** Why the last run died — so the next call can say more than "not running". */
let lastError = null;

export function isRunning() {
  return current !== null;
}

/** AAC rates the export offers; anything else falls back to the default. */
export const AUDIO_BITRATES = [128, 192, 256, 320];

/** Seconds of fade, as a number ffmpeg can take: finite, not negative, not past the cut. */
function seconds(value, limit) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, Math.max(0, limit));
}

/** Where YouTube and Spotify playback normalisation converge, with headroom for the AAC encode. */
export const LOUDNESS = { I: -14, TP: -1, LRA: 11 };

/**
 * First pass of a two-pass loudness normalisation: measures the cut as it will
 * be exported. One-pass loudnorm guesses as it goes and routinely lands a full
 * LU off; with the measurement it applies one known gain to the whole cut.
 * Resolves null when there is nothing to measure (silence, unreadable output).
 */
export function measureLoudness({ ffmpegPath, audioPath, startTime = 0, duration }) {
  const args = ['-hide_banner', '-nostdin', '-ss', String(startTime)];
  if (Number(duration) > 0) args.push('-t', String(duration));
  args.push(
    '-i', audioPath, '-vn',
    '-af', `loudnorm=I=${LOUDNESS.I}:TP=${LOUDNESS.TP}:LRA=${LOUDNESS.LRA}:print_format=json`,
    '-f', 'null', '-',
  );
  return new Promise(resolve => {
    execFile(ffmpegPath, args, { maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (_err, _out, stderr) => {
      const text = String(stderr);
      const at = text.lastIndexOf('{');
      const end = text.lastIndexOf('}');
      if (at < 0 || end < at) return resolve(null);
      try {
        const m = JSON.parse(text.slice(at, end + 1));
        const values = ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset'].map(k =>
          Number(m[k]),
        );
        // Digital silence measures as -inf: there is no gain that fixes that.
        resolve(values.every(Number.isFinite) ? m : null);
      } catch {
        resolve(null);
      }
    });
  });
}

/** Second pass: the measured values in, one linear gain out, resampled back from loudnorm's 192 kHz. */
export function loudnessFilter(measured) {
  if (!measured) return '';
  const { I, TP, LRA } = LOUDNESS;
  return (
    `loudnorm=I=${I}:TP=${TP}:LRA=${LRA}` +
    `:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}` +
    `:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}` +
    `:offset=${measured.target_offset}:linear=true,aresample=48000`
  );
}

/**
 * The audio filter for the fades at the ends of the cut. The input is seeked
 * with -ss before -i, so its timestamps restart at zero and the fade-out is
 * placed from the cut's own length.
 */
export function audioFades(duration, fadeIn, fadeOut) {
  const length = Number(duration) > 0 ? Number(duration) : 0;
  const fin = seconds(fadeIn, length);
  const fout = seconds(fadeOut, length);
  const parts = [];
  if (fin > 0) parts.push(`afade=t=in:st=0:d=${fin.toFixed(3)}`);
  if (fout > 0) parts.push(`afade=t=out:st=${Math.max(0, length - fout).toFixed(3)}:d=${fout.toFixed(3)}`);
  return parts.join(',');
}

export async function start({
  ffmpegPath,
  output,
  width,
  height,
  fps,
  audioPath,
  startTime = 0,
  duration,
  crf = 18,
  preset = 'medium',
  encoder = 'libx264',
  audioBitrate = 192,
  fadeIn = 0,
  fadeOut = 0,
  normalize = false,
}) {
  if (current) throw new Error('Já existe uma exportação em andamento.');

  // Measured before ffmpeg starts taking frames, so the renderer is not left
  // pushing into a pipe nobody reads yet.
  const measured =
    audioPath && normalize ? await measureLoudness({ ffmpegPath, audioPath, startTime, duration }) : null;
  if (current) throw new Error('Já existe uma exportação em andamento.');

  // The renderer either hands over raw pixels for ffmpeg to encode, or encodes
  // on the GPU itself and hands over finished H.264. In the second case there
  // is nothing left to do here but mux, so the stream is copied as it arrives.
  const piped = encoder === 'webcodecs';

  const args = ['-y', '-hide_banner', '-nostdin'];

  if (piped) {
    args.push('-f', 'h264', '-framerate', String(fps), '-i', 'pipe:0');
  } else {
    args.push(
      '-f', 'rawvideo', '-pixel_format', 'rgba',
      '-video_size', `${width}x${height}`, '-framerate', String(fps),
      '-i', 'pipe:0',
    );
  }

  if (audioPath) {
    args.push('-ss', String(startTime), '-t', String(duration), '-i', audioPath);
  }

  if (piped) {
    args.push('-c:v', 'copy');
  } else {
    args.push('-c:v', encoder);
    if (encoder === 'libx264') {
      args.push('-preset', preset, '-crf', String(crf), '-profile:v', 'high');
    } else {
      // Hardware encoders take a quality target instead of CRF.
      args.push('-preset', 'p5', '-rc', 'vbr', '-cq', String(crf), '-b:v', '0');
    }
    args.push('-pix_fmt', 'yuv420p');
  }
  args.push('-movflags', '+faststart');

  if (audioPath) {
    const rate = AUDIO_BITRATES.includes(Number(audioBitrate)) ? Number(audioBitrate) : 192;
    // Loudness first, then the fades, so the fades shape the level that ships.
    const filters = [loudnessFilter(measured), audioFades(duration, fadeIn, fadeOut)].filter(Boolean);
    if (filters.length) args.push('-af', filters.join(','));
    args.push('-c:a', 'aac', '-b:a', `${rate}k`, '-map', '0:v:0', '-map', '1:a:0');
    // -shortest cannot be used on the piped path: the raw h264 demuxer hands
    // over packets with no timestamps, so ffmpeg reads the video as having no
    // duration and drops the audio entirely — exit code 0, file plays, silent.
    // The audio input is already bounded by -t, so nothing needs trimming.
    if (!piped) args.push('-shortest');
  }
  args.push(output);

  lastError = null;
  const proc = spawn(ffmpegPath, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  const log = [];

  proc.stderr.on('data', d => {
    log.push(String(d));
    if (log.length > 40) log.shift();
  });

  const done = new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', code => {
      const state = current;
      current = null;
      if (state?.cancelled) return resolve({ cancelled: true });
      if (code !== 0) {
        lastError = `ffmpeg terminou com código ${code}\n${log.join('').trim()}`;
        return reject(new Error(lastError));
      }
      resolve({ cancelled: false, output });
    });
  });

  // An early ffmpeg failure closes stdin; without this the next write throws EPIPE.
  proc.stdin.on('error', () => {});

  // Nothing awaits `done` until finish(); swallow here so an early ffmpeg
  // failure surfaces through frame()/finish() instead of as a crash.
  done.catch(() => {});

  current = { proc, done, cancelled: false };
  return { output, args, loudness: measured ? Number(measured.input_i) : null };
}

export function frame(bytes) {
  if (!current) {
    throw new Error(lastError ?? 'Nenhuma exportação em andamento.');
  }
  if (current.cancelled) return Promise.resolve(false);

  // Wrap the incoming bytes instead of copying them: Buffer.from(TypedArray)
  // duplicates 8 MB per frame, Buffer.from(buffer, offset, length) does not.
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  return new Promise((resolve, reject) => {
    const ok = current.proc.stdin.write(view, err => (err ? reject(err) : undefined));
    if (ok) resolve(true);
    else current.proc.stdin.once('drain', () => resolve(true));
  });
}

export async function finish() {
  if (!current) throw new Error(lastError ?? 'Nenhuma exportação em andamento.');
  const { proc, done } = current;
  proc.stdin.end();
  return done;
}

export async function cancel() {
  if (!current) return { cancelled: true };
  current.cancelled = true;
  const { proc, done } = current;
  proc.stdin.destroy();
  proc.kill('SIGKILL');
  return done.catch(() => ({ cancelled: true }));
}
