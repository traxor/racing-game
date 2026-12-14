// World-hazard recipes (docs/PLAN-v31-maps.md WP1 / WP3): the train's horn, a level crossing's bell, an aircraft passing,
// the rumble of a rockfall about to start, a boulder landing and shattering. Mono, pure and deterministic like the other
// recipes (they render in Node too); one-shots end in a faded tail, the bell is an exactly periodic loop.
import {
  SR,
  attDecay,
  bell,
  brownNoise,
  click,
  drive,
  env,
  expSweep,
  filt,
  finish,
  harmonics,
  impulses,
  loopFinish,
  mixCircular,
  osc,
  pinkNoise,
  pk,
  rng,
  seconds,
  sum,
  wander,
  whiteNoise,
} from "./kit";

/** A freight horn: two chord tones (a minor third apart) that swell, hold and fall, with a little breath and slight pitch sag. */
export function trainHorn(seed: number): Float32Array {
  const r = rng(seed);
  const dur = 3.2;
  const n = seconds(dur);
  const base = 311 * (0.97 + r() * 0.06);
  const tone = (f: number, amps: number[]): Float32Array =>
    harmonics(n, (t) => f * (1 - 0.012 * Math.min(1, Math.max(0, (t - 2.4) / 0.8))), amps);
  const a = tone(base, [1, 0.62, 0.5, 0.34, 0.22, 0.14]);
  const b = tone(base * 1.26, [1, 0.5, 0.4, 0.26, 0.16, 0.1]);
  const c = tone(base * 1.5, [0.7, 0.35, 0.22, 0.12]);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const gate = Math.min(1, t / 0.09) * Math.min(1, Math.max(0, (dur - t) / 0.5));
    x[i] = (a[i]! + b[i]! + c[i]! * 0.6) * gate;
  }
  const breath = env(filt(whiteNoise(n, seed + 1), "bandpass", 1800, 0.8), (t) => Math.min(1, t / 0.1) * Math.min(1, Math.max(0, (dur - t) / 0.5)) * 0.08);
  const body = filt(x, "lowpass", 2300, 0.7);
  return finish(drive(sum(n, [body, 1], [breath, 1]), 1.3), 0.85, 0.3, 90);
}

/** A level-crossing bell: two alternating strikes per second, an exactly periodic 1 s loop. */
export function crossingBell(_seed: number): Float32Array {
  const len = seconds(1);
  const out = new Float32Array(len);
  const ding = bell(0.5, 1180, { decay: 0.12, partials: [[1, 1, 1], [2.4, 0.5, 0.6], [4.1, 0.25, 0.4], [6.2, 0.1, 0.25]] });
  mixCircular(out, ding, 0, 1);
  mixCircular(out, ding, Math.round(len / 2), 0.85);
  return loopFinish(out, 0.8);
}

/** An aircraft passing: a jet's roar (band noise swelling and falling, low shelf growl) with a turbine whine that Dopplers down. */
export function jetPass(seed: number): Float32Array {
  const dur = 6;
  const n = seconds(dur);
  const swell = (t: number): number => Math.exp(-Math.pow((t - 2.4) / 1.5, 2));
  const roar = env(filt(whiteNoise(n, seed), "bandpass", (t) => 900 - 380 * Math.min(1, t / dur), 0.5, 0, 24), (t) => 0.08 + swell(t));
  const air = env(filt(pinkNoise(n, seed + 1), "lowpass", 600, 0.8), (t) => 0.05 + swell(t) * 0.9);
  const whine = env(osc(n, (t) => 2100 - 650 * (1 / (1 + Math.exp(-(t - 2.4) * 2.2)))), (t) => swell(t) * 0.22);
  const whine2 = env(osc(n, (t) => 3150 - 950 * (1 / (1 + Math.exp(-(t - 2.4) * 2.2)))), (t) => swell(t) * 0.1);
  const rumble = env(filt(brownNoise(n, seed + 2), "lowpass", 160), (t) => 0.1 + swell(t) * 0.9);
  const mix = sum(n, [pk(roar, 1), 0.9], [pk(air, 1), 0.6], [whine, 1], [whine2, 1], [pk(rumble, 1), 0.6]);
  env(mix, (t) => Math.min(1, t / 0.3) * Math.min(1, Math.max(0, (dur - t) / 1.2)));
  return finish(drive(mix, 1.2), 0.85, 0.5, 40);
}

