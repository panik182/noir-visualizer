import type { SpectrumRange } from './analysis';
import type { LyricLine } from './lyrics';
import type { Appear } from './timeline';
export type Format = '16:9' | '9:16' | '1:1' | '4:5';

export const SIZES: Record<Format, [number, number]> = {
  '16:9': [1920, 1080],
  '9:16': [1080, 1920],
  '1:1': [1080, 1080],
  // Portrait feed post: the tallest a feed shows without cropping.
  '4:5': [1080, 1350],
};

export const uid = () => Math.random().toString(36).slice(2, 9);

export type MediaRef = { kind: 'image' | 'video'; path: string; name: string };

/* ------------------------------------------------------------------ shared */

/**
 * `stops` are extra colours between the first and `color2`, evenly spaced —
 * up to seven colours in all.
 */
export type Gradient = { on: boolean; color2: string; angle: number; stops?: string[] };

export const MAX_GRADIENT_COLORS = 7;
export type Glow = { on: boolean; color: string; blur: number; scale: number };
export type Shadow = {
  on: boolean;
  color: string;
  blur: number;
  opacity: number;
  distance: number;
  angle: number;
};

export const GRADIENT: Gradient = { on: false, color2: '#7a1fff', angle: 90 };
export const GLOW: Glow = { on: false, color: '#ff2d55', blur: 18, scale: 75 };
export const SHADOW: Shadow = {
  on: true,
  color: '#000000',
  blur: 14,
  opacity: 45,
  distance: 4,
  angle: 90,
};

/* -------------------------------------------------------------- visualizer */

export type VizShape = 'circle' | 'flat';
/** 'wave' draws the sound itself — the time-domain samples — instead of the spectrum. */
export type VizStyle = 'solid' | 'bar' | 'point' | 'blob' | 'line' | 'wave';

/** Slice of the spectrum a layer listens to, as percentages of the range. */
export type Band = { from: number; to: number };
/**
 * '3-way' mirrors: six half-runs, three lobes each symmetric in itself.
 * '3-turn' turns: the same run three times, 120° apart, with no mirror — the
 * treble of one meets the bass of the next.
 */
export type Reflection = 'none' | 'vertical' | 'across' | '3-way' | '3-turn' | '4-way';
/**
 * 'web' lays the layers over each other; with a separation the ones behind
 * come out rounder and wider. 'combo' does the same and also makes them
 * taller towards the back. 'stack' starts each layer where the one in front
 * ends; 'scale' grows each layer by its own scale.
 */
export type LayerMode = 'web' | 'stack' | 'combo' | 'scale';
export type { SpectrumRange };

export type VizLayer = {
  id: string;
  name: string;
  color: string;
  gradient: Gradient;
  opacity: number;
  /** Relative length of this layer's bars — the "scale" layer mode uses it. */
  scale: number;
  /**
   * Which part of the spectrum drives this layer. Two layers on different
   * bands is what makes a stack breathe instead of moving as one block.
   */
  /**
   * Which frequencies this layer reads. Absolute: 'Grave' means 16–135 Hz here
   * and nowhere else does anything narrow it further.
   */
  range: SpectrumRange;
  /**
   * Zoom inside that range, in %. 0–100 spreads the whole range across the
   * shape; a narrower window stretches a slice of it over the same points.
   */
  band: Band;
  /** Soft halo passes under the shape. 0 draws it flat. */
  neon: number;
  /**
   * Colour the layer swings to when the kick lands. Reads the same calibrated
   * bass as bounce and pulse, so the colour change lands with the hit.
   */
  react: { on: boolean; color: string; amount: number };
  /**
   * This layer's own shape, overriding the visualizer's where it is set. Null
   * means it follows the shared one. Two layers only read as two things when
   * they can differ in more than colour.
   */
  custom: LayerShape | null;
};

/** The shape settings a single layer may take over, plus its own contrast. */
export type LayerShape = Partial<
  Pick<
    Visualizer['shape'],
    | 'style'
    | 'barCount'
    | 'barWidth'
    | 'separation'
    | 'reflection'
    | 'diameter'
    | 'waveHeight'
    | 'smooth'
    | 'invert'
    | 'rotation'
    | 'hollow'
  >
