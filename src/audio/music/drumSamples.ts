// Drum one-shots synthesised in plain JS (pure, deterministic): phase-exact kicks (a Web Audio oscillator cannot be
// phase-reset, so retriggered kicks would differ in punch), layered snares, multi-burst claps, filtered-noise hats,
// inharmonic cymbals, pitched toms. The renderer plays them as buffer sources; velocity comes in three bins and the
// noise parts in three seeded variants so repeated hits do not machine-gun.
import { Biquad, rng, softClip } from "../dsp";
import { midiToHz } from "./theory";
import type { SoundDesign } from "./types";

export const VEL_BINS = [0.5, 0.78, 1] as const;
export const VARIANTS = 3;
export const velBin = (v: number): number => (v < 0.4 ? 0 : v < 0.7 ? 1 : 2);

const TAU = Math.PI * 2;
const sat = (x: number, k: number): number => Math.tanh(k * x) / Math.tanh(k);

/** Scales `buf` so its peak is `peak` (noise-based hits would otherwise vary with the noise draw). */
function scalePeak(buf: Float32Array, peak: number): Float32Array {
  let m = 0;
  for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i]!));
  const g = m > 1e-9 ? peak / m : 1;
  for (let i = 0; i < buf.length; i++) buf[i]! *= g;
  return buf;
}

function noiseBuf(n: number, seed: number): Float32Array {
  const r = rng(seed);
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = r() * 2 - 1;
  return o;
}

export function kickSample(sr: number, sd: SoundDesign, vel: number): Float32Array {
  const n = Math.round((sd.kickDecay + 0.12) * sr);
  const out = new Float32Array(n);
  let phase = 0;
  const click = noiseBuf(Math.round(0.02 * sr), 11);
  const clickBp = new Biquad("bandpass", 3200, 0.8, 0, sr);
  const sweep = 0.026 + 0.012 * (1 - vel);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = sd.kickBody + (sd.kickPitch - sd.kickBody) * Math.exp(-t / sweep);
    phase += (TAU * f) / sr;
    const att = Math.min(1, t / 0.0015);
    const env = att * (Math.exp(-t / (sd.kickDecay / 4.2)) * 0.85 + 0.15 * Math.exp(-t / 0.012));
    let y = Math.sin(phase) * env;
    if (i < click.length) y += clickBp.process(click[i]!) * Math.exp(-t / 0.003) * 0.5;
    out[i] = sat(y * 1.05, sd.kickDrive) * 0.95 * vel;
  }
  // tail fade against a click at the end of the buffer
  const fade = Math.round(0.01 * sr);
  for (let i = 0; i < fade; i++) out[n - 1 - i]! *= i / fade;
  return out;
}

export function snareSample(sr: number, sd: SoundDesign, vel: number, variant: number): Float32Array {
  const len = sd.snareDecay * 2.6 + 0.05;
  const n = Math.round(len * sr);
  const out = new Float32Array(n);
  const nz = noiseBuf(n, 100 + variant);
  const hp = new Biquad("highpass", 1400, 0.7, 0, sr);
  const bp = new Biquad("peak", 3200, 0.9, 5, sr);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = sd.snareTone + sd.snareTone * 0.6 * Math.exp(-t / 0.02);
    phase += (TAU * f) / sr;
    const tri = (2 / Math.PI) * Math.asin(Math.sin(phase));
    const body = tri * Math.exp(-t / 0.055) * 0.62;
    const noise = bp.process(hp.process(nz[i]!)) * Math.min(1, t / 0.001) * Math.exp(-t / (sd.snareDecay * 0.55));
    out[i] = softClip((body + noise * 0.8) * 1.6) * 0.75 * vel;
  }
  const fade = Math.round(0.008 * sr);
  for (let i = 0; i < fade; i++) out[n - 1 - i]! *= i / fade;
  return out;
}