/** The ground shaking before a rockfall: a low growing rumble with grit, shaking and a few distant knocks. */
export function rockRumble(seed: number): Float32Array {
  const r = rng(seed);
  const dur = 3.4;
  const n = seconds(dur);
  const grow = (t: number): number => Math.min(1, t / 1.6) * Math.min(1, Math.max(0, (dur - t) / 0.7));
  const low = env(filt(brownNoise(n, seed), "lowpass", (t) => 120 + 60 * Math.sin(t * 6.1), 0.9), grow);
  const grit = env(filt(impulses(n, seed + 1, (t) => 30 + 50 * t, 2.2), "bandpass", 700, 1.1), (t) => grow(t) * 0.6);
  const shake = env(filt(pinkNoise(n, seed + 2), "bandpass", 260, 0.9), (t) => grow(t) * (0.5 + 0.5 * Math.sin(t * 24)));
  const layers: [Float32Array, number, number?][] = [
    [pk(low, 1), 1],
    [pk(grit, 1), 0.5],
    [pk(shake, 1), 0.4],
  ];
  for (let k = 0; k < 4; k++) layers.push([click(seed + 10 + k, 0.2, 0.05, "lowpass", 300 + r() * 200, 1), 0.5, 0.4 + r() * 2.4]);
  return finish(drive(sum(n, ...layers), 1.5), 0.9, 0.5, 30);
}

/** A boulder lands: a deep thud with a ground boom, a crack of stone and a clattering of scree. */
export function rockThud(seed: number): Float32Array {
  const r = rng(seed);
  const dur = 2.2;
  const n = seconds(dur);
  const boom = env(osc(n, expSweep(95, 38, 0.5)), attDecay(0.004, 0.32));
  const body = env(filt(brownNoise(n, seed), "lowpass", 380, 0.9), attDecay(0.003, 0.4));
  const crack = click(seed + 1, 0.12, 0.014, "bandpass", 1500, 0.8);
  const scree = env(filt(impulses(n, seed + 2, (t) => 260 * Math.exp(-t * 2.6) + 12, 2), "bandpass", 1200 + r() * 600, 0.9), attDecay(0.01, 0.8));
  return finish(drive(sum(n, [boom, 1], [pk(body, 1), 0.9], [crack, 0.9], [pk(scree, 1), 0.5, 0.05]), 1.5), 0.92, 0.5, 25);
}

/** A boulder shatters under fire: a sharp split and a shower of stones. */
export function rockShatter(seed: number): Float32Array {
  const dur = 1.6;
  const n = seconds(dur);
  const split = sum(seconds(0.3), [click(seed, 0.12, 0.012, "bandpass", 1800, 0.7), 1], [click(seed + 1, 0.06, 0.006, "highpass", 3600, 0.7), 0.6]);
  const shower = env(filt(impulses(n, seed + 2, (t) => 420 * Math.exp(-t * 3.2) + 20, 1.8), "bandpass", 2200, 0.9), attDecay(0.004, 0.5));
  const thump = env(osc(n, expSweep(120, 55, 0.3)), attDecay(0.004, 0.2));
  const dust = env(filt(whiteNoise(n, seed + 3), "lowpass", 900), attDecay(0.01, 0.4));
  void wander;
  return finish(drive(sum(n, [split, 1], [pk(shower, 1), 0.7, 0.03], [thump, 0.8], [pk(dust, 1), 0.3]), 1.4), 0.9, 0.3, 30);
}
