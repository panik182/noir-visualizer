// End-to-end check of the two parts that have no UI: analysis and encoding.
//   node scripts/selfcheck.mjs <audio> [ffmpeg]
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BINS, STRIDE, analyze } from '../electron/analyze.mjs';
import * as exporter from '../electron/exporter.mjs';
import { LOUDNESS, measureLoudness } from '../electron/exporter.mjs';
import { probe, probeDuration } from '../electron/ffmpeg.mjs';
import { mix } from '../electron/mixer.mjs';
import { extractCover, readTags } from '../electron/tags.mjs';

const audio = process.argv[2];
if (!audio || !fs.existsSync(audio)) {
  console.error('uso: node scripts/selfcheck.mjs <arquivo de áudio> [caminho do ffmpeg]');
  process.exit(1);
}

const info = await probe(process.argv[3], Boolean(process.argv[3]));
if (!info) throw new Error('ffmpeg não encontrado');
console.log(`ffmpeg: ${info.path}\n`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noir-'));
const fps = 30;

/* ---------------------------------------------------------------- análise */

console.time('análise');
const a = await analyze({
  ffmpegPath: info.path,
  file: audio,
  fps,
  cacheDir: tmp,
  onProgress: r => process.stdout.write(`\r  ${Math.round(r * 100)}%   `),
});
process.stdout.write('\r');
console.timeEnd('análise');

console.log(`  ${a.frames} quadros · ${a.duration.toFixed(1)}s · ${a.data.length} bytes`);
console.assert(a.frames > 0, 'nenhum quadro analisado');
console.assert(a.data.length === a.frames * STRIDE, 'tamanho do buffer não bate com os quadros');
console.assert(
  Math.abs(a.frames / fps - a.duration) < 2,
  `quadros (${a.frames}) não batem com a duração (${a.duration.toFixed(1)}s)`,
);

// Real music must move: some frames loud, some quiet, and never all-zero.
let loud = 0;
let peak = 0;
for (let f = 0; f < a.frames; f++) {
  let sum = 0;
  for (let b = 0; b < BINS; b++) {
    const v = a.data[f * STRIDE + b];
    sum += v;
    if (v > peak) peak = v;
  }
  if (sum / BINS > 40) loud++;
}
console.log(`  pico ${peak}/255 · ${Math.round((loud / a.frames) * 100)}% dos quadros com energia`);
console.assert(peak > 120, 'espectro fraco demais — a decodificação provavelmente falhou');
console.assert(loud > a.frames * 0.2, 'quase nenhum quadro com energia');

// The bass bands must be independent of one another. With a single 2048-point
// window most of them landed on the same raw FFT bin and held identical values,
// so a kick swelled the whole ring instead of pushing out a couple of lobes.
const LOW_BANDS = 26;
let twins = 0;
let loudFrames = 0;
for (let f = 0; f < a.frames; f++) {
  const base = f * STRIDE;
  let sum = 0;
  for (let b = 0; b < LOW_BANDS; b++) sum += a.data[base + b];
  if (sum / LOW_BANDS < 25) continue;
  for (let b = 1; b < LOW_BANDS; b++) if (a.data[base + b] === a.data[base + b - 1]) twins++;
  loudFrames++;
}
const perFrame = loudFrames > 0 ? twins / loudFrames : 0;
console.log(`  bandas graves vizinhas idênticas: ${perFrame.toFixed(1)} de ${LOW_BANDS - 1}`);
console.assert(
  loudFrames === 0 || perFrame < 5,
  'as bandas graves estão colapsando umas nas outras — o grave vai mover o anel em bloco',
);

// Second run must come from cache, so it is much faster.
console.time('cache');
await analyze({ ffmpegPath: info.path, file: audio, fps, cacheDir: tmp });
console.timeEnd('cache');

/* --------------------------------------------------------------- mixagem */

// Two copies of the same track, joined. The overlap must be played once, not
// twice: that is the difference between a crossfade and a concatenation.
const single = await probeDuration(info.path, audio);
const tracks = [{ path: audio }, { path: audio }];

for (const crossfade of [0, 4]) {
  console.time(`mix crossfade ${crossfade}s`);
  const joined = await mix({
    ffmpegPath: info.path,
    tracks,
    crossfade,
    cacheDir: tmp,
    expected: single * 2 - crossfade,
  });
  console.timeEnd(`mix crossfade ${crossfade}s`);

  const got = await probeDuration(info.path, joined.path);
  const want = single * 2 - crossfade;
  console.log(`  ${crossfade}s: esperado ${want.toFixed(2)}s, saiu ${got.toFixed(2)}s`);
  console.assert(
    Math.abs(got - want) < 0.35,
    `duração da mixagem com ${crossfade}s de crossfade fora do esperado`,
  );
}

// One track alone must not be re-encoded at all.
const alone = await mix({ ffmpegPath: info.path, tracks: [{ path: audio }], crossfade: 4, cacheDir: tmp });
console.assert(alone.path === audio && !alone.mixed, 'uma faixa só não deveria ser remixada');
console.log('  uma faixa só: usada direto, sem remixar');

/* ------------------------------------------------------------ exportação */

const out = path.join(tmp, 'saida.mp4');
const W = 320;
const H = 180;
const seconds = 2;

console.time('export');
await exporter.start({
  ffmpegPath: info.path,
  output: out,
  width: W,
  height: H,
  fps,
  audioPath: audio,
  startTime: 0,
  duration: seconds,
  crf: 23,
  preset: 'veryfast',
});

const frame = new Uint8Array(W * H * 4);
for (let i = 0; i < fps * seconds; i++) {
  // A ramp per frame, so a stuck encoder would show up as a constant file size.
  frame.fill(0);
  for (let p = 0; p < W * H; p++) {
    frame[p * 4] = (i * 4) % 256;
    frame[p * 4 + 1] = (p % W) & 255;
    frame[p * 4 + 3] = 255;
  }
  await exporter.frame(frame);
}
const result = await exporter.finish();
console.timeEnd('export');

const size = fs.statSync(result.output).size;
console.log(`  ${result.output} · ${(size / 1024).toFixed(0)} KB`);
console.assert(size > 5000, 'MP4 pequeno demais para conter vídeo');

// Ask ffmpeg what it actually produced.
const check = await new Promise(resolve => {
  execFile(info.path, ['-hide_banner', '-i', out], (_e, _o, stderr) => resolve(stderr));
});
console.log(
  check
    .split('\n')
    .filter(l => /Stream|Duration/.test(l))
    .map(l => `  ${l.trim()}`)
    .join('\n'),
);
console.assert(/h264/.test(check), 'sem stream H.264 no arquivo');
console.assert(/aac/.test(check), 'sem stream AAC no arquivo');

/* --------------------------------------------------- áudio: taxa e fades */

// Same cut, at 320 kbps with a fade at each end. The ends must come out much
// quieter than the middle — a filter that is built but never applied would
// leave all three the same.
const faded = path.join(tmp, 'fade.mp4');
const cut = 6;
await exporter.start({
  ffmpegPath: info.path,
  output: faded,
  width: W,
  height: H,
  fps,
  audioPath: audio,
  startTime: Math.min(10, Math.max(0, single - cut - 1)),
  duration: cut,
  crf: 30,
  preset: 'veryfast',
  audioBitrate: 320,
  fadeIn: 2,
  fadeOut: 2,
});
for (let i = 0; i < fps * cut; i++) await exporter.frame(frame);
await exporter.finish();

const loudness = (from, length) =>
  new Promise(resolve => {
    execFile(
      info.path,
      ['-hide_banner', '-nostdin', '-ss', String(from), '-t', String(length), '-i', faded, '-af', 'volumedetect', '-f', 'null', '-'],
      (_e, _o, stderr) => resolve(Number(/mean_volume: (-?[\d.]+) dB/.exec(stderr)?.[1] ?? Number.NaN)),
    );
  });
const head = await loudness(0, 0.25);
const middle = await loudness(cut / 2 - 0.5, 1);
const tail = await loudness(cut - 0.3, 0.25);
console.log(`  fades: começo ${head.toFixed(1)} dB · meio ${middle.toFixed(1)} dB · fim ${tail.toFixed(1)} dB`);
console.assert(middle - head > 10, 'o fade de entrada não abaixou o começo');
console.assert(middle - tail > 10, 'o fade de saída não abaixou o fim');

const rate = await new Promise(resolve => {
  execFile(info.path, ['-hide_banner', '-i', faded], (_e, _o, stderr) =>
    resolve(Number(/Audio: aac.*?(\d+) kb\/s/.exec(stderr)?.[1] ?? 0)),
  );
});
console.log(`  áudio a ${rate} kb/s`);
console.assert(rate > 256, 'a taxa de 320 kbps não chegou ao arquivo');

/* ------------------------------------------- áudio: volume do YouTube */

// Two-pass loudness: the file has to land near -14 LUFS whatever the source
// level was. Measured on the output, with the same filter, independently.
const louder = path.join(tmp, 'loud.mp4');
const loudCut = 10;
const { loudness: before } = await exporter.start({
  ffmpegPath: info.path,
  output: louder,
  width: W,
  height: H,
  fps,
  audioPath: audio,
  startTime: 0,
  duration: loudCut,
  crf: 30,
  preset: 'veryfast',
  normalize: true,
});
for (let i = 0; i < fps * loudCut; i++) await exporter.frame(frame);
await exporter.finish();
const after = await measureLoudness({ ffmpegPath: info.path, audioPath: louder, duration: loudCut });
const lufs = Number(after?.input_i);
console.log(`  volume: entrada ${before?.toFixed(1)} LUFS → saída ${lufs.toFixed(1)} LUFS (alvo ${LOUDNESS.I})`);
console.assert(Math.abs(lufs - LOUDNESS.I) < 1.5, 'a normalização não levou o volume para perto do alvo');

/* ------------------------------------------------------- tags e capa */

// A copy of the input with tags (escaped characters included) and the app
// icon as embedded cover. Needs an MP3 encoder; a build without one skips.
const tagged = path.join(tmp, 'tagged.mp3');
const made = await new Promise(resolve => {
  execFile(
    info.path,
    [
      '-hide_banner', '-loglevel', 'error', '-y', '-t', '3', '-i', audio,
      '-i', path.resolve('build/icons/icon-256.png'),
      '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-c:v', 'png',
      '-id3v2_version', '3', '-disposition:v', 'attached_pic',
      '-metadata', 'title=Noite; parte 2', '-metadata', 'artist=Banda = Nome',
      tagged,
    ],
    err => resolve(!err),
  );
});
if (made) {
  const tags = await readTags(info.path, tagged);
  console.log(`  tags: ${tags.artist} — ${tags.title}`);
  console.assert(tags.artist === 'Banda = Nome' && tags.title === 'Noite; parte 2', 'tags lidas erradas');
  const cover = await extractCover(info.path, tagged, path.join(tmp, 'capas'));
  console.log(`  capa: ${cover ? path.basename(cover) : 'nenhuma'}`);
  console.assert(cover && fs.statSync(cover).size > 1000, 'a capa embutida não saiu');
  const none = await extractCover(info.path, audio, path.join(tmp, 'capas'));
  console.assert(none === null, 'inventou capa num arquivo que não tem');
} else {
  console.log('  tags e capa: pulado (este ffmpeg não grava MP3)');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('\nOK');
