export type Reference = { bass: number; wide: number; full: number };

export type AnalysisData = {
  data: Uint8Array;
  frames: number;
  fps: number;
  bins: number;
  wavePoints: number;
  /** How many of the bins are raw linear FFT bins, at the low end. */
  linearBins: number;
  duration: number;
  reference: Reference;
};

/**
 * Which frequencies a layer reads. Absolute — a range means the same thing no
 * matter what any other control is set to.
 */
export type SpectrumRange = 'bass' | 'mid' | 'high' | 'wide' | 'full';

export const SPECTRUM_RANGES: { value: SpectrumRange; label: string; hint: string }[] = [
  { value: 'bass', label: 'Grave', hint: '16–135 Hz, um bin do FFT por ponta' },
  { value: 'mid', label: 'Médio', hint: '140 Hz a 1,2 kHz' },
  { value: 'high', label: 'Agudo', hint: 'acima de 1,2 kHz' },
  { value: 'wide', label: 'Amplo', hint: 'grave e médio juntos, até 1,2 kHz' },
  { value: 'full', label: 'Tudo', hint: 'espectro inteiro, agudo incluído' },
];

const FALLBACK_REFERENCE: Reference = { bass: 200, wide: 200, full: 200 };

/** Which bins the bass reading covers — bins 3..25, roughly 16 to 135 Hz. */
const BASS_FROM = 3;
const BASS_TO = 26;

/**
 * Continuous motion reads the bass level through a steep curve, so quiet
 * passages collapse instead of hovering. Measured on a dubstep track: raw
 * level sits at 0.93 median, this brings it to 0.46 with the tenth percentile
 * at zero.
 */
const MOTION_CURVE = 10;

/**
 * Bursts read the ATTACK, not the level.
 *
 * On music with a continuous sub the level is pinned near full scale — 0.93
 * median, 0.99 at the ninetieth percentile — and no exponent turns a flat
 * signal into peaks. What separates a kick from the sub underneath it is the
 * rise above what was already sounding, so the burst tracks a peak follower
 * that decays: 0 for most frames, 0.7 at the ninety-ninth, firing on about
 * 5% of them.
 */
const ONSET_DECAY = 0.8;
const ONSET_GAIN = 3;
const BURST_GAIN = 40;

/** Read-only view over the per-frame analysis. Returns subarrays, never copies. */
export class Analysis {
  readonly stride: number;

  private a: AnalysisData;
  private motion: { bass: Float32Array; travel: Float32Array } | null = null;
  private refs = new Map<SpectrumRange, number>();

  constructor(a: AnalysisData) {
    this.a = a;
    this.stride = a.bins + a.wavePoints;
  }

  get frames() {
    return this.a.frames;
  }
  get fps() {
    return this.a.fps;
  }
  get bins() {
    return this.a.bins;
  }
  get duration() {
    return this.a.duration;
  }
  get reference(): Reference {
    return this.a.reference ?? FALLBACK_REFERENCE;
  }
  get raw() {
    return this.a;
  }

  private clamp(i: number) {
    return i < 0 ? 0 : i >= this.a.frames ? this.a.frames - 1 : i;
  }

  frameAt(time: number) {
    return this.clamp(Math.round(time * this.a.fps));
  }

  spectrum(frame: number): Uint8Array {
    const at = this.clamp(frame) * this.stride;
    return this.a.data.subarray(at, at + this.a.bins);
  }

  wave(frame: number): Uint8Array {
    const at = this.clamp(frame) * this.stride + this.a.bins;
    return this.a.data.subarray(at, at + this.a.wavePoints);
  }

