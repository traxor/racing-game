// Lock queries as pure functions, shared by the weapons (what they really lock) and the bots (what they believe they
// can lock), so both always agree. DOM-free, no allocation.
import { TUNING } from "../config/tuning";
import type { Veil } from "./concealment";

/** The part of a car the lock query reads (`y` is read only for the smoke query). */
export interface LockCar {
  readonly position: { readonly x: number; readonly y?: number; readonly z: number };
  readonly forward: { readonly x: number; readonly z: number };
  /** Spawn-protected (v28): a protected car is never picked as a new lock / aim target. */
  readonly isProtected?: boolean;
  /** A wreck (the car is out until it respawns): never a lock target, like the harpoon and the gatling treat it. Parked dummies are not wrecks. */
  readonly wrecked?: boolean;
}

/** Smoke (weapons/concealment.ts): is `car` hidden from `owner`, so it cannot be locked? The same query bots and missiles use. */
export function lockHidden<C extends LockCar>(veil: Veil | null | undefined, owner: C, car: C): boolean {
  return (
    !!veil &&
    veil.hides(
      owner.position.x,
      owner.position.y ?? 0,
      owner.position.z,
      car.position.x,
      car.position.y ?? 0,
      car.position.z,
    )
  );
}

/**
 * The nearest car other than `owner` (not a wreck, not spawn-protected) within `range` metres (planar) and `coneDeg` degrees (half-angle) of the owner's
 * nose (`cone` "front") or tail (`cone` "rear"), or null.
 */
export function lockTarget<C extends LockCar>(
  owner: C,
  cars: readonly C[],
  cone: "front" | "rear",
  range: number,
  coneDeg: number,
  veil?: Veil | null,
  skip?: (c: C) => boolean,
): C | null {
  const cosCone = Math.cos((coneDeg * Math.PI) / 180);
  const sign = cone === "front" ? 1 : -1;
  const fx = owner.forward.x * sign;
  const fz = owner.forward.z * sign;
  const fl = Math.hypot(fx, fz) || 1;
  let best: C | null = null;
  let bestD = Infinity;
  for (const car of cars) {
    if (car === owner || car.isProtected || car.wrecked) continue;
    const dx = car.position.x - owner.position.x;
    const dz = car.position.z - owner.position.z;
    const d = Math.hypot(dx, dz);
    if (d > range || d < 1e-3) continue;
    if ((dx * fx + dz * fz) / (d * fl) < cosCone) continue;
    if (veil && lockHidden(veil, owner, car)) continue;
    if (skip && skip(car)) continue;
    if (d < bestD) {
      bestD = d;
      best = car;
    }
  }
  return best;
}

/**
 * The Grapple's harpoon lock (v23): the nearest car in the cone `TUNING.weapons.grapple.harpoon` (range, half angle) ahead of
 * the owner that is not a wreck and not hidden in smoke. Parked dummies ARE valid (the test targets). The item and the bots use it.
 */
export function harpoonLockTarget<C extends LockCar>(owner: C, cars: readonly C[], veil?: Veil | null): C | null {
  const H = TUNING.weapons.grapple.harpoon;
  return lockTarget(owner, cars, "front", H.rangeM, H.coneDeg, veil);
}

/** The Seeker's forward lock: `TUNING.missile.lockRange` / `lockConeDeg` ahead of the owner. */
export function missileLockTarget<C extends LockCar>(owner: C, cars: readonly C[], veil?: Veil | null): C | null {
  const T = TUNING.missile;
  return lockTarget(owner, cars, "front", T.lockRange, T.lockConeDeg, veil);
}

/** The rear lock (a missile fired with Look back held): `TUNING.weapons.rearLock` behind the owner. */
export function rearLockTarget<C extends LockCar>(owner: C, cars: readonly C[], veil?: Veil | null): C | null {
  const T = TUNING.weapons.rearLock;
  return lockTarget(owner, cars, "rear", T.range, T.coneDeg, veil);
}

/**
 * Up to `max` distinct cars other than `owner` inside the cone (same test as lockTarget), nearest first. Allocates the
 * result array (a launch, not a per-tick query); ties keep the order of `cars`.
 */
