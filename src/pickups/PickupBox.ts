// PickupBox: item box; a Havok trigger volume that grants a random item, then respawns.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { addItem } from "../weapons/loadout";
import { rollItem } from "./ItemTypes";
import { TriggerVolume } from "./TriggerVolume";

export class PickupBox {
  readonly position: Vector3;
  private _active = true;
  private respawnLeft = 0;
  private spin = 0;
  private readonly root: TransformNode;
  private readonly cube: Mesh;
  private readonly mat: StandardMaterial;
  private readonly trigger: TriggerVolume;

  constructor(
    private readonly ctx: GameContext,
    groundPosition: Vector3,
  ) {
    const T = TUNING.pickup;
    const scene = ctx.scene;
    this.position = groundPosition.clone();
    this.root = new TransformNode("pickupBox", scene);
    this.root.position.copyFrom(groundPosition);

    this.mat = new StandardMaterial("pickupBoxMat", scene);
    this.mat.diffuseColor = new Color3(0.1, 0.4, 0.6);
    this.mat.emissiveColor = new Color3(0.15, 0.55, 0.9);
    this.mat.specularColor = Color3.Black();
    this.mat.alpha = 0.55;

    this.cube = MeshBuilder.CreateBox("pickupBoxCube", { size: T.size }, scene);
    this.cube.parent = this.root;
    this.cube.position.y = T.hoverHeight + T.size * 0.5;
    this.cube.material = this.mat;
    this.cube.isPickable = false;

    // Trigger spans from the ground up past the cube so any car driving through touches it.
    this.trigger = new TriggerVolume(
      ctx,
      this.root,
      new Vector3(0, 1.3, 0),
      new Vector3(T.size * 1.6, 2.6, T.size * 1.6),
      (car) => this.tryCollect(car),
    );
  }

  get active(): boolean {
    return this._active;
  }

  private tryCollect(car: Car): void {
    if (!this._active) return;
    // a car that cannot take anything (full loadout) drives through; the box stays up for the next car
    const item = rollItem(this.ctx, car);
    if (item === null || !addItem(car.loadout, item)) return;
    this._active = false;
    this.respawnLeft = TUNING.pickup.respawnTime;
    this.cube.setEnabled(false);
    this.ctx.particles?.pickupBurst(this.cube.getAbsolutePosition());
  }

  /** Spin/bob of the cube (presentation only). */
  animate(dt: number): void {
    this.spin += dt * TUNING.pickup.spinSpeed;
    this.cube.rotation.y = this.spin;
    this.cube.rotation.x = 0.4;
    this.cube.position.y = TUNING.pickup.hoverHeight + TUNING.pickup.size * 0.5 + Math.sin(this.spin * 2) * 0.12;
  }

  /** Replica: show the server's active flag (burst when the box was just taken). */
  setActive(active: boolean): void {
    if (active === this._active) return;
    this._active = active;
    this.cube.setEnabled(active);
    if (!active) this.ctx.particles?.pickupBurst(this.cube.getAbsolutePosition());
  }

  update(dt: number): void {
    this.animate(dt);
    if (!this._active) {
      this.respawnLeft -= dt;
      if (this.respawnLeft <= 0) {
        this._active = true;
        this.cube.setEnabled(true);
      }
    }
  }

  reset(): void {
    this._active = true;
    this.respawnLeft = 0;
    this.cube.setEnabled(true);
    this.trigger.inside.clear();
  }

  dispose(): void {
    this.trigger.dispose();
    this.cube.dispose();
    this.mat.dispose();
    this.root.dispose();
  }
}
