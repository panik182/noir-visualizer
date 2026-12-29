// The finishing pass: effects applied to the whole frame once everything else
// is drawn. Every one is deterministic in `time`, so seeking backwards and
// exporting out of order give exactly the same picture as playing straight
// through.
//
// Deliberately absent: posterize and datamosh. Both need per-pixel access, and
// reading pixels back is the single most expensive thing this app does — it
// would cost more than every other effect here put together.
import type { Post } from './types';

type Ctx = CanvasRenderingContext2D;

export const postActive = (p: Post) =>
  p.grain > 0 ||
  p.scanlines > 0 ||
  p.chromatic > 0 ||
  p.glitch > 0 ||
  p.flash > 0 ||
  p.zoomBlur > 0 ||
  p.rays > 0 ||
  p.pixelate > 0 ||
  p.ripple > 0;

function rand(x: number) {
  const v = Math.sin(x * 127.1) * 43758.5453;
  return v - Math.floor(v);
}

/* ------------------------------------------------------------------ buffers */

type Pool = { a: HTMLCanvasElement; b: HTMLCanvasElement; c: HTMLCanvasElement };

const pools = new WeakMap<Ctx, Pool>();

function poolFor(target: Ctx, w: number, h: number): Pool {
  let pool = pools.get(target);
  if (!pool) {
    pool = {
      a: document.createElement('canvas'),
      b: document.createElement('canvas'),
      c: document.createElement('canvas'),
    };
    pools.set(target, pool);
  }
  for (const canvas of [pool.a, pool.b, pool.c]) {
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }
  return pool;
}

/* -------------------------------------------------------------- grão fixo */

let noiseTile: HTMLCanvasElement | null = null;

/** One tile of static, generated once and re-used with a moving offset. */
function grainTile() {
  if (noiseTile) return noiseTile;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const image = ctx.createImageData(size, size);
  for (let i = 0; i < image.data.length; i += 4) {
    const v = 120 + Math.random() * 135;
    image.data[i] = v;
    image.data[i + 1] = v;
    image.data[i + 2] = v;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  noiseTile = canvas;
  return canvas;
}

/* -------------------------------------------------------- passes de imagem */

function pixelate(dst: Ctx, src: CanvasImageSource, work: Ctx, amount: number, W: number, H: number) {
  const block = Math.max(2, Math.round((amount / 100) * Math.min(W, H) * 0.08));
  const w = Math.max(1, Math.round(W / block));
  const h = Math.max(1, Math.round(H / block));

  work.clearRect(0, 0, W, H);
  work.imageSmoothingEnabled = true;
  work.drawImage(src, 0, 0, w, h);

  dst.imageSmoothingEnabled = false;
  dst.drawImage(work.canvas, 0, 0, w, h, 0, 0, W, H);
  dst.imageSmoothingEnabled = true;
}

function zoomBlur(dst: Ctx, src: CanvasImageSource, amount: number, level: number, W: number, H: number) {
  const strength = (amount / 100) * (0.25 + level * 0.75);
  const steps = 6;

  dst.drawImage(src, 0, 0);
  dst.save();
  dst.globalAlpha = 0.5;
  for (let i = 1; i <= steps; i++) {
    const scale = 1 + (strength * 0.12 * i) / steps;
    const w = W * scale;
    const h = H * scale;
    dst.globalAlpha = (0.55 * (steps - i + 1)) / steps / 2;
    dst.drawImage(src, (W - w) / 2, (H - h) / 2, w, h);
  }
  dst.restore();
}

function glitch(
  dst: Ctx,
  src: CanvasImageSource,
  amount: number,
  time: number,
  level: number,
  W: number,
  H: number,
) {
  dst.drawImage(src, 0, 0);

  // Only tear on loud moments, and hold each tear for a couple of frames so it
  // reads as a glitch rather than as noise.
  const beat = 0.25 + level;
  const tick = Math.floor(time * 12);
  const slices = Math.round((amount / 100) * 10 * beat);

  for (let i = 0; i < slices; i++) {
    const seed = tick * 31 + i * 17;
    const y = rand(seed) * H;
    const h = (0.01 + rand(seed + 1) * 0.06) * H;
    const dx = (rand(seed + 2) - 0.5) * (amount / 100) * W * 0.25 * beat;
    dst.drawImage(src, 0, y, W, h, dx, y, W, h);
  }
}

function chromatic(
  dst: Ctx,
  src: CanvasImageSource,
  pool: Pool,
  amount: number,
  level: number,
  W: number,
  H: number,
) {
  const shift = (amount / 100) * W * 0.012 * (0.3 + level);
  if (shift < 0.4) {
    dst.drawImage(src, 0, 0);
    return;
  }

  // Split the frame into "red" and "cyan" copies, then lay them back down with
  // opposite offsets. Multiply isolates the channels without reading pixels.
  const split = (canvas: HTMLCanvasElement, tint: string) => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(src, 0, 0);
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    return canvas;
  };

  const red = split(pool.b, '#ff0000');
  const cyan = split(pool.c, '#00ffff');

  dst.save();
  dst.fillStyle = '#000000';
  dst.fillRect(0, 0, W, H);
  dst.globalCompositeOperation = 'lighter';
  dst.drawImage(red, shift, 0);
  dst.drawImage(cyan, -shift, 0);
  dst.restore();
}

