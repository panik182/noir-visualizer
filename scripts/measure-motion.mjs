// Measures how a circular spectrum moves with the music, from a video file:
// how fast it rises on a kick, how slowly it falls, whether it follows the
// bass or everything at once, and whether it throws out tips or inflates as a
// whole. Works on any recording with the sound in it — an export from the
// Noir or a screen recording of another tool — so two of them can be compared
// number for number on the same song.
//
//   node scripts/measure-motion.mjs <vídeo> [opções]
//     --from 10         começa em 10 s
//     --seconds 30      mede 30 s
//     --center 0.5,0.45 centro do círculo em fração da largura e altura
//                       (sem isso, o centro do que se mexe)
//     --crop L:A:X:Y    recorta antes de medir (pixels do vídeo, como o crop
//                       do ffmpeg) — para gravação de tela com a interface em volta
//     --label nome      nome no relatório
//     --out pasta       onde gravar <nome>.json e <nome>.png
//   node scripts/measure-motion.mjs --compare a.json b.json [...]
//   node scripts/measure-motion.mjs --compare pasta   (todos os .json dela)
//
// The video needs a still background: no zoom, shake, particles or moving
// backdrop. What it measures is how far the shape reaches beyond where it
// rests, and anything else that moves counts as shape.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { probe } from '../electron/ffmpeg.mjs';

const FPS = 30;
const RATE = 12000;
const RAYS = 360;

/* ------------------------------------------------------------- arguments */

const args = process.argv.slice(2);
const flag = name => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args[0] === '--compare') {
  compare(args.slice(1));
  process.exit(0);
}

const video = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!video || !fs.existsSync(video)) {
  console.error('uso: node scripts/measure-motion.mjs <vídeo> [--from s] [--seconds s] [--center x,y] [--label nome] [--out pasta]');
  console.error('     node scripts/measure-motion.mjs --compare a.json b.json');
  process.exit(1);
}
const from = Number(flag('from') ?? 0);
const seconds = Number(flag('seconds') ?? 30);
const label = flag('label') ?? path.basename(video).replace(/\.[^.]+$/, '');
const outDir = flag('out') ?? path.dirname(video);
const center = flag('center')?.split(',').map(Number);
const crop = flag('crop');
if (crop && !/^\d+:\d+:\d+:\d+$/.test(crop)) {
  console.error('--crop é largura:altura:x:y em pixels, ex.: 1080:1080:420:0');
  process.exit(1);
}

const ff = await probe(process.env.FFMPEG, Boolean(process.env.FFMPEG));
if (!ff) {
  console.error('ffmpeg não encontrado (aponte com FFMPEG=caminho\\ffmpeg.exe)');
  process.exit(1);
}

/* ----------------------------------------------------------------- decode */

function header(file) {
  return new Promise(resolve => {
    const p = spawn(ff.path, ['-hide_banner', '-nostdin', '-i', file], { windowsHide: true });
    let err = '';
    p.stderr.on('data', d => (err += d));
    p.on('close', () => resolve(err));
  });
}

/** Streams gray frames at 30 fps, `w`×`h`, calling `each(frame, index)`. */
function frames(w, h, each) {
  return new Promise((resolve, reject) => {
    const p = spawn(
      ff.path,
      [
        '-hide_banner', '-nostdin', '-loglevel', 'error',
        '-ss', String(from), '-t', String(seconds), '-i', video,
        '-an', '-vf', `${crop ? `crop=${crop},` : ''}fps=${FPS},scale=${w}:${h}:flags=area,format=gray`,
        '-f', 'rawvideo', '-',
      ],
      { windowsHide: true },
    );
    const size = w * h;
    let buf = Buffer.alloc(0);
    let index = 0;
    p.stdout.on('data', chunk => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= size) {
        each(buf.subarray(0, size), index++);
        buf = buf.subarray(size);
      }
    });
    p.stderr.on('data', d => process.stderr.write(d));
    p.on('error', reject);
    p.on('close', code => (code === 0 ? resolve(index) : reject(new Error(`ffmpeg saiu com ${code}`))));
  });
}

