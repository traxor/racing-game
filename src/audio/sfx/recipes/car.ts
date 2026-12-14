// Car and world recipes: tyres, rolling surfaces, wind, suspension, landings, collisions, scrape, glass, water, boost,
// wreck fire, respawn, puncture. Each returns mono audio; one-shots are layered transient + body + tail, loops are
// seamless (circular mixing for event-built ones, `loopTone` / `noiseLoop` for the rest).
import { rng } from "../../dsp";
import {
  SR,
  attDecay,
  bell,
  blank,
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
  loopTone,
  mixCircular,
  noiseLoop,
  osc,
  pinkNoise,
  pk,
  reverb,
  ring,
  seconds,
  sum,
  wander,
  whiteNoise,
} from "./kit";
import type { Mode } from "./kit";

/** Inharmonic metal partials for a base frequency (panel / chassis), with a decay scale. */
export function metalModes(base: number, r: () => number, decay: number, count = 7): Mode[] {
  const ratios = [1, 1.59, 2.14, 2.65, 3.27, 4.1, 5.3, 6.4, 7.9];
  return ratios.slice(0, count).map((k, i) => ({
    f: base * k * (0.97 + r() * 0.06),
    decay: decay * (1 - i * 0.09) * (0.8 + r() * 0.4),
    gain: 1 / (1 + i * 0.55),
  }));
}

// ---------------------------------------------------------------- tyres

/**
 * Tyre squeal / powerslide loop on asphalt: a low, rough howl rather than a whistle. Noise through narrow resonant
 * bands around ~470 Hz (two tyres slightly apart, so they beat) whose centres wander, a weaker 2nd / 3rd harmonic,
 * irregular stick-slip chatter (random amplitude roughness, not a periodic tremolo), a broad scrub band and a little
 * low rumble from the tyres hopping. Runtime: gain by slip, rate barely moves (the pitch of a real slide hardly rises).
 */
export function tyreSqueal(seed: number): Float32Array {
  const r = rng(seed);
  const f0 = 440 + r() * 70;
  return noiseLoop(
    (n) => {
      const w1 = wander(n, seed + 11, 2.2);
      const w2 = wander(n, seed + 12, 3.1);
      const band = (f: number, w: Float32Array, q: number, s: number): Float32Array =>
        filt(
          whiteNoise(n, seed + s),
          "bandpass",
          (t) => f * (1 + 0.05 * (w[Math.min(n - 1, Math.floor(t * SR))]! - 0.5)),
          q,
        );
      const howl = sum(
        n,
        [pk(band(f0, w1, 16, 1), 1), 1],
        [pk(band(f0 * 1.065, w2, 13, 2), 1), 0.75],
        [pk(band(f0 * 2.02, w1, 11, 3), 1), 0.32],
        [pk(band(f0 * 3.05, w2, 9, 4), 1), 0.12],
      );
      // stick-slip chatter: fast random roughness plus slower surges
      const chatter = wander(n, seed + 7, 45);
      const surge = wander(n, seed + 8, 4);
      for (let i = 0; i < n; i++) howl[i]! *= (0.45 + 0.55 * chatter[i]!) * (0.7 + 0.3 * surge[i]!);
      const scrub = filt(pinkNoise(n, seed + 5), "bandpass", 1300, 0.7);
      const rumble = filt(brownNoise(n, seed + 6), "lowpass", 150, 0.8);
      const out = sum(n, [howl, 1], [pk(scrub, 1), 0.3], [pk(rumble, 1), 0.22]);
      return drive(pk(out, 1), 2.4); // rasp, and a denser level (a noise howl has far less energy than a tone at the same peak)
    },
    2.4,
    0.8,
    0.3,
  );
}

