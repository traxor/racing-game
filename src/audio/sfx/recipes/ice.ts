// Snow-map recipes (docs/PLAN-v8-snow.md WP8): tyres on the ice lane and on snow, and the breakable-ice cues (a crack that
// spreads, the hole breaking open, a car-size splash, bubbling, a hole freezing over, a landing on an ice rim, going under).
// Mono, pure and deterministic like the other recipes. One-shots end in a faded tail; loops are noise-based (seamless).
import { rng } from "../../dsp";
import {
  SR,
  TAU,
  attDecay,
  brownNoise,
  click,
  drive,
  env,
  expSweep,
  filt,
  finish,
  impulses,
  loopFinish,
  noiseLoop,
  osc,
  pinkNoise,
  pk,
  ring,
  seconds,
  sum,
  wander,
  whiteNoise,
} from "./kit";
import type { Mode } from "./kit";

/** Adds one rising-pitch bubble (a gloop) at `t0`. */
function addBubble(buf: Float32Array, t0: number, f0: number, lenS: number, amp: number): void {
  const m = seconds(lenS);
  const o = Math.round(t0 * SR);
  let ph = 0;
  for (let i = 0; i < m && o + i < buf.length; i++) {
    const tt = i / SR;
    ph += (TAU * f0 * (1 + tt * 16)) / SR;
    buf[o + i]! += Math.sin(ph) * Math.exp(-i / (m * 0.35)) * amp;
  }
}

/** `count` bubbles at random times in [t0, t0 + span] (`gapPow` > 1 bunches them early), random pitch in [fLo, fHi]. */
function bubbles(
  n: number,
  r: () => number,
  count: number,
  t0: number,
  span: number,
  fLo: number,
  fHi: number,
  gapPow = 1.3,
): Float32Array {
  const out = new Float32Array(n);
  for (let k = 0; k < count; k++)
    addBubble(out, t0 + Math.pow(r(), gapPow) * span, fLo + r() * (fHi - fLo), 0.05 + r() * 0.07, 0.4 + r() * 0.6);
  return out;
}

/** Fade-out multiplier for the last `s` seconds of a `dur` seconds buffer. */
const fadeOut =
  (dur: number, s: number) =>
  (t: number): number =>
    Math.min(1, Math.max(0, (dur - t) / s));

// ---------------------------------------------------------------- tyres on ice and snow

/**
 * Tyre slide on the ice lane: a bright hiss with a fine crackle (studs and shaved ice), a thin mid skate band and
 * slip-driven surges. Replaces the asphalt squeal there. Runtime: gain by slip (it starts at low slip), little pitch change.
 */
export function iceHiss(seed: number): Float32Array {
  return noiseLoop(
    (n) => {
      const surge = wander(n, seed + 1, 3.2);
      const rough = wander(n, seed + 2, 38);
      const hiss = filt(
        whiteNoise(n, seed),
        "bandpass",
        (t) => 5200 + 900 * Math.sin(t * 2.1) + 400 * Math.sin(t * 5.3),
        0.55,
      );
      for (let i = 0; i < n; i++) hiss[i]! *= (0.5 + 0.5 * surge[i]!) * (0.6 + 0.4 * rough[i]!);
      const skate = filt(pinkNoise(n, seed + 3), "bandpass", (t) => 1900 + 260 * Math.sin(t * 1.7), 0.9);
      const crackle = filt(impulses(n, seed + 4, 240, 2), "bandpass", 6400, 1.2);
      const low = filt(brownNoise(n, seed + 5), "lowpass", 260);
      return sum(n, [pk(hiss, 1), 1], [pk(skate, 1), 0.38], [pk(crackle, 1), 0.5], [pk(low, 1), 0.12]);
    },
    2.4,
    0.8,
    0.3,
  );
}

/** Rolling on the ice lane: a thin studded tick and a high airy hum, far quieter and brighter than asphalt. */
export function rollIce(seed: number): Float32Array {
  const len = seconds(2.4);
  const tick = filt(impulses(len, seed, 1100, 1.8), "bandpass", 3600, 1);
  const hum = noiseLoop((n) => filt(pinkNoise(n, seed + 1), "bandpass", 1250, 0.9), 2.4, 0.6, 0.3);
  const air = noiseLoop((n) => filt(whiteNoise(n, seed + 2), "highpass", 4600, 0.7), 2.4, 0.5, 0.3);
  const rumble = noiseLoop((n) => filt(brownNoise(n, seed + 3), "lowpass", 140), 2.4, 0.5, 0.3);
  return loopFinish(sum(len, [pk(tick, 1), 0.4], [hum, 0.55], [air, 0.2], [rumble, 0.25]), 0.7);
}

