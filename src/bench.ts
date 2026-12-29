// Headless-ish render benchmark. Runs inside the Electron window (?bench=1)
// so it measures the exact canvas the export uses, and prints a table.
import { Analysis, Smoother } from './analysis';
import { SPECTRUM_AHEAD, type SceneContext, backdropMotion, frameAt, renderFrame } from './draw';
import { makeLine } from './lyrics';
import { MediaStore } from './media';
import { PRESETS } from './presets';
import type { TrackSpan } from './timeline';
import {
  type Project,
  type Scene,
  type Visualizer,
  copyScene,
  emptyProject,
  makeImage,
  makeParticles,
  makeText,
  trimOf,
  makeVizLayer,
} from './types';

const FRAMES = 90;

function fakeAnalysis(fps: number, seconds: number): Analysis {
  const bins = 64;
  // The real analysis is mostly raw linear bins with logarithmic bands on top.
  // Declaring every bin linear would leave the treble range with nothing in it.
  const linearBins = 48;
  const wave = 64;
  const frames = fps * seconds;
  const data = new Uint8Array(frames * (bins + wave));

  for (let f = 0; f < frames; f++) {
    const t = f / fps;
    const beat = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 1.8);
    // A sine on every bin leaves the bass sitting at full scale forever, which
    // is no test bed for anything that reacts. The low end gets a real kick
    // envelope instead: sharp attack, decay, twice a second.
    const kick = Math.exp(-((t * 2) % 1) * 6);
    for (let b = 0; b < bins; b++) {
      const tilt = 1 - (b / bins) * 0.7;
      const env = b < 26 ? 0.15 + kick * 0.85 : 1;
      const v = tilt * env * (0.4 + 0.6 * Math.abs(Math.sin(t * 2 + b * 0.3))) * (0.5 + beat * 0.6);
      data[f * (bins + wave) + b] = Math.min(255, v * 255);
      data[f * (bins + wave) + bins + b] = 128 + Math.sin(t * 8 + b * 0.4) * 100 * beat;
    }
  }

  return new Analysis({
    data,
    frames,
    fps,
    bins,
    wavePoints: wave,
    linearBins,
    duration: seconds,
    reference: { bass: 200, wide: 200, full: 200 },
  });
}

/** Every frame the same: loudest at the lowest bin, falling to nothing at the top of the linear range. */
function rampAnalysis(): Analysis {
  const fps = 30;
  const frames = fps * 2;
  const bins = 64;
  const linearBins = 48;
  const wave = 64;
  const data = new Uint8Array(frames * (bins + wave));
  for (let f = 0; f < frames; f++) {
    for (let b = 0; b < linearBins; b++) data[f * (bins + wave) + b] = Math.round(255 * (1 - b / linearBins));
    data.fill(128, f * (bins + wave) + bins, (f + 1) * (bins + wave));
  }
  return new Analysis({
    data,
    frames,
    fps,
    bins,
    wavePoints: wave,
    linearBins,
    duration: 2,
    reference: { bass: 255, wide: 255, full: 255 },
  });
}

type Mode = 'cpu' | 'gpu-direct' | 'gpu-blit' | 'none';
type Variant = { name: string; scene: Scene; width: number; height: number; mode: Mode };

/** The benchmark measures one scene — the preset applied to a fresh project. */
function base(): Scene {
  const project = emptyProject();
  return { ...project.scenes[0], ...PRESETS[0].build() };
}

/** Wraps a scene so it can be handed to things that expect a whole project. */
function projectOf(scene: Scene): Project {
  const project = emptyProject();
  return { ...project, scenes: [scene], activeScene: scene.id };
}

function variants(): Variant[] {
  const full = base();

  const noGlow = base();
  noGlow.visualizer.effects.glow = { ...noGlow.visualizer.effects.glow, on: false };

  const noFire = base();
  noFire.visualizer.effects.fire = 0;

  const noParticles = base();
  noParticles.particles = [];

  const bare = base();
  bare.visualizer.effects.glow = { ...bare.visualizer.effects.glow, on: false };
  bare.visualizer.effects.fire = 0;
  bare.particles = [];
  bare.texts = [];

  const blur = base();
  blur.backdrop.motionBlur = 50;

  const finish = base();
  finish.post = {
    ...finish.post,
    grain: 40,
    scanlines: 20,
    chromatic: 35,
    glitch: 25,
    flash: 40,
    zoomBlur: 30,
    rays: 35,
    ripple: 30,
  };

  return [
    { name: 'A. software (atual)', scene: full, width: 1920, height: 1080, mode: 'cpu' },
    { name: 'C. acabamento inteiro', scene: finish, width: 1920, height: 1080, mode: 'gpu-blit' },
    { name: 'B. GPU + getImageData', scene: full, width: 1920, height: 1080, mode: 'gpu-direct' },
    { name: 'C. GPU + blit + leitura', scene: full, width: 1920, height: 1080, mode: 'gpu-blit' },
    { name: 'D. GPU sem ler nada', scene: full, width: 1920, height: 1080, mode: 'none' },
    { name: 'C. sem brilho', scene: noGlow, width: 1920, height: 1080, mode: 'gpu-blit' },
    { name: 'C. sem partículas', scene: noParticles, width: 1920, height: 1080, mode: 'gpu-blit' },
    { name: 'C. só barras+fundo', scene: bare, width: 1920, height: 1080, mode: 'gpu-blit' },
    { name: 'C. 720p', scene: full, width: 1280, height: 720, mode: 'gpu-blit' },
  ];
}

async function measure(v: Variant, analysis: Analysis) {
  const canvas = document.createElement('canvas');
  canvas.width = v.width;
  canvas.height = v.height;
  // Only mode "cpu" asks for the software backend.
  const ctx = canvas.getContext('2d', { willReadFrequently: v.mode === 'cpu' });
  if (!ctx) throw new Error('sem contexto 2d');

  // Mode "gpu-blit" draws on the GPU and copies into a small software canvas
  // that exists purely to be read back.
  let reader: CanvasRenderingContext2D | null = null;
  if (v.mode === 'gpu-blit') {
    const r = document.createElement('canvas');
    r.width = v.width;
    r.height = v.height;
    reader = r.getContext('2d', { willReadFrequently: true });
  }

  let scratch: CanvasRenderingContext2D | null = null;
  if (v.scene.backdrop.motionBlur > 1 || Object.values(v.scene.post).some(x => typeof x === 'number' && x > 0)) {
    const s = document.createElement('canvas');
    s.width = v.width;
    s.height = v.height;
    scratch = s.getContext('2d');
  }

  const smoother = new Smoother();
  let draw = 0;
  let read = 0;

  // Warm-up: the first frames pay for shader/atlas setup, not for the work.
  for (let i = 0; i < 10; i++) {
    renderFrame(ctx, scratch, v.scene, frameAt(analysis, i / 30), { images: new Map() }, smoother);
  }

  for (let i = 0; i < FRAMES; i++) {
    const t = i / 30;
    const t0 = performance.now();
    renderFrame(ctx, scratch, v.scene, frameAt(analysis, t), { images: new Map() }, smoother);
    const t1 = performance.now();
    if (v.mode === 'gpu-direct' || v.mode === 'cpu') {
      ctx.getImageData(0, 0, v.width, v.height);
    } else if (reader) {
      reader.drawImage(canvas, 0, 0);
      reader.getImageData(0, 0, v.width, v.height);
    }
    const t2 = performance.now();
    draw += t1 - t0;
    read += t2 - t1;
  }

  return { draw: draw / FRAMES, read: read / FRAMES };
}

/**
 * WebCodecs takes the canvas straight to H.264 on the GPU — no pixel readback
 * and no 8 MB per frame crossing IPC. Measured here before trusting it.
 */
async function measureWebCodecs(width: number, height: number, analysis: Analysis) {
  if (typeof VideoEncoder === 'undefined') return null;

  const config: VideoEncoderConfig = {
    codec: 'avc1.640028',
    width,
    height,
    bitrate: 12_000_000,
    framerate: 30,
    latencyMode: 'quality',
  };

  const support = await VideoEncoder.isConfigSupported(config).catch(() => null);
  if (!support?.supported) return null;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  let bytes = 0;
  let chunks = 0;
  const encoder = new VideoEncoder({
    output: chunk => {
      bytes += chunk.byteLength;
      chunks++;
    },
    error: () => {},
  });
  encoder.configure(config);

  const scene = base();
  const smoother = new Smoother();
  const start = performance.now();

  for (let i = 0; i < FRAMES; i++) {
    renderFrame(ctx, null, scene, frameAt(analysis, i / 30), { images: new Map() }, smoother);
    const frame = new VideoFrame(canvas, { timestamp: (i * 1e6) / 30 });
    encoder.encode(frame, { keyFrame: i % 60 === 0 });
    frame.close();
    // Never let the queue run away; this is the backpressure.
    if (encoder.encodeQueueSize > 4) {
      await new Promise<void>(r => {
        encoder.addEventListener('dequeue', () => r(), { once: true });
      });
    }
  }

  await encoder.flush();
  const ms = (performance.now() - start) / FRAMES;
  encoder.close();

  return { ms, chunks, kb: bytes / 1024 / FRAMES, accel: support.config?.hardwareAcceleration };
}

