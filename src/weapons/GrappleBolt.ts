// GrappleBolt (v23): the Grapple's projectile. Kinematic like the dart (it holds a height above the ground), three jobs:
//   * "harpoon": flies at the car it was aimed at (a limited turn rate toward an intercept point, so a car that dodges can still
//     be missed), hits the first car whose centre passes within `boltRadiusM` of its path (the bolt's own small hit goes through
//     Car.applyHit: a covering shield soaks it and the hook is blocked);
//   * "anchor": flies straight to a fixed world point (the obstacle `TetherSystem.findAnchor` picked) and arrives there;
//   * "miss": flies straight until its range is spent, or stops at scenery / terrain.
// It never attaches the cable itself: it ends with a `result` ("hit" / "anchor" / "miss") that the item's tick (weapons/grappleItem.ts)
// reads. It has the duck-typed `targetCar` / `clearTarget` of a homing projectile, so Flares break the aim (the bolt flies straight on)
// and the HUD's incoming warning shows it. A smoke cloud over the target does the same after `smoke.loseLockS`.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import { CollisionGroup, GROUND_QUERY } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { hitAngle } from "../vehicle/Damage";
import { carOnSegment, segmentHitsWorld } from "./blast";
import { interceptDir, turnToward } from "./grappleMath";
import type { GrappleMode } from "./grappleMath";
import { addFlightCable, removeFlightCable } from "../effects/TetherFx";
import type { FlightCable } from "../effects/TetherFx";
import { acquireMissileMeshes, projectileLook } from "./MissileVisual";
import { Projectile } from "./Projectile";

export type BoltResult = "flying" | "hit" | "anchor" | "miss";

// scratch of update() (it never re-enters)
const FROM = new Vector3();
const STEP = new Vector3();
const REL = new Vector3();
const AIM = { x: 0, z: 0 };
const TURNED = { x: 0, z: 0 };

export class GrappleBolt extends Projectile {
  readonly kind = "grapple";
  result: BoltResult = "flying";
  /** harpoon hit: the car struck, where (the car's frame, x right / z forward, clamped to its body) and whether a shield blocked it. */
  hitCar: Car | null = null;
  hitLocalX = 0;
  hitLocalZ = 0;
  blocked = false;
  private target: Car | null;
  private hiddenFor = 0;
  private readonly speed: number;
  private readonly life: number;
  private trail: { stop(): void } | null = null;
  private flight: FlightCable | null = null;
  private readonly ax: number;
  private readonly ay: number;
  private readonly az: number;

  /**
   * `mode` harpoon needs `target` (the lock, may be null for a bolt thrown without one); anchor needs the point (ax, ay, az); miss
   * flies along the nose.
   */
  constructor(
    private readonly ctx: GameContext,
    private readonly owner: Car,
    readonly mode: GrappleMode,
    target: Car | null,
    ax = 0,
    ay = 0,
    az = 0,
  ) {
    super();
    const G = TUNING.weapons.grapple;
    this.target = mode === "harpoon" ? target : null;
    this.ax = ax;
    this.ay = ay;
    this.az = az;
    this.speed = mode === "anchor" ? G.anchor.boltSpeed : mode === "harpoon" ? G.harpoon.boltSpeed : G.miss.boltSpeed;
    const range = mode === "harpoon" ? G.harpoon.rangeM * 1.3 : mode === "anchor" ? G.anchor.rangeM * 1.8 : G.miss.rangeM;
    this.life = range / this.speed;
    const f = new Vector3(owner.forward.x, 0, owner.forward.z);
    if (f.lengthSquared() < 1e-6) f.set(0, 0, 1);
    f.normalize();
    this.pos.copyFrom(owner.position).addInPlace(f.scale(G.boltSpawnAheadM));
    this.pos.y = owner.position.y + G.boltSpawnUpM;
    if (mode === "anchor") {
      this.dir.set(ax - this.pos.x, ay - this.pos.y, az - this.pos.z);
      if (this.dir.lengthSquared() < 1e-6) this.dir.copyFrom(f);
      this.dir.normalize();
    } else this.dir.copyFrom(f);
    const built = acquireMissileMeshes(ctx.scene, this.kind);
    this.attachVisual(ctx.scene, built);
    this.prevPos.copyFrom(this.pos);
    this.prevDir.copyFrom(this.dir);
    this.syncNode();
    const trail = projectileLook(this.kind).trail;
    if (ctx.particles) {
      // the cable shows from the launcher to the bolt while it flies (browser only: the headless sim has no TetherFx)
      this.flight = { node: built.node, owner: ctx.cars.indexOf(owner) };
      addFlightCable(this.flight);
    }
    this.trail = trail > 0 ? (ctx.particles?.missileTrail(built.exhaust, trail) ?? null) : null; // a harpoon has no flame or smoke
  }

  get ownerCar(): Car {
    return this.owner;
  }

  /** Homing-like (weapons/flares.ts HomingLike): the car the bolt is steering at, or null once the aim is lost. */
  get targetCar(): Car | null {
    return this.target;
  }