const copies = new WeakMap<Ctx, HTMLCanvasElement>();

/**
 * Kaleidoscope, applied in place to what has been drawn so far. drawScene calls
 * it after the backdrop, particles and visualizer and before images, text,
 * lyrics and the progress bar — mirrored titles were unreadable when it ran
 * over the finished frame.
 *
 * One wedge of the frame is repeated around the centre, every other copy
 * mirrored so the seams meet. Only the circle that fits inside the frame is
 * sampled, scaled up to reach the corners: sampling the wedge at full radius
 * ran past the frame's edges and left the corners transparent. The wedge turns
 * slowly with the time — a pure function of it, like everything else.
 */
export function kaleidoscope(ctx: Ctx, slices: number, time: number) {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  let copy = copies.get(ctx);
  if (!copy) {
    copy = document.createElement('canvas');
    copies.set(ctx, copy);
  }
  if (copy.width !== W || copy.height !== H) {
    copy.width = W;
    copy.height = H;
  }
  const source = copy.getContext('2d');
  if (!source) return;
  source.clearRect(0, 0, W, H);
  source.drawImage(ctx.canvas, 0, 0);

  // Even, or the last mirrored copy does not meet the first.
  const n = Math.max(4, 2 * Math.round(slices / 2));
  const step = (Math.PI * 2) / n;
  const reach = Math.hypot(W, H) / 2 + 2;
  const zoom = reach / (Math.min(W, H) / 2);
  const turn = time * 0.06;
  // A hair of overlap so antialiased wedge edges do not leave hairline seams.
  const overlap = 0.004;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  for (let i = 0; i < n; i++) {
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(i * step);
    if (i % 2 === 1) ctx.scale(1, -1);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, reach, -step / 2 - overlap, step / 2 + overlap);
    ctx.closePath();
    ctx.clip();
    ctx.rotate(turn);
    ctx.scale(zoom, zoom);
    ctx.drawImage(copy, -W / 2, -H / 2, W, H);
    ctx.restore();
  }
  ctx.restore();
}

/* ------------------------------------------------------------- sobreposições */

function rays(dst: Ctx, amount: number, color: string, time: number, level: number, W: number, H: number) {
  const count = 14;
  const reach = Math.hypot(W, H);
  const cx = W / 2;
  const cy = H / 2;

  dst.save();
  dst.globalCompositeOperation = 'lighter';
  dst.globalAlpha = (amount / 100) * (0.12 + level * 0.25);
  dst.translate(cx, cy);
  dst.rotate(time * 0.05);

  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    // Uneven widths keep it from looking like a clock face.
    const width = (0.006 + rand(i) * 0.03) * Math.PI * 2;
    const gradient = dst.createLinearGradient(0, 0, Math.cos(angle) * reach, Math.sin(angle) * reach);
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, 'rgba(0,0,0,0)');

    dst.beginPath();
    dst.moveTo(0, 0);
    dst.arc(0, 0, reach, angle - width, angle + width);
    dst.closePath();
    dst.fillStyle = gradient;
    dst.fill();
  }
  dst.restore();
}