/** Skid / scrub on loose ground: tearing gravel and a dull slide. */
export function tyreScrub(seed: number): Float32Array {
  const len = seconds(1.8);
  const grit = filt(impulses(len, seed, 2600, 2), "bandpass", 2400, 0.7);
  const slide = noiseLoop(
    (n) => filt(pinkNoise(n, seed + 1), "bandpass", (t) => 900 + 300 * Math.sin(t * 5), 1.2),
    1.8,
    0.5,
    0.2,
  );
  const out = sum(len, [pk(grit, 1), 0.6], [slide, 0.7]);
  return loopFinish(out, 0.8);
}

// ---------------------------------------------------------------- rolling surfaces

export function rollAsphalt(seed: number): Float32Array {
  const hum = noiseLoop((n) => filt(brownNoise(n, seed), "lowpass", 420, 0.7), 3, 0.7, 0.3);
  const tread = noiseLoop((n) => filt(pinkNoise(n, seed + 1), "bandpass", 1900, 0.9), 3, 0.5, 0.3);
  const cavity = noiseLoop((n) => filt(whiteNoise(n, seed + 2), "bandpass", 175, 6), 3, 0.5, 0.3);
  const out = sum(hum.length, [hum, 0.8], [tread, 0.22], [cavity, 0.35]);
  return loopFinish(out, 0.7);
}

export function rollGravel(seed: number): Float32Array {
  const len = seconds(2.4);
  const crunch = filt(impulses(len, seed, 1800, 2.2), "bandpass", 3000, 0.6);
  const crunch2 = filt(impulses(len, seed + 1, 700, 1.5), "bandpass", 1200, 0.9);
  const rumble = noiseLoop((n) => filt(brownNoise(n, seed + 2), "lowpass", 300), 2.4, 0.5, 0.3);
  const out = sum(len, [pk(crunch, 1), 0.7], [pk(crunch2, 1), 0.5], [rumble, 0.4]);
  return loopFinish(out, 0.75);
}

export function rollGrass(seed: number): Float32Array {
  const swish = noiseLoop((n) => filt(pinkNoise(n, seed), "bandpass", 1500, 0.55), 3, 0.7, 0.3);
  const flutter = wander(seconds(3), seed + 5, 7);
  const rumble = noiseLoop((n) => filt(brownNoise(n, seed + 1), "lowpass", 220), 3, 0.5, 0.3);
  const out = sum(swish.length, [swish, 0.9], [rumble, 0.35]);
  for (let i = 0; i < out.length; i++) out[i]! *= 0.55 + 0.45 * flutter[i]!;
  return loopFinish(out, 0.65);
}

/** Concrete city surface: a hum plus an expansion-joint "tu-tum" every 0.6 s (the runtime rate scales the joint rhythm with speed). */
export function rollConcrete(seed: number): Float32Array {
  const len = seconds(2.4);
  const hum = noiseLoop((n) => filt(brownNoise(n, seed), "lowpass", 360), 2.4, 0.6, 0.3);
  const tread = noiseLoop((n) => filt(pinkNoise(n, seed + 1), "bandpass", 2300, 0.8), 2.4, 0.4, 0.3);
  const out = sum(len, [hum, 0.75], [tread, 0.18]);
  const thump = (amp: number, f: number): Float32Array => {
    const n = seconds(0.16);
    const body = env(osc(n, expSweep(f * 1.4, f, 0.04)), attDecay(0.002, 0.03));
    const nz = env(filt(whiteNoise(n, seed + 9), "lowpass", 500), attDecay(0.001, 0.015));
    return sum(n, [body, amp], [nz, amp * 0.6]);
  };
  const t1 = thump(0.9, 95);
  const t2 = thump(0.6, 80);
  for (let k = 0; k < 4; k++) {
    mixCircular(out, t1, k * 0.6 * SR, 1);
    mixCircular(out, t2, (k * 0.6 + 0.085) * SR, 1);
  }
  return loopFinish(out, 0.8);
}

// ---------------------------------------------------------------- wind

