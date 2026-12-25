// HomingMissile: first weapon. Kinematic (deterministic) homing flight, proximity fuse, physics impulse.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import { CollisionGroup, GROUND_QUERY } from "../types";
import type { GameContext, ItemId } from "../types";
import type { Car } from "../vehicle/Car";
import type { HitKind } from "../vehicle/Damage";
import { boosterDistance, boosterSpeed, boosterTimeFor } from "./boosterFlight";
import type { BoosterFlight } from "./boosterFlight";
import { carOnSegment, detonate, segmentHitsWorld } from "./blast";
import { floorLookAt, holdHeightY, launchPitchY, terrainFloorSlope } from "./dumbFire";
import { missileLockTarget, rearLockTarget } from "./locks";
import { acquireMissileMeshes, projectileLook } from "./MissileVisual";
import type { ProjectileKind } from "./MissileVisual";
import { Projectile } from "./Projectile";

/** What distinguishes the homing projectiles (Seeker, Tail-gunner missile, Hornet micro-missile): flight and blast numbers. */
export interface HomingVariant extends BoosterFlight {
  kind: ProjectileKind;
  /** rad/s at the launch speed; scaled with the speed as the booster burns (the turning circle stays the same). */
  turnRate: number;
  lifetime: number;
  armTime: number;
  hitRadius: number;
  impulse: number;
  explosionRadius: number;
  splashFactor: number;
  upFraction: number;
  /** Angular impulse (N*m*s, about world up) of the direct hit; 0 = none. */
  spin: number;
  /** Roll / pitch angular impulse of the direct hit (BlastSpec.roll); 0 = none. */
  roll: number;
  /** Splash HP fraction (BlastSpec.splashHp); 0 = push only. */
  splashHp: number;
  spawnAhead: number;
  spawnUp: number;
  flyHeight: number;
  leadFactor: number;
  /** Damage of a direct hit; null = the Seeker's (TUNING.damage.missileDamage / missileGain). */
  hit: { hp: number; partGain: number; kind: HitKind } | null;
  /** Explosion size relative to the Seeker's. */
  fxScale: number;
  /** It also bursts on the road and terrain meshes themselves (the Hornet); the others only below the ground's height. */
  followGround: boolean;
  /** Launch direction turned this many radians about the vertical (the Hornet's fan). */
  yawOffset: number;
}

export function seekerVariant(): HomingVariant {
  const T = TUNING.missile;
  return {
    kind: "missile",
    speed: T.speed,
    boost: T.boost,
    rangeM: T.rangeM,
    turnRate: T.turnRate,
    lifetime: T.lifetime,
    armTime: T.armTime,
    hitRadius: T.hitRadius,
    impulse: T.explosionImpulse,
    explosionRadius: T.explosionRadius,
    splashFactor: T.splashFactor,
    upFraction: T.upFraction,
    spin: T.spin,
    roll: T.roll,
    splashHp: T.splashHp,
    spawnAhead: T.spawnAhead,
    spawnUp: T.spawnUp,
    flyHeight: T.flyHeight,
    leadFactor: T.leadFactor,
    hit: null,
    fxScale: 1.2, // v22 (was 1)
    followGround: false,
    yawOffset: 0,
  };
}

/** The Tail-gunner's missile: the Seeker's flight with its own damage and blast. */
export function tailgunnerVariant(): HomingVariant {
  const T = TUNING.weapons.tailgunner;
  return {
    ...seekerVariant(),
    kind: "tailgunner",
    speed: T.speed,
    boost: T.boost,
    rangeM: T.rangeM,
    turnRate: T.turnRate,
    lifetime: T.lifetime,
    armTime: T.armTime,
    hitRadius: T.hitRadius,
    impulse: T.impulse,
    explosionRadius: T.explosionRadius,
    splashFactor: T.splashFactor,
    upFraction: T.upFraction,
    spin: T.spin,
    roll: T.roll,
    splashHp: T.splashHp,
    hit: { hp: T.hp, partGain: T.partGain, kind: "missile" },
    fxScale: T.fxScale,
  };
}

