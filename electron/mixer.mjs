// Joins a playlist into one continuous audio file, overlapping each pair by a
// few seconds so nothing ever drops to silence between tracks.
//
// Everything downstream — analysis, preview playback, scrubbing, export — keeps
// working on a single file, so the playlist costs nothing anywhere else.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Same sample format for every input, or acrossfade refuses to join them. */
const FORMAT = 'aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo';

function keyFor(tracks, crossfade) {
  const parts = tracks.map(t => {
    const { mtimeMs, size } = fs.statSync(t.path);
    return `${t.path}|${mtimeMs}|${size}`;
  });
  return createHash('sha1').update(`${parts.join('||')}|${crossfade}|v1`).digest('hex');
}

function buildFilter(count, crossfade) {
  const lines = [];
  for (let i = 0; i < count; i++) lines.push(`[${i}:a]${FORMAT}[a${i}]`);

  if (crossfade <= 0) {
    lines.push(`${Array.from({ length: count }, (_, i) => `[a${i}]`).join('')}concat=n=${count}:v=0:a=1[mix]`);
    return lines.join(';');
  }

  // Fold the tracks together two at a time: ((1×2)×3)×4…
  let previous = 'a0';
  for (let i = 1; i < count; i++) {
    const out = i === count - 1 ? 'mix' : `m${i}`;
    // tri keeps constant power close enough for music and never dips.
    lines.push(`[${previous}][a${i}]acrossfade=d=${crossfade}:c1=tri:c2=tri[${out}]`);
    previous = out;
  }
  return lines.join(';');
}

/**
 * @returns {Promise<{path: string, mixed: boolean}>} the file to analyse and play
 */
export async function mix({ ffmpegPath, tracks, crossfade, cacheDir, onProgress, expected }) {
  if (tracks.length === 0) throw new Error('Nenhuma faixa na lista.');
  if (tracks.length === 1) return { path: tracks[0].path, mixed: false };

  fs.mkdirSync(cacheDir, { recursive: true });
  const output = path.join(cacheDir, `${keyFor(tracks, crossfade)}.flac`);
  if (fs.existsSync(output) && fs.statSync(output).size > 0) {
    return { path: output, mixed: true };
  }

  const args = ['-hide_banner', '-nostdin', '-y'];
  for (const track of tracks) args.push('-i', track.path);
  args.push(
    '-filter_complex',
    buildFilter(tracks.length, crossfade),
    '-map',
    '[mix]',
    // Lossless: the sources are already lossy, and the export re-encodes once
    // more. A second lossy generation here would be audible on quiet passages.
    '-c:a',
    'flac',
    '-compression_level',
    '5',
    output,
  );

  const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const log = [];

  proc.stderr.on('data', chunk => {
    const text = String(chunk);
    log.push(text);
    if (log.length > 40) log.shift();

    const at = /time=(\d+):(\d+):(\d+\.\d+)/.exec(text);
    if (at && expected > 0 && onProgress) {
      const seconds = +at[1] * 3600 + +at[2] * 60 + +at[3];
      onProgress(Math.min(0.999, seconds / expected));
    }
  });

  const code = await new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', resolve);
  });

  if (code !== 0) {
    // A partial file would be served as if it were a finished mix.
    fs.rmSync(output, { force: true });
    throw new Error(`Não foi possível juntar as faixas.\n${log.join('').trim()}`);
  }

  onProgress?.(1);
  return { path: output, mixed: true };
}
