// Ambience recipes: long seamless stereo beds (one channel per call, so the browser can yield between channels),
// short positional emitter loops and the sparse "details" (birds, hawk, gull, horn, siren). Pure and deterministic.
import { rng } from "../dsp";
import {
  SR,
  TAU,
  attDecay,
  brownNoise,
  env,
  expSweep,
  filt,
  finish,
  harmonics,
  impulses,
  loopTone,
  makeLoop,
  noiseLoop,
  osc,
  pinkNoise,
  pk,
  reverb,
  rmsTo,
  seconds,
  sum,
  wander,
  whiteNoise,
} from "../sfx/recipes/kit";

export const BED_SECONDS = 24;
const BED_XFADE = 3;

/** One channel of a bed: noise parts are crossfaded into a loop, `periodic` parts (exact loops) are added after. */
function bedChannel(
  gen: (n: number) => Float32Array,
  periodic: ((len: number) => Float32Array) | null,
  rms: number,
): Float32Array {
  const len = seconds(BED_SECONDS);
  const x = seconds(BED_XFADE);
  const src = gen(len + x);
  const out = makeLoop(src, len, x);
  rmsTo(out, rms);
  if (periodic) {
    const p = periodic(len);
    for (let i = 0; i < len; i++) out[i]! += p[i]!;
  }
  return out;
}

/** Gust envelope in [floor, 1]: slow, random. */
function gusts(n: number, seed: number, hz: number, floor: number, power = 1): Float32Array {
  const g = wander(n, seed, hz);
  for (let i = 0; i < n; i++) g[i] = floor + (1 - floor) * Math.pow(g[i]!, power);
  return g;
}

function mulInPlace(a: Float32Array, b: Float32Array): Float32Array {
  for (let i = 0; i < a.length; i++) a[i]! *= b[i]!;
  return a;
}

// ---------------------------------------------------------------- beds

/** Pine forest: wind moving through needles, a soft low rumble. */
export function forestBed(seed: number, ch: number): Float32Array {
  const s = seed + ch * 1013;
  return bedChannel(
    (n) => {
      const g = gusts(n, s + 1, 0.18, 0.25, 1.4);
      const wind = mulInPlace(
        filt(
          pinkNoise(n, s),
          "bandpass",
          (t) => 420 + 160 * Math.sin(t * 0.37) + 80 * Math.sin(t * 0.91 + 1),
          0.5,
          0,
          128,
        ),
        g,
      );
      const needles = mulInPlace(
        filt(whiteNoise(n, s + 2), "bandpass", 4200, 0.45, 0, 128),
        gusts(n, s + 3, 0.22, 0.1, 1.8),
      );
      const low = filt(brownNoise(n, s + 4), "lowpass", 160);
      return sum(n, [rmsTo(wind, 1), 1], [rmsTo(needles, 1), 0.28], [rmsTo(low, 1), 0.35]);
    },
    null,
    0.1,
  );
}

/** Canyon: dry gusting wind with a thin whistle over the rock. */
export function canyonBed(seed: number, ch: number): Float32Array {
  const s = seed + ch * 1013;
  return bedChannel(
    (n) => {
      const g = gusts(n, s + 1, 0.2, 0.08, 1.6);
      const wind = mulInPlace(
        filt(pinkNoise(n, s), "bandpass", (t) => 330 + 220 * Math.sin(t * 0.43), 0.6, 0, 128),
        g,
      );
      const whistle = mulInPlace(
        filt(
          whiteNoise(n, s + 2),
          "bandpass",
          (t) => 1150 + 280 * Math.sin(t * 0.61) + 120 * Math.sin(t * 1.7),
          14,
          0,
          128,
        ),
        gusts(n, s + 3, 0.2, 0.0, 3),
      );
      const grit = mulInPlace(filt(whiteNoise(n, s + 4), "highpass", 3000, 0.7), gusts(n, s + 5, 0.3, 0.05, 2));
      const low = filt(brownNoise(n, s + 6), "lowpass", 120);
      return sum(n, [rmsTo(wind, 1), 1], [rmsTo(whistle, 1), 0.2], [rmsTo(grit, 1), 0.1], [rmsTo(low, 1), 0.4]);
    },
    null,
    0.1,
  );
}