/** The real thing: draw, read, IPC, ffmpeg — end to end, both strategies. */
async function measurePipeline(
  label: string,
  width: number,
  height: number,
  analysis: Analysis,
  software: boolean,
  overlap: boolean,
  encoder = 'libx264',
  preset = 'medium',
  depth = 1,
) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: software });

  let readCtx: CanvasRenderingContext2D | null = null;
  if (!software) {
    const r = document.createElement('canvas');
    r.width = width;
    r.height = height;
    readCtx = r.getContext('2d', { willReadFrequently: true });
  }
  if (!ctx) return;

  const scene = base();
  const smoother = new Smoother();

  await window.noir.export.start({
    output: await window.noir.export.tempPath(`bench-${label.slice(0, 2)}.mp4`),
    width,
    height,
    fps: 30,
    audioPath: null,
    startTime: 0,
    duration: FRAMES / 30,
    crf: 18,
    encoder,
    preset,
  });

  const start = performance.now();
  const queue: Promise<unknown>[] = [];

  for (let i = 0; i < FRAMES; i++) {
    renderFrame(ctx, null, scene, frameAt(analysis, i / 30), { images: new Map() }, smoother);
    let pixels: Uint8ClampedArray;
    if (readCtx) {
      readCtx.drawImage(canvas, 0, 0);
      pixels = readCtx.getImageData(0, 0, width, height).data;
    } else {
      pixels = ctx.getImageData(0, 0, width, height).data;
    }
    if (overlap) {
      queue.push(window.noir.export.frame(new Uint8Array(pixels.buffer)));
      if (queue.length >= depth) await queue.shift();
    } else {
      await window.noir.export.frame(new Uint8Array(pixels.buffer));
    }
  }
  await Promise.all(queue);
  await window.noir.export.finish();

  const ms = (performance.now() - start) / FRAMES;
  console.log(
    `BENCH ${label.padEnd(30)} total ${ms.toFixed(1).padStart(6)} ms | ${(1000 / ms)
      .toFixed(1)
      .padStart(5)} q/s`,
  );
}

/**
 * Regression guard for the bug that broke every export using a background
 * image: media served from noir:// tainted the canvas, so getImageData threw.
 * The benchmark used an empty media map and sailed straight past it.
 */
