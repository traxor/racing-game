// Weapon and item recipes: item box, rockets, lock tones, gatling, bullet impacts, shields, flares, deployables, mines.
import { TAU, rng } from "../../dsp";
import { metalModes } from "./car";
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
  toneBurst,
  wander,
  whiteNoise,
} from "./kit";

// ---------------------------------------------------------------- item box

/** Item box break: a glassy crack, a bright burst and rising sparkle. */
export function boxBreak(seed: number): Float32Array {
  const n = seconds(0.8);
  const r = rng(seed);
  const crack = env(filt(whiteNoise(n, seed), "highpass", 2000, 0.7), attDecay(0.0003, 0.012));
  const thump = env(osc(n, expSweep(220, 80, 0.06)), attDecay(0.002, 0.05));
  const body = env(filt(whiteNoise(n, seed + 1), "bandpass", 2600, 0.6), attDecay(0.002, 0.07));
  const spark = new Float32Array(n);
  for (let k = 0; k < 18; k++) {
    const t0 = 0.02 + k * 0.022 + r() * 0.01;
    const f = 1800 + k * 220 + r() * 300;
    const m = seconds(0.08);
    const o = Math.round(t0 * SR);
    for (let i = 0; i < m && o + i < n; i++)
      spark[o + i]! += Math.sin((2 * Math.PI * f * i) / SR) * Math.exp(-i / (m * 0.25)) * (0.9 - k * 0.03);
  }
  return finish(sum(n, [crack, 0.9], [thump, 0.6], [body, 0.5], [pk(spark, 1), 0.45]), 0.88);
}

/** One tick of the item roll: dry and short. The runtime raises the pitch as the roll settles. */
export function rollTick(seed: number): Float32Array {
  const n = seconds(0.07);
  const r = rng(seed);
  const f = 1500 + r() * 400;
  const tone = env(
    osc(n, () => f),
    attDecay(0.0004, 0.012),
  );
  const tick = click(seed, 0.07, 0.0015, "bandpass", 3200, 1);
  return finish(sum(n, [tone, 0.8], [tick, 0.6]), 0.8, 0.01);
}

/** Offensive reveal: a low, biting two-hit stab. */
export function revealOffensive(seed: number): Float32Array {
  const n = seconds(0.8);
  const hit = (f: number, dur: number): Float32Array => {
    const m = seconds(dur);
    const x = harmonics(m, () => f, [1, 0.6, 0.5, 0.35, 0.28, 0.2, 0.12]);
    return drive(
      env(x, (t) => Math.min(1, t / 0.004) * Math.exp(-t / (dur * 0.5))),
      2.2,
    );
  };
  const punch = env(filt(whiteNoise(n, seed), "bandpass", 900, 0.8), attDecay(0.0005, 0.03));
  const out = sum(
    n,
    [hit(185, 0.22), 0.6],
    [hit(246.9, 0.5), 0.8, 0.12],
    [punch, 0.4, 0.12],
    [env(osc(n, expSweep(90, 50, 0.15)), attDecay(0.002, 0.1)), 0.7, 0.12],
  );
  return finish(reverb(out, 0.14, 0.5, 4000), 0.88);
}

/** Defensive reveal: a bright, rising glass-bell shimmer. */
export function revealDefensive(seed: number): Float32Array {
  const n = seconds(1.0);
  const notes = [784, 1046.5, 1318.5];
  const parts: [Float32Array, number, number?][] = notes.map((f, i) => [
    bell(0.9, f, {
      decay: 0.3,
      partials: [
        [1, 1, 1],
        [2.4, 0.4, 0.6],
        [4.1, 0.2, 0.4],
      ],
    }),
    0.7 - i * 0.08,
    i * 0.07,
  ]);
  const air = env(filt(whiteNoise(n, seed), "highpass", 5000), attDecay(0.02, 0.15));
  return finish(reverb(sum(n, ...parts, [air, 0.1]), 0.25, 0.9, 7000), 0.85);
}

// ---------------------------------------------------------------- missiles and rockets

/**
 * Missile launch: a big, loud "FWOOSH" with weight. Layers: a sub punch (sine 95 -> 32 Hz) and a mid boom for the
 * chest hit, a bright ignition crack, the blast roar (wide noise whose band sweeps up ~250 Hz -> 3.5 kHz as the motor
 * lights, then falls away as the rocket leaves), a low roar body, a rumble tail and a short slap of reverb.
 * Saturated hard so it stays dense and loud.
 */
export function missileLaunch(seed: number): Float32Array {
  const n = seconds(2.0);
  const sub = env(osc(n, expSweep(95, 32, 0.35)), attDecay(0.002, 0.32));
  const boom = env(osc(n, expSweep(210, 75, 0.12)), attDecay(0.001, 0.12));
  const crack = env(filt(whiteNoise(n, seed), "highpass", 900, 0.6), attDecay(0.0003, 0.03));
  const blastF = (t: number): number =>
    t < 0.35 ? 250 * Math.pow(14, t / 0.35) : 3500 * Math.pow(0.35, Math.min(1, (t - 0.35) / 1.3));
  const blast = env(
    filt(whiteNoise(n, seed + 1), "bandpass", blastF, 0.55, 0, 16),
    (t) => Math.min(1, t / 0.03) * Math.exp(-Math.max(0, t - 0.3) * 2.2),
  );
  const roar = env(
    filt(pinkNoise(n, seed + 2), "lowpass", (t) => 1400 - 700 * Math.min(1, t / 1.5), 0.9, 0, 16),
    (t) => Math.min(1, t / 0.02) * Math.exp(-Math.max(0, t - 0.15) * 2.0),
  );
  const rumble = env(filt(brownNoise(n, seed + 3), "lowpass", 220), attDecay(0.01, 0.6));
  const dry = sum(
    n,
    [pk(sub, 1), 1.0],
    [pk(boom, 1), 0.55],
    [pk(crack, 1), 0.7],
    [pk(blast, 1), 1.0],
    [pk(roar, 1), 0.85],
    [pk(rumble, 1), 0.6],
  );
  return finish(drive(reverb(dry, 0.25, 0.7, 3500), 2.6), 0.95, 0.15);
}

