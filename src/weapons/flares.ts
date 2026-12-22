// Flares: the countermeasure item and the incoming-missile queries. The queries are pure over a list of weapons (duck-typed
// on the homing ones, so unit checks can fake them); DOM-free.
import { TUNING } from "../config/tuning";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import type { MountedItem } from "./loadout";
import type { Weapon } from "./Weapon";

/** What the flares and the warning need of a homing projectile (HomingMissile has it). */
export interface HomingLike {
  readonly done: boolean;
  readonly targetCar: object | null;
  clearTarget(): void;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
}

export function isHoming(w: Weapon): w is Weapon & HomingLike {
  return typeof (w as Partial<HomingLike>).clearTarget === "function";
}

/** The homing projectiles in flight whose lock is on `car` (Seeker, Tail-gunner, Hornets). Per-frame callers pass a reused `out` (cleared first). */
export function homingOn(
  weapons: readonly Weapon[],
  car: object,
  out: (Weapon & HomingLike)[] = [],
): (Weapon & HomingLike)[] {
  out.length = 0;
  for (const w of weapons) if (isHoming(w) && !w.done && w.targetCar === car) out.push(w);
  return out;
}

/** A launcher with rockets still to come (HornetSwarm): it drops `car` from their targets. */
function holdsLocks(w: Weapon): w is Weapon & { dropTarget(car: object): void } {
  return typeof (w as { dropTarget?: unknown }).dropTarget === "function";
}

/**
 * Flares: every homing projectile aimed at `car` loses its lock, and a Hornet ripple in progress forgets it. Returns how many
 * projectiles did. Projectiles on other cars are untouched.
 */
export function breakLocks(weapons: readonly Weapon[], car: object): number {
  const hit = homingOn(weapons, car);
  for (const w of hit) w.clearTarget();
  for (const w of weapons) if (!w.done && holdsLocks(w)) w.dropTarget(car);
  return hit.length;
}

/** Where a threat at (x, z) is, seen from a car at (px, pz) facing (fx, fz): "front", "left", "right" or "rear". */
export function incomingSide(
  px: number,
  pz: number,
  fx: number,
  fz: number,
  x: number,
  z: number,
): "front" | "left" | "right" | "rear" {
  const dx = x - px;
  const dz = z - pz;
  const fl = Math.hypot(fx, fz) || 1;
  const along = (dx * fx + dz * fz) / fl;
  const across = (dx * fz - dz * fx) / fl; // + = to the car's right (heading +Z, right +X)
  const a = Math.atan2(across, along); // 0 = ahead, +90 degrees = right
  const deg = Math.abs(a) * (180 / Math.PI);
  if (deg < 45) return "front";
  if (deg > 135) return "rear";
  return a > 0 ? "right" : "left";
}

/** The Flares item's press: break the lock of everything homing on the owner and throw the burst behind it. */
export function pressFlares(ctx: GameContext, owner: Car, item: MountedItem): boolean {
  breakLocks(ctx.liveWeapons, owner);
  item.cooldown = TUNING.weapons.flares.cooldown;
  ctx.flareAt(owner);
  return true;
}
