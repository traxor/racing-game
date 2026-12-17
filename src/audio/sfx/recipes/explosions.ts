// Explosions in three sizes plus a distant variant of each (more low end, less top, longer tail).
// Layers: sub-thump (sine sweep 60 -> 30 Hz), crack transient, noise body with a lowpass sweep, crackling debris tail.
import { rng } from "../../dsp";
import {
  attDecay,
  brownNoise,
  pinkNoise,
  drive,
  env,
  expSweep,
  filt,
  finish,
  impulses,
  osc,
  pk,
  reverb,
  ring,
  seconds,
  sum,
  wander,
  whiteNoise,
} from "./kit";
import { metalModes } from "./car";

interface ExplosionSpec {
  dur: number;
  sub: [f0: number, f1: number, sweepS: number, tau: number];
  crackTau: number;
  bodyLp: [from: number, to: number];
  bodyTau: number;
  rumbleTau: number;
  debrisRate: number;
  debrisSecs: number;
  clang: number;
}
const SPEC: ExplosionSpec[] = [
  {
    dur: 2.6,
    sub: [115, 33, 0.26, 0.27],
    crackTau: 0.011,
    bodyLp: [7200, 1000],
    bodyTau: 0.29,
    rumbleTau: 0.75,
    debrisRate: 140,
    debrisSecs: 1.3,
    clang: 0.15,
  },
  {
    dur: 3.0,
    sub: [120, 30, 0.35, 0.34],
    crackTau: 0.012,
    bodyLp: [7500, 900],
    bodyTau: 0.34,
    rumbleTau: 0.9,
    debrisRate: 160,
    debrisSecs: 1.6,
    clang: 0.25,
  },
  {
    dur: 3.8,
    sub: [110, 26, 0.45, 0.45],
    crackTau: 0.015,
    bodyLp: [8000, 700],
    bodyTau: 0.45,
    rumbleTau: 1.2,
    debrisRate: 190,
    debrisSecs: 2.2,
    clang: 0.35,
  },
];