function ripple(dst: Ctx, amount: number, color: string, time: number, W: number, H: number) {
  const cx = W / 2;
  const cy = H / 2;
  const reach = Math.hypot(W, H) / 2;
  const rings = 3;
  const period = 1.6;

  dst.save();
  dst.globalCompositeOperation = 'lighter';
  dst.strokeStyle = color;

  for (let i = 0; i < rings; i++) {
    const phase = ((time / period) + i / rings) % 1;
    const radius = phase * reach;
    if (radius < 1) continue;
    dst.globalAlpha = (amount / 100) * 0.5 * (1 - phase) ** 2;
    // Pixels of a 1080-line frame, so the rings keep their weight at any size.
    dst.lineWidth = Math.max(1, (amount / 100) * 6 * (1 - phase) * (Math.min(W, H) / 1080));
    dst.beginPath();
    dst.arc(cx, cy, radius, 0, Math.PI * 2);
    dst.stroke();
  }
  dst.restore();
}

function flash(dst: Ctx, amount: number, color: string, level: number, W: number, H: number) {
  // Squared so quiet passages stay dark and only real hits punch.
  const alpha = (amount / 100) * level ** 3 * 0.9;
  if (alpha < 0.004) return;
  dst.save();
  dst.globalCompositeOperation = 'lighter';
  dst.globalAlpha = alpha;
  dst.fillStyle = color;
  dst.fillRect(0, 0, W, H);
  dst.restore();
}

function scanlines(dst: Ctx, amount: number, W: number, H: number) {
  const gap = Math.max(2, Math.round(H / 400));
  dst.save();
  dst.globalAlpha = (amount / 100) * 0.5;
  dst.fillStyle = '#000000';
  for (let y = 0; y < H; y += gap * 2) dst.fillRect(0, y, W, gap);
  dst.restore();
}

function grain(dst: Ctx, amount: number, time: number, W: number, H: number) {
  const tile = grainTile();
  const tick = Math.floor(time * 24);
  dst.save();
  dst.globalCompositeOperation = 'overlay';
  dst.globalAlpha = (amount / 100) * 0.35;
  const pattern = dst.createPattern(tile, 'repeat');
  if (pattern) {
    dst.translate(-rand(tick) * tile.width, -rand(tick + 7) * tile.height);
    dst.fillStyle = pattern;
    dst.fillRect(0, 0, W + tile.width, H + tile.height);
  }
  dst.restore();
}

/* ------------------------------------------------------------------ pipeline */

/**
 * Draws `src` onto `target`, running whichever passes are switched on.
 * Geometry passes chain through a ping-pong buffer; overlays land on top.
 */
export function applyPost(
  target: Ctx,
  src: HTMLCanvasElement,
  post: Post,
  time: number,
  level: number,
) {
  const W = target.canvas.width;
  const H = target.canvas.height;
  const pool = poolFor(target, W, H);

  let current: CanvasImageSource = src;

  const into = (canvas: HTMLCanvasElement, run: (ctx: Ctx) => void) => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);
    run(ctx);
    current = canvas;
  };

  if (post.pixelate > 0) {
    into(pool.a, ctx => pixelate(ctx, current, pool.b.getContext('2d') as Ctx, post.pixelate, W, H));
  }
  if (post.zoomBlur > 0) {
    const source = current;
    into(pool.b === current ? pool.a : pool.b, ctx => zoomBlur(ctx, source, post.zoomBlur, level, W, H));
  }
  if (post.glitch > 0) {
    const source = current;
    into(pool.a === current ? pool.b : pool.a, ctx =>
      glitch(ctx, source, post.glitch, time, level, W, H),
    );
  }

  // Chromatic split writes straight to the target: it is the last geometry pass
  // and needs two scratch buffers of its own.
  if (post.chromatic > 0) {
    chromatic(target, current, pool, post.chromatic, level, W, H);
  } else {
    target.drawImage(current, 0, 0);
  }

  if (post.rays > 0) rays(target, post.rays, post.raysColor, time, level, W, H);
  if (post.ripple > 0) ripple(target, post.ripple, post.rippleColor, time, W, H);
  if (post.flash > 0) flash(target, post.flash, post.flashColor, level, W, H);
  if (post.scanlines > 0) scanlines(target, post.scanlines, W, H);
  if (post.grain > 0) grain(target, post.grain, time, W, H);
}
