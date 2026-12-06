// The Dart rockets item: each press fires one unguided dart along the nose (backward with Look back); the cooldown
// spaces the shots.
import { TUNING } from "../config/tuning";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { DartRocket } from "./DartRocket";
import type { MountedItem } from "./loadout";

export function pressDarts(ctx: GameContext, owner: Car, item: MountedItem, aim: "front" | "back"): boolean {
  ctx.spawnWeapon(new DartRocket(ctx, owner, aim));
  item.cooldown = TUNING.weapons.darts.cooldown;
  return true;
}
