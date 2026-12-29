import {
  DEFAULT_BACKDROP,
  DEFAULT_VISUALIZER,
  type Backdrop,
  type ParticleEl,
  type Scene,
  type TextEl,
  type Visualizer,
  makeParticles,
  makeText,
  makeVizLayer,
} from './types';

export type Preset = {
  id: string;
  name: string;
  hint: string;
  build: () => Pick<Scene, 'backdrop' | 'visualizer' | 'texts' | 'particles'>;
};

const backdrop = (over: Partial<Backdrop>): Backdrop => ({
  ...structuredClone(DEFAULT_BACKDROP),
  ...over,
  filter: { ...DEFAULT_BACKDROP.filter, ...(over.filter ?? {}) },
  gradient: { ...DEFAULT_BACKDROP.gradient, ...(over.gradient ?? {}) },
});

const visualizer = (
  shape: Partial<Visualizer['shape']>,
  motion: Partial<Visualizer['motion']>,
  effects: Partial<Visualizer['effects']>,
  layers: Visualizer['layers'],
): Visualizer => ({
  ...structuredClone(DEFAULT_VISUALIZER),
  layers,
  shape: { ...DEFAULT_VISUALIZER.shape, ...shape },
  motion: { ...DEFAULT_VISUALIZER.motion, ...motion },
  effects: {
    ...structuredClone(DEFAULT_VISUALIZER.effects),
    ...effects,
    glow: { ...DEFAULT_VISUALIZER.effects.glow, ...(effects.glow ?? {}) },
    shadow: { ...DEFAULT_VISUALIZER.effects.shadow, ...(effects.shadow ?? {}) },
  },
});

const text = (over: Partial<TextEl>): TextEl => ({ ...makeText(over.text), ...over });

/** Layer on a named slice of the spectrum, with an optional neon halo. */
const layer = (
  color: string,
  name: string,
  over: Partial<ReturnType<typeof makeVizLayer>> = {},
): ReturnType<typeof makeVizLayer> => ({ ...makeVizLayer(color, name), ...over });
const particles = (over: Partial<ParticleEl>): ParticleEl => ({ ...makeParticles(), ...over });

