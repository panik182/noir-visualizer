import type { ParticleEl } from './types';

/**
 * Particles are computed from the frame time, never accumulated. Seeking
 * backwards or exporting out of order gives exactly the same picture as
 * playing straight through.
 *
 * Reactive emitters run on `travel` instead of the clock — the integral of the
 * burst speed, which is still a pure function of time. That is what lets a
 * kick throw the field outward dozens of times faster without any particle
 * jumping when you scrub.
 */

/** Deterministic pseudo-random in 0..1 from two integers. */
function rand(seed: number, salt: number) {
  const x = Math.sin(seed * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function shapePath(
  ctx: CanvasRenderingContext2D,
  shape: ParticleEl['shape'],
  size: number,
  angle: number,
) {
  switch (shape) {
    case 'star': {
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? size : size * 0.42;
        const a = angle + (i / 10) * Math.PI * 2 - Math.PI / 2;
        const fn = i === 0 ? ctx.moveTo : ctx.lineTo;
        fn.call(ctx, Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'note': {
      // Stem plus head — reads as a note at small sizes without a font.
      ctx.save();
      ctx.rotate(angle * 0.2);
      ctx.beginPath();
      ctx.ellipse(0, 0, size * 0.62, size * 0.46, -0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(size * 0.45, -size * 2.1, size * 0.22, size * 2.1);
      ctx.restore();
      break;
    }
    case 'line': {
      ctx.save();
      ctx.rotate(angle);
      ctx.fillRect(-size * 3, -size * 0.16, size * 6, size * 0.32);
      ctx.restore();
      break;
    }
    case 'smoke':
    case 'ember':
    case 'dot': {
      ctx.beginPath();
      ctx.arc(0, 0, size, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
  }
}

export function drawParticles(
  ctx: CanvasRenderingContext2D,
  el: ParticleEl,
  time: number,
  travel: number,
  origin: [number, number],
  W: number,
  H: number,
  picture?: CanvasImageSource,
) {
  if (el.count <= 0 || el.opacity <= 0) return;
  // An image particle with no picture loaded yet draws nothing rather than dots.
  if (el.shape === 'image' && !picture) return;

  // `travel` is the integral at full reaction. Since it is time plus the burst
  // term, any other amount comes straight out of it — no second pass over the
  // track to dial the strength down or push it past the default.
  const clock = time + (el.reaction / 100) * (travel - time);
  const speed = el.speed / 100;
  const spread = el.spread / 100;
  const diag = Math.hypot(W, H) / 2;
  const soft = el.shape === 'smoke';
  // Sizes are pixels of a 1080-line frame, like text. Raw pixels made the same
  // field twice as big in the preview as in the 1080p file, and half as big
  // again in a 4K export.
  const px = Math.min(W, H) / 1080;

  ctx.save();
  ctx.globalAlpha = el.opacity / 100;
  ctx.fillStyle = el.color;

  // Round shapes all share one path: the glow is a shadow pass, and canvas
  // charges for it once per fill rather than once per particle.
  const round = el.shape === 'dot' || el.shape === 'ember' || el.shape === 'smoke';
  const batch = round ? new Path2D() : null;

  if (el.glow && !soft) {
    ctx.shadowBlur = el.size * 3 * px;
    ctx.shadowColor = el.color;
  }
  if (soft) {
    ctx.filter = `blur(${Math.max(2, el.size * 0.9) * px}px)`;
    ctx.globalAlpha = (el.opacity / 100) * 0.5;
  }

  for (let i = 0; i < el.count; i++) {
    const seedA = rand(i, 1);
    const seedB = rand(i, 2);
    const seedC = rand(i, 3);
    const depth = 0.5 + seedC * 1.1;
    const size = el.size * depth * (soft ? 3 : 1) * px;

    // Each particle runs its own loop, offset so they never pulse together, and
    // the near ones travel faster than the far ones. That parallax is what makes
    // a field read as continuous drift rather than as a blinking grid.
    const life = (6 + seedA * 8) / depth;
    const phase = (clock * speed * 0.6 + seedB * life) % life;
    const progress = phase / life;

    let x: number;
    let y: number;
    // Perspective factor, 1 unless the emitter throws outward.
    let grow = 1;

    if (el.direction === 'out') {
      const angle = seedA * Math.PI * 2;
      // Pinhole projection rather than a flat radial slide: the particle
      // starts far away, and as z closes it accelerates and swells. A field
      // moving at a constant rate reads as a diagram; this reads as depth.
      const z = 1 - progress * 0.9;
      grow = 0.1 / z;
      const radius = grow * diag * spread;
      x = origin[0] + Math.cos(angle) * radius;
      y = origin[1] + Math.sin(angle) * radius;
    } else {
      const across = (seedB - 0.5) * spread + 0.5;
      const along = progress;
      switch (el.direction) {
        case 'right':
          x = along * W;
          y = across * H;
          break;
        case 'left':
          x = (1 - along) * W;
          y = across * H;
          break;
        case 'up':
          x = across * W;
          y = (1 - along) * H;
          break;
        default:
          x = across * W;
          y = along * H;
          break;
      }
      // Gentle sideways sway so straight directions do not look mechanical.
      const sway = Math.sin(clock * (0.4 + seedC) + seedA * 6) * size * 4;
      if (el.direction === 'up' || el.direction === 'down') x += sway;
      else y += sway;
    }

    // Fade in and out at the ends of the loop instead of popping.
    const fade = Math.min(1, progress * 6, (1 - progress) * 6);
    const drawn = size * grow;

    if (batch) {
      // Fading per particle would need its own fill; scaling the radius keeps
      // the same read at a fraction of the cost.
      const r = drawn * fade;
      if (r > 0.15) {
        batch.moveTo(x + r, y);
        batch.arc(x, y, r, 0, Math.PI * 2);
      }
      continue;
    }

    ctx.save();
    ctx.globalAlpha *= fade;
    ctx.translate(x, y);
    if (picture) {
      // Fitted into a square of the particle's size, turning slowly like the rest.
      const iw = (picture as HTMLImageElement).naturalWidth || 1;
      const ih = (picture as HTMLImageElement).naturalHeight || 1;
      const k = (drawn * 2.4) / Math.max(iw, ih);
      ctx.rotate((clock * (0.3 + seedC) + seedA * 6) * 0.25);
      ctx.drawImage(picture, (-iw * k) / 2, (-ih * k) / 2, iw * k, ih * k);
    } else {
      shapePath(ctx, el.shape, drawn, clock * (0.3 + seedC) + seedA * 6);
    }
    ctx.restore();
  }

  if (batch) ctx.fill(batch);

  ctx.restore();
}
