// The missile's lock query as a pure function, shared by HomingMissile (what it really locks) and the bots (what they
// believe they can lock), so both always agree. DOM-free, no allocation.
import { TUNING } from "../config/tuning";

/** The part of a car the lock query reads. */
export interface LockCar {
  readonly position: { readonly x: number; readonly z: number };
  readonly forward: { readonly x: number; readonly z: number };
}

/** The nearest car other than `owner` inside `TUNING.missile.lockRange` and the lock cone ahead of the owner, or null. */
export function missileLockTarget<C extends LockCar>(owner: C, cars: readonly C[]): C | null {
  const T = TUNING.missile;
  const cosCone = Math.cos((T.lockConeDeg * Math.PI) / 180);
  const fx = owner.forward.x;
  const fz = owner.forward.z;
  const fl = Math.hypot(fx, fz) || 1;
  let best: C | null = null;
  let bestD = Infinity;
  for (const car of cars) {
    if (car === owner) continue;
    const dx = car.position.x - owner.position.x;
    const dz = car.position.z - owner.position.z;
    const d = Math.hypot(dx, dz);
    if (d > T.lockRange || d < 1e-3) continue;
    if ((dx * fx + dz * fz) / (d * fl) < cosCone) continue;
    if (d < bestD) {
      bestD = d;
      best = car;
    }
  }
  return best;
}