/** City by day: distant traffic, passing swells, a thin air hiss. */
export function cityDayBed(seed: number, ch: number): Float32Array {
  const s = seed + ch * 1013;
  return bedChannel(
    (n) => {
      const rumble = filt(brownNoise(n, s), "lowpass", 210);
      const mush = mulInPlace(filt(pinkNoise(n, s + 1), "bandpass", 520, 0.4, 0, 128), gusts(n, s + 2, 0.25, 0.2, 2));
      const pass = mulInPlace(
        filt(pinkNoise(n, s + 3), "bandpass", (t) => 700 + 300 * Math.sin(t * 0.5), 0.6, 0, 128),
        gusts(n, s + 4, 0.12, 0.0, 3),
      );
      const air = filt(whiteNoise(n, s + 5), "highpass", 4500, 0.7);
      return sum(n, [rmsTo(rumble, 1), 0.9], [rmsTo(mush, 1), 0.45], [rmsTo(pass, 1), 0.35], [rmsTo(air, 1), 0.05]);
    },
    null,
    0.1,
  );
}

/** City at night: electrical hum, ventilation, sparse far traffic. */
export function cityNightBed(seed: number, ch: number): Float32Array {
  const s = seed + ch * 1013;
  return bedChannel(
    (n) => {
      const vent = mulInPlace(filt(pinkNoise(n, s), "bandpass", 640, 0.6, 0, 128), gusts(n, s + 1, 0.1, 0.55, 1));
      const traffic = mulInPlace(filt(brownNoise(n, s + 2), "lowpass", 170), gusts(n, s + 3, 0.12, 0.15, 2.2));
      const air = filt(whiteNoise(n, s + 4), "highpass", 5200, 0.7);
      return sum(n, [rmsTo(vent, 1), 0.4], [rmsTo(traffic, 1), 0.9], [rmsTo(air, 1), 0.04]);
    },
    (len) => {
      const a = loopTone(len, 50, []);
      const b = loopTone(len, 100, [], 0.6);
      const c = loopTone(len, 150, [], 1.9);
      return sum(len, [a, 0.018], [b, 0.012], [c, 0.006]);
    },
    0.1,
  );
}

/** Test oval: a plain, quiet breeze. */
export function testBed(seed: number, ch: number): Float32Array {
  const s = seed + ch * 1013;
  return bedChannel(
    (n) => {
      const wind = mulInPlace(filt(pinkNoise(n, s), "bandpass", 500, 0.5, 0, 128), gusts(n, s + 1, 0.2, 0.4, 1));
      const low = filt(brownNoise(n, s + 2), "lowpass", 140);
      return sum(n, [rmsTo(wind, 1), 0.7], [rmsTo(low, 1), 0.3]);
    },
    null,
    0.07,
  );
}

// ---------------------------------------------------------------- positional emitter loops (mono)

export function emitterFountain(seed: number): Float32Array {
  return noiseLoop(
    (n) => {
      const spray = mulInPlace(
        filt(whiteNoise(n, seed), "bandpass", 3600, 0.35, 0, 64),
        gusts(n, seed + 1, 14, 0.5, 1),
      );
      const body = filt(pinkNoise(n, seed + 2), "bandpass", 900, 0.5);
      const plink = filt(impulses(n, seed + 3, 40, 1.5), "bandpass", 2600, 3);
      return sum(n, [rmsTo(spray, 1), 0.8], [rmsTo(body, 1), 0.5], [rmsTo(plink, 1), 0.25]);
    },
    5,
    0.8,
    0.4,
  );
}

