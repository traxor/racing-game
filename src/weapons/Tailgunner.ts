// The Tail-gunner item: a homing missile that always launches backward at the rear lock (Look back changes nothing).
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { HomingMissile, tailgunnerVariant } from "./HomingMissile";

export function pressTailgunner(ctx: GameContext, owner: Car): boolean {
  ctx.spawnWeapon(
    new HomingMissile(ctx, owner, HomingMissile.pickTarget(ctx, owner, "back"), "back", tailgunnerVariant()),
  );
  return true;
}