  /** Flares / smoke: the aim is lost, the bolt flies straight on. */
  clearTarget(): void {
    this.target = null;
  }

  update(dt: number): void {
    if (this.done) return;
    const G = TUNING.weapons.grapple;
    this.beginStep(dt);
    if (this.owner.wrecked) {
      this.finish("miss");
      return;
    }
    const from = FROM.copyFrom(this.pos);
    if (this.mode === "anchor") {
      this.flyToAnchor(dt, from);
      return;
    }
    const t = this.target;
    let pitch: number;
    let hx = this.dir.x;
    let hz = this.dir.z;
    const hl = Math.hypot(hx, hz) || 1;
    hx /= hl;
    hz /= hl;
    if (t !== null) {
      if (t.wrecked) this.target = null;
      else if (this.ctx.concealment.isHidden(t.position.x, t.position.y, t.position.z)) {
        this.hiddenFor += dt;
        if (this.hiddenFor >= TUNING.weapons.smoke.loseLockS) this.clearTarget();
      } else this.hiddenFor = 0;
    }
    const tt = this.target;
    if (tt !== null) {
      interceptDir(
        this.pos.x,
        this.pos.z,
        tt.position.x,
        tt.position.z,
        tt.velocity.x,
        tt.velocity.z,
        this.speed,
        G.harpoon.leadFactor,
        AIM,
      );
      turnToward(hx, hz, AIM.x, AIM.z, G.harpoon.steerRate * dt, TURNED);
      hx = TURNED.x;
      hz = TURNED.z;
      const dh = Math.hypot(tt.position.x - this.pos.x, tt.position.z - this.pos.z);
      pitch = Math.max(-0.25, Math.min(0.25, (tt.position.y + 0.5 - this.pos.y) / Math.max(6, dh)));
    } else {
      const ground = this.ctx.track.heightAt(this.pos.x, this.pos.z, this.pos.y);
      pitch = Math.max(-0.2, Math.min(0.2, (ground + 0.9 - this.pos.y) * 0.5));
    }
    this.dir.set(hx, pitch, hz).normalize();
    this.pos.addInPlace(STEP.copyFrom(this.dir).scaleInPlace(this.speed * dt));
    this.syncNode();

    const struck = carOnSegment(this.ctx.cars, this.owner, from, this.pos, G.harpoon.boltRadiusM);
    if (struck !== null) {
      if (struck.wrecked) {
        this.finish("miss");
        return;
      }
      this.hit(struck);
      return;
    }
    if (this.age >= G.boltArmS) {
      const groundNow = this.ctx.track.heightAt(this.pos.x, this.pos.z, this.pos.y);
      if (
        segmentHitsWorld(this.ctx, from, this.pos, CollisionGroup.WALL | GROUND_QUERY) ||
        this.pos.y < groundNow + 0.05
      ) {
        this.finish("miss");
        return;
      }
    }
    if (this.age >= this.life) this.finish("miss");
  }

  private flyToAnchor(dt: number, from: Vector3): void {
    const rx = this.ax - this.pos.x;
    const ry = this.ay - this.pos.y;
    const rz = this.az - this.pos.z;
    const rem = Math.sqrt(rx * rx + ry * ry + rz * rz);
    const step = this.speed * dt;
    if (rem <= step || rem < 0.05) {
      this.pos.set(this.ax, this.ay, this.az);
      this.syncNode();
      this.finish("anchor");
      return;
    }
    this.dir.set(rx / rem, ry / rem, rz / rem);
    this.pos.addInPlace(STEP.copyFrom(this.dir).scaleInPlace(step));
    this.syncNode();
    void from;
    if (this.age >= this.life) this.finish("miss");
  }

  /** A car was struck: the bolt's own hit (a covering shield soaks it = the hook is blocked), and where it bit. */
  private hit(car: Car): void {
    const G = TUNING.weapons.grapple.harpoon;
    const rel = REL.copyFrom(this.pos).subtractInPlace(car.position);
    const right = Vector3.Dot(rel, car.right);
    const fwd = Vector3.Dot(rel, car.forward);
    const hw = car.spec.width / 2;
    const hl = car.spec.length / 2;
    this.hitCar = car;
    this.hitLocalX = Math.max(-hw, Math.min(hw, right));
    this.hitLocalZ = Math.max(-hl, Math.min(hl, fwd));
    const res = car.applyHit({
      hp: G.boltHp,
      fromAngleDeg: hitAngle(right, fwd, hw, hl),
      kind: "bullet",
      partGain: G.boltPartGain,
      source: this.ctx.cars.indexOf(this.owner),
      item: "grapple",
    });
    this.blocked = res.absorbed > 0;
    this.finish("hit");
  }

  private finish(result: BoltResult): void {
    this.result = result;
    this.done = true;
    this.hide();
  }

  protected override stopEffects(): void {
    if (this.flight) removeFlightCable(this.flight);
    this.flight = null;
    this.trail?.stop();
    this.trail = null;
  }
}