  /**
   * Calibrated bass peak per frame (0..1) plus the integral of the burst speed.
   *
   * Built in one pass the first time anything asks, then kept. Two hours at
   * 30 fps is a few million byte reads — cheaper than the analysis itself, and
   * it only happens when a scene actually has reactive motion.
   */
  private tracks() {
    if (this.motion) return this.motion;

    const { frames, fps } = this.a;
    const { from, to } = rangeBins('bass', this.a.linearBins || this.a.bins, this.a.bins);
    const ref = Math.max(1, this.referenceFor('bass'));

    const bass = new Float32Array(frames);
    const travel = new Float32Array(frames + 1);
    let env = 0;

    for (let i = 0; i < frames; i++) {
      const s = this.spectrum(i);
      let peak = 0;
      for (let b = from; b < to; b++) if (s[b] > peak) peak = s[b];

      const v = Math.min(1, peak / ref);
      const onset = Math.max(0, Math.min(1, (v - env) * ONSET_GAIN));
      env = Math.max(v, env * ONSET_DECAY);

      bass[i] = v;
      travel[i + 1] = travel[i] + (1 + onset * BURST_GAIN) / fps;
    }

    this.motion = { bass, travel };
    return this.motion;
  }

  /**
   * The one reactive signal. Everything that moves to the music — bounce,
   * rumble, pulse, finishing effects — reads this, so a kick lands on all of
   * them at once instead of each control watching a different number.
   */
  bass(frame: number): number {
    return this.tracks().bass[this.clamp(frame)] ** MOTION_CURVE;
  }

  /**
   * Reactive clock for particles, in seconds. A kick throws them out dozens of
   * times faster without anything teleporting on seek: this is a running
   * integral of the attack, so it stays a pure increasing function of time.
   */
  travel(time: number): number {
    const { travel } = this.tracks();
    const at = Math.max(0, Math.min(this.a.frames - 1e-3, time * this.a.fps));
    const i = Math.floor(at);
    return travel[i] + (travel[i + 1] - travel[i]) * (at - i);
  }

  /**
   * What counts as full scale for a range: the mean of the loudest 5% of frame
   * peaks in it. Baked into the cache for the three ranges the analyser knows;
   * the other two are scanned here the first time a layer asks, which keeps the
   * cache format — and everyone's existing analyses — untouched.
   */
  referenceFor(range: SpectrumRange): number {
    const r = this.reference;
    if (range === 'bass') return r.bass;
    if (range === 'wide') return r.wide;
    if (range === 'full') return r.full;

    const cached = this.refs.get(range);
    if (cached !== undefined) return cached;

    const { from, to } = rangeBins(range, this.a.linearBins || this.a.bins, this.a.bins);
    const peaks: number[] = [];
    for (let i = 0; i < this.a.frames; i++) {
      const s = this.spectrum(i);
      let peak = 0;
      for (let b = from; b < to; b++) if (s[b] > peak) peak = s[b];
      peaks.push(peak);
    }
    peaks.sort((x, y) => y - x);
    const top = Math.max(1, Math.round(peaks.length * 0.05));
    let sum = 0;
    for (let i = 0; i < top; i++) sum += peaks[i];

    const value = Math.max(1, sum / top);
    this.refs.set(range, value);
    return value;
  }

  /** Overall loudness 0..1, weighted towards the low end where the kick lives. */
  level(frame: number): number {
    const s = this.spectrum(frame);
    let sum = 0;
    let weight = 0;
    for (let i = 0; i < s.length; i++) {
      const w = 1 - (i / s.length) * 0.6;
      sum += s[i] * w;
      weight += w;
    }
    return sum / weight / 255;
  }
}

/**
 * The bins each range covers.
 *
 * Below `linearBins` these are raw FFT bins at 5.38 Hz each; above it they are
 * logarithmic bands. Treble is its own range rather than something the others
 * leak into: letting cymbals into a bass reading is what makes a ring shimmer
 * uniformly instead of throwing lobes.
 */
export function rangeBins(range: SpectrumRange, linearBins: number, bins: number) {
  const midFrom = Math.min(BASS_TO, linearBins);
  switch (range) {
    case 'bass':
      return { from: BASS_FROM, to: midFrom };
    case 'mid':
      return { from: midFrom, to: linearBins };
    case 'high':
      return { from: linearBins, to: bins };
    case 'wide':
      return { from: 0, to: linearBins };
    default:
      return { from: 0, to: bins };
  }
}

