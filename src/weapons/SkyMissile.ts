// SkyMissile (v26, docs/PLAN-v26-skyhammer.md): the Skyhammer's projectile. Kinematic and deterministic like HomingMissile
// (a Projectile, no Havok body); the flight is a function of the age (weapons/skyFlight.ts): climb, cruise, dive. It lands on
// the car it locked at launch, comes down on the ground under it and throws it UP (BlastSpec.upFraction). Cover is real
// geometry: the dive tests each segment against the walls and the ground, and a blast has no line of sight through a roof.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import { CollisionGroup, GROUND_QUERY } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { detonate, segmentHitsWorld } from "./blast";
import type { BlastSpec } from "./blast";
import { carInTunnel } from "./cover";
import { acquireMissileMeshes, projectileLook } from "./MissileVisual";
import { Projectile } from "./Projectile";
import { climbPos, cruisePos, diveTimeLeft, planFlight, skyPhase, stepToward } from "./skyFlight";
import type { SkyPlan } from "./skyFlight";

const DOWN = Vector3.Down();
const WORLD_MASK = CollisionGroup.WALL | GROUND_QUERY;

/** The blast of a Skyhammer: the Seeker's numbers (damage = Car.onHit's default, impulse, radius, splash), the Skyhammer's push and tumble. */
export function skyBlastSpec(): BlastSpec {
  const M = TUNING.missile;
  const S = TUNING.weapons.skyhammer;
  return {
    impulse: M.explosionImpulse,
    radius: M.explosionRadius,
    splashFactor: M.splashFactor,
    upFraction: S.upFraction,
    spin: S.spin,
    roll: S.roll,
    splashHp: M.splashHp,
    fxScale: S.fxScale,
    ice: "missile",
    item: "skyhammer",
    los: true,
    fromAbove: true,
  };
}

// scratch of update() (it never re-enters)
const FROM = new Vector3();
const AT = new Vector3();
const FLY = new Vector3();
const START = { x: 0, y: 0, z: 0 };
const OUT = { x: 0, y: 0, z: 0 };
const END = { x: 0, y: 0, z: 0 };

export class SkyMissile extends Projectile {
  readonly kind = "skyhammer";
  private trail: { stop(): void } | null = null;
  private target: Car | null;
  private readonly startPt = { x: 0, y: 0, z: 0 };
  private readonly apex = { x: 0, y: 0, z: 0 };
  /** Where it falls: the target's position (+ lead) while locked, the last one after the lock is lost. */
  private readonly aim = new Vector3();
  private readonly plan: SkyPlan;
  private hiddenFor = 0;
  private lastTx: number;
  private lastTz: number;

  constructor(
    private readonly ctx: GameContext,
    private readonly owner: Car,
    target: Car,
  ) {
    super();
    this.target = target;
    const T = TUNING.weapons.skyhammer;
    this.startPt.x = owner.position.x;
    this.startPt.y = owner.position.y + T.launchUp;
    this.startPt.z = owner.position.z;
    this.apex.x = this.startPt.x;
    this.apex.y = this.startPt.y + T.apexM;
    this.apex.z = this.startPt.z;
    this.aim.copyFrom(target.position);
    this.lastTx = target.position.x;
    this.lastTz = target.position.z;
    END.x = this.aim.x;
    END.y = this.aim.y + T.diveHeightM;
    END.z = this.aim.z;
    this.plan = planFlight(this.apex, END, T);
    this.pos.set(this.startPt.x, this.startPt.y, this.startPt.z);
    this.dir.set(0, 1, 0);
    const built = acquireMissileMeshes(ctx.scene, this.kind);
    this.attachVisual(ctx.scene, built);
    this.prevPos.copyFrom(this.pos);
    this.prevDir.copyFrom(this.dir);
    this.syncNode();
    this.trail = ctx.particles?.missileTrail(built.exhaust, projectileLook(this.kind).trail) ?? null;
  }

  /** The planned timing (press to impact), for the HUD and the checks. */
  get flightPlan(): Readonly<SkyPlan> {
    return this.plan;
  }

  get ownerCar(): Car {
    return this.owner;
  }

  /** The car it will hit, or null once the lock is lost (HomingLike: the warning, Flares and the bots read it). */
  get targetCar(): Car | null {
    return this.target;
  }

  /** Where it falls now (the ground reticle). */
  get aimPoint(): Readonly<Vector3> {
    return this.aim;
  }

  /** "climb" | "cruise" | "dive" by the age. */
  get phase(): "climb" | "cruise" | "dive" {
    return skyPhase(this.age, this.plan);
  }

  /** Flares: the lock is lost; it keeps the aim point it had and falls there. */
  clearTarget(): void {
    this.target = null;
  }