/** Wind loop: broadband noise with a slowly moving bandpass and gusts. Runtime: gain by speed squared, rate lightly by speed. */
export function wind(seed: number): Float32Array {
  const len = seconds(4);
  const mid = noiseLoop(
    (n) =>
      filt(
        pinkNoise(n, seed),
        "bandpass",
        (t) => 700 + 500 * Math.sin(t * 1.7) + 250 * Math.sin(t * 4.3 + 1),
        0.45,
        0,
        32,
      ),
    4,
    0.7,
    0.4,
  );
  const high = noiseLoop((n) => filt(whiteNoise(n, seed + 1), "highpass", 3500, 0.7), 4, 0.5, 0.4);
  const low = noiseLoop((n) => filt(brownNoise(n, seed + 2), "lowpass", 200), 4, 0.5, 0.4);
  const g = wander(len, seed + 3, 1.2);
  const out = sum(len, [mid, 0.8], [high, 0.14], [low, 0.4]);
  for (let i = 0; i < len; i++) out[i]! *= 0.6 + 0.4 * g[i]!;
  return loopFinish(out, 0.7);
}

// ---------------------------------------------------------------- suspension and landings

export function suspensionThump(seed: number): Float32Array {
  const n = seconds(0.35);
  const r = rng(seed);
  const f = 62 + r() * 12;
  const body = env(osc(n, expSweep(f * 1.5, f * 0.7, 0.08)), attDecay(0.002, 0.07));
  const bump = env(filt(whiteNoise(n, seed), "lowpass", 380), attDecay(0.001, 0.025));
  const rattle = env(
    ring(bump, [
      { f: 140, decay: 0.05, gain: 1 },
      { f: 230, decay: 0.04, gain: 0.6 },
    ]),
    attDecay(0.001, 0.06),
  );
  return finish(sum(n, [body, 0.9], [bump, 0.7], [pk(rattle, 1), 0.3]), 0.9);
}

function landing(seed: number, heavy: boolean): Float32Array {
  const n = seconds(heavy ? 1.0 : 0.55);
  const r = rng(seed);
  const f = heavy ? 48 : 62;
  const sub = env(osc(n, expSweep(f * 1.8, f * 0.7, 0.1)), attDecay(0.002, heavy ? 0.14 : 0.08));
  const thud = env(filt(whiteNoise(n, seed), "lowpass", heavy ? 450 : 600), attDecay(0.001, heavy ? 0.06 : 0.035));
  const chassis = env(
    ring(env(whiteNoise(n, seed + 1), attDecay(0.0005, 0.004)), metalModes(120 + r() * 40, r, heavy ? 0.12 : 0.07, 5)),
    attDecay(0.001, 0.2),
  );
  const layers: [Float32Array, number, number?][] = [
    [sub, 1],
    [thud, 0.8],
    [pk(chassis, 1), 0.35],
  ];
  if (heavy) {
    // bottoming out: a grinding crunch of the undertray, and the springs settling
    const crunch = env(filt(whiteNoise(n, seed + 2), "bandpass", 1400, 0.7), attDecay(0.002, 0.07));
    layers.push(
      [crunch, 0.45, 0.01],
      [pk(ring(click(seed + 3, 0.05, 0.004, "highpass", 900), metalModes(380 + r() * 80, r, 0.13, 6)), 1), 0.3, 0.02],
    );
    layers.push([env(filt(whiteNoise(n, seed + 4), "lowpass", 300), attDecay(0.12, 0.2)), 0.25]);
  }
  return finish(drive(sum(n, ...layers), 1.2), 0.92);
}
export const landingLight = (seed: number): Float32Array => landing(seed, false);
export const landingHeavy = (seed: number): Float32Array => landing(seed, true);

// ---------------------------------------------------------------- collisions