export function sliceFor(spectrum: Uint8Array, range: SpectrumRange, linearBins: number) {
  const { from, to } = rangeBins(range, linearBins, spectrum.length);
  return spectrum.subarray(from, Math.max(from + 1, to));
}

/**
 * Points every reading is spread over before it is shaped, whatever the range.
 * Softening and widening run on these, so a pass means the same thing for the
 * 23 bins of the bass and the 225 of the wide range, and for a shape of 8
 * points or 600. The reference keeps the same 200 for both ranges.
 */
export const BASE_POINTS = 200;

export type BandOptions = {
  smoothing: number;
  gain: number;
  /** Level that counts as full scale, from the whole-track calibration. */
  reference: number;
  /** Expansion exponent. Above 1 it keeps peaks and pushes the middle down. */
  curve: number;
  /** The base softening: 4 passes of a 5-point average over the 200 points. */
  spatial: boolean;
  /**
   * Extra passes of that average. The layers behind the front one take more
   * of them, so the stack goes from sharp in front to rounded at the back.
   */
  soften?: number;
  /** Passes that fatten every peak by half a point, same place. */
  widen?: number;
  /** Whether the passes wrap around the ends — the shape closes on itself. */
  wrap?: boolean;
};

/**
 * Exponential smoothing kept per layer between frames, asymmetric on purpose.
 *
 * A hit has to arrive the moment it lands and then glide back down; smoothing
 * both directions equally rounds the attack off and everything drifts as one
 * soft mass. Rising uses a fraction of the coefficient, falling uses all of it.
 */
export class Smoother {
  private state = new Map<string, Float32Array>();
  private scratch = new Map<number, Float32Array>();
  private named = new Map<string, Float32Array>();

  /** How much of the smoothing applies on the way up. */
  private static readonly ATTACK = 0.28;

  private static ease(previous: number, next: number, k: number) {
    const factor = next > previous ? k * Smoother.ATTACK : k;
    return previous * factor + next * (1 - factor);
  }

  private buffer(size: number) {
    let buf = this.scratch.get(size);
    if (!buf) {
      buf = new Float32Array(size);
      this.scratch.set(size, buf);
    }
    return buf;
  }

  /** A scratch array of its own per name, so two of them never share memory. */
  private work(name: string, size: number) {
    let buf = this.named.get(name);
    if (!buf || buf.length < size) {
      buf = new Float32Array(size);
      this.named.set(name, buf);
    }
    return buf.subarray(0, size);
  }