function audio() {
  return new Promise((resolve, reject) => {
    const p = spawn(
      ff.path,
      [
        '-hide_banner', '-nostdin', '-loglevel', 'error',
        '-ss', String(from), '-t', String(seconds), '-i', video,
        '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-',
      ],
      { windowsHide: true },
    );
    const parts = [];
    p.stdout.on('data', d => parts.push(d));
    p.on('error', reject);
    p.on('close', () => {
      const b = Buffer.concat(parts);
      resolve(new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4)));
    });
  });
}

/* ------------------------------------------------------------------ audio */

/** RBJ biquad, run in place over a copy. */
function biquad(x, type, freq, q = Math.SQRT1_2) {
  const w = (2 * Math.PI * freq) / RATE;
  const a = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  let b0, b1, b2;
  if (type === 'low') [b0, b1, b2] = [(1 - c) / 2, 1 - c, (1 - c) / 2];
  else [b0, b1, b2] = [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  const a0 = 1 + a;
  const a1 = -2 * c;
  const a2 = 1 - a;
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}

const percentile = (values, p) => {
  const s = Float64Array.from(values).sort();
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))] : 0;
};

/** Level per video frame in dB, then 0..1 between the quiet and loud ends of the clip. */
function envelope(x, count) {
  const per = RATE / FPS;
  const db = new Float64Array(count);
  for (let f = 0; f < count; f++) {
    let sum = 0;
    const a = Math.floor(f * per);
    const b = Math.min(x.length, Math.floor((f + 1) * per));
    for (let i = a; i < b; i++) sum += x[i] * x[i];
    db[f] = 10 * Math.log10(sum / Math.max(1, b - a) + 1e-10);
  }
  const lo = percentile(db, 10);
  const hi = percentile(db, 99);
  return { db, level: Array.from(db, v => Math.min(1, Math.max(0, (v - lo) / Math.max(1, hi - lo)))) };
}

/** Kicks: sharp rises of the bass level, at least 200 ms apart. */
function kicks(bassDb) {
  const rise = bassDb.map((v, i) => (i === 0 ? 0 : Math.max(0, v - bassDb[i - 1])));
  const threshold = Math.max(3, percentile(rise, 90));
  const out = [];
  for (let i = 2; i < rise.length - 1; i++) {
    if (rise[i] >= threshold && rise[i] >= rise[i - 1] && rise[i] >= rise[i + 1]) {
      if (out.length && i - out[out.length - 1] < 6) continue;
      out.push(i);
    }
  }
  return out;
}

/* ----------------------------------------------------------------- shape */

const info = await header(video);
const dims = crop ? [null, ...crop.split(':')] : /Video:.*?(\d{2,5})x(\d{2,5})/.exec(info);
if (!dims) {
  console.error('não achei a faixa de vídeo');
  process.exit(1);
}
const scale = 360 / Math.min(+dims[1], +dims[2]);
const W = Math.round((+dims[1] * scale) / 2) * 2;
const H = Math.round((+dims[2] * scale) / 2) * 2;
const unit = Math.min(W, H);

// Pass 1: what never changes (the resting picture) and what moves most.
const low = new Uint8Array(W * H).fill(255);
const sum = new Float64Array(W * H);
const sq = new Float64Array(W * H);
const count = await frames(W, H, frame => {
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i];
    if (v < low[i]) low[i] = v;
    sum[i] += v;
    sq[i] += v * v;
  }
});
if (count < FPS * 3) {
  console.error(`só ${count} quadros — o trecho é curto demais`);
  process.exit(1);
}

let cx = W / 2;
let cy = H / 2;
const spread = new Float64Array(W * H);
for (let i = 0; i < spread.length; i++) spread[i] = Math.sqrt(Math.max(0, sq[i] / count - (sum[i] / count) ** 2));
if (center) {
  cx = center[0] * W;
  cy = center[1] * H;
} else {
  const cut = percentile(spread, 95);
  let wx = 0, wy = 0, wt = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const s = spread[y * W + x];
      if (s < cut) continue;
      wx += x * s; wy += y * s; wt += s;
    }
  }
  if (wt > 0) {
    cx = wx / wt;
    cy = wy / wt;
  }
}

