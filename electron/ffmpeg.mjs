import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Where to look: the given binary, the one shipped with the app, then PATH. With `only`, the given binary is
 * the only candidate — otherwise picking a bad file would silently succeed on
 * whatever ffmpeg happens to be on PATH.
 */
function candidates(saved, only) {
  if (only) return saved ? [saved] : [];
  const list = saved ? [saved] : [];
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  // Only Electron sets resourcesPath; under plain Node (selfcheck) it is absent.
  if (process.resourcesPath) list.push(path.join(process.resourcesPath, 'ffmpeg', exe));
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir) list.push(path.join(dir, exe));
  }
  return list;
}

function run(bin, args) {
  return new Promise(resolve => {
    execFile(bin, args, { timeout: 30_000, maxBuffer: 8 << 20, windowsHide: true }, (err, stdout) => {
      resolve(err ? null : stdout);
    });
  });
}

/** Duration in seconds, read from ffmpeg's own report. 0 when unknown. */
export async function probeDuration(ffmpegPath, file) {
  const output = await new Promise(resolve => {
    // ffmpeg exits non-zero with no output file; the header is on stderr anyway.
    execFile(
      ffmpegPath,
      ['-hide_banner', '-nostdin', '-i', file],
      { timeout: 20000, maxBuffer: 4 << 20, windowsHide: true },
      (_err, _stdout, stderr) => resolve(stderr ?? ''),
    );
  });
  const at = /Duration:\s*(\d+):(\d+):(\d+\.\d+)/.exec(output);
  return at ? +at[1] * 3600 + +at[2] * 60 + +at[3] : 0;
}

/** The build lists NVENC on every machine; only a real encode tells if this one has it. */
const nvenc = new Map();
function nvencWorks(bin) {
  if (nvenc.has(bin)) return nvenc.get(bin);
  const args = ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=640x360:d=0.1'];
  args.push('-c:v', 'h264_nvenc', '-preset', 'p5', '-pix_fmt', 'yuv420p', '-f', 'null', '-');
  const works = run(bin, args).then(out => out !== null);
  nvenc.set(bin, works);
  return works;
}

/**
 * Returns info for the first binary that answers `-version`, or null.
 * Also lists the H.264 encoders that can be offered here and the AAC ones the
 * build has — a wrong one would otherwise only fail at export time.
 */
export async function probe(saved, only = false) {
  for (const bin of candidates(saved, only)) {
    if (!fs.existsSync(bin)) continue;

    const version = await run(bin, ['-version']);
    if (!version) continue;

    const encoders = (await run(bin, ['-hide_banner', '-encoders'])) ?? '';
    const has = name => new RegExp(`^\\s*\\S+\\s+${name}\\s`, 'm').test(encoders);

    // Intel and AMD go through WebCodecs: the exporter's arguments are NVENC's.
    const h264 = has('libx264') ? ['libx264'] : [];
    if (has('h264_nvenc') && (await nvencWorks(bin))) h264.push('h264_nvenc');

    return {
      path: bin,
      version: version.split('\n')[0].trim(),
      h264,
      aac: ['aac', 'libfdk_aac'].filter(has),
    };
  }
  return null;
}

// Self-check: `node electron/ffmpeg.mjs [caminho]`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // With an argument, probe only that binary — same as the file picker does.
  const info = await probe(process.argv[2], Boolean(process.argv[2]));
  console.log(info ?? 'nenhum ffmpeg encontrado');
  if (info) {
    console.assert(info.h264.length > 0, 'build sem encoder H.264');
    console.assert(info.aac.length > 0, 'build sem encoder AAC');
  }
}
