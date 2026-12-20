// Which racers a clip shows (v38): the victim, the killer and the nearest others to the victim at the impact. Pure.
import { CAR_FLOATS, CF } from "./frameRing";
import type { FrameRing } from "./frameRing";

/**
 * `ring`'s newest frame decides who is near. `racers` = racer count (dummies and anyone above it are never in a clip),
 * `max` = clip size. Always starts with the victim, then the killer (when credited and a racer).
 */
export function pickClipCars(ring: FrameRing, victim: number, killer: number, racers: number, max: number): number[] {
  const out = [victim];
  if (killer >= 0 && killer !== victim && killer < racers) out.push(killer);
  if (ring.size === 0) return out;
  const f = ring.indexOf(ring.size - 1);
  const n = ring.carCount[f]!;
  let vx = NaN;
  let vz = NaN;
  const base = f * ring.carSlots * CAR_FLOATS;
  for (let s = 0; s < n; s++) {
    const o = base + s * CAR_FLOATS;
    if (ring.cars[o + CF.car] === victim) {
      vx = ring.cars[o + CF.px]!;
      vz = ring.cars[o + CF.pz]!;
    }
  }
  if (Number.isNaN(vx)) return out;
  const near: { id: number; d: number }[] = [];
  for (let s = 0; s < n; s++) {
    const o = base + s * CAR_FLOATS;
    const id = ring.cars[o + CF.car]!;
    if (id >= racers || out.includes(id)) continue;
    near.push({ id, d: Math.hypot(ring.cars[o + CF.px]! - vx, ring.cars[o + CF.pz]! - vz) });
  }
  near.sort((a, b) => a.d - b.d);
  for (const e of near) {
    if (out.length >= max) break;
    out.push(e.id);
  }
  return out;
}