> & { curve?: number };

export type Visualizer = {
  enabled: boolean;
  /** Image at the centre of a circle visualizer (logo, cover). */
  media: string;
  layers: VizLayer[];
  shape: {
    shape: VizShape;
    style: VizStyle;
    barCount: number;
    barWidth: number;
    separation: number;
    reflection: Reflection;
    layerMode: LayerMode;
    smooth: boolean;
    invert: boolean;
    /**
     * Whether the filled styles leave the middle empty (a ring) or fill it
     * (a disc, with the centre image on top).
     */
    hollow: boolean;
    /** Circle radius, % of the smaller canvas side. */
    diameter: number;
    /** Centre image size, % of the circle. */
    imageSize: number;
    x: number;
    y: number;
    waveHeight: number;
    /**
     * Stretches the whole shape on each axis, in %. Not a zoom into the data —
     * the same wave, drawn wider or taller.
     */
    stretchX: number;
    stretchY: number;
    /** Fixed turn of the whole shape, in degrees — spin is added on top. */
    rotation: number;
    /**
     * How much the layers behind the front one differ from it, in %, for the
     * 'web' and 'combo' modes. 0 keeps every layer the same curve.
     */
    spread: number;
  };
  motion: {
    /**
     * Frames each layer trails the one before it. A real offset into the
     * analysis, not extra smoothing — that is what makes the layers read as an
     * organised echo instead of a soft blur.
     */
    delay: number;
    /**
     * Expansion exponent. 1 leaves the spectrum as it is; higher keeps only the
     * peaks and pushes the middle down, which is what carves isolated lobes out
     * of a band where everything rises together.
     */
    curve: number;
    /**
     * Gain on the calibrated spectrum, in %. 100 means the loudest stretch of
     * the track reaches full height; above that quieter passages get there too.
     */
    sensitivity: number;
    /** How slowly the shape falls back after a hit, in %. Rising stays quick. */
    smoothing: number;
    drift: number;
    rumble: number;
    bounce: number;
    spin: number;
  };
  effects: {
    /** perLayer: each layer glows in its own colour instead of `color`. */
    glow: Glow & { type: 'outer' | 'inner'; perLayer?: boolean };
    logoGlow: boolean;
    fire: number;
    shadow: Shadow;
  };
};

/**
 * Ranges a new layer walks through, in order.
 *
 * A layer added at full range and full scale sits exactly on top of the one
 * before it, and with a filled style it hides it completely — which reads as
 * "adding layers does nothing". Each new one lands on a different range and a
 * step smaller, so it is visible the moment it appears.
 */
const NEW_LAYER_RANGES: SpectrumRange[] = ['wide', 'bass', 'high', 'mid', 'full'];

export const LAYER_REACT: VizLayer['react'] = { on: false, color: '#ffffff', amount: 100 };

export const makeVizLayer = (color: string, name: string, index = 0): VizLayer => ({
  id: uid(),
  name,
  color,
  gradient: { ...GRADIENT },
  opacity: 100,
  scale: Math.max(40, 100 - index * 18),
  range: NEW_LAYER_RANGES[index % NEW_LAYER_RANGES.length],
  band: { from: 0, to: 100 },
  neon: 0,
  react: { ...LAYER_REACT },
  custom: null,
});

export const DEFAULT_VISUALIZER: Visualizer = {
  enabled: true,
  media: '',
  layers: [makeVizLayer('#ff2d55', 'Camada 1')],
  shape: {
    shape: 'circle',
    style: 'bar',
    barCount: 108,
    barWidth: 18,
    separation: 40,
    reflection: '4-way',
    layerMode: 'stack',
    smooth: true,
    invert: false,
    hollow: true,
    diameter: 40,
    imageSize: 100,
    x: 0,
    y: 0,
    waveHeight: 70,
    stretchX: 100,
    stretchY: 100,
    rotation: 0,
    spread: 0,
  },
  motion: {
    delay: 2,
    curve: 3,
    sensitivity: 100,
    smoothing: 45,
    drift: 0,
    rumble: 0,
    bounce: 30,
    spin: 0,
  },
  effects: {
    glow: { ...GLOW, on: true, type: 'outer', blur: 18, scale: 75 },
    logoGlow: false,
    fire: 0,
    shadow: { ...SHADOW, on: false },
  },
};

