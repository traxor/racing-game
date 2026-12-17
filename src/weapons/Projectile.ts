// Projectile: the kinematic part shared by every projectile weapon (Seeker now; darts, hornets, tail-gunner later):
// position/direction, the previous pose for render interpolation, age, the network pose and the visual node.
// Subclasses steer in update() (calling beginStep first), decide hits, and set `done`.
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { releaseMissileMeshes, setBooster } from "./MissileVisual";
import type { MissileMeshes } from "./MissileVisual";
import type { Weapon } from "./Weapon";

export abstract class Projectile implements Weapon {
  done = false;
  /** Network kind tag (NetProjectile.k). */
  abstract readonly kind: string;
  protected age = 0;
  protected readonly pos = new Vector3();
  protected readonly dir = new Vector3();
  protected readonly prevPos = new Vector3();
  protected readonly prevDir = new Vector3();
  protected node!: TransformNode;
  private visual: MissileMeshes | null = null;
  private visualScene: Scene | null = null;
  private readonly tmpPos = new Vector3();
  private readonly tmpDir = new Vector3();
  private disposed = false;

  abstract update(dt: number): void;

  /** Hooks the pooled visual (acquireMissileMeshes) the subclass took: it goes back to the scene's pool with the projectile. */
  protected attachVisual(scene: Scene, built: MissileMeshes): void {
    this.node = built.node;
    this.visual = built;
    this.visualScene = scene;
  }

  /** Start of a step: advances the age and remembers the pose the render interpolates from. */
  protected beginStep(dt: number): void {
    this.age += dt;
    this.prevPos.copyFrom(this.pos);
    this.prevDir.copyFrom(this.dir);
  }

  /** Read-only state for the bots' perception (a projectile in flight is visible to everyone). */
  get position(): Readonly<Vector3> {
    return this.pos;
  }
  get direction(): Readonly<Vector3> {
    return this.dir;
  }

  netPose(): { p: [number, number, number]; q: [number, number, number, number] } | null {
    if (this.done) return null;
    const q =
      this.node.rotationQuaternion ??
      Quaternion.FromEulerAngles(this.node.rotation.x, this.node.rotation.y, this.node.rotation.z);
    return { p: [this.pos.x, this.pos.y, this.pos.z], q: [q.x, q.y, q.z, q.w] };
  }

  protected syncNode(): void {
    this.placeNode(this.pos, this.dir);
  }

  /** Render only: shows the node between the previous and current tick (restoreNode() after the render). */
  applyRenderPose(alpha: number): void {
    if (this.done) return;
    const a = Math.min(1, Math.max(0, alpha));
    this.placeNode(
      Vector3.LerpToRef(this.prevPos, this.pos, a, this.tmpPos),
      Vector3.LerpToRef(this.prevDir, this.dir, a, this.tmpDir),
    );
  }

  /** Puts the node back on the sim pose (netPose reads it). */
  restoreNode(): void {
    if (!this.done) this.syncNode();
  }

  private placeNode(pos: Vector3, dir: Vector3): void {
    this.node.position.copyFrom(pos);
    this.node.rotation.y = Math.atan2(dir.x, dir.z);
    this.node.rotation.x = -Math.asin(Math.max(-1, Math.min(1, dir.y / (dir.length() || 1))));
  }

  /** Current speed (m/s). */
  protected get speedNow(): number {
    return TUNING.missile.speed;
  }

  /** The booster lit: a longer, wider nozzle flame. */
  protected showBooster(): void {
    if (this.visual) setBooster(this.visual, true);
  }

  /** A world push (force zones): bends the heading by acceleration (ax, ay, az) m/s^2 over dt seconds at its current speed. */
  nudge(ax: number, ay: number, az: number, dt: number): void {
    const k = dt / this.speedNow;
    this.dir.x += ax * k;
    this.dir.y += ay * k;
    this.dir.z += az * k;
    this.dir.normalize();
  }

  /** Subclass hook: stop trails and other effects (called by dispose and by hide()). */
  protected stopEffects(): void {}

  /** The projectile is over: stop its effects and hide the node (disposed later by the session). */
  protected hide(): void {
    this.stopEffects();
    this.node.setEnabled(false);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopEffects();
    if (this.visual && this.visualScene) releaseMissileMeshes(this.visualScene, this.visual);
    this.visual = null;
    this.done = true;
  }
}
