// Ghost cars (v38): one physics-free car model per racer, built once in the warm-up (so their shaders compile there and no
// mesh, material or compile happens during a replay), disabled while idle. A clip poses them from its recorded frames.
import type { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import type { CarClassId } from "../vehicle/CarClass";
import type { CarLook } from "../vehicle/carLook";
import { buildShowroomCar } from "../vehicle/Showroom";
import type { ShowroomCar } from "../vehicle/Showroom";
import type { CarPose } from "./clipMath";

export interface GhostSpec {
  classId: CarClassId;
  color: Color3;
  look?: CarLook;
}

export class GhostCars {
  private readonly ghosts: (ShowroomCar | null)[] = [];
  private readonly shown: boolean[] = [];
  private readonly chassis: (TransformNode | null)[] = [];
  /** Each ghost's meshes with the own enabled flag they were built with: the warm-up's reflection probe switches disabled meshes on and
   *  back off, which would leave the body switched off for good, so showing a ghost puts the flags back. */
  private readonly flags: { mesh: AbstractMesh; on: boolean }[][] = [];

  /** Builds one ghost per spec, parked disabled far below the world. */
  constructor(scene: Scene, specs: readonly GhostSpec[]) {
    specs.forEach((s, i) => {
      try {
        const g = buildShowroomCar(scene, s.classId, s.color, s.look);
        const chassis =
          (g.root.getChildren((n) => n.name.endsWith("_chassis"), true)[0] as TransformNode | undefined) ?? null;
        if (chassis) chassis.rotationQuaternion = new Quaternion();
        this.ghosts.push(g);
        this.chassis.push(chassis);
        this.flags.push(g.model.meshes.map((mesh) => ({ mesh, on: mesh.isEnabled(false) })));
        g.root.setEnabled(false);
        g.suppressShadow(true);
      } catch (e) {
        console.warn("[killcam] ghost car unavailable", i, e);
        this.ghosts.push(null);
        this.chassis.push(null);
        this.flags.push([]);
      }
      this.shown.push(false);
    });
  }

  /** All ghosts (for the warm-up to enable and draw once). */
  get all(): readonly ShowroomCar[] {
    return this.ghosts.filter((g): g is ShowroomCar => g !== null);
  }

  has(i: number): boolean {
    return !!this.ghosts[i];
  }

  show(i: number, on: boolean): void {
    const g = this.ghosts[i];
    if (!g || this.shown[i] === on) return;
    this.shown[i] = on;
    if (on) for (const f of this.flags[i]!) if (f.mesh.isEnabled(false) !== f.on) f.mesh.setEnabled(f.on);
    g.root.setEnabled(on);
    g.suppressShadow(!on);
  }

  hideAll(): void {
    for (let i = 0; i < this.ghosts.length; i++) this.show(i, false);
  }

  /** Poses ghost `i` at a sampled pose: the chassis node carries the recorded car pose, the wheels the steer and roll. */
  pose(i: number, p: CarPose): void {
    const g = this.ghosts[i];
    if (!g) return;
    const chassis = this.chassis[i];
    if (!chassis?.rotationQuaternion) return;
    chassis.position.set(p.x, p.y, p.z);
    chassis.rotationQuaternion.set(p.qx, p.qy, p.qz, p.qw);
    const wheels = g.model.wheels;
    for (let w = 0; w < wheels.length; w++) {
      const v = wheels[w]!;
      v.pivot.rotation.y = w < 2 ? p.steer : 0; // front wheels steer (wheel order: FL, FR, RL, RR as in the live car)
      v.spin.rotation.x = p.spin;
    }
    g.update();
  }

  dispose(): void {
    for (const g of this.ghosts) g?.dispose();
    this.ghosts.length = 0;
  }
}