/* ---------------------------------------------------------------- backdrop */

export type Movement = 'none' | 'drift' | 'rumble' | 'zoom';

export type Backdrop = {
  mode: 'media' | 'color';
  media: MediaRef | null;
  color: string;
  gradient: Gradient;
  fit: 'cover' | 'contain';
  /** Which part of the media survives the crop when it overflows the frame. */
  align: 'center' | 'top' | 'bottom' | 'left' | 'right';
  reflection: 'none' | '2-way' | '4-way';
  rotate: number;
  scale: number;
  x: number;
  y: number;
  filter: {
    on: boolean;
    blur: number;
    brightness: number;
    contrast: number;
    saturation: number;
    hue: number;
    tint: string;
    tintAmount: number;
    vignette: number;
  };
  movement: Movement;
  intensity: number;
  motionBlur: number;
};

export const DEFAULT_BACKDROP: Backdrop = {
  mode: 'color',
  media: null,
  color: '#0a0a0f',
  gradient: { on: true, color2: '#2a0d18', angle: 135 },
  fit: 'cover',
  align: 'center',
  reflection: 'none',
  rotate: 0,
  scale: 100,
  x: 0,
  y: 0,
  filter: {
    on: true,
    blur: 0,
    brightness: 100,
    contrast: 100,
    saturation: 100,
    hue: 0,
    tint: '#000000',
    tintAmount: 0,
    vignette: 30,
  },
  movement: 'none',
  intensity: 20,
  motionBlur: 0,
};

/* -------------------------------------------------------------------- text */

export type TextEl = {
  id: string;
  name: string;
  text: string;
  font: string;
  bold: boolean;
  italic: boolean;
  size: number;
  x: number;
  y: number;
  anchor: 'left' | 'center' | 'right';
  letterSpacing: number;
  lineHeight: number;
  opacity: number;
  color: string;
  gradient: Gradient;
  glow: Glow;
  shadow: Shadow;
  pulse: number;
  /** Only shows inside this window of the video. Absent or null: always. */
  appear?: Appear | null;
};

export const makeText = (text = 'Título da faixa'): TextEl => ({
  id: uid(),
  name: text.slice(0, 24) || 'Texto',
  text,
  font: 'Segoe UI',
  bold: true,
  italic: false,
  size: 52,
  x: 0,
  y: 0,
  anchor: 'center',
  letterSpacing: 0,
  lineHeight: 1.2,
  opacity: 100,
  color: '#ffffff',
  gradient: { ...GRADIENT },
  glow: { ...GLOW },
  shadow: { ...SHADOW },
  pulse: 0,
});

/* ------------------------------------------------------------------- letra */

export type LyricTransition = 'fade' | 'rise' | 'zoom';

/**
 * How lyrics look in one format. The lines themselves and their timing belong
 * to the project — they follow the audio, which every format shares — but a
 * vertical cut needs them somewhere else and at another size.
 */
export type LyricStyle = Omit<TextEl, 'id' | 'name' | 'text'> & {
  on: boolean;
  transition: LyricTransition;
  /** Seconds a line takes to come in, and the outgoing one to leave. */
  fade: number;
  /** Lines wrap at this width, % of the frame. */
  width: number;
  /** Sweep a second colour across the line over its duration. */
  karaoke: boolean;
  karaokeColor: string;
};

export function makeLyricStyle(): LyricStyle {
  const { id: _id, name: _name, text: _text, ...base } = makeText('');
  return {
    ...base,
    size: 58,
    y: 55,
    shadow: { ...SHADOW, blur: 22, opacity: 70 },
    on: true,
    transition: 'rise',
    fade: 0.35,
    width: 80,
    karaoke: false,
    karaokeColor: '#ff2d55',
  };
}

