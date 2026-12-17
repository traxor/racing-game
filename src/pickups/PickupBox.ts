// PickupBox: item box; a Havok trigger volume that grants a random item, then respawns. All boxes of a session draw
// as thin instances of one cube with one shared material (PickupBoxSet): ~40 boxes stay one draw call.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { pickUpItem, rollItem } from "./ItemTypes";
import { obbOf, obbOverlap } from "./boxOverlap";
import type { Obb } from "./boxOverlap";
import { TriggerVolume } from "./TriggerVolume";

/** The one rule of who may take an item box, shared by the authoritative pickup (`PickupBox.tryCollect`) and a predicting
 *  client's guess (`RaceSession.predictBoxes`): the race is on, the car is a racer that is not wrecked (or about to be: 0 HP
 *  wrecks on the next tick, as with the repair kit) and takes pickups. */
export function mayTakeBox(
  car: { readonly wreckPending: boolean; readonly noPickups: boolean },
  racing: boolean,
): boolean {
  return racing && !car.wreckPending && !car.noPickups;
}

const TILT = 0.4;
const ALWAYS = (): boolean => true;
const HIDDEN = Matrix.Scaling(0, 0, 0);

/** What a session's item boxes share: one cube mesh + material (one thin instance per box), and the per-car pickup
 *  lockout that makes one pass through an item row grant one item, even when the car straddles two boxes. */
export class PickupBoxSet {
  private lockedUntil = new WeakMap<Car, number>();
  private readonly mat: StandardMaterial | null = null;
  private readonly cube: Mesh | null = null;
  private readonly observer: Observer<Scene> | null = null;
  private dirty = false;

  /** `render` false (headless): no mesh, only the pickup bookkeeping. */
  constructor(
    private readonly scene: Scene,
    render: boolean,
  ) {
    if (!render) return;
    this.mat = new StandardMaterial("pickupBoxMat", scene);
    this.mat.diffuseColor = new Color3(0.1, 0.4, 0.6);
    this.mat.emissiveColor = new Color3(0.15, 0.55, 0.9);
    this.mat.specularColor = Color3.Black();
    this.mat.alpha = 0.55;

    this.cube = MeshBuilder.CreateBox("pickupBoxCube", { size: TUNING.pickup.size }, scene);
    this.cube.material = this.mat;
    this.cube.isPickable = false;
    // the boxes spread over the whole lap; per-instance culling is not worth it for one cheap draw
    this.cube.alwaysSelectAsActiveMesh = true;
    this.cube.thinInstanceEnablePicking = false;
    this.observer = scene.onBeforeRenderObservable.add(() => this.flush());
  }

  /** Night maps (WP6b): brighter emissive (bloom) so the boxes read in the dark. */
  setNight(on: boolean): void {
    if (!this.mat) return;
    this.mat.emissiveColor = on ? new Color3(0.35, 1.2, 2.0) : new Color3(0.15, 0.55, 0.9);
    this.mat.alpha = on ? 0.7 : 0.55;
  }

  /** True when `car` took a box less than TUNING.pickup.rowLockout seconds ago (sim time `now`). */
  locked(car: Car, now: number): boolean {
    return now < (this.lockedUntil.get(car) ?? -Infinity);
  }

  lock(car: Car, now: number): void {
    this.lockedUntil.set(car, now + TUNING.pickup.rowLockout);
  }

  /** Session reset: the sim clock restarts at 0. */
  clearLocks(): void {
    this.lockedUntil = new WeakMap();
  }

  /** A new instance (hidden until its first setMatrix()); -1 when not rendering; returns its index. */
  add(): number {
    return this.cube ? this.cube.thinInstanceAdd(HIDDEN, false) : -1;
  }

  setMatrix(index: number, m: Matrix): void {
    if (!this.cube) return;
    this.cube.thinInstanceSetMatrixAt(index, m, false);
    this.dirty = true;
  }

  /** Upload the changed matrices (once per rendered frame). */
  flush(): void {
    if (!this.dirty || !this.cube) return;
    this.dirty = false;
    this.cube.thinInstanceBufferUpdated("matrix");
  }

  dispose(): void {
    if (this.observer) this.scene.onBeforeRenderObservable.remove(this.observer);
    this.cube?.dispose();
    this.mat?.dispose();
  }
}

export class PickupBox {
  /** Box base point (road surface, raised by `height` for air boxes). */
  readonly position: Vector3;
  private _active = true;
  private respawnLeft = 0;
  private spin = 0;
  private readonly root: TransformNode;
  private readonly trigger: TriggerVolume;
  private readonly instance: number;
  private readonly cubePos = new Vector3();
  private readonly rot = new Quaternion();
  private readonly scale = Vector3.One();
  private readonly mat = new Matrix();
  /** The trigger volume as a box (for the predicted overlap test of a predicting client). */
  private readonly volume: Obb;
  /** A predicting client hid this box for its own car's pass (PickupBox.predictHide): hidden until the server says. */
  private predHidden = false;