/** Metal crunch in three sizes: noise transient + inharmonic panel resonances + low thud + debris tail. */
function impact(seed: number, size: 0 | 1 | 2): Float32Array {
  // A dense car hitting something: a dead, damped, broadband crunch, not a ringing box. Layers: a low punch (short
  // sine drop blended with dark noise, so it thuds rather than "boings"), a heavy damped body thud (noise through a low
  // broad band, decaying fast: no resonance), a dark crack, a burst of crumpling metal (micro-impacts in 200 Hz-1.3 kHz),
  // a faint, very short panel ring, and a grinding / debris tail. Bigger sizes: longer crumple, a second hit, a grind.
  const r = rng(seed);
  const dur = [0.9, 1.3, 1.9][size]!;
  const n = seconds(dur);
  const base = [210, 150, 105][size]! * (0.9 + r() * 0.2);
  const punch = env(
    osc(n, expSweep([105, 90, 80][size]!, [45, 38, 32][size]!, 0.05)),
    attDecay(0.002, [0.07, 0.1, 0.14][size]!),
  );
  const punchNoise = env(filt(brownNoise(n, seed + 10), "lowpass", 160, 0.7), attDecay(0.002, [0.1, 0.14, 0.2][size]!));
  const thud = env(
    filt(
      filt(whiteNoise(n, seed + 2), "lowpass", (t) => 300 + [900, 750, 600][size]! * Math.exp(-t / 0.05), 0.6, 0, 16),
      "highpass",
      70,
      0.6,
    ),
    attDecay(0.0015, [0.07, 0.1, 0.15][size]!),
  );
  const crack = env(filt(whiteNoise(n, seed), "bandpass", 1100, 0.6), attDecay(0.0008, [0.01, 0.013, 0.016][size]!));
  // crumple: dense micro-impacts spread over the first 70-300 ms
  const crunch = new Float32Array(n);
  const hits = [12, 22, 34][size]!;
  const spread = [0.07, 0.16, 0.3][size]!;
  for (let k = 0; k < hits; k++) {
    const at = Math.floor(Math.pow(r(), 1.5) * spread * SR);
    const m = seconds(0.035);
    const b = env(
      filt(whiteNoise(m, seed + 40 + k), "bandpass", 200 + r() * 1100, 0.8),
      attDecay(0.0005, 0.007 + r() * 0.01),
    );
    const a = (1 - at / (spread * SR + 1)) * (0.5 + r() * 0.5);
    for (let i = 0; i < m && at + i < n; i++) crunch[at + i]! += b[i]! * a;
  }
  const exc = env(whiteNoise(n, seed + 1), attDecay(0.0003, 0.004));
  const panel = ring(exc, metalModes(base, r, [0.035, 0.05, 0.07][size]!, 5)); // heavily damped: a hint of metal, no ring
  const grind = env(
    filt(
      impulses(n, seed + 3, (t) => (size + 1) * 120 * Math.exp(-t * 3), 1.5),
      "bandpass",
      900,
      0.6,
    ),
    (t) => (t < 0.03 ? 0 : Math.exp(-t * 3)),
  );
  const debris = env(
    filt(
      impulses(n, seed + 4, (t) => (size + 1) * 40 * Math.exp(-t * 2.5), 2),
      "bandpass",
      1800,
      0.8,
    ),
    (t) => (t < 0.06 ? 0 : Math.exp(-t * 2.2)),
  );
  const layers: [Float32Array, number, number?][] = [
    [pk(punch, 1), 0.7],
    [pk(punchNoise, 1), 0.8],
    [pk(thud, 1), 1.1],
    [crack, 0.5],
    [pk(crunch, 1), 1.3],
    [pk(panel, 1), 0.18],
    [pk(grind, 1), 0.45],
    [pk(debris, 1), 0.2],
  ];
  if (size >= 1) {
    // the car folds / rebounds: a second, smaller damped hit
    const thud2 = env(filt(whiteNoise(n, seed + 5), "lowpass", 700, 0.6), attDecay(0.0015, 0.07));
    layers.push([pk(thud2, 1), 0.6, 0.08 + r() * 0.04]);
  }
  if (size === 2) {
    // grinding metal and a low rumble as it settles
    const grind2 = env(filt(impulses(n, seed + 7, 260, 1.2), "bandpass", 600, 0.7), (t) =>
      t < 0.12 ? 0 : Math.exp(-(t - 0.12) * 3.5),
    );
    layers.push([pk(grind2, 1), 0.4]);
    layers.push([pk(env(filt(brownNoise(n, seed + 8), "lowpass", 220), attDecay(0.02, 0.35)), 1), 0.45]);
  }
  return finish(drive(sum(n, ...layers), 3.4), 0.94); // hard saturation: a dense, loud crunch
}
export const impactSmall = (seed: number): Float32Array => impact(seed, 0);
export const impactMedium = (seed: number): Float32Array => impact(seed, 1);
export const impactHeavy = (seed: number): Float32Array => impact(seed, 2);

