// Car: a drivable car entity (visual mesh + physics body + controller).
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { HavokPlugin } from "@babylonjs/core/Physics/v2/Plugins/havokPlugin";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { PhysicsPrestepType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { CollisionGroup } from "../types";
import { NEUTRAL_INPUT } from "../types";
import type { InputState, ItemId, Spot } from "../types";
import { CAR_FLAG_BOOSTING, CAR_FLAG_BRAKING, CAR_FLAG_DRIFTING, CAR_FLAG_WRECKED } from "../net/protocol";
import type { NetCar } from "../net/protocol";
import { RaycastVehicle } from "./RaycastVehicle";
import type { CarState } from "./CarState";
import { CarHealth, impactDv, waterBog } from "./Damage";
import type { CarEnvironment } from "./Damage";
import { buildCarModel } from "./CarModel";
import type { CarModel, WheelParts } from "./CarModel";
import { ContactShadow } from "./ContactShadow";

export interface CarOptions {
  name: string;
  spot: Spot;
  color: Color3;
  /** racer: driven (local/autopilot/external control, laps, respawn at checkpoints); dummy: a parked target. */
  role: "racer" | "dummy";
  /** Water level + ground height query (health: water damage). Absent: a dry world. */
  env?: CarEnvironment;
}

type WheelVisual = WheelParts;

/** The V2 engine's raycast entry point (the barrel's IPhysicsEngine type does not list it). */
interface GroundProbe {
  raycastToRef(from: Vector3, to: Vector3, result: PhysicsRaycastResult, query?: { collideWith?: number }): void;
}

export class Car {
  readonly name: string;
  readonly role: "racer" | "dummy";
  readonly root: TransformNode;
  readonly body: PhysicsBody;
  readonly vehicle: RaycastVehicle;
  readonly meshes: AbstractMesh[] = [];
  heldItem: ItemId | null = null;
  hitCount = 0;

  readonly position = new Vector3();
  readonly forward = new Vector3(0, 0, 1);
  readonly right = new Vector3(1, 0, 0);
  readonly up = new Vector3(0, 1, 0);
  readonly velocity = new Vector3();
  speedKmh = 0;
  /** Water depth under the car centre (water level - ground height), 0 on dry land. */
  waterDepth = 0;
  forwardSpeed = 0;
  lateralSpeed = 0;
  heading = 0;

  /** Health state (src/vehicle/Damage.ts). */
  readonly hp = new CarHealth();
  /** Where this car respawns by default (dummies; the player respawns at a checkpoint). */
  readonly spot: Spot;
  private readonly env: CarEnvironment | null;
  private readonly prevVel = new Vector3();
  private readonly tmpV = new Vector3();
  private readonly dvTmp = new Vector3();
  private readonly scene: Scene;
  private readonly wheelVisuals: WheelVisual[] = [];
  private model!: CarModel;
  private braking = false;
  private contactShadow: ContactShadow | null = null;
  private readonly materials: PBRMaterial[] = [];

  constructor(scene: Scene, opts: CarOptions) {
    this.scene = scene;
    this.name = opts.name;
    this.role = opts.role;
    this.spot = opts.spot;
    this.env = opts.env ?? null;
    const c = TUNING.car;

    this.root = new TransformNode(`${opts.name}_root`, scene);
    const pose = this.surfacePose(opts.spot);
    this.root.rotationQuaternion = pose.rotation;
    this.root.position.copyFrom(pose.position);

    // physics body: one box, low friction so wall scrapes do not spin the car
    this.body = new PhysicsBody(this.root, PhysicsMotionType.DYNAMIC, false, scene);
    const shape = new PhysicsShapeBox(
      new Vector3(0, c.chassisCenterY, 0),
      Quaternion.Identity(),
      new Vector3(c.width, c.height, c.length),
      scene,
    );
    shape.material = { friction: c.chassisFriction, restitution: c.chassisRestitution };
    shape.filterMembershipMask = CollisionGroup.CAR;
    shape.filterCollideMask =
      CollisionGroup.GROUND |
      CollisionGroup.WALL |
      CollisionGroup.CAR |
      CollisionGroup.PROJECTILE |
      CollisionGroup.TRIGGER;
    this.body.shape = shape;
    const m = c.mass;
    // NB: Havok multiplies the inertia given here by the mass, so pass inertia per unit mass.
    this.body.setMassProperties({
      mass: m,
      centerOfMass: new Vector3(0, c.centerOfMassY, 0),
      inertia: new Vector3(
        ((c.height * c.height + c.length * c.length) / 12) * c.pitchInertiaScale,
        ((c.width * c.width + c.length * c.length) / 12) * c.yawInertiaScale,
        ((c.width * c.width + c.height * c.height) / 12) * c.rollInertiaScale,
      ),
      inertiaOrientation: Quaternion.Identity(),
    });
    this.body.setLinearDamping(0);
    this.body.setAngularDamping(c.angularDamping);
    this.body.disablePreStep = true; // physics drives the node; teleport() toggles this briefly

    this.buildVisuals(opts.color);
    this.vehicle = new RaycastVehicle(scene, this.body, this.root);
    this.cache();
  }

  /** Root height at which the suspension is at its static compression on flat ground. */
  private restHeight(): number {
    const c = TUNING.car;
    const anchorY = c.anchorY;
    const staticCompression = (c.mass * Math.abs(TUNING.sim.gravity)) / 4 / c.springStiffness;
    const len = RaycastVehicle.fullLength() - staticCompression;
    return -anchorY + len + c.wheelRadius;
  }

  /** Height of the root above the ground at rest (emitters and attachments hang this far below the root). */
  get rideHeight(): number {
    return this.restHeight();
  }

  get wheelsGrounded(): number {
    return this.vehicle.wheelsGrounded;
  }
  /** Grounded wheels that are on the terrain rather than the road. */
  get wheelsOffRoad(): number {
    return this.vehicle.wheelsOffRoad;
  }
  /** Two or more wheels off the asphalt. */
  get offRoad(): boolean {
    return this.vehicle.wheelsOffRoad >= 2;
  }
  get boosting(): boolean {
    return this.vehicle.boostTimeLeft > 0;
  }
  /** Brake lights on (last input braking). */
  get isBraking(): boolean {
    return this.braking;
  }
  get drifting(): boolean {
    return this.vehicle.drifting;
  }
  /** Per-wheel state (index 0,1 = front, 2,3 = rear; even = left). */
  get wheelStates(): readonly { grounded: boolean; offRoad: boolean }[] {
    return this.vehicle.wheels;
  }
  /** World ground contact point of wheel i (read-only; valid while that wheel is grounded). */
  wheelContact(i: number): Vector3 {
    return this.vehicle.contactPoint(i);
  }
  /** World ground normal under wheel i (read-only; valid while that wheel is grounded). */
  wheelNormal(i: number): Vector3 {
    return this.vehicle.groundNormal(i);
  }

  /** Water surface height of the map (undefined without water). */
  get waterLevel(): number | undefined {
    return this.env?.waterLevel;
  }

  get health(): number {
    return this.hp.health;
  }
  /** Out of health: no control, smoking, respawn pending (RaceSession respawns when `wreckOver`). */
  get wrecked(): boolean {
    return this.hp.wrecked;
  }

  /** Sets the health (0 wrecks the car on the next tick). */
  setHealth(hp: number): void {
    this.hp.health = Math.max(0, Math.min(TUNING.damage.maxHealth, hp));
  }

  /** Full health, not wrecked (respawn, reset). The next impact check is skipped. */
  restore(): void {
    this.hp.reset();
    this.hp.skipImpact = 2;
    this.cache();
    this.prevVel.copyFrom(this.velocity);
  }

  /** Counts the wreck down; true on the tick the car is due to respawn. Call once per tick. */
  wreckOver(dt: number): boolean {
    return this.hp.tickWreck(dt);
  }

  /** Skip the crash check for `ticks` ticks after an impulse that applies its own damage (missile). */
  ignoreImpact(ticks = 2): void {
    this.hp.skipImpact = Math.max(this.hp.skipImpact, ticks);
  }

  update(dt: number, input: InputState): void {
    if (this.hp.wrecked) input = NEUTRAL_INPUT;
    else if (this.waterDepth > 0) {
      // bogged down: the engine fades out with depth, and the water drags the car to a halt
      const bog = waterBog(this.waterDepth);
      if (bog > 0) {
        input = { ...input, throttle: input.throttle * (1 - bog) };
        const k = Math.max(0, 1 - TUNING.damage.water.drag * bog * dt);
        this.body.getLinearVelocityToRef(this.velocity);
        this.body.setLinearVelocity(this.tmpV.set(this.velocity.x * k, this.velocity.y, this.velocity.z * k));
        this.prevVel.x *= k;
        this.prevVel.z *= k;
      }
    }
    this.vehicle.update(dt, input);
    this.braking = input.brake > 0.05;
    if (this.vehicle.flippedTime > TUNING.car.flipRecoverTime) this.recoverUpright();
  }

  /** Stuck on the roof / side: put the car back on its wheels where it is (same heading). */
  private recoverUpright(): void {
    const heading = Math.atan2(this.forward.x, this.forward.z);
    const p = this.root.position;
    // p.y is only a hint of which surface we are on (e.g. under or on a bridge); the pose is
    // found by ray casts from just above it
    this.teleport({ position: new Vector3(p.x, p.y - this.restHeight(), p.z), heading }, 0);
  }

  /**
   * Root position and rotation that rest the car on the ground below `spot` (spot.position.y is the
   * surface height there). The surface is probed with one ray per wheel against the GROUND group, so
   * the car is aligned to slopes and banking; without hits (or no physics yet) it stands level at the
   * spot's height.
   */
  private surfacePose(spot: Spot): { position: Vector3; rotation: Quaternion; forward: Vector3 } {
    const c = TUNING.car;
    const h = spot.heading;
    const fwd = new Vector3(Math.sin(h), 0, Math.cos(h));
    const right = new Vector3(Math.cos(h), 0, -Math.sin(h));
    const level = {
      position: new Vector3(spot.position.x, spot.position.y + this.restHeight(), spot.position.z),
      rotation: Quaternion.RotationAxis(Vector3.Up(), h),
      forward: fwd,
    };
    const engine = this.scene.getPhysicsEngine() as unknown as GroundProbe | null;
    if (!engine || typeof engine.raycastToRef !== "function") return level;
    const pts: Vector3[] = [];
    const ray = new PhysicsRaycastResult();
    for (const [sx, sz] of [
      [-1, 1],
      [1, 1],
      [-1, -1],
      [1, -1],
    ] as const) {
      const x = spot.position.x + right.x * sx * c.trackHalf + fwd.x * sz * c.wheelBaseHalf;
      const z = spot.position.z + right.z * sx * c.trackHalf + fwd.z * sz * c.wheelBaseHalf;
      const from = new Vector3(x, spot.position.y + 2.5, z);
      const to = new Vector3(x, spot.position.y - 4, z);
      ray.reset(from, to);
      engine.raycastToRef(from, to, ray, { collideWith: CollisionGroup.GROUND });
      if (!ray.hasHit) return level;
      pts.push(ray.hitPointWorld.clone());
    }
    const [fl, fr, bl, br] = pts as [Vector3, Vector3, Vector3, Vector3];
    const normal = Vector3.Cross(fl.subtract(br), fr.subtract(bl)).normalize();
    if (normal.y < 0) normal.scaleInPlace(-1);
    if (normal.y < 0.5) return level; // not a drivable surface
    const f = fwd.subtract(normal.scale(Vector3.Dot(fwd, normal))).normalize();
    const r = Vector3.Cross(normal, f).normalize();
    const centre = fl.add(fr).add(bl).add(br).scale(0.25).add(normal.scale(this.restHeight()));
    return { position: centre, rotation: Quaternion.RotationQuaternionFromAxis(r, normal, f), forward: f };
  }

  postPhysics(dt: number): void {
    this.cache();
    const hp = this.hp;
    hp.impact(impactDv(this.prevVel, this.velocity, this.dvTmp));
    hp.water(this.waterDepth, dt);
    this.prevVel.copyFrom(this.velocity);
    hp.checkWreck();
  }

  /** Replica: make the body a kinematic proxy (no simulation reacts to it; the static world stays raycastable). */
  makeReplicaProxy(): void {
    this.body.setMotionType(PhysicsMotionType.ANIMATED);
    this.body.disablePreStep = false;
  }

  /**
   * Replica: shows the car at a (interpolated) snapshot state: transform, every cached field the visuals, HUD and
   * effects read, the display flags (boosting/drifting/braking), health, held item, and the wheel rays (probe) so
   * wheel visuals, skid marks and dust follow the ground. `dt` = seconds since the previous call (wreck countdown).
   */
  applyNetState(s: Pick<NetCar, "p" | "q" | "v" | "st" | "f" | "hp" | "item">, dt: number): void {
    const q = this.root.rotationQuaternion as Quaternion;
    this.root.position.set(s.p[0], s.p[1], s.p[2]);
    q.set(s.q[0], s.q[1], s.q[2], s.q[3]);
    q.normalize();
    this.root.computeWorldMatrix(true);
    this.position.copyFrom(this.root.position);
    Vector3.Forward().rotateByQuaternionToRef(q, this.forward);
    Vector3.Right().rotateByQuaternionToRef(q, this.right);
    Vector3.Up().rotateByQuaternionToRef(q, this.up);
    this.velocity.set(s.v[0], s.v[1], s.v[2]);
    this.speedKmh = this.velocity.length() * 3.6;
    this.forwardSpeed = Vector3.Dot(this.velocity, this.forward);
    this.lateralSpeed = Vector3.Dot(this.velocity, this.right);
    this.heading = Math.atan2(this.forward.x, this.forward.z);
    this.updateWaterDepth();
    this.braking = (s.f & CAR_FLAG_BRAKING) !== 0;
    this.vehicle.boostTimeLeft = s.f & CAR_FLAG_BOOSTING ? 1 : 0;
    this.vehicle.drifting = (s.f & CAR_FLAG_DRIFTING) !== 0;
    this.hp.health = s.hp;
    const wrecked = (s.f & CAR_FLAG_WRECKED) !== 0;
    if (wrecked) this.hp.wreckLeft = this.hp.wrecked ? Math.max(0, this.hp.wreckLeft - dt) : TUNING.damage.wreckSeconds;
    else this.hp.wreckLeft = 0;
    this.hp.wrecked = wrecked;
    this.heldItem = s.item;
    this.vehicle.probe(s.st);
  }

  private updateWaterDepth(): void {
    const env = this.env;
    this.waterDepth =
      env && env.waterLevel !== undefined
        ? Math.max(0, env.waterLevel - env.groundHeight(this.position.x, this.position.z, this.position.y))
        : 0;
  }

  private cache(): void {
    const q = this.root.rotationQuaternion as Quaternion;
    this.position.copyFrom(this.root.position);
    Vector3.Forward().rotateByQuaternionToRef(q, this.forward);
    Vector3.Right().rotateByQuaternionToRef(q, this.right);
    Vector3.Up().rotateByQuaternionToRef(q, this.up);
    this.body.getLinearVelocityToRef(this.velocity);
    this.speedKmh = this.velocity.length() * 3.6;
    this.forwardSpeed = Vector3.Dot(this.velocity, this.forward);
    this.lateralSpeed = Vector3.Dot(this.velocity, this.right);
    this.heading = Math.atan2(this.forward.x, this.forward.z);
    this.updateWaterDepth();
  }

  applyBoost(duration: number): void {
    this.vehicle.boostTimeLeft = Math.max(this.vehicle.boostTimeLeft, duration);
  }

  onHit(impulse: Vector3, point: Vector3): void {
    this.hitCount++;
    this.hp.damage(TUNING.damage.missileDamage);
    this.ignoreImpact(2);
    this.body.applyImpulse(impulse, point);
  }

  teleport(spot: Spot, speedMs = 0): void {
    const pose = this.surfacePose(spot);
    this.root.rotationQuaternion = pose.rotation;
    this.root.position.copyFrom(pose.position);
    this.root.computeWorldMatrix(true);
    const plugin = this.scene.getPhysicsEngine()!.getPhysicsPlugin() as HavokPlugin;
    this.body.setPrestepType(PhysicsPrestepType.TELEPORT);
    plugin.setPhysicsBodyTransformation(this.body, this.root);
    this.body.setPrestepType(PhysicsPrestepType.DISABLED);
    this.body.setLinearVelocity(pose.forward.scale(speedMs));
    this.body.setAngularVelocity(Vector3.Zero());
    this.vehicle.resetState();
    this.cache();
    this.prevVel.copyFrom(this.velocity);
    this.hp.skipImpact = 2; // a teleport is not a crash
  }

  /** Plain-data snapshot of everything that carries over between ticks (see CarState). */
  getState(): CarState {
    const q = this.root.rotationQuaternion as Quaternion;
    const p = this.root.position;
    const lv = this.body.getLinearVelocity();
    const av = this.body.getAngularVelocity();
    return {
      pos: [p.x, p.y, p.z],
      rot: [q.x, q.y, q.z, q.w],
      linVel: [lv.x, lv.y, lv.z],
      angVel: [av.x, av.y, av.z],
      prevVel: [this.prevVel.x, this.prevVel.y, this.prevVel.z],
      vehicle: this.vehicle.getState(),
      hp: this.hp.getState(),
      heldItem: this.heldItem,
      hitCount: this.hitCount,
    };
  }

  /** Puts the car exactly at `s` (same transform push as teleport(), no skipImpact: it is part of the state). */
  setState(s: CarState): void {
    const q = this.root.rotationQuaternion as Quaternion;
    this.root.position.set(s.pos[0], s.pos[1], s.pos[2]);
    q.set(s.rot[0], s.rot[1], s.rot[2], s.rot[3]);
    this.root.computeWorldMatrix(true);
    const plugin = this.scene.getPhysicsEngine()!.getPhysicsPlugin() as HavokPlugin;
    this.body.setPrestepType(PhysicsPrestepType.TELEPORT);
    plugin.setPhysicsBodyTransformation(this.body, this.root);
    this.body.setPrestepType(PhysicsPrestepType.DISABLED);
    this.body.setLinearVelocity(this.tmpV.set(s.linVel[0], s.linVel[1], s.linVel[2]));
    this.body.setAngularVelocity(this.dvTmp.set(s.angVel[0], s.angVel[1], s.angVel[2]));
    this.vehicle.setState(s.vehicle);
    this.hp.setState(s.hp);
    this.heldItem = s.heldItem;
    this.hitCount = s.hitCount;
    this.cache();
    this.prevVel.set(s.prevVel[0], s.prevVel[1], s.prevVel[2]);
  }

  updateVisuals(dt: number): void {
    const c = TUNING.car;
    this.model.setBraking(this.braking, dt);
    const L0 = RaycastVehicle.fullLength();
    const speed = this.forwardSpeed;
    for (let i = 0; i < 4; i++) {
      const w = this.vehicle.wheels[i];
      const v = this.wheelVisuals[i];
      w.spin += (speed / c.wheelRadius) * dt;
      const len = w.grounded ? L0 - w.compression * 2 * c.suspensionTravel : L0;
      v.pivot.position.set(w.localAnchor.x, w.localAnchor.y - len, w.localAnchor.z);
      v.pivot.rotation.y = w.steerAngle;
      v.spin.rotation.x = w.spin;
    }
    this.contactShadow?.update(this);
  }

  dispose(): void {
    this.contactShadow?.dispose();
    this.contactShadow = null;
    this.body.dispose();
    this.root.dispose(false, true); // children: model root, wheel pivots, meshes
    for (const m of this.materials) m.dispose();
  }

  // ------------------------------------------------------------------ visuals (see CarModel.ts)
  /** Paint/glass/rim reflection source: a dynamic cube, or null for the scene environment. */
  setReflectionTexture(tex: BaseTexture | null): void {
    this.model.setReflectionTexture(tex);
  }

  /** Per-map paint look: scales the HDR reflection on the body paint. */
  setPaintEnvScale(scale: number): void {
    this.model.setPaintEnvScale(scale);
  }

  private buildVisuals(color: Color3): void {
    const anchors = [0, 1, 2, 3].map((i) => this.wheelAnchor(i));
    this.model = buildCarModel(this.scene, this.root, this.name, color, -this.restHeight(), anchors);
    this.meshes.push(...this.model.meshes);
    this.materials.push(...this.model.materials);
    this.wheelVisuals.push(...this.model.wheels);
    // browser only: a headless (NullEngine) engine has no rendering canvas
    if (this.scene.getEngine().getRenderingCanvas()) {
      try {
        this.contactShadow = new ContactShadow(this.scene, this.name);
      } catch (e) {
        console.warn("[car] contact shadow unavailable", e);
      }
    }
  }

  private wheelAnchor(i: number): Vector3 {
    const c = TUNING.car;
    const anchorY = c.anchorY;
    return new Vector3(
      i % 2 === 0 ? -c.trackHalf : c.trackHalf,
      anchorY - RaycastVehicle.fullLength(),
      i < 2 ? c.wheelBaseHalf : -c.wheelBaseHalf,
    );
  }
}