export function emitterCanal(seed: number): Float32Array {
  return noiseLoop(
    (n) => {
      const flow = mulInPlace(
        filt(pinkNoise(n, seed), "bandpass", 380, 0.5, 0, 64),
        gusts(n, seed + 1, 1.4, 0.45, 1.2),
      );
      const lap = mulInPlace(
        filt(whiteNoise(n, seed + 2), "bandpass", 1500, 0.8, 0, 64),
        gusts(n, seed + 3, 2.5, 0.0, 2.5),
      );
      return sum(n, [rmsTo(flow, 1), 1], [rmsTo(lap, 1), 0.25]);
    },
    6,
    0.8,
    0.4,
  );
}

export function emitterLake(seed: number): Float32Array {
  return noiseLoop(
    (n) => {
      const swell = mulInPlace(filt(brownNoise(n, seed), "lowpass", 550), gusts(n, seed + 1, 0.45, 0.1, 1.6));
      const slap = mulInPlace(
        filt(whiteNoise(n, seed + 2), "bandpass", 900, 1.2, 0, 64),
        gusts(n, seed + 3, 0.9, 0.0, 3),
      );
      return sum(n, [rmsTo(swell, 1), 1], [rmsTo(slap, 1), 0.3]);
    },
    8,
    0.7,
    0.5,
  );
}

/** Neon sign: a 100 Hz buzz with a sizzle and the odd flicker (the hum itself is an exact loop). */
export function emitterNeon(seed: number): Float32Array {
  const len = seconds(2);
  const x = seconds(0.2);
  const fizz = makeLoop(
    sum(
      len + x,
      [filt(whiteNoise(len + x, seed), "highpass", 3200, 0.7), 0.6],
      [filt(impulses(len + x, seed + 1, 18, 1.2), "bandpass", 2200, 2), 0.5],
    ),
    len,
    x,
  );
  rmsTo(fizz, 0.04);
  const buzz = new Float32Array(len);
  [100, 200, 300, 500].forEach((f, i) => {
    const t = loopTone(len, f, [], i * 0.9);
    for (let k = 0; k < len; k++) buzz[k]! += t[k]! * [0.1, 0.07, 0.05, 0.02][i]!;
  });
  const out = sum(len, [fizz, 1], [buzz, 1]);
  return pk(out, 0.7);
}

// ---------------------------------------------------------------- details

interface Chirp {
  t0: number;
  dur: number;
  f0: number;
  f1: number;
  amp?: number;
  vib?: [hz: number, depth: number];
  h2?: number;
  curve?: number;
}
function addChirp(buf: Float32Array, c: Chirp): void {
  const o = Math.round(c.t0 * SR);
  const m = seconds(c.dur);
  let ph = 0;
  const h2 = c.h2 ?? 0.25;
  for (let i = 0; i < m && o + i < buf.length; i++) {
    const u = i / m;
    const f =
      (c.f0 + (c.f1 - c.f0) * Math.pow(u, c.curve ?? 1)) *
      (1 + (c.vib ? c.vib[1] * Math.sin(TAU * c.vib[0] * (i / SR)) : 0));
    ph += (TAU * f) / SR;
    const e = Math.pow(Math.sin(Math.PI * u), 0.8) * (c.amp ?? 1);
    buf[o + i]! += (Math.sin(ph) + h2 * Math.sin(2 * ph)) * e;
  }
}

/** Sparrow-like "tweet tweet tweet": short falling syllables. */
export function birdTweet(seed: number): Float32Array {
  const r = rng(seed);
  const n = seconds(1.0);
  const out = new Float32Array(n);
  const base = 3600 + r() * 900;
  const count = 3 + Math.floor(r() * 3);
  for (let k = 0; k < count; k++)
    addChirp(out, {
      t0: 0.03 + k * (0.12 + r() * 0.03),
      dur: 0.07,
      f0: base * (1.1 - k * 0.02),
      f1: base * 0.78,
      amp: 1 - k * 0.08,
      curve: 0.8,
    });
  return finish(out, 0.8, 0.1, 400);
}