/** One Hornet micro-missile, launched `yawOffset` radians off the launch direction. */
export function hornetVariant(yawOffset: number): HomingVariant {
  const H = TUNING.weapons.hornet;
  return {
    ...seekerVariant(),
    kind: "hornet",
    speed: H.speed,
    boost: H.boost,
    rangeM: H.rangeM,
    turnRate: H.turnRate,
    lifetime: H.lifetime,
    armTime: H.armTime,
    hitRadius: H.hitRadius,
    impulse: H.impulse,
    explosionRadius: H.explosionRadius,
    splashFactor: H.splashFactor,
    upFraction: H.upFraction,
    spin: 0,
    roll: 0,
    splashHp: 0,
    spawnAhead: H.spawnAhead,
    hit: { hp: H.hp, partGain: H.partGain, kind: "rocket" },
    fxScale: H.fxScale,
    followGround: true,
    yawOffset,
  };
}

// scratch vectors of update() (it never re-enters)
const GROUND_AHEAD: number[] = [0, 0, 0];
const LOOK: number[] = [0, 0, 0];
const DESIRED = new Vector3();
const TO = new Vector3();
const SCALED = new Vector3();
const FROM = new Vector3();

export class HomingMissile extends Projectile {
  readonly kind: string;
  private trail: { stop(): void; boost(): void } | null = null;
  private boosting = false;
  private readonly V: HomingVariant;
  private target: Car | null;
  /** True when the missile left the launcher with a lock (flares may clear the lock later). */
  readonly launchedWithLock: boolean;
  /** Seconds the target has sat hidden in smoke (weapons/concealment.ts); past `loseLockS` the lock is lost like a flare's. */
  private hiddenFor = 0;

  /**
   * `aim` "back": launched backward (spawned behind the car, flying along -forward); the target (if any) comes from
   * the rear cone (see pickTarget).
   */
  constructor(
    private readonly ctx: GameContext,
    private readonly owner: Car,
    target: Car | null,
    aim: "front" | "back" = "front",
    variant: HomingVariant = seekerVariant(),
  ) {
    super();
    this.V = variant;
    this.kind = variant.kind;
    this.target = target;
    this.launchedWithLock = target !== null;
    const T = variant;
    const scene = ctx.scene;
    const f = new Vector3(owner.forward.x, 0, owner.forward.z);
    if (f.lengthSquared() < 1e-6) f.set(0, 0, 1);
    f.normalize();
    if (aim === "back") f.scaleInPlace(-1);
    if (T.yawOffset !== 0) {
      const c = Math.cos(T.yawOffset);
      const sn = Math.sin(T.yawOffset);
      f.set(f.x * c + f.z * sn, 0, -f.x * sn + f.z * c);
    }
    this.dir.copyFrom(f);
    this.pos.copyFrom(owner.position).addInPlace(f.scale(T.spawnAhead));
    this.pos.y = owner.position.y + T.spawnUp;
    if (target === null) {
      // dumb fire (v27): the shot leaves along the nose pitch, so one up a hill does not hit the road right ahead
      const py = launchPitchY(owner.forward.y, aim === "back" ? -1 : 1);
      const h = Math.sqrt(1 - py * py);
      this.dir.set(f.x * h, py, f.z * h);
      this.pos.y += py * T.spawnAhead;
    }

    const built = acquireMissileMeshes(scene, this.kind);
    this.attachVisual(scene, built);
    const exhaust = built.exhaust;
    this.prevPos.copyFrom(this.pos);
    this.prevDir.copyFrom(this.dir);
    this.syncNode();
    this.trail = ctx.particles?.missileTrail(exhaust, projectileLook(this.kind).trail) ?? null;
  }

  /** The lock for a launch: nearest non-owner car in the forward cone (aim "front") or the rear cone (aim "back"),
   *  or null (see locks.ts). */
  static pickTarget(ctx: GameContext, owner: Car, aim: "front" | "back" = "front"): Car | null {
    return aim === "back"
      ? rearLockTarget(owner, ctx.cars, ctx.concealment)
      : missileLockTarget(owner, ctx.cars, ctx.concealment);
  }

