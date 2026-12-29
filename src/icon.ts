// Draws the app icon and hands the PNGs to the build tooling (?icon=1).
// Kept as code so the mark can be regenerated instead of living as a binary
// nobody can edit.

const SIZES = [16, 24, 32, 48, 64, 128, 256];

function draw(size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('sem contexto');

  const s = size / 256;

  // Matte near-black tile with a hairline edge, same as the app chrome.
  const bg = ctx.createLinearGradient(0, 0, size, size);
  bg.addColorStop(0, '#141419');
  bg.addColorStop(1, '#08080a');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, 56 * s);
  ctx.fill();

  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = Math.max(1, 2 * s);
  ctx.beginPath();
  ctx.roundRect(ctx.lineWidth / 2, ctx.lineWidth / 2, size - ctx.lineWidth, size - ctx.lineWidth, 56 * s);
  ctx.stroke();

  // A spectrum ring: the product, drawn as its own subject.
  const cx = size / 2;
  const cy = size / 2;
  const r0 = 52 * s;
  const bars = 40;
  const heights = [
    0.95, 0.5, 0.72, 0.34, 0.86, 0.44, 0.62, 0.28, 0.78, 0.4,
    0.55, 0.9, 0.36, 0.66, 0.3, 0.82, 0.46, 0.7, 0.32, 0.58,
  ];

  const paint = ctx.createLinearGradient(0, cy - 90 * s, 0, cy + 90 * s);
  paint.addColorStop(0, '#e04a66');
  paint.addColorStop(1, '#8e1f37');
  ctx.fillStyle = paint;

  const path = new Path2D();
  const thickness = Math.max(1, 7 * s);

  for (let i = 0; i < bars; i++) {
    // Mirrored halves, so the mark reads as symmetric at 16 px too.
    const half = i < bars / 2 ? i : bars - 1 - i;
    const len = (18 + heights[half % heights.length] * 58) * s;
    const angle = (i / bars) * Math.PI * 2 - Math.PI / 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const nx = (-sin * thickness) / 2;
    const ny = (cos * thickness) / 2;

    path.moveTo(cx + cos * r0 + nx, cy + sin * r0 + ny);
    path.lineTo(cx + cos * (r0 + len) + nx, cy + sin * (r0 + len) + ny);
    path.lineTo(cx + cos * (r0 + len) - nx, cy + sin * (r0 + len) - ny);
    path.lineTo(cx + cos * r0 - nx, cy + sin * r0 - ny);
    path.closePath();
  }
  ctx.fill(path);

  ctx.strokeStyle = 'rgba(224,74,102,0.55)';
  ctx.lineWidth = Math.max(1, 3 * s);
  ctx.beginPath();
  ctx.arc(cx, cy, r0 - 5 * s, 0, Math.PI * 2);
  ctx.stroke();

  return canvas.toDataURL('image/png');
}

export async function writeIcons() {
  for (const size of SIZES) {
    await window.noir.tools.writeIcon(size, draw(size));
    console.log(`ICON ${size}`);
  }
  console.log('ICON FIM');
}
