// Decodes audio to PCM through ffmpeg and turns it into a compact per-frame
// analysis. The PCM never lands in memory as a whole: ffmpeg streams it, and
// only one FFT window (2048 samples) is kept alive at a time. A 2h track ends
// up as a few tens of MB of Uint8 instead of ~2.5 GB of float PCM.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import fft from 'fourier-transform';

export const SAMPLE_RATE = 44100;
export const WAVE_POINTS = 64;

/**
 * Layout of one frame's spectrum, chosen so bass moves single lobes.
 *
 * The low end is kept as RAW LINEAR FFT BINS, not folded into log bands. At
 * 8192 points each bin is 5.38 Hz wide, so bins 3..25 (16-135 Hz) give one
 * independent number per bar — which is what lets a single lobe spike while its
 * neighbours stay tight. Log bands smear that range together no matter how fine
 * the window is.
 *
 * Above 1.2 kHz nothing in this style is bass-driven any more, so the rest is
 * folded into log bands to keep treble usable without storing 3000 bins.
 */
export const LINEAR_BINS = 225; // 0..224 -> 0 .. 1206 Hz
export const HIGH_BANDS = 31; // 1206 Hz .. 16 kHz, logarithmic
export const BINS = LINEAR_BINS + HIGH_BANDS;
export const STRIDE = BINS + WAVE_POINTS;

/** Slices the two reading modes take out of a frame. */
export const BASS_FROM = 3;
export const BASS_TO = 26; // exclusive: bins 3..25, 16-135 Hz
export const WIDE_FROM = 0;
export const WIDE_TO = LINEAR_BINS; // 0 .. 1206 Hz

/**
 * A long window for the linear low end and a short one for the log highs.
 * 8192 alone would make the treble sluggish; 2048 alone cannot separate two
 * bass notes a tone apart.
 */
export const FFT_LOW = 8192;
export const FFT_HIGH = 2048;

const HIGH_START_HZ = (SAMPLE_RATE / FFT_LOW) * LINEAR_BINS;
const MAX_HZ = 16000;

// Wider dynamic range than a meter would use: the expansion curve applied at
// draw time needs headroom underneath the peaks to push the quiet parts down.
const MIN_DB = -100;
const MAX_DB = 0;

/**
 * Blackman rather than Hann. Its sidelobes are far lower, so a loud bass note
 * leaks much less energy into the bins beside it — and neighbouring bins
 * staying independent is the entire point of the linear low end.
 */
function blackman(size) {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const x = (2 * Math.PI * i) / (size - 1);
    w[i] = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x);
  }
  return w;
}

function hannWindow(size) {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
  return w;
}

const windowLow = blackman(FFT_LOW);
const windowHigh = hannWindow(FFT_HIGH);

/** Log edges for the bands above the linear region. */
const highEdges = (() => {
  const hzPerBin = SAMPLE_RATE / FFT_HIGH;
  const half = FFT_HIGH / 2;
  const out = new Int32Array(HIGH_BANDS + 1);
  for (let i = 0; i <= HIGH_BANDS; i++) {
    const hz = HIGH_START_HZ * (MAX_HZ / HIGH_START_HZ) ** (i / HIGH_BANDS);
    out[i] = Math.min(half - 1, Math.max(1, Math.round(hz / hzPerBin)));
  }
  return out;
})();

function cacheKey(file, fps) {
  const { mtimeMs, size } = fs.statSync(file);
  return createHash('sha1')
    .update(`${file}|${mtimeMs}|${size}|${fps}|${BINS}|${WAVE_POINTS}|${FFT_LOW}|${FFT_HIGH}|linear-5`)
    .digest('hex');
}

/**
 * One reference level per reading mode: the mean of the loudest 5% of frame
 * peaks across the whole track.
 *
 * Deliberately NOT per band. Normalising each band against itself makes every
 * band reach the top equally often, which is exactly what flattens the contrast
 * between neighbours — the previous version did that and the ring went back to
 * moving as one. A single reference keeps the real relationship between bins
 * and lets the curve at draw time decide what survives.
 */
function referenceLevel(data, frames, from, to) {
  const peaks = new Uint8Array(frames);
  for (let f = 0; f < frames; f++) {
    const base = f * STRIDE;
    let peak = 0;
    for (let b = from; b < to; b++) if (data[base + b] > peak) peak = data[base + b];
    peaks[f] = peak;
  }

  const histogram = new Uint32Array(256);
  for (let f = 0; f < frames; f++) histogram[peaks[f]]++;

  const wanted = Math.max(1, Math.round(frames * 0.05));
  let sum = 0;
  let seen = 0;
  for (let v = 255; v >= 0 && seen < wanted; v--) {
    const take = Math.min(histogram[v], wanted - seen);
    sum += v * take;
    seen += take;
  }
  return seen > 0 ? Math.max(1, sum / seen) : 255;
}

/**
 * @param {object} o
 * @param {string} o.ffmpegPath
 * @param {string} o.file       audio (or video) file to analyse
 * @param {number} o.fps        analysis rate — must match the export fps
 * @param {string} o.cacheDir
 * @param {(ratio:number)=>void} [o.onProgress]
 */