/** Missile motor loop (the projectile, spatial): hissing roar with a buzzing low note. */
export function missileMotor(seed: number): Float32Array {
  const len = seconds(1.2);
  const roar = noiseLoop(
    (n) => filt(filt(pinkNoise(n, seed), "bandpass", 1800, 0.5), "highpass", 350, 0.7),
    1.2,
    0.7,
    0.2,
  );
  const hiss = noiseLoop((n) => filt(whiteNoise(n, seed + 1), "highpass", 5000), 1.2, 0.4, 0.2);
  const buzz = new Float32Array(len);
  const f = 150;
  const t = loopTone(len, f, [[2, 0.012]]);
  const t2 = loopTone(len, f * 2, [[3, 0.01]], 0.4);
  const t3 = loopTone(len, f * 3, [[2, 0.01]], 1.1);
  for (let i = 0; i < len; i++) buzz[i] = t[i]! + 0.5 * t2[i]! + 0.3 * t3[i]!;
  const out = sum(len, [roar, 1], [hiss, 0.18], [buzz, 0.28]);
  return loopFinish(out, 0.75);
}

/** Dart rocket launch: a hard thump and a short, fierce whoosh (smaller than the missile's). Play three with `delay`. */
export function dartLaunch(seed: number): Float32Array {
  const n = seconds(0.9);
  const crack = env(filt(whiteNoise(n, seed), "highpass", 1200, 0.7), attDecay(0.0003, 0.015));
  const thump = env(osc(n, expSweep(140, 45, 0.12)), attDecay(0.002, 0.12));
  const whooshF = (t: number): number =>
    t < 0.18 ? 400 * Math.pow(8, t / 0.18) : 3200 * Math.pow(0.45, Math.min(1, (t - 0.18) / 0.6));
  const whoosh = env(
    filt(whiteNoise(n, seed + 1), "bandpass", whooshF, 0.6, 0, 16),
    (t) => Math.min(1, t / 0.015) * Math.exp(-Math.max(0, t - 0.12) * 4.5),
  );
  const roar = env(filt(pinkNoise(n, seed + 2), "lowpass", 1100, 0.8), attDecay(0.005, 0.18));
  return finish(
    drive(sum(n, [pk(crack, 1), 0.6], [pk(thump, 1), 1.0], [pk(whoosh, 1), 1.0], [pk(roar, 1), 0.6]), 2.2),
    0.93,
    0.08,
  );
}

/** Hornet swarm launch: six small rockets rippling out over half a second, each a pop, thump and short whoosh. */
export function hornetLaunch(seed: number): Float32Array {
  const n = seconds(1.2);
  const r = rng(seed);
  const one = (s: number, f: number): Float32Array => {
    const m = seconds(0.4);
    const pop = env(filt(whiteNoise(m, s), "bandpass", 2400 * f, 0.7), attDecay(0.0003, 0.012));
    const sw = env(
      filt(whiteNoise(m, s + 1), "bandpass", (t) => 700 * f * Math.pow(5, Math.min(1, t / 0.15)), 0.8, 0, 16),
      (t) => Math.min(1, t / 0.01) * Math.exp(-Math.max(0, t - 0.06) * 9),
    );
    const th = env(osc(m, expSweep(170 * f, 60 * f, 0.08)), attDecay(0.001, 0.07));
    return sum(m, [pk(pop, 1), 0.6], [pk(sw, 1), 1.0], [pk(th, 1), 0.8]);
  };
  const layers: [Float32Array, number, number?][] = [];
  for (let k = 0; k < 6; k++)
    layers.push([one(seed + 10 + k, 0.85 + r() * 0.35), 0.85 - k * 0.04, k * 0.085 + r() * 0.02]);
  const rumble = env(filt(brownNoise(n, seed + 30), "lowpass", 200), attDecay(0.01, 0.4));
  layers.push([pk(rumble, 1), 0.45]);
  return finish(drive(sum(n, ...layers), 2.0), 0.93, 0.08);
}

/**
 * Skyhammer launch (v26): the whole field hears it. A cold-launch thump out of the tube, a deep sub boom, then the motor
 * lighting: a roaring ascent whose band sweeps up as the missile climbs (about 0.7 s), a long roar tail as it arcs away and a
 * rumble. Bigger and longer than the Seeker's (3.2 s), saturated hard.
 */