/** Metal scrape loop: three resonant bands excited by stick-slip noise. */
export function metalScrape(seed: number): Float32Array {
  const len = seconds(1.8);
  const stick = wander(len + seconds(0.25), seed + 9, 70);
  const gen = (n: number): Float32Array => {
    const x = whiteNoise(n, seed);
    const a = filt(x, "bandpass", (t) => 1250 + 80 * Math.sin(t * 7), 18, 0, 24);
    const b = filt(x, "bandpass", (t) => 2150 + 120 * Math.sin(t * 5 + 1), 22, 0, 24);
    const c = filt(x, "bandpass", (t) => 3400 + 200 * Math.sin(t * 9 + 2), 15, 0, 24);
    const hiss = filt(x, "highpass", 4500, 0.7);
    const out = sum(n, [a, 1.6], [b, 1.3], [c, 0.9], [hiss, 0.1]);
    for (let i = 0; i < n; i++) out[i]! *= 0.25 + 0.75 * stick[i]!;
    return out;
  };
  return noiseLoop(gen, 1.8, 0.8, 0.25);
}

/**
 * Window crack (heavy hits; a car window rarely shatters): a sharp glassy snap, a few quick "tick-tick" cracks running
 * through the pane (bright clicks with a glassy ring), and a faint crunch of the laminated layer. No falling shards.
 */
export function windowCrack(seed: number): Float32Array {
  const n = seconds(0.45);
  const r = rng(seed);
  const snap = env(filt(whiteNoise(n, seed), "highpass", 2200, 0.7), attDecay(0.0002, 0.006));
  const snapRing = ring(env(whiteNoise(n, seed + 1), attDecay(0.0001, 0.001)), [
    { f: 3200 + r() * 600, decay: 0.03, gain: 1 },
    { f: 5100 + r() * 800, decay: 0.02, gain: 0.6 },
    { f: 7400 + r() * 900, decay: 0.012, gain: 0.35 },
  ]);
  const ticks = new Float32Array(n);
  const count = 4 + Math.floor(r() * 4);
  for (let k = 0; k < count; k++) {
    const at = Math.floor((0.01 + Math.pow(r(), 1.3) * 0.16) * SR);
    const m = seconds(0.03);
    const c = ring(env(whiteNoise(m, seed + 20 + k), attDecay(0.0001, 0.0006)), [
      { f: 2600 + r() * 4500, decay: 0.008 + r() * 0.01, gain: 1 },
    ]);
    const a = 0.35 + r() * 0.5;
    for (let i = 0; i < m && at + i < n; i++) ticks[at + i]! += c[i]! * a;
  }
  const crunch = env(filt(whiteNoise(n, seed + 3), "bandpass", 2400, 0.9), attDecay(0.002, 0.05));
  const thock = env(filt(whiteNoise(n, seed + 4), "bandpass", 1300, 1.2), attDecay(0.0005, 0.02)); // the pane taking the hit
  return finish(
    drive(
      sum(
        n,
        [snap, 0.9],
        [pk(snapRing, 1), 0.6],
        [pk(ticks, 1), 0.8, 0.004],
        [pk(crunch, 1), 0.4],
        [pk(thock, 1), 0.5],
      ),
      2.2,
    ),
    0.92,
  );
}