export async function analyze({ ffmpegPath, file, fps, cacheDir, onProgress }) {
  const key = cacheKey(file, fps);
  const bin = path.join(cacheDir, `${key}.bin`);
  const meta = path.join(cacheDir, `${key}.json`);

  if (fs.existsSync(bin) && fs.existsSync(meta)) {
    const info = JSON.parse(fs.readFileSync(meta, 'utf8'));
    return { ...info, data: fs.readFileSync(bin) };
  }

  const proc = spawn(
    ffmpegPath,
    // biome-ignore format: one ffmpeg flag per pair reads better inline
    [
      '-hide_banner', '-nostdin',
      '-i', file,
      '-vn',
      '-f', 'f32le', '-acodec', 'pcm_f32le',
      '-ac', '1', '-ar', String(SAMPLE_RATE),
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );

  const hop = Math.round(SAMPLE_RATE / fps);
  // One ring per window size, both fed the same samples.
  const ringLow = new Float32Array(FFT_LOW);
  const ringHigh = new Float32Array(FFT_HIGH);
  const winLow = new Float32Array(FFT_LOW);
  const winHigh = new Float32Array(FFT_HIGH);
  const hopBuf = new Float32Array(hop);

  let lowPos = 0; // next write position in each ring
  let highPos = 0;
  let sinceHop = 0;
  let leftover = Buffer.alloc(0);
  let duration = 0;

  /** @type {Uint8Array[]} */
  const chunks = [];
  let out = new Uint8Array(STRIDE * fps * 60); // grows as needed
  let frames = 0;

  function pushFrame() {
    if ((frames + 1) * STRIDE > out.length) {
      chunks.push(out.subarray(0, frames * STRIDE));
      out = new Uint8Array(STRIDE * fps * 60);
      frames = 0;
    }
    const base = frames * STRIDE;

    // Each ring holds the newest samples for its size; unroll oldest-first.
    for (let i = 0; i < FFT_LOW; i++) {
      winLow[i] = ringLow[(lowPos + i) % FFT_LOW] * windowLow[i];
    }
    for (let i = 0; i < FFT_HIGH; i++) {
      winHigh[i] = ringHigh[(highPos + i) % FFT_HIGH] * windowHigh[i];
    }
    const magLow = fft(winLow);
    const magHigh = fft(winHigh);

    const store = (at, magnitude) => {
      const db = 20 * Math.log10(magnitude + 1e-9);
      const v = (db - MIN_DB) / (MAX_DB - MIN_DB);
      out[at] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255) | 0;
    };

    // Low end: one stored value per raw FFT bin, untouched.
    for (let b = 0; b < LINEAR_BINS; b++) store(base + b, magLow[b]);

    // High end: folded into log bands, peak of each.
    for (let b = 0; b < HIGH_BANDS; b++) {
      let peak = 0;
      for (let i = highEdges[b]; i <= highEdges[b + 1]; i++) {
        if (magHigh[i] > peak) peak = magHigh[i];
      }
      store(base + LINEAR_BINS + b, peak);
    }

    // Time domain, decimated to WAVE_POINTS, centred on 128.
    const step = hop / WAVE_POINTS;
    for (let p = 0; p < WAVE_POINTS; p++) {
      const s = hopBuf[Math.min(hop - 1, (p * step) | 0)];
      const v = (s * 0.5 + 0.5) * 255;
      out[base + BINS + p] = v <= 0 ? 0 : v >= 255 ? 255 : v | 0;
    }

    frames++;
  }

  proc.stderr.on('data', d => {
    const m = /Duration:\s*(\d+):(\d+):(\d+\.\d+)/.exec(String(d));
    if (m) duration = +m[1] * 3600 + +m[2] * 60 + +m[3];
  });

  proc.stdout.on('data', buf => {
    const data = leftover.length ? Buffer.concat([leftover, buf]) : buf;
    const count = data.length >> 2;

    for (let i = 0; i < count; i++) {
      const s = data.readFloatLE(i << 2);
      ringLow[lowPos] = s;
      lowPos = (lowPos + 1) % FFT_LOW;
      ringHigh[highPos] = s;
      highPos = (highPos + 1) % FFT_HIGH;
      hopBuf[sinceHop] = s;

      if (++sinceHop === hop) {
        sinceHop = 0;
        pushFrame();
        if (duration > 0 && onProgress) {
          const total = chunks.reduce((n, c) => n + c.length / STRIDE, 0) + frames;
          onProgress(Math.min(0.999, total / (duration * fps)));
        }
      }
    }

    leftover = data.subarray(count << 2);
  });

  const code = await new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', resolve);
  });

  if (code !== 0) throw new Error(`ffmpeg falhou ao decodificar o áudio (código ${code})`);

  chunks.push(out.subarray(0, frames * STRIDE));
  const data = Buffer.concat(chunks);
  const total = data.length / STRIDE;

  const info = {
    frames: total,
    fps,
    bins: BINS,
    wavePoints: WAVE_POINTS,
    linearBins: LINEAR_BINS,
    duration: duration || total / fps,
    // One reference per reading mode, used at draw time instead of per-band gain.
    reference: {
      bass: referenceLevel(data, total, BASS_FROM, BASS_TO),
      wide: referenceLevel(data, total, WIDE_FROM, WIDE_TO),
      full: referenceLevel(data, total, 0, BINS),
    },
  };

  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(bin, data);
  fs.writeFileSync(meta, JSON.stringify(info));
  onProgress?.(1);

  return { ...info, data };
}