  /** `height` = metres above the road surface (already included in `basePosition`); > 0 makes an air box. */
  constructor(
    private readonly ctx: GameContext,
    basePosition: Vector3,
    private readonly boxes: PickupBoxSet,
    height = 0,
    /** The race is on (phase "racing"): no box is taken in the countdown or after the finish. Default: always. */
    private readonly racing: () => boolean = ALWAYS,
  ) {
    const T = TUNING.pickup;
    this.position = basePosition.clone();
    this.root = new TransformNode("pickupBox", ctx.scene);
    this.root.position.copyFrom(basePosition);
    this.instance = boxes.add();
    this.animate(0);

    // Ground box: the trigger spans from the road up past the cube so any car driving through touches it.
    // Air box: a taller volume centred on the cube, so a car in flight anywhere in the apex band takes it.
    const air = height > 0;
    const h = air ? TUNING.ramps.airTriggerHeight : 2.6; // air: tall enough for every class's flight band
    const cy = air ? T.hoverHeight + T.size * 0.5 : 1.3;
    this.volume = obbOf(
      basePosition,
      { x: 0, y: 0, z: 0, w: 1 },
      { x: 0, y: cy, z: 0 },
      { x: T.size * 1.6, y: h, z: T.size * 1.6 },
    );
    this.trigger = new TriggerVolume(
      ctx,
      this.root,
      new Vector3(0, cy, 0),
      new Vector3(T.size * 1.6, h, T.size * 1.6),
      (car) => this.tryCollect(car),
    );
  }

  /** Taken (or hidden for the own car's predicted pass): a box a predicting client cannot take again. */
  get active(): boolean {
    return this._active && !this.predHidden;
  }

  /** The server's flag as last shown (the box a predicting client hid still reads true until the server says it is taken). */
  get serverActive(): boolean {
    return this._active;
  }

  get predictedHidden(): boolean {
    return this.predHidden;
  }

  private tryCollect(car: Car): void {
    if (!this._active || !mayTakeBox(car, this.racing()) || this.boxes.locked(car, this.ctx.time)) return;
    // a car with every item capped drives through (the box stays up for the next car); otherwise a full loadout swaps an item
    // (the tutorial scripts the item of the local car: itemRollOverride, null = a normal roll)
    const item = this.ctx.itemRollOverride?.(car) ?? rollItem(this.ctx, car);
    if (item === null || !pickUpItem(car, item)) return;
    this._active = false;
    this.boxes.lock(car, this.ctx.time);
    this.respawnLeft = TUNING.pickup.respawnTime;
    this.show();
    this.ctx.particles?.pickupBurst(this.cubePos);
  }

  /** Does the car's chassis box overlap the box's trigger volume at its current pose (the margin as for the boost pads)? */
  overlapsCar(car: Car, margin = TUNING.boostPad.overlapMargin): boolean {
    const c = car.spec;
    return obbOverlap(
      obbOf(
        car.root.position,
        car.root.rotationQuaternion!,
        { x: 0, y: c.chassisCenterY, z: 0 },
        { x: c.width, y: c.height, z: c.length },
      ),
      this.volume,
      margin,
    );
  }

  /** Prediction: the own car passed this box. It disappears now (burst, no wait for the server); the server's answer is `settlePredicted`. */
  predictHide(): void {
    if (this.predHidden) return;
    this.predHidden = true;
    this.show();
    this.ctx.particles?.pickupBurst(this.cubePos);
  }

  /**
   * The server answered a predicted pass. Refused (`taken` false): the box comes back at once. Taken: it stays hidden until the
   * rendered snapshots show it taken too (they lag the server's state by the interpolation delay and would flash it back), see
   * `setActive`; the session calls `clearPredicted` if that never comes.
   */
  settlePredicted(taken: boolean): void {
    if (!this.predHidden) return;
    if (taken) return;
    this.predHidden = false;
    this.show();
  }

  /** Forgets a predicted hide that was never settled (the box shows the server's flag again). */
  clearPredicted(): void {
    if (!this.predHidden) return;
    this.predHidden = false;
    this.show();
  }

  /** Spin/bob of the cube (presentation only). */
  animate(dt: number): void {
    const T = TUNING.pickup;
    this.spin += dt * T.spinSpeed;
    this.cubePos.copyFrom(this.position);
    this.cubePos.y += T.hoverHeight + T.size * 0.5 + Math.sin(this.spin * 2) * 0.12;
    this.show();
  }

  private show(): void {
    if (!this._active || this.predHidden) {
      this.boxes.setMatrix(this.instance, HIDDEN);
      return;
    }
    Quaternion.RotationYawPitchRollToRef(this.spin, TILT, 0, this.rot);
    Matrix.ComposeToRef(this.scale, this.rot, this.cubePos, this.mat);
    this.boxes.setMatrix(this.instance, this.mat);
  }

  /** Replica: show the server's active flag (burst when the box was just taken). */
  setActive(active: boolean): void {
    if (active === this._active) return;
    this._active = active;
    const predicted = this.predHidden;
    if (predicted && !active) this.predHidden = false; // the server's flag caught up with the predicted hide: it was already shown
    this.show();
    if (!active && !predicted) this.ctx.particles?.pickupBurst(this.cubePos);
  }

  update(dt: number): void {
    if (!this._active) {
      this.respawnLeft -= dt;
      if (this.respawnLeft <= 0) this._active = true;
    }
    this.animate(dt);
  }

  reset(): void {
    this._active = true;
    this.predHidden = false;
    this.respawnLeft = 0;
    this.show();
    this.boxes.clearLocks();
    this.trigger.inside.clear();
  }

  dispose(): void {
    this.trigger.dispose();
    this.root.dispose();
  }
}
