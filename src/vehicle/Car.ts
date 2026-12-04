// Car: a drivable car entity (visual mesh + physics body + controller).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { HavokPlugin } from "@babylonjs/core/Physics/v2/Plugins/havokPlugin";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsPrestepType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { CollisionGroup } from "../types";
import type { InputState, ItemId, Spot } from "../types";
import { RaycastVehicle } from "./RaycastVehicle";
import { buildCarModel } from "./CarModel";
import type { CarModel, WheelParts } from "./CarModel";

export interface CarOptions {
  name: string;
  spot: Spot;
  color: Color3;
  isPlayer: boolean;
}

type WheelVisual = WheelParts;

export class Car {
  readonly name: string;
  readonly isPlayer: boolean;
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
  forwardSpeed = 0;
  lateralSpeed = 0;
  heading = 0;

  private readonly scene: Scene;
  private readonly wheelVisuals: WheelVisual[] = [];
  private model!: CarModel;
  private braking = false;
  private readonly materials: (PBRMaterial | StandardMaterial)[] = [];

  constructor(scene: Scene, opts: CarOptions) {
    this.scene = scene;
    this.name = opts.name;
    this.isPlayer = opts.isPlayer;
    const c = TUNING.car;

    this.root = new TransformNode(`${opts.name}_root`, scene);
    this.root.rotationQuaternion = Quaternion.RotationAxis(Vector3.Up(), opts.spot.heading);
    this.root.position.copyFrom(opts.spot.position);
    this.root.position.y = this.restHeight();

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
      CollisionGroup.GROUND | CollisionGroup.WALL | CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.TRIGGER;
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

  get wheelsGrounded(): number {
    return this.vehicle.wheelsGrounded;
  }
  get boosting(): boolean {
    return this.vehicle.boostTimeLeft > 0;
  }
  get drifting(): boolean {
    return this.vehicle.drifting;
  }

  update(dt: number, input: InputState): void {
    this.vehicle.update(dt, input);
    this.braking = input.brake > 0.05;
    if (this.vehicle.flippedTime > TUNING.car.flipRecoverTime) this.recoverUpright();
  }

  /** Stuck on the roof / side: put the car back on its wheels where it is (same heading). */
  private recoverUpright(): void {
    const heading = Math.atan2(this.forward.x, this.forward.z);
    const p = this.root.position;
    this.teleport({ position: new Vector3(p.x, 0, p.z), heading }, 0);
  }

  postPhysics(): void {
    this.cache();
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
  }

  applyBoost(duration: number): void {
    this.vehicle.boostTimeLeft = Math.max(this.vehicle.boostTimeLeft, duration);
  }

  onHit(impulse: Vector3, point: Vector3): void {
    this.hitCount++;
    this.body.applyImpulse(impulse, point);
  }

  teleport(spot: Spot, speedMs = 0): void {
    const q = Quaternion.RotationAxis(Vector3.Up(), spot.heading);
    this.root.rotationQuaternion = q;
    this.root.position.set(spot.position.x, spot.position.y + this.restHeight(), spot.position.z);
    this.root.computeWorldMatrix(true);
    const plugin = this.scene.getPhysicsEngine()!.getPhysicsPlugin() as HavokPlugin;
    this.body.setPrestepType(PhysicsPrestepType.TELEPORT);
    plugin.setPhysicsBodyTransformation(this.body, this.root);
    this.body.setPrestepType(PhysicsPrestepType.DISABLED);
    const fwd = new Vector3(Math.sin(spot.heading), 0, Math.cos(spot.heading));
    this.body.setLinearVelocity(fwd.scale(speedMs));
    this.body.setAngularVelocity(Vector3.Zero());
    this.vehicle.resetState();
    this.cache();
  }

  updateVisuals(dt: number): void {
    const c = TUNING.car;
    this.model.setBraking(this.braking);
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
  }

  dispose(): void {
    this.body.dispose();
    this.root.dispose(false, true); // children: model root, wheel pivots, meshes
    for (const m of this.materials) m.dispose();
  }

  // ------------------------------------------------------------------ visuals (see CarModel.ts)
  private buildVisuals(color: Color3): void {
    const anchors = [0, 1, 2, 3].map((i) => this.wheelAnchor(i));
    this.model = buildCarModel(this.scene, this.root, this.name, color, -this.restHeight(), anchors);
    this.meshes.push(...this.model.meshes);
    this.materials.push(...this.model.materials);
    this.wheelVisuals.push(...this.model.wheels);
  }

  private wheelAnchor(i: number): Vector3 {
    const c = TUNING.car;
    const anchorY = c.anchorY;
    return new Vector3(i % 2 === 0 ? -c.trackHalf : c.trackHalf, anchorY - RaycastVehicle.fullLength(), i < 2 ? c.wheelBaseHalf : -c.wheelBaseHalf);
  }
}
