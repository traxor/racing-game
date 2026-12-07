// Shared offline DSP toolkit for the procedural audio (engine loops, effects, music, ambience).
// Pure and DOM-free: everything renders into Float32Array, so it runs in Node (`unit:` checks, scripts/probes) and in
// the browser, where `toAudioBuffer` hands the result to Web Audio. Deterministic: randomness only through `rng(seed)`.

export const SAMPLE_RATE = 48000;
export const TAU = Math.PI * 2;

/** Seeded PRNG (mulberry32), uniform in [0, 1). */
export function rng(seed: number): () => number {
  let a = seed >>> 0 || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const dbToGain = (db: number): number => Math.pow(10, db / 20);
export const seconds = (s: number, sr = SAMPLE_RATE): number => Math.max(1, Math.round(s * sr));

/** White noise in [-1, 1]. */
export function whiteNoise(n: number, seed: number): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = r() * 2 - 1;
  return out;
}

/** Biquad filter (RBJ cookbook), stateful, one sample at a time. */
export type BiquadType = "lowpass" | "highpass" | "bandpass" | "peak" | "lowshelf" | "highshelf" | "notch";
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  constructor(
    public type: BiquadType,
    freq: number,
    q = 0.707,
    gainDb = 0,
    private readonly sr = SAMPLE_RATE,
  ) {
    this.set(freq, q, gainDb);
  }
  /** Recompute the coefficients (cheap enough to call per sample for sweeps). */
  set(freq: number, q = 0.707, gainDb = 0): void {
    const f = clamp(freq, 10, this.sr * 0.49);
    const w = (TAU * f) / this.sr;
    const cs = Math.cos(w);
    const sn = Math.sin(w);
    const alpha = sn / (2 * Math.max(1e-4, q));
    const A = Math.pow(10, gainDb / 40);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    switch (this.type) {
      case "lowpass":
        b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha;
        break;
      case "highpass":
        b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha;
        break;
      case "bandpass":
        b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha;
        break;
      case "notch":
        b0 = 1; b1 = -2 * cs; b2 = 1; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha;
        break;
      case "peak":
        b0 = 1 + alpha * A; b1 = -2 * cs; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cs; a2 = 1 - alpha / A;
        break;
      case "lowshelf": {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 - (A - 1) * cs + s); b1 = 2 * A * (A - 1 - (A + 1) * cs); b2 = A * (A + 1 - (A - 1) * cs - s);
        a0 = A + 1 + (A - 1) * cs + s; a1 = -2 * (A - 1 + (A + 1) * cs); a2 = A + 1 + (A - 1) * cs - s;
        break;
      }
      case "highshelf": {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 + (A - 1) * cs + s); b1 = -2 * A * (A - 1 + (A + 1) * cs); b2 = A * (A + 1 + (A - 1) * cs - s);
        a0 = A + 1 - (A - 1) * cs + s; a1 = 2 * (A - 1 - (A + 1) * cs); a2 = A + 1 - (A - 1) * cs - s;
        break;
      }
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
  }
  process(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
  /** Filters `buf` in place. */
  run(buf: Float32Array): Float32Array {
    for (let i = 0; i < buf.length; i++) buf[i] = this.process(buf[i]!);
    return buf;
  }
  reset(): void {
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }
}

/** One-pole lowpass smoother (also a cheap "tone" filter). `coef` from a time constant in seconds. */
export class OnePole {
  private y = 0;
  constructor(private coef: number) {}
  static fromTime(tauS: number, sr = SAMPLE_RATE): OnePole {
    return new OnePole(Math.exp(-1 / Math.max(1, tauS * sr)));
  }
  static fromCutoff(hz: number, sr = SAMPLE_RATE): OnePole {
    return new OnePole(Math.exp((-TAU * hz) / sr));
  }
  process(x: number): number {
    this.y = x + (this.y - x) * this.coef;
    return this.y;
  }
}

/** Feedback delay line (comb / waveguide building block), integer + linear-interpolated fractional delay. */
export class DelayLine {
  private readonly buf: Float32Array;
  private w = 0;
  constructor(maxSamples: number) {
    this.buf = new Float32Array(Math.max(2, Math.ceil(maxSamples) + 2));
  }
  read(delay: number): number {
    const n = this.buf.length;
    const d = clamp(delay, 1, n - 2);
    const i = Math.floor(d);
    const f = d - i;
    const a = this.buf[(this.w - i + n) % n]!;
    const b = this.buf[(this.w - i - 1 + n) % n]!;
    return a + (b - a) * f;
  }
  write(x: number): void {
    this.buf[this.w] = x;
    this.w = (this.w + 1) % this.buf.length;
  }
}

/** Attack / decay envelope value at time t (s): linear attack, exponential decay with time constant `decay`. */
export function adEnv(t: number, attack: number, decay: number): number {
  if (t < 0) return 0;
  if (t < attack) return t / Math.max(1e-6, attack);
  return Math.exp(-(t - attack) / Math.max(1e-6, decay));
}