/* ------------------------------------------------------------------ images */

export type ImageEl = {
  id: string;
  name: string;
  src: string;
  size: number;
  x: number;
  y: number;
  rotation: number;
  opacity: number;
  circle: boolean;
  pulse: number;
  spin: number;
  glow: Glow;
  appear?: Appear | null;
};

export const makeImage = (): ImageEl => ({
  id: uid(),
  name: 'Imagem',
  src: '',
  size: 30,
  x: 0,
  y: 0,
  rotation: 0,
  opacity: 100,
  circle: false,
  pulse: 8,
  spin: 0,
  glow: { ...GLOW },
});

/* ------------------------------------------------------------- progresso */

export type ProgressStyle = 'bar' | 'segments' | 'ring';

export type ProgressBar = {
  on: boolean;
  /** The whole video, or the track playing in a mix. */
  scope: 'video' | 'track';
  style: ProgressStyle;
  x: number;
  y: number;
  /** Bar: % of the frame width. Ring: diameter, % of the smaller side. */
  width: number;
  /** Thickness, in pixels of a 1080-line frame. */
  height: number;
  color: string;
  /** The empty part. */
  rest: string;
  restOpacity: number;
  /** A dot at the playhead. */
  knob: boolean;
  glow: Glow;
};

export function makeProgress(): ProgressBar {
  return {
    on: false,
    scope: 'video',
    style: 'bar',
    x: 0,
    y: 86,
    width: 70,
    height: 6,
    color: '#ffffff',
    rest: '#ffffff',
    restOpacity: 22,
    knob: true,
    glow: { ...GLOW, color: '#ffffff', blur: 12 },
  };
}

/* --------------------------------------------------------------- elementos */

export type ParticleShape = 'dot' | 'star' | 'note' | 'ember' | 'smoke' | 'line' | 'image';
export type ParticleDirection = 'right' | 'left' | 'up' | 'down' | 'out';

export type ParticleEl = {
  id: string;
  name: string;
  shape: ParticleShape;
  direction: ParticleDirection;
  color: string;
  count: number;
  size: number;
  speed: number;
  opacity: number;
  spread: number;
  /**
   * How hard a kick throws the particles, in %. 0 makes them ignore the music
   * and drift on the clock alone; 100 is the tuned default.
   */
  reaction: number;
  glow: boolean;
  /** Picture each particle is drawn as, for the 'image' shape. */
  src?: string;
};

export const PARTICLE_SHAPES: { value: ParticleShape; label: string }[] = [
  { value: 'dot', label: 'Pontos' },
  { value: 'ember', label: 'Brasas' },
  { value: 'star', label: 'Estrelas' },
  { value: 'note', label: 'Notas' },
  { value: 'smoke', label: 'Fumaça' },
  { value: 'line', label: 'Riscos' },
  { value: 'image', label: 'Imagem' },
];

export const makeParticles = (): ParticleEl => ({
  id: uid(),
  name: 'Partículas',
  shape: 'dot',
  direction: 'out',
  color: '#ff2d55',
  count: 60,
  size: 4,
  speed: 30,
  opacity: 70,
  spread: 100,
  reaction: 100,
  glow: true,
});

/* -------------------------------------------------------------- acabamento */

/**
 * Effects applied to the finished frame, after everything else is drawn.
 * All zero means the pass is skipped entirely — nothing costs anything until used.
 */
export type Post = {
  /** Analog film grain. */
  grain: number;
  /** CRT-style horizontal lines. */
  scanlines: number;
  /** RGB split; grows with the beat. */
  chromatic: number;
  /** Horizontal slices shoved sideways, on the beat. */
  glitch: number;
  /** Whole-frame flash on the kick. */
  flash: number;
  flashColor: string;
  /** Radial smear out from the centre, on the beat. */
  zoomBlur: number;
  /** Light streaks radiating from the middle. */
  rays: number;
  raysColor: string;
  /** Mosaic. */
  pixelate: number;
  /** Rings that expand outward when the kick lands. */
  ripple: number;
  rippleColor: string;
  /**
   * Mirrored slices around the centre; 0 is off, otherwise the slice count.
   * Folds the backdrop and visualizer only — text, lyrics, images and the
   * progress bar stay on top, readable.
   */
  kaleido: number;
};