export function skyhammerLaunch(seed: number): Float32Array {
  const n = seconds(3.2);
  const thump = env(osc(n, expSweep(150, 48, 0.1)), attDecay(0.002, 0.1));
  const sub = env(osc(n, expSweep(72, 26, 0.6)), attDecay(0.004, 0.55));
  const pop = env(filt(whiteNoise(n, seed), "bandpass", 1500, 0.6), attDecay(0.0004, 0.02));
  const climbF = (t: number): number =>
    t < 0.9 ? 180 * Math.pow(16, t / 0.9) : 2900 * Math.pow(0.28, Math.min(1, (t - 0.9) / 2.0));
  const climb = env(
    filt(whiteNoise(n, seed + 1), "bandpass", climbF, 0.5, 0, 16),
    (t) => Math.min(1, t / 0.08) * Math.exp(-Math.max(0, t - 0.8) * 0.9),
  );
  const roar = env(
    filt(pinkNoise(n, seed + 2), "lowpass", (t) => 1700 - 900 * Math.min(1, t / 2.6), 0.9, 0, 16),
    (t) => Math.min(1, t / 0.05) * Math.exp(-Math.max(0, t - 0.5) * 0.85),
  );
  const rumble = env(filt(brownNoise(n, seed + 3), "lowpass", 180), attDecay(0.02, 1.1));
  const dry = sum(
    n,
    [pk(thump, 1), 0.9],
    [pk(sub, 1), 1.0],
    [pk(pop, 1), 0.5],
    [pk(climb, 1), 1.0],
    [pk(roar, 1), 0.95],
    [pk(rumble, 1), 0.7],
  );
  return finish(drive(reverb(dry, 0.3, 0.8, 3000), 2.6), 0.97, 0.3);
}

/**
 * The Skyhammer's falling whistle (v26): 1.25 s that ends just before the impact. A thin tone falling from ~3.4 kHz to ~0.9 kHz with a
 * second harmonic and a streak of wind noise, getting louder as it comes down; cut hard at the end (the explosion follows).
 */
export function skyhammerWhistle(seed: number): Float32Array {
  const n = seconds(1.25);
  const f = (t: number): number => 3400 * Math.pow(0.9 / 3.4, Math.min(1, t / 1.2));
  const tone = harmonics(n, f, [1, 0.28, 0.1]);
  const wind = filt(whiteNoise(n, seed), "bandpass", (t) => 1.6 * f(t), 1.1, 0, 16);
  const mix = sum(n, [pk(tone, 1), 0.8], [pk(wind, 1), 0.55]);
  // louder as it comes down, then a quick fade over the last 0.2 s (RaceAudio starts it ~1.35 s before the impact)
  env(
    mix,
    (t) =>
      (Math.pow(Math.min(1, t / 1.05), 1.4) * 0.9 + 0.1 * Math.min(1, t / 0.2)) *
      Math.pow(Math.min(1, Math.max(0, (1.25 - t) / 0.2)), 3),
  );
  return finish(mix, 0.85, 0.02);
}

/** A refused Skyhammer press ("NO TARGET" / "NO SKY"): two short falling blips. */
export function skyhammerRefuse(): Float32Array {
  const n = seconds(0.3);
  const a = toneBurst(0.1, 560, [1, 0, 0.25], 0.004, 0.03);
  const b = toneBurst(0.12, 400, [1, 0, 0.25], 0.004, 0.05);
  const out = sum(n, [a, 0.8], [b, 0.8, 0.12]);
  return finish(out, 0.7, 0.02);
}

// ---------------------------------------------------------------- lock tones

export function lockBeep(): Float32Array {
  return finish(sum(seconds(0.16), [toneBurst(0.1, 1500, [1, 0.25, 0.1], 0.004, 0.03), 1]), 0.8, 0.02);
}

/** Lock acquired: a steady, brighter two-tone. */
export function lockAcquired(): Float32Array {
  const n = seconds(0.4);
  const a = toneBurst(0.34, 1900, [1, 0.2], 0.004, 0.06);
  const b = toneBurst(0.34, 2530, [1, 0.15], 0.004, 0.06);
  return finish(sum(n, [a, 0.7], [b, 0.5]), 0.8, 0.03);
}

/** Incoming missile warning (target): urgent alternating tones, four per second; a loop of one second. */
export function missileWarning(): Float32Array {
  const out = blank(1);
  const beep = (f: number): Float32Array => toneBurst(0.13, f, [1, 0.0, 0.33, 0.0, 0.2], 0.004, 0.012);
  const a = beep(1180);
  const b = beep(880);
  for (let k = 0; k < 4; k++) mixCircular(out, k % 2 ? b : a, k * 0.25 * SR);
  return loopFinish(out, 0.85);
}

// ---------------------------------------------------------------- gatling

/**
 * Spin-up: a loud electric-motor wind-up. A rich buzzing harmonic stack climbing ~45 -> 430 Hz, the barrel cluster
 * whooshing past ("whup-whup" speeding into a whirr: noise gated at 6 barrels x the rotation rate), an accelerating
 * mechanical clatter and a low rumble; saturated so it's dense. Reaches full speed at ~0.3 s (TUNING spinUpS, the
 * first round), then holds briefly so the fire loop takes over without a gap.
 */