// Pass 2: per frame and per ray, the outermost point lit above the resting
// picture. Its distance past the resting edge is how far the shape reached.
const reach = Math.min(cx, W - cx, cy, H - cy) - 1;
const threshold = Math.max(14, percentile(spread, 99) * 0.6);
const cos = Float64Array.from({ length: RAYS }, (_, a) => Math.cos((a / RAYS) * 2 * Math.PI - Math.PI / 2));
const sin = Float64Array.from({ length: RAYS }, (_, a) => Math.sin((a / RAYS) * 2 * Math.PI - Math.PI / 2));
const outer = []; // per frame, Float32Array(RAYS) of radius in pixels (0 when nothing lit)
await frames(W, H, frame => {
  const r = new Float32Array(RAYS);
  for (let a = 0; a < RAYS; a++) {
    for (let d = Math.floor(reach); d > unit * 0.03; d--) {
      const x = Math.round(cx + cos[a] * d);
      const y = Math.round(cy + sin[a] * d);
      const i = y * W + x;
      if (frame[i] - low[i] >= threshold) {
        r[a] = d;
        break;
      }
    }
  }
  // Bars leave dark rays between them; take the widest of each 3° window.
  const filled = new Float32Array(RAYS);
  for (let a = 0; a < RAYS; a++) {
    filled[a] = Math.max(r[(a + RAYS - 1) % RAYS], r[a], r[(a + 1) % RAYS]);
  }
  outer.push(filled);
});

// The resting edge per ray: where it sits in the quietest tenth of the clip.
const rest = new Float32Array(RAYS);
for (let a = 0; a < RAYS; a++) {
  const lit = outer.map(f => f[a]).filter(v => v > 0);
  rest[a] = lit.length ? percentile(lit, 10) : 0;
}
// Movement as a fraction of the frame's short side, like the app's sizes.
const motion = outer.map(f => Float32Array.from(f, (v, a) => (v > 0 ? Math.max(0, v - rest[a]) / unit : 0)));

/* ---------------------------------------------------------------- metrics */

const pcm = await audio();
const n = motion.length;
const bass = envelope(biquad(biquad(pcm, 'high', 40), 'low', 150), n);
const mid = envelope(biquad(biquad(pcm, 'high', 300), 'low', 2000), n);
const high = envelope(biquad(pcm, 'high', 4000), n);

const size = motion.map(m => m.reduce((s, v) => s + v, 0) / RAYS);
const tips = motion.map(m => percentile(m, 95));
const spreadOut = motion.map((m, t) => m.filter(v => v > Math.max(0.01, tips[t] * 0.5)).length / RAYS);

const mean = v => v.reduce((s, x) => s + x, 0) / Math.max(1, v.length);
function correlate(a, b, lag) {
  const xs = [];
  const ys = [];
  for (let t = Math.max(0, lag); t < Math.min(a.length, b.length + lag); t++) {
    xs.push(a[t]);
    ys.push(b[t - lag]);
  }
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  return num / Math.sqrt(dx * dy || 1);
}
function follow(series, band) {
  let best = { lag: 0, r: -2 };
  for (let lag = -3; lag <= 12; lag++) {
    const r = correlate(series, band, lag);
    if (r > best.r) best = { lag, r };
  }
  return { r: +best.r.toFixed(3), atrasoMs: Math.round((best.lag * 1000) / FPS) };
}

// Kick response: from the frame before the kick to the peak, then back down.
// Crossings are interpolated between frames — whole frames are 33 ms steps,
// too coarse to tell two fast shapes apart.
const hits = kicks(bass.db);
const attack = [];
const fall = [];
const jump = [];
const crossing = (t, level) => {
  const a = size[t - 1];
  const b = size[t];
  return t - 1 + (b === a ? 1 : (level - a) / (b - a));
};
for (const k of hits) {
  const base = size[k - 1];
  let peak = k;
  for (let t = k; t < Math.min(n, k + 8); t++) if (size[t] > size[peak]) peak = t;
  const gain = size[peak] - base;
  if (gain < 0.005) continue;
  jump.push(gain);
  let up = k;
  while (up < peak && size[up] - base < gain * 0.9) up++;
  attack.push(crossing(up, base + gain * 0.9) - (k - 1));
  let down = peak + 1;
  while (down < n && size[down] - base > gain * 0.5) down++;
  if (down < n) fall.push(crossing(down, base + gain * 0.5) - peak);
}