export const DEFAULT_POST: Post = {
  grain: 0,
  scanlines: 0,
  chromatic: 0,
  glitch: 0,
  flash: 0,
  flashColor: '#ffffff',
  zoomBlur: 0,
  rays: 0,
  raysColor: '#ffd9a0',
  pixelate: 0,
  ripple: 0,
  rippleColor: '#ffffff',
  kaleido: 0,
};

/* ----------------------------------------------------------------- projeto */

/**
 * One format's worth of look. A project holds several, so the same track can be
 * finished as a wide video and a vertical one without either edit disturbing
 * the other.
 */
export type Trim = { start: number; end: number | null };

export type Track = {
  id: string;
  path: string;
  name: string;
  /** From the file's tags, when it had them. Renaming the track clears both. */
  artist?: string;
  title?: string;
  /** Seconds, as reported by ffmpeg when the file was added. */
  duration: number;
};

export const makeTrack = (path: string, name: string, duration: number): Track => ({
  id: uid(),
  path,
  name,
  duration,
});

/** How long the assembled mix runs: the overlaps are not played twice. */
export function mixDuration(tracks: Track[], crossfade: number) {
  if (tracks.length === 0) return 0;
  const total = tracks.reduce((n, t) => n + t.duration, 0);
  return Math.max(0, total - crossfade * (tracks.length - 1));
}

export type Scene = {
  id: string;
  name: string;
  format: Format;
  /**
   * Section of the track this format renders. `null` follows the project's
   * trim — a vertical cut is usually a slice of a much longer video.
   */
  trim: Trim | null;
  backdrop: Backdrop;
  post: Post;
  visualizer: Visualizer;
  texts: TextEl[];
  images: ImageEl[];
  particles: ParticleEl[];
  lyrics: LyricStyle;
  /** Seconds of fade from and to black at the ends of what this format renders. */
  fade: { in: number; out: number };
  progress: ProgressBar;
};

export const FORMAT_NAMES: Record<Format, string> = {
  '16:9': 'Horizontal',
  '9:16': 'Vertical',
  '1:1': 'Quadrado',
  '4:5': 'Retrato',
};

export function makeScene(format: Format = '16:9'): Scene {
  return {
    id: uid(),
    name: FORMAT_NAMES[format],
    format,
    trim: null,
    backdrop: structuredClone(DEFAULT_BACKDROP),
    post: structuredClone(DEFAULT_POST),
    visualizer: structuredClone(DEFAULT_VISUALIZER),
    texts: [],
    images: [],
    particles: [],
    lyrics: makeLyricStyle(),
    fade: { in: 0, out: 0 },
    progress: makeProgress(),
  };
}

/** Deep copy of a scene under a new identity, for "same look, other format". */
export function copyScene(scene: Scene, format: Format): Scene {
  const copy = structuredClone(scene);
  copy.id = uid();
  copy.format = format;
  copy.name = FORMAT_NAMES[format];
  // Ids must stay unique across scenes: the media cache is keyed by them.
  copy.texts = copy.texts.map(t => ({ ...t, id: uid() }));
  copy.images = copy.images.map(i => ({ ...i, id: uid() }));
  copy.particles = copy.particles.map(p => ({ ...p, id: uid() }));
  copy.visualizer.layers = copy.visualizer.layers.map(l => ({ ...l, id: uid() }));
  return copy;
}

export type Project = {
  version: 4;
  name: string;
  fps: number;
  /** Played in order, blended into one continuous mix. */
  tracks: Track[];
  /** Seconds of overlap between one track and the next. */
  crossfade: number;
  /** Section of the track every scene uses unless it sets its own. */
  trim: Trim;
  /** Timed lyrics, in seconds into the mix. Every format shows the same lines. */
  lyrics: LyricLine[];
  scenes: Scene[];
  activeScene: string;
};