export function gatlingSpinUp(seed: number): Float32Array {
  const n = seconds(0.55);
  const k = (t: number): number => Math.pow(Math.min(1, t / 0.3), 0.8); // 0..1 spin
  const whine = env(
    harmonics(n, (t) => 45 + 385 * k(t), [1, 0.75, 0.55, 0.4, 0.28, 0.18]),
    (t) => 0.35 + 0.65 * k(t),
  );
  let ph = 0;
  const gate = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (6 * (3 + 42 * k(t))) / SR; // barrel passes per second
    gate[i] = 0.5 + 0.5 * Math.cos(TAU * ph);
  }
  const whoosh = filt(pinkNoise(n, seed + 1), "bandpass", (t) => 500 + 2200 * k(t), 0.9, 0, 16);
  for (let i = 0; i < n; i++) whoosh[i]! *= (0.35 + 0.65 * gate[i]!) * (0.4 + 0.6 * k(i / SR));
  const clat = env(
    filt(
      impulses(n, seed, (t) => 8 + 60 * k(t), 0.6),
      "bandpass",
      2200,
      0.8,
    ),
    (t) => 0.4 + 0.6 * k(t),
  );
  const rumble = env(filt(brownNoise(n, seed + 2), "lowpass", 180), (t) => 0.3 + 0.7 * k(t));
  const out = sum(n, [pk(whine, 1), 0.85], [pk(whoosh, 1), 0.7], [pk(clat, 1), 0.45], [pk(rumble, 1), 0.5]);
  return finish(drive(out, 2.4), 0.95, 0.06);
}

/** Spin-down: the same motor and barrel whirr winding down over ~0.8 s, clatter slowing. */
export function gatlingSpinDown(seed: number): Float32Array {
  const n = seconds(0.9);
  const k = (t: number): number => Math.exp(-t * 3.4);
  const whine = env(
    harmonics(n, (t) => 45 + 385 * k(t), [1, 0.75, 0.55, 0.4, 0.28, 0.18]),
    (t) => Math.exp(-t * 2.6),
  );
  let ph = 0;
  const gate = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    ph += (6 * (3 + 42 * k(i / SR))) / SR;
    gate[i] = 0.5 + 0.5 * Math.cos(TAU * ph);
  }
  const whoosh = filt(pinkNoise(n, seed + 1), "bandpass", (t) => 500 + 2200 * k(t), 0.9, 0, 16);
  for (let i = 0; i < n; i++) whoosh[i]! *= (0.35 + 0.65 * gate[i]!) * Math.exp((-i / SR) * 3);
  const clat = env(
    filt(
      impulses(n, seed, (t) => 6 + 55 * k(t), 0.6),
      "bandpass",
      2000,
      0.8,
    ),
    (t) => Math.exp(-t * 2.8),
  );
  const out = sum(n, [pk(whine, 1), 0.85], [pk(whoosh, 1), 0.6], [pk(clat, 1), 0.4]);
  return finish(drive(out, 2.0), 0.92, 0.1);
}

/**
 * Gatling fire loop: 20 rounds a second with weight. Each round: a sharp crack, a heavy low thump (the chest hit;
 * at 20/s these fuse into the cannon's "BRRRT" buzz), a mid bark and a short barrel ring; jittered. Under it the
 * spinning barrels' motor whine and whirr, and a brass / link rattle. Saturated hard so it's dense and loud.
 */
export function gatlingFire(seed: number): Float32Array {
  const len = seconds(1);
  const r = rng(seed);
  const out = new Float32Array(len);
  const round = (s: number, amp: number, rr: () => number): Float32Array => {
    const n = seconds(0.09);
    const crack = env(filt(whiteNoise(n, s), "highpass", 1100, 0.7), attDecay(0.0002, 0.003));
    const thump = env(osc(n, expSweep(150, 48, 0.03)), attDecay(0.0004, 0.024));
    const bark = env(filt(whiteNoise(n, s + 1), "bandpass", 900 + rr() * 200, 0.7), attDecay(0.0003, 0.012));
    const barrel = ring(env(whiteNoise(n, s + 2), attDecay(0.0001, 0.0008)), [
      { f: 1700 + rr() * 90, decay: 0.014, gain: 1 },
      { f: 3050, decay: 0.009, gain: 0.5 },
    ]);
    return sum(n, [crack, 1.0 * amp], [thump, 0.8 * amp], [bark, 1.1 * amp], [pk(barrel, 1), 0.35 * amp]);
  };
  for (let k = 0; k < 20; k++) {
    const amp = 0.85 + r() * 0.15;
    mixCircular(out, round(seed + 100 + k, amp, r), (k / 20) * SR + (r() - 0.5) * 0.0012 * SR);
  }
  const whine = loopTone(len, 430, [[2, 0.008]]);
  const whine2 = loopTone(len, 860, [[3, 0.008]], 0.7);
  const whirr = noiseLoop((n) => filt(pinkNoise(n, seed + 6), "bandpass", 2600, 0.9), 1, 0.6, 0.15);
  const rattle = noiseLoop((n) => filt(impulses(n, seed + 7, 90, 1.2), "bandpass", 3200, 0.9), 1, 0.5, 0.15);
  const mixed = sum(len, [drive(out, 2.6), 1], [whine, 0.1], [whine2, 0.05], [whirr, 0.12], [rattle, 0.1]);
  return loopFinish(mixed, 0.9);
}

/** Overheat: steam hiss over cooling-metal ticks. */
export function gatlingOverheat(seed: number): Float32Array {
  const n = seconds(1.4);
  const r = rng(seed);
  const hiss = env(
    filt(whiteNoise(n, seed), "bandpass", (t) => 5200 - 2200 * Math.min(1, t / 1.2), 0.7, 0, 24),
    (t) => Math.min(1, t / 0.05) * Math.exp(-t * 1.6),
  );
  const low = env(
    filt(whiteNoise(n, seed + 1), "bandpass", 1500, 0.6),
    (t) => Math.min(1, t / 0.08) * Math.exp(-t * 2.2),
  );
  const ticks = new Float32Array(n);
  for (let k = 0; k < 7; k++) {
    const t0 = 0.12 + r() * 1.0;
    const o = Math.round(t0 * SR);
    const p = ring(
      env(whiteNoise(seconds(0.12), seed + 20 + k), attDecay(0.0002, 0.002)),
      metalModes(1400 + r() * 1200, r, 0.04, 3),
    );
    for (let i = 0; i < p.length && o + i < n; i++) ticks[o + i]! += p[i]! * (0.4 + r() * 0.6);
  }
  return finish(sum(n, [hiss, 0.8], [low, 0.45], [pk(ticks, 1), 0.35]), 0.85, 0.15);
}

