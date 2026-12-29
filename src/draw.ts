import {
  type Analysis,
  type Smoother,
  type SpectrumRange,
  sliceFor,
} from './analysis';
import { mixColor } from './color';
import { type LyricLine, visibleLyrics } from './lyrics';
import { drawParticles } from './particles';
import { applyPost, kaleidoscope, postActive } from './post';
import {
  type Span,
  type TrackSpan,
  appearAlpha,
  fadeLevel,
  fillTokens,
  progressAt,
} from './timeline';
import type {
  Backdrop,
  Glow,
  Gradient,
  LayerMode,
  ImageEl,
  LyricStyle,
  ProgressBar,
  Scene,
  Shadow,
  TextEl,
  VizLayer,
  Visualizer,
} from './types';

export type MediaMap = {
  backdrop?: CanvasImageSource | null;
  /** Element id (or `viz:<sceneId>` for the visualizer centre) → loaded image. */
  images: Map<string, CanvasImageSource>;
};

type Ctx = CanvasRenderingContext2D;

export type Frame = {
  spectrum: Uint8Array;
  wave: Uint8Array;
  /**
   * Calibrated bass, 0..1. The single reactive signal: shapes, particles and
   * the backdrop all read this one, so a kick hits everything together.
   */
  bass: number;
  /** Reactive clock for particles — see Analysis.travel. */
  travel: number;
  /** Seconds into the track — drives every time-based motion. */
  time: number;
  /**
   * The spectrum from N frames earlier. Because the whole track is analysed up
   * front this is a plain index lookup, so layer delay is a real offset in time
   * rather than a heavier smoothing that only looks like one.
   */
  history: (framesBack: number) => Uint8Array;
  /** What counts as full scale for a range, from the whole-track calibration. */
  referenceFor: (range: SpectrumRange) => number;
  /** How many bins at the low end are raw linear FFT bins. */
  linearBins: number;
};

const DEMO_SPECTRUM = new Uint8Array(64);
const DEMO_WAVE = new Uint8Array(64);

/**
 * With no track loaded the scene would sit frozen at zero and every shape
 * control would look broken. This drives it with a plausible fake spectrum so
 * the preview reacts while you are still setting the look up.
 */

function demoFrame(time: number): Frame {
  const beat = 0.5 + 0.5 * Math.sin(time * Math.PI * 2 * 1.6);

  for (let i = 0; i < DEMO_SPECTRUM.length; i++) {
    const tilt = 1 - (i / DEMO_SPECTRUM.length) * 0.75;
    const wobble =
      0.5 +
      0.3 * Math.sin(time * 2.1 + i * 0.35) +
      0.2 * Math.sin(time * 5.3 + i * 0.11);
    const v = Math.max(0, Math.min(1, tilt * wobble * (0.55 + beat * 0.6)));
    DEMO_SPECTRUM[i] = v * 255;
    DEMO_WAVE[i] = 128 + Math.sin(time * 7 + i * 0.5) * 90 * (0.3 + beat * 0.7);
  }

  return {
    spectrum: DEMO_SPECTRUM,
    wave: DEMO_WAVE,
    referenceFor: () => 200,
    bass: beat ** 2,
    // Monotone, so demo particles surge on the beat without running backwards.
    travel: time * 2 + Math.sin(time * Math.PI * 2 * 1.6) * 0.09,
    time,
    history: () => DEMO_SPECTRUM,
    linearBins: DEMO_SPECTRUM.length,
  };
}

/**
 * What a scene needs from the project around it: the playlist for "now
 * playing" text, the lyrics, and the span this format renders. All of it is
 * data, so a frame is still a pure function of the time.
 */
export type SceneContext = {
  spans: TrackSpan[] | null;
  lyrics: LyricLine[];
  /** What this format renders, in seconds into the mix. */
  range: Span;
};

const NO_CONTEXT: SceneContext = {
  spans: null,
  lyrics: [],
  range: { start: 0, end: Number.POSITIVE_INFINITY },
};

/**
 * Frames the spectrum is read ahead of the picture. The long analysis window
 * of frame i ends where that frame ends, so its middle sits about 60 ms behind
 * the sound; one frame ahead puts it about 27 ms behind. Measured against the
 * reference on the same song, Noir followed the bass 33 ms late without it.
 * The samples of the wave style are not windowed and stay where they are.
 */
export const SPECTRUM_AHEAD = 1;

export function frameAt(analysis: Analysis | null, time: number): Frame {
  if (!analysis) return demoFrame(time);
  const i = analysis.frameAt(time);
  const ahead = i + SPECTRUM_AHEAD;
  return {
    spectrum: analysis.spectrum(ahead),
    wave: analysis.wave(i),
    referenceFor: range => analysis.referenceFor(range),
    bass: analysis.bass(ahead),
    travel: analysis.travel(time + SPECTRUM_AHEAD / analysis.fps),
    time,
    history: back => analysis.spectrum(ahead - back),
    linearBins: analysis.raw.linearBins ?? analysis.bins,
  };
}

/* ----------------------------------------------------------------- helpers */

function rand(x: number) {
  const v = Math.sin(x) * 43758.5453;
  return v - Math.floor(v);
}

function withAlpha(hex: string, alpha: number) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = Number.parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function fillOf(ctx: Ctx, color: string, g: Gradient, size: number) {
  if (!g.on) return color;
  const rad = (g.angle * Math.PI) / 180;
  const grad = ctx.createLinearGradient(
    (-Math.cos(rad) * size) / 2,
    (-Math.sin(rad) * size) / 2,
    (Math.cos(rad) * size) / 2,
    (Math.sin(rad) * size) / 2,
  );
  const colors = [color, ...(g.stops ?? []), g.color2];
  colors.forEach((c, i) => {
    try {
      grad.addColorStop(i / (colors.length - 1), c);
    } catch {
      // A colour still being typed is not a colour yet; skip the stop.
    }
  });
  return grad;
}

function applyGlow(ctx: Ctx, glow: Glow, unit: number) {
  if (!glow.on || glow.blur <= 0) return;
  ctx.shadowBlur = (glow.blur / 100) * unit * 0.5;
  ctx.shadowColor = glow.color;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
}

