// Timed lyrics: which line shows at a given moment, and the file formats they
// come in and go out as.
//
// Like everything that moves, what is on screen is a pure function of the time.
// Nothing is carried from one frame to the next — a fade is worked out from how
// far into the line `t` is, so seeking and exporting out of order show exactly
// what the preview did.
//
// No runtime imports on purpose, so this can be checked without a window.

export type LyricLine = {
  id: string;
  /** Seconds into the mix. Null means typed in but not synced yet: not shown. */
  start: number | null;
  /** Null means "until the next line starts". */
  end: number | null;
  text: string;
};

/** How long the last line stays up when nothing says when it ends. */
export const LYRIC_HOLD = 8;

const newId = () => Math.random().toString(36).slice(2, 9);

export const makeLine = (text: string, start: number | null = null, end: number | null = null) => ({
  id: newId(),
  start,
  end,
  text,
});

export type VisibleLyric = {
  index: number;
  line: LyricLine;
  start: number;
  /** When the line stops being the current one. */
  end: number;
  /** 0..1, including the fade in and out. */
  alpha: number;
  /** Fading in, holding, or on its way out. */
  phase: 'in' | 'hold' | 'out';
  /** 0..1 across the line's own time — what a karaoke sweep follows. */
  progress: number;
};

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * When each synced line stops being current: its own end if it has one, cut
 * short by the next line, and a fixed hold for the very last one. One line at
 * a time is the rule; an overlap in the data never stacks two on screen.
 */
function endOf(lines: LyricLine[], i: number) {
  const line = lines[i];
  const start = line.start as number;
  let next = Number.POSITIVE_INFINITY;
  for (const other of lines) {
    if (other.start !== null && other.start > start && other.start < next) next = other.start;
  }
  const own = line.end !== null && line.end > start ? line.end : Number.POSITIVE_INFINITY;
  const end = Math.min(own, next);
  return Number.isFinite(end) ? end : start + LYRIC_HOLD;
}

/**
 * Lines on screen at `t`. Usually one; two while one hands over to the next,
 * with the outgoing line fading as the incoming one arrives, so a change of
 * line never blinks through an empty frame.
 */
export function visibleLyrics(lines: LyricLine[], t: number, fade: number): VisibleLyric[] {
  const out: VisibleLyric[] = [];
  const f = Math.max(0, fade);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.start === null || !line.text.trim() || t < line.start) continue;

    const start = line.start;
    const end = endOf(lines, i);
    if (t >= end + f) continue;

    const fadeIn = f > 0 ? clamp01((t - start) / f) : 1;
    const leaving = t >= end;
    const fadeOut = leaving ? (f > 0 ? clamp01(1 - (t - end) / f) : 0) : 1;
    if (fadeOut <= 0) continue;

    out.push({
      index: i,
      line,
      start,
      end,
      alpha: Math.min(fadeIn, fadeOut),
      phase: leaving ? 'out' : fadeIn < 1 ? 'in' : 'hold',
      progress: clamp01((t - start) / Math.max(1e-3, end - start)),
    });
  }

  // At most the outgoing line and the current one; the current one last, so it
  // is painted on top.
  out.sort((a, b) => a.start - b.start);
  return out.slice(-2);
}

/** Index of the line that is current at `t` (not the one fading out), or -1. */
export function currentLyric(lines: LyricLine[], t: number) {
  let best = -1;
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].start;
    if (s === null || s > t) continue;
    if (best === -1 || s >= (lines[best].start as number)) best = i;
  }
  if (best === -1) return -1;
  return t < endOf(lines, best) ? best : -1;
}

/** Moves every synced line by `delta` seconds, never before zero. */
export function shiftLines(lines: LyricLine[], delta: number): LyricLine[] {
  return lines.map(l => ({
    ...l,
    start: l.start === null ? null : Math.max(0, l.start + delta),
    end: l.end === null ? null : Math.max(0, l.end + delta),
  }));
}

/* ----------------------------------------------------------------- relógio */

