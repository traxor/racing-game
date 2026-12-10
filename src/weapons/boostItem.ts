// Boost item: rear mount, hold Secondary to burn fuel, release to save the rest. Pure data + the vehicle's own boost
// (the pad's force and speed cap, engine damage as today): while the button is held and there is fuel the car keeps
// `boostTimeLeft` at the full-force level, the fuel goes down by dt. Charges are fuel in 0.1 s units (a float: it
// burns per tick; the wire carries it rounded up, see net/protocol.ts encodeLoadout).
import { TUNING } from "../config/tuning";
import type { Car } from "../vehicle/Car";
import type { MountedItem } from "./loadout";

/** Fuel units per second of burn. */
export const FUEL_PER_S = 10;

/** Seconds of boost the car keeps while burning: the vehicle's full-force plateau (the fade is boostTimeLeft / fadeTime). */
function plateauS(owner: Car): number {
  return owner.spec.boostFadeTime;
}

/** One tick of burning: keep the car boosting and use `dt` of fuel. Returns false when there was no fuel to burn. */
export function burnBoost(owner: Car, item: MountedItem, dt: number): boolean {
  if (item.charges <= 0) return false;
  owner.vehicle.boostTimeLeft = Math.max(owner.vehicle.boostTimeLeft, plateauS(owner));
  item.charges = Math.max(0, item.charges - dt * FUEL_PER_S);
  if (item.charges <= 1e-6) {
    item.charges = 0;
    if (owner.loadout.rear === item) owner.loadout.rear = null; // empty: the slot clears, the boost fades out
  }
  return true;
}

/** The button went up: the boost does not run on for the whole fade, only for `holdTail` (a pad boost is left alone). */
export function releaseBoost(owner: Car): void {
  const v = owner.vehicle;
  if (v.boostTimeLeft <= plateauS(owner) + 1e-6)
    v.boostTimeLeft = Math.min(v.boostTimeLeft, TUNING.weapons.boost.holdTail);
}
