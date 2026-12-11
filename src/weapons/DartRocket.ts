// DartRocket: an unguided rocket flying along the car's nose (backward with Look back). Kinematic like the missile;
// it follows the ground height (so a hill does not eat it) but never steers at anything. Proximity fuse on a car,
// explodes on scenery and terrain, harmless when its life runs out.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import { CollisionGroup, GROUND_QUERY } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { carOnSegment, detonate, segmentHitsWorld } from "./blast";
import { acquireMissileMeshes, projectileLook } from "./MissileVisual";
import { Projectile } from "./Projectile";

// scratch vectors of update() (it never re-enters)
const FROM = new Vector3();
const SCALED = new Vector3();

export class DartRocket extends Projectile {
  readonly kind = "dart";
  private trail: { stop(): void } | null = null;

  constructor(
    private readonly ctx: GameContext,
    private readonly owner: Car,
    aim: "front" | "back" = "front",
  ) {
    super();
    const T = TUNING.weapons.darts;
    const f = new Vector3(owner.forward.x, 0, owner.forward.z);
    if (f.lengthSquared() < 1e-6) f.set(0, 0, 1);
    f.normalize();
    if (aim === "back") f.scaleInPlace(-1);
    this.dir.copyFrom(f);
    this.pos.copyFrom(owner.position).addInPlace(f.scale(T.spawnAhead));
    this.pos.y = owner.position.y + T.spawnUp;
    const built = acquireMissileMeshes(ctx.scene, this.kind);
    this.attachVisual(ctx.scene, built);
    this.prevPos.copyFrom(this.pos);
    this.prevDir.copyFrom(this.dir);
    this.syncNode();
    this.trail = ctx.particles?.missileTrail(built.exhaust, projectileLook(this.kind).trail) ?? null;
  }

  get ownerCar(): Car {
    return this.owner;
  }

  update(dt: number): void {
    if (this.done) return;
    const T = TUNING.weapons.darts;
    this.beginStep(dt);
    // hold the height above the ground (the heading never changes)
    const ground = this.ctx.track.heightAt(this.pos.x, this.pos.z, this.pos.y);
    const dy = Math.max(-0.2, Math.min(0.2, (ground + T.flyHeight - this.pos.y) * 0.5));
    const hl = Math.hypot(this.dir.x, this.dir.z) || 1;
    this.dir.set(this.dir.x / hl, dy, this.dir.z / hl).normalize();

    const from = FROM.copyFrom(this.pos);
    this.pos.addInPlace(SCALED.copyFrom(this.dir).scaleInPlace(T.speed * dt));
    this.syncNode();

    const hit = carOnSegment(this.ctx.cars, this.owner, from, this.pos, T.fuseRadius);
    if (hit) {
      this.explode(hit);
      return;
    }
    if (this.age >= T.armTime) {
      const groundNow = this.ctx.track.heightAt(this.pos.x, this.pos.z, this.pos.y);
      if (
        segmentHitsWorld(this.ctx, from, this.pos, CollisionGroup.WALL | GROUND_QUERY) ||
        this.pos.y < groundNow + 0.05
      ) {
        this.explode(null);
        return;
      }
    }
    if (this.age >= T.lifetime) this.explode(null, true);
  }

  private explode(struck: Car | null, expired = false): void {
    const T = TUNING.weapons.darts;
    this.done = true;
    if (!expired || struck) {
      detonate(this.ctx, this.owner, this.pos.clone(), this.dir, struck, {
        impulse: T.impulse,
        radius: T.splashRadius,
        splashFactor: T.splashFactor,
        upFraction: T.upFraction,
        spin: T.spin,
        roll: T.roll,
        hit: { hp: T.hp, partGain: T.partGain, kind: "rocket" },
        fxScale: T.fxScale,
        ice: "rocket",
        item: "darts",
      });
    }
    this.hide();
  }

  protected override stopEffects(): void {
    this.trail?.stop();
    this.trail = null;
  }
}