/** Cooled: a small metallic click-clack. */
export function gatlingCooled(seed: number): Float32Array {
  const n = seconds(0.18);
  const r = rng(seed);
  const a = ring(env(whiteNoise(n, seed), attDecay(0.0002, 0.002)), metalModes(1900, r, 0.03, 4));
  const b = ring(env(whiteNoise(n, seed + 1), attDecay(0.0002, 0.002)), metalModes(1200, r, 0.04, 4));
  return finish(
    sum(n, [pk(a, 1), 0.8], [pk(b, 1), 0.8, 0.045], [click(seed, 0.18, 0.001, "highpass", 3000), 0.4]),
    0.8,
    0.04,
  );
}

// ---------------------------------------------------------------- bullet impacts

/** Bullet on a car body: a bright metal ping and a tick. */
export function bulletHitCar(seed: number): Float32Array {
  const n = seconds(0.35);
  const r = rng(seed);
  const exc = env(whiteNoise(n, seed), attDecay(0.0002, 0.0015));
  const ping = ring(exc, [
    { f: 1900 + r() * 1500, decay: 0.05 + r() * 0.03, gain: 1 },
    { f: 3600 + r() * 2000, decay: 0.03, gain: 0.5 },
    { f: 700 + r() * 300, decay: 0.07, gain: 0.5 },
  ]);
  const tick = click(seed + 1, 0.35, 0.002, "bandpass", 2800, 0.8);
  const thud = env(osc(n, expSweep(240, 110, 0.02)), attDecay(0.0005, 0.012));
  return finish(sum(n, [pk(ping, 1), 0.8], [tick, 0.7], [thud, 0.3]), 0.82, 0.08);
}

export function bulletHitDirt(seed: number): Float32Array {
  const n = seconds(0.4);
  const puff = env(filt(whiteNoise(n, seed), "lowpass", 900, 0.7), attDecay(0.001, 0.035));
  const thud = env(osc(n, expSweep(150, 70, 0.04)), attDecay(0.001, 0.03));
  const grit = env(filt(impulses(n, seed + 1, 800, 2), "bandpass", 3000, 0.8), attDecay(0.002, 0.06));
  return finish(sum(n, [puff, 0.9], [thud, 0.6], [pk(grit, 1), 0.3]), 0.8, 0.08);
}

export function bulletHitConcrete(seed: number): Float32Array {
  const n = seconds(0.4);
  const r = rng(seed);
  const crack = env(filt(whiteNoise(n, seed), "highpass", 1800, 0.7), attDecay(0.0002, 0.004));
  const tink = ring(env(whiteNoise(n, seed + 1), attDecay(0.0002, 0.001)), [
    { f: 3200 + r() * 800, decay: 0.02, gain: 1 },
    { f: 5200, decay: 0.012, gain: 0.5 },
  ]);
  const dust = env(filt(whiteNoise(n, seed + 2), "bandpass", 1500, 0.6), attDecay(0.002, 0.04));
  return finish(sum(n, [crack, 0.8], [pk(tink, 1), 0.5], [dust, 0.45]), 0.82, 0.08);
}

// ---------------------------------------------------------------- shields and rams

/** Ram plate hit: a heavy slam with a clang. */
export function ramHit(seed: number): Float32Array {
  const n = seconds(0.9);
  const r = rng(seed);
  const slam = env(osc(n, expSweep(120, 45, 0.1)), attDecay(0.002, 0.12));
  const crunch = env(filt(whiteNoise(n, seed), "bandpass", 1100, 0.6), attDecay(0.0005, 0.04));
  const clang = ring(env(whiteNoise(n, seed + 1), attDecay(0.0002, 0.005)), metalModes(310 + r() * 40, r, 0.28, 7));
  const body = env(filt(whiteNoise(n, seed + 2), "lowpass", 700), attDecay(0.001, 0.07));
  return finish(drive(sum(n, [slam, 0.9], [crunch, 0.7], [pk(clang, 1), 0.65], [body, 0.5]), 1.4), 0.92, 0.1);
}

/** Shield hit: a metal clang fused with an energy zap. */
export function shieldHit(seed: number): Float32Array {
  const n = seconds(0.7);
  const r = rng(seed);
  const clang = ring(env(whiteNoise(n, seed), attDecay(0.0002, 0.004)), metalModes(420 + r() * 60, r, 0.18, 6));
  const zapF = (t: number): number => 3200 * Math.exp(-t * 11) + 260;
  const zap = env(harmonics(n, zapF, [1, 0.5, 0.3]), attDecay(0.001, 0.09));
  const sizzle = env(
    filt(whiteNoise(n, seed + 1), "bandpass", (t) => 4200 * Math.exp(-t * 4) + 800, 1, 0, 24),
    attDecay(0.001, 0.12),
  );
  const hum = env(
    osc(n, () => 118),
    attDecay(0.002, 0.2),
  );
  return finish(drive(sum(n, [pk(clang, 1), 0.7], [zap, 0.5], [sizzle, 0.6], [hum, 0.35]), 1.3), 0.9, 0.08);
}

