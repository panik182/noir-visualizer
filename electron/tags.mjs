// What an audio file says about itself: artist and title tags, and the cover
// art embedded in it. Both come out of the local ffmpeg — nothing is fetched.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** ffmetadata escapes =, ;, #, \ and newlines with a backslash. */
const unescape = value => value.replace(/\\(.)/g, '$1').trim();

/**
 * Artist and title from the file's tags, or empty strings. The first value of
 * each wins: the global block comes before any per-stream ones.
 */
export function readTags(ffmpegPath, file) {
  return new Promise(resolve => {
    execFile(
      ffmpegPath,
      ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', file, '-f', 'ffmetadata', '-'],
      { timeout: 20000, maxBuffer: 4 << 20, windowsHide: true },
      (_err, stdout) => {
        const tags = { artist: '', title: '' };
        for (const line of String(stdout ?? '').split('\n')) {
          const m = /^([a-z_]+)=(.*)$/i.exec(line);
          if (!m) continue;
          const key = m[1].toLowerCase();
          if ((key === 'artist' || key === 'title') && !tags[key]) tags[key] = unescape(m[2]);
        }
        resolve(tags);
      },
    );
  });
}

/**
 * The embedded cover, written once as a PNG into the cache and reused. Null
 * when the file has none. Keyed by path, size and date, so a retagged file
 * gets its new cover.
 */
export async function extractCover(ffmpegPath, file, cacheDir) {
  const { mtimeMs, size } = fs.statSync(file);
  const key = createHash('sha1').update(`${file}|${mtimeMs}|${size}|cover-1`).digest('hex');
  const output = path.join(cacheDir, `${key}.png`);
  if (fs.existsSync(output) && fs.statSync(output).size > 0) return output;

  fs.mkdirSync(cacheDir, { recursive: true });
  const ok = await new Promise(resolve => {
    execFile(
      ffmpegPath,
      // The cover is a video stream of a single frame (attached_pic).
      ['-hide_banner', '-nostdin', '-y', '-i', file, '-an', '-map', '0:v:0', '-frames:v', '1', output],
      { timeout: 20000, windowsHide: true },
      err => resolve(!err),
    );
  });
  if (ok && fs.existsSync(output) && fs.statSync(output).size > 0) return output;
  fs.rmSync(output, { force: true });
  return null;
}
