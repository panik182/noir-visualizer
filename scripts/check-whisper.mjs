// End-to-end check of automatic lyric timing with a real whisper.cpp:
//   node scripts/check-whisper.mjs <whisper-cli> <ggml-model.bin> <samples/jfk.wav> [ffmpeg]
//
// The speech sample whisper.cpp ships is laid 4 s into a music-like bed (low
// sine and noise), transcribed through the same code the app runs, and the
// three lines of it aligned. Each line has to start within half a second of
// where the voice really starts — measured on the sample itself.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probe } from '../electron/ffmpeg.mjs';
import { dtwPreset, transcribe } from '../electron/whisper.mjs';
import { alignLyrics, makeLine } from '../src/lyrics.ts';

const [cli, model, sample, ff] = process.argv.slice(2);
if (!cli || !model || !sample) {
  console.error('uso: node scripts/check-whisper.mjs <whisper-cli> <modelo.bin> <samples/jfk.wav> [ffmpeg]');
  process.exit(1);
}
const info = await probe(ff, Boolean(ff));
if (!info) throw new Error('ffmpeg não encontrado');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noir-whisper-'));
const song = path.join(tmp, 'song.wav');
const DELAY = 4;
const run = args =>
  new Promise((resolve, reject) =>
    execFile(info.path, args, { maxBuffer: 8 << 20 }, (err, _o, stderr) => (err ? reject(err) : resolve(String(stderr)))),
  );

await run([
  '-hide_banner', '-y',
  '-f', 'lavfi', '-i', 'anoisesrc=d=20:a=0.02',
  '-f', 'lavfi', '-i', 'sine=frequency=55:duration=20',
  '-i', sample,
  '-filter_complex', `[2]adelay=${DELAY * 1000}|${DELAY * 1000},apad=whole_dur=20[v];[0][1][v]amix=inputs=3:normalize=0,aformat=channel_layouts=stereo`,
  '-ar', '44100', song,
]);

// Where the voice really starts each line, from the sample's own pauses:
// 0.33 s (after the lead-in), 3.29 s ("ask not", after a pause with a breath
// at 2.86 s in it) and 8.19 s ("ask what you can do", the last pause).
const report = await run(['-hide_banner', '-nostats', '-i', sample, '-af', 'silencedetect=n=-30dB:d=0.2', '-f', 'null', '-']);
const ends = [...report.matchAll(/silence_end: ([\d.]+)/g)].map(m => Number(m[1]) + DELAY);

console.log(`modelo ${path.basename(model)} · DTW ${dtwPreset(model) ?? 'não'}`);
const t0 = Date.now();
const words = await transcribe({
  ffmpegPath: info.path,
  whisperPath: cli,
  modelPath: model,
  audioPath: song,
  start: 2,
  end: 20,
  language: 'en',
});
console.log(`  ${words.length} palavras em ${Date.now() - t0} ms`);

const lines = [
  'And so, my fellow Americans,',
  'ask not what your country can do for you,',
  'ask what you can do for your country.',
].map(t => makeLine(t));
const { lines: timed, found } = alignLyrics(lines, words);
const want = [ends[0], ends[2], ends[ends.length - 1]];
timed.forEach((l, i) => console.log(`  ${l.start.toFixed(2)}s (voz em ${want[i]?.toFixed(2)}s)  ${l.text}`));

console.assert(found === 3, `só ${found} de 3 versos achados na voz`);
timed.forEach((l, i) => {
  console.assert(Math.abs(l.start - want[i]) < 0.5, `verso ${i + 1} a ${(l.start - want[i]).toFixed(2)} s da voz`);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log('\nOK');