/** Shield break: glassy collapse, an energy sweep falling away, and a boom. */
export function shieldBreak(seed: number): Float32Array {
  const n = seconds(1.4);
  const r = rng(seed);
  const shatter = new Float32Array(n);
  for (let k = 0; k < 55; k++) {
    const t0 = Math.pow(r(), 1.7) * 0.7;
    const f = 2200 + r() * 5000;
    const m = seconds(0.05 + r() * 0.08);
    const o = Math.round(t0 * SR);
    for (let i = 0; i < m && o + i < n; i++)
      shatter[o + i]! += Math.sin((2 * Math.PI * f * i) / SR) * Math.exp(-i / (m * 0.3)) * (0.3 + r() * 0.7);
  }
  const fall = env(
    harmonics(n, expSweep(2600, 55, 0.7), [1, 0.5, 0.25]),
    (t) => Math.min(1, t / 0.01) * Math.exp(-t * 2.6),
  );
  const boom = env(osc(n, expSweep(95, 38, 0.2)), attDecay(0.004, 0.18));
  const crack = env(filt(whiteNoise(n, seed), "highpass", 1800), attDecay(0.0003, 0.02));
  const clang = ring(env(whiteNoise(n, seed + 1), attDecay(0.0002, 0.004)), metalModes(380, r, 0.3, 6));
  return finish(
    drive(sum(n, [pk(shatter, 1), 0.55], [fall, 0.6], [boom, 0.9], [crack, 0.6], [pk(clang, 1), 0.4]), 1.3),
    0.9,
    0.12,
  );
}

// ---------------------------------------------------------------- flares, oil, spikes, barrier, mines

/** Flare launch: a dull pop and the first fizz. */
export function flareLaunch(seed: number): Float32Array {
  const n = seconds(0.8);
  const pop = env(filt(whiteNoise(n, seed), "bandpass", 900, 0.5), attDecay(0.0004, 0.03));
  const thump = env(osc(n, expSweep(140, 70, 0.05)), attDecay(0.001, 0.05));
  const fizz = env(
    filt(whiteNoise(n, seed + 1), "highpass", 3200, 0.7),
    (t) => Math.min(1, t / 0.03) * Math.exp(-Math.max(0, t - 0.1) * 2.5),
  );
  const sparks = env(filt(impulses(n, seed + 2, 500, 1.5), "bandpass", 4200, 1), (t) => Math.exp(-t * 2.5));
  return finish(sum(n, [pop, 0.9], [thump, 0.7], [fizz, 0.35], [pk(sparks, 1), 0.3]), 0.85, 0.1);
}

/** Flare fizz loop: sizzling magnesium. */
export function flareFizz(seed: number): Float32Array {
  const len = seconds(1.5);
  const hiss = noiseLoop((n) => filt(whiteNoise(n, seed), "highpass", 3000, 0.7), 1.5, 0.6, 0.2);
  const mid = noiseLoop((n) => filt(pinkNoise(n, seed + 1), "bandpass", 1600, 0.7), 1.5, 0.4, 0.2);
  const crackle = filt(impulses(len, seed + 2, 260, 1.5), "bandpass", 5200, 1.2);
  const flick = wander(len, seed + 3, 9);
  const out = sum(len, [hiss, 0.8], [mid, 0.4], [pk(crackle, 1), 0.5]);
  for (let i = 0; i < len; i++) out[i]! *= 0.55 + 0.45 * flick[i]!;
  return loopFinish(out, 0.7);
}

/** Smoke burst: a canister pop, then a pressurised hiss that swells into a soft whoosh and thins out. */
export function smokeBurst(seed: number): Float32Array {
  const n = seconds(1.6);
  const pop = env(filt(whiteNoise(n, seed), "bandpass", 700, 0.6), attDecay(0.0005, 0.04));
  const thump = env(osc(n, expSweep(120, 55, 0.08)), attDecay(0.001, 0.08));
  const hiss = env(
    filt(whiteNoise(n, seed + 1), "highpass", 2400, 0.7),
    (t) => Math.min(1, t / 0.04) * Math.exp(-Math.max(0, t - 0.15) * 2.4),
  );
  const whoosh = env(
    filt(pinkNoise(n, seed + 2), "bandpass", 900, 0.5),
    (t) => Math.min(1, t / 0.18) * Math.exp(-Math.max(0, t - 0.2) * 2.0),
  );
  return finish(sum(n, [pop, 0.8], [thump, 0.6], [hiss, 0.45], [whoosh, 0.55]), 0.85, 0.1);
}

/** Oil splat: a wet slap with a squelch. */
export function oilSplat(seed: number): Float32Array {
  const n = seconds(0.7);
  const r = rng(seed);
  const slap = env(filt(whiteNoise(n, seed), "lowpass", 1400, 0.7), attDecay(0.001, 0.03));
  const body = env(filt(brownNoise(n, seed + 1), "lowpass", 350), attDecay(0.004, 0.12));
  const squelch = new Float32Array(n);
  for (let k = 0; k < 8; k++) {
    const t0 = 0.02 + r() * 0.35;
    const f0 = 600 - r() * 300;
    const m = seconds(0.06 + r() * 0.06);
    const o = Math.round(t0 * SR);
    let ph = 0;
    for (let i = 0; i < m && o + i < n; i++) {
      ph += (2 * Math.PI * f0 * (1 - (i / m) * 0.5)) / SR;
      squelch[o + i]! += Math.sin(ph) * Math.exp(-i / (m * 0.4)) * (0.4 + r() * 0.6);
    }
  }
  return finish(sum(n, [slap, 0.9], [body, 0.8], [pk(squelch, 1), 0.4]), 0.85, 0.1);
}