/** Warbler-like trill: a fast stream of rising chips. */
export function birdTrill(seed: number): Float32Array {
  const r = rng(seed);
  const n = seconds(1.0);
  const out = new Float32Array(n);
  const base = 3000 + r() * 800;
  const chips = 18 + Math.floor(r() * 8);
  for (let k = 0; k < chips; k++) {
    const u = k / chips;
    addChirp(out, {
      t0: 0.03 + k * 0.026,
      dur: 0.02,
      f0: base + u * 900,
      f1: base + 500 + u * 1100,
      amp: Math.sin(Math.PI * (0.15 + 0.85 * u)),
    });
  }
  return finish(out, 0.75, 0.1, 400);
}

/** Thrush-like whistled phrase: slow slides with vibrato. */
export function birdWhistle(seed: number): Float32Array {
  const r = rng(seed);
  const n = seconds(1.5);
  const out = new Float32Array(n);
  const base = 1800 + r() * 500;
  addChirp(out, { t0: 0.05, dur: 0.2, f0: base, f1: base * 1.5, vib: [38, 0.008], h2: 0.15 });
  addChirp(out, { t0: 0.35, dur: 0.26, f0: base * 1.55, f1: base * 1.05, vib: [42, 0.01], h2: 0.15 });
  addChirp(out, { t0: 0.72, dur: 0.16, f0: base * 1.1, f1: base * 1.6, vib: [38, 0.008], h2: 0.15 });
  addChirp(out, { t0: 0.95, dur: 0.3, f0: base * 1.7, f1: base * 0.95, vib: [44, 0.012], h2: 0.15, amp: 0.9 });
  return finish(out, 0.75, 0.15, 400);
}

/** A soft double "coo-coo" of a dove or cuckoo, low and round. */
export function birdCoo(seed: number): Float32Array {
  const r = rng(seed);
  const n = seconds(1.4);
  const out = new Float32Array(n);
  const base = 560 + r() * 120;
  for (let k = 0; k < 3; k++) {
    const t0 = 0.05 + k * 0.38;
    addChirp(out, {
      t0,
      dur: 0.26,
      f0: base * (k === 0 ? 1.12 : 1),
      f1: base * 0.88,
      h2: 0.5,
      amp: k === 2 ? 0.85 : 1,
      curve: 0.6,
    });
  }
  return finish(out, 0.7, 0.15, 150);
}

/** Excited chatter: irregular high chips. */
export function birdChatter(seed: number): Float32Array {
  const r = rng(seed);
  const n = seconds(1.2);
  const out = new Float32Array(n);
  let t = 0.03;
  while (t < 0.9) {
    const f = 3800 + r() * 2400;
    addChirp(out, { t0: t, dur: 0.02 + r() * 0.025, f0: f, f1: f * (0.85 + r() * 0.5), amp: 0.5 + r() * 0.5 });
    t += 0.035 + r() * 0.06;
  }
  return finish(out, 0.7, 0.1, 400);
}

/** Hawk-like cry: a rising then falling harsh scream with an echo. */
export function hawkCry(seed: number): Float32Array {
  const r = rng(seed);
  const n = seconds(2.2);
  const jitter = wander(n, seed + 1, 40);
  const dur = 1.1;
  const m = seconds(dur);
  const out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < m; i++) {
    const t = i / SR;
    const base =
      t < 0.25 ? 2000 + 1600 * Math.pow(t / 0.25, 0.7) : 3600 - 1900 * Math.pow((t - 0.25) / (dur - 0.25), 0.8);
    const f = base * (1 + 0.05 * (jitter[i]! - 0.5) + 0.012 * Math.sin(TAU * 31 * t));
    ph += (TAU * f) / SR;
    const e = Math.pow(Math.sin(Math.PI * Math.min(1, t / dur)), 0.6) * (t < 0.2 ? 1 : 0.9);
    out[i] = (Math.sin(ph) + 0.5 * Math.sin(2 * ph + 0.3) + 0.25 * Math.sin(3 * ph)) * e;
  }
  const rough = env(filt(whiteNoise(n, seed + 2), "bandpass", 3000, 0.8), (t) =>
    t < dur ? Math.sin((Math.PI * t) / dur) * 0.3 : 0,
  );
  void r;
  const dry = sum(n, [out, 1], [rough, 0.35]);
  return finish(reverb(dry, 0.45, 1.6, 4000), 0.75, 0.3, 300);
}