/** Glass shatter: crack + a cloud of falling tinkles. */
export function glassShatter(seed: number): Float32Array {
  const n = seconds(1.1);
  const r = rng(seed);
  const crack = env(filt(whiteNoise(n, seed), "highpass", 2500, 0.7), attDecay(0.0004, 0.012));
  const body = env(filt(whiteNoise(n, seed + 1), "bandpass", 3500, 0.5), attDecay(0.001, 0.08));
  const tinkle = new Float32Array(n);
  for (let k = 0; k < 70; k++) {
    const t0 = Math.pow(r(), 1.8) * 0.9;
    const f = 2800 + r() * 6000;
    const dur = 0.04 + r() * 0.07;
    const m = seconds(dur);
    const amp = (0.3 + r() * 0.7) * (1 - t0 * 0.7);
    const o = Math.round(t0 * SR);
    const w = (2 * Math.PI * f) / SR;
    for (let i = 0; i < m && o + i < n; i++) tinkle[o + i]! += Math.sin(w * i) * amp * Math.exp(-i / (m * 0.25));
  }
  return finish(sum(n, [crack, 0.9], [body, 0.4], [pk(tinkle, 1), 0.55, 0.005]), 0.9);
}

/** Water splash: a broadband burst that closes down, bubbles popping upward in pitch. */
export function waterSplash(seed: number): Float32Array {
  const n = seconds(1.0);
  const r = rng(seed);
  const burst = env(
    filt(whiteNoise(n, seed), "lowpass", (t) => 5200 * Math.exp(-t * 5) + 600, 0.7),
    attDecay(0.008, 0.16),
  );
  const low = env(filt(brownNoise(n, seed + 1), "lowpass", 400), attDecay(0.02, 0.2));
  const bub = new Float32Array(n);
  for (let k = 0; k < 14; k++) {
    const t0 = 0.03 + Math.pow(r(), 1.3) * 0.6;
    const f0 = 350 + r() * 900;
    const m = seconds(0.05 + r() * 0.05);
    const o = Math.round(t0 * SR);
    let ph = 0;
    for (let i = 0; i < m && o + i < n; i++) {
      const tt = i / SR;
      ph += (2 * Math.PI * f0 * (1 + tt * 18)) / SR;
      bub[o + i]! += Math.sin(ph) * Math.exp(-i / (m * 0.35)) * (0.4 + r() * 0.6);
    }
  }
  return finish(sum(n, [burst, 0.9], [low, 0.6], [pk(bub, 1), 0.3]), 0.9);
}

// ---------------------------------------------------------------- boost

export function boostStart(seed: number): Float32Array {
  const n = seconds(1.2);
  const ign = env(filt(whiteNoise(n, seed), "bandpass", 1800, 0.6), attDecay(0.0005, 0.02));
  const whoosh = env(
    filt(whiteNoise(n, seed + 1), "bandpass", (t) => 260 * Math.pow(14, Math.min(1, t / 0.5)), 0.9, 0, 24),
    (t) => (t < 0.45 ? Math.pow(t / 0.45, 1.5) : Math.exp(-(t - 0.45) * 5)),
  );
  const roar = env(filt(brownNoise(n, seed + 2), "lowpass", 900), (t) => Math.min(1, t / 0.15) * Math.exp(-t * 3.5));
  const sub = env(osc(n, expSweep(55, 38, 0.3)), attDecay(0.004, 0.2));
  const hiss = env(filt(whiteNoise(n, seed + 3), "highpass", 4000), (t) =>
    t < 0.4 ? t / 0.4 : Math.exp(-(t - 0.4) * 6),
  );
  return finish(drive(sum(n, [ign, 0.7], [whoosh, 1.1], [roar, 0.7], [sub, 0.7], [hiss, 0.15]), 1.3), 0.9, 0.06);
}