/** ADSR value at time t for a note held `hold` seconds (release starts at `hold`). */
export function adsr(t: number, a: number, d: number, s: number, r: number, hold: number): number {
  const at = (tt: number): number => (tt < a ? tt / Math.max(1e-6, a) : tt < a + d ? 1 - (1 - s) * ((tt - a) / Math.max(1e-6, d)) : s);
  if (t < 0) return 0;
  if (t < hold) return at(t);
  const v = at(hold);
  return v * Math.exp(-(t - hold) / Math.max(1e-6, r / 4));
}

/** Soft clipper (tanh-like, cheap). */
export function softClip(x: number): number {
  if (x > 3) return 1;
  if (x < -3) return -1;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

/** Peak-normalise in place to `peak` (linear). Returns the gain applied. */
export function normalize(buf: Float32Array, peak = 0.9): number {
  let m = 0;
  for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i]!));
  const g = m > 1e-9 ? peak / m : 1;
  for (let i = 0; i < buf.length; i++) buf[i]! *= g;
  return g;
}

/** Linear fades in / out in place (seconds), against clicks at a one-shot's edges. */
export function fadeEdges(buf: Float32Array, inS: number, outS: number, sr = SAMPLE_RATE): Float32Array {
  const ni = Math.min(buf.length, Math.round(inS * sr));
  const no = Math.min(buf.length, Math.round(outS * sr));
  for (let i = 0; i < ni; i++) buf[i]! *= i / ni;
  for (let i = 0; i < no; i++) buf[buf.length - 1 - i]! *= i / no;
  return buf;
}

/**
 * Makes a seamless loop of `len` samples out of a longer render `src` (len + xfade samples at least): the tail past
 * `len` is equal-power crossfaded into the head, so sample len-1 flows into sample 0 without a click.
 */
export function makeLoop(src: Float32Array, len: number, xfade: number): Float32Array {
  const x = Math.min(xfade, src.length - len, len);
  const out = src.slice(0, len);
  for (let i = 0; i < x; i++) {
    const t = (i + 0.5) / x;
    const gIn = Math.sin((t * Math.PI) / 2);
    const gOut = Math.cos((t * Math.PI) / 2);
    out[i] = src[i]! * gIn + src[len + i]! * gOut;
  }
  return out;
}

/** Largest jump between neighbouring samples across the loop seam vs. inside the buffer (loop-click check). */
export function seamJump(buf: Float32Array): { seam: number; maxInside: number } {
  let maxInside = 0;
  for (let i = 1; i < buf.length; i++) maxInside = Math.max(maxInside, Math.abs(buf[i]! - buf[i - 1]!));
  return { seam: Math.abs(buf[0]! - buf[buf.length - 1]!), maxInside };
}

/** RMS and peak of a buffer (sanity checks and mixing). */
export function levels(buf: Float32Array): { rms: number; peak: number; finite: boolean } {
  let s = 0;
  let p = 0;
  let finite = true;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i]!;
    if (!Number.isFinite(v)) finite = false;
    s += v * v;
    p = Math.max(p, Math.abs(v));
  }
  return { rms: Math.sqrt(s / Math.max(1, buf.length)), peak: p, finite };
}

/** Mixes `src` into `dst` at `offset` samples with `gain` (clipped to dst's length). */
export function mixInto(dst: Float32Array, src: Float32Array, offset = 0, gain = 1): void {
  const n = Math.min(src.length, dst.length - offset);
  for (let i = Math.max(0, -offset); i < n; i++) dst[offset + i]! += src[i]! * gain;
}

/** Browser: wraps mono or stereo channel data in an AudioBuffer. */
export function toAudioBuffer(ctx: BaseAudioContext, channels: Float32Array | Float32Array[], sr = SAMPLE_RATE): AudioBuffer {
  const chans = Array.isArray(channels) ? channels : [channels];
  const buf = ctx.createBuffer(chans.length, chans[0]!.length, sr);
  chans.forEach((c, i) => buf.copyToChannel(c as Float32Array<ArrayBuffer>, i));
  return buf;
}

/** 16-bit PCM WAV bytes (Node probes: write renders to disk to listen to them). */
export function encodeWav(channels: Float32Array | Float32Array[], sr = SAMPLE_RATE): Uint8Array {
  const chans = Array.isArray(channels) ? channels : [channels];
  const n = chans[0]!.length;
  const nc = chans.length;
  const data = n * nc * 2;
  const out = new Uint8Array(44 + data);
  const v = new DataView(out.buffer);
  const str = (o: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + data, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, nc, true);
  v.setUint32(24, sr, true);
  v.setUint32(28, sr * nc * 2, true);
  v.setUint16(32, nc * 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, data, true);
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < nc; c++) {
      v.setInt16(o, Math.round(clamp(chans[c]![i]!, -1, 1) * 32767), true);
      o += 2;
    }
  return out;
}
