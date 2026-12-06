// Ram plate maths (pure): when does a crash count as a ram, and how is its damage split. DOM- and Babylon-free.
import { TUNING } from "../config/tuning";
import { itemMeta, shieldCovers } from "./loadout";
import type { Loadout } from "./loadout";

/** Splits `hp` of crash damage: `moved` goes to the other car, `keep` stays with the rammer. */
export function ramSplit(hp: number, share: number = TUNING.weapons.ram.damageShare): { keep: number; moved: number } {
  const moved = Math.max(0, hp) * Math.min(1, Math.max(0, share));
  return { keep: Math.max(0, hp) - moved, moved };
}

/**
 * Is a crash a ram? A live front shield must be mounted, the crash must be a car-to-car contact (not a wall or the
 * ground) from outside the below-cone, and its angle (car frame, 0 = front) inside the plate's sector.
 */
export function isRam(l: Loadout, fromAngleDeg: number, below: boolean, againstCar: boolean): boolean {
  const f = l.front;
  if (f === null || f.hp <= 0 || below || !againstCar) return false;
  const sh = itemMeta(f.id).shield;
  if (!sh) return false;
  return shieldCovers({ slot: "front", hp: f.hp, sectorDeg: sh.sectorDeg }, fromAngleDeg);
}