/** Gull: three descending, rasping "kyow" calls. */
export function gull(seed: number): Float32Array {
  const r = rng(seed);
  const n = seconds(1.5);
  const out = new Float32Array(n);
  const count = 3 + Math.floor(r() * 2);
  for (let k = 0; k < count; k++) {
    const t0 = 0.05 + k * (0.33 + r() * 0.05);
    const m = seconds(0.26);
    const o = Math.round(t0 * SR);
    let ph = 0;
    const top = 2500 + r() * 400;
    for (let i = 0; i < m && o + i < n; i++) {
      const u = i / m;
      const f = top * (1 - 0.4 * u) * (1 + 0.02 * Math.sin(TAU * 70 * (i / SR)));
      ph += (TAU * f) / SR;
      const am = 0.6 + 0.4 * Math.sin(TAU * 85 * (i / SR));
      out[o + i]! +=
        (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.3 * Math.sin(3 * ph)) *
        Math.pow(Math.sin(Math.PI * Math.pow(u, 0.7)), 0.7) *
        am *
        (1 - k * 0.1);
    }
  }
  return finish(out, 0.7, 0.15, 400);
}

/** A car horn far away: a dyad, band-limited; variant 1 is a double honk. */
export function distantHorn(seed: number): Float32Array {
  const r = rng(seed);
  const double = r() < 0.5;
  const n = seconds(1.4);
  const one = (dur: number): Float32Array => {
    const m = seconds(dur);
    const a = harmonics(m, () => 349.2, [1, 0.6, 0.45, 0.3, 0.2, 0.12]);
    const b = harmonics(m, () => 440.5, [1, 0.5, 0.35, 0.25, 0.15, 0.1]);
    const x = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      const t = i / SR;
      x[i] = (a[i]! + b[i]!) * Math.min(1, t / 0.015) * Math.min(1, (dur - t) / 0.05);
    }
    return filt(x, "lowpass", 1700, 0.7);
  };
  const dry = double ? sum(n, [one(0.22), 1], [one(0.4), 1, 0.3]) : sum(n, [one(0.6), 1]);
  return finish(reverb(dry, 0.5, 1.4, 2500), 0.7, 0.2, 80);
}

/** Emergency siren: a slow two-tone-free wail, long, with its own fade in and out. */
export function siren(seed: number): Float32Array {
  const n = seconds(6);
  const r = rng(seed);
  const period = 2.4 + r() * 0.6;
  const x = harmonics(
    n,
    (t) => 760 + 320 * (0.5 - 0.5 * Math.cos((TAU * t) / period)) * (1 + 0.0 * t) + 120 * Math.sin((TAU * t) / period),
    [1, 0.0, 0.35, 0.0, 0.18],
  );
  env(x, (t) => Math.min(1, t / 1.0) * Math.min(1, (6 - t) / 1.6));
  const lp = filt(x, "lowpass", 2400, 0.7);
  return finish(reverb(lp, 0.4, 1.6, 2500), 0.6, 0.4, 100);
}

// ---------------------------------------------------------------- alpine (Frostline Pass)

/** Alpine pass: slow deep wind gusts with a thin whistle at their peaks, a muffled snowfall hush and a low rumble. */
export function alpineBed(seed: number, ch: number): Float32Array {
  const s = seed + ch * 1013;
  return bedChannel(
    (n) => {
      const wind = mulInPlace(
        filt(
          pinkNoise(n, s),
          "bandpass",
          (t) => 300 + 180 * Math.sin(t * 0.29) + 90 * Math.sin(t * 0.83 + 2),
          0.55,
          0,
          128,
        ),
        gusts(n, s + 1, 0.12, 0.12, 1.5),
      );
      const howl = mulInPlace(
        filt(
          whiteNoise(n, s + 2),
          "bandpass",
          (t) => 820 + 210 * Math.sin(t * 0.47) + 90 * Math.sin(t * 1.3),
          11,
          0,
          128,
        ),
        gusts(n, s + 3, 0.15, 0.0, 3.2),
      );
      // snowfall: a soft, muffled hush plus the odd flake tick, both lowpassed
      const hush = mulInPlace(
        filt(filt(whiteNoise(n, s + 4), "lowpass", 2600, 0.6), "highpass", 900, 0.5),
        gusts(n, s + 5, 0.4, 0.6, 1),
      );
      const flakes = filt(filt(impulses(n, s + 6, 90, 2.5), "bandpass", 3200, 1.1), "lowpass", 3500);
      const low = filt(brownNoise(n, s + 7), "lowpass", 110);
      return sum(
        n,
        [rmsTo(wind, 1), 1],
        [rmsTo(howl, 1), 0.16],
        [rmsTo(hush, 1), 0.22],
        [rmsTo(flakes, 1), 0.05],
        [rmsTo(low, 1), 0.5],
      );
    },
    null,
    0.1,
  );
}