function explosion(seed: number, size: 0 | 1 | 2, far: boolean): Float32Array {
  const s = SPEC[size]!;
  const r = rng(seed);
  const n = seconds(s.dur + (far ? 1.2 : 0));
  // A layer is rendered only until its envelope has died away (-120 dB): the crack lasts a fraction of the blast.
  const until = (att: number, tau: number): number => Math.min(n, seconds(att + 13.8 * tau));
  const sub = env(osc(until(0.004, s.sub[3]), expSweep(s.sub[0], s.sub[1], s.sub[2])), attDecay(0.004, s.sub[3]));
  const crack = env(filt(whiteNoise(until(0, s.crackTau), seed), "highpass", 1200, 0.7), attDecay(0.0003, s.crackTau));
  const crack2 = env(
    filt(whiteNoise(until(0, s.crackTau * 2.5), seed + 9), "bandpass", 700, 0.7),
    attDecay(0.0006, s.crackTau * 2.5),
  );
  const body = env(
    filt(
      whiteNoise(until(0.003, s.bodyTau), seed + 1),
      "lowpass",
      (t) => s.bodyLp[1] + (s.bodyLp[0] - s.bodyLp[1]) * Math.exp(-t / (s.bodyTau * 0.7)),
      0.8,
      0,
      24,
    ),
    attDecay(0.003, s.bodyTau),
  );
  const rumble = env(filt(brownNoise(n, seed + 2), "lowpass", 220), attDecay(0.012, s.rumbleTau));
  // the chest hit: a second, higher boom dropping fast, and the fireball "whoomph" (dark noise, slow swell and decay)
  const boom = env(osc(until(0.001, s.sub[3] * 0.5), expSweep(240, 65, 0.1)), attDecay(0.001, s.sub[3] * 0.5));
  const fireball = env(
    filt(
      pinkNoise(until(0.04, s.bodyTau * 1.8), seed + 5),
      "lowpass",
      (t) => 900 + 3000 * Math.exp(-t / (s.bodyTau * 1.5)),
      0.8,
      0,
      24,
    ),
    (t) => Math.min(1, t / 0.04) * Math.exp(-Math.max(0, t - 0.04) / (s.bodyTau * 1.8)),
  );
  const debris = env(
    filt(
      impulses(n, seed + 3, (t) => s.debrisRate * Math.exp(-t / (s.debrisSecs * 0.5)), 2),
      "bandpass",
      2800,
      0.9,
    ),
    (t) => (t < 0.08 ? 0 : Math.exp(-t / (s.debrisSecs * 0.55))),
  );
  // the audible "roar": a 250 Hz - 2.5 kHz band of noise with a fast attack and the body's decay; laptop speakers and
  // most headphones barely play below ~150 Hz, so this (not the sub) is what makes a blast loud on them
  const roarMid = env(
    filt(
      filt(whiteNoise(until(0, s.bodyTau * 1.3), seed + 6), "highpass", 250, 0.7),
      "lowpass",
      (t) => 1200 + 2500 * Math.exp(-t / s.bodyTau),
      0.7,
      0,
      24,
    ),
    (t) => Math.min(1, t / 0.006) * Math.exp(-t / (s.bodyTau * 1.3)),
  );
  const layers: [Float32Array, number, number?][] = [
    [pk(roarMid, 1), far ? 0.25 : 1.6],
    [sub, far ? 1.2 : 0.75],
    [boom, far ? 0.45 : 0.75],
    [crack, far ? 0.15 : 0.85],
    [crack2, far ? 0.2 : 0.6],
    [body, far ? 0.6 : 1.0],
    [pk(fireball, 1), far ? 0.7 : 0.9],
    [rumble, far ? 1.1 : 0.75],
    [pk(debris, 1), far ? 0.1 : 0.35, 0.02],
  ];
  if (far) {
    // the rolling rumble: a low band whose level surges and sinks as the echoes arrive one after the other. It sits at
    // 60-260 Hz because a far blast is played slower (mixLogic.explosionLayers), which moves it down by up to an octave
    const surge = wander(n, seed + 7, 5);
    const band = filt(filt(whiteNoise(n, seed + 8), "highpass", 60, 0.7), "lowpass", 260, 0.7);
    const roll = env(band, (t) => Math.min(1, t / 0.09) * Math.exp(-t / (s.rumbleTau * 1.5)));
    for (let i = 0; i < n; i++) roll[i]! *= 0.15 + 1.5 * surge[i]! ** 2;
    layers.push([pk(roll, 1), 1.1]);
  }
  if (s.clang > 0) {
    const exc = env(whiteNoise(n, seed + 4), attDecay(0.0003, 0.008));
    layers.push([
      pk(env(ring(exc, metalModes(260 + r() * 100, r, 0.25, 6)), attDecay(0.001, 0.6)), 1),
      s.clang * (far ? 0.2 : 1),
      0.05,
    ]);
  }
  let mix = drive(sum(n, ...layers), 2.6); // hard saturation: dense and loud
  if (far) {
    // air absorption: strip the top end, hold the low end, long tail
    const lp = filt(mix, "lowpass", (t) => 2600 * Math.exp(-t * 0.8) + 700, 0.7, 0, 24);
    mix = reverb(lp, 0.55, 2.2, 1800);
  } else {
    mix = reverb(mix, size === 0 ? 0.1 : 0.16, 0.9 + size * 0.3, 4500);
  }
  return finish(mix, 0.92, 0.04 + size * 0.02, far ? 18 : 24);
}

export const explosionSmall = (seed: number): Float32Array => explosion(seed, 0, false);
export const explosionMedium = (seed: number): Float32Array => explosion(seed, 1, false);
export const explosionBig = (seed: number): Float32Array => explosion(seed, 2, false);
export const explosionSmallFar = (seed: number): Float32Array => explosion(seed, 0, true);
export const explosionMediumFar = (seed: number): Float32Array => explosion(seed, 1, true);
export const explosionBigFar = (seed: number): Float32Array => explosion(seed, 2, true);