  update(dt: number): void {
    if (this.done) return;
    const T = TUNING.weapons.skyhammer;
    this.beginStep(dt);
    const from = FROM.copyFrom(this.pos);

    // --- the lock: lost when the target is wrecked, finished, retired, reset (teleported) or hidden in smoke for loseLockS
    const tg = this.target;
    if (tg) {
      const tp = tg.position;
      const jump = Math.hypot(tp.x - this.lastTx, tp.z - this.lastTz);
      this.lastTx = tp.x;
      this.lastTz = tp.z;
      if (tg.hp.wrecked || !this.ctx.racerActive(tg) || jump > T.teleportM) this.target = null;
      else if (this.ctx.concealment.hides(this.pos.x, this.pos.y, this.pos.z, tp.x, tp.y, tp.z)) {
        this.hiddenFor += dt;
        if (this.hiddenFor >= TUNING.weapons.smoke.loseLockS) this.target = null;
      } else this.hiddenFor = 0;
    }
    const target = this.target;

    if (this.age >= this.plan.totalS + T.maxLifeExtraS) {
      this.explodeWorld(from);
      return;
    }

    const phase = skyPhase(this.age, this.plan);
    if (phase === "climb") {
      climbPos(OUT, this.startPt, this.age, T);
      this.pos.set(OUT.x, OUT.y, OUT.z);
      this.faceMotion(from);
      this.syncNode();
      if (segmentHitsWorld(this.ctx, from, this.pos, WORLD_MASK)) this.explodeHarmless(from);
      return;
    }

    if (target) {
      const t = target.position;
      const v = target.velocity;
      if (phase === "cruise") this.aim.set(t.x + v.x * T.leadS, t.y, t.z + v.z * T.leadS);
    }

    if (phase === "cruise") {
      const u = (this.age - this.plan.climbS) / this.plan.cruiseS;
      END.x = this.aim.x;
      END.y = this.aim.y + T.diveHeightM;
      END.z = this.aim.z;
      cruisePos(OUT, this.apex, END, u, T);
      this.pos.set(OUT.x, OUT.y, OUT.z);
      this.faceMotion(from);
      this.syncNode();
      return;
    }

    // --- dive: straight down, the x / z follows the target (rate capped), each segment is tested against the world
    if (target) {
      const t = target.position;
      const left = diveTimeLeft(this.pos.y, t.y, T);
      this.aim.set(t.x + target.velocity.x * left, t.y, t.z + target.velocity.z * left);
    }
    START.x = this.pos.x;
    START.y = this.pos.y;
    START.z = this.pos.z;
    stepToward(START, this.aim.x, this.aim.z, T.diveTrackMps * dt);
    this.pos.set(START.x, this.pos.y - T.diveSpeed * dt, START.z);
    this.faceMotion(from);
    this.syncNode();

    if (segmentHitsWorld(this.ctx, from, this.pos, WORLD_MASK)) {
      this.explodeWorld(from); // a roof, a deck or the ground
      return;
    }
    if (target) {
      const t = target.position;
      if (this.pos.y - t.y <= T.hitRadius && Math.hypot(this.pos.x - t.x, this.pos.z - t.z) <= T.hitRadius) {
        this.explodeOnTarget(target);
        return;
      }
    }
    if (this.pos.y <= this.ctx.track.heightAt(this.pos.x, this.pos.z, this.pos.y) + 0.05) this.explodeWorld(from);
  }

  /** The direction of the last step (kept when the step was nil). */
  private faceMotion(from: Vector3): void {
    const dx = this.pos.x - from.x;
    const dy = this.pos.y - from.y;
    const dz = this.pos.z - from.z;
    const l = Math.hypot(dx, dy, dz);
    if (l > 1e-6) this.dir.set(dx / l, dy / l, dz / l);
  }

  /** A direct hit on `target`: the blast is on the ground under it, so the throw is up; a car in a tunnel is refused (the guarantee). */
  private explodeOnTarget(target: Car): void {
    this.done = true;
    if (carInTunnel(this.ctx, target)) {
      this.effectOnly(this.pos);
      this.hide();
      return;
    }
    const t = target.position;
    const ground = this.ctx.track.heightAt(t.x, t.z, t.y);
    AT.set(t.x, Math.max(ground, t.y - 3), t.z);
    // the horizontal part of the push (away ~ 0 under the car) falls back to the direction opposite the travel: the stopper
    const flying = FLY;
    const sp = Math.hypot(target.velocity.x, target.velocity.z);
    const fx = sp > 1 ? -target.velocity.x / sp : -target.forward.x;
    const fz = sp > 1 ? -target.velocity.z / sp : -target.forward.z;
    flying.set(fx * 0.1, -1, fz * 0.1);
    detonate(this.ctx, this.owner, AT.clone(), flying, target, skyBlastSpec());
    this.hide();
  }

  /** A world hit (a roof, a deck, the mountain, the ground): the blast cars hear it from where they have line of sight. */
  private explodeWorld(at: Vector3): void {
    this.done = true;
    detonate(this.ctx, this.owner, at.clone(), DOWN, null, skyBlastSpec());
    this.hide();
  }

  /** The climb met a roof: an explosion with no damage. */
  private explodeHarmless(at: Vector3): void {
    this.done = true;
    this.effectOnly(at);
    this.hide();
  }

  private effectOnly(at: { x: number; y: number; z: number }): void {
    AT.set(at.x, at.y, at.z);
    this.ctx.particles?.explosion(AT, TUNING.weapons.skyhammer.fxScale);
    this.ctx.explosionAt(AT.clone(), null, TUNING.weapons.skyhammer.fxScale);
  }

  protected override stopEffects(): void {
    this.trail?.stop();
    this.trail = null;
  }
}
