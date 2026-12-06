// ItemTypes: the item roster and the weighted random roll (by race position).
import type { GameContext, ItemId } from "../types";
import type { Car } from "../vehicle/Car";
import { HomingMissile } from "../weapons/HomingMissile";

export interface ItemDef {
  id: ItemId;
  name: string;
  /** CSS colour, for the HUD. */
  color: string;
  weight(racePosition: number, totalCars: number): number;
  use(ctx: GameContext, owner: Car): void;
}

export const ITEMS: Record<ItemId, ItemDef> = {
  missile: {
    id: "missile",
    name: "Missile",
    color: "#ff6a2b",
    weight: () => 1,
    use(ctx, owner) {
      ctx.spawnWeapon(new HomingMissile(ctx, owner, HomingMissile.pickTarget(ctx, owner)));
    },
  },
};

export function rollItem(ctx: GameContext, car: Car): ItemId {
  const pos = ctx.racePosition(car);
  let total = 0; // racers only: parked dummies take no race position
  for (const c of ctx.cars) if (c.role === "racer") total++;
  const defs = Object.values(ITEMS);
  const weights = defs.map((d) => Math.max(0, d.weight(pos, total)));
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return defs[0]!.id;
  let r = ctx.rng() * sum;
  for (let i = 0; i < defs.length; i++) {
    r -= weights[i]!;
    if (r < 0) return defs[i]!.id;
  }
  return defs[defs.length - 1]!.id;
}

export function useHeldItem(ctx: GameContext, car: Car): boolean {
  const id = car.heldItem;
  if (id === null) return false;
  car.heldItem = null;
  ITEMS[id].use(ctx, car);
  return true;
}
