// The Skyhammer item (v26, docs/PLAN-v26-skyhammer.md): the press rules. The target is the best-placed other racer still
// racing, picked at launch; no target or a shooter under cover keeps the charge. The flight is SkyMissile.ts.
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { carCovered } from "./cover";
import { SkyMissile } from "./SkyMissile";

/** Why a press does nothing: the HUD shows "NO TARGET" / "NO SKY" (WP2). */
export type SkyRefusal = "noTarget" | "covered";

export type SkySolution = { ok: true; target: Car } | { ok: false; reason: SkyRefusal };

/**
 * The best-placed racer other than `owner` that is still racing: a racer (no parked dummy), not finished or retired
 * (`active`), not wrecked and not spawn-protected (v28). `position` is the 1-based race position; of racers who share one (level in an
 * arena) the nearest to `owner`. null = nobody (a solo race, everyone else done).
 */
export function pickSkyTarget(
  cars: readonly Car[],
  owner: Car,
  position: (car: Car) => number,
  active: (car: Car) => boolean,
): Car | null {
  let best: Car | null = null;
  let bestPos = Infinity;
  let bestD = Infinity;
  for (const c of cars) {
    if (c === owner || c.role !== "racer" || c.hp.wrecked || c.isProtected || !active(c)) continue;
    const p = position(c);
    const d = Math.hypot(c.position.x - owner.position.x, c.position.z - owner.position.z);
    if (p < bestPos || (p === bestPos && d < bestD)) {
      bestPos = p;
      bestD = d;
      best = c;
    }
  }
  return best;
}

/** What a press would do now: the target, or the refusal. Read-only (the HUD and the bots call it too). */
export function skyhammerSolution(ctx: GameContext, owner: Car): SkySolution {
  const target = pickSkyTarget(
    ctx.cars,
    owner,
    (c) => ctx.racePosition(c),
    (c) => ctx.racerActive(c),
  );
  if (!target) return { ok: false, reason: "noTarget" };
  if (carCovered(ctx, owner)) return { ok: false, reason: "covered" };
  return { ok: true, target };
}

/** The press: launches at the solution's target and returns true (the charge is used); a refusal returns false (the charge stays). */
export function pressSkyhammer(ctx: GameContext, owner: Car): boolean {
  const sol = skyhammerSolution(ctx, owner);
  if (!sol.ok) return false;
  ctx.spawnWeapon(new SkyMissile(ctx, owner, sol.target));
  if (!ctx.predicting) ctx.skyhammerLaunched?.(); // the server's launch counts, not a client's predicted press
  return true;
}