/** Boost burner loop: a flame roar with a flutter and a low periodic note. */
export function boostBurner(seed: number): Float32Array {
  const len = seconds(1.6);
  const flutterAm = loopTone(len, 47, [[3, 0.03]]);
  const roar = noiseLoop(
    (n) => filt(filt(pinkNoise(n, seed), "lowpass", 2600, 0.8), "highpass", 180, 0.7),
    1.6,
    0.7,
    0.25,
  );
  const hiss = noiseLoop((n) => filt(whiteNoise(n, seed + 1), "highpass", 4500), 1.6, 0.4, 0.25);
  const low = loopTone(len, 92, [[2, 0.02]]);
  const low2 = loopTone(len, 138, [[3, 0.02]], 0.7);
  const out = sum(len, [roar, 1], [hiss, 0.16], [low, 0.22], [low2, 0.12]);
  for (let i = 0; i < len; i++) out[i]! *= 0.78 + 0.22 * flutterAm[i]!;
  return loopFinish(out, 0.75);
}

/** Boost pad trigger: a rising zap with a short air burst. */
export function boostPad(seed: number): Float32Array {
  const n = seconds(0.55);
  const zap = env(
    harmonics(n, expSweep(380, 1700, 0.3), [1, 0.4, 0.2, 0.1]),
    (t) => (t < 0.02 ? t / 0.02 : 1) * Math.exp(-Math.max(0, t - 0.2) * 11),
  );
  const air = env(
    filt(whiteNoise(n, seed), "bandpass", expSweep(500, 4500, 0.35), 0.8, 0, 24),
    (t) => Math.min(1, t / 0.05) * Math.exp(-t * 6),
  );
  const thump = env(osc(n, expSweep(120, 60, 0.1)), attDecay(0.003, 0.06));
  return finish(sum(n, [zap, 0.5], [air, 0.7], [thump, 0.6]), 0.88, 0.05);
}

// ---------------------------------------------------------------- damage

/** Wreck fire: a roaring bed with random crackles; a loop. */
export function wreckFire(seed: number): Float32Array {
  const len = seconds(3);
  const roar = noiseLoop((n) => filt(brownNoise(n, seed), "lowpass", 380, 0.8), 3, 0.7, 0.3);
  const mid = noiseLoop((n) => filt(pinkNoise(n, seed + 1), "bandpass", 1100, 0.6), 3, 0.5, 0.3);
  const flick = wander(len, seed + 4, 4);
  const out = sum(len, [roar, 1], [mid, 0.3]);
  for (let i = 0; i < len; i++) out[i]! *= 0.6 + 0.4 * flick[i]!;
  const pops = filt(impulses(len, seed + 2, 55, 1.5), "bandpass", 2600, 1.1);
  const snaps = filt(impulses(len, seed + 3, 9, 1), "highpass", 1800, 0.7);
  const mixed = sum(len, [out, 0.7], [pk(pops, 1), 0.6], [pk(snaps, 1), 0.35]);
  return loopFinish(mixed, 0.8);
}

/** Respawn: an airy swell that resolves in a soft bell. */
export function respawn(seed: number): Float32Array {
  const n = seconds(1.5);
  const swell = env(
    filt(whiteNoise(n, seed), "bandpass", (t) => 500 + 4200 * Math.pow(Math.min(1, t / 0.8), 1.5), 1.1, 0, 24),
    (t) => (t < 0.8 ? Math.pow(t / 0.8, 2) : Math.exp(-(t - 0.8) * 7)),
  );
  const shimmer = new Float32Array(n);
  [660, 990, 1320, 1983, 2640].forEach((f, i) => {
    const m = osc(n, (t) => f * (1 + 0.004 * Math.sin(t * (6 + i))));
    env(m, (t) => (t < 0.85 ? Math.pow(t / 0.85, 1.6) : Math.exp(-(t - 0.85) * 5)) * (0.5 - i * 0.07));
    for (let k = 0; k < n; k++) shimmer[k]! += m[k]!;
  });
  const ping = new Float32Array(n);
  const b = sum(n, [
    env(
      osc(n, () => 1320),
      attDecay(0.004, 0.25),
    ),
    1,
  ]);
  for (let i = 0; i < n; i++) ping[i] = b[i]!;
  const pad = sum(n, [swell, 0.8], [shimmer, 0.25], [ping, 0.45, 0.8]);
  return finish(reverb(pad, 0.25, 0.8, 6000), 0.85);
}

