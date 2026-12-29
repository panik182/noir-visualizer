// Where each track of the playlist sits in the joined mix, and everything that
// is derived from it: the "now playing" text, YouTube chapters, the marks on
// the timeline.
//
// No runtime imports on purpose: these are pure functions of the playlist and
// the time, so they can be checked without a window (see scripts/check-pure).

export type TrackSpan = {
  index: number;
  name: string;
  artist: string;
  title: string;
  /** Seconds into the mix where this track takes over. */
  start: number;
  /** Seconds into the mix where the next one takes over. */
  end: number;
};

export type Span = { start: number; end: number };

/** Extensions a track name may still carry from its file. */
const AUDIO_EXT = /\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i;

/** "01 - Song.mp3" → "01 - Song". A name the user typed is left alone. */
export function displayName(name: string) {
  return name.replace(AUDIO_EXT, '').trim();
}

/**
 * Artist and title for a track: from its tags when the file had them,
 * otherwise read off a name shaped like "Artist - Title" (a leading track
 * number is dropped). With no dash the whole name is the title.
 */
export function splitName(name: string, tags?: { artist?: string; title?: string }) {
  if (tags?.title) return { artist: tags.artist ?? '', title: tags.title };
  const bare = displayName(name).replace(/^\d{1,3}\s*[-–—.)]\s*/, '');
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(bare);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: '', title: bare };
}

/**
 * The span each track owns in the mix.
 *
 * With a crossfade the two tracks overlap; the hand-over is put in the middle of
 * that overlap, which is where the ear hears the new one arrive. Returns null
 * when any duration is unknown — a project saved before durations were probed
 * — because a guess would put every later chapter in the wrong place.
 */
export function trackSpans(
  tracks: { name: string; duration: number; artist?: string; title?: string }[],
  crossfade: number,
): TrackSpan[] | null {
  if (tracks.length === 0) return [];
  if (tracks.some(t => !(t.duration > 0))) return null;

  const fade = tracks.length > 1 ? Math.max(0, crossfade) : 0;
  const total = tracks.reduce((n, t) => n + t.duration, 0) - fade * (tracks.length - 1);

  const spans: TrackSpan[] = [];
  let enters = 0;
  for (let i = 0; i < tracks.length; i++) {
    // Track i starts playing `fade` seconds before track i-1 ends.
    if (i > 0) enters += tracks[i - 1].duration - fade;
    const start = i === 0 ? 0 : Math.max(spans[i - 1].start, enters + fade / 2);
    spans.push({
      index: i,
      name: displayName(tracks[i].name),
      ...splitName(tracks[i].name, tracks[i]),
      start,
      end: total,
    });
    if (i > 0) spans[i - 1].end = start;
  }
  return spans;
}

/** The track that owns time `t`, or null before the first / with no playlist. */
export function trackAt(spans: TrackSpan[] | null, t: number): TrackSpan | null {
  if (!spans || spans.length === 0) return null;
  let lo = 0;
  let hi = spans.length - 1;
  // Last span whose start is at or before t.
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (spans[mid].start <= t) lo = mid;
    else hi = mid - 1;
  }
  return spans[lo];
}