export function emptyProject(): Project {
  const scene = makeScene('16:9');
  return {
    version: 4,
    name: 'Sem título',
    fps: 30,
    tracks: [],
    crossfade: 4,
    trim: { start: 0, end: null },
    lyrics: [],
    scenes: [scene],
    activeScene: scene.id,
  };
}

/** The stretch of track a scene actually renders. */
export function trimOf(project: Project, scene: Scene, duration: number) {
  const trim = scene.trim ?? project.trim;
  const start = Math.max(0, Math.min(trim.start, duration));
  const end = Math.max(start, Math.min(trim.end ?? duration, duration));
  return { start, end };
}

/** Old single-format projects become a project with one scene. */
/**
 * Points per run, as the drawing splits them. Before 1.19 the smoothing only
 * acted from 50 per run up; below that it now would, so old scenes there are
 * opened with it off and keep their picture.
 */
const RUNS: Record<Reflection, number> = { none: 1, vertical: 2, across: 2, '3-way': 6, '3-turn': 3, '4-way': 4 };
function sparseBefore(shape: Visualizer['shape'], custom?: LayerShape | null) {
  const count = custom?.barCount ?? shape.barCount;
  const reflection = custom?.reflection ?? shape.reflection;
  return shape.spread === undefined && Math.round(count / (RUNS[reflection] ?? 1)) < 50;
}

/**
 * A circle from before 1.19 (no separation field yet) that is crossed — the
 * scene's own setting or a layer's. On a flat shape "across" did not change.
 */
function crossedBefore(shape: Visualizer['shape'], reflection = shape.reflection) {
  return shape.spread === undefined && shape.shape === 'circle' && reflection === 'across';
}

/** A layer's own shape from before 1.19, with the same two corrections as the scene's. */
function liftLayerShape(shape: Visualizer['shape'], custom: LayerShape): LayerShape {
  const lifted = { ...custom };
  if (crossedBefore(shape, custom.reflection)) lifted.reflection = 'vertical';
  if ((custom.barCount !== undefined || custom.reflection !== undefined) && (custom.smooth ?? shape.smooth) && sparseBefore(shape, custom)) {
    lifted.smooth = false;
  }
  return lifted;
}