function applyShadow(ctx: Ctx, s: Shadow, unit: number) {
  if (!s.on) return;
  const rad = (s.angle * Math.PI) / 180;
  const dist = (s.distance / 100) * unit * 0.12;
  ctx.shadowBlur = (s.blur / 100) * unit * 0.25;
  ctx.shadowColor = withAlpha(s.color, s.opacity / 100);
  ctx.shadowOffsetX = Math.cos(rad) * dist;
  ctx.shadowOffsetY = Math.sin(rad) * dist;
}

function clearShadow(ctx: Ctx) {
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.shadowColor = 'transparent';
}

/* ---------------------------------------------------------------- backdrop */

/**
 * Backdrop movement, as fractions of the frame and a zoom multiplier.
 *
 * Every term here has to be BOUNDED and periodic. A slow push-in written as a
 * ramp over `t` looks right for ten seconds and then keeps going: half an hour
 * in, the background is blown up several times over and the shot is gone. Kept
 * separate from the drawing so the bound is something a test can assert.
 */
export function backdropMotion(
  movement: Backdrop['movement'],
  amount: number,
  level: number,
  kick: number,
  t: number,
) {
  switch (movement) {
    case 'drift':
      return {
        dx: Math.sin(t * 0.25) * amount * 0.08,
        dy: Math.cos(t * 0.18) * amount * 0.08,
        zoom: 1 + amount * 0.1,
      };
    case 'rumble':
      return {
        dx: (rand(t * 61) - 0.5) * kick * 0.03,
        dy: (rand(t * 97) - 0.5) * kick * 0.03,
        // Overscan first so the shake never uncovers an edge, then the bounce.
        zoom: 1 + amount * 0.05 + kick * 0.06,
      };
    case 'zoom': {
      // Breathes in and out over about 40 seconds instead of running away.
      const breath = 0.5 - 0.5 * Math.cos((t * Math.PI * 2) / 40);
      return { dx: 0, dy: 0, zoom: 1 + amount * (0.25 * level + 0.18 * breath) };
    }
    default:
      return { dx: 0, dy: 0, zoom: 1 };
  }
}

function drawBackdrop(
  ctx: Ctx,
  b: Backdrop,
  media: MediaMap,
  f: Frame,
  W: number,
  H: number,
  s: Smoother,
) {
  // Rumble is a package, not just shake: the image kicks, swells past its own
  // edges, and contrast and vignette clamp down on the hit. Splitting those
  // across the frame is what makes an impact read as an impact.
  const kick = b.movement === 'rumble' ? (b.intensity / 100) * s.scalar('backdrop', f.bass, 0.5) : 0;

  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.fillStyle = fillOf(ctx, b.color, b.gradient, Math.hypot(W, H));
  ctx.fillRect(-W / 2, -H / 2, W, H);
  ctx.restore();

  const src = media.backdrop;
  if (b.mode === 'media' && src) {
    const sw = 'videoWidth' in src ? src.videoWidth : (src as HTMLImageElement).naturalWidth;
    const sh = 'videoHeight' in src ? src.videoHeight : (src as HTMLImageElement).naturalHeight;
    if (sw && sh) drawBackdropMedia(ctx, b, src, sw, sh, f, W, H, s, kick);
  }

  if (b.filter.on && b.filter.tintAmount > 0) {
    ctx.save();
    ctx.globalAlpha = b.filter.tintAmount / 100;
    ctx.fillStyle = b.filter.tint;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  const vignette = Math.min(100, b.filter.vignette + kick * 20);
  if (b.filter.on && vignette > 0) {
    const g = ctx.createRadialGradient(
      W / 2,
      H / 2,
      Math.min(W, H) * 0.22,
      W / 2,
      H / 2,
      Math.max(W, H) * 0.72,
    );
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${vignette / 100})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
}

function drawBackdropMedia(
  ctx: Ctx,
  b: Backdrop,
  src: CanvasImageSource,
  sw: number,
  sh: number,
  f: Frame,
  W: number,
  H: number,
  s: Smoother,
  kick: number,
) {
  const level = s.scalar('backdrop-slow', f.bass, 0.7);
  const amount = b.intensity / 100;
  const t = f.time;

  const move = backdropMotion(b.movement, amount, level, kick, t);
  const zoom = (b.scale / 100) * move.zoom;
  let dx = (b.x / 100) * W * 0.5 + move.dx * W;
  let dy = (b.y / 100) * H * 0.5 + move.dy * H;

  const filters: string[] = [];
  if (b.filter.on) {
    if (b.filter.blur > 0) filters.push(`blur(${(b.filter.blur / 100) * W * 0.05}px)`);
    if (b.filter.brightness !== 100) filters.push(`brightness(${b.filter.brightness}%)`);
    const contrast = b.filter.contrast + kick * 20;
    if (contrast !== 100) filters.push(`contrast(${contrast}%)`);
    if (b.filter.saturation !== 100) filters.push(`saturate(${b.filter.saturation}%)`);
    if (b.filter.hue !== 0) filters.push(`hue-rotate(${b.filter.hue}deg)`);
  }

  const cols = b.reflection === '4-way' ? 2 : 1;
  const rows = b.reflection === 'none' ? 1 : 2;
  const cw = W / cols;
  const ch = H / rows;

  const fit = b.fit === 'cover' ? Math.max(cw / sw, ch / sh) : Math.min(cw / sw, ch / sh);
  // Blur samples past the edge; a little overscan hides the transparent halo.
  const overscan = b.filter.on && b.filter.blur > 0 ? 1 + (b.filter.blur / 100) * 0.8 : 1;
  const scale = fit * zoom * overscan;
  const rotate = (b.rotate * Math.PI) / 180;

  // "cover" always overflows on one axis. Centring throws away both edges of
  // it; anchoring keeps the side that matters — a face at the top of a frame
  // stays in shot instead of being cropped in half.
  const overW = Math.max(0, sw * scale - cw) / 2;
  const overH = Math.max(0, sh * scale - ch) / 2;
  if (b.align === 'left') dx += overW;
  else if (b.align === 'right') dx -= overW;
  else if (b.align === 'top') dy += overH;
  else if (b.align === 'bottom') dy -= overH;

  ctx.save();
  if (filters.length) ctx.filter = filters.join(' ');

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const fx = col === 1 ? -1 : 1;
      const fy = row === 1 ? -1 : 1;
      ctx.save();
      ctx.beginPath();
      ctx.rect(col * cw, row * ch, cw, ch);
      ctx.clip();
      ctx.translate(col * cw + cw / 2, row * ch + ch / 2);
      ctx.scale(fx, fy);
      ctx.translate(dx, dy);
      if (rotate) ctx.rotate(rotate);
      ctx.drawImage(src, (-sw * scale) / 2, (-sh * scale) / 2, sw * scale, sh * scale);
      ctx.restore();
    }
  }

  ctx.restore();
}