/** Spikes scattering onto the road: a clatter and a couple of dozen metal clinks. */
export function spikesDrop(seed: number): Float32Array {
  const n = seconds(1.0);
  const r = rng(seed);
  const clatter = env(filt(whiteNoise(n, seed), "bandpass", 1800, 0.6), (t) => Math.exp(-t * 14));
  const clinks = new Float32Array(n);
  for (let k = 0; k < 22; k++) {
    const t0 = Math.pow(r(), 1.5) * 0.7;
    const o = Math.round(t0 * SR);
    const p = ring(
      env(whiteNoise(seconds(0.15), seed + 30 + k), attDecay(0.0002, 0.0015)),
      metalModes(1400 + r() * 2800, r, 0.035, 3),
    );
    const a = (0.3 + r() * 0.7) * (1 - t0);
    for (let i = 0; i < p.length && o + i < n; i++) clinks[o + i]! += p[i]! * a;
  }
  const thud = env(osc(n, expSweep(130, 70, 0.06)), attDecay(0.002, 0.06));
  return finish(sum(n, [clatter, 0.45], [pk(clinks, 1), 0.8], [thud, 0.4]), 0.85, 0.1);
}

/** Barrier drop: a 1200 kg thud with two bounces. */
export function barrierDrop(seed: number): Float32Array {
  const n = seconds(1.5);
  const r = rng(seed);
  const hit = (amp: number, s: number): Float32Array => {
    const m = seconds(0.9);
    const sub = env(osc(m, expSweep(80, 34, 0.12)), attDecay(0.003, 0.18));
    const body = env(filt(whiteNoise(m, s), "lowpass", 380), attDecay(0.001, 0.06));
    const clank = pk(
      env(
        ring(env(whiteNoise(m, s + 1), attDecay(0.0003, 0.006)), metalModes(150 + r() * 40, r, 0.25, 6)),
        attDecay(0.001, 0.4),
      ),
      1,
    );
    return sum(m, [sub, amp], [body, amp * 0.8], [clank, amp * 0.5]);
  };
  return finish(
    drive(sum(n, [hit(1, seed), 1], [hit(0.45, seed + 5), 1, 0.23], [hit(0.2, seed + 9), 1, 0.38]), 1.3),
    0.92,
    0.12,
  );
}

/** Mine arming: two quick confirmation beeps. */
export function mineArm(): Float32Array {
  const n = seconds(0.4);
  const b = (): Float32Array => toneBurst(0.07, 2200, [1, 0.25], 0.003, 0.02);
  return finish(sum(n, [b(), 0.8], [b(), 0.8, 0.13]), 0.8, 0.04);
}

/** Mine proximity chirp: three fast rising chirps, urgent. */
export function mineChirp(): Float32Array {
  const n = seconds(0.4);
  const c = (): Float32Array => toneBurst(0.075, expSweep(2400, 3300, 0.075), [1, 0.3, 0.12], 0.003, 0.015);
  return finish(sum(n, [c(), 0.8], [c(), 0.8, 0.1], [c(), 0.8, 0.2]), 0.82, 0.04);
}

// ---------------------------------------------------------------- tethers (v23)

/** Grapple launch: a pneumatic thump, a short air burst and a rising zip of the bolt leaving the barrel. */
export function grappleFire(seed: number): Float32Array {
  const n = seconds(0.5);
  const thump = env(osc(n, expSweep(150, 45, 0.09)), attDecay(0.001, 0.07));
  const puff = env(filt(whiteNoise(n, seed), "bandpass", 1500, 0.8), attDecay(0.0008, 0.05));
  const zip = env(harmonics(n, expSweep(900, 2600, 0.18), [1, 0.3]), (t) => Math.min(1, t / 0.01) * Math.exp(-t * 14));
  const clack = env(filt(whiteNoise(n, seed + 1), "highpass", 3200, 0.8), attDecay(0.0003, 0.012));
  return finish(drive(sum(n, [thump, 0.8], [puff, 0.6], [zip, 0.25], [clack, 0.35]), 1.15), 0.85, 0.06);
}

/** Hook clank: a hard metal strike with a short ring and a dull thunk (a grapple biting into a bumper or a trunk). */
export function tetherHook(seed: number): Float32Array {
  const n = seconds(0.55);
  const r = rng(seed);
  const strike = ring(env(whiteNoise(n, seed), attDecay(0.0002, 0.003)), metalModes(520 + r() * 80, r, 0.22, 6));
  const thunk = env(osc(n, expSweep(210, 70, 0.08)), attDecay(0.002, 0.05));
  const bite = env(filt(whiteNoise(n, seed + 1), "bandpass", 2400, 0.9), attDecay(0.0005, 0.02));
  return finish(drive(sum(n, [pk(strike, 1), 0.8], [thunk, 0.7], [bite, 0.45]), 1.2), 0.85, 0.06);
}