/** Rolling through deep snow: a muffled crunch, soft squeaks and a low padded rumble. */
export function rollSnow(seed: number): Float32Array {
  const len = seconds(2.6);
  const crunch = filt(impulses(len, seed, 650, 1.6), "bandpass", 1500, 0.6);
  const grain = filt(filt(impulses(len, seed + 1, 1700, 2.2), "bandpass", 2400, 0.5), "lowpass", 3200);
  const body = noiseLoop((n) => filt(pinkNoise(n, seed + 2), "lowpass", 650, 0.6), 2.6, 0.5, 0.3);
  const rumble = noiseLoop((n) => filt(brownNoise(n, seed + 3), "lowpass", 170), 2.6, 0.5, 0.3);
  return loopFinish(sum(len, [pk(crunch, 1), 0.6], [pk(grain, 1), 0.3], [body, 0.5], [rumble, 0.3]), 0.7);
}

// ---------------------------------------------------------------- breakable ice

/**
 * The ice cracks: a sharp bright snap and a zip that runs away, secondary snaps and pings, then a long low rumble that
 * spreads across the lake (a band sweeping down) with a crackle trail and a sub boom under it.
 */
export function iceCrack(seed: number): Float32Array {
  const r = rng(seed);
  const dur = 4;
  const n = seconds(dur);
  const zip = env(
    filt(whiteNoise(seconds(0.4), seed), "bandpass", expSweep(9000, 1400, 0.3), 1.4, 0, 8),
    attDecay(0.001, 0.07),
  );
  const snap = click(seed + 1, 0.07, 0.008, "highpass", 3000, 0.7);
  const layers: [Float32Array, number, number?][] = [
    [zip, 1],
    [snap, 1.2],
  ];
  [0.05, 0.11, 0.2, 0.33, 0.5, 0.74].forEach((t, k) =>
    layers.push([click(seed + 10 + k, 0.06, 0.012, "bandpass", 1800 + r() * 3200, 1.5), 0.8 * Math.pow(0.78, k), t]),
  );
  // pings: the sheet ringing
  const pings = new Float32Array(n);
  for (let k = 0; k < 9; k++) {
    const t0 = 0.08 + Math.pow(r(), 1.4) * 1.8;
    const f0 = 700 + r() * 2300;
    const m = seconds(0.18);
    const o = Math.round(t0 * SR);
    let ph = 0;
    for (let i = 0; i < m && o + i < n; i++) {
      ph += (TAU * f0 * (1 - 0.35 * (i / m))) / SR;
      pings[o + i]! += Math.sin(ph) * Math.exp(-i / (m * 0.25)) * (0.3 + 0.7 * r()) * (1 - t0 / 2.2);
    }
  }
  const rumble = env(
    filt(brownNoise(n, seed + 2), "lowpass", (t) => 260 * Math.exp(-t * 0.5) + 70, 0.9, 0, 64),
    (t) => Math.min(1, t / 0.08) * Math.exp(-t * 0.85),
  );
  const spread = env(
    filt(pinkNoise(n, seed + 3), "bandpass", expSweep(1400, 150, 2.4), 1.6, 0, 16),
    (t) => Math.min(1, t / 0.05) * Math.exp(-t * 0.8),
  );
  const trail = filt(
    impulses(n, seed + 4, (t) => 70 * Math.exp(-t * 1.1), 2),
    "bandpass",
    2600,
    2.2,
  );
  const boom = env(osc(n, expSweep(58, 34, 1.2)), attDecay(0.01, 0.45));
  layers.push(
    [pk(pings, 1), 0.35],
    [pk(rumble, 1), 0.85],
    [pk(spread, 1), 0.6],
    [pk(trail, 1), 0.3, 0.15],
    [boom, 0.6],
  );
  const mix = sum(n, ...layers);
  env(mix, fadeOut(dur, 0.9));
  return finish(drive(mix, 1.6), 0.9, 0.5, 25);
}

