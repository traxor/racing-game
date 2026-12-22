// Shared explosion and proximity helpers of the projectile weapons (Seeker, Tail-gunner, Hornet, Darts).
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { PhysicsEngine } from "@babylonjs/core/Physics/v2/physicsEngine";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { CollisionGroup, GROUND_QUERY } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { hitAngle } from "../vehicle/Damage";
import type { HitKind } from "../vehicle/Damage";
import { TUNING } from "../config/tuning";
import type { ItemId } from "../types";
import type { IceBlastKind } from "../race/IceHoles";

const UP = Vector3.Up();

export interface BlastSpec {
  /** Impulse (N*s) on the struck car; neighbours in the radius get impulse * splashFactor * falloff. */
  impulse: number;
  radius: number;
  splashFactor: number;
  /** Share of the direct-hit impulse that points up (the rest is horizontal, away from the blast). */
  upFraction: number;
  /** Angular impulse (N*m*s) about world up on the struck car: the nose swings into the blast side (tail out). 0 / undefined = none. */
  spin?: number;
  /**
   * Angular impulse (N*m*s) on the struck car about its own forward axis (side hit: rolls it away from the blast) or right
   * axis (end hit: pitches it), split by Car.onHit with blastRollShare (v22). 0 / undefined = none.
   */
  roll?: number;
  /**
   * HP of the splash on the non-struck cars in the radius, as a fraction of the direct hit's hp, x the impulse falloff
   * (1 - d / radius). Credited to `source` like the direct hit; shields intercept by sector (v22). 0 / undefined = none.
   */
  splashHp?: number;
  /** Damage of a direct hit; undefined = the Seeker's (Car.onHit default). */
  hit?: { hp: number; partGain: number; kind: HitKind };
  /** Explosion size relative to the Seeker's. */
  fxScale: number;
  /** What this blast does to ice (a hole of TUNING.ice.holes.radius[ice], race/IceHoles.ts); undefined = it never breaks ice. */
  ice?: IceBlastKind;
  /** Car index credited with the direct hit (damage stats); default the index of the `owner` argument of detonate() (the mine passes its dropper). */
  source?: number;
  /** The weapon, for the per-weapon damage stats. */
  item?: ItemId;
  /**
   * Line of sight (v26, Skyhammer): a NON-struck car with no clear ray (walls and ground) from the blast point (raised
   * `TUNING.weapons.skyhammer.losRayUp`) to its centre gets no shove and no HP, so a blast on a roof does not reach the car
   * under it. Without a struck car this applies to every car. undefined = false (the other weapons).
   */
  los?: boolean;
  /** The direct hit comes from above (v26): bumper shield sectors do not intercept it (HitSpec.fromAbove). */
  fromAbove?: boolean;
  /** Car index credited with the hole; default the `owner` argument of detonate() (the mine passes its dropper). */
  iceOwner?: number;
}

/** HP a car at distance `d` from the blast centre takes as splash (v22): the direct hit's `directHp` x `frac` (BlastSpec.splashHp) x the linear falloff. 0 outside the radius. */
export function splashHpAt(directHp: number, frac: number, d: number, radius: number): number {
  if (frac <= 0 || radius <= 0 || d >= radius) return 0;
  return directHp * frac * (1 - Math.max(0, d) / radius);
}

/** Splash smaller than this is not worth a damage event. */
const SPLASH_MIN_HP = 0.5;

// scratch of carOnSegment / segmentHitsWorld / detonate (none of them re-enters)
const AB = new Vector3();
const AP = new Vector3();
const CLOSEST = new Vector3();
const AWAY = new Vector3();
const DIR_I = new Vector3();
const IMPULSE = new Vector3();
const UP_SCALED = new Vector3();
const RAY = new PhysicsRaycastResult();
const RAY_QUERY = { collideWith: 0 };
const LOS_FROM = new Vector3();

/** The closest non-owner car whose centre passed within `radius` of the segment a..b, or null. */
export function carOnSegment(cars: readonly Car[], owner: Car, a: Vector3, b: Vector3, radius: number): Car | null {
  const ab = b.subtractToRef(a, AB);
  const len2 = ab.lengthSquared() || 1e-9;
  let best: Car | null = null;
  let bestD = Infinity;
  for (const car of cars) {
    if (car === owner) continue;
    const ap = car.position.subtractToRef(a, AP);
    const t = Math.max(0, Math.min(1, Vector3.Dot(ap, ab) / len2));
    ab.scaleToRef(t, CLOSEST).addInPlace(a); // a.add(ab.scale(t)) in the same order
    const d = Vector3.Distance(CLOSEST, car.position);
    if (d <= radius && d < bestD) {
      bestD = d;
      best = car;
    }
  }
  return best;
}

