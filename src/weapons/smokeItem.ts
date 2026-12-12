// Smoke item (v23): rear mount, Secondary fire, tap = a burst cloud behind the car, hold = a trail of small puffs.
// One mount holds fuel like the Boost (`charges` in 0.1 s units; a pickup is 30 = 2 bursts or 3 s of trail).
//   * The press drops the burst at once (the router's rising edge) and takes `burstFuel` of the fuel (or what is left).
//   * Holding on for `holdDelayS` more starts the trail: puffs every `puffEveryS`, burning `trailFuelPerS`. So a tap is a
//     burst, a hold is a burst followed by a trail. Releasing keeps the rest of the fuel; at 0 the slot clears.
//   * Hold state lives in the mounted item's spare fields (plain data, nothing new on CarState): `heat` = seconds held,
//     `hp` = "the button was down this tick" (the item's tick clears it, so a release that was missed, e.g. while wrecked,
//     still ends the hold on the next tick).
// While a client predicts its own car (`ctx.predicting`) the press and the hold only burn the fuel (car-local), exactly as the Boost
// does, so the fuel agrees with the server's every tick (it is part of the car state the prediction compares). The clouds
// themselves are the server's (the `smoke` snapshot list and event); the press only asks for an instant presentation
// (`ctx.notePredictedPress`), which the server's volume then takes over (RaceSession.predictSmoke / syncSmokeList). Trail puffs are not predicted.
import { TUNING } from "../config/tuning";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import type { MountedItem } from "./loadout";

function clearIfEmpty(owner: Car, item: MountedItem): void {
  if (item.charges <= 1e-6) {
    item.charges = 0;
    if (owner.loadout.rear === item) owner.loadout.rear = null;
  }
}

/** The button went down: a burst now, the hold timer restarts. Returns false (the fuel is spent here, not by the router). */
export function pressSmoke(ctx: GameContext, owner: Car, item: MountedItem): boolean {
  const S = TUNING.weapons.smoke;
  item.heat = 0;
  item.hp = 1;
  if (item.charges <= 0) return false;
  item.charges = Math.max(0, item.charges - S.burstFuel);
  if (!ctx.predicting) ctx.dropSmoke(owner, false);
  else ctx.notePredictedPress?.(owner, "smoke", "back"); // the cloud shows at once; the server's volume takes it over
  clearIfEmpty(owner, item);
  return false;
}

/** One tick of the button staying down: after the hold delay burn fuel and drop a puff every `puffEveryS`. */
export function holdSmoke(ctx: GameContext, owner: Car, item: MountedItem, dt: number): void {
  const S = TUNING.weapons.smoke;
  item.hp = 1;
  const before = item.heat;
  item.heat += dt;
  if (item.heat < S.holdDelayS || item.charges <= 0) return;
  item.charges = Math.max(0, item.charges - dt * S.trailFuelPerS);
  const n0 = before < S.holdDelayS ? -1 : Math.floor((before - S.holdDelayS) / S.puffEveryS);
  const n1 = Math.floor((item.heat - S.holdDelayS) / S.puffEveryS);
  if (n1 > n0 && !ctx.predicting) ctx.dropSmoke(owner, true);
  clearIfEmpty(owner, item);
}

/** Every racing tick: no press / hold this tick = the hold is over (also heals a release that was never seen). */
export function tickSmoke(item: MountedItem): void {
  if (item.hp > 0) item.hp = 0;
  else item.heat = 0;
}

/** Is the car laying a trail right now (the presentation emits puffs from the rear)? */
export function smokeTrailing(car: Car): boolean {
  const it = car.loadout.rear;
  return (
    it !== null && it.id === "smoke" && it.charges > 0 && it.heat >= TUNING.weapons.smoke.holdDelayS && !car.wrecked
  );
}