/** The hole breaks open: a heavy slab break and clattering floes, a thud, then water sloshing and glugging. */
export function iceOpen(seed: number): Float32Array {
  const r = rng(seed);
  const dur = 2.8;
  const n = seconds(dur);
  const breakUp = sum(
    seconds(0.3),
    [click(seed, 0.1, 0.016, "bandpass", 900, 0.7), 1],
    [click(seed + 1, 0.05, 0.007, "highpass", 2800, 0.7), 0.7],
  );
  const clatter = env(
    filt(
      impulses(n, seed + 2, (t) => 520 * Math.exp(-t * 5) + 18, 1.8),
      "bandpass",
      1800,
      1,
    ),
    (t) => Math.exp(-t * 1.6),
  );
  const thud = env(osc(n, expSweep(90, 44, 0.3)), attDecay(0.004, 0.13));
  const slosh = env(
    filt(pinkNoise(n, seed + 3), "bandpass", (t) => 350 + 250 * Math.sin(t * 7), 0.7, 0, 32),
    (t) => Math.min(1, t / 0.12) * Math.exp(-t * 1.5) * (1 + 0.5 * Math.sin(TAU * 3.2 * t)),
  );
  const lap = env(filt(whiteNoise(n, seed + 4), "bandpass", 1200, 0.9), (t) =>
    t > 0.15 ? Math.min(1, (t - 0.15) / 0.3) * Math.exp(-(t - 0.15) * 1.6) * 0.6 : 0,
  );
  const glug = bubbles(n, r, 16, 0.25, 1.7, 300, 900);
  const mix = sum(
    n,
    [breakUp, 1.1],
    [pk(clatter, 1), 0.6],
    [thud, 0.9],
    [pk(slosh, 1), 0.7],
    [pk(lap, 1), 0.25],
    [pk(glug, 1), 0.35],
  );
  env(mix, fadeOut(dur, 0.6));
  return finish(drive(mix, 1.4), 0.9, 0.4, 25);
}

/** A car-size splash: a heavy burst that closes down, a deep gloop, a rain of droplets and a slosh with bubbles. */
export function iceSplash(seed: number): Float32Array {
  const r = rng(seed);
  const dur = 1.9;
  const n = seconds(dur);
  const burst = env(
    filt(whiteNoise(n, seed), "lowpass", (t) => 4200 * Math.exp(-t * 4.5) + 500, 0.7),
    attDecay(0.01, 0.2),
  );
  const low = env(filt(brownNoise(n, seed + 1), "lowpass", 380), attDecay(0.02, 0.32));
  const gloop = env(
    osc(n, (t) => 190 * Math.exp(-t * 5) + 55),
    attDecay(0.004, 0.18),
  );
  const drops = env(
    filt(
      impulses(n, seed + 2, (t) => 260 * Math.exp(-t * 3.2), 2.2),
      "bandpass",
      3200,
      1.5,
    ),
    (t) => (t > 0.12 ? 1 : 0),
  );
  const slosh = env(filt(pinkNoise(n, seed + 3), "bandpass", 420, 0.8), attDecay(0.1, 0.5));
  const bub = bubbles(n, r, 10, 0.15, 1.0, 250, 700);
  const mix = sum(
    n,
    [burst, 0.9],
    [low, 0.8],
    [gloop, 0.55],
    [pk(drops, 1), 0.3],
    [pk(slosh, 1), 0.3],
    [pk(bub, 1), 0.3],
  );
  env(mix, fadeOut(dur, 0.35));
  return finish(mix, 0.9, 0.3, 25);
}

/** Bubbling from a hole: gloops that slow and thin out over a faint water bed. */
export function iceBubbles(seed: number): Float32Array {
  const r = rng(seed);
  const dur = 3.4;
  const n = seconds(dur);
  const out = new Float32Array(n);
  let t = 0.05;
  while (t < dur - 0.6) {
    addBubble(out, t, 220 + r() * 700, 0.05 + r() * 0.09, (0.4 + 0.6 * r()) * (1 - t / (dur + 0.5)));
    t += 0.05 + r() * 0.12 * (1 + t * 1.2);
  }
  const bed = env(filt(pinkNoise(n, seed + 1), "lowpass", 450), (t2) => Math.min(1, t2 / 0.2) * Math.exp(-t2 * 0.8));
  const mix = sum(n, [pk(out, 1), 1], [pk(bed, 1), 0.2]);
  env(mix, fadeOut(dur, 0.5));
  return finish(mix, 0.7, 0.4, 60);
}