  get targetCar(): Car | null {
    return this.target;
  }

  /**
   * Loses the lock (flares): the projectile flies on straight, turned `TUNING.weapons.flares.deflectDeg` away from where
   * the target was, so a flare made in time really is a miss. No-op without a target.
   */
  clearTarget(): void {
    const t = this.target;
    if (!t) return;
    this.target = null;
    const toX = t.position.x - this.pos.x;
    const toZ = t.position.z - this.pos.z;
    const side = toX * this.dir.z - toZ * this.dir.x >= 0 ? 1 : -1; // + = the target was to the right
    const a = (-side * TUNING.weapons.flares.deflectDeg * Math.PI) / 180;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    this.dir.set(this.dir.x * c + this.dir.z * sn, this.dir.y, -this.dir.x * sn + this.dir.z * c);
    this.dir.normalize();
  }
  get ownerCar(): Car {
    return this.owner;
  }

  protected override get speedNow(): number {
    return boosterSpeed(this.V, this.age);
  }

  update(dt: number): void {
    if (this.done) return;
    const T = this.V;
    const flown = boosterDistance(T, this.age);
    this.beginStep(dt);
    const step = boosterDistance(T, this.age) - flown;
    if (!this.boosting && this.age >= T.boost.delayS) {
      this.boosting = true;
      this.showBooster();
      this.trail?.boost();
    }
    // the road under the missile, locked or not: maps go well below y = 0
    const ground = this.ctx.track.heightAt(this.pos.x, this.pos.z, this.pos.y);

    // --- smoke: a target that stays hidden (in a cloud, or behind enough smoke) is no longer locked
    if (this.target) {
      const t = this.target.position;
      if (this.ctx.concealment.hides(this.pos.x, this.pos.y, this.pos.z, t.x, t.y, t.z)) {
        this.hiddenFor += dt;
        if (this.hiddenFor >= TUNING.weapons.smoke.loseLockS) this.clearTarget();
      } else this.hiddenFor = 0;
    }

    // --- steering: toward the target (with lead), or straight; hold a cruise altitude.
    const desired = DESIRED.set(0, 0, 0);
    if (this.target) {
      const to = TO.copyFrom(this.target.position).subtractInPlace(this.pos);
      const tImpact = boosterTimeFor(T, this.age, to.length());
      to.addInPlace(SCALED.copyFrom(this.target.velocity).scaleInPlace(tImpact * T.leadFactor));
      to.y = this.target.position.y - this.pos.y; // aim at the car body, not above it
      desired.copyFrom(to);
    } else {
      desired.copyFrom(this.dir);
    }
    if (!this.target) {
      // straight shot: keep the horizontal heading exactly (unit length), only the height follows the terrain
      const h = Math.hypot(this.dir.x, this.dir.z) || 1;
      desired.set(this.dir.x / h, holdHeightY(this.pos.y, ground, T.flyHeight), this.dir.z / h);
    }
    if (desired.lengthSquared() < 1e-8) desired.copyFrom(this.dir);
    desired.normalize();
    const dot = Math.max(-1, Math.min(1, Vector3.Dot(this.dir, desired)));
    const angle = Math.acos(dot);
    const maxTurn = T.turnRate * (this.speedNow / T.speed) * dt;
    if (angle <= maxTurn || angle < 1e-6) {
      this.dir.copyFrom(desired);
    } else {
      // rotate dir toward desired by maxTurn (slerp)
      const k = maxTurn / angle;
      const s = Math.sin(angle);
      const a = Math.sin((1 - k) * angle) / s;
      const b = Math.sin(k * angle) / s;
      this.dir.scaleInPlace(a).addInPlace(SCALED.copyFrom(desired).scaleInPlace(b));
      this.dir.normalize();
    }
    // never dive into the ground / climb away
    if (this.pos.y < ground + T.flyHeight * 0.5 && this.dir.y < 0) {
      this.dir.y = 0;
      this.dir.normalize();
    }
    this.keepOffTerrain();

    const from = FROM.copyFrom(this.pos);
    this.pos.addInPlace(SCALED.copyFrom(this.dir).scaleInPlace(step));
    this.syncNode();

    // --- collisions: cars from the first tick (at speed a missile covers 13 m before it is armed, the usual gap to the car in
    // front), scenery and the ground after armTime. The owner is never hit.
    const hit = this.findCarHit(from, this.pos);
    if (hit) {
      this.explode(hit);
      return;
    }
    if (this.age >= T.armTime) {
      if (
        this.hitsWall(from, this.pos) ||
        this.pos.y < this.ctx.track.heightAt(this.pos.x, this.pos.z, this.pos.y) + 0.05
      ) {
        this.explode(null);
        return;
      }
    }
    if (flown + step >= T.rangeM || this.age >= T.lifetime) {
      this.explode(null, true);
    }
  }