/** Does the segment a..b cross a collider of `mask` (CollisionGroup bits)? */
export function segmentHitsWorld(
  ctx: GameContext,
  a: Vector3,
  b: Vector3,
  mask: number = CollisionGroup.WALL,
): boolean {
  const pe = ctx.scene.getPhysicsEngine();
  if (!pe) return false;
  RAY_QUERY.collideWith = mask;
  (pe as PhysicsEngine).raycastToRef(a, b, RAY, RAY_QUERY); // the v2 engine; the non-allocating overload
  return RAY.hasHit;
}

/**
 * The blast at `at`: the struck car takes a direct hit (impulse, damage through Car.onHit -> applyHit with the side
 * the blast came from), every other car except the owner inside the radius a falloff shove. The owner is never hit by
 * its own weapon, not even by splash. `flying` = the projectile's direction (the push direction when a car sits at
 * the centre of the blast).
 */
export function detonate(
  ctx: GameContext,
  owner: Car,
  at: Vector3,
  flying: Vector3,
  struck: Car | null,
  B: BlastSpec,
): void {
  for (const car of ctx.cars) {
    if (car === owner && car !== struck) continue;
    const away = AWAY.set(car.position.x - at.x, 0, car.position.z - at.z);
    if (away.lengthSquared() < 1e-4) away.set(flying.x, 0, flying.z);
    if (away.lengthSquared() < 1e-6) away.set(0, 0, 1);
    away.normalize();
    const up = B.upFraction;
    const dirI = DIR_I.copyFrom(away)
      .scaleInPlace(Math.sqrt(1 - up * up))
      .addInPlace(UP_SCALED.copyFrom(UP).scaleInPlace(up));
    if (car === struck) {
      car.onHit(
        dirI.scale(B.impulse),
        at,
        B.hit,
        B.spin ?? 0,
        B.source ?? ctx.cars.indexOf(owner),
        B.item,
        B.roll ?? 0,
        B.fromAbove === true,
      ); // one per explosion; the hit may keep the vector
    } else {
      const d = Vector3.Distance(car.position, at);
      if (d < B.radius) {
        if (B.los) {
          LOS_FROM.copyFrom(at);
          LOS_FROM.y += TUNING.weapons.skyhammer.losRayUp;
          if (segmentHitsWorld(ctx, LOS_FROM, car.position, CollisionGroup.WALL | GROUND_QUERY)) continue;
        }
        const f = (1 - d / B.radius) * B.splashFactor;
        if (!car.isProtected) {
          // spawn protection: no shove either (applyHit below still shows IMMUNE)
          car.body.applyImpulse(IMPULSE.copyFrom(dirI).scaleInPlace(B.impulse * f), car.position);
          car.ignoreImpact(2); // the shove is not a crash
        }
        const hp = splashHpAt(B.hit?.hp ?? TUNING.damage.missileDamage, B.splashHp ?? 0, d, B.radius);
        if (hp >= SPLASH_MIN_HP && !car.hp.wrecked) {
          // splash damage: no impulse here (the shove above), a "rocket" hit starts no knock; shields intercept by sector
          const rel = IMPULSE.copyFrom(at).subtractInPlace(car.position);
          car.applyHit({
            hp,
            fromAngleDeg: hitAngle(
              Vector3.Dot(rel, car.right),
              Vector3.Dot(rel, car.forward),
              car.spec.width / 2,
              car.spec.length / 2,
            ),
            kind: "rocket",
            partGain: B.hit?.partGain ?? TUNING.damage.parts.missileGain,
            source: B.source ?? ctx.cars.indexOf(owner),
            item: B.item,
          });
        }
      }
    }
  }
  ctx.particles?.explosion(at, B.fxScale, struck?.velocity ?? null);
  ctx.explosionAt(at, struck, B.fxScale);
  if (B.ice) ctx.breakIce(at, B.ice, B.iceOwner ?? ctx.cars.indexOf(owner));
  ctx.worldBlast?.(
    at,
    B.radius,
    B.hit?.hp ?? TUNING.world.rockfall.blastHpDefault,
    B.source ?? ctx.cars.indexOf(owner),
  );
}