export function clapSample(sr: number, vel: number, variant: number): Float32Array {
  const n = Math.round(0.42 * sr);
  const out = new Float32Array(n);
  const nz = noiseBuf(n, 200 + variant);
  const bp = new Biquad("bandpass", 1500, 1.1, 0, sr);
  const hp = new Biquad("highpass", 600, 0.7, 0, sr);
  const bursts = [0, 0.011, 0.023, 0.036];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let env = 0;
    for (let b = 0; b < bursts.length; b++) {
      const tb = t - bursts[b]!;
      if (tb < 0) continue;
      env = Math.max(env, b === 3 ? Math.exp(-tb / 0.07) * Math.min(1, tb / 0.001) : Math.exp(-tb / 0.006) * 0.8);
    }
    out[i] = hp.process(bp.process(nz[i]!)) * env * 1.9 * vel;
  }
  const fade = Math.round(0.01 * sr);
  for (let i = 0; i < fade; i++) out[n - 1 - i]! *= i / fade;
  return scalePeak(out, 0.8 * vel);
}

export function hatSample(sr: number, open: boolean, vel: number, variant: number): Float32Array {
  const n = Math.round((open ? 0.36 : 0.1) * sr);
  const out = new Float32Array(n);
  const nz = noiseBuf(n, 300 + variant + (open ? 10 : 0));
  const hp = new Biquad("highpass", 6000, 0.8, 0, sr);
  const tau = open ? 0.075 : 0.014;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    out[i] = hp.process(nz[i]!) * Math.min(1, t / 0.0006) * Math.exp(-t / tau) * vel;
  }
  const fade = Math.round(0.006 * sr);
  for (let i = 0; i < fade; i++) out[n - 1 - i]! *= i / fade;
  return scalePeak(out, 0.75 * vel);
}

export function cymbalSample(sr: number, crash: boolean, vel: number): Float32Array {
  const len = crash ? 2.8 : 0.8;
  const n = Math.round(len * sr);
  const out = new Float32Array(n);
  const nz = noiseBuf(n, crash ? 401 : 402);
  const hp = new Biquad("highpass", 4200, 0.7, 0, sr);
  const parts = crash ? [4120, 5990, 7430, 9100] : [3480, 5210, 6700];
  const tau = crash ? 0.55 : 0.16;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let m = 0;
    for (const f of parts) m += Math.sign(Math.sin(TAU * f * t)) * 0.08;
    const env = Math.min(1, t / 0.002) * Math.exp(-t / tau);
    out[i] = (hp.process(nz[i]!) * 0.7 + m) * env * vel * (crash ? 0.9 : 0.6);
  }
  const fade = Math.round(0.05 * sr);
  for (let i = 0; i < fade; i++) out[n - 1 - i]! *= i / fade;
  return scalePeak(out, (crash ? 0.8 : 0.55) * vel);
}

export function tomSample(sr: number, midi: number, vel: number): Float32Array {
  const n = Math.round(0.5 * sr);
  const out = new Float32Array(n);
  const f0 = midiToHz(midi);
  let phase = 0;
  const click = noiseBuf(Math.round(0.02 * sr), 77);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = f0 * (1 + Math.exp(-t / 0.025));
    phase += (TAU * f) / sr;
    let y = Math.sin(phase) * Math.min(1, t / 0.002) * Math.exp(-t / 0.11);
    if (i < click.length) y += click[i]! * Math.exp(-t / 0.004) * 0.15;
    out[i] = sat(y, 1.6) * vel * 0.9;
  }
  const fade = Math.round(0.02 * sr);
  for (let i = 0; i < fade; i++) out[n - 1 - i]! *= i / fade;
  return out;
}

export function percSample(sr: number, vel: number, variant: number): Float32Array {
  const n = Math.round(0.1 * sr);
  const out = new Float32Array(n);
  const nz = noiseBuf(n, 500 + variant);
  const bp = new Biquad("bandpass", 6200, 1.4, 0, sr);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    out[i] = bp.process(nz[i]!) * Math.min(1, t / 0.004) * Math.exp(-t / 0.018) * vel * 2.2;
  }
  const fade = Math.round(0.01 * sr);
  for (let i = 0; i < fade; i++) out[n - 1 - i]! *= i / fade;
  return scalePeak(out, 0.7 * vel);
}