const loud = bass.level.map((v, i) => v + mid.level[i]);
const quietCut = percentile(loud, 20);
const loudCut = percentile(loud, 80);
const quietSize = mean(size.filter((_, i) => loud[i] <= quietCut));
const loudSize = mean(size.filter((_, i) => loud[i] >= loudCut));

const steps = size.slice(1).map((v, i) => Math.abs(v - size[i]));

// Left against right, mirrored about the vertical. A reflection that copies
// one reading comes out at zero; one fed by two stereo channels does not.
const busy = percentile(size, 50);
const sides = motion
  .filter((_, t) => size[t] >= busy)
  .map(m => {
    let diff = 0;
    let all = 0;
    for (let a = 1; a < RAYS / 2; a++) {
      diff += Math.abs(m[a] - m[RAYS - a]);
      all += m[a] + m[RAYS - a];
    }
    return diff / Math.max(1e-6, all);
  });

// Where around the circle the bass shows up.
const sectors = [];
for (let s = 0; s < 36; s++) {
  const series = motion.map(m => {
    let v = 0;
    for (let a = s * 10; a < s * 10 + 10; a++) v += m[a];
    return v / 10;
  });
  sectors.push({
    graus: s * 10,
    grave: +correlate(series, bass.level, 1).toFixed(2),
    agudo: +correlate(series, high.level, 1).toFixed(2),
    media: +mean(series).toFixed(4),
  });
}

const ms = frames => Math.round((frames * 1000) / FPS);
const summary = {
  nome: label,
  arquivo: path.basename(video),
  trecho: { de: from, segundos: +(n / FPS).toFixed(1) },
  centro: [+(cx / W).toFixed(3), +(cy / H).toFixed(3)],
  batidas: hits.length,
  batidasMedidas: jump.length,
  subidaMs: jump.length ? ms(percentile(attack, 50)) : null,
  quedaMeiaVidaMs: fall.length ? ms(percentile(fall, 50)) : null,
  saltoNaBatida: jump.length ? +percentile(jump, 50).toFixed(4) : null,
  tamanhoMedio: +mean(size).toFixed(4),
  pontaMedia: +mean(tips).toFixed(4),
  destaqueDasPontas: +(mean(tips) / Math.max(1e-4, mean(size))).toFixed(2),
  partesQueSeMexem: +mean(spreadOut).toFixed(3),
  calmoSobreAlto: +(quietSize / Math.max(1e-4, loudSize)).toFixed(2),
  tremor: +(mean(steps) / Math.max(1e-4, mean(size))).toFixed(3),
  ladosDiferentes: +mean(sides).toFixed(3),
  segueGrave: follow(size, bass.level),
  segueMedio: follow(size, mid.level),
  segueAgudo: follow(size, high.level),
  ondeOGraveAparece: sectors
    .filter(s => s.grave >= Math.max(...sectors.map(x => x.grave)) - 0.1)
    .map(s => s.graus),
};

/* ----------------------------------------------------------------- output */

fs.mkdirSync(outDir, { recursive: true });
const base = path.join(outDir, label.replace(/[^\w.-]+/g, '_'));
fs.writeFileSync(
  `${base}.json`,
  `${JSON.stringify(
    {
      ...summary,
      setores: sectors,
      quadros: {
        tamanho: size.map(v => +v.toFixed(4)),
        ponta: tips.map(v => +v.toFixed(4)),
        grave: bass.level.map(v => +v.toFixed(3)),
        medio: mid.level.map(v => +v.toFixed(3)),
        agudo: high.level.map(v => +v.toFixed(3)),
        batidas: hits,
      },
    },
    null,
    1,
  )}\n`,
);
await chart(`${base}.png`);
report([summary]);
console.log(`\n${base}.json\n${base}.png`);

/**
 * The picture to check the measurement against: the resting frame with the
 * centre, the resting edge (blue) and the furthest reach (red) on top, and
 * under it the size of the shape over time (white) against the bass (orange)
 * with the detected kicks as ticks.
 */