/* -------------------------------------------------------------- visualizer */

/**
 * How many times the spectrum wraps around, whether alternate runs mirror, and
 * where on the circle the first run starts (radians from the top, clockwise).
 *
 * Mirrored runs only close into a symmetric shape when there is an even number
 * of them: with three, the third run ends on the treble right next to where
 * the first starts on the bass, and that seam is a jump. "3-way" is therefore
 * six half-runs — three lobes, each symmetric in itself.
 *
 * The turned ones repeat a run without mirroring it, as the reference does:
 * "across" twice, 180° apart, from the upper left; "3-turn" three times, 120°
 * apart, from 60° left of the top. Both run anticlockwise (`dir` −1): measured
 * on the same song, the reference's bass sits at 300° and 120° on "across",
 * a few percent into the run from −45° going left — clockwise would have put
 * it near the top. On a flat shape "across" stays two mirrored runs.
 */
function symmetry(reflection: Visualizer['shape']['reflection'], shape: Visualizer['shape']['shape']) {
  switch (reflection) {
    case 'none':
      return { segments: 1, mirror: false, start: 0, dir: 1 };
    case 'vertical':
      return { segments: 2, mirror: true, start: 0, dir: 1 };
    case 'across':
      return shape === 'circle'
        ? { segments: 2, mirror: false, start: -Math.PI / 4, dir: -1 }
        : { segments: 2, mirror: true, start: 0, dir: 1 };
    case '3-way':
      return { segments: 6, mirror: true, start: 0, dir: 1 };
    case '3-turn':
      return { segments: 3, mirror: false, start: -Math.PI / 3, dir: -1 };
    case '4-way':
      return { segments: 4, mirror: true, start: 0, dir: 1 };
  }
}

type Geom = {
  perSegment: number;
  segments: number;
  mirror: boolean;
  /** Where the first run starts on a circle, radians clockwise from the top. */
  start: number;
  /** 1 when the runs go clockwise, −1 anticlockwise. */
  dir: number;
  r0: number;
  len: number;
  W: number;
  H: number;
};

/**
 * Closed Catmull-Rom through the points. A polyline through eight tips looks
 * like a polygon; the same eight tips through a spline look like a petal, which
 * is the whole difference between the bar look and the neon blob look.
 */
function smoothLoop(path: Path2D, pts: [number, number][], tension = 1) {
  const n = pts.length;
  if (n < 3) return;
  path.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    path.bezierCurveTo(
      p1[0] + ((p2[0] - p0[0]) / 6) * tension,
      p1[1] + ((p2[1] - p0[1]) / 6) * tension,
      p2[0] - ((p3[0] - p1[0]) / 6) * tension,
      p2[1] - ((p3[1] - p1[1]) / 6) * tension,
      p2[0],
      p2[1],
    );
  }
  path.closePath();
}

/** Same, but for an open run of points. */
function smoothRun(path: Path2D, pts: [number, number][], tension = 1) {
  const n = pts.length;
  if (n < 3) return;
  path.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(n - 1, i + 2)];
    path.bezierCurveTo(
      p1[0] + ((p2[0] - p0[0]) / 6) * tension,
      p1[1] + ((p2[1] - p0[1]) / 6) * tension,
      p2[0] - ((p3[0] - p1[0]) / 6) * tension,
      p2[1] - ((p3[1] - p1[1]) / 6) * tension,
      p2[0],
      p2[1],
    );
  }
}

/**
 * Neon is not one glow: it is a wide dim halo, a tighter brighter one, then a
 * crisp core on top. Painting the same path three times is what sells it.
 */
function paintNeon(
  ctx: Ctx,
  path: Path2D,
  layer: VizLayer,
  color: string,
  stroke: number,
  unit: number,
  fill: boolean,
) {
  const strength = layer.neon / 100;
  if (strength > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.shadowColor = color;
    for (const [blur, alpha, width] of [
      [0.09, 0.22, 3.2],
      [0.045, 0.3, 1.9],
    ] as const) {
      ctx.shadowBlur = strength * unit * blur;
      ctx.globalAlpha = (layer.opacity / 100) * alpha * strength;
      if (fill) {
        ctx.fill(path, 'evenodd');
      } else {
        ctx.lineWidth = stroke * width;
        ctx.stroke(path);
      }
    }
    ctx.restore();
  }

  if (fill) {
    // evenodd matters for the ring style, which punches its own middle out.
    ctx.fill(path, 'evenodd');
  } else {
    ctx.lineWidth = stroke;
    ctx.stroke(path);
  }
}

type Shaped = Visualizer['shape'];

/** A layer's own shape settings win over the visualizer's where it has them. */
function resolveShape(sp: Shaped, custom: VizLayer['custom']): Shaped {
  return custom ? { ...sp, ...custom } : sp;
}

function barThickness(sp: Shaped, slot: number) {
  return Math.max(0.8, slot * (1 - sp.separation / 100) * (sp.barWidth / 50));
}

/**
 * Where a layer sits for the separation, front = 0. With two or three layers
 * the 'web' mode spaces them out (0 and 4, or 0, 2 and 4), so even a short
 * stack gets a back layer that is clearly rounder than the front one.
 */
function stackPosition(mode: LayerMode, index: number, count: number) {
  if (mode === 'web' && count === 2) return [0, 4][index] ?? index;
  if (mode === 'web' && count === 3) return [0, 2, 4][index] ?? index;
  return index;
}

