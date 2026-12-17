// Synthesis helpers shared by the effect and ambience recipes (pure, DOM-free, deterministic through dsp.ts `rng`).
// Built on `../../dsp`: this file only adds the shaping blocks the recipes keep repeating (coloured noise, swept
// filters, modal resonators, crackle, a small reverb, circular mixing for exactly periodic loops, finishing).
import {
  Biquad,
  DelayLine,
  OnePole,
  SAMPLE_RATE,
  TAU,
  clamp,
  fadeEdges,
  makeLoop,
  normalize,
  rng,
  seconds,
  whiteNoise,
} from "../../dsp";
import type { BiquadType } from "../../dsp";

export const SR = SAMPLE_RATE;
export { rng, whiteNoise, seconds, clamp, TAU, Biquad, OnePole, DelayLine, makeLoop };

/** Frequency / amplitude as a function of time in seconds. */
export type Fn = (t: number) => number;

/** Pink noise (Paul Kellet's filter), roughly unit scale. */
export function pinkNoise(n: number, seed: number): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(n);
  let b0 = 0,
    b1 = 0,
    b2 = 0,
    b3 = 0,
    b4 = 0,
    b5 = 0,
    b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  return out;
}

/** Brown (red) noise, leaky integrator, roughly unit scale. */
export function brownNoise(n: number, seed: number): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(n);
  let y = 0;
  for (let i = 0; i < n; i++) {
    y = (y + 0.02 * (r() * 2 - 1)) / 1.02;
    out[i] = y * 3.5;
  }
  return out;
}

/** Filter with a fixed or time-varying cutoff (coefficients refreshed every `step` samples). New array. */
export function filt(
  src: Float32Array,
  type: BiquadType,
  freq: number | Fn,
  q = 0.707,
  gainDb = 0,
  step = 16,
): Float32Array {
  if (typeof freq === "number") {
    const buf = src.slice();
    new Biquad(type, freq, q, gainDb).run(buf);
    return buf;
  }
  const out = new Float32Array(src.length);
  const f = new Biquad(type, freq(0), q, gainDb);
  for (let i = 0; i < src.length; i++) {
    if (i % step === 0) f.set(freq(i / SR), q, gainDb);
    out[i] = f.process(src[i]!);
  }
  return out;
}

/** Exponential sweep f0 -> f1 over `dur` seconds, then held. */
export const expSweep =
  (f0: number, f1: number, dur: number): Fn =>
  (t) =>
    t >= dur ? f1 : f0 * Math.pow(f1 / f0, clamp(t / dur, 0, 1));

/** Phase-accumulating sine oscillator following `freq(t)`. */
export function osc(n: number, freq: Fn, phase0 = 0): Float32Array {
  const out = new Float32Array(n);
  let ph = phase0;
  for (let i = 0; i < n; i++) {
    out[i] = Math.sin(ph);
    ph += (TAU * freq(i / SR)) / SR;
  }
  return out;
}

/** Sum of harmonics (1, 2, 3 ...) of a swept fundamental with the given amplitudes: a cheap band-limited-ish saw / square. */
export function harmonics(n: number, freq: Fn, amps: number[]): Float32Array {
  const out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < amps.length; k++) s += amps[k]! * Math.sin(ph * (k + 1));
    out[i] = s;
    ph += (TAU * freq(i / SR)) / SR;
  }
  return out;
}

/** Multiplies `buf` in place by an envelope. */
export function env(buf: Float32Array, fn: Fn): Float32Array {
  for (let i = 0; i < buf.length; i++) buf[i]! *= fn(i / SR);
  return buf;
}

/**
 * Fast attack (seconds) then exponential decay (time constant seconds). Stateful and cheap: meant for `env()`, which
 * calls it with t = 0, 1/SR, 2/SR ... in order (one closure per use); the decay is a running multiply instead of an exp per sample.
 */
export function attDecay(att: number, tau: number): Fn {
  const a = Math.max(1e-6, att);
  const k = Math.exp(-1 / (Math.max(1e-6, tau) * SR));
  let v = 0;
  let running = false;
  return (t) => {
    if (t < a) {
      running = false;
      return t < 0 ? 0 : t / a;
    }
    if (!running) {
      v = Math.exp(-(t - a) / Math.max(1e-6, tau));
      running = true;
    } else {
      v *= k;
      if (v < 1e-12) v = 0;
    }
    return v;
  };
}

/** Scales in place so the peak is `p`. */
export function pk(buf: Float32Array, p: number): Float32Array {
  normalize(buf, p);
  return buf;
}

