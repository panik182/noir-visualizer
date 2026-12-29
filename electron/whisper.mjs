// Automatic lyric timing with a local whisper.cpp — never bundled:
// the user points at a `whisper-cli` they already have and a model file. The
// audio never leaves the machine.
//
// whisper.cpp is MIT licensed; nothing of it is linked or shipped here, it is
// only run as a separate program.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let running = null;

/** The options this whisper-cli knows, read from its --help; null if it is not one. */
function helpOf(exe) {
  return new Promise(resolve => {
    if (!exe || !fs.existsSync(exe)) return resolve(null);
    execFile(exe, ['--help'], { timeout: 10000, windowsHide: true }, (_err, stdout, stderr) => {
      const text = `${stdout}${stderr}`;
      resolve(/usage/i.test(text) && /--model/.test(text) ? text : null);
    });
  });
}

/** True when `exe` answers like whisper-cli. */
export async function probeWhisper(exe) {
  return (await helpOf(exe)) !== null;
}

/** Model names whisper.cpp has alignment heads for, which DTW timing needs. */
const DTW_PRESETS = new Set([
  'tiny', 'tiny.en', 'base', 'base.en', 'small', 'small.en', 'medium', 'medium.en',
  'large.v1', 'large.v2', 'large.v3', 'large.v3.turbo',
]);

/** "ggml-large-v3-turbo-q5_0.bin" → "large.v3.turbo"; null for a model DTW cannot use. */
export function dtwPreset(modelPath) {
  const name = path
    .basename(modelPath)
    .replace(/^ggml-/, '')
    .replace(/\.bin$/i, '')
    .replace(/-q\d(_\d)?$/i, '')
    .replace(/-/g, '.');
  return DTW_PRESETS.has(name) ? name : null;
}

/** A ggml model file: the .bin whisper.cpp loads, not something else picked by mistake. */
export function validModel(file) {
  try {
    return /\.bin$/i.test(file) && fs.statSync(file).size > 10 * 1024 * 1024;
  } catch {
    return false;
  }
}

/**
 * Words out of whisper.cpp's JSON. Segment offsets are in ms. With DTW each
 * token also carries `t_dtw` (in 10 ms steps), which tracks where the word is
 * actually sung far better than the segment start — on a speech sample under a
 * music bed the first word moved from 2.3 s early to within 0.2 s. When it is
 * there it wins.
 */
export function wordsFromJson(json, offset = 0) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  const words = [];
  for (const seg of data?.transcription ?? []) {
    const text = String(seg.text ?? '').trim();
    const from = Number(seg.offsets?.from);
    const to = Number(seg.offsets?.to);
    if (!text || !Number.isFinite(from) || !Number.isFinite(to)) continue;
    const token = (seg.tokens ?? []).find(
      t => String(t.text ?? '').trim() && !/^\[_/.test(String(t.text).trim()) && Number(t.t_dtw) >= 0,
    );
    const start = token ? Number(token.t_dtw) * 10 : from;
    words.push({ text, start: offset + start / 1000, end: offset + Math.max(start, to) / 1000 });
  }
  // DTW starts can pass the segment end; every word ends before the next begins.
  for (let i = 0; i < words.length - 1; i++) {
    words[i].end = Math.max(words[i].start, Math.min(words[i].end, words[i + 1].start));
  }
  return words;
}

/**
 * Transcribes a stretch of `audioPath` and returns its words with times in
 * seconds into that file. The stretch is cut and resampled to what whisper
 * wants (16 kHz mono) by ffmpeg first, into a temporary file that is removed
 * afterwards.
 */
export async function transcribe({
  ffmpegPath,
  whisperPath,
  modelPath,
  audioPath,
  start = 0,
  end,
  language = 'auto',
  onProgress,
}) {
  if (running) throw new Error('Já existe uma transcrição em andamento.');
  const id = randomUUID();
  const base = path.join(os.tmpdir(), `noir-whisper-${id}`);
  const wav = `${base}.wav`;
  const job = { proc: null, cancelled: false };
  running = job;

  try {
    const cut = ['-hide_banner', '-nostdin', '-y', '-ss', String(Math.max(0, start))];
    if (Number(end) > start) cut.push('-t', String(end - start));
    cut.push('-i', audioPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav);
    await new Promise((resolve, reject) => {
      const p = spawn(ffmpegPath, cut, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      job.proc = p;
      p.on('error', reject);
      p.on('close', code => (code === 0 ? resolve() : reject(new Error('ffmpeg não conseguiu preparar o áudio.'))));
    });
    if (job.cancelled) return null;

    const help = (await helpOf(whisperPath)) ?? '';
    const args = [
      '-m', modelPath,
      '-f', wav,
      '-l', /^[a-z]{2,3}$|^auto$/.test(language) ? language : 'auto',
      // One segment per word: what lets each line start on its own first word.
      '-ml', '1', '-sow',
      '-ojf', '-of', base,
      '-pp',
      '-t', String(Math.max(1, Math.min(8, os.cpus().length - 1))),
    ];
    // DTW timing where this build and this model support it. Newer builds only
    // compute it with flash attention off; older ones have no such switch, so
    // the flag goes in only when --help lists it.
    const preset = dtwPreset(modelPath);
    if (preset && help.includes('--dtw')) {
      args.push('-dtw', preset);
      if (help.includes('--no-flash-attn')) args.push('-nfa');
    }
    // No --prompt with the lyric sheet: whisper reads a prompt as what was
    // already said, and on a test it skipped exactly the line it was given.

    const log = [];
    await new Promise((resolve, reject) => {
      const p = spawn(whisperPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      job.proc = p;
      p.stderr.on('data', chunk => {
        const text = String(chunk);
        log.push(text);
        if (log.length > 40) log.shift();
        const m = /progress\s*=\s*(\d+)%/.exec(text);
        if (m && onProgress) onProgress(Math.min(0.999, Number(m[1]) / 100));
      });
      p.on('error', reject);
      p.on('close', code =>
        code === 0 || job.cancelled
          ? resolve()
          : reject(new Error(`whisper terminou com código ${code}\n${log.join('').trim().slice(-1200)}`)),
      );
    });
    if (job.cancelled) return null;

    const words = wordsFromJson(fs.readFileSync(`${base}.json`, 'utf8'), Math.max(0, start));
    onProgress?.(1);
    return words;
  } finally {
    running = null;
    for (const f of [wav, `${base}.json`]) fs.rmSync(f, { force: true });
  }
}

export function cancelTranscription() {
  if (!running) return false;
  running.cancelled = true;
  running.proc?.kill('SIGKILL');
  return true;
}