/** m:ss, or h:mm:ss when asked or when the value needs it. */
export function clockText(seconds: number, hours = false) {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return hours || h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** YouTube ignores chapters shorter than this, and the whole list with them. */
export const MIN_CHAPTER = 10;

export type Chapter = { time: number; title: string };

/**
 * Chapters for the part of the mix a video renders, timed from the video's own
 * zero. YouTube wants the first at 0:00 and none under ten seconds; a track that
 * only grazes the edge of the cut is dropped instead of breaking the list.
 */
export function chapters(spans: TrackSpan[] | null, range: Span): Chapter[] {
  if (!spans) return [];
  const length = range.end - range.start;
  const inside = spans
    .filter(s => s.end > range.start && s.start < range.end)
    .map(s => ({
      time: Math.max(0, s.start - range.start),
      end: Math.min(length, s.end - range.start),
      title: s.name,
    }))
    .filter(c => c.end - c.time >= MIN_CHAPTER);

  if (inside.length > 0) inside[0].time = 0;
  return inside.map(({ time, title }) => ({ time, title }));
}

/** The block to paste into a YouTube description. */
export function chapterText(list: Chapter[], length: number) {
  const hours = length >= 3600;
  return list.map(c => `${clockText(c.time, hours)} ${c.title}`).join('\n');
}

/* ------------------------------------------------------- texto dinâmico */

export type TextContext = {
  /** Seconds into the mix. */
  time: number;
  spans: TrackSpan[] | null;
  /** What the video renders, so elapsed time starts at the video's zero. */
  range: Span;
};

export const TOKENS: { token: string; label: string }[] = [
  { token: '{faixa}', label: 'nome da faixa tocando' },
  { token: '{artista}', label: 'artista da faixa tocando' },
  { token: '{titulo}', label: 'título da faixa tocando' },
  { token: '{proxima}', label: 'nome da próxima faixa' },
  { token: '{n}', label: 'número da faixa' },
  { token: '{total}', label: 'quantas faixas' },
  { token: '{tempo}', label: 'tempo decorrido' },
  { token: '{restante}', label: 'tempo que falta' },
  { token: '{duracao}', label: 'duração do vídeo' },
];

/**
 * Replaces the tokens in a text element. A pure function of the time, like
 * everything else that moves: seeking or exporting out of order shows the same
 * track name the preview did. Track tokens stay literal when there is no
 * playlist to read them from, so the placeholder is still visible while the
 * look is being set up.
 */
export function fillTokens(text: string, c: TextContext) {
  if (!text.includes('{')) return text;

  const length = Math.max(0, c.range.end - c.range.start);
  const elapsed = Math.min(length, Math.max(0, c.time - c.range.start));
  const hours = length >= 3600;

  let out = text
    .replaceAll('{tempo}', clockText(elapsed, hours))
    .replaceAll('{restante}', clockText(length - elapsed, hours))
    .replaceAll('{duracao}', clockText(length, hours));

  const current = trackAt(c.spans, c.time);
  if (current && c.spans) {
    const next = c.spans[current.index + 1];
    out = out
      .replaceAll('{faixa}', current.name)
      .replaceAll('{artista}', current.artist)
      .replaceAll('{titulo}', current.title)
      .replaceAll('{proxima}', next ? next.name : '')
      .replaceAll('{n}', String(current.index + 1))
      .replaceAll('{total}', String(c.spans.length));
  }
  return out;
}

/* --------------------------------------------------------------- fade */

/**
 * How dark the fade to black is at `t`, 0..1. Only inside the rendered span:
 * scrubbing the preview outside it shows the scene as it is rather than a black
 * frame that would never reach the file anyway.
 */
export function fadeLevel(t: number, range: Span, fade: { in: number; out: number }) {
  if (t < range.start || t > range.end) return 0;
  const fin = fade.in > 0 ? (t - range.start) / fade.in : 1;
  const fout = fade.out > 0 ? (range.end - t) / fade.out : 1;
  const shown = Math.min(1, fin, fout);
  return shown >= 1 ? 0 : 1 - Math.max(0, shown);
}

/* ------------------------------------------------------------- progresso */

/**
 * How far through the video — or through the track playing in a mix — `t` is,
 * 0..1. The track span is clipped to the cut, so a bar on a vertical short
 * still runs from empty to full within what the short shows.
 */
export function progressAt(
  t: number,
  range: Span,
  spans: TrackSpan[] | null,
  scope: 'video' | 'track',
) {
  let from = range.start;
  let to = range.end;
  if (scope === 'track') {
    const span = trackAt(spans, t);
    if (span) {
      from = Math.max(from, span.start);
      to = Math.min(to, span.end);
    }
  }
  if (!Number.isFinite(to) || to <= from) return 0;
  return Math.min(1, Math.max(0, (t - from) / (to - from)));
}

/* ------------------------------------------------------------ aparecer */

/** A window, in seconds from the start of the video, in which an element shows. */
export type Appear = { from: number; to: number | null; fade: number };

/**
 * How visible an element with a time window is at `t`, 0..1. Counted from the
 * video's own zero, so a "title for the first ten seconds" works the same on a
 * full mix and on a short cut from the middle of it.
 */
export function appearAlpha(appear: Appear | null | undefined, t: number, range: Span) {
  if (!appear) return 1;
  const local = t - range.start;
  const to = appear.to ?? Number.POSITIVE_INFINITY;
  if (local < appear.from || local > to) return 0;
  if (!(appear.fade > 0)) return 1;
  return Math.min(1, (local - appear.from) / appear.fade, (to - local) / appear.fade);
}