/** A glide with a rough, creaking amplitude: ice groaning under its own weight. */
function addCreak(
  buf: Float32Array,
  r: () => number,
  t0: number,
  dur: number,
  f0: number,
  f1: number,
  amp: number,
): void {
  const m = seconds(dur);
  const o = Math.round(t0 * SR);
  const rough = wander(m, Math.floor(r() * 1e9), 55);
  let ph = 0;
  for (let i = 0; i < m && o + i < buf.length; i++) {
    const u = i / m;
    const f = (f0 + (f1 - f0) * Math.pow(u, 0.7)) * (1 + 0.04 * Math.sin(TAU * 17 * (i / SR)));
    ph += (TAU * f) / SR;
    const e = Math.pow(Math.sin(Math.PI * u), 0.9) * (0.35 + 0.65 * rough[i]!);
    buf[o + i]! += (Math.sin(ph) + 0.45 * Math.sin(2 * ph + 0.4) + 0.2 * Math.sin(3 * ph)) * e * amp;
  }
}

/** Frozen lake emitter: wind skimming the ice with slow creaks and the odd deep boom (a loop, events crossfaded over the seam). */
export function emitterIce(seed: number): Float32Array {
  const r = rng(seed);
  return noiseLoop(
    (n) => {
      const skim = mulInPlace(filt(pinkNoise(n, seed), "bandpass", 700, 0.6, 0, 64), gusts(n, seed + 1, 0.3, 0.2, 1.4));
      const ev = new Float32Array(n);
      for (let t = 0.8; t < n / SR - 1.5; t += 1.5 + r() * 2.6) {
        if (r() < 0.22) {
          const m = seconds(1.4);
          const o = Math.round(t * SR);
          for (let i = 0; i < m && o + i < n; i++)
            ev[o + i]! += Math.sin(TAU * (58 - 18 * (i / m)) * (i / SR)) * Math.exp(-i / (m * 0.3)) * 0.9;
        } else {
          const f0 = 160 + r() * 520;
          addCreak(ev, r, t, 0.35 + r() * 0.8, f0, f0 * (0.35 + r() * 0.35), 0.5 + r() * 0.5);
        }
      }
      return sum(n, [rmsTo(skim, 1), 0.4], [rmsTo(ev, 1), 1]);
    },
    7.5,
    0.8,
    0.5,
  );
}

/** Far creaks from the frozen lake: two or three groaning glides, low-passed by distance, in open air. */
export function iceCreak(seed: number): Float32Array {
  const r = rng(seed);
  const n = seconds(3.2);
  const out = new Float32Array(n);
  const count = 2 + Math.floor(r() * 2);
  let t = 0.1;
  for (let k = 0; k < count; k++) {
    const f0 = 190 + r() * 420;
    addCreak(out, r, t, 0.5 + r() * 0.7, f0, f0 * (0.3 + r() * 0.3), 1 - k * 0.15);
    t += 0.5 + r() * 0.5;
  }
  const lp = filt(out, "lowpass", 1700, 0.7);
  return finish(reverb(lp, 0.45, 1.8, 2200), 0.65, 0.5, 80);
}

