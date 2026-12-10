// Barrier: the one rear deployable that is a physics body. A procedural crash-barrier block (2.5 x 0.9 x 0.8 m, 400 kg)
// dropped behind a car across its heading: a dynamic Havok body in CollisionGroup.PROP, which collides with cars, ground,
// walls and other props (never with wheel rays, which see only GROUND). Cars that hit it take the normal crash damage and
// push it about. It is stepped by Havok like everything else (deterministic), despawns after its ttl, or once it has fallen
// below the ground or been knocked far outside the boundary. Browser only: a mesh child of the body's node.
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { CollisionGroup, GROUND_QUERY } from "../types";
import type { TrackLayout } from "../track/TrackLayout";

export interface BarrierPose {
  x: number;
  y: number;
  z: number;
  /** Heading of the dropping car: the block's long side lies across it. */
  yaw: number;
}

export class Barrier {
  readonly id: number;
  readonly owner: number;
  readonly root: TransformNode;
  readonly body: PhysicsBody;
  age = 0;
  ttl: number;
  done = false;

  readonly position = new Vector3();
  readonly velocity = new Vector3();
  /** Heading of the block's long axis' normal (yaw of its local +Z), from the current rotation. */
  yaw = 0;
  readonly rotation = new Quaternion();

  private readonly prevPos = new Vector3();
  private readonly prevRot = new Quaternion();
  private readonly currPos = new Vector3();
  private readonly currRot = new Quaternion();
  private renderApplied = false;
  private visual: { dispose(): void } | null = null;
  private readonly shape: PhysicsShapeBox;
  private disposed = false;
  /** Over an ice hole: it no longer collides with ICE, falls through the water and is removed once under the ice. */
  sinking = false;

  constructor(
    scene: Scene,
    private readonly track: TrackLayout,
    id: number,
    owner: number,
    pose: BarrierPose,
    buildMesh?: (scene: Scene, parent: TransformNode) => { dispose(): void },
  ) {
    const B = TUNING.weapons.barrier;
    this.id = id;
    this.owner = owner;
    this.ttl = B.ttl;
    this.root = new TransformNode(`barrier${id}`, scene);
    this.root.rotationQuaternion = Quaternion.RotationAxis(Vector3.Up(), pose.yaw);
    this.root.position.set(pose.x, pose.y + B.height / 2 + B.dropLiftM, pose.z);
    this.body = new PhysicsBody(this.root, PhysicsMotionType.DYNAMIC, false, scene);
    const shape = new PhysicsShapeBox(
      Vector3.Zero(),
      Quaternion.Identity(),
      new Vector3(B.length, B.height, B.depth),
      scene,
    );
    shape.material = { friction: B.friction, restitution: B.restitution };
    shape.filterMembershipMask = CollisionGroup.PROP;
    shape.filterCollideMask = GROUND_QUERY | CollisionGroup.WALL | CollisionGroup.CAR | CollisionGroup.PROP;
    this.body.shape = shape;
    this.shape = shape;
    // NB: Havok multiplies the inertia given here by the mass: pass inertia per unit mass (a solid box)
    this.body.setMassProperties({
      mass: B.mass,
      centerOfMass: Vector3.Zero(),
      inertia: new Vector3(
        (B.height * B.height + B.depth * B.depth) / 12,
        (B.length * B.length + B.depth * B.depth) / 12,
        (B.length * B.length + B.height * B.height) / 12,
      ),
      inertiaOrientation: Quaternion.Identity(),
    });
    this.body.setLinearDamping(B.linearDamping);
    this.body.setAngularDamping(B.angularDamping);
    this.body.disablePreStep = true;
    if (buildMesh) this.visual = buildMesh(scene, this.root);
    this.cache();
    this.prevPos.copyFrom(this.currPos);
    this.prevRot.copyFrom(this.currRot);
  }

  /** Reads the physics pose into the cached fields. */
  private cache(): void {
    const q = this.root.rotationQuaternion as Quaternion;
    this.position.copyFrom(this.root.position);
    this.rotation.copyFrom(q);
    this.body.getLinearVelocityToRef(this.velocity);
    const fx = 2 * (q.x * q.z + q.w * q.y);
    const fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    this.yaw = Math.atan2(fx, fz);
    this.currPos.copyFrom(this.position);
    this.currRot.copyFrom(q);
  }

  /** An ice hole opened under the block (docs/PLAN-v8-snow.md WP2b): it stops colliding with ice and sinks. */
  sink(): void {
    if (this.sinking || this.done) return;
    this.sinking = true;
    this.shape.filterCollideMask =
      (GROUND_QUERY & ~CollisionGroup.ICE) | CollisionGroup.WALL | CollisionGroup.CAR | CollisionGroup.PROP;
    // a resting block is asleep and neither a mask change nor an impulse wakes it: re-setting the motion type does
    this.body.setMotionType(PhysicsMotionType.ANIMATED);
    this.body.setMotionType(PhysicsMotionType.DYNAMIC);
  }

  /** Before the physics step: ages the barrier. */
  update(dt: number): void {
    if (this.done) return;
    this.age += dt;
    this.ttl -= dt;
  }

  /** After the physics step: caches the pose (render history) and despawns on ttl, falling out of the world or far off the road. */
  postPhysics(): void {
    if (this.done) return;
    this.prevPos.copyFrom(this.currPos);
    this.prevRot.copyFrom(this.currRot);
    this.cache();
    const B = TUNING.weapons.barrier;
    const p = this.position;
    const ground = this.track.heightAt(p.x, p.z, p.y);
    if (this.sinking && p.y < ground - TUNING.ice.holes.propSunkM) this.done = true;
    if (
      this.ttl <= 0 ||
      p.y < ground - B.minBelowGroundM ||
      this.track.distanceToRoad(p.x, p.z) > B.maxOffRoadM ||
      !Number.isFinite(p.y)
    ) {
      this.done = true;
    }
  }

  /** Render only: shows the node between the previous and current tick. */
  applyRenderPose(alpha: number): void {
    if (this.done) return;
    const a = Math.min(1, Math.max(0, alpha));
    Vector3.LerpToRef(this.prevPos, this.currPos, a, this.root.position);
    Quaternion.SlerpToRef(this.prevRot, this.currRot, a, this.root.rotationQuaternion as Quaternion);
    this.renderApplied = true;
  }

  /** Puts the node back on the physics pose after a render. */
  restorePhysicsPose(): void {
    if (!this.renderApplied || this.done) return;
    this.root.position.copyFrom(this.currPos);
    (this.root.rotationQuaternion as Quaternion).copyFrom(this.currRot);
    this.renderApplied = false;
  }

  /** Pose for the snapshot. */
  netPose(): { p: [number, number, number]; q: [number, number, number, number] } {
    return {
      p: [this.currPos.x, this.currPos.y, this.currPos.z],
      q: [this.currRot.x, this.currRot.y, this.currRot.z, this.currRot.w],
    };
  }

  /** Idempotent (a shape must be released exactly once). Babylon's `PhysicsBody.dispose()` never releases the shape. */
  dispose(): void {
    this.done = true;
    if (this.disposed) return;
    this.disposed = true;
    this.visual?.dispose();
    this.visual = null;
    this.body.dispose();
    this.shape.dispose();
    this.root.dispose(false, true);
  }
}