/** 83.456 → "1:23.45" — centiseconds, what both LRC and a tap-sync need. */
export function lyricClock(seconds: number) {
  const cs = Math.max(0, Math.round(seconds * 100));
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${m}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

/** "1:23.45", "83.45", "1:02:03.5" → seconds. Null when it does not parse. */
export function parseClock(text: string): number | null {
  const m = /^\s*(?:(\d+):)?(?:(\d+):)?(\d+(?:[.,]\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const [, a, b, c] = m;
  const secs = Number(c.replace(',', '.'));
  const parts = [a, b].filter(Boolean).map(Number);
  const value =
    parts.length === 2 ? parts[0] * 3600 + parts[1] * 60 + secs : (parts[0] ?? 0) * 60 + secs;
  // Milliseconds are as fine as any of these formats go; anything below is float noise.
  return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null;
}

/* --------------------------------------------------------------------- LRC */

const STAMP = /^\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]/;
const META = /^\[([a-z#]+):(.*)\]\s*$/i;

function stampSeconds(min: string, sec: string, frac: string | undefined) {
  const fraction = frac ? Number(frac) / 10 ** frac.length : 0;
  return Number(min) * 60 + Number(sec) + fraction;
}

/**
 * Reads LRC, SRT, TTML (Apple Music) or plain text into lines.
 *
 * LRC: several stamps on one line repeat it; an empty stamped line ends the one
 * before (an instrumental gap); `[offset:±ms]` is honoured; word-level `<mm:ss>`
 * stamps are dropped. Plain text comes in unsynced, one line per row.
 */
export function parseLyrics(source: string): LyricLine[] {
  const text = source.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (/^\s*\d+\s*\n\s*\d+:\d+:\d+[,.]\d+\s*-->/m.test(text)) return parseSrt(text);
  if (/<tt[\s>]/.test(text)) return parseTtml(text);

  let offset = 0;
  const stamped: { time: number; text: string }[] = [];
  const loose: string[] = [];

  for (const raw of text.split('\n')) {
    const row = raw.trim();
    if (!row) continue;

    const meta = META.exec(row);
    if (meta) {
      if (meta[1].toLowerCase() === 'offset') offset = Number(meta[2]) / 1000 || 0;
      continue;
    }

    const times: number[] = [];
    let body = row;
    // Stamps only count at the head of the row; the rest is the lyric.
    for (let m = STAMP.exec(body); m; m = STAMP.exec(body)) {
      times.push(stampSeconds(m[1], m[2], m[3]));
      body = body.slice(m[0].length);
    }
    body = body.replace(/<\d+:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim();

    if (times.length === 0) loose.push(body);
    else for (const time of times) stamped.push({ time, text: body });
  }

  // A positive offset makes lyrics appear sooner.
  stamped.sort((a, b) => a.time - b.time);
  const lines: LyricLine[] = [];
  for (const s of stamped) {
    const time = Math.max(0, s.time - offset);
    if (!s.text) {
      const last = lines[lines.length - 1];
      if (last && last.end === null) last.end = time;
      continue;
    }
    lines.push(makeLine(s.text, time));
  }
  for (const row of loose) lines.push(makeLine(row));
  return lines;
}

function lrcStamp(seconds: number) {
  const cs = Math.max(0, Math.round(seconds * 100));
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}]`;
}

/**
 * Writes LRC. An explicit end that leaves a gap before the next line becomes an
 * empty stamped row, which is how LRC says "nothing sung here". Unsynced lines
 * are kept as plain rows so nothing typed in is lost on the way out.
 */
export function toLrc(lines: LyricLine[]) {
  const rows: string[] = [];
  const synced = lines.filter(l => l.start !== null);
  synced.sort((a, b) => (a.start as number) - (b.start as number));

  synced.forEach((line, i) => {
    rows.push(`${lrcStamp(line.start as number)}${line.text}`);
    const next = synced[i + 1];
    if (line.end !== null && (!next || (next.start as number) > line.end + 0.01)) {
      rows.push(lrcStamp(line.end));
    }
  });
  for (const line of lines) if (line.start === null && line.text.trim()) rows.push(line.text);
  return `${rows.join('\n')}\n`;
}

/* -------------------------------------------------------------------- TTML */

/** "00:01.500", "1:02:03.4", "12.5s", "500ms", "2m" → seconds. */
function ttmlSeconds(value: string | undefined): number | null {
  if (!value) return null;
  const v = value.trim();
  const unit = /^(\d+(?:\.\d+)?)(h|m|s|ms)$/.exec(v);
  if (unit) {
    const n = Number(unit[1]);
    return unit[2] === 'h' ? n * 3600 : unit[2] === 'm' ? n * 60 : unit[2] === 'ms' ? n / 1000 : n;
  }
  const clock = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(v);
  if (clock) return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  const bare = Number(v);
  return Number.isFinite(bare) ? bare : null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string) {
  return text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[name.toLowerCase()] ?? all;
  });
}

/**
 * The timed-text XML Apple Music ships lyrics in. One `<p>` per line, with
 * `begin`/`end` on it; word-timed files put them on `<span>`s inside too, and
 * the line keeps its own. Background vocals (`ttm:role="x-bg"`) are dropped —
 * a lyric video shows the lead line. Read with patterns rather than an XML
 * parser so this runs anywhere, Node included.
 */
function parseTtml(xml: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const m of xml.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/g)) {
    const attrs = m[1];
    const inner = m[2]
      .replace(/<span\b[^>]*x-bg[^>]*>[\s\S]*?<\/span>/g, '')
      .replace(/<br\s*\/?>/g, ' ')
      .replace(/<[^>]+>/g, '');
    const body = decode(inner).replace(/\s+/g, ' ').trim();
    if (!body) continue;
    const begin = ttmlSeconds(/\bbegin="([^"]*)"/.exec(attrs)?.[1]);
    const end = ttmlSeconds(/\bend="([^"]*)"/.exec(attrs)?.[1]);
    lines.push(makeLine(body, begin, begin !== null ? end : null));
  }
  return lines;
}

/* --------------------------------------------------------------------- SRT */

function srtSeconds(stamp: string) {
  const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(stamp);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 10 ** m[4].length;
}

function parseSrt(text: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const rows = block.trim().split('\n');
    const at = rows.findIndex(r => r.includes('-->'));
    if (at < 0) continue;
    const [from, to] = rows[at].split('-->');
    const start = srtSeconds(from);
    const end = srtSeconds(to);
    const body = rows
      .slice(at + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (start === null || !body) continue;
    lines.push(makeLine(body, start, end));
  }
  return lines.sort((a, b) => (a.start as number) - (b.start as number));
}

function srtStamp(seconds: number) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

/**
 * Captions for the rendered video: timed from the video's own zero and clipped
 * to its span, so a vertical cut from the middle of a mix gets captions that
 * line up with it rather than with the mix.
 */
export function toSrt(lines: LyricLine[], range: { start: number; end: number }) {
  const synced = lines
    .map((line, i) => ({ line, i }))
    .filter(({ line }) => line.start !== null && line.text.trim())
    .sort((a, b) => (a.line.start as number) - (b.line.start as number));

  const blocks: string[] = [];
  for (const { line, i } of synced) {
    const start = Math.max(line.start as number, range.start);
    const end = Math.min(endOf(lines, i), range.end);
    if (end - start < 0.05) continue;
    blocks.push(
      `${blocks.length + 1}\n${srtStamp(start - range.start)} --> ${srtStamp(end - range.start)}\n${line.text}`,
    );
  }
  return `${blocks.join('\n\n')}\n`;
}

/* ------------------------------------------------- sincronizar sozinho */

/** A word heard in the audio, with when it was sung (seconds into the mix). */
export type Word = { text: string; start: number; end: number };

/** Lowercase, no accents, letters and digits only — what two spellings of one sung word share. */
export function normalizeWord(word: string) {
  return word
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 1 for the same word, 0 for nothing in common: 1 − edit distance / longer length. */
function similarity(a: string, b: string) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

/** Transcribers mark non-speech as "[Music]", "(instrumental)" and the like. */
const NOT_SUNG = /^\s*[[(♪*].*[\])♪*]\s*$/;

/** Above this the alignment table stops fitting comfortably in memory: sync a shorter cut. */
export const ALIGN_LIMIT = 40_000_000;

/** A pause longer than this after a line's last word means the line ended there. */
const GAP = 2.5;

/**
 * Lines typed or pasted, timed against the words a transcriber heard.
 *
 * Both sides become word sequences and are aligned like two spellings of one
 * text (edit distance, with near-misses costing less than outright misses), so
 * a misheard word, an ad-lib the lyric sheet leaves out or a repeated chorus
 * do not throw everything after them off. A line starts at its first matched
 * word; a line with no match is placed between its neighbours in proportion
 * to its length. Where the singing stops for a while, the line before is
 * closed so it does not hang over the instrumental.
 */
export function alignLyrics(lines: LyricLine[], heard: Word[]) {
  const words = heard
    .filter(w => !NOT_SUNG.test(w.text))
    .map(w => ({ ...w, key: normalizeWord(w.text) }))
    .filter(w => w.key);

  const tokens: { key: string; line: number }[] = [];
  lines.forEach((line, i) => {
    for (const part of line.text.split(/\s+/)) {
      const key = normalizeWord(part);
      if (key) tokens.push({ key, line: i });
    }
  });

  const n = tokens.length;
  const m = words.length;
  if (n === 0 || m === 0) return { lines, found: 0, total: lines.length };
  if ((n + 1) * (m + 1) > ALIGN_LIMIT) {
    throw new Error('Letra e trecho longos demais para alinhar de uma vez — sincronize por faixa ou por trecho.');
  }

  // Edit-distance table, two rows of cost and the full table of moves.
  const DIAG = 0;
  const UP = 1;
  const LEFT = 2;
  const moves = new Uint8Array((n + 1) * (m + 1));
  let prev = new Float32Array(m + 1);
  let row = new Float32Array(m + 1);
  for (let j = 0; j <= m; j++) {
    prev[j] = j;
    moves[j] = LEFT;
  }
  for (let i = 1; i <= n; i++) {
    row[0] = i;
    moves[i * (m + 1)] = UP;
    for (let j = 1; j <= m; j++) {
      const diag = prev[j - 1] + (1 - similarity(tokens[i - 1].key, words[j - 1].key));
      const up = prev[j] + 1;
      const left = row[j - 1] + 1;
      let best = diag;
      let move = DIAG;
      if (up < best) {
        best = up;
        move = UP;
      }
      if (left < best) {
        best = left;
        move = LEFT;
      }
      row[j] = best;
      moves[i * (m + 1) + j] = move;
    }
    [prev, row] = [row, prev];
  }

  // Walk back: which heard word each lyric word landed on, if a close one.
  const first = new Array<number | null>(lines.length).fill(null);
  const last = new Array<number | null>(lines.length).fill(null);
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const move = i === 0 ? LEFT : j === 0 ? UP : moves[i * (m + 1) + j];
    if (move === DIAG) {
      const t = tokens[i - 1];
      const w = words[j - 1];
      if (similarity(t.key, w.key) >= 0.5) {
        // Walking backwards, so the earliest word seen last wins `first`.
        first[t.line] = w.start;
        if (last[t.line] === null) last[t.line] = w.end;
      }
      i--;
      j--;
    } else if (move === UP) {
      i--;
    } else {
      j--;
    }
  }

  const counts = lines.map(l => Math.max(1, l.text.split(/\s+/).filter(p => normalizeWord(p)).length));
  const starts = [...first];
  const found = starts.filter(s => s !== null).length;
  if (found === 0) return { lines, found, total: lines.length };

  // Unmatched runs go between the matched lines around them, by length.
  for (let i = 0; i < lines.length; ) {
    if (starts[i] !== null) {
      i++;
      continue;
    }
    let k = i;
    while (k < lines.length && starts[k] === null) k++;
    const before = i > 0 ? (last[i - 1] ?? starts[i - 1]) : null;
    const after = k < lines.length ? starts[k] : null;
    const run = counts.slice(i, k);
    const total = run.reduce((a, b) => a + b, 0);
    const from = before ?? Math.max(0, (after as number) - total * 0.5);
    const to = after ?? (from as number) + total * 0.5;
    let at = from as number;
    for (let x = i; x < k; x++) {
      starts[x] = at;
      at += ((to - from) * counts[x]) / total;
    }
    i = k;
  }

  const timed = lines.map((line, i) => {
    const start = starts[i] as number;
    const next = starts.slice(i + 1).find(s => s !== null) ?? null;
    const sung = last[i];
    const end = sung !== null && next !== null && next - sung > GAP ? sung + 0.4 : null;
    return { ...line, start, end };
  });
  return { lines: timed, found, total: lines.length };
}

/**
 * Lines made from the words alone, for when there is no lyric sheet: a new
 * line at every real pause, at the end of a sentence, or every few words.
 */
export function linesFromWords(heard: Word[], maxWords = 8, pause = 0.7): LyricLine[] {
  const words = heard.filter(w => !NOT_SUNG.test(w.text) && w.text.trim());
  const lines: LyricLine[] = [];
  let group: Word[] = [];
  const flush = (next: Word | undefined) => {
    if (group.length === 0) return;
    const start = group[0].start;
    const stop = group[group.length - 1].end;
    const end = next && next.start - stop > GAP ? stop + 0.4 : null;
    lines.push(makeLine(group.map(w => w.text.trim()).join(' '), start, end));
    group = [];
  };
  words.forEach((w, i) => {
    group.push(w);
    const next = words[i + 1];
    const breaks =
      !next ||
      group.length >= maxWords ||
      next.start - w.end > pause ||
      /[.!?…]["»”]?$/.test(w.text.trim());
    if (breaks) flush(next);
  });
  return lines;
}