/** A deep boom rolling across the frozen lake: a falling sub tone, a dull crack and a rumble, with a long open tail. */
export function iceBoom(seed: number): Float32Array {
  const n = seconds(4.2);
  const sub = env(osc(n, expSweep(74, 31, 1.4)), attDecay(0.03, 0.7));
  const crack = env(filt(whiteNoise(n, seed), "lowpass", 700, 0.8), attDecay(0.002, 0.04));
  const rumble = env(filt(brownNoise(n, seed + 1), "lowpass", 180), attDecay(0.05, 0.9));
  const dry = sum(n, [sub, 0.9], [pk(crack, 1), 0.35], [pk(rumble, 1), 0.6]);
  return finish(reverb(dry, 0.5, 2.4, 1800), 0.7, 0.8, 22);
}

/** A raven-like call far off: two or three harsh, buzzy "kraa" with a falling pitch, rough amplitude and a long open tail (original voicing, not a recording). */
export function ravenCall(seed: number): Float32Array {
  const r = rng(seed);
  const n = seconds(2.6);
  const out = new Float32Array(n);
  const calls = 2 + Math.floor(r() * 2);
  const base = 480 + r() * 90;
  let t = 0.08;
  for (let k = 0; k < calls; k++) {
    const dur = 0.26 + r() * 0.1;
    const m = seconds(dur);
    const o = Math.round(t * SR);
    const jit = wander(m, seed + k * 31, 30);
    const x = harmonics(
      m,
      (tt) => base * (1.12 - 0.3 * (tt / dur)) * (1 + 0.03 * (jit[Math.min(m - 1, Math.floor(tt * SR))]! - 0.5)),
      [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.42, 0.34, 0.27, 0.2],
    );
    for (let i = 0; i < m && o + i < n; i++) {
      const u = i / m;
      const am = 0.55 + 0.45 * Math.sin(TAU * 68 * (i / SR));
      out[o + i]! += x[i]! * am * Math.min(1, u / 0.06) * Math.pow(1 - u, 0.5);
    }
    t += dur + 0.14 + r() * 0.1;
  }
  const voiced = filt(filt(out, "peak", 1100, 1.2, 7), "lowpass", 2600, 0.7);
  return finish(reverb(voiced, 0.5, 2.0, 2500), 0.7, 0.5, 200);
}

/** Snow sliding off a branch: a soft "fwump", a hiss of falling powder, a few small lumps landing. */
export function snowSlide(seed: number): Float32Array {
  const r = rng(seed);
  const dur = 2.6;
  const n = seconds(dur);
  const fwump = env(filt(pinkNoise(n, seed), "lowpass", 520, 0.7), (t) => Math.min(1, t / 0.25) * Math.exp(-t * 1.7));
  const powder = env(filt(filt(whiteNoise(n, seed + 1), "bandpass", 3500, 0.5), "lowpass", 5000), (t) =>
    t > 0.1 ? Math.min(1, (t - 0.1) / 0.3) * Math.exp(-(t - 0.1) * 2.2) : 0,
  );
  const grains = env(
    filt(
      impulses(n, seed + 2, (t) => 400 * Math.exp(-t * 1.4), 2),
      "bandpass",
      2000,
      0.8,
    ),
    (t) => (t > 0.15 ? 1 : 0),
  );
  const lumps = new Float32Array(n);
  for (let k = 0; k < 3; k++) {
    const t0 = 0.8 + k * 0.28 + r() * 0.2;
    const m = seconds(0.14);
    const o = Math.round(t0 * SR);
    for (let i = 0; i < m && o + i < n; i++)
      lumps[o + i]! += Math.sin(TAU * (90 - 25 * (i / m)) * (i / SR)) * Math.exp(-i / (m * 0.3)) * (0.5 + 0.5 * r());
  }
  const mix = sum(n, [pk(fwump, 1), 0.8], [pk(powder, 1), 0.35], [pk(grains, 1), 0.3], [lumps, 0.5]);
  env(mix, (t) => Math.min(1, (dur - t) / 0.6));
  return finish(mix, 0.7, 0.5, 40);
}