/** Cable snap: a sharp whip crack, a high metallic twang falling away and a short rattle. */
export function tetherSnap(seed: number): Float32Array {
  const n = seconds(0.9);
  const r = rng(seed);
  const crack = env(filt(whiteNoise(n, seed), "highpass", 2500, 0.7), attDecay(0.0002, 0.012));
  const twang = env(harmonics(n, expSweep(1500, 380, 0.4), [1, 0.4, 0.2]), attDecay(0.001, 0.16));
  const hum = ring(env(whiteNoise(n, seed + 1), attDecay(0.0002, 0.003)), metalModes(900 + r() * 100, r, 0.3, 5));
  const rattle = env(
    filt(
      impulses(n, seed + 2, (t) => 70 * Math.exp(-t * 4), 1.5),
      "bandpass",
      3000,
      1.2,
    ),
    (t) => Math.exp(-t * 6),
  );
  return finish(drive(sum(n, [crack, 0.9], [twang, 0.5], [pk(hum, 1), 0.5], [pk(rattle, 1), 0.3]), 1.3), 0.9, 0.1);
}

/**
 * Tension whine (loop): a taut-cable hum, a thin metallic tone with slow beating and a little strand creak. The runtime
 * sets the gain by tension and the rate (pitch) from 0.8 to 1.5.
 */
export function tetherWhine(seed: number): Float32Array {
  const len = seconds(1.2);
  const a = loopTone(len, 330, [[3, 0.012]]);
  const b = loopTone(len, 331.7, [[2, 0.01]], 1.3);
  const hi = loopTone(len, 990, [[5, 0.02]], 0.4);
  const creak = noiseLoop((n) => filt(pinkNoise(n, seed), "bandpass", 1300, 3), 1.2, 0.5, 0.2);
  const out = sum(len, [a, 0.6], [b, 0.6], [hi, 0.25], [creak, 0.18]);
  return loopFinish(out, 0.7);
}

// ---------------------------------------------------------------- chain shot (v23)

/** Chain shot launch: a mortar-like thump (a sine drop 90 -> 45 Hz under a noise transient), links paying out in a metal rattle and a short whoosh. */
export function chainLaunch(seed: number): Float32Array {
  const n = seconds(0.9);
  const r = rng(seed);
  const thump = env(osc(n, expSweep(90, 45, 0.12)), attDecay(0.002, 0.16));
  const knock = env(osc(n, expSweep(230, 70, 0.05)), attDecay(0.001, 0.04));
  const crack = env(filt(whiteNoise(n, seed), "bandpass", 900, 0.7), attDecay(0.0005, 0.03));
  const rattle = env(
    filt(
      impulses(n, seed + 2, (t) => 70 + 50 * Math.exp(-t * 3), 1.4),
      "bandpass",
      2400 + r() * 300,
      1.2,
    ),
    (t) => Math.min(1, t / 0.02) * Math.exp(-t * 4.5),
  );
  const whoosh = env(filt(pinkNoise(n, seed + 3), "bandpass", 1100, 0.7), (t) => Math.min(1, t / 0.04) * Math.exp(-t * 7));
  return finish(
    drive(sum(n, [thump, 0.95], [knock, 0.5], [crack, 0.55], [pk(rattle, 1), 0.5], [whoosh, 0.35]), 1.25),
    0.9,
    0.06,
  );
}

/** Chain shot in flight (loop, the projectile, spatial): two heavy weights whirling round, a deep "wom-wom" pulse (7 beats a second) over a whoosh with a thin chain rattle. */
export function chainWhirl(seed: number): Float32Array {
  const len = seconds(1);
  const air = noiseLoop((n) => filt(pinkNoise(n, seed), "bandpass", 1100, 0.8), 1, 0.7, 0.2);
  const tone = loopTone(len, 150, [[7, 0.05]]);
  const rattle = loopTone(len, 3100, [[7, 0.2]], 0.6); // the chain's thin ring, pulsing with the spin
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const pulse = 0.5 + 0.5 * Math.cos((TAU * 7 * i) / len); // two weights, 3.5 turns a second
    const wom = Math.sin((TAU * 96 * i) / len) * pulse * pulse; // 96 Hz (whole cycles per loop), deepest at the pulse peak
    out[i] = air[i]! * (0.3 + 0.7 * pulse) + tone[i]! * 0.2 * pulse + wom * 0.5 + rattle[i]! * 0.2 * pulse * pulse;
  }
  return loopFinish(out, 0.8);
}

/** Chain wrap: iron weights slamming into the wheels, a dull thunk and a rattle of links settling. */
export function chainClank(seed: number): Float32Array {
  const n = seconds(0.8);
  const r = rng(seed);
  const strike = ring(env(whiteNoise(n, seed), attDecay(0.0002, 0.003)), metalModes(380 + r() * 60, r, 0.25, 6));
  const thunk = env(osc(n, expSweep(170, 60, 0.07)), attDecay(0.002, 0.06));
  const rattle = env(
    filt(
      impulses(n, seed + 2, (t) => 90 * Math.exp(-t * 5), 1.5),
      "bandpass",
      2800,
      1.1,
    ),
    (t) => Math.exp(-t * 7),
  );
  // heavier impact layer: a deep body blow and a wide crunch under the strike
  const slam = env(osc(n, expSweep(120, 42, 0.1)), attDecay(0.001, 0.14));
  const crunch = env(filt(whiteNoise(n, seed + 3), "bandpass", 700, 0.6), attDecay(0.0008, 0.05));
  return finish(
    drive(sum(n, [pk(strike, 1), 0.8], [thunk, 0.6], [pk(rattle, 1), 0.55], [slam, 0.85], [crunch, 0.5]), 1.3),
    0.9,
    0.06,
  );
}