  /**
   * The terrain floor (every variant, locked or not): the ground a few metres ahead (never past a locked target) may not come
   * closer than the clearance, so a straight line at a car over a crest or up a rising road climbs over the road instead of into it.
   * Locked, the clearance is the target's own height over its ground (it still meets the car body), at most half the cruise height.
   */
  private keepOffTerrain(): void {
    const track = this.ctx.track;
    const h = Math.hypot(this.dir.x, this.dir.z);
    if (h < 0.2) return; // (nearly) vertical: nothing ahead to read
    const hx = this.dir.x / h;
    const hz = this.dir.z / h;
    let clearance = this.V.flyHeight * 0.5;
    let reach = Infinity;
    const t = this.target;
    if (t) {
      const tp = t.position;
      const agl = tp.y - track.heightAt(tp.x, tp.z, tp.y);
      clearance = Math.max(0.25, Math.min(clearance, agl - 0.1));
      reach = (tp.x - this.pos.x) * hx + (tp.z - this.pos.z) * hz;
    }
    floorLookAt(this.speedNow, LOOK);
    let n = 0;
    for (const look of LOOK) {
      if (look > reach) break;
      const x = this.pos.x + hx * look;
      const z = this.pos.z + hz * look;
      GROUND_AHEAD[n++] = track.heightAt(x, z, this.pos.y + this.dir.y * (look / h));
    }
    if (n === 0) return;
    const need = terrainFloorSlope(this.pos.y, GROUND_AHEAD, LOOK, n, clearance);
    if (this.dir.y / h >= need) return;
    this.dir.set(hx, Math.min(need, 1.5), hz); // a steep pull-up at most (~56 degrees)
    this.dir.normalize();
  }

  /** Closest non-owner car whose centre passed within hitRadius of the segment a..b. */
  private findCarHit(a: Vector3, b: Vector3): Car | null {
    return carOnSegment(this.ctx.cars, this.owner, a, b, this.V.hitRadius);
  }

  private hitsWall(a: Vector3, b: Vector3): boolean {
    const mask = this.V.followGround ? CollisionGroup.WALL | GROUND_QUERY : CollisionGroup.WALL;
    return segmentHitsWorld(this.ctx, a, b, mask);
  }

  private explode(struck: Car | null, expired = false): void {
    const T = this.V;
    this.done = true;
    if (!expired || struck) {
      detonate(this.ctx, this.owner, this.pos.clone(), this.dir, struck, {
        impulse: T.impulse,
        radius: T.explosionRadius,
        splashFactor: T.splashFactor,
        upFraction: T.upFraction,
        spin: T.spin,
        roll: T.roll,
        splashHp: T.splashHp,
        hit: T.hit ?? undefined,
        fxScale: T.fxScale,
        ice: this.kind === "hornet" ? "hornet" : "missile",
        item: T.kind as ItemId, // a homing variant's kind is its item id ("missile" = Seeker, "tailgunner", "hornet")
      });
    }
    this.hide();
  }

  protected override stopEffects(): void {
    this.trail?.stop();
    this.trail = null;
  }
}
