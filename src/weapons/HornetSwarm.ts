// Hornet swarm: the launcher weapon of the Hornet item. Not a projectile itself: it releases `count` micro-missiles
// (homing weakly, each on its own target) one every `intervalS` in a fan, scheduled by its own age so the ripple is
// deterministic and independent of the input. It is removed once the last rocket is out.
import type { Weapon } from "./Weapon";
import { TUNING } from "../config/tuning";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { HomingMissile, hornetVariant } from "./HomingMissile";
import { hornetLockTargets, roundRobin } from "./locks";

/** Launch yaw (radians) of rocket `i` of `count`, spread evenly over `fanDeg` and centred on the launch direction. */
export function fanOffset(i: number, count: number, fanDeg: number): number {
  if (count <= 1) return 0;
  return ((i / (count - 1) - 0.5) * fanDeg * Math.PI) / 180;
}

/** The target of rocket `i`: its own lock while that car is up, else the next locked car (round robin) that is not
 *  wrecked (the swarm ripples out over ~1 s and a lock can be shot down meanwhile), else null (fly straight). */
export function liveHornetTarget<T extends { wrecked: boolean }>(targets: readonly (T | null)[], i: number): T | null {
  const n = targets.length;
  for (let k = 0; k < n; k++) {
    const t = targets[(i + k) % n];
    if (t && !t.wrecked) return t;
  }
  return null;
}

export class HornetSwarm implements Weapon {
  done = false;
  private age = 0;
  private launched = 0;
  private readonly targets: (Car | null)[];

  /** `targets`: one entry per rocket (round robin over the locked cars, null = fly straight). */
  constructor(
    private readonly ctx: GameContext,
    private readonly owner: Car,
    private readonly aim: "front" | "back",
    targets: (Car | null)[],
  ) {
    this.targets = targets;
  }

  get ownerCar(): Car {
    return this.owner;
  }

  /** Locks up to maxTargets cars in the front (or rear) cone and builds the swarm for them. */
  static launch(ctx: GameContext, owner: Car, aim: "front" | "back"): HornetSwarm {
    const locked = hornetLockTargets(owner, ctx.cars, aim === "front" ? "front" : "rear", ctx.concealment);
    return new HornetSwarm(
      ctx,
      owner,
      aim,
      roundRobin(locked, owner.spec.perk.hornetCount ?? TUNING.weapons.hornet.count),
    );
  }

  /**
   * Rocket `i`'s target: its live lock (liveHornetTarget). A swarm that left with a lock and whose locked cars are all
   * wrecked mid-ripple locks afresh (the first car in the cone now) instead of sending the rest straight; a swarm fired
   * with no lock stays unguided.
   */
  private targetFor(i: number): Car | null {
    const t = liveHornetTarget(this.targets, i);
    if (t || !this.leftWithLock) return t;
    const cone = this.aim === "front" ? "front" : "rear";
    return hornetLockTargets(this.owner, this.ctx.cars, cone, this.ctx.concealment).find((c) => !c.wrecked) ?? null;
  }

  /** True when the swarm left with at least one locked car (its later rockets may still lose every lock mid-ripple). */
  get leftWithLock(): boolean {
    return this.targets.some((x) => x !== null);
  }

  /** Rockets still to come (tests). */
  get remaining(): number {
    return this.targets.length - this.launched;
  }

  update(dt: number): void {
    if (this.done) return;
    const H = TUNING.weapons.hornet;
    this.age += dt;
    while (this.launched < this.targets.length && this.age + 1e-9 >= this.launched * H.intervalS) {
      if (this.owner.wrecked) {
        this.done = true; // a wrecked car stops firing
        return;
      }
      const i = this.launched++;
      const variant = hornetVariant(fanOffset(i, this.targets.length, H.fanDeg));
      this.ctx.spawnWeapon(new HomingMissile(this.ctx, this.owner, this.targetFor(i), this.aim, variant));
    }
    if (this.launched >= this.targets.length) this.done = true;
  }

  dispose(): void {
    this.done = true;
  }
}