export function multiLock<C extends LockCar>(
  owner: C,
  cars: readonly C[],
  cone: "front" | "rear",
  range: number,
  coneDeg: number,
  max: number,
  veil?: Veil | null,
): C[] {
  const cosCone = Math.cos((coneDeg * Math.PI) / 180);
  const sign = cone === "front" ? 1 : -1;
  const fx = owner.forward.x * sign;
  const fz = owner.forward.z * sign;
  const fl = Math.hypot(fx, fz) || 1;
  const found: { car: C; d: number }[] = [];
  for (const car of cars) {
    if (car === owner || car.isProtected || car.wrecked) continue;
    const dx = car.position.x - owner.position.x;
    const dz = car.position.z - owner.position.z;
    const d = Math.hypot(dx, dz);
    if (d > range || d < 1e-3) continue;
    if ((dx * fx + dz * fz) / (d * fl) < cosCone) continue;
    if (veil && lockHidden(veil, owner, car)) continue;
    found.push({ car, d });
  }
  found.sort((a, b) => a.d - b.d); // stable: equal distances keep the order of `cars`
  return found.slice(0, Math.max(0, max)).map((f) => f.car);
}

/** The Hornet swarm's lock: up to `TUNING.weapons.hornet.maxTargets` cars in its cone, ahead or (Look back) behind. */
export function hornetLockTargets<C extends LockCar>(
  owner: C,
  cars: readonly C[],
  cone: "front" | "rear",
  veil?: Veil | null,
): C[] {
  const H = TUNING.weapons.hornet;
  return multiLock(
    owner,
    cars,
    cone,
    cone === "front" ? H.lockRange : TUNING.weapons.rearLock.range,
    cone === "front" ? H.lockConeDeg : TUNING.weapons.rearLock.coneDeg,
    H.maxTargets,
    veil,
  );
}

/** Rocket i of `count` goes to `targets[i % targets.length]` (round robin, so 6 rockets over 3 cars are 2 each); with no targets every slot is null (they fly straight). */
export function roundRobin<T>(targets: readonly T[], count: number): (T | null)[] {
  const out: (T | null)[] = [];
  for (let i = 0; i < count; i++) out.push(targets.length > 0 ? targets[i % targets.length]! : null);
  return out;
}

/** Line-of-sight query between the owner and a candidate (true = clear). Injected: the weapon uses a physics ray, the bots the same one through the world view. */
export type LosFn<C> = (owner: C, target: C) => boolean;

/**
 * The gatling's aim: the nearest car other than `owner` inside the cone (same test as lockTarget) that `los` says is
 * visible. Candidates are tried nearest first, so a blocked car falls through to the next one. `skip` rejects cars
 * outright (wrecks). No allocation: repeated minimum selection over `cars` (a handful of entries).
 */
export function gatlingTarget<C extends LockCar>(
  owner: C,
  cars: readonly C[],
  cone: "front" | "rear",
  range: number,
  coneDeg: number,
  los?: LosFn<C>,
  skip?: (c: C) => boolean,
): C | null {
  const cosCone = Math.cos((coneDeg * Math.PI) / 180);
  const sign = cone === "front" ? 1 : -1;
  const fx = owner.forward.x * sign;
  const fz = owner.forward.z * sign;
  const fl = Math.hypot(fx, fz) || 1;
  let floor = -1; // distance of the last rejected candidate: the next pick is strictly farther (ties: next index)
  let floorIdx = -1;
  for (let guard = 0; guard < cars.length; guard++) {
    let best: C | null = null;
    let bestD = Infinity;
    let bestI = -1;
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i]!;
      if (car === owner || car.isProtected || car.wrecked || (skip && skip(car))) continue;
      const dx = car.position.x - owner.position.x;
      const dz = car.position.z - owner.position.z;
      const d = Math.hypot(dx, dz);
      if (d > range || d < 1e-3) continue;
      if ((dx * fx + dz * fz) / (d * fl) < cosCone) continue;
      if (d < floor || (d === floor && i <= floorIdx)) continue;
      if (d < bestD) {
        bestD = d;
        best = car;
        bestI = i;
      }
    }
    if (best === null) return null;
    if (!los || los(owner, best)) return best;
    floor = bestD;
    floorIdx = bestI;
  }
  return null;
}