/** Scales in place so the RMS is `r`. */
export function rmsTo(buf: Float32Array, r: number): Float32Array {
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i]! * buf[i]!;
  const g = s > 1e-12 ? r / Math.sqrt(s / buf.length) : 1;
  for (let i = 0; i < buf.length; i++) buf[i]! *= g;
  return buf;
}

/** Zero buffer of `s` seconds. */
export const blank = (s: number): Float32Array => new Float32Array(seconds(s));

/** Adds layers into a fresh buffer of `n` samples: [buffer, gain, offsetSeconds?]. */
export function sum(n: number, ...layers: [Float32Array, number, number?][]): Float32Array {
  const out = new Float32Array(n);
  for (const [b, g, off] of layers) {
    const o = Math.round((off ?? 0) * SR);
    const m = Math.min(b.length, n - o);
    for (let i = Math.max(0, -o); i < m; i++) out[o + i]! += b[i]! * g;
  }
  return out;
}

/** Adds `src` at `offset` samples into `dst`, wrapping past the end (exactly periodic loops built from events). */
export function mixCircular(dst: Float32Array, src: Float32Array, offset: number, gain = 1): void {
  const n = dst.length;
  let o = ((Math.round(offset) % n) + n) % n;
  for (let i = 0; i < src.length && i < n; i++) {
    dst[o]! += src[i]! * gain;
    if (++o >= n) o = 0;
  }
}

/** Resonant modes: `x` filtered through damped sinusoid resonators. decay = time constant (s). */
export interface Mode {
  f: number;
  decay: number;
  gain: number;
}
export function ring(x: Float32Array, modes: Mode[]): Float32Array {
  const out = new Float32Array(x.length);
  for (const m of modes) {
    const r = Math.exp(-1 / Math.max(1, m.decay * SR));
    const w = (TAU * m.f) / SR;
    const a1 = 2 * r * Math.cos(w);
    const a2 = -r * r;
    const g = m.gain * Math.sin(w);
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const y = x[i]! * g + a1 * y1 + a2 * y2;
      out[i]! += y;
      y2 = y1;
      y1 = y;
    }
  }
  return out;
}

/** Sparse random impulses (heavy-tailed amplitude): the seed of crackle, gravel and fire textures. rate = per second. */
export function impulses(n: number, seed: number, rate: number | Fn, ampPow = 3): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const rt = typeof rate === "number" ? rate : rate(i / SR);
    if (r() < rt / SR) out[i] = (r() < 0.5 ? -1 : 1) * Math.pow(r(), ampPow);
  }
  return out;
}

/** Four damped combs: a compact room / tail. `wet` mixes the reverb in; `decay` is the RT60 in seconds. */
export function reverb(src: Float32Array, wet: number, decay: number, dampHz = 5000): Float32Array {
  const delays = [1687, 1601, 2053, 2251].map((d) => Math.round((d * SR) / 44100));
  const out = new Float32Array(src.length);
  const lines = delays.map((d) => ({
    d,
    line: new DelayLine(d + 4),
    damp: OnePole.fromCutoff(dampHz),
    g: Math.pow(10, (-3 * d) / SR / Math.max(0.05, decay)),
  }));
  let ap1 = 0;
  for (let i = 0; i < src.length; i++) {
    const x = src[i]!;
    let acc = 0;
    for (const l of lines) {
      const y = l.line.read(l.d);
      l.line.write(x + l.damp.process(y) * l.g);
      acc += y;
    }
    // one-pole smear of the comb sum keeps the tail from ringing metallically
    ap1 += (acc * 0.25 - ap1) * 0.7;
    out[i] = x + ap1 * wet;
  }
  return out;
}

/** Slow random modulation in 0..1 (lowpassed noise, then normalised): gusts, flicker, drift. */
export function wander(n: number, seed: number, hz: number): Float32Array {
  const x = whiteNoise(n, seed);
  const f = new Biquad("lowpass", hz, 0.7);
  f.run(x);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < n; i++) {
    lo = Math.min(lo, x[i]!);
    hi = Math.max(hi, x[i]!);
  }
  const d = Math.max(1e-9, hi - lo);
  for (let i = 0; i < n; i++) x[i] = (x[i]! - lo) / d;
  return x;
}

/** Removes DC / sub-bass with a gentle highpass, peak-normalises and fades the edges (one-shots). */
export function finish(buf: Float32Array, peak = 0.9, outS = 0.012, hp = 22): Float32Array {
  new Biquad("highpass", hp, 0.707).run(buf);
  for (let i = 0; i < buf.length; i++) if (!Number.isFinite(buf[i]!)) buf[i] = 0;
  normalize(buf, peak);
  fadeEdges(buf, 0.0005, outS);
  return buf;
}

