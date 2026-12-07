// Measurement helpers for the engine synth (probes and unit checks): FFT, spectrum, firing-frequency estimate, levels.
// Pure, DOM-free.
import { TAU } from "../dsp";

/** In-place radix-2 complex FFT (n a power of two). */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -TAU / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b]! * cr - im[b]! * ci;
        const xi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a]! += xr;
        im[a]! += xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

/** Magnitude spectrum (Hann window) of `size` samples starting at `start`; size a power of two. Returns size/2 bins. */
export function magnitudeSpectrum(buf: Float32Array, start: number, size: number): Float64Array {
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const w = 0.5 - 0.5 * Math.cos((TAU * i) / (size - 1));
    re[i] = (buf[start + i] ?? 0) * w;
  }
  fft(re, im);
  const out = new Float64Array(size / 2);
  for (let i = 0; i < out.length; i++) out[i] = Math.hypot(re[i]!, im[i]!) / size;
  return out;
}

/** Spectral centroid (Hz) of a magnitude spectrum. */
export function spectralCentroid(mag: Float64Array, sr: number): number {
  let num = 0;
  let den = 0;
  const binHz = sr / (mag.length * 2);
  for (let i = 1; i < mag.length; i++) {
    const m = mag[i]! * mag[i]!;
    num += m * i * binHz;
    den += m;
  }
  return den > 0 ? num / den : 0;
}

/**
 * Firing frequency estimate by harmonic summation over candidates in [0.6, 1.6] x `expect`: the loudest partial of an
 * engine is often a formant-boosted harmonic, not the fundamental, so sum the log magnitudes of the first harmonics
 * (a Hann-window lobe is ~4 bins wide: take the local peak within +-2 bins). Needs >= 1 s of audio.
 */
export function estimateFiring(buf: Float32Array, sr: number, expect: number, harmonics = 5): number {
  let size = 1;
  while (size * 2 <= buf.length && size < 131072) size *= 2;
  const start = Math.max(0, Math.floor((buf.length - size) / 2));
  const mag = magnitudeSpectrum(buf, start, size);
  const binHz = sr / size;
  const at = (f: number): number => {
    const c = Math.round(f / binHz);
    let m = 0;
    for (let k = c - 2; k <= c + 2; k++) m = Math.max(m, mag[k] ?? 0);
    return m;
  };
  let best = expect;
  let bestScore = -Infinity;
  const lo = expect * 0.6;
  const hi = expect * 1.6;
  for (let f = lo; f <= hi; f *= 1.0015) {
    let s = 0;
    for (let k = 1; k <= harmonics; k++) s += Math.log(1e-7 + at(f * k));
    if (s > bestScore) {
      bestScore = s;
      best = f;
    }
  }
  // refine: parabolic on the fundamental's own peak
  const c = Math.round(best / binHz);
  let pk = c;
  for (let k = c - 2; k <= c + 2; k++) if ((mag[k] ?? 0) > (mag[pk] ?? 0)) pk = k;
  const a = Math.log(1e-9 + (mag[pk - 1] ?? 0));
  const b = Math.log(1e-9 + (mag[pk] ?? 0));
  const d = Math.log(1e-9 + (mag[pk + 1] ?? 0));
  const den = a - 2 * b + d;
  const off = Math.abs(den) > 1e-12 ? (0.5 * (a - d)) / den : 0;
  const refined = (pk + clampOff(off)) * binHz;
  return Math.abs(refined - best) < best * 0.02 ? refined : best;
}

const clampOff = (x: number): number => (x < -0.5 ? -0.5 : x > 0.5 ? 0.5 : x);

export interface RenderStats {
  peak: number;
  rms: number;
  rmsDb: number;
  centroid: number;
  finite: boolean;
  /** max |sample-to-sample jump| / RMS of the jumps (click detector). */
  jumpRatio: number;
  maxJump: number;
}

export function renderStats(buf: Float32Array, sr: number, from = 0, to = buf.length): RenderStats {
  let peak = 0;
  let s = 0;
  let finite = true;
  let maxJump = 0;
  let js = 0;
  for (let i = from; i < to; i++) {
    const v = buf[i]!;
    if (!Number.isFinite(v)) finite = false;
    peak = Math.max(peak, Math.abs(v));
    s += v * v;
    if (i > from) {
      const j = Math.abs(v - buf[i - 1]!);
      maxJump = Math.max(maxJump, j);
      js += j * j;
    }
  }
  const n = Math.max(1, to - from);
  const rms = Math.sqrt(s / n);
  let size = 1;
  while (size * 2 <= n && size < 16384) size *= 2;
  const centroid = spectralCentroid(magnitudeSpectrum(buf, from + Math.floor((n - size) / 2), size), sr);
  const jr = Math.sqrt(js / n);
  return {
    peak,
    rms,
    rmsDb: 20 * Math.log10(rms + 1e-12),
    centroid,
    finite,
    jumpRatio: jr > 0 ? maxJump / jr : 0,
    maxJump,
  };
}

/**
 * Click detector for steady renders: the largest sample-to-sample jump in each window (one firing period or more)
 * against the median window. Firing pulses repeat, so a healthy engine gives ~1-2; an isolated discontinuity gives more.
 */
export function clickRatio(buf: Float32Array, windowSamples: number, from = 0, to = buf.length): number {
  const w = Math.max(32, Math.round(windowSamples));
  const maxes: number[] = [];
  for (let s = from + 1; s + w <= to; s += w) {
    let m = 0;
    for (let i = s; i < s + w; i++) m = Math.max(m, Math.abs(buf[i]! - buf[i - 1]!));
    maxes.push(m);
  }
  if (maxes.length < 3) return 0;
  const sorted = [...maxes].sort((a, b) => a - b);
  const med = sorted[sorted.length >> 1]!;
  return med > 0 ? Math.max(...maxes) / med : 0;
}
