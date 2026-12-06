// HomingMissile: first weapon. Kinematic (deterministic) homing flight, proximity fuse, physics impulse.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import { CollisionGroup } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { missileLockTarget, rearLockTarget } from "./locks";
import { buildMissileMeshes } from "./MissileVisual";
import { Projectile } from "./Projectile";

const UP = Vector3.Up();

export class HomingMissile extends Projectile {
  readonly kind = "missile";
  private trail: { stop(): void } | null = null;

  /**
   * `aim` "back": launched backward (spawned behind the car, flying along -forward); the target (if any) comes from
   * the rear cone (see pickTarget).
   */
  constructor(
    private readonly ctx: GameContext,
    private readonly owner: Car,
    private readonly target: Car | null,
    aim: "front" | "back" = "front",
  ) {
    super();
    const T = TUNING.missile;
    const scene = ctx.scene;
    const f = new Vector3(owner.forward.x, 0, owner.forward.z);
    if (f.lengthSquared() < 1e-6) f.set(0, 0, 1);
    f.normalize();
    if (aim === "back") f.scaleInPlace(-1);
    this.dir.copyFrom(f);
    this.pos.copyFrom(owner.position).addInPlace(f.scale(T.spawnAhead));
    this.pos.y = owner.position.y + T.spawnUp;

    const built = buildMissileMeshes(scene);
    this.attachVisual(built);
    const exhaust = built.exhaust;
    this.prevPos.copyFrom(this.pos);
    this.prevDir.copyFrom(this.dir);
    this.syncNode();
    this.trail = ctx.particles?.missileTrail(exhaust) ?? null;
  }

  /** The lock for a launch: nearest non-owner car in the forward cone (aim "front") or the rear cone (aim "back"),
   *  or null (see locks.ts). */
  static pickTarget(ctx: GameContext, owner: Car, aim: "front" | "back" = "front"): Car | null {
    return aim === "back" ? rearLockTarget(owner, ctx.cars) : missileLockTarget(owner, ctx.cars);
  }

  get targetCar(): Car | null {
    return this.target;
  }
  get ownerCar(): Car {
    return this.owner;
  }

  update(dt: number): void {
    if (this.done) return;
    const T = TUNING.missile;
    this.beginStep(dt);

    // --- steering: toward the target (with lead), or straight; hold a cruise altitude.
    const desired = new Vector3();
    if (this.target) {
      const to = this.target.position.subtract(this.pos);
      const tImpact = to.length() / T.speed;
      to.addInPlace(this.target.velocity.scale(tImpact * T.leadFactor));
      to.y = this.target.position.y - this.pos.y; // aim at the car body, not above it
      desired.copyFrom(to);
    } else {
      desired.copyFrom(this.dir);
    }
    if (!this.target) desired.y = (T.flyHeight - this.pos.y) * 0.5;
    if (desired.lengthSquared() < 1e-8) desired.copyFrom(this.dir);
    desired.normalize();
    const dot = Math.max(-1, Math.min(1, Vector3.Dot(this.dir, desired)));
    const angle = Math.acos(dot);
    const maxTurn = T.turnRate * dt;
    if (angle <= maxTurn || angle < 1e-6) {
      this.dir.copyFrom(desired);
    } else {
      // rotate dir toward desired by maxTurn (slerp)
      const k = maxTurn / angle;
      const s = Math.sin(angle);
      const a = Math.sin((1 - k) * angle) / s;
      const b = Math.sin(k * angle) / s;
      this.dir.scaleInPlace(a).addInPlace(desired.scale(b));
      this.dir.normalize();
    }
    // never dive into the ground / climb away
    if (this.pos.y < T.flyHeight * 0.5 && this.dir.y < 0) {
      this.dir.y = 0;
      this.dir.normalize();
    }

    const from = this.pos.clone();
    this.pos.addInPlace(this.dir.scale(T.speed * dt));
    this.syncNode();

    // --- collisions (armed after armTime)
    if (this.age >= T.armTime) {
      const hit = this.findCarHit(from, this.pos);
      if (hit) {
        this.explode(hit);
        return;
      }
      if (this.hitsWall(from, this.pos) || this.pos.y < 0.05) {
        this.explode(null);
        return;
      }
    }
    if (this.age >= T.lifetime) {
      this.explode(null, true);
    }
  }

  /** Closest non-owner car whose centre passed within hitRadius of the segment a..b. */
  private findCarHit(a: Vector3, b: Vector3): Car | null {
    const T = TUNING.missile;
    const ab = b.subtract(a);
    const len2 = ab.lengthSquared() || 1e-9;
    let best: Car | null = null;
    let bestD = Infinity;
    for (const car of this.ctx.cars) {
      if (car === this.owner) continue;
      const ap = car.position.subtract(a);
      const t = Math.max(0, Math.min(1, Vector3.Dot(ap, ab) / len2));
      const d = Vector3.Distance(a.add(ab.scale(t)), car.position);
      if (d <= T.hitRadius && d < bestD) {
        bestD = d;
        best = car;
      }
    }
    return best;
  }

  private hitsWall(a: Vector3, b: Vector3): boolean {
    const pe = this.ctx.scene.getPhysicsEngine();
    if (!pe) return false;
    const r = pe.raycast(a, b, { collideWith: CollisionGroup.WALL });
    return r.hasHit;
  }

  private explode(struck: Car | null, expired = false): void {
    const T = TUNING.missile;
    this.done = true;
    const at = this.pos.clone();
    if (!expired || struck) {
      for (const car of this.ctx.cars) {
        if (car === this.owner && car !== struck) {
          // owner is never hit by its own missile, not even by splash
          continue;
        }
        const away = new Vector3(car.position.x - at.x, 0, car.position.z - at.z);
        if (away.lengthSquared() < 1e-4) away.set(this.dir.x, 0, this.dir.z);
        if (away.lengthSquared() < 1e-6) away.set(0, 0, 1);
        away.normalize();
        const up = T.upFraction;
        const dirI = away.scale(Math.sqrt(1 - up * up)).addInPlace(UP.scale(up));
        if (car === struck) {
          car.onHit(dirI.scale(T.explosionImpulse), at);
        } else {
          const d = Vector3.Distance(car.position, at);
          if (d < T.explosionRadius) {
            const f = (1 - d / T.explosionRadius) * T.splashFactor;
            car.body.applyImpulse(dirI.scale(T.explosionImpulse * f), car.position);
            car.ignoreImpact(2); // the shove is not a crash
          }
        }
      }
      this.ctx.particles?.explosion(at);
      this.ctx.explosionAt(at, struck);
    }
    this.hide();
  }

  protected override stopEffects(): void {
    this.trail?.stop();
    this.trail = null;
  }
}