/** Soft limiting of an over-hot mix before `finish`. */
export function drive(buf: Float32Array, amount: number): Float32Array {
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i]! * amount;
    buf[i] = x > 2.5 ? 1 : x < -2.5 ? -1 : (x * (27 + x * x)) / (27 + 9 * x * x);
  }
  return buf;
}

/**
 * A noise-based loop: renders `len + xfade` samples with `gen`, removes DC, crossfades the tail into the head
 * (`makeLoop`) and normalises. For exactly periodic material build with `mixCircular` and `loopFinish` instead.
 */
export function noiseLoop(gen: (n: number) => Float32Array, lenS: number, peak = 0.8, xfadeS = 0.25): Float32Array {
  const n = seconds(lenS);
  const x = seconds(xfadeS);
  const src = gen(n + x);
  new Biquad("highpass", 22, 0.707).run(src);
  const out = makeLoop(src, n, x);
  normalize(out, peak);
  return out;
}

/** Finishes a circularly built loop: normalise (no edge fades, no filter: the seam is already periodic). */
export function loopFinish(buf: Float32Array, peak = 0.85): Float32Array {
  let mean = 0;
  for (let i = 0; i < buf.length; i++) mean += buf[i]!;
  mean /= buf.length;
  for (let i = 0; i < buf.length; i++) buf[i]! -= mean;
  normalize(buf, peak);
  return buf;
}

/**
 * Periodic tone for loops: the frequency is snapped to a whole number of cycles per loop and the FM modulators
 * have whole cycles per loop too, so the phase returns exactly at the seam. mods: [cycles per loop, depth fraction].
 */
export function loopTone(n: number, f0: number, mods: [number, number][] = [], phase0 = 0): Float32Array {
  const T = n / SR;
  const f = Math.max(1, Math.round(f0 * T)) / T;
  return osc(
    n,
    (t) => f * (1 + mods.reduce((s, [c, d], i) => s + d * Math.sin((TAU * c * t) / T + i * 1.7), 0)),
    phase0,
  );
}

/** A bell / chime: inharmonic-ish partials, each with its own decay (seconds). */
export function bell(
  durS: number,
  f: number,
  opts: { amp?: number; decay?: number; partials?: [ratio: number, amp: number, decayMul: number][] } = {},
): Float32Array {
  const n = seconds(durS);
  const out = new Float32Array(n);
  const decay = opts.decay ?? 0.35;
  const parts = opts.partials ?? [
    [1, 1, 1],
    [2.0, 0.45, 0.7],
    [3.01, 0.25, 0.5],
    [4.2, 0.12, 0.35],
  ];
  for (const [ratio, amp, dm] of parts) {
    const w = (TAU * f * ratio) / SR;
    const tau = decay * dm * SR;
    // a running multiply instead of an exp per sample, until the partial has died away (-120 dB)
    const k = Math.exp(-1 / tau);
    const m = Math.min(n, Math.ceil(13.8 * tau));
    for (let i = 0, d = amp; i < m; i++, d *= k) out[i]! += Math.sin(w * i) * (i < 64 ? i / 64 : 1) * d;
  }
  const a = opts.amp ?? 1;
  for (let i = 0; i < n; i++) out[i]! *= a;
  return out;
}

/** Soft tone burst with a smooth raised-cosine envelope (UI beeps, warning tones), harmonic amplitudes optional. */
export function toneBurst(
  durS: number,
  f: number | Fn,
  amps: number[] = [1],
  attackS = 0.006,
  releaseS = 0.03,
): Float32Array {
  const n = seconds(durS);
  const fn: Fn = typeof f === "number" ? () => f : f;
  const out = harmonics(n, fn, amps);
  const a = attackS * SR;
  const r = releaseS * SR;
  for (let i = 0; i < n; i++) {
    const ei = i < a ? 0.5 - 0.5 * Math.cos((Math.PI * i) / a) : 1;
    const eo = n - i < r ? 0.5 - 0.5 * Math.cos((Math.PI * (n - i)) / r) : 1;
    out[i]! *= ei * eo;
  }
  return out;
}

/** Short noise click (the "transient" layer): filtered noise burst with a very fast decay. */
export function click(seed: number, durS: number, tauS: number, type: BiquadType, f: number, q = 0.8): Float32Array {
  const n = seconds(durS);
  const x = env(whiteNoise(n, seed), attDecay(0.0003, tauS));
  return filt(x, type, f, q);
}
