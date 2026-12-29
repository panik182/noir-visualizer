// The base library: generated recipes in presets-base-data.ts, a starting
// point to build our own from, kept apart from the built-in looks.
import type { Preset } from './presets';
import { RECIPES } from './presets-base-data';
import {
  DEFAULT_BACKDROP,
  DEFAULT_VISUALIZER,
  LAYER_REACT,
  type Backdrop,
  type LayerShape,
  type ParticleEl,
  type VizLayer,
  type Visualizer,
  makeParticles,
  makeText,
  makeVizLayer,
} from './types';

export type BaseRecipe = {
  id: string;
  name: string;
  hint: string;
  shape: Partial<Visualizer['shape']>;
  motion: Partial<Visualizer['motion']>;
  effects: {
    glow: Partial<Visualizer['effects']['glow']> & { on: boolean };
    fire: number;
    shadow: Partial<Visualizer['effects']['shadow']> & { on: boolean };
  };
  layers: (Pick<VizLayer, 'color' | 'opacity' | 'scale' | 'range'> & {
    custom?: LayerShape;
    neon?: number;
    react?: VizLayer['react'];
  })[];
  backdrop: Pick<Backdrop, 'movement' | 'intensity' | 'motionBlur'>;
  particles: Pick<ParticleEl, 'shape' | 'direction' | 'color' | 'count' | 'size' | 'opacity' | 'reaction'>[];
};

/** A plain dark backdrop: the recipes carry no pictures. */
function backdropOf(r: BaseRecipe): Backdrop {
  return {
    ...structuredClone(DEFAULT_BACKDROP),
    mode: 'color',
    color: '#05050a',
    gradient: { ...DEFAULT_BACKDROP.gradient, on: true, color2: '#11101c', angle: 200 },
    filter: { ...DEFAULT_BACKDROP.filter, vignette: 35 },
    ...r.backdrop,
  };
}

function visualizerOf(r: BaseRecipe): Visualizer {
  const base = structuredClone(DEFAULT_VISUALIZER);
  return {
    ...base,
    shape: { ...base.shape, ...r.shape },
    motion: { ...base.motion, ...r.motion },
    effects: {
      ...base.effects,
      glow: { ...base.effects.glow, ...r.effects.glow },
      fire: r.effects.fire,
      shadow: { ...base.effects.shadow, ...r.effects.shadow },
    },
    layers: r.layers.map((l, i) => ({
      ...makeVizLayer(l.color, `Camada ${i + 1}`, i),
      opacity: l.opacity,
      scale: l.scale,
      range: l.range,
      custom: l.custom ?? null,
      neon: l.neon ?? 0,
      react: l.react ?? { ...LAYER_REACT },
    })),
  };
}

export const BASE_PRESETS: Preset[] = RECIPES.map(r => ({
  id: r.id,
  name: r.name,
  hint: r.hint,
  build: () => ({
    backdrop: backdropOf(r),
    visualizer: visualizerOf(r),
    texts:
      r.shape.shape === 'flat'
        ? [
            { ...makeText('ARTISTA'), y: 24, size: 48, letterSpacing: 4 },
            { ...makeText('Nome da faixa'), y: 33, size: 26, bold: false, color: '#c9c9d4' },
          ]
        : [
            { ...makeText('ARTISTA'), y: 62, size: 40, letterSpacing: 4 },
            { ...makeText('Nome da faixa'), y: 71, size: 24, bold: false, color: '#c9c9d4' },
          ],
    particles: r.particles.map(p => ({ ...makeParticles(), ...p, glow: false })),
  }),
}));