/** A hole freezing over: sparse tiny crackles and ice pings that swell and fade, a faint hush, a slow low groan. */
export function iceRefreeze(seed: number): Float32Array {
  const r = rng(seed);
  const dur = 5;
  const n = seconds(dur);
  const e0 = (t: number): number => Math.pow(Math.sin((Math.PI * Math.min(dur, Math.max(0, t))) / dur), 1.4);
  const crackle = filt(
    impulses(n, seed, (t) => 45 * e0(t) + 2, 2.2),
    "bandpass",
    4200,
    1.4,
  );
  const pings = new Float32Array(n);
  for (let k = 0; k < 26; k++) {
    const t0 = 0.3 + r() * (dur - 0.9);
    const f0 = 2200 + r() * 3300;
    const m = seconds(0.07);
    const o = Math.round(t0 * SR);
    for (let i = 0; i < m && o + i < n; i++)
      pings[o + i]! += Math.sin((TAU * f0 * i) / SR) * Math.exp(-i / (m * 0.3)) * (0.3 + 0.7 * r()) * e0(t0);
  }
  const hush = env(filt(whiteNoise(n, seed + 1), "highpass", 5500, 0.7), e0);
  const wob = wander(n, seed + 2, 0.7);
  const groan = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    ph += (TAU * (95 + 40 * wob[i]!)) / SR;
    groan[i] = Math.sin(ph) * e0(i / SR) * (0.4 + 0.6 * wob[(i + 40000) % n]!);
  }
  const mix = sum(n, [pk(env(crackle, e0), 1), 0.9], [pk(pings, 1), 0.45], [hush, 0.06], [groan, 0.15]);
  return finish(mix, 0.55, 0.8, 60);
}

/** A car lands hard on an ice rim: a deep boom of the slab with resonant modes, a thud, a top crack. */
export function rimBoom(seed: number): Float32Array {
  const dur = 2;
  const n = seconds(dur);
  const exc = new Float32Array(n);
  exc.set(click(seed, 0.03, 0.006, "lowpass", 600));
  const modes: Mode[] = [
    { f: 46, decay: 0.5, gain: 1 },
    { f: 73, decay: 0.38, gain: 0.7 },
    { f: 128, decay: 0.28, gain: 0.4 },
    { f: 310, decay: 0.22, gain: 0.18 },
    { f: 610, decay: 0.14, gain: 0.1 },
  ];
  const slab = ring(exc, modes);
  const thud = env(osc(n, expSweep(70, 36, 0.5)), attDecay(0.003, 0.35));
  const crack = sum(n, [click(seed + 1, 0.05, 0.007, "highpass", 2500, 0.7), 1]);
  const slap = env(filt(whiteNoise(n, seed + 2), "lowpass", 300), attDecay(0.001, 0.05));
  const mix = sum(n, [pk(slab, 1), 0.8], [thud, 0.9], [crack, 0.4], [pk(slap, 1), 0.4]);
  env(mix, fadeOut(dur, 0.5));
  return finish(drive(mix, 1.3), 0.9, 0.4, 20);
}

/** Going under (the view car): everything muffled behind water: a deep gloop, a rushing swell, a rumble, slow bubbles. */
export function sunk(seed: number): Float32Array {
  const r = rng(seed);
  const dur = 3.6;
  const n = seconds(dur);
  const gloop = env(osc(n, expSweep(160, 45, 0.4)), attDecay(0.01, 0.3));
  const rush = env(
    filt(pinkNoise(n, seed), "lowpass", 420),
    (t) => Math.min(1, t / 0.3) * Math.exp(-t * 0.9) * (1 + 0.4 * Math.sin(TAU * 1.3 * t)),
  );
  const rumble = env(filt(brownNoise(n, seed + 1), "lowpass", 120), (t) => Math.exp(-t * 0.6));
  const bub = bubbles(n, r, 22, 0.25, 2.6, 160, 480);
  const mix = filt(
    sum(n, [gloop, 0.9], [pk(rush, 1), 0.7], [pk(rumble, 1), 0.7], [pk(bub, 1), 0.35]),
    "lowpass",
    800,
    0.6,
  );
  env(mix, fadeOut(dur, 0.8));
  return finish(mix, 0.8, 0.6, 20);
}