async function chart(file) {
  const plotH = 160;
  const CW = W;
  const CH = H + plotH;
  const px = new Uint8Array(CW * CH * 3);
  const put = (x, y, r, g, b) => {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= CW || y >= CH) return;
    const i = (y * CW + x) * 3;
    px[i] = r; px[i + 1] = g; px[i + 2] = b;
  };
  for (let i = 0; i < W * H; i++) px.fill(low[i], i * 3, i * 3 + 3);
  const far = new Float32Array(RAYS);
  outer.forEach(f => f.forEach((v, a) => (far[a] = Math.max(far[a], v))));
  for (let a = 0; a < RAYS; a++) {
    if (rest[a] > 0) put(cx + cos[a] * rest[a], cy + sin[a] * rest[a], 60, 140, 255);
    if (far[a] > 0) put(cx + cos[a] * far[a], cy + sin[a] * far[a], 255, 60, 60);
  }
  for (let d = -5; d <= 5; d++) {
    put(cx + d, cy, 255, 255, 0);
    put(cx, cy + d, 255, 255, 0);
  }
  const top = Math.max(1e-4, ...size);
  const line = (series, peak, r, g, b) => {
    let last = null;
    for (let x = 0; x < CW; x++) {
      const t = Math.min(n - 1, Math.floor((x / CW) * n));
      const y = H + plotH - 4 - (series[t] / peak) * (plotH - 10);
      const [a, z] = last === null ? [y, y] : [Math.min(last, y), Math.max(last, y)];
      for (let v = a; v <= z; v++) put(x, v, r, g, b);
      last = y;
    }
  };
  line(bass.level, 1, 255, 150, 40);
  line(size, top, 255, 255, 255);
  for (const k of hits) {
    const x = (k / n) * CW;
    for (let y = H; y < H + 8; y++) put(x, y, 255, 150, 40);
  }
  await new Promise((resolve, reject) => {
    const p = spawn(
      ff.path,
      ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${CW}x${CH}`, '-i', '-', file],
      { windowsHide: true },
    );
    p.on('error', reject);
    p.on('close', resolve);
    p.stdin.end(Buffer.from(px.buffer));
  });
}

function report(list) {
  const rows = [
    ['batidas medidas', s => `${s.batidasMedidas}/${s.batidas}`],
    ['subida na batida', s => (s.subidaMs == null ? '—' : `${s.subidaMs} ms`)],
    ['queda (meia-vida)', s => (s.quedaMeiaVidaMs == null ? '—' : `${s.quedaMeiaVidaMs} ms`)],
    ['salto na batida', s => (s.saltoNaBatida == null ? '—' : `${(s.saltoNaBatida * 100).toFixed(1)}% da tela`)],
    ['tamanho médio', s => `${(s.tamanhoMedio * 100).toFixed(1)}% da tela`],
    ['destaque das pontas', s => `${s.destaqueDasPontas}× o tamanho médio`],
    ['partes que se mexem', s => `${(s.partesQueSeMexem * 100).toFixed(0)}% do círculo`],
    ['calmo / alto', s => `${s.calmoSobreAlto}`],
    ['tremor', s => `${s.tremor}`],
    ['esquerda ≠ direita', s => `${s.ladosDiferentes ?? '—'}`],
    ['segue o grave', s => `r=${s.segueGrave.r} (${s.segueGrave.atrasoMs} ms)`],
    ['segue o médio', s => `r=${s.segueMedio.r} (${s.segueMedio.atrasoMs} ms)`],
    ['segue o agudo', s => `r=${s.segueAgudo.r} (${s.segueAgudo.atrasoMs} ms)`],
    ['grave aparece em', s => `${s.ondeOGraveAparece.join('°, ')}°`],
  ];
  const width = Math.max(...list.map(s => s.nome.length), 22);
  console.log(`\n${''.padEnd(20)}${list.map(s => s.nome.padEnd(width + 2)).join('')}`);
  for (const [name, get] of rows) console.log(`${name.padEnd(20)}${list.map(s => get(s).padEnd(width + 2)).join('')}`);
}

function compare(files) {
  // A folder stands for every result in it: PowerShell hands `*.json` to node
  // as it is, unexpanded.
  const all = files.flatMap(f =>
    fs.statSync(f).isDirectory()
      ? fs.readdirSync(f).filter(x => x.endsWith('.json')).sort().map(x => path.join(f, x))
      : [f],
  );
  const list = all.map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
  report(list);
}