async function checkTaint(analysis: Analysis) {
  const file = await window.noir.export.tempPath('noir-bench-image.png');

  // Media has to be servable by byte range. Without a 206 the <audio> element
  // cannot seek past what it has buffered, so on a long track every click on
  // the timeline drops back to the start — and the file still loads and plays,
  // which is what makes it look like a broken scrubber instead of broken
  // serving.
  const url = window.noir.media.url(file);
  const whole = await fetch(url);
  const part = await fetch(url, { headers: { Range: 'bytes=10-109' } });
  if (part.status !== 206) return `FALHOU: noir:// ignora Range, respondeu ${part.status}`;
  const bytes = (await part.arrayBuffer()).byteLength;
  if (bytes !== 100) return `FALHOU: Range devolveu ${bytes} bytes em vez de 100`;
  if (whole.headers.get('Accept-Ranges') !== 'bytes') {
    return 'FALHOU: noir:// não anuncia Accept-Ranges';
  }

  const scene = base();
  scene.backdrop.mode = 'media';
  scene.backdrop.media = { kind: 'image', path: file, name: 'teste.png' };
  scene.images = [{ ...makeImage(), src: file, size: 20 }];

  const store = new MediaStore();
  await store.sync(projectOf(scene));

  if (!store.map.backdrop) return 'FALHOU: a imagem de fundo não carregou';
  if (store.map.images.size === 0) return 'FALHOU: a imagem de camada não carregou';

  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 360;
  const ctx = canvas.getContext('2d');
  const reader = document.createElement('canvas');
  reader.width = 640;
  reader.height = 360;
  const readCtx = reader.getContext('2d', { willReadFrequently: true });
  if (!ctx || !readCtx) return 'FALHOU: sem contexto 2d';

  renderFrame(ctx, null, scene, frameAt(analysis, 1), store.map, new Smoother());

  try {
    readCtx.drawImage(canvas, 0, 0);
    const data = readCtx.getImageData(0, 0, 640, 360).data;
    const lit = data.some((v, i) => i % 4 !== 3 && v > 8);
    return lit ? 'OK: pixels com imagem, e noir:// serve por trecho' : 'FALHOU: quadro saiu preto';
  } catch (e) {
    return `FALHOU: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Same helper the app uses to write into one scene without touching others. */
function setIn<T>(obj: T, path: string, value: unknown): T {
  const keys = path.split('.');
  const root: Record<string, unknown> = Array.isArray(obj)
    ? ([...(obj as unknown[])] as unknown as Record<string, unknown>)
    : { ...(obj as object) };
  let cursor = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const child = cursor[keys[i]];
    cursor[keys[i]] = Array.isArray(child) ? [...child] : { ...(child as object) };
    cursor = cursor[keys[i]] as Record<string, unknown>;
  }
  cursor[keys[keys.length - 1]] = value;
  return root as T;
}

/**
 * The whole point of scenes: two formats of the same track that never bleed
 * into each other. Cheap to get wrong with shared object references.
 */
function checkScenes(): string {
  const wide = base();
  const tall = copyScene(wide, '9:16');
  let project: Project = {
    ...emptyProject(),
    scenes: [wide, tall],
    activeScene: tall.id,
  };

  const before = structuredClone(project.scenes[0]);

  // Edit only the vertical scene, through every path shape the panels use.
  project = setIn(project, 'scenes.1.backdrop.color', '#00ff00');
  project = setIn(project, 'scenes.1.visualizer.shape.barCount', 7);
  project = setIn(project, 'scenes.1.visualizer.layers.0.color', '#0000ff');
  project = setIn(project, 'scenes.1.texts', [makeText('só no vertical')]);
  project = setIn(project, 'scenes.1.particles', []);

  const after = project.scenes[0];
  const changed = project.scenes[1];

  if (JSON.stringify(after) !== JSON.stringify(before)) {
    return 'FALHOU: editar o vertical alterou o horizontal';
  }
  if (changed.backdrop.color !== '#00ff00') return 'FALHOU: a edição não chegou no vertical';
  if (changed.visualizer.shape.barCount !== 7) return 'FALHOU: forma não mudou no vertical';
  if (changed.visualizer.layers[0].color !== '#0000ff') return 'FALHOU: camada não mudou';
  if (after.texts.length === changed.texts.length && changed.texts[0]?.text !== 'só no vertical') {
    return 'FALHOU: textos não são independentes';
  }

  // Ids must not be shared, or the media cache would serve the wrong image.
  const ids = [
    ...wide.texts.map(t => t.id),
    ...wide.images.map(i => i.id),
    ...wide.visualizer.layers.map(l => l.id),
    ...tall.texts.map(t => t.id),
    ...tall.images.map(i => i.id),
    ...tall.visualizer.layers.map(l => l.id),
  ];
  if (new Set(ids).size !== ids.length) return 'FALHOU: ids repetidos entre as cenas';
  if (wide.id === tall.id) return 'FALHOU: as duas cenas têm o mesmo id';

  return 'OK: as duas cenas são independentes';
}

/**
 * A vertical cut of a long video renders a slice, not the whole thing. The two
 * formats must resolve to different ranges without either editing the other.
 */
function checkTrims(): string {
  const wide = base();
  const tall = copyScene(wide, '9:16');
  const duration = 180;

  let project: Project = {
    ...emptyProject(),
    trim: { start: 0, end: null },
    scenes: [wide, tall],
    activeScene: tall.id,
  };

  const inherited = trimOf(project, project.scenes[1], duration);
  if (inherited.start !== 0 || inherited.end !== duration) {
    return 'FALHOU: sem trecho próprio a cena devia seguir o projeto';
  }

  project = setIn(project, 'scenes.1.trim', { start: 30, end: 90 });

  const wideCut = trimOf(project, project.scenes[0], duration);
  const tallCut = trimOf(project, project.scenes[1], duration);

  if (wideCut.start !== 0 || wideCut.end !== duration) {
    return 'FALHOU: o trecho do vertical vazou para o horizontal';
  }
  if (tallCut.start !== 30 || tallCut.end !== 90) return 'FALHOU: o trecho próprio não valeu';

  // A trim beyond the track must be clamped, not produce negative frame counts.
  project = setIn(project, 'scenes.1.trim', { start: 500, end: 900 });
  const clamped = trimOf(project, project.scenes[1], duration);
  if (clamped.start !== duration || clamped.end !== duration) {
    return 'FALHOU: trecho fora da faixa não foi limitado';
  }

  return 'OK: trechos por formato, independentes e limitados';
}

/**
 * Every finishing effect must actually change the picture. A mis-wired pass
 * fails silently — the slider moves and nothing happens — so each one is
 * rendered on and off and the frames are compared.
 */
function checkEffects(analysis: Analysis): string {
  const W = 480;
  const H = 270;

  const render = (patch: Partial<Scene['post']>) => {
    const scene = base();
    scene.post = { ...scene.post, ...patch };
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const buffer = document.createElement('canvas');
    buffer.width = W;
    buffer.height = H;
    const scratch = buffer.getContext('2d');
    if (!ctx || !scratch) return null;

    const smoother = new Smoother();
    // Settle the smoothing so both runs see the same reactive values, ending
    // on a full kick: the flash only fires on a hit, and a quarter of a second
    // after one the bass has already fallen to nothing.
    for (let i = 0; i < 8; i++) {
      renderFrame(ctx, scratch, scene, frameAt(analysis, 2.77 + i / 30), { images: new Map() }, smoother);
    }
    return ctx.getImageData(0, 0, W, H).data;
  };

  const off = render({});
  if (!off) return 'FALHOU: sem contexto 2d';

  const strengths: [keyof Scene['post'], number][] = [
    ['grain', 80],
    ['scanlines', 80],
    ['chromatic', 80],
    ['glitch', 90],
    ['zoomBlur', 80],
    ['pixelate', 60],
    ['flash', 100],
    ['rays', 90],
    ['ripple', 90],
    ['kaleido', 8],
  ];

  const dead: string[] = [];
  for (const [key, value] of strengths) {
    const on = render({ [key]: value } as Partial<Scene['post']>);
    if (!on) return 'FALHOU: sem contexto 2d';

    let diff = 0;
    for (let i = 0; i < off.length; i += 4) {
      diff += Math.abs(on[i] - off[i]) + Math.abs(on[i + 1] - off[i + 1]);
    }
    // A tenth of a level per pixel is well above rounding noise.
    if (diff / (off.length / 4) < 0.1) dead.push(key);
  }

  if (dead.length) return `FALHOU: sem efeito nenhum — ${dead.join(', ')}`;

  // The kaleidoscope once sampled past the frame's edges and left the corners
  // transparent. Every pixel of the frame has to stay opaque.
  const folded = render({ kaleido: 8 });
  if (!folded) return 'FALHOU: sem contexto 2d';
  for (let i = 3; i < folded.length; i += 4) {
    if (folded[i] < 255) return 'FALHOU: o caleidoscópio deixa buracos transparentes no quadro';
  }

  return `OK: os ${strengths.length} efeitos mudam a imagem; caleidoscópio cobre o quadro`;
}

/**
 * Two things the new layer model promises: the drawing styles are genuinely
 * different shapes, and two layers on different bands move independently.
 */
function checkStyles(analysis: Analysis): string {
  const W = 400;
  const H = 400;

  const render = (mutate: (scene: Scene) => void) => {
    const scene = base();
    scene.post = { ...scene.post, grain: 0 };
    mutate(scene);
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const smoother = new Smoother();
    for (let i = 0; i < 8; i++) {
      renderFrame(ctx, null, scene, frameAt(analysis, 1 + i / 30), { images: new Map() }, smoother);
    }
    return ctx.getImageData(0, 0, W, H).data;
  };

  const distance = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
    let diff = 0;
    for (let i = 0; i < a.length; i += 4) diff += Math.abs(a[i] - b[i]) + Math.abs(a[i + 2] - b[i + 2]);
    return diff / (a.length / 4);
  };

  const styles = ['bar', 'point', 'solid', 'blob', 'line', 'wave'] as const;
  const frames = styles.map(style =>
    render(scene => {
      scene.visualizer.shape.style = style;
      scene.visualizer.shape.barCount = 40;
    }),
  );
  if (frames.some(f => !f)) return 'FALHOU: sem contexto 2d';

  for (let i = 0; i < styles.length; i++) {
    for (let j = i + 1; j < styles.length; j++) {
      const d = distance(frames[i] as Uint8ClampedArray, frames[j] as Uint8ClampedArray);
      if (d < 0.5) return `FALHOU: "${styles[i]}" e "${styles[j]}" desenham igual`;
    }
  }

  // Same shape, layer reading the bass versus the treble.
  const low = render(scene => {
    scene.visualizer.layers = [scene.visualizer.layers[0]];
    scene.visualizer.layers[0].range = 'bass';
  });
  const high = render(scene => {
    scene.visualizer.layers = [scene.visualizer.layers[0]];
    scene.visualizer.layers[0].range = 'high';
  });
  if (!low || !high) return 'FALHOU: sem contexto 2d';
  if (distance(low, high) < 0.5) return 'FALHOU: a faixa de frequência da camada não muda nada';

  // Stretching into a slice of the range must not draw the same thing.
  const whole = render(scene => {
    scene.visualizer.layers = [scene.visualizer.layers[0]];
    scene.visualizer.layers[0].band = { from: 0, to: 100 };
  });
  const zoomed = render(scene => {
    scene.visualizer.layers = [scene.visualizer.layers[0]];
    scene.visualizer.layers[0].band = { from: 60, to: 100 };
  });
  if (!whole || !zoomed) return 'FALHOU: sem contexto 2d';
  if (distance(whole, zoomed) < 0.5) return 'FALHOU: esticar o espectro não muda nada';

  // A second layer has to be visible. With a filled closed style a layer added
  // at full range and full scale sits exactly on the first one and hides it,
  // which reads as "layers do nothing".
  for (const style of ['blob', 'solid', 'line'] as const) {
    const one = render(scene => {
      scene.visualizer.shape.style = style;
      scene.visualizer.shape.barCount = 32;
      scene.visualizer.layers = [makeVizLayer('#ff2d55', 'A', 0)];
    });
    const two = render(scene => {
      scene.visualizer.shape.style = style;
      scene.visualizer.shape.barCount = 32;
      scene.visualizer.layers = [makeVizLayer('#ff2d55', 'A', 0), makeVizLayer('#2d9bff', 'B', 1)];
    });
    if (!one || !two) return 'FALHOU: sem contexto 2d';
    if (distance(one, two) < 0.5) return `FALHOU: a segunda camada some em "${style}"`;
  }

  // Neon must add light around the shape.
  const flat = render(scene => {
    scene.visualizer.layers[0].neon = 0;
  });
  const neon = render(scene => {
    scene.visualizer.layers[0].neon = 90;
  });
  if (!flat || !neon) return 'FALHOU: sem contexto 2d';
  if (distance(flat, neon) < 0.5) return 'FALHOU: o neon não muda nada';

  // The layer at the top of the list has to be the one in front. Two filled
  // shapes of the same size: whichever is painted last is the only one you see.
  const stacked = (colors: [string, string]) =>
    render(scene => {
      scene.visualizer.shape.style = 'blob';
      scene.visualizer.shape.barCount = 24;
      // No delay and identical layers, so the two shapes coincide exactly and
      // only the one in front can be seen. With any difference between them
      // both colours survive whatever the paint order is, and the check passes
      // while the bug is present.
      scene.visualizer.motion.delay = 0;
      scene.visualizer.effects.glow = { ...scene.visualizer.effects.glow, on: false };
      scene.visualizer.layers = colors.map(c => makeVizLayer(c, c, 0));
    });
  const dominant = (px: Uint8ClampedArray) => {
    let red = 0;
    let blue = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] > px[i + 2] + 30) red++;
      else if (px[i + 2] > px[i] + 30) blue++;
    }
    return { red, blue };
  };
  const order = stacked(['#ff0000', '#0000ff']);
  if (!order) return 'FALHOU: sem contexto 2d';
  const seen = dominant(order);
  if (seen.red <= seen.blue) {
    return `FALHOU: a 1ª camada da lista não fica na frente — ${seen.red} contra ${seen.blue}`;
  }

  // A layer with its own shape must not draw like one following the shared one.
  const shared = render(scene => {
    scene.visualizer.layers = [makeVizLayer('#ff2d55', 'A', 0)];
  });
  const own = render(scene => {
    scene.visualizer.layers = [
      { ...makeVizLayer('#ff2d55', 'A', 0), custom: { style: 'point', barCount: 20, diameter: 20 } },
    ];
  });
  if (!shared || !own) return 'FALHOU: sem contexto 2d';
  if (distance(shared, own) < 0.5) return 'FALHOU: a forma própria da camada não muda nada';

  // Stretching is geometry: the same wave, drawn wider.
  const square = render(scene => {
    scene.visualizer.shape.stretchX = 100;
  });
  const wide = render(scene => {
    scene.visualizer.shape.stretchX = 240;
  });
  if (!square || !wide) return 'FALHOU: sem contexto 2d';
  if (distance(square, wide) < 0.5) return 'FALHOU: esticar a largura não muda nada';

  return `OK: ${styles.length} estilos, faixa/esticar/forma por camada, ordem e 2ª camada`;
}

/**
 * A hit must arrive at once and leave slowly. Symmetric smoothing rounds the
 * attack off and the whole thing drifts as one soft mass instead of punching.
 */
function checkDynamics(): string {
  const smoother = new Smoother();
  const loud = new Uint8Array(8).fill(255);
  const quiet = new Uint8Array(8).fill(0);

  const options = {
    smoothing: 0.8,
    gain: 1,
    reference: 255,
    curve: 1,
    spatial: false,
    circular: false,
  };

  let rise = 0;
  while (smoother.bands('t', loud, 8, options)[0] < 0.9 && rise < 200) rise++;

  let fall = 0;
  while (smoother.bands('t', quiet, 8, options)[0] > 0.1 && fall < 200) fall++;

  if (rise >= 200 || fall >= 200) return 'FALHOU: a suavização não converge';
  if (fall <= rise * 2) {
    return `FALHOU: sobe em ${rise} e cai em ${fall} quadros — sem picos expressivos`;
  }
  return `OK: sobe em ${rise} quadros, cai em ${fall} (${(fall / rise).toFixed(1)}x mais lento)`;
}

/**
 * Two claims that are easy to get wrong and invisible when they are: the layer
 * delay must be a real jump backwards in the analysis, and the contrast curve
 * must actually thin the number of bands that are high at once.
 */
/**
 * The reactive clock has to stay a pure, increasing function of time. If it
 * ever accumulated, or ran backwards on a dip, preview and export would drift
 * apart — and that only shows up as a stutter in a finished video.
 */
/**
 * Backdrop movement has to be bounded over a whole track. A term that ramps
 * with time reads fine in a ten second preview and has eaten the shot by
 * minute thirty, which is exactly how it shipped.
 */
/**
 * How long a backdrop video costs per exported frame. The export seeks the
 * element once per frame and waits for `seeked`; that wait sits outside the
 * draw/read/pipe timers, so it can dominate a render while every reported
 * number looks healthy.
 */
/**
 * The GPU export path, end to end through the real pipe.
 *
 * The canvas goes straight to H.264 on the GPU and ffmpeg only muxes it, which
 * skips both halves of the expensive part: pulling 8 MB of pixels back per
 * frame, and encoding them on the CPU. It only works if the encoder emits
 * Annex-B — the default packaging carries the parameter sets out of band and
 * ffmpeg's h264 demuxer cannot read that from a pipe, which shows up as a file
 * that never finishes rather than as an error.
 */
async function checkGpuExport(analysis: Analysis): Promise<string> {
  if (typeof VideoEncoder === 'undefined') return 'pulado: sem WebCodecs';

  const width = 1920;
  const height = 1080;
  const frames = 90;
  const config: VideoEncoderConfig = {
    codec: 'avc1.640028',
    width,
    height,
    bitrate: 14_000_000,
    framerate: 30,
    latencyMode: 'quality',
    avc: { format: 'annexb' },
  };
  if (!(await VideoEncoder.isConfigSupported(config).catch(() => null))?.supported) {
    return 'pulado: H.264 não suportado pelo WebCodecs';
  }

  // isConfigSupported says yes to a software encoder too, so ask explicitly:
  // Chromium's own H.264 encoder is slower than x264, and taking the GPU path
  // onto it is a straight downgrade.
  const hw = await VideoEncoder.isConfigSupported({
    ...config,
    hardwareAcceleration: 'prefer-hardware',
  }).catch(() => null);
  const kind = hw?.supported ? 'placa' : 'software';

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return 'FALHOU: sem contexto 2d';

  // The real case has a backdrop video: the export seeks it every frame, and
  // that is GPU work competing with the encoder. Measuring without it is
  // measuring a scene nobody exports.
  const store = new MediaStore();
  const withVideo = base();
  withVideo.backdrop.mode = 'media';
  withVideo.backdrop.media = { kind: 'video', path: CAT, name: 'cat.mp4' };
  await store.sync(projectOf(withVideo)).catch(() => {});
  const bg = store.map.backdrop as HTMLVideoElement | undefined;

  // With audio, because muxing a copied video stream alongside a re-encoded
  // audio one is the part of this path that can silently produce a file with
  // no sound or the wrong length.
  const audio = import.meta.env.VITE_BENCH_AUDIO;
  if (!audio) return 'pulado: sem VITE_BENCH_AUDIO';
  const output = await window.noir.export.tempPath('bench-gpu.mp4');
  await window.noir.export.start({
    output,
    width,
    height,
    fps: 30,
    audioPath: audio,
    startTime: 0,
    duration: frames / 30,
    crf: 18,
    encoder: 'webcodecs',
    preset: 'medium',
  });

  const queue: Promise<unknown>[] = [];
  let bytes = 0;
  const encoder = new VideoEncoder({
    output: chunk => {
      const buf = new Uint8Array(chunk.byteLength);
      chunk.copyTo(buf);
      bytes += buf.byteLength;
      queue.push(window.noir.export.frame(buf));
    },
    error: () => {},
  });
  encoder.configure(config);

  const scene = bg ? withVideo : base();
  const smoother = new Smoother();
  let seekPending: Promise<unknown> | null = bg ? store.seek(bg, 0) : null;
  let cSeek = 0;
  let cDraw = 0;
  let cGrab = 0;
  let cDrain = 0;
  const start = performance.now();

  for (let i = 0; i < frames; i++) {
    const a0 = performance.now();
    if (seekPending) await seekPending;
    const a1 = performance.now();
    renderFrame(ctx, null, scene, frameAt(analysis, i / 30), store.map, smoother);
    if (bg) seekPending = store.seek(bg, (i + 1) / 30);
    const a2 = performance.now();
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / 30), duration: 33333 });
    encoder.encode(frame, { keyFrame: i % 60 === 0 });
    frame.close();
    const a3 = performance.now();
    if (encoder.encodeQueueSize > 4) {
      await new Promise<void>(r => {
        encoder.addEventListener('dequeue', () => r(), { once: true });
      });
    }
    const a4 = performance.now();
    cSeek += a1 - a0;
    cDraw += a2 - a1;
    cGrab += a3 - a2;
    cDrain += a4 - a3;
  }
  console.log(
    `BENCH    detalhe GPU: busca ${(cSeek / frames).toFixed(1)} · desenho ${(cDraw / frames).toFixed(1)} · captura ${(cGrab / frames).toFixed(1)} · fila ${(cDrain / frames).toFixed(1)} ms`,
  );

  await encoder.flush();
  encoder.close();
  await Promise.all(queue);
  const ms = (performance.now() - start) / frames;
  const result = await window.noir.export.finish();
  if (!result?.output) return 'FALHOU: ffmpeg não fechou o arquivo';
  if (bytes < frames * 1000) return `FALHOU: só ${bytes} bytes codificados`;

  // Decode the audio back out of the finished file. Muxing a copied video
  // stream next to a re-encoded audio one can drop the audio while ffmpeg
  // still exits 0 — the file plays, it is just silent, and nothing else here
  // would notice.
  const data = await (await fetch(window.noir.media.url(result.output))).arrayBuffer();
  const audioCtx = new OfflineAudioContext(1, 1, 48000);
  const decoded = await audioCtx.decodeAudioData(data).catch(() => null);
  if (!decoded) return 'FALHOU: o arquivo saiu sem áudio';
  if (Math.abs(decoded.duration - frames / 30) > 0.3) {
    return `FALHOU: áudio com ${decoded.duration.toFixed(2)}s em vez de ${(frames / 30).toFixed(2)}s`;
  }

  return `codificador na ${kind} · ${ms.toFixed(1)} ms/quadro (${(1000 / ms).toFixed(1)} q/s) · ${Math.round(bytes / frames / 1024)} KB/quadro · com áudio${bg ? ' e vídeo de fundo' : ''}`;
}

/** A real backdrop video to measure against; the checks skip without it. */
const CAT = import.meta.env.VITE_BENCH_VIDEO ?? 'sem-video.mp4';

async function measureVideoSeek(analysis: Analysis, file: string): Promise<string> {
  if (!import.meta.env.VITE_BENCH_VIDEO) return 'pulado: sem VITE_BENCH_VIDEO';
  // The all-intra copy is what makes per-frame seeking affordable at all.
  const proxy = await window.noir.media.proxy(file).catch(() => file);
  if (proxy === file) return 'FALHOU: o vídeo não foi preparado para busca';

  const store = new MediaStore();
  const scene = base();
  scene.backdrop.mode = 'media';
  scene.backdrop.media = { kind: 'video', path: file, name: 'cat.mp4' };
  await store.sync(projectOf(scene)).catch(() => {});

  const video = store.map.backdrop as HTMLVideoElement | undefined;
  if (!video || !('videoWidth' in video)) return 'pulado: vídeo de teste não disponível';

  const W = 1920;
  const H = 1080;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const read = document.createElement('canvas');
  read.width = W;
  read.height = H;
  const readCtx = read.getContext('2d', { willReadFrequently: true });
  if (!ctx || !readCtx) return 'FALHOU: sem contexto 2d';

  const loop = async (overlap: boolean, count: number) => {
    const smoother = new Smoother();
    let pending: Promise<unknown> | null = store.seek(video, 0);
    const t0 = performance.now();

    for (let i = 0; i < count; i++) {
      if (overlap) await pending;
      else await store.seek(video, i / 30);

      renderFrame(ctx, null, scene, frameAt(analysis, i / 30), store.map, smoother);
      if (overlap) pending = store.seek(video, (i + 1) / 30);

      readCtx.drawImage(canvas, 0, 0);
      readCtx.getImageData(0, 0, W, H);
    }
    return (performance.now() - t0) / count;
  };

  // What the on-screen preview costs the export when it is left running: it
  // draws the same scene off the same video, every animation frame.
  const withPreview = async (count: number) => {
    const preview = document.createElement('canvas');
    preview.width = 960;
    preview.height = 540;
    const pctx = preview.getContext('2d');
    const psm = new Smoother();
    let raf = 0;
    let n = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (pctx) renderFrame(pctx, null, scene, frameAt(analysis, n++ / 30), store.map, psm);
    };
    raf = requestAnimationFrame(tick);
    const ms = await loop(true, count);
    cancelAnimationFrame(raf);
    return ms;
  };

  await loop(false, 5);
  const alone = await loop(true, 40);
  const shared = await withPreview(40);

  return `sozinho ${alone.toFixed(1)} ms/quadro (${(1000 / alone).toFixed(1)} q/s) · com prévia junto ${shared.toFixed(1)} ms (${(shared / alone).toFixed(2)}x mais lento)`;
}

function checkBackdropMotion(): string {
  const movements = ['drift', 'rumble', 'zoom'] as const;

  for (const movement of movements) {
    let lo = Number.POSITIVE_INFINITY;
    let hi = 0;
    let far = 0;

    for (let t = 0; t < 2400; t += 0.5) {
      const m = backdropMotion(movement, 1, 0.5, 0.5, t);
      lo = Math.min(lo, m.zoom);
      hi = Math.max(hi, m.zoom);
      far = Math.max(far, Math.abs(m.dx), Math.abs(m.dy));
      if (t > 120) continue;
    }

    if (hi > 1.6) return `FALHOU: "${movement}" chega a ${hi.toFixed(2)}x de zoom`;
    if (far > 0.25) return `FALHOU: "${movement}" desloca ${(far * 100).toFixed(0)}% do quadro`;

    // The late half of the track must cover the same ground as the early half:
    // a ramp would sit entirely above where it started.
    const early = backdropMotion(movement, 1, 0.5, 0.5, 20).zoom;
    const late = backdropMotion(movement, 1, 0.5, 0.5, 1820).zoom;
    if (Math.abs(late - early) > 0.02) {
      return `FALHOU: "${movement}" não volta — ${early.toFixed(2)}x contra ${late.toFixed(2)}x`;
    }
  }

  return 'OK: 3 movimentos limitados e periódicos em 40 min';
}

function checkReactive(analysis: Analysis): string {
  const times: number[] = [];
  for (let i = 0; i < 200; i++) times.push(1 + i / 30);

  const forward = times.map(t => analysis.travel(t));
  const shuffled = [...times].reverse().map(t => analysis.travel(t)).reverse();

  for (let i = 0; i < times.length; i++) {
    if (forward[i] !== shuffled[i]) return 'FALHOU: o relógio reativo depende da ordem de leitura';
    if (i > 0 && forward[i] <= forward[i - 1]) return 'FALHOU: o relógio reativo não avança sempre';
  }

  // A hit has to actually throw the field, not just nudge it.
  const steps = forward.slice(1).map((v, i) => v - forward[i]);
  const sorted = [...steps].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const burst = sorted[sorted.length - 1] / median;
  if (burst < 3) return `FALHOU: a batida quase não acelera as partículas — ${burst.toFixed(1)}x`;

  // Everything reactive has to be reading the same number — the spectrum's
  // frame, read the same distance ahead.
  const i = analysis.frameAt(2) + SPECTRUM_AHEAD;
  if (frameAt(analysis, 2).bass !== analysis.bass(i)) {
    return 'FALHOU: o quadro não entrega o mesmo grave da análise';
  }

  return `ok — relógio estável, batida acelera ${burst.toFixed(1)}x`;
}

function checkSpectrum(analysis: Analysis): string {
  // Delay: the frame handed to a trailing layer has to be an earlier one.
  const at = frameAt(analysis, 2);
  const now = Array.from(at.spectrum);
  const back = Array.from(at.history(4));
  const direct = Array.from(analysis.spectrum(analysis.frameAt(2) + SPECTRUM_AHEAD - 4));

  if (back.join() !== direct.join()) return 'FALHOU: o atraso não lê o quadro certo';
  if (back.join() === now.join()) return 'FALHOU: o atraso devolveu o quadro atual';

  // Contrast: how many values stay high at once, flat versus curved.
  const smoother = new Smoother();
  const count = (curve: number) => {
    smoother.reset();
    let high = 0;
    let frames = 0;
    for (let i = 0; i < 40; i++) {
      const f = frameAt(analysis, 1 + i / 30);
      const values = smoother.bands('c', f.spectrum, 32, {
        smoothing: 0,
        gain: 1,
        reference: analysis.reference.full,
        curve,
        spatial: false,
        wrap: true,
      });
      if (i < 10) continue;
      for (const v of values) if (v > 0.5) high++;
      frames++;
    }
    return high / frames;
  };

  const flat = count(1);
  const pointed = count(8);
  if (pointed >= flat * 0.6) {
    return `FALHOU: a curva não afina nada — ${flat.toFixed(1)} contra ${pointed.toFixed(1)}`;
  }

  // The spatial blur must not erase a shape that has few points to begin with.
  const shaped = (points: number) => {
    smoother.reset();
    let values: ArrayLike<number> = [];
    for (let i = 0; i < 12; i++) {
      values = smoother.bands('b', frameAt(analysis, 1 + i / 30).spectrum, points, {
        smoothing: 0,
        gain: 1,
        reference: analysis.reference.full,
        curve: 4,
        spatial: true,
        wrap: true,
      });
    }
    let min = 1;
    let max = 0;
    for (let i = 0; i < values.length; i++) {
      if (values[i] < min) min = values[i];
      if (values[i] > max) max = values[i];
    }
    return max - min;
  };

  const few = shaped(8);
  if (few < 0.02) return `FALHOU: a suavização achatou uma forma de 8 pontas (${few.toFixed(3)})`;

  return `OK: atraso real, curva de ${flat.toFixed(1)} para ${pointed.toFixed(1)} bandas altas, 8 pontas sobrevivem`;
}

/* ------------------------------------------------- 1.17: letra e companhia */

/** A scene with nothing in it but a flat backdrop, for checks that add one thing. */
function blank(color = '#000000'): Scene {
  const scene = base();
  scene.visualizer.enabled = false;
  scene.texts = [];
  scene.images = [];
  scene.particles = [];
  scene.backdrop = {
    ...scene.backdrop,
    mode: 'color',
    color,
    gradient: { ...scene.backdrop.gradient, on: false },
    filter: { ...scene.backdrop.filter, vignette: 0, tintAmount: 0 },
    movement: 'none',
    motionBlur: 0,
  };
  return scene;
}

function snapshot(
  scene: Scene,
  analysis: Analysis,
  W: number,
  H: number,
  times: number[],
  context?: SceneContext,
) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const smoother = new Smoother();
  for (const t of times) {
    renderFrame(ctx, null, scene, frameAt(analysis, t), { images: new Map() }, smoother, context);
  }
  return ctx.getImageData(0, 0, W, H).data;
}

/** Mean brightness 0..1 — proportional to covered area, antialiased edges included. */
function brightness(px: Uint8ClampedArray) {
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2];
  return sum / ((px.length / 4) * 765);
}

function pixelDistance(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) diff += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]);
  return diff / (a.length / 4);
}

/**
 * Particle sizes are pixels of a 1080-line frame. In raw pixels the same field
 * covered four times as much of a 540p preview as of the 1080p file, so the
 * preview promised something the export did not deliver.
 */
function checkParticleScale(analysis: Analysis): string {
  const cover = (W: number, H: number) => {
    const scene = blank();
    scene.particles = [
      {
        ...makeParticles(),
        shape: 'dot',
        direction: 'up',
        color: '#ffffff',
        count: 200,
        size: 6,
        opacity: 100,
        glow: false,
      },
    ];
    const px = snapshot(scene, analysis, W, H, [2]);
    return px ? brightness(px) : null;
  };
  const small = cover(960, 540);
  const big = cover(1920, 1080);
  if (small === null || big === null) return 'FALHOU: sem contexto 2d';
  if (big <= 0) return 'FALHOU: nenhuma partícula desenhada';
  const ratio = small / big;
  if (Math.abs(ratio - 1) > 0.25) {
    return `FALHOU: em 540p as partículas cobrem ${ratio.toFixed(2)}x o que cobrem em 1080p`;
  }
  return `OK: mesma cobertura em 540p e 1080p (${ratio.toFixed(2)}x)`;
}

/**
 * Lyrics, "now playing" text and the fade are all functions of the time and
 * the project. Each one must show up when it should, stay away when it should
 * not, and give the same frame whatever order the frames are drawn in.
 */
function checkLyrics(analysis: Analysis): string {
  const W = 480;
  const H = 270;
  const lines = [makeLine('PRIMEIRA LINHA', 1), makeLine('SEGUNDA, BEM MAIS LONGA', 3)];
  const context: SceneContext = { spans: null, lyrics: lines, range: { start: 0, end: 10 } };

  const lyricScene = () => {
    const scene = blank();
    scene.lyrics = { ...scene.lyrics, on: true, fade: 0, transition: 'fade', color: '#ffffff', size: 80 };
    return scene;
  };
  const at = (t: number) => snapshot(lyricScene(), analysis, W, H, [t], context);

  const before = at(0.5);
  const first = at(2);
  const second = at(4);
  if (!before || !first || !second) return 'FALHOU: sem contexto 2d';
  if (brightness(before) > 0.001) return 'FALHOU: a letra aparece antes do primeiro verso';
  if (brightness(first) < 0.002) return 'FALHOU: o verso não aparece no tempo dele';
  if (pixelDistance(first, second) < 0.5) return 'FALHOU: o segundo verso desenha igual ao primeiro';

  // Out of order: the first verse drawn after the second must be the same picture.
  const again = snapshot(lyricScene(), analysis, W, H, [4, 2], context);
  if (!again || pixelDistance(first, again) > 0.01) {
    return 'FALHOU: o verso depende da ordem dos quadros';
  }

  const hidden = lyricScene();
  hidden.lyrics.on = false;
  const off = snapshot(hidden, analysis, W, H, [2], context);
  if (!off || brightness(off) > 0.001) return 'FALHOU: desligar a letra no formato não esconde';

  // "Now playing": the same text element shows another name in another track.
  const spans: TrackSpan[] = [
    { index: 0, name: 'AAA', artist: '', title: 'AAA', start: 0, end: 5 },
    { index: 1, name: 'WWWWWWWWW', artist: '', title: 'WWWWWWWWW', start: 5, end: 10 },
  ];
  const playing = blank();
  playing.texts = [{ ...makeText('{faixa}'), size: 90 }];
  const withSpans: SceneContext = { spans, lyrics: [], range: { start: 0, end: 10 } };
  const one = snapshot(playing, analysis, W, H, [2], withSpans);
  const two = snapshot(playing, analysis, W, H, [7], withSpans);
  if (!one || !two) return 'FALHOU: sem contexto 2d';
  if (pixelDistance(one, two) < 0.5) return 'FALHOU: {faixa} não troca de nome entre as faixas';

  // Fade from black at the start of the cut, over a white frame.
  const fading = blank('#ffffff');
  fading.fade = { in: 2, out: 0 };
  const edge = snapshot(fading, analysis, W, H, [0.05], withSpans);
  const middle = snapshot(fading, analysis, W, H, [5], withSpans);
  if (!edge || !middle) return 'FALHOU: sem contexto 2d';
  if (brightness(edge) > 0.1 || brightness(middle) < 0.9) {
    return `FALHOU: fade de entrada — começo ${brightness(edge).toFixed(2)}, meio ${brightness(middle).toFixed(2)}`;
  }

  return 'OK: verso no tempo certo, fora de ordem igual, {faixa} troca, fade do preto';
}

/**
 * A mirrored reflection has to come out as a mirror image. The points used to
 * sit on whole steps from the top, which put every axis of symmetry half a
 * step off the vertical: a four-way petal with 32 points came out turned 5.6°,
 * eighteen points 10°. Three-way had a seam on top of that, where the third
 * run's treble met the first run's bass.
 *
 * The rotation case turns a left-right mirror by 90°, so it has to come out
 * mirrored top to bottom instead — and no longer left to right.
 */
function checkSymmetry(analysis: Analysis): string {
  const W = 400;
  const H = 400;
  const cases: [Visualizer['shape']['reflection'], number, 'x' | 'y' | 'xy'][] = [
    ['vertical', 0, 'x'],
    ['3-way', 0, 'x'],
    ['4-way', 0, 'xy'],
    ['vertical', 90, 'y'],
  ];
  const times = Array.from({ length: 8 }, (_, i) => 1 + i / 30);
  const draw = (
    style: 'blob' | 'bar',
    count: number,
    reflection: Visualizer['shape']['reflection'],
    rotation: number,
    source = analysis,
  ) => {
    const scene = blank();
    const v = scene.visualizer;
    v.enabled = true;
    v.media = '';
    v.shape = {
      ...v.shape,
      shape: 'circle',
      style,
      reflection,
      barCount: count,
      x: 0,
      y: 0,
      diameter: 40,
      waveHeight: 60,
      stretchX: 100,
      stretchY: 100,
      rotation,
    };
    v.motion = { ...v.motion, drift: 0, rumble: 0, spin: 0 };
    v.effects = {
      ...v.effects,
      glow: { ...v.effects.glow, on: false },
      fire: 0,
      shadow: { ...v.effects.shadow, on: false },
    };
    v.layers = [{ ...makeVizLayer('#ffffff', 'A', 0), range: 'wide' }];
    return snapshot(scene, source, W, H, times);
  };

  for (const style of ['blob', 'bar'] as const) {
    for (const count of [18, 36]) {
      for (const [reflection, rotation, axes] of cases) {
        const px = draw(style, count, reflection, rotation);
        if (!px) return 'FALHOU: sem contexto 2d';

        let total = 0;
        let across = 0;
        let updown = 0;
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const a = px[(y * W + x) * 4];
            total += a;
            across += Math.abs(a - px[(y * W + (W - 1 - x)) * 4]);
            updown += Math.abs(a - px[((H - 1 - y) * W + x) * 4]);
          }
        }
        across /= Math.max(1, total);
        updown /= Math.max(1, total);
        const off = Math.max(axes === 'y' ? 0 : across, axes === 'x' ? 0 : updown);
        const where = `reflexão "${reflection}"${rotation ? ` virada ${rotation}°` : ''} com ${count} pontas em ${style}`;
        if (off > 0.03) {
          return `FALHOU: ${where} sai torta (${(off * 100).toFixed(1)}% fora do espelho)`;
        }
        // A turn that changes nothing would pass the line above for free.
        if (axes === 'y' && across < 0.1) return `FALHOU: ${where} não virou`;
      }
    }
  }

  // The turned ones repeat one run without mirroring it: "across" twice,
  // 180° apart, "3-turn" three times, 120° apart. The same picture a turn on,
  // and no mirror image of itself.
  for (const [reflection, copies] of [['across', 2], ['3-turn', 3]] as const) {
    for (const count of [18, 36]) {
      const px = draw('blob', count, reflection, 0);
      if (!px) return 'FALHOU: sem contexto 2d';
      const c = Math.cos((2 * Math.PI) / copies);
      const sn = Math.sin((2 * Math.PI) / copies);
      let total = 0;
      let turned = 0;
      let mirrored = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const a = px[(y * W + x) * 4];
          const dx = x - W / 2 + 0.5;
          const dy = y - H / 2 + 0.5;
          const rx = Math.round(W / 2 - 0.5 + dx * c - dy * sn);
          const ry = Math.round(H / 2 - 0.5 + dx * sn + dy * c);
          total += a;
          if (rx >= 0 && ry >= 0 && rx < W && ry < H) turned += Math.abs(a - px[(ry * W + rx) * 4]);
          mirrored += Math.abs(a - px[(y * W + (W - 1 - x)) * 4]);
        }
      }
      turned /= Math.max(1, total);
      mirrored /= Math.max(1, total);
      const name = reflection === 'across' ? 'Cruzada' : '3↻';
      if (turned > 0.08) {
        return `FALHOU: ${name} com ${count} pontas não se repete a cada ${360 / copies}° (${(turned * 100).toFixed(1)}% fora)`;
      }
      if (mirrored < 0.1) return `FALHOU: ${name} com ${count} pontas saiu espelhado`;
    }
  }

  // Where the runs start. On a spectrum that falls steadily from the low end
  // the shape reaches furthest where each run begins: the upper left (−45°)
  // for "across", and −60°, 60° and 180° for "3-turn".
  const ramp = rampAnalysis();
  const sector = (px: Uint8ClampedArray, centre: number, half: number) => {
    let mass = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const dx = x - W / 2 + 0.5;
        const dy = y - H / 2 + 0.5;
        const angle = (Math.atan2(dx, -dy) * 180) / Math.PI;
        const off = Math.abs(((angle - centre + 540) % 360) - 180);
        if (off <= half) mass += px[(y * W + x) * 4];
      }
    }
    return mass;
  };
  const starts: [Visualizer['shape']['reflection'], number[], number[]][] = [
    ['across', [-45, 135], [45, -135]],
    ['3-turn', [-60, 60, 180], [0, 120, -120]],
  ];
  for (const [reflection, at, not] of starts) {
    const px = draw('blob', 36, reflection, 0, ramp);
    if (!px) return 'FALHOU: sem contexto 2d';
    const here = at.reduce((sum, a) => sum + sector(px, a, 20), 0);
    const there = not.reduce((sum, a) => sum + sector(px, a, 20), 0);
    const name = reflection === 'across' ? 'Cruzada' : '3↻';
    if (here <= there * 1.1) return `FALHOU: ${name} não começa em ${at[0]}° (${here} contra ${there})`;
    // And it runs anticlockwise: just left of each start is still loud, just
    // right of it is the far end of the previous run, the quiet treble.
    const left = at.reduce((sum, a) => sum + sector(px, a - 25, 10), 0);
    const right = at.reduce((sum, a) => sum + sector(px, a + 25, 10), 0);
    if (left <= right * 1.1) return `FALHOU: ${name} anda no sentido horário (${left} contra ${right})`;
  }
  return 'OK: vertical, 3× e 4× espelhadas com 18 e 36 pontas; rotação vira o eixo; Cruzada e 3↻ giram sem espelho e começam no lugar';
}

/**
 * Sensitivity and fall smoothing reach the drawing. More gain has to cover
 * more of the frame; more smoothing has to hold the shape up after the kick
 * has died away, while no smoothing lets it fall with the sound.
 */
function checkResponse(analysis: Analysis): string {
  const render = (sensitivity: number, smoothing: number, times: number[]) => {
    const scene = blank();
    const v = scene.visualizer;
    v.enabled = true;
    v.media = '';
    v.shape = {
      ...v.shape,
      shape: 'circle',
      style: 'bar',
      reflection: 'none',
      barCount: 64,
      diameter: 30,
      waveHeight: 70,
      x: 0,
      y: 0,
      stretchX: 100,
      stretchY: 100,
      rotation: 0,
    };
    // Curve 1, so the drawing is in proportion to the signal.
    v.motion = { ...v.motion, drift: 0, rumble: 0, spin: 0, bounce: 0, delay: 0, curve: 1, sensitivity, smoothing };
    v.effects = {
      ...v.effects,
      glow: { ...v.effects.glow, on: false },
      fire: 0,
      shadow: { ...v.effects.shadow, on: false },
    };
    v.layers = [{ ...makeVizLayer('#ffffff', 'A', 0), range: 'full', band: { from: 0, to: 35 } }];
    const px = snapshot(scene, analysis, 360, 360, times);
    return px ? brightness(px) : NaN;
  };

  // A fifth of a second into a kick's decay, with the bass at about 40%.
  const settled = Array.from({ length: 7 }, (_, i) => 0.9 + i / 30);
  const normal = render(100, 45, settled);
  const loud = render(250, 45, settled);
  if (Number.isNaN(normal)) return 'FALHOU: sem contexto 2d';
  if (loud < normal * 1.15) {
    return `FALHOU: sensibilidade 250% não aumenta a forma (${normal.toFixed(4)} → ${loud.toFixed(4)})`;
  }

  // From the kick to the quiet just before the next one.
  const fall = Array.from({ length: 13 }, (_, i) => 1.0 + i / 30);
  const quick = render(100, 0, fall);
  const held = render(100, 90, fall);
  if (held < quick * 1.1) {
    return `FALHOU: suavidade 90% não segura a queda (${quick.toFixed(4)} → ${held.toFixed(4)})`;
  }
  return `OK: sensibilidade ${((loud / normal - 1) * 100).toFixed(0)}% maior, suavidade segura ${((held / quick - 1) * 100).toFixed(0)}% na queda`;
}

/** The bar fills with the time, in every style, and the track scope restarts per track. */
function checkProgress(analysis: Analysis): string {
  const W = 480;
  const H = 270;
  const spans: TrackSpan[] = [
    { index: 0, name: 'A', artist: '', title: 'A', start: 0, end: 5 },
    { index: 1, name: 'B', artist: '', title: 'B', start: 5, end: 10 },
  ];
  const context: SceneContext = { spans, lyrics: [], range: { start: 0, end: 10 } };
  const at = (t: number, patch: Partial<Scene['progress']>) => {
    const scene = blank();
    scene.progress = { ...scene.progress, on: true, restOpacity: 0, knob: false, height: 30, ...patch };
    const px = snapshot(scene, analysis, W, H, [t], context);
    return px ? brightness(px) : -1;
  };

  for (const style of ['bar', 'segments', 'ring'] as const) {
    const early = at(1, { style });
    const late = at(9, { style });
    if (early < 0 || late < 0) return 'FALHOU: sem contexto 2d';
    if (late < early * 3) {
      return `FALHOU: "${style}" não enche com o tempo (${early.toFixed(4)} → ${late.toFixed(4)})`;
    }
  }

  // Track scope: just after the hand-over the bar is nearly empty again.
  const endOfFirst = at(4.9, { scope: 'track' });
  const startOfSecond = at(5.2, { scope: 'track' });
  if (startOfSecond > endOfFirst / 3) return 'FALHOU: a barra da faixa não recomeça na troca';

  return 'OK: barra, blocos e anel enchem; por faixa recomeça na troca';
}

/** A reactive layer has to actually change colour when the kick lands. */
function checkReactiveColor(analysis: Analysis): string {
  // Frames running into the loudest kick of the test signal, so the level is
  // up when the last one is drawn — whatever the signal's timing happens to be.
  let loudest = 8;
  for (let i = 8; i < analysis.frames; i++) if (analysis.bass(i) > analysis.bass(loudest)) loudest = i;
  const times = Array.from({ length: 8 }, (_, i) => (loudest - 7 + i) / analysis.fps);

  const render = (react: boolean) => {
    const scene = blank();
    scene.visualizer.enabled = true;
    scene.visualizer.effects.glow = { ...scene.visualizer.effects.glow, on: false };
    scene.visualizer.effects.fire = 0;
    scene.visualizer.layers = [
      { ...makeVizLayer('#ff0000', 'A', 0), react: { on: react, color: '#00ff00', amount: 100 } },
    ];
    return snapshot(scene, analysis, 400, 400, times);
  };
  const plain = render(false);
  const hit = render(true);
  if (!plain || !hit) return 'FALHOU: sem contexto 2d';
  let green = 0;
  for (let i = 1; i < hit.length; i += 4) green += hit[i] - plain[i];
  if (green / (hit.length / 4) < 0.5) return 'FALHOU: a cor na batida não muda nada';
  return 'OK: a camada puxa para a cor do pico na batida';
}

/** A circle visualizer on a black frame with nothing else that moves. */
function circleScene(
  shape: Partial<Visualizer['shape']>,
  motion: Partial<Visualizer['motion']>,
  layers: Visualizer['layers'],
): Scene {
  const scene = blank();
  const v = scene.visualizer;
  v.enabled = true;
  v.media = '';
  v.shape = {
    ...v.shape,
    shape: 'circle',
    x: 0,
    y: 0,
    stretchX: 100,
    stretchY: 100,
    rotation: 0,
    spread: 0,
    ...shape,
  };
  v.motion = { ...v.motion, drift: 0, rumble: 0, spin: 0, bounce: 0, delay: 0, ...motion };
  v.effects = {
    ...v.effects,
    glow: { ...v.effects.glow, on: false },
    fire: 0,
    shadow: { ...v.effects.shadow, on: false },
  };
  v.layers = layers;
  return scene;
}

/** Furthest lit pixel from the centre, by channel (0 red, 1 green, 2 blue). */
function reach(px: Uint8ClampedArray, W: number, H: number, channel: number) {
  let far = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (px[(y * W + x) * 4 + channel] < 128) continue;
      far = Math.max(far, Math.hypot(x - W / 2, y - H / 2));
    }
  }
  return far;
}

/**
 * The layers behind the front one. With a separation, 'web' widens and softens
 * them so they show around the front curve instead of hiding exactly under it;
 * 'combo' also makes them taller; 'stack' ignores the setting.
 */
function checkSeparation(analysis: Analysis): string {
  const W = 360;
  const H = 360;
  const times = Array.from({ length: 8 }, (_, i) => 2.77 + i / 30);
  const render = (layerMode: Visualizer['shape']['layerMode'], spread: number, frontOpacity = 100) => {
    const front = { ...makeVizLayer('#00ff00', 'Frente', 0), range: 'wide' as const, opacity: frontOpacity };
    const back = { ...makeVizLayer('#ff0000', 'Trás', 1), range: 'wide' as const, scale: 100 };
    const scene = circleScene(
      { style: 'solid', reflection: 'none', barCount: 120, diameter: 30, waveHeight: 50, smooth: false, layerMode, spread },
      { curve: 3 },
      [front, back],
    );
    return snapshot(scene, analysis, W, H, times);
  };
  const redOnly = (px: Uint8ClampedArray) => {
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] > 128 && px[i + 1] < 64) n++;
    return n;
  };

  const same = render('web', 0);
  const apart = render('web', 100);
  if (!same || !apart) return 'FALHOU: sem contexto 2d';
  if (redOnly(apart) < redOnly(same) + 200) {
    return `FALHOU: com separação a camada de trás continua escondida (${redOnly(same)} → ${redOnly(apart)} pixels)`;
  }

  const stack0 = render('stack', 0);
  const stack100 = render('stack', 100);
  if (!stack0 || !stack100) return 'FALHOU: sem contexto 2d';
  if (pixelDistance(stack0, stack100) > 0.01) return 'FALHOU: a separação mexeu no Empilhar';

  // Only the back layer drawn, to see how far it reaches on its own.
  const reachOf = (mode: Visualizer['shape']['layerMode'], spread: number) => {
    const px = render(mode, spread, 0);
    return px ? reach(px, W, H, 0) : 0;
  };
  const comboGrow = reachOf('combo', 100) / Math.max(1, reachOf('combo', 0));
  const webGrow = reachOf('web', 100) / Math.max(1, reachOf('web', 0));
  if (comboGrow < webGrow + 0.15) {
    return `FALHOU: em Combinar a camada de trás não cresce (${comboGrow.toFixed(2)}× contra ${webGrow.toFixed(2)}× no Sobrepor)`;
  }
  return `OK: separação mostra a camada de trás (${redOnly(same)} → ${redOnly(apart)} px), Empilhar não muda, Combinar estica ${comboGrow.toFixed(2)}×`;
}

/**
 * The pulse and the fire follow the front layer. The pulse reads the mean of
 * its reading, so a sustained passage keeps the ring open even when no kick
 * is landing; the fire takes the layer's colour instead of a fixed orange.
 */
function checkPulse(analysis: Analysis): string {
  const W = 360;
  const H = 360;
  // A quarter of a second after a kick: the bass peak has died, the rest of
  // the spectrum is still sounding.
  const times = Array.from({ length: 8 }, (_, i) => 1.0 + i / 30);
  const ring = (bounce: number) => {
    const scene = circleScene(
      { style: 'line', reflection: 'none', barCount: 120, diameter: 30, waveHeight: 0, barWidth: 100, separation: 0 },
      { curve: 1, bounce },
      [{ ...makeVizLayer('#ffffff', 'A', 0), range: 'wide' }],
    );
    const px = snapshot(scene, analysis, W, H, times);
    return px ? reach(px, W, H, 0) : 0;
  };
  const still = ring(0);
  const pulsing = ring(200);
  if (!still) return 'FALHOU: sem contexto 2d';
  if (pulsing < still * 1.1) {
    return `FALHOU: sem bumbo o pulso não abre o anel (${still.toFixed(0)} → ${pulsing.toFixed(0)} px)`;
  }

  // After a full kick (3.0 s) the bass falls to a quarter in five frames; the
  // pulse holds on to more than that.
  const after = (frames: number) => {
    const scene = circleScene(
      { style: 'line', reflection: 'none', barCount: 120, diameter: 30, waveHeight: 0, barWidth: 100, separation: 0 },
      { curve: 1, bounce: 200, smoothing: 0 },
      [{ ...makeVizLayer('#ffffff', 'A', 0), range: 'bass' }],
    );
    const px = snapshot(scene, analysis, W, H, Array.from({ length: 10 + frames }, (_, i) => 2.7 + i / 30));
    return px ? reach(px, W, H, 0) : 0;
  };
  const base = ring(0);
  const peak = after(0);
  const later = after(5);
  const held = (later - base) / Math.max(1, peak - base);
  if (held < 0.2) return `FALHOU: o pulso cai junto com o bumbo (${(held * 100).toFixed(0)}% cinco quadros depois)`;

  const fire = circleScene(
    { style: 'solid', reflection: 'none', barCount: 120, diameter: 30, waveHeight: 40 },
    { curve: 3 },
    [{ ...makeVizLayer('#00ff00', 'A', 0), opacity: 0 }],
  );
  fire.visualizer.effects.fire = 100;
  const px = snapshot(fire, analysis, W, H, times);
  if (!px) return 'FALHOU: sem contexto 2d';
  let red = 0;
  let green = 0;
  for (let i = 0; i < px.length; i += 4) {
    red += px[i];
    green += px[i + 1];
  }
  if (green < red * 2 || green === 0) {
    return `FALHOU: o fogo não sai na cor da camada (vermelho ${red}, verde ${green})`;
  }
  return `OK: sem bumbo o pulso abre o anel ${(pulsing / still).toFixed(2)}×, segura ${(held * 100).toFixed(0)}% depois do bumbo; fogo na cor da camada`;
}

/**
 * Filled shapes and what sits on them. Without the hollow the solid style is
 * a disc; the centre image is drawn over it, not under. Inner glow lights the
 * inside of the edges and leaves the air outside dark — it used to bring the
 * outer halo along.
 */
function checkFill(analysis: Analysis): string {
  const W = 360;
  const H = 360;
  const times = Array.from({ length: 6 }, (_, i) => 1 + i / 30);
  const draw = (scene: Scene, logo = false) => {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const images = new Map<string, CanvasImageSource>();
    if (logo) {
      const mark = document.createElement('canvas');
      mark.width = 64;
      mark.height = 64;
      const m = mark.getContext('2d');
      if (!m) return null;
      m.fillStyle = '#0000ff';
      m.fillRect(0, 0, 64, 64);
      images.set(`viz:${scene.id}`, mark);
    }
    const smoother = new Smoother();
    for (const t of times) renderFrame(ctx, null, scene, frameAt(analysis, t), { images }, smoother);
    return ctx.getImageData(0, 0, W, H).data;
  };
  const centre = (px: Uint8ClampedArray) => {
    const i = ((H / 2) * W + W / 2) * 4;
    return [px[i], px[i + 1], px[i + 2]];
  };
  const disc = (hollow: boolean) =>
    circleScene(
      { style: 'solid', reflection: 'none', barCount: 120, diameter: 40, waveHeight: 20, hollow, imageSize: 50 },
      { curve: 3 },
      [makeVizLayer('#ffffff', 'A', 0)],
    );

  const ring = draw(disc(true));
  const full = draw(disc(false));
  if (!ring || !full) return 'FALHOU: sem contexto 2d';
  if (centre(ring)[0] > 40) return 'FALHOU: com o centro vazado o meio não ficou vazio';
  if (centre(full)[0] < 200) return 'FALHOU: sem o centro vazado a forma não fecha o meio';

  const withLogo = draw(disc(false), true);
  if (!withLogo) return 'FALHOU: sem contexto 2d';
  const [r, , b] = centre(withLogo);
  if (b < 200 || r > 60) return `FALHOU: a forma cheia cobre a imagem do centro (rgb ${centre(withLogo)})`;

  // A grey disc with a white glow. The disc's edge sits at 72 px.
  const glowing = (type: 'inner' | 'outer' | null) => {
    const scene = circleScene(
      { style: 'solid', reflection: 'none', barCount: 120, diameter: 40, waveHeight: 0, hollow: false },
      { curve: 3 },
      [makeVizLayer('#404040', 'A', 0)],
    );
    scene.visualizer.effects.glow = type
      ? { ...scene.visualizer.effects.glow, on: true, type, color: '#ffffff', blur: 20, scale: 100 }
      : { ...scene.visualizer.effects.glow, on: false };
    return draw(scene);
  };
  const ringMean = (px: Uint8ClampedArray, from: number, to: number) => {
    let sum = 0;
    let n = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const d = Math.hypot(x - W / 2, y - H / 2);
        if (d < from || d > to) continue;
        sum += px[(y * W + x) * 4];
        n++;
      }
    }
    return sum / Math.max(1, n);
  };
  const plain = glowing(null);
  const inner = glowing('inner');
  const outer = glowing('outer');
  if (!plain || !inner || !outer) return 'FALHOU: sem contexto 2d';
  const outside = ringMean(inner, 80, 110);
  if (ringMean(outer, 80, 110) < 5) return 'FALHOU: o brilho externo nem acende fora da forma';
  if (outside > 2) return `FALHOU: o brilho interno ainda faz halo por fora (${outside.toFixed(1)})`;
  if (ringMean(inner, 60, 70) < ringMean(plain, 60, 70) + 8) {
    return 'FALHOU: o brilho interno não acende a borda por dentro';
  }
  // "In each layer's colour": a red layer under a blue glow glows red.
  const own = circleScene(
    { style: 'solid', reflection: 'none', barCount: 120, diameter: 40, waveHeight: 0, hollow: false },
    { curve: 3 },
    [makeVizLayer('#ff0000', 'A', 0)],
  );
  own.visualizer.effects.glow = { ...own.visualizer.effects.glow, on: true, type: 'outer', color: '#0000ff', blur: 20, scale: 100, perLayer: true };
  const ownPx = draw(own);
  if (!ownPx) return 'FALHOU: sem contexto 2d';
  let red = 0;
  let blue = 0;
  for (let d = 80; d <= 110; d++) {
    const i = ((H / 2) * W + W / 2 + d) * 4;
    red += ownPx[i];
    blue += ownPx[i + 2];
  }
  if (red <= blue) return `FALHOU: brilho na cor de cada camada saiu na cor do brilho (r ${red}, b ${blue})`;
  // Inverted, each point stands out by what it falls short of the layer's
  // peak in the frame. On a ramp at half scale the bass, the peak, stays on
  // the base circle (72 px) and the treble stands out; resting at full height
  // (1.19.2) put the bass half the height out.
  const ramp = rampAnalysis();
  const halfRamp = circleScene(
    { style: 'solid', reflection: 'vertical', barCount: 120, diameter: 40, waveHeight: 40, hollow: false, invert: true, smooth: false },
    { curve: 1, sensitivity: 50, smoothing: 0 },
    [makeVizLayer('#00ff00', 'A', 0)],
  );
  const rampCanvas = document.createElement('canvas');
  rampCanvas.width = W;
  rampCanvas.height = H;
  const rampCtx = rampCanvas.getContext('2d', { willReadFrequently: true });
  if (!rampCtx) return 'FALHOU: sem contexto 2d';
  const rampSmoother = new Smoother();
  for (const t of times) renderFrame(rampCtx, null, halfRamp, frameAt(ramp, t), { images: new Map() }, rampSmoother);
  const rampPx = rampCtx.getImageData(0, 0, W, H).data;
  const along = (sign: number) => {
    let far = 0;
    for (let d = 0; d < H / 2; d++) if (rampPx[((H / 2 + sign * d) * W + W / 2) * 4 + 1] > 128) far = d;
    return far;
  };
  const top = along(-1);
  const bottom = along(1);
  if (top > 78) return `FALHOU: invertida, o pico (grave) não fica no círculo base (${top} px, base 72)`;
  if (bottom < 82) return `FALHOU: invertida, o agudo não se abre para fora (${bottom} px, base 72)`;

  // In a combo the layer behind is taller, so where it is quiet it stands
  // outside the front one instead of hiding under it.
  const inverted = circleScene(
    { style: 'solid', reflection: 'none', barCount: 120, diameter: 30, waveHeight: 40, hollow: false, invert: true, layerMode: 'combo', spread: 100 },
    { curve: 3 },
    [
      { ...makeVizLayer('#00ff00', 'Frente', 0), range: 'wide' },
      { ...makeVizLayer('#ff0000', 'Trás', 1), range: 'wide' },
    ],
  );
  const sunk = draw(inverted);
  if (!sunk) return 'FALHOU: sem contexto 2d';
  let behind = 0;
  for (let i = 0; i < sunk.length; i += 4) if (sunk[i] > 128 && sunk[i + 1] < 64) behind++;
  if (behind < 1000) return `FALHOU: invertida, a camada de trás some atrás da da frente (${behind} px)`;
  return `OK: centro cheio ou vazado, imagem do centro por cima, brilho interno sem halo, invertida com o pico na base e a de trás por fora (${behind} px)`;
}

/**
 * The spectrum is read one frame ahead of the picture, the samples of the
 * wave style are not — their window is not behind the sound.
 */
function checkAhead(analysis: Analysis): string {
  for (const t of [0.5, 1.5, 4.2]) {
    const i = analysis.frameAt(t);
    const f = frameAt(analysis, t);
    const want = analysis.spectrum(i + 1);
    for (let b = 0; b < want.length; b++) {
      if (f.spectrum[b] !== want[b]) return `FALHOU: em ${t} s o espectro não é o do quadro seguinte`;
    }
    const wave = analysis.wave(i);
    for (let b = 0; b < wave.length; b++) {
      if (f.wave[b] !== wave[b]) return `FALHOU: em ${t} s a onda foi adiantada junto`;
    }
  }
  return 'OK: espectro um quadro à frente, onda no lugar';
}

/**
 * `letters` picks checks by their letter ("Y", "E,D"); the timing tables only
 * run when nothing is picked, since they take minutes on a slow GPU.
 */
export async function runBenchmark(letters = '') {
  const analysis = fakeAnalysis(30, 10);
  const only = letters
    .toUpperCase()
    .split(/[\s,]+/)
    .filter(l => /^[A-Z]$/.test(l));
  if (only.length === 0) await measureAll(analysis);

  const checks: [string, string, () => string | Promise<string>][] = [
    ['T', 'canvas com imagem', () => checkTaint(analysis)],
    ['S', 'cenas independentes', checkScenes],
    ['R', 'trecho por formato', checkTrims],
    ['F', 'efeitos de acabamento', () => checkEffects(analysis)],
    ['V', 'estilos e faixas', () => checkStyles(analysis)],
    ['D', 'ataque e queda', checkDynamics],
    ['E', 'espectro', () => checkSpectrum(analysis)],
    ['P', 'sinal reativo', () => checkReactive(analysis)],
    ['M', 'movimento do fundo', checkBackdropMotion],
    ['Z', 'escala das partículas', () => checkParticleScale(analysis)],
    ['L', 'letra, faixa e fade', () => checkLyrics(analysis)],
    ['C', 'cor na batida', () => checkReactiveColor(analysis)],
    ['K', 'barra de progresso', () => checkProgress(analysis)],
    ['Y', 'simetria da reflexão', () => checkSymmetry(analysis)],
    ['H', 'sensibilidade e queda', () => checkResponse(analysis)],
    ['N', 'camadas de trás', () => checkSeparation(analysis)],
    ['B', 'pulso e fogo', () => checkPulse(analysis)],
    ['A', 'espectro adiantado', () => checkAhead(analysis)],
    ['O', 'forma cheia e brilho', () => checkFill(analysis)],
    ['W', 'vídeo de fundo', () => measureVideoSeek(analysis, CAT)],
    ['G', 'exportar pela GPU', () => checkGpuExport(analysis)],
  ];
  for (const [letter, name, run] of checks) {
    if (only.length > 0 && !only.includes(letter)) continue;
    let result: string;
    try {
      result = await run();
    } catch (e) {
      result = `FALHOU: ${e instanceof Error ? e.message : String(e)}`;
    }
    console.log(`BENCH ${`${letter}. ${name}`.padEnd(29)} ${result}`);
  }

  console.log('BENCH FIM');
}

async function measureAll(analysis: Analysis) {
  const rows: string[] = [];

  for (const v of variants()) {
    const { draw, read } = await measure(v, analysis);
    const total = draw + read;
    rows.push(
      `${v.name.padEnd(26)} desenho ${draw.toFixed(1).padStart(6)} ms | leitura ${read
        .toFixed(1)
        .padStart(6)} ms | total ${total.toFixed(1).padStart(6)} ms | ${(1000 / total)
        .toFixed(1)
        .padStart(5)} q/s`,
    );
    console.log(`BENCH ${rows[rows.length - 1]}`);
  }

  for (const [w, h, label] of [[1920, 1080, '1080p']] as const) {
    const r = await measureWebCodecs(w, h, analysis);
    console.log(
      r
        ? `BENCH E. WebCodecs ${label.padEnd(14)} total ${r.ms.toFixed(1).padStart(6)} ms | ${(
            1000 / r.ms
          )
            .toFixed(1)
            .padStart(5)} q/s | ${r.kb.toFixed(0)} KB/quadro`
        : `BENCH E. WebCodecs ${label} indisponível`,
    );
  }

  const pipelines: [string, boolean, boolean, string, string, number?][] = [
    ['P1. antes (sw, x264 medium)', true, false, 'libx264', 'medium'],
    ['P2. GPU, x264 medium', false, false, 'libx264', 'medium'],
    ['P3. GPU+encav, x264 medium', false, true, 'libx264', 'medium'],
    ['P4. GPU+encav, x264 faster', false, true, 'libx264', 'faster'],
    ['P5. GPU+encav, x264 veryfast', false, true, 'libx264', 'veryfast'],
    ['P6. GPU+encav, NVENC', false, true, 'h264_nvenc', 'p5'],
    ['P7. encav. 3, x264 medium', false, true, 'libx264', 'medium', 3],
    ['P8. encav. 6, x264 medium', false, true, 'libx264', 'medium', 6],
    ['P9. encav. 6, NVENC', false, true, 'h264_nvenc', 'p5', 6],
  ];
  for (const [label, software, overlap, encoder, preset, depth] of pipelines) {
    try {
      await measurePipeline(
        label,
        1920,
        1080,
        analysis,
        software,
        overlap,
        encoder,
        preset,
        depth ?? 1,
      );
    } catch (e) {
      console.log(`BENCH ${label} falhou: ${e instanceof Error ? e.message : String(e)}`);
      await window.noir.export.cancel().catch(() => {});
    }
  }
}

