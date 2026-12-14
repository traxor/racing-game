// Rain recipes (docs/PLAN-v31-maps.md WP5): the rain on the world, the drumming on the roof and the hiss of tyres on a wet road.
// Mono, pure and deterministic like the other recipes; loops are noise-based (seamless). Runtime gains follow the rain intensity
// (bed, roof drumming) and the road wetness times the car's speed (tyre hiss).
import { brownNoise, filt, impulses, noiseLoop, pinkNoise, pk, sum, wander, whiteNoise } from "./kit";

/** Rain on the world: a broad hiss of countless drops (high-passed pink noise), a soft pattering of nearer ones and a low wash. */
export function rainBed(seed: number): Float32Array {
  return noiseLoop(
    (n) => {
      const swell = wander(n, seed + 1, 0.6);
      const hiss = filt(whiteNoise(n, seed), "bandpass", 6200, 0.35);
      const body = filt(pinkNoise(n, seed + 2), "bandpass", 2400, 0.5);
      const patter = filt(impulses(n, seed + 3, 420, 2), "bandpass", 3400, 0.9);
      const wash = filt(brownNoise(n, seed + 4), "lowpass", 380);
      const out = sum(n, [pk(hiss, 1), 0.7], [pk(body, 1), 0.55], [pk(patter, 1), 0.4], [pk(wash, 1), 0.18]);
      for (let i = 0; i < n; i++) out[i]! *= 0.8 + 0.2 * swell[i]!;
      return out;
    },
    5,
    0.8,
    0.4,
  );
}

/** Cockpit drumming: rain on a roof, a dense patter of dull taps (low-mid band) with the odd heavy drop. The roof is louder than the
 *  world outside at a standstill and is swept away by the wind at speed (the runtime scales it down). */
export function rainRoof(seed: number): Float32Array {
  return noiseLoop(
    (n) => {
      const taps = filt(impulses(n, seed, 520, 1.6), "bandpass", 1500, 1.1);
      const heavy = filt(impulses(n, seed + 1, 38, 0.8), "bandpass", 700, 1.4);
      const thud = filt(brownNoise(n, seed + 2), "lowpass", 220);
      const sheen = filt(pinkNoise(n, seed + 3), "bandpass", 3000, 0.6);
      return sum(n, [pk(taps, 1), 0.8], [pk(heavy, 1), 0.55], [pk(thud, 1), 0.15], [pk(sheen, 1), 0.2]);
    },
    4,
    0.8,
    0.35,
  );
}

/** Tyres on a wet road: a wet, sizzling hiss (water thrown from the tread) with a faint slosh. Runtime: gain by wetness x speed, pitch by speed. */
export function wetHiss(seed: number): Float32Array {
  return noiseLoop(
    (n) => {
      const surge = wander(n, seed + 1, 2.2);
      const sizzle = filt(whiteNoise(n, seed), "bandpass", (t) => 4300 + 500 * Math.sin(t * 1.9), 0.5);
      for (let i = 0; i < n; i++) sizzle[i]! *= 0.65 + 0.35 * surge[i]!;
      const slosh = filt(pinkNoise(n, seed + 2), "bandpass", 900, 0.8);
      const low = filt(brownNoise(n, seed + 3), "lowpass", 180);
      return sum(n, [pk(sizzle, 1), 1], [pk(slosh, 1), 0.3], [pk(low, 1), 0.1]);
    },
    3,
    0.8,
    0.3,
  );
}
