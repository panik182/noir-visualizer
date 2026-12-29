// Scrub-friendly copies of backdrop videos.
//
// Export seeks the backdrop once per frame. A normal delivery encode carries
// almost no keyframes — the clip measured here had exactly one, at the start —
// so every seek makes the decoder walk forward from the beginning. Measured on
// a 6 s 1080p clip: 64 ms per exported frame against 27 ms once every frame is
// a keyframe. The whole file decodes in 538 ms, so the cost was never decoding.
//
// The conversion runs once and is cached, the same bargain as the audio
// analysis: pay seconds on the first open, then nothing.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Past this the all-intra copy gets big enough that it is the worse trade. */
const MAX_SECONDS = 120;

const pending = new Map();

function keyFor(file) {
  const { mtimeMs, size } = fs.statSync(file);
  return createHash('sha1').update(`${file}|${mtimeMs}|${size}|intra1`).digest('hex');
}

/**
 * Returns a path to an all-intra copy of `file`, building it if needed.
 * Falls back to the original whenever that is the better answer — a clip too
 * long to be worth converting, or a conversion that failed.
 */
export async function videoProxy({ ffmpegPath, file, cacheDir, duration }) {
  if (!ffmpegPath || !file) return file;
  if (duration && duration > MAX_SECONDS) return file;

  let out;
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    out = path.join(cacheDir, `${keyFor(file)}.mp4`);
  } catch {
    return file;
  }

  if (fs.existsSync(out)) return out;
  const running = pending.get(out);
  if (running) return running;

  const job = new Promise(resolve => {
    const tmp = `${out}.part`;
    const proc = spawn(
      ffmpegPath,
      [
        '-y', '-hide_banner', '-nostdin', '-i', file,
        // Every frame a keyframe: -g 1 alone is not enough, the encoder still
        // takes scene cuts into account and can emit longer runs.
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16',
        '-g', '1', '-keyint_min', '1', '-sc_threshold', '0',
        '-pix_fmt', 'yuv420p', '-an',
        // The temp name ends in .part, so ffmpeg cannot infer the container
        // from it and refuses to start. Without this the whole thing fails
        // silently and everything just stays slow.
        '-f', 'mp4', tmp,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
    );

    const log = [];
    proc.stderr.on('data', d => {
      log.push(String(d));
      if (log.length > 20) log.shift();
    });

    proc.on('error', () => resolve(file));
    proc.on('close', code => {
      pending.delete(out);
      if (code !== 0) {
        console.error(`[proxy] ffmpeg saiu com ${code}: ${log.join('').trim()}`);
        fs.rmSync(tmp, { force: true });
        return resolve(file);
      }
      try {
        fs.renameSync(tmp, out);
        resolve(out);
      } catch {
        resolve(file);
      }
    });
  });

  pending.set(out, job);
  return job;
}