  /**
   * Widens then softens the 200 points in place. Widening puts a midpoint
   * between every two points and shrinks back keeping the larger of each pair:
   * a peak keeps its height and gains half a point per pass. Softening is a
   * plain 5-point average.
   *
   * On the 200 points, not on the bins and not on the shape's points. On the
   * 23 bass bins the same 26 passes a back layer gets flattened it into a
   * ring — nine times the reference's softening; on a shape's points a fixed
   * window over 8 points turns any silhouette into a circle.
   */
  private shapeBase(v: Float32Array, soften: number, widen: number, wrap: boolean) {
    const n = v.length;
    const t = this.work('base-temp', n);

    for (let pass = 0; pass < widen; pass++) {
      for (let i = 0; i < n; i++) {
        const next = v[wrap ? (i + 1) % n : Math.min(n - 1, i + 1)];
        t[i] = Math.max(v[i], (v[i] + next) / 2);
      }
      v.set(t);
    }

    for (let pass = 0; pass < soften; pass++) {
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let d = -2; d <= 2; d++) {
          const j = wrap ? (i + d + n) % n : Math.min(n - 1, Math.max(0, i + d));
          sum += v[j];
        }
        t[i] = sum / 5;
      }
      v.set(t);
    }
  }

  /**
   * Turns a slice of bins (0..255) into `count` values in 0..1, the way the
   * reference reads a layer: each bin calibrated and curved, spread over 200
   * points, widened and softened there, then spread over the shape.
   */
  bands(id: string, src: Uint8Array, count: number, o: BandOptions) {
    let out = this.state.get(id);
    if (!out || out.length !== count) {
      out = new Float32Array(count);
      this.state.set(id, out);
    }

    // One reference for the whole slice, not one per band: keeping the real
    // relationship between bins is what leaves room for the curve to carve
    // peaks out of it.
    const n = src.length;
    const bins = this.work('bins', n);
    for (let b = 0; b < n; b++) {
      const normalized = Math.min(1, (src[b] / o.reference) * o.gain);
      bins[b] = o.curve === 1 ? normalized : normalized ** o.curve;
    }

    const base = this.work('base', BASE_POINTS);
    const per = (n - 1) / (BASE_POINTS - 1);
    for (let i = 0; i < BASE_POINTS; i++) {
      const at = i * per;
      const lo = Math.floor(at);
      const hi = Math.min(n - 1, lo + 1);
      base[i] = bins[lo] + (bins[hi] - bins[lo]) * (at - lo);
    }
    const soften = (o.spatial ? 4 : 0) + Math.max(0, Math.round(o.soften ?? 0));
    const widen = Math.max(0, Math.round(o.widen ?? 0));
    if (soften > 0 || widen > 0) this.shapeBase(base, soften, widen, o.wrap ?? false);

    const raw = this.buffer(count).subarray(0, count);
    const last = BASE_POINTS - 1;
    const step = last / Math.max(1, count - 1);
    for (let i = 0; i < count; i++) {
      const at = i * step;
      if (step <= 1) {
        const lo = Math.floor(at);
        const hi = Math.min(last, lo + 1);
        raw[i] = base[lo] + (base[hi] - base[lo]) * (at - lo);
      } else {
        // Fewer points than the base: each point takes the peak of the stretch
        // around it. Reading one value per point skips everything in between
        // — five points over 124 bins land one every 31, the kick falls in a
        // gap and which peaks show depends on where the samples land.
        const from = Math.max(0, Math.ceil(at - step / 2));
        const to = Math.min(last, Math.floor(at + step / 2));
        let peak = 0;
        for (let b = from; b <= to; b++) if (base[b] > peak) peak = base[b];
        raw[i] = peak;
      }
    }

    const k = Math.min(0.95, Math.max(0, o.smoothing));
    for (let i = 0; i < count; i++) out[i] = Smoother.ease(out[i], raw[i], k);
    return out;
  }

  /** Resamples a time-domain frame (128 = silence) to `count` values in -1..1. */
  waveform(id: string, src: Uint8Array, count: number, smoothing: number, gain: number) {
    let out = this.state.get(id);
    if (!out || out.length !== count) {
      out = new Float32Array(count);
      this.state.set(id, out);
    }

    const k = Math.min(0.9, Math.max(0, smoothing)) * 0.6;
    const step = (src.length - 1) / Math.max(1, count - 1);

    for (let i = 0; i < count; i++) {
      const at = i * step;
      const lo = Math.floor(at);
      const hi = Math.min(src.length - 1, lo + 1);
      const mix = at - lo;
      const s = (src[lo] * (1 - mix) + src[hi] * mix) / 255;
      const v = Math.max(-1, Math.min(1, (s * 2 - 1) * gain));
      out[i] = out[i] * k + v * (1 - k);
    }
    return out;
  }

  scalar(id: string, value: number, smoothing: number) {
    let cur = this.state.get(id);
    if (!cur || cur.length !== 1) {
      cur = new Float32Array(1);
      this.state.set(id, cur);
    }
    const k = Math.min(0.95, Math.max(0, smoothing));
    cur[0] = Smoother.ease(cur[0], value, k);
    return cur[0];
  }

  /**
   * Follows a value up at once and lets it fall at `fall` per frame. For the
   * pulse: the jump on a kick has to stay exactly what it is, only the way
   * down is held.
   */
  hold(id: string, value: number, fall: number) {
    let cur = this.state.get(id);
    if (!cur || cur.length !== 1) {
      cur = new Float32Array(1);
      this.state.set(id, cur);
    }
    const k = Math.min(0.95, Math.max(0, fall));
    cur[0] = value >= cur[0] ? value : cur[0] * k + value * (1 - k);
    return cur[0];
  }

  reset() {
    this.state.clear();
  }
}