/**
 * How slowly the pulse lets go after a kick (falling coefficient per frame).
 * Between kicks the jump is P(1 − k^T) and the mean P(1 − k^T)/(T(1 − k)), so
 * their ratio is T(1 − k). The reference's is 1.70/1.51 = 1.13 with a kick
 * every ~13 frames, which puts k at 0.9; 0.75 held half as much.
 */
const PULSE_HOLD = 0.9;

function drawVisualizer(
  ctx: Ctx,
  v: Visualizer,
  vizKey: string,
  media: MediaMap,
  f: Frame,
  W: number,
  H: number,
  s: Smoother,
) {
  if (!v.enabled || v.layers.length === 0) return;

  const unit = Math.min(W, H);
  const sp = v.shape;
  const mo = v.motion;
  const level = s.scalar('viz-level', f.bass, 0.6);
  const sep = sp.spread / 100;
  const separated = (sp.layerMode === 'web' || sp.layerMode === 'combo') && sep > 0;

  // Every layer's reading first: the bounce needs the front one before
  // anything is drawn.
  const read = v.layers.map((layer, index) => {
    const ls = resolveShape(sp, layer.custom);
    const { segments, mirror, start, dir } = symmetry(ls.reflection, ls.shape);
    const perSegment = Math.max(2, Math.round(ls.barCount / segments));
    const k = stackPosition(sp.layerMode, index, v.layers.length);
    // Each layer reads a frame further back, so the stack trails as an echo.
    const spectrum = mo.delay > 0 ? f.history(index * Math.round(mo.delay)) : f.spectrum;
    const source = sliceBand(sliceFor(spectrum, layer.range, f.linearBins), layer.band);

    // The wave style reads the samples themselves, signed around zero, so it
    // swings both ways from the base line instead of only growing out of it.
    const values =
      ls.style === 'wave'
        ? s.waveform(`${layer.id}:wave`, f.wave, perSegment, mo.smoothing / 100 + 0.05, mo.sensitivity / 100)
        : s.bands(layer.id, source, perSegment, {
            smoothing: mo.smoothing / 100,
            gain: mo.sensitivity / 100,
            reference: f.referenceFor(layer.range),
            curve: layer.custom?.curve ?? mo.curve,
            spatial: ls.smooth,
            // Behind the front layer the curve is widened and softened more
            // the further back it sits: sharp in front, rounded at the back.
            soften: separated && k > 0 ? Math.floor(4 * (k + 1) * sep) : 0,
            widen: separated && k > 0 ? Math.floor(4 * k * sep) : 0,
            // As the reference does: every circle closes the passes on
            // itself except the vertical one.
            wrap: ls.shape === 'circle' && ls.reflection !== 'vertical',
          });
    return { layer, ls, segments, mirror, start, dir, perSegment, values, k };
  });

  // The bounce follows the mean of the front layer's reading, which holds up
  // through a sustained passage, instead of the bass peak, which only spikes.
  // It also falls slower than the shape: measured on the same song, the
  // reference's pulse rose by the same amount on a kick but held twice as
  // much on average. It follows a kick up at once and lets go slowly.
  const front = read[0].values;
  let sum = 0;
  for (let i = 0; i < front.length; i++) sum += Math.abs(front[i]);
  const pulse = s.hold('viz-pulse', front.length ? sum / front.length : 0, PULSE_HOLD);

  let cx = W / 2 + (sp.x / 100) * W * 0.5;
  let cy = H / 2 + (sp.y / 100) * H * 0.5;

  if (mo.drift > 0) {
    cx += Math.sin(f.time * 0.3) * (mo.drift / 100) * W * 0.08;
    cy += Math.cos(f.time * 0.23) * (mo.drift / 100) * H * 0.08;
  }
  if (mo.rumble > 0) {
    const k = (mo.rumble / 100) * level * unit * 0.05;
    cx += (rand(f.time * 71) - 0.5) * k;
    cy += (rand(f.time * 113) - 0.5) * k;
  }

  const bounce = 1 + (mo.bounce / 100) * pulse;
  const radius = (sp.diameter / 100) * unit * 0.5 * bounce;
  const maxLen = (sp.waveHeight / 100) * unit * 0.3;

  ctx.save();
  ctx.translate(cx, cy);
  if (mo.spin) ctx.rotate((mo.spin * f.time * Math.PI) / 180);

  // Running offset per bar for the "stack" layer mode. Sized for the busiest
  // layer, since each one may carry its own point count.
  const stackBase = new Float32Array(Math.max(...read.map(r => r.perSegment)));

  ctx.save();
  // The fixed turn leaves the centre image upright; spin turns both.
  if (sp.rotation) ctx.rotate((sp.rotation * Math.PI) / 180);
  ctx.scale(sp.stretchX / 100, sp.stretchY / 100);

  // Painted back to front, so the layer at the top of the list is the one in
  // front. With a filled style the paint order is the whole story.
  const painted: (() => void)[] = [];

  read.forEach(({ layer, ls, segments, mirror, start, dir, perSegment, values, k }, index) => {
    const layerScale = sp.layerMode === 'scale' ? layer.scale / 100 : 1;
    // Combo makes each layer taller the further back it sits.
    const tall = sp.layerMode === 'combo' ? 1 + k * sep : 1;
    const geom: Geom = {
      perSegment,
      segments,
      mirror,
      start,
      dir,
      r0: (ls.diameter / 100) * unit * 0.5 * bounce * layerScale,
      len: (ls.waveHeight / 100) * unit * 0.3 * (layer.scale / 100) * tall,
      W,
      H,
    };

    const { path, stroke } =
      ls.shape === 'circle'
        ? circlePath(ls, values, geom, index, stackBase)
        : flatPath(ls, values, geom, index, stackBase);

    // A reactive layer swings towards its hit colour on the kick, on the
    // smoothed bass level that also drives the rumble.
    const color = layer.react?.on
      ? mixColor(layer.color, layer.react.color, level * (layer.react.amount / 100))
      : layer.color;
    // A layer with a turn of its own: the difference from the shared one.
    const turn = ((ls.rotation ?? sp.rotation) - sp.rotation) * (Math.PI / 180);

    painted.push(() => {
    ctx.save();
    if (turn) ctx.rotate(turn);
    ctx.globalAlpha = layer.opacity / 100;
    const style = fillOf(ctx, color, layer.gradient, (geom.r0 + geom.len) * 2);
    ctx.fillStyle = style;
    ctx.strokeStyle = style;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    applyShadow(ctx, v.effects.shadow, unit);
    // One glow colour for the whole stack, or each layer glowing in its own
    // (with its kick colour). One colour for all painted Eclipse's red back
    // layer purple and darkened every layer under a black inner glow.
    const glow = v.effects.glow.perLayer ? { ...v.effects.glow, color } : v.effects.glow;
    const inner = glow.on && glow.type === 'inner';
    if (glow.on && !inner) applyGlow(ctx, glow, unit);

    paintNeon(ctx, path, layer, color, stroke, unit, stroke === 0);

    // Inner glow lights the inside of the edges and nothing outside them. It
    // used to come with the outer halo as well, which bloated every look that
    // asked for it.
    if (inner) {
      clearShadow(ctx);
      if (stroke === 0) {
        // A wide soft band along the edge, cut to the inside of the shape.
        ctx.save();
        ctx.clip(path, 'evenodd');
        applyGlow(ctx, glow, unit);
        ctx.globalAlpha = (layer.opacity / 100) * Math.min(1, 0.4 * (glow.scale / 100));
        ctx.strokeStyle = glow.color;
        ctx.lineWidth = Math.max(1, ctx.shadowBlur);
        ctx.stroke(path);
        ctx.restore();
      } else {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = (layer.opacity / 100) * (glow.scale / 200);
        ctx.stroke(path);
      }
    }

    ctx.restore();
    clearShadow(ctx);
    });
  });

  for (let i = painted.length - 1; i >= 0; i--) painted[i]();
  ctx.restore();

  // Fire is a halo in the front layer's own colour, rising with the same
  // reading as the bounce. A fixed orange halo inflated every look it was on.
  if (v.effects.fire > 0) {
    const heat = Math.min(1, (v.effects.fire / 100) * (0.3 + pulse));
    const hue = /^#[0-9a-f]{6}$/i.test(read[0].layer.color) ? read[0].layer.color : '#ff7a1a';
    const g = ctx.createRadialGradient(0, 0, radius * 0.55, 0, 0, radius + maxLen);
    g.addColorStop(0, withAlpha(hue, 0));
    g.addColorStop(0.55, withAlpha(hue, heat * 0.3));
    g.addColorStop(1, withAlpha(hue, 0));
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, radius + maxLen, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // The centre image goes on top, so a filled shape is a disc behind the logo
  // rather than a disc over it.
  const centre = media.images.get(vizKey);
  if (centre && sp.shape === 'circle') {
    const iw = (centre as HTMLImageElement).naturalWidth || 1;
    const ih = (centre as HTMLImageElement).naturalHeight || 1;
    const target = radius * 2 * (sp.imageSize / 100);
    const k = Math.min(target / iw, target / ih);
    ctx.save();
    if (v.effects.logoGlow) applyGlow(ctx, { ...v.effects.glow, on: true }, unit);
    ctx.drawImage(centre, (-iw * k) / 2, (-ih * k) / 2, iw * k, ih * k);
    ctx.restore();
    clearShadow(ctx);
  }

  ctx.restore();
}

/** The slice of the spectrum a layer listens to. */
function sliceBand(src: Uint8Array, band: { from: number; to: number }) {
  const len = src.length;
  const from = Math.min(len - 1, Math.max(0, Math.floor((band.from / 100) * len)));
  const to = Math.min(len, Math.max(from + 1, Math.ceil((band.to / 100) * len)));
  return src.subarray(from, to);
}

type Shape = { path: Path2D; stroke: number };

function circlePath(
  sp: Shaped,
  values: Float32Array,
  g: Geom,
  index: number,
  stackBase: Float32Array,
): Shape {
  // Mirrored runs share their end points: forward the run stops one short, and
  // the reversed run that follows starts on that last point. Then the axis of
  // symmetry passes through a point — the bass at the top, the treble where
  // two runs meet — instead of between two copies of it, which put the axis
  // half a slot off the vertical and tilted the whole shape.
  const run = g.mirror ? g.perSegment - 1 : g.perSegment;
  const total = run * g.segments;
  const step = (Math.PI * 2) / total;
  const slot = (Math.PI * 2 * g.r0) / total;
  const thickness = barThickness(sp, slot);
  const half = thickness / 2;
  const height = heightOf(sp, values, g);

  // Every bar goes into one path: canvas applies the shadow (the glow) once per
  // fill, so batching turns N expensive blur passes into a single one.
  const path = new Path2D();
  const tips: [number, number][] = [];
  let inner = g.r0;

  for (let seg = 0; seg < g.segments; seg++) {
    const flip = g.mirror && seg % 2 === 1;

    for (let i = 0; i < run; i++) {
      // Mirrored runs read the spectrum backwards — that is what makes the
      // shape symmetric instead of merely repeated.
      const slotIndex = flip ? g.perSegment - 1 - i : i;
      const value = values[slotIndex];
      const angle = g.dir * (seg * run + i) * step - Math.PI / 2 + g.start;

      const base = sp.layerMode === 'stack' && index > 0 ? g.r0 + stackBase[slotIndex] : g.r0;
      if (base < inner) inner = base;

      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const outer = base + height(value);
      tips.push([cos * outer, sin * outer]);

      if (sp.style === 'bar') {
        const nx = -sin * half;
        const ny = cos * half;
        const ix = cos * base;
        const iy = sin * base;
        const ox = cos * outer;
        const oy = sin * outer;
        path.moveTo(ix + nx, iy + ny);
        path.lineTo(ox + nx, oy + ny);
        path.lineTo(ox - nx, oy - ny);
        path.lineTo(ix - nx, iy - ny);
        path.closePath();
      } else if (sp.style === 'point') {
        path.moveTo(cos * outer + half, sin * outer);
        path.arc(cos * outer, sin * outer, half, 0, Math.PI * 2);
      }
    }
  }

  if (sp.style === 'solid') {
    tips.forEach(([x, y], i) => (i === 0 ? path.moveTo(x, y) : path.lineTo(x, y)));
    path.closePath();
    // Punch out the middle so it reads as a ring — unless the look wants the
    // disc, with the centre image drawn over it.
    if (sp.hollow !== false) path.arc(0, 0, inner, 0, Math.PI * 2, true);
  } else if (sp.style === 'line' || sp.style === 'wave') {
    // A spline through the tips instead of straight segments: with few points
    // and mirrored runs this is what turns a polygon into a petal.
    smoothLoop(path, tips);
  } else if (sp.style === 'blob') {
    smoothLoop(path, tips);
    // Hollow just inside the base radius. Behind a logo it makes no difference;
    // without one it reads as a thick organic ring instead of a solid disc.
    if (sp.hollow !== false) path.arc(0, 0, inner * 0.92, 0, Math.PI * 2, true);
  }

  if (sp.layerMode === 'stack') {
    for (let i = 0; i < g.perSegment; i++) {
      stackBase[i] = (index > 0 ? stackBase[i] : 0) + height(values[i]);
    }
  }

  return { path, stroke: sp.style === 'line' || sp.style === 'wave' ? thickness : 0 };
}

/**
 * How far each point stands out from where it starts.
 *
 * Inverted, a layer rests on its base and stands out where it is quiet: each
 * point rises by what it falls short of the layer's own peak in that frame,
 * so the loudest point stays on the base and the rest opens out around it.
 * Measured on the reference's recordings, an inverted look sits inside the
 * logo while the bass is quiet, grows with the bass like any other, stays
 * pulled in towards the logo right where the bass is, and in a combo the
 * taller layers behind show outside the front one. Grown in from the base, it
 * all sat under the logo; resting at full height, it was twice the size.
 * The wave style reads signed samples, so there inverting just flips them.
 */
function heightOf(sp: Shaped, values: Float32Array, g: Geom) {
  if (!sp.invert) return (value: number) => value * g.len;
  if (sp.style === 'wave') return (value: number) => -value * g.len;
  let peak = 0;
  for (let i = 0; i < g.perSegment; i++) peak = Math.max(peak, values[i]);
  return (value: number) => (peak - value) * g.len;
}

function flatPath(
  sp: Shaped,
  values: Float32Array,
  g: Geom,
  index: number,
  stackBase: Float32Array,
): Shape {
  const width = g.W * 0.82;
  // "vertical" mirrors each bar up and down; "4×" does that to a run mirrored
  // left and right — four mirrored quarters, the reference's flat "combo".
  // The others repeat the run across the width. The count is every mark
  // drawn, both ways included.
  const bothWays = sp.reflection === 'vertical' || sp.reflection === '4-way';
  const runs = sp.reflection === 'vertical' ? 1 : sp.reflection === '4-way' ? 2 : g.segments;
  const total = g.perSegment * runs;
  const slot = width / total;
  const thickness = barThickness(sp, slot);
  // Up the screen. Inverted keeps the direction and changes the height.
  const dir = -1;
  const height = heightOf(sp, values, g);
  const path = new Path2D();
  const tips: [number, number][] = [];

  for (let seg = 0; seg < runs; seg++) {
    const flip = g.mirror && seg % 2 === 1;

    for (let i = 0; i < g.perSegment; i++) {
      const slotIndex = flip ? g.perSegment - 1 - i : i;
      const value = values[slotIndex];
      const x = -width / 2 + (seg * g.perSegment + i) * slot + slot / 2;

      const base = (sp.layerMode === 'stack' && index > 0 ? stackBase[slotIndex] : 0) * dir;
      const length = height(value);
      const tip = base + length * dir;
      tips.push([x, tip]);

      if (sp.style === 'bar') {
        path.rect(x - thickness / 2, Math.min(base, tip), thickness, length);
        if (bothWays) path.rect(x - thickness / 2, Math.min(-base, -tip), thickness, length);
      } else if (sp.style === 'point') {
        path.moveTo(x + thickness / 2, tip);
        path.arc(x, tip, thickness / 2, 0, Math.PI * 2);
        if (bothWays) {
          path.moveTo(x + thickness / 2, -tip);
          path.arc(x, -tip, thickness / 2, 0, Math.PI * 2);
        }
      }
    }
  }

  if (sp.style === 'solid' || sp.style === 'blob') {
    const trace = (sign: number) => {
      const run: [number, number][] = tips.map(([x, y]) => [x, y * sign]);
      path.moveTo(run[0][0], 0);
      if (sp.style === 'blob') smoothRun(path, run);
      else for (const [x, y] of run) path.lineTo(x, y);
      path.lineTo(run[run.length - 1][0], 0);
      path.closePath();
    };
    trace(1);
    if (bothWays) trace(-1);
  } else if (sp.style === 'line' || sp.style === 'wave') {
    smoothRun(path, tips);
    if (bothWays) smoothRun(path, tips.map(([x, y]) => [x, -y] as [number, number]));
  }

  if (sp.layerMode === 'stack') {
    for (let i = 0; i < g.perSegment; i++) {
      stackBase[i] = (index > 0 ? stackBase[i] : 0) + height(values[i]);
    }
  }

  return { path, stroke: sp.style === 'line' || sp.style === 'wave' ? thickness : 0 };
}

/* ------------------------------------------------------------- progresso */

/** The progress bar. How full it is comes from the time and the span alone. */
function drawProgress(ctx: Ctx, bar: ProgressBar, context: SceneContext, time: number, W: number, H: number) {
  if (!bar.on) return;
  const done = progressAt(time, context.range, context.spans, bar.scope);
  const unit = Math.min(W, H);
  const thick = Math.max(1, (bar.height / 1080) * unit);
  const cx = W / 2 + (bar.x / 100) * W * 0.5;
  const cy = H / 2 + (bar.y / 100) * H * 0.5;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineWidth = thick;

  const rest = new Path2D();
  const fill = new Path2D();
  let knob: [number, number] | null = null;

  if (bar.style === 'ring') {
    const r = ((bar.width / 100) * unit) / 2;
    const top = -Math.PI / 2;
    rest.arc(cx, cy, r, 0, Math.PI * 2);
    if (done > 0) fill.arc(cx, cy, r, top, top + done * Math.PI * 2);
    const a = top + done * Math.PI * 2;
    knob = [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  } else {
    const w = (bar.width / 100) * W;
    const x0 = cx - w / 2;
    if (bar.style === 'segments') {
      // Fixed cells, lit as the bar passes them; the cell being crossed lights partially.
      const cells = 40;
      const gap = w / cells;
      const cell = gap * 0.62;
      for (let i = 0; i < cells; i++) {
        const x = x0 + i * gap + (gap - cell) / 2;
        rest.rect(x, cy - thick / 2, cell, thick);
        const lit = Math.min(1, Math.max(0, done * cells - i));
        if (lit > 0) fill.rect(x, cy - thick / 2, cell * lit, thick);
      }
    } else {
      rest.moveTo(x0, cy);
      rest.lineTo(x0 + w, cy);
      if (done > 0) {
        fill.moveTo(x0, cy);
        fill.lineTo(x0 + w * done, cy);
      }
      knob = [x0 + w * done, cy];
    }
  }

  const stroked = bar.style !== 'segments';
  ctx.globalAlpha = bar.restOpacity / 100;
  ctx.strokeStyle = bar.rest;
  ctx.fillStyle = bar.rest;
  if (stroked) ctx.stroke(rest);
  else ctx.fill(rest);

  ctx.globalAlpha = 1;
  ctx.strokeStyle = bar.color;
  ctx.fillStyle = bar.color;
  applyGlow(ctx, bar.glow, unit);
  if (stroked) ctx.stroke(fill);
  else ctx.fill(fill);
  if (bar.knob && knob) {
    ctx.beginPath();
    ctx.arc(knob[0], knob[1], thick * 1.15, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/* ----------------------------------------------------------- imagem e texto */

function drawImageEl(
  ctx: Ctx,
  el: ImageEl,
  media: MediaMap,
  level: number,
  time: number,
  W: number,
  H: number,
  shown = 1,
) {
  const img = media.images.get(el.id);
  if (!img || el.opacity <= 0 || shown <= 0) return;

  const iw = (img as HTMLImageElement).naturalWidth || 1;
  const ih = (img as HTMLImageElement).naturalHeight || 1;
  const target = (el.size / 100) * Math.min(W, H) * (1 + (el.pulse / 100) * level);
  const k = Math.min(target / iw, target / ih);
  const dw = iw * k;
  const dh = ih * k;

  ctx.save();
  ctx.globalAlpha = (el.opacity / 100) * shown;
  ctx.translate(W / 2 + (el.x / 100) * W * 0.5, H / 2 + (el.y / 100) * H * 0.5);
  if (el.rotation) ctx.rotate((el.rotation * Math.PI) / 180);
  if (el.spin) ctx.rotate((el.spin * time * Math.PI) / 180);
  applyGlow(ctx, el.glow, Math.min(W, H));
  if (el.circle) {
    ctx.beginPath();
    ctx.arc(0, 0, Math.min(dw, dh) / 2, 0, Math.PI * 2);
    ctx.clip();
  }
  ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}

/** What a block of text is drawn with — a text element, or a lyric line. */
type TextLook = Omit<TextEl, 'id' | 'name' | 'text'>;

function setFont(ctx: Ctx, el: TextLook, size: number) {
  ctx.font = `${el.italic ? 'italic ' : ''}${el.bold ? 700 : 400} ${size}px "${el.font}", sans-serif`;
  ctx.textAlign = el.anchor;
  ctx.textBaseline = 'middle';
  ctx.letterSpacing = `${(el.letterSpacing / 100) * size}px`;
}

/**
 * Paints rows of text centred on the current origin, with the element's
 * gradient, shadow and glow. `sweep` paints a second colour over the first
 * part of the text — the karaoke fill — measured across all rows in reading
 * order.
 */
function paintRows(
  ctx: Ctx,
  el: TextLook,
  rows: string[],
  size: number,
  unit: number,
  sweep?: { progress: number; color: string },
) {
  const lineStep = size * el.lineHeight;
  const top = -((rows.length - 1) * lineStep) / 2;
  const widths = rows.map(l => ctx.measureText(l).width);
  const widest = Math.max(1, ...widths);
  const span = Math.abs(Math.cos((el.gradient.angle * Math.PI) / 180)) * widest +
    Math.abs(Math.sin((el.gradient.angle * Math.PI) / 180)) * lineStep * rows.length;
  const paint = fillOf(ctx, el.color, el.gradient, span);

  const write = () => rows.forEach((line, i) => ctx.fillText(line, 0, top + i * lineStep));

  // Shadow and glow are painted as separate passes so neither tints the letters.
  ctx.fillStyle = paint;
  if (el.shadow.on) {
    applyShadow(ctx, el.shadow, unit);
    write();
    clearShadow(ctx);
  }
  if (el.glow.on) {
    applyGlow(ctx, el.glow, unit);
    write();
    clearShadow(ctx);
  }
  write();

  if (sweep && sweep.progress > 0) {
    const total = widths.reduce((n, w) => n + w, 0);
    let left = sweep.progress * total;
    ctx.fillStyle = sweep.color;
    rows.forEach((line, i) => {
      if (left <= 0) return;
      const w = widths[i];
      const x0 = el.anchor === 'left' ? 0 : el.anchor === 'right' ? -w : -w / 2;
      const y = top + i * lineStep;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0 - size, y - lineStep / 2, Math.min(w, left) + size * (left >= w ? 2 : 1), lineStep);
      ctx.clip();
      ctx.fillText(line, 0, y);
      ctx.restore();
      left -= w;
    });
  }
}

function drawTextEl(
  ctx: Ctx,
  el: TextEl,
  text: string,
  level: number,
  W: number,
  H: number,
  shown = 1,
) {
  if (el.opacity <= 0 || !text || shown <= 0) return;

  const unit = Math.min(W, H);
  const size = (el.size / 1080) * unit * (1 + (el.pulse / 100) * level);

  ctx.save();
  ctx.globalAlpha = (el.opacity / 100) * shown;
  ctx.translate(W / 2 + (el.x / 100) * W * 0.5, H / 2 + (el.y / 100) * H * 0.5);
  setFont(ctx, el, size);
  paintRows(ctx, el, text.split('\n'), size, unit);
  ctx.letterSpacing = '0px';
  ctx.restore();
}

/** Greedy word wrap at `max` pixels; explicit line breaks are kept. */
function wrap(ctx: Ctx, text: string, max: number) {
  const rows: string[] = [];
  for (const para of text.split('\n')) {
    let row = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = row ? `${row} ${word}` : word;
      if (row && ctx.measureText(next).width > max) {
        rows.push(row);
        row = word;
      } else {
        row = next;
      }
    }
    rows.push(row);
  }
  return rows;
}

/**
 * The lyric lines on screen at this moment. Which lines, how far through their
 * fade and how far the karaoke sweep has got all come from the time alone.
 */
function drawLyrics(
  ctx: Ctx,
  style: LyricStyle,
  lines: LyricLine[],
  time: number,
  level: number,
  W: number,
  H: number,
) {
  if (!style.on || style.opacity <= 0 || lines.length === 0) return;
  const visible = visibleLyrics(lines, time, style.fade);
  if (visible.length === 0) return;

  const unit = Math.min(W, H);
  const size = (style.size / 1080) * unit * (1 + (style.pulse / 100) * level);
  const max = Math.max(size * 2, (style.width / 100) * W);

  for (const v of visible) {
    const hidden = 1 - v.alpha;
    // Coming in from below and leaving upwards reads as the lyric moving on.
    const lift =
      style.transition === 'rise' ? (v.phase === 'out' ? -hidden : hidden) * size * 0.9 : 0;
    const zoom =
      style.transition === 'zoom' ? (v.phase === 'out' ? 1 + hidden * 0.12 : 0.82 + v.alpha * 0.18) : 1;

    ctx.save();
    ctx.globalAlpha = (style.opacity / 100) * v.alpha;
    ctx.translate(W / 2 + (style.x / 100) * W * 0.5, H / 2 + (style.y / 100) * H * 0.5 + lift);
    if (zoom !== 1) ctx.scale(zoom, zoom);
    setFont(ctx, style, size);
    paintRows(
      ctx,
      style,
      wrap(ctx, v.line.text, max),
      size,
      unit,
      style.karaoke ? { progress: v.progress, color: style.karaokeColor } : undefined,
    );
    ctx.letterSpacing = '0px';
    ctx.restore();
  }
}

/* -------------------------------------------------------------------- cena */

export function drawScene(
  ctx: Ctx,
  scene: Scene,
  f: Frame,
  media: MediaMap,
  s: Smoother,
  context: SceneContext = NO_CONTEXT,
) {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  drawBackdrop(ctx, scene.backdrop, media, f, W, H, s);
  ctx.restore();

  const level = s.scalar('scene-level', f.bass, 0.6);

  // Particles come out of the visualizer, not out of the middle of the canvas.
  // Move the ring to a corner and the burst has to follow it there.
  const sp = scene.visualizer.shape;
  const origin: [number, number] = scene.visualizer.enabled
    ? [W / 2 + (sp.x / 100) * W * 0.5, H / 2 + (sp.y / 100) * H * 0.5]
    : [W / 2, H / 2];

  for (const el of scene.particles) {
    const picture = el.shape === 'image' ? media.images.get(el.id) : undefined;
    drawParticles(ctx, el, f.time, f.travel, origin, W, H, picture);
  }

  drawVisualizer(ctx, scene.visualizer, `viz:${scene.id}`, media, f, W, H, s);

  // Folds the picture so far — backdrop, particles, visualizer — and leaves
  // everything that has to stay readable to be drawn on top of it.
  if (scene.post?.kaleido > 0) kaleidoscope(ctx, scene.post.kaleido, f.time);

  for (const el of scene.images) {
    drawImageEl(ctx, el, media, level, f.time, W, H, appearAlpha(el.appear, f.time, context.range));
  }

  if (scene.progress) drawProgress(ctx, scene.progress, context, f.time, W, H);

  const tokens = { time: f.time, spans: context.spans, range: context.range };
  for (const el of scene.texts) {
    const shown = appearAlpha(el.appear, f.time, context.range);
    if (shown > 0) drawTextEl(ctx, el, fillTokens(el.text, tokens), level, W, H, shown);
  }

  if (scene.lyrics) drawLyrics(ctx, scene.lyrics, context.lyrics, f.time, level, W, H);
}

/** Fade to and from black at the ends of the rendered span. */
function drawFade(ctx: Ctx, scene: Scene, f: Frame, context: SceneContext) {
  if (!scene.fade || (scene.fade.in <= 0 && scene.fade.out <= 0)) return;
  const dark = fadeLevel(f.time, context.range, scene.fade);
  if (dark <= 0) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = dark;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}

/**
 * Draws one frame, honouring motion blur. With trail on, the scene goes to a
 * scratch canvas and is composited at partial alpha — static parts settle at
 * full brightness while moving parts leave a decaying ghost.
 */
export function renderFrame(
  target: Ctx,
  scratch: Ctx | null,
  scene: Scene,
  f: Frame,
  media: MediaMap,
  s: Smoother,
  context: SceneContext = NO_CONTEXT,
) {
  const trail = scene.backdrop.motionBlur / 100;
  const post = postActive(scene.post);

  // Without motion blur or a finishing pass there is nothing to composite, so
  // the scene goes straight to the target and costs nothing extra.
  if ((trail <= 0.01 && !post) || !scratch) {
    drawScene(target, scene, f, media, s, context);
    drawFade(target, scene, f, context);
    return;
  }

  drawScene(scratch, scene, f, media, s, context);

  target.save();
  // Motion blur keeps part of the previous frame: static areas settle at full
  // brightness while moving ones leave a decaying ghost.
  if (trail > 0.01) target.globalAlpha = 1 - trail * 0.92;

  if (post) {
    const level = s.scalar('post-level', f.bass, 0.55);
    applyPost(target, scratch.canvas, scene.post, f.time, level);
  } else {
    target.drawImage(scratch.canvas, 0, 0);
  }

  target.restore();
  // Last, over the finishing pass too: a fade from black that lets a flash or
  // light rays through is not a fade from black.
  drawFade(target, scene, f, context);
}