/** Spawn protection starts (v28): a soft rising airy hum with a faint high shimmer, quieter than the respawn bell. */
export function respawnShield(seed: number): Float32Array {
  const n = seconds(0.9);
  const hum = osc(n, (t) => 300 + 260 * Math.min(1, t / 0.5));
  env(hum, (t) => (t < 0.35 ? t / 0.35 : Math.exp(-(t - 0.35) * 9)));
  const air = env(
    filt(whiteNoise(n, seed), "bandpass", (t) => 1200 + 2600 * Math.min(1, t / 0.6), 1.4, 0, 24),
    (t) => (t < 0.3 ? t / 0.3 : Math.exp(-(t - 0.3) * 5)),
  );
  const hi = env(
    osc(n, () => 1760),
    attDecay(0.02, 0.5),
  );
  return finish(sum(n, [hum, 0.5], [air, 0.4], [hi, 0.12, 0.15]), 0.6);
}

/** Repair kit: a quick ratchet of wrench clicks climbing in pitch, then a bright two-note chime (a fifth apart). */
export function repairKit(seed: number): Float32Array {
  const n = seconds(1.2);
  const out = new Float32Array(n);
  const clicks = 6;
  for (let k = 0; k < clicks; k++) {
    const at = (0.01 + k * 0.048) * SR;
    const tick = click(seed + k, 0.04, 0.007, "bandpass", 2400 + k * 330, 2.2);
    const body = env(
      osc(seconds(0.04), () => 1250 + k * 110),
      attDecay(0.0004, 0.008),
    );
    mixCircular(out, tick, at, 0.9);
    mixCircular(out, body, at, 0.25);
  }
  mixCircular(out, bell(0.9, 1046.5, { amp: 0.5, decay: 0.28 }), 0.3 * SR);
  mixCircular(out, bell(0.8, 1568, { amp: 0.42, decay: 0.3 }), 0.4 * SR);
  return finish(reverb(out, 0.18, 0.7, 7000), 0.85);
}

/** Puncture: pop, a hiss of escaping air and a dull thud. */
export function puncturePop(seed: number): Float32Array {
  const n = seconds(1.0);
  const pop = env(filt(whiteNoise(n, seed), "bandpass", 1800, 0.5), attDecay(0.0003, 0.012));
  const thud = env(osc(n, expSweep(180, 70, 0.05)), attDecay(0.001, 0.04));
  const hiss = env(
    filt(whiteNoise(n, seed + 1), "highpass", (t) => 5200 - 3200 * Math.min(1, t / 0.7), 0.7, 0, 24),
    attDecay(0.01, 0.3),
  );
  return finish(drive(sum(n, [pop, 1], [thud, 0.7], [hiss, 0.45]), 1.2), 0.9);
}

/** Flapping punctured tyre: a slap every 125 ms, accented every second one; a loop (8 slaps). */
export function tyreFlap(seed: number): Float32Array {
  const len = seconds(1);
  const out = blank(1);
  const slap = (amp: number, s: number): Float32Array => {
    const n = seconds(0.12);
    const a = env(filt(whiteNoise(n, s), "lowpass", 1500, 0.8), attDecay(0.001, 0.014));
    const b = env(osc(n, expSweep(240, 110, 0.03)), attDecay(0.001, 0.02));
    return sum(n, [a, amp], [b, amp * 0.5]);
  };
  const r = rng(seed);
  for (let k = 0; k < 8; k++) mixCircular(out, slap(k % 2 ? 0.6 : 1, seed + k), (k * 0.125 + (r() - 0.5) * 0.004) * SR);
  const whir = loopTone(len, 64, [[2, 0.04]]);
  const mixed = sum(len, [out, 1], [whir, 0.06]);
  return loopFinish(mixed, 0.8);
}
