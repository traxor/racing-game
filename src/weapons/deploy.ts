// Rear deployables: where a drop lands and the mine's blast. The items themselves are data (pickups/ItemTypes.ts); the
// hazards live in race/GroundHazards.ts (oil, spikes, mine) and weapons/Barrier.ts (the physics block).
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import type { DeployKind, GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { slideDropOut } from "../track/jumps";
import { detonate } from "./blast";
import type { BlastSpec } from "./blast";

const dropSlide = { x: 0, z: 0 };

/** Metres behind the rear mount at which each deployable lands (TUNING.weapons.<kind>.dropBackM; oil: dropBackM too). */
export function dropBackOf(kind: DeployKind): number {
  const W = TUNING.weapons;
  return kind === "oil"
    ? W.oil.dropBackM
    : kind === "spikes"
      ? W.spikes.dropBackM
      : kind === "barrier"
        ? W.barrier.dropBackM
        : W.mine.dropBackM;
}

/**
 * The spot a deployable of `kind` lands on: `dropBackM` behind the owner's rear mount along its (flat) heading, on the
 * ground there. `yaw` = the owner's heading (the strip and the barrier lie across it).
 */
export function dropPoint(
  ctx: GameContext,
  owner: Car,
  kind: DeployKind,
): { x: number; y: number; z: number; yaw: number } {
  const m = owner.mountWorld("rear", new Vector3());
  const yaw = owner.heading;
  const back = dropBackOf(kind);
  let x = m.x - Math.sin(yaw) * back;
  let z = m.z - Math.cos(yaw) * back;
  // v31: nothing is dropped on a mandatory jump's run-up, chasm or landing: the point slides on past the landing zone
  for (const plan of ctx.track.jumps) {
    if (slideDropOut(plan, x, owner.position.y, z, dropSlide) > 0) {
      x = dropSlide.x;
      z = dropSlide.z;
    }
  }
  const y = ctx.track.heightAt(x, z, owner.position.y - owner.rideHeight);
  return { x, y, z, yaw };
}

/** A deployable's press: the session drops it behind the owner (charge used by the router). */
export function pressDeploy(ctx: GameContext, owner: Car, kind: DeployKind): boolean {
  ctx.deploy(owner, kind);
  return true;
}

/** The mine's blast: a smaller Seeker blast centred on the mine; the triggering car takes the direct hit. */
export function blastSpecOfMine(): BlastSpec {
  const M = TUNING.weapons.mine;
  return {
    impulse: M.impulse,
    radius: M.blastRadius,
    splashFactor: M.splashFactor,
    upFraction: M.upFraction,
    spin: M.spin,
    roll: M.roll,
    splashHp: M.splashHp,
    hit: { hp: M.hp, partGain: M.partGain, kind: "missile" },
    fxScale: M.fxScale,
  };
}

/**
 * A mine at (x, y, z) went off under `struck`. Every car in the blast radius, the dropper included (it is just another car
 * once the owner grace is over), gets the splash; `struck` the direct hit. `dropper` = the mine owner's car index (credit for an ice hole).
 */
export function mineBlast(ctx: GameContext, x: number, y: number, z: number, struck: Car, dropper = -1): void {
  const at = new Vector3(x, y + 0.3, z);
  const flying = new Vector3(struck.velocity.x, 0, struck.velocity.z);
  // the "owner" argument of detonate() is the car it never splashes: the struck car (which takes the direct hit anyway)
  detonate(ctx, struck, at, flying, struck, {
    ...blastSpecOfMine(),
    ice: "mine",
    iceOwner: dropper,
    source: dropper,
    item: "mine",
  });
}
