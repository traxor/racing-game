// HomingMissile: first weapon. Kinematic (deterministic) homing flight, proximity fuse, physics impulse.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import { CollisionGroup } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import type { Weapon } from "./Weapon";

const UP = Vector3.Up();

export class HomingMissile implements Weapon {
  done = false;
  private age = 0;
  private readonly pos = new Vector3();
  private readonly dir = new Vector3();
  private readonly node: TransformNode;
  private readonly meshes: Mesh[] = [];
  private readonly mats: StandardMaterial[] = [];
  private trail: { stop(): void } | null = null;
  private disposed = false;

  constructor(
    private readonly ctx: GameContext,
    private readonly owner: Car,
    private readonly target: Car | null,
  ) {
    const T = TUNING.missile;
    const scene = ctx.scene;
    const f = new Vector3(owner.forward.x, 0, owner.forward.z);
    if (f.lengthSquared() < 1e-6) f.set(0, 0, 1);
    f.normalize();
    this.dir.copyFrom(f);
    this.pos.copyFrom(owner.position).addInPlace(f.scale(T.spawnAhead));
    this.pos.y = owner.position.y + T.spawnUp;

    this.node = new TransformNode("missile", scene);
    const body = new StandardMaterial("missileBody", scene);
    body.diffuseColor = new Color3(0.12, 0.12, 0.14);
    body.specularColor = new Color3(0.4, 0.4, 0.4);
    const glow = new StandardMaterial("missileGlow", scene);
    glow.diffuseColor = Color3.Black();
    glow.emissiveColor = new Color3(1.0, 0.55, 0.15);
    this.mats.push(body, glow);

    const tube = MeshBuilder.CreateCylinder("missileTube", { height: 1.5, diameter: 0.28, tessellation: 12 }, scene);
    tube.rotation.x = Math.PI / 2;
    tube.material = body;
    const nose = MeshBuilder.CreateCylinder("missileNose", { height: 0.5, diameterTop: 0, diameterBottom: 0.28, tessellation: 12 }, scene);
    nose.rotation.x = Math.PI / 2;
    nose.position.z = 1.0;
    nose.material = body;
    const exhaust = MeshBuilder.CreateCylinder("missileExhaust", { height: 0.25, diameterTop: 0.1, diameterBottom: 0.24, tessellation: 10 }, scene);
    exhaust.rotation.x = -Math.PI / 2;
    exhaust.position.z = -0.85;
    exhaust.material = glow;
    for (const m of [tube, nose, exhaust]) {
      m.parent = this.node;
      m.isPickable = false;
      this.meshes.push(m);
    }
    this.syncNode();
    this.trail = ctx.particles?.missileTrail(exhaust) ?? null;
  }

  /** Nearest non-owner car inside lockRange and the lockCone ahead of the owner, or null. */
  static pickTarget(ctx: GameContext, owner: Car): Car | null {
    const T = TUNING.missile;
    const cosCone = Math.cos((T.lockConeDeg * Math.PI) / 180);
    const fx = owner.forward.x;
    const fz = owner.forward.z;
    const fl = Math.hypot(fx, fz) || 1;
    let best: Car | null = null;
    let bestD = Infinity;
    for (const car of ctx.cars) {
      if (car === owner) continue;
      const dx = car.position.x - owner.position.x;
      const dz = car.position.z - owner.position.z;
      const d = Math.hypot(dx, dz);
      if (d > T.lockRange || d < 1e-3) continue;
      if ((dx * fx + dz * fz) / (d * fl) < cosCone) continue;
      if (d < bestD) {
        bestD = d;
        best = car;
      }
    }
    return best;
  }

  private syncNode(): void {
    this.node.position.copyFrom(this.pos);
    this.node.rotation.y = Math.atan2(this.dir.x, this.dir.z);
    this.node.rotation.x = -Math.asin(Math.max(-1, Math.min(1, this.dir.y)));
  }

  update(dt: number): void {
    if (this.done) return;
    const T = TUNING.missile;
    this.age += dt;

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
      const dp = Vector3.Distance(this.ctx.player.position, at);
      this.ctx.shakeCamera(Math.max(0, Math.min(1, 1 - dp / 60)) * 0.9);
    }
    this.hide();
  }

  private hide(): void {
    this.trail?.stop();
    this.trail = null;
    this.node.setEnabled(false);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.trail?.stop();
    this.trail = null;
    for (const m of this.meshes) m.dispose();
    for (const m of this.mats) m.dispose();
    this.node.dispose();
    this.done = true;
  }
}