export function migrateProject(loaded: unknown): Project {
  const raw = loaded as Record<string, unknown>;
  if (raw?.version === 4) {
    const project = raw as unknown as Project;
    // Scenes saved before the finishing pass and per-layer bands existed.
    return {
      ...project,
      lyrics: project.lyrics ?? [],
      scenes: project.scenes.map(s => ({
        ...s,
        post: { ...structuredClone(DEFAULT_POST), ...(s.post ?? {}) },
        lyrics: { ...makeLyricStyle(), ...(s.lyrics ?? {}) },
        fade: s.fade ?? { in: 0, out: 0 },
        progress: { ...makeProgress(), ...(s.progress ?? {}) },
        backdrop: { ...s.backdrop, align: s.backdrop.align ?? 'center' },
        particles: s.particles.map(el => ({
          ...el,
          reaction:
            el.reaction ?? ((el as { reactiveSpeed?: boolean }).reactiveSpeed === false ? 0 : 100),
        })),
        visualizer: {
          ...s.visualizer,
          shape: {
            ...s.visualizer.shape,
            stretchX: s.visualizer.shape.stretchX ?? 100,
            stretchY: s.visualizer.shape.stretchY ?? 100,
            rotation: s.visualizer.shape.rotation ?? 0,
            spread: s.visualizer.shape.spread ?? 0,
            hollow: s.visualizer.shape.hollow ?? true,
            smooth: s.visualizer.shape.smooth && !sparseBefore(s.visualizer.shape),
            // Before 1.19 "across" drew exactly what "vertical" does; now it
            // is the two turned copies. Old scenes keep their picture.
            reflection: crossedBefore(s.visualizer.shape)
              ? 'vertical'
              : s.visualizer.shape.reflection,
          },
          motion: {
            ...s.visualizer.motion,
            // waveDelay was a boolean that only raised the smoothing.
            delay:
              s.visualizer.motion.delay ??
              ((s.visualizer.motion as { waveDelay?: boolean }).waveDelay ? 2 : 0),
            curve: s.visualizer.motion.curve ?? 3,
            sensitivity: s.visualizer.motion.sensitivity ?? 100,
            // The pulse used to follow the bass peak and now follows the mean
            // of the front layer, which runs about a third of it. A scene from
            // before has no separation field yet; its pulse is scaled to match.
            bounce:
              s.visualizer.shape.spread === undefined
                ? Math.round((s.visualizer.motion.bounce ?? 0) * 3)
                : s.visualizer.motion.bounce,
            smoothing: s.visualizer.motion.smoothing ?? 45,
          },
          layers: s.visualizer.layers.map((l, i) => ({
            ...l,
            // The range used to be one global setting that the per-layer band
            // then cut into, so every layer inherits what the project had.
            range:
              l.range ??
              (s.visualizer.motion as { spectrum?: SpectrumRange }).spectrum ??
              'wide',
            scale: l.scale ?? Math.max(40, 100 - i * 18),
            band: l.band ?? { from: 0, to: 100 },
            neon: l.neon ?? 0,
            react: l.react ?? { ...LAYER_REACT },
            custom: l.custom ? liftLayerShape(s.visualizer.shape, l.custom) : null,
          })),
        },
      })),
    };
  }

  // v3 held a single audio file; it becomes a one-track playlist.
  // Older versions are lifted to the v4 shape and then run through the branch
  // above, so they pick up every default added since — finishing pass, lyrics
  // and all — instead of reaching the renderer with fields missing.
  if (raw?.version === 3) {
    const audio = raw.audio as { path: string; name: string } | null;
    return migrateProject({
      ...(raw as unknown as Project),
      version: 4,
      tracks: audio ? [makeTrack(audio.path, audio.name, 0)] : [],
      crossfade: 4,
    });
  }

  if (raw?.version === 2) {
    const scene: Scene = {
      ...makeScene((raw.format as Format) ?? '16:9'),
      backdrop: raw.backdrop as Backdrop,
      visualizer: raw.visualizer as Visualizer,
      texts: (raw.texts as TextEl[]) ?? [],
      images: (raw.images as ImageEl[]) ?? [],
      particles: (raw.particles as ParticleEl[]) ?? [],
    };
    const audio = raw.audio as { path: string; name: string } | null;
    return migrateProject({
      version: 4,
      name: (raw.name as string) ?? 'Sem título',
      fps: (raw.fps as number) ?? 30,
      tracks: audio ? [makeTrack(audio.path, audio.name, 0)] : [],
      crossfade: 4,
      trim: (raw.trim as Trim) ?? { start: 0, end: null },
      lyrics: [],
      scenes: [scene],
      activeScene: scene.id,
    });
  }

  throw new Error('Projeto de uma versão que este app não conhece.');
}

/* ---------------------------------------------------------- looks salvos */

/** What a saved look carries: everything a format shows, not its shape, cut or name. */
export type Look = Pick<
  Scene,
  'backdrop' | 'post' | 'visualizer' | 'texts' | 'images' | 'particles' | 'lyrics' | 'fade' | 'progress'
>;

export function lookOf(scene: Scene): Look {
  const { backdrop, post, visualizer, texts, images, particles, lyrics, fade, progress } = scene;
  return structuredClone({ backdrop, post, visualizer, texts, images, particles, lyrics, fade, progress });
}

/**
 * A saved look put on a scene. It goes through the project migration, so a look
 * saved by an older version gets every field added since, and through
 * copyScene, so its elements get fresh ids — the media cache is keyed by them.
 */
export function applyLook(scene: Scene, look: Partial<Look>): Scene {
  if (!look || typeof look !== 'object' || !look.visualizer || !look.backdrop) {
    throw new Error('Preset sem visualizer ou fundo.');
  }
  const merged: Scene = { ...scene, ...structuredClone(look) } as Scene;
  const lifted = migrateProject({ ...emptyProject(), scenes: [merged], activeScene: merged.id }).scenes[0];
  return { ...copyScene(lifted, scene.format), id: scene.id, name: scene.name, trim: scene.trim };
}