/** Built-in looks. All original — starting points, not a catalogue. */
export const PRESETS: Preset[] = [
  {
    id: 'coroa',
    name: 'Coroa',
    hint: 'Anel de barras em volta do logo, brasa quente',
    build: () => ({
      backdrop: backdrop({
        color: '#12060a',
        gradient: { on: true, color2: '#3a0d16', angle: 160 },
        filter: { ...DEFAULT_BACKDROP.filter, vignette: 45, brightness: 92 },
      }),
      visualizer: visualizer(
        { shape: 'circle', style: 'bar', barCount: 120, barWidth: 16, separation: 45, reflection: '4-way', diameter: 38, waveHeight: 70, smooth: false },
        { bounce: 36, delay: 2 },
        { glow: { on: true, type: 'outer', color: '#ff2d4a', blur: 20, scale: 75 }, fire: 25 },
        [makeVizLayer('#ff2d4a', 'Brasa'), makeVizLayer('#ffb347', 'Faísca')],
      ),
      texts: [
        text({ text: 'TÍTULO DA FAIXA', y: 62, size: 58, letterSpacing: 8, name: 'Título' }),
        text({ text: 'ARTISTA', y: 74, size: 26, bold: false, letterSpacing: 28, color: '#ff9a8b', name: 'Artista' }),
      ],
      particles: [particles({ shape: 'ember', direction: 'up', color: '#ff8a3c', count: 45, size: 3, speed: 22 })],
    }),
  },
  {
    id: 'orbita',
    name: 'Órbita',
    hint: 'Anel sólido frio, giro lento',
    build: () => ({
      backdrop: backdrop({
        color: '#05060c',
        gradient: { on: true, color2: '#101a33', angle: 220 },
        filter: { ...DEFAULT_BACKDROP.filter, vignette: 50 },
        movement: 'zoom',
        intensity: 15,
      }),
      visualizer: visualizer(
        { shape: 'circle', style: 'solid', barCount: 160, reflection: 'none', diameter: 42, waveHeight: 45, smooth: true },
        { spin: 3, bounce: 26 },
        { glow: { on: true, type: 'outer', color: '#4fd1ff', blur: 24, scale: 90 } },
        [
          { ...makeVizLayer('#4fd1ff', 'Anel'), gradient: { on: true, color2: '#a855f7', angle: 90 }, opacity: 85 },
        ],
      ),
      texts: [text({ text: 'Título da faixa', y: 78, size: 44, letterSpacing: 4 })],
      particles: [particles({ shape: 'dot', direction: 'out', color: '#7dd3fc', count: 70, size: 2, speed: 18, opacity: 50 })],
    }),
  },
  {
    id: 'fio',
    name: 'Fio',
    hint: 'Linha fina no centro, fundo desfocado',
    build: () => ({
      backdrop: backdrop({
        color: '#000000',
        gradient: { on: false, color2: '#000000', angle: 90 },
        filter: { ...DEFAULT_BACKDROP.filter, blur: 6, brightness: 70, vignette: 40 },
        movement: 'drift',
        intensity: 25,
      }),
      visualizer: visualizer(
        { shape: 'flat', style: 'bar', barCount: 128, barWidth: 10, separation: 55, reflection: 'vertical', waveHeight: 40, smooth: true },
        { bounce: 0, delay: 0 },
        { glow: { on: true, type: 'outer', color: '#ffffff', blur: 12, scale: 60 } },
        [makeVizLayer('#ffffff', 'Fio')],
      ),
      texts: [
        text({ text: 'ARTISTA — TÍTULO', y: 82, size: 24, bold: false, letterSpacing: 38, color: '#d8d8e0' }),
      ],
      particles: [],
    }),
  },
  {
    id: 'vitrine',
    name: 'Vitrine',
    hint: 'Capa ao centro, barras espelhadas atrás',
    build: () => ({
      backdrop: backdrop({
        color: '#0b0b10',
        gradient: { on: true, color2: '#241a2e', angle: 120 },
        filter: { ...DEFAULT_BACKDROP.filter, blur: 10, brightness: 60, vignette: 45 },
        scale: 112,
      }),
      visualizer: visualizer(
        { shape: 'circle', style: 'bar', barCount: 96, barWidth: 22, separation: 30, reflection: 'vertical', diameter: 34, imageSize: 92, waveHeight: 55, smooth: false },
        { bounce: 19 },
        { glow: { on: true, type: 'outer', color: '#7c5cff', blur: 14, scale: 70 }, logoGlow: true },
        [
          { ...makeVizLayer('#7c5cff', 'Barras'), gradient: { on: true, color2: '#ff5c8a', angle: 90 } },
        ],
      ),
      texts: [
        text({ text: 'Título da faixa', y: 68, size: 46 }),
        text({ text: 'ARTISTA', y: 78, size: 22, bold: false, letterSpacing: 24, color: '#a99fc4' }),
      ],
      particles: [],
    }),
  },
  {
    id: 'rastro',
    name: 'Rastro',
    hint: 'Motion blur alto, tremor no grave',
    build: () => ({
      backdrop: backdrop({
        color: '#07050a',
        gradient: { on: true, color2: '#1b0a2e', angle: 200 },
        filter: { ...DEFAULT_BACKDROP.filter, vignette: 55 },
        movement: 'rumble',
        intensity: 35,
        motionBlur: 55,
      }),
      visualizer: visualizer(
        { shape: 'circle', style: 'point', barCount: 140, barWidth: 26, separation: 20, reflection: '3-way', diameter: 36, waveHeight: 65, smooth: false },
        { curve: 8, bounce: 34, rumble: 12 },
        { glow: { on: true, type: 'outer', color: '#00e0b8', blur: 26, scale: 85 } },
        [
          layer('#00e0b8', 'Pontos', { range: 'bass' }),
          layer('#0066ff', 'Eco', { range: 'bass', opacity: 55, scale: 70 }),
        ],
      ),
      texts: [],
      particles: [particles({ shape: 'line', direction: 'out', color: '#00e0b8', count: 40, size: 2, speed: 55, opacity: 45 })],
    }),
  },
  {
    id: 'placa',
    name: 'Placa',
    hint: 'Tipografia grande, barra discreta embaixo',
    build: () => ({
      backdrop: backdrop({
        color: '#0e0e0e',
        gradient: { on: true, color2: '#1c1c1c', angle: 90 },
        filter: { ...DEFAULT_BACKDROP.filter, vignette: 22 },
      }),
      visualizer: visualizer(
        { shape: 'flat', style: 'bar', barCount: 140, barWidth: 14, separation: 50, reflection: 'none', waveHeight: 22, y: 78 },
        { bounce: 0, delay: 0 },
        { glow: { on: false, type: 'outer', color: '#ffffff', blur: 0, scale: 0 } },
        [makeVizLayer('#f5f5f5', 'Barra')],
      ),
      texts: [
        text({ text: 'TÍTULO', y: -12, size: 130, letterSpacing: -2 }),
        text({ text: 'ARTISTA', y: 6, size: 26, bold: false, letterSpacing: 42, color: '#9a9a9a' }),
      ],
      particles: [],
    }),
  },
  {
    id: 'petala',
    name: 'Pétala',
    hint: 'Blob liso de quatro pontas, neon rosa e violeta',
    build: () => ({
      backdrop: backdrop({
        color: '#05030a',
        gradient: { on: true, color2: '#160a2a', angle: 200 },
        filter: { ...DEFAULT_BACKDROP.filter, vignette: 45, saturation: 115 },
        movement: 'zoom',
        intensity: 12,
      }),
      visualizer: visualizer(
        {
          shape: 'circle',
          style: 'blob',
          barCount: 32,
          reflection: '4-way',
          diameter: 30,
          waveHeight: 55,
          smooth: false,
          layerMode: 'web',
        },
        { bounce: 11, delay: 2 },
        { glow: { on: false, type: 'outer', color: '#ff3ea5', blur: 0, scale: 0 } },
        [
          layer('#ff2f9c', 'Grave', { band: { from: 0, to: 28 }, neon: 70, opacity: 92 }),
          layer('#7b5cff', 'Agudo', { band: { from: 45, to: 100 }, neon: 55, scale: 66, opacity: 88 }),
        ],
      ),
      texts: [
        text({ text: 'ARTISTA', y: 66, size: 44, letterSpacing: 4 }),
        text({ text: 'Nome da faixa', y: 76, size: 28, bold: false, color: '#c9c2e8' }),
      ],
      particles: [particles({ shape: 'dot', direction: 'down', color: '#ffffff', count: 90, size: 2, speed: 14, opacity: 55, spread: 120 })],
    }),
  },
  {
    id: 'estrela',
    name: 'Estrela',
    hint: 'Ponta fina de três lados, contorno neon',
    build: () => ({
      backdrop: backdrop({
        color: '#040608',
        gradient: { on: true, color2: '#0a2033', angle: 160 },
        filter: { ...DEFAULT_BACKDROP.filter, vignette: 55 },
      }),
      visualizer: visualizer(
        {
          shape: 'circle',
          style: 'line',
          barCount: 42,
          barWidth: 10,
          reflection: '3-way',
          diameter: 34,
          waveHeight: 55,
          smooth: false,
          layerMode: 'scale',
        },
        { bounce: 43, spin: 1, curve: 10 },
        { glow: { on: false, type: 'outer', color: '#4de2ff', blur: 0, scale: 0 } },
        [
          layer('#4de2ff', 'Externa', { band: { from: 0, to: 55 }, neon: 85 }),
          layer('#a0f0ff', 'Interna', { band: { from: 50, to: 100 }, neon: 60, scale: 72, opacity: 70 }),
        ],
      ),
      texts: [text({ text: 'TÍTULO', y: 70, size: 52, letterSpacing: 12 })],
      particles: [particles({ shape: 'star', direction: 'out', color: '#9beaff', count: 40, size: 3, speed: 20, opacity: 45 })],
    }),
  },
  {
    id: 'aura',
    name: 'Aura',
    hint: 'Halo largo e macio, sem pontas',
    build: () => ({
      backdrop: backdrop({
        color: '#0b0410',
        gradient: { on: true, color2: '#2b0a1e', angle: 250 },
        filter: { ...DEFAULT_BACKDROP.filter, vignette: 40, blur: 4, brightness: 90 },
        movement: 'drift',
        intensity: 18,
      }),
      visualizer: visualizer(
        {
          shape: 'circle',
          style: 'blob',
          barCount: 24,
          reflection: 'vertical',
          diameter: 30,
          waveHeight: 32,
          smooth: false,
          layerMode: 'web',
        },
        { curve: 6, bounce: 27, delay: 2, drift: 6 },
        { glow: { on: false, type: 'outer', color: '#ff6ec7', blur: 0, scale: 0 } },
        [
          layer('#ff4fa3', 'Halo', { range: 'bass', band: { from: 0, to: 40 }, neon: 100, opacity: 70 }),
          layer('#ffd0ea', 'Núcleo', { range: 'bass', band: { from: 0, to: 40 }, neon: 40, scale: 82, opacity: 85 }),
        ],
      ),
      texts: [text({ text: 'Nome da faixa', y: 74, size: 40 })],
      particles: [particles({ shape: 'smoke', direction: 'up', color: '#ff8ac4', count: 14, size: 6, speed: 8, opacity: 14 })],
    }),
  },
  {
    id: 'tres-faixas',
    name: 'Três faixas',
    hint: 'Grave, médio e agudo em anéis separados',
    build: () => ({
      backdrop: backdrop({
        color: '#07070b',
        gradient: { on: true, color2: '#12121c', angle: 90 },
        filter: { ...DEFAULT_BACKDROP.filter, vignette: 50 },
      }),
      visualizer: visualizer(
        {
          shape: 'circle',
          style: 'bar',
          barCount: 150,
          barWidth: 14,
          separation: 45,
          reflection: 'none',
          diameter: 26,
          waveHeight: 45,
          layerMode: 'scale',
        },
        { bounce: 11, delay: 0 },
        { glow: { on: true, type: 'outer', color: '#ffffff', blur: 10, scale: 60 } },
        [
          layer('#ff3b30', 'Grave', { band: { from: 0, to: 26 }, neon: 40, scale: 100 }),
          layer('#ffcc00', 'Médio', { band: { from: 26, to: 62 }, neon: 40, scale: 145 }),
          layer('#32d4ff', 'Agudo', { band: { from: 62, to: 100 }, neon: 40, scale: 190 }),
        ],
      ),
      texts: [text({ text: 'ARTISTA — TÍTULO', y: 82, size: 24, bold: false, letterSpacing: 30, color: '#d0d0da' })],
      particles: [],
    }),
  },
  {
    id: 'chifres',
    name: 'Chifres',
    hint: 'Dois lóbulos grandes que saltam no grave',
    build: () => ({
      backdrop: backdrop({
        color: '#0d0305',
        gradient: { on: true, color2: '#3d0810', angle: 180 },
        filter: { ...DEFAULT_BACKDROP.filter, vignette: 50, saturation: 120 },
        movement: 'rumble',
        intensity: 14,
      }),
      // Few points is the whole trick: with sixteen tips mirrored across, one
      // band can throw out a lobe while its neighbours stay tight to the logo.
      visualizer: visualizer(
        {
          shape: 'circle',
          style: 'blob',
          barCount: 18,
          reflection: 'vertical',
          diameter: 34,
          waveHeight: 55,
          smooth: false,
          layerMode: 'web',
        },
        { curve: 7, bounce: 12, delay: 0 },
        { glow: { on: false, type: 'outer', color: '#ff2d1f', blur: 0, scale: 0 } },
        [
          {
            ...layer('#ff2d1f', 'Grave', { range: 'bass', band: { from: 0, to: 22 }, neon: 75 }),
            gradient: { on: true, color2: '#ffd23f', angle: 90 },
          },
        ],
      ),
      texts: [
        text({ text: 'ARTISTA', y: 70, size: 40, letterSpacing: 6 }),
        text({ text: 'Nome da faixa', y: 79, size: 26, bold: false, color: '#e8b9b0' }),
      ],
      particles: [particles({ shape: 'ember', direction: 'up', color: '#ff8a3c', count: 30, size: 2.5, speed: 18, opacity: 45 })],
    }),
  },
];
