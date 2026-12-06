// Lock queries as pure functions, shared by the weapons (what they really lock) and the bots (what they believe they
// can lock), so both always agree. DOM-free, no allocation.
import { TUNING } from "../config/tuning";

/** The part of a car the lock query reads. */
export interface LockCar {
  readonly position: { readonly x: number; readonly z: number };
  readonly forward: { readonly x: number; readonly z: number };
}

/**
 * The nearest car other than `owner` within `range` metres (planar) and `coneDeg` degrees (half-angle) of the owner's
 * nose (`cone` "front") or tail (`cone` "rear"), or null.
 */
export function lockTarget<C extends LockCar>(
  owner: C,
  cars: readonly C[],
  cone: "front" | "rear",
  range: number,
  coneDeg: number,
): C | null {
  const cosCone = Math.cos((coneDeg * Math.PI) / 180);
  const sign = cone === "front" ? 1 : -1;
  const fx = owner.forward.x * sign;
  const fz = owner.forward.z * sign;
  const fl = Math.hypot(fx, fz) || 1;
  let best: C | null = null;
  let bestD = Infinity;
  for (const car of cars) {
    if (car === owner) continue;
    const dx = car.position.x - owner.position.x;
    const dz = car.position.z - owner.position.z;
    const d = Math.hypot(dx, dz);
    if (d > range || d < 1e-3) continue;
    if ((dx * fx + dz * fz) / (d * fl) < cosCone) continue;
    if (d < bestD) {
      bestD = d;
      best = car;
    }
  }
  return best;
}

/** The Seeker's forward lock: `TUNING.missile.lockRange` / `lockConeDeg` ahead of the owner. */
export function missileLockTarget<C extends LockCar>(owner: C, cars: readonly C[]): C | null {
  const T = TUNING.missile;
  return lockTarget(owner, cars, "front", T.lockRange, T.lockConeDeg);
}

/** The rear lock (a missile fired with Look back held): `TUNING.weapons.rearLock` behind the owner. */
export function rearLockTarget<C extends LockCar>(owner: C, cars: readonly C[]): C | null {
  const T = TUNING.weapons.rearLock;
  return lockTarget(owner, cars, "rear", T.range, T.coneDeg);
}
