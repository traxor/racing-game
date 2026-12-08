// Synthetic impulse response of a concrete road tunnel (the send reverb of AudioSystem, docs/PLAN-v8-snow.md WP8).
// Pure and DOM-free (unit-tested in Node): a flutter echo between the two walls and the ceiling for the first ~200 ms
// (strong, discrete early reflections), then a dense noise tail with an RT60 of ~1.5 s whose top end dies faster than its
// body (concrete absorbs little, but the air and the rough lining take the highs). Stereo: the two channels use
// different wall spacings and noise, so the tube sounds wide.
import { SAMPLE_RATE, rng } from "./dsp";

export const TUNNEL_IR_SECONDS = 1.8;
export const TUNNEL_IR_RT60 = 1.5;

/** Early reflections: [time seconds, amplitude] for one ear (`wall` = round-trip spacing between the walls, seconds). */
export function tunnelEarlyTaps(wall: number, offset: number): [number, number][] {
  const taps: [number, number][] = [];
  for (let k = 0; k < 14; k++) {
    // alternating sign (a wall reflection flips the phase relation between the two sides), 0.82 per bounce
    taps.push([offset + k * wall, (k % 2 === 0 ? 1 : -0.8) * Math.pow(0.82, k)]);
    // ceiling bounce between two wall bounces
    taps.push([offset + (k + 0.45) * wall, 0.55 * Math.pow(0.8, k)]);
  }
  return taps;
}

/** Two channels of the impulse response at `sr` Hz. Deterministic. */
export function tunnelImpulse(sr = SAMPLE_RATE, seed = 8101): Float32Array[] {
  const n = Math.round(TUNNEL_IR_SECONDS * sr);
  const out: Float32Array[] = [];
  for (let ch = 0; ch < 2; ch++) {
    const r = rng(seed + ch * 977);
    const x = new Float32Array(n);
    // tail: noise under an exponential envelope, onset ramp 14 ms after a 6 ms gap, time-varying one-pole lowpass
    let lp = 0;
    const gapS = 0.006 + ch * 0.0023;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      if (t < gapS) continue;
      const u = t - gapS;
      const env = Math.pow(10, (-3 * u) / TUNNEL_IR_RT60) * Math.min(1, u / 0.014);
      const fc = 9000 * Math.pow(1500 / 9000, Math.min(1, u / TUNNEL_IR_RT60));
      const a = Math.exp((-2 * Math.PI * fc) / sr);
      lp = a * lp + (1 - a) * (r() * 2 - 1);
      x[i] = lp * env;
    }
    // normalise the tail to a fixed RMS over its first 300 ms, then add the early taps on top
    let e = 0;
    const m = Math.round(0.3 * sr);
    for (let i = 0; i < m; i++) e += x[i]! * x[i]!;
    const g = 0.35 / Math.sqrt(Math.max(1e-12, e / m));
    for (let i = 0; i < n; i++) x[i]! *= g;
    const wall = ch === 0 ? 0.0214 : 0.0237;
    for (const [t, a] of tunnelEarlyTaps(wall, 0.0042 + ch * 0.0016)) {
      const i = Math.round(t * sr);
      if (i < n) x[i]! += a * 1.4;
    }
    out.push(x);
  }
  return out;
}
