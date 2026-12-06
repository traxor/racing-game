// The Hornet item: one press releases the whole swarm (a ripple over about half a second, see HornetSwarm).
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { HornetSwarm } from "./HornetSwarm";

export function pressHornet(ctx: GameContext, owner: Car, aim: "front" | "back"): boolean {
  ctx.spawnWeapon(HornetSwarm.launch(ctx, owner, aim));
  return true;
}
