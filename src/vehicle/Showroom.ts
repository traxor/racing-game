// Showroom car: the procedural car model of a class at its rest pose, without physics (menu preview, galleries).
// `root` sits on the ground (y = 0, +z front); wheels are at their rest height and can be steered / spun through
// `model.wheels` (pivot.rotation.y = steer, spin.rotation.x = roll angle).
import type { Color3 } from "@babylonjs/core/Maths/math.color";
import type { CarLook } from "./carLook";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { resolveCarSpec } from "./CarClass";
import type { CarClassId, CarSpec } from "./CarClass";
import { buildCarModel } from "./CarModel";
import type { CarModel } from "./CarModel";
import { ContactShadow } from "./ContactShadow";
import type { ContactShadowCar } from "./ContactShadow";
import { restHeightOf, wheelAnchorOf, wheelRestPivotOf } from "./restPose";

export interface ShowroomCar {
  /** parent for placing the car: position.y = 0 puts the tyres on the floor */
  root: TransformNode;
  model: CarModel;
  spec: CarSpec;
  /** Once per frame after moving / turning `root`: keeps the contact shadow (soft blob under the car) under it. The
   *  car's meshes still have to be added to the scene's shadow generator by the owner. */
  update(): void;
  /** Hides (true) or allows (false) the contact shadow blob: a car that is switched off must not leave its blob behind. */
  suppressShadow(on: boolean): void;
  /** removes every mesh, node and material of the car */
  dispose(): void;
}

let showroomCount = 0;

export function buildShowroomCar(scene: Scene, classId: CarClassId, color: Color3, look?: CarLook): ShowroomCar {
  const spec = resolveCarSpec(classId);
  const name = `showroom${showroomCount++}`;
  const rest = restHeightOf(spec);
  // `chassis` plays the physics root of a Car: it hangs at ride height above the ground node
  const root = new TransformNode(`${name}_root`, scene);
  const chassis = new TransformNode(`${name}_chassis`, scene);
  chassis.parent = root;
  chassis.position.y = rest;
  const anchors = [0, 1, 2, 3].map((i) => wheelAnchorOf(spec, i));
  const model = buildCarModel(scene, chassis, name, spec, color, -rest, anchors, {
    weapons: false,
    ...(look ? { look } : {}),
  });
  model.wheels.forEach((w, i) => w.pivot.position.copyFrom(wheelRestPivotOf(spec, i)));
  // Settle world matrices and bounds now so the car is correct before its first frame. Normal frustum culling applies
  // (checked on WebGPU: a moved/rotated showroom car is selected; the probe checks it headless too).
  root.computeWorldMatrix(true);
  for (const m of model.meshes) {
    m.computeWorldMatrix(true);
    m.refreshBoundingInfo({});
  }
  // Contact shadow as on a raced car (browser only: a NullEngine has no canvas). The car stands level on the ground,
  // so the blob's "never grounded" path (level ground one ride height below the car centre) is exact.
  const shadow = scene.getEngine().getRenderingCanvas() ? new ContactShadow(scene, name, spec) : null;
  const up = new Vector3(0, 1, 0);
  const shadowCar: ContactShadowCar = {
    renderPosition: new Vector3(),
    renderForward: new Vector3(0, 0, 1),
    up,
    rideHeight: rest,
    wheelStates: [0, 1, 2, 3].map(() => ({ grounded: false })),
    wheelContact: () => chassis.getAbsolutePosition(),
    wheelNormal: () => up,
    wrecked: false,
  };
  let disposed = false;
  return {
    root,
    model,
    spec,
    suppressShadow(on: boolean): void {
      if (!disposed) shadow?.setSuppressed(on);
    },
    update(): void {
      if (disposed || !shadow) return;
      root.computeWorldMatrix(true);
      chassis.computeWorldMatrix(true);
      shadowCar.renderPosition.copyFrom(chassis.getAbsolutePosition());
      chassis.getDirectionToRef(Vector3.Forward(), shadowCar.renderForward);
      shadow.update(shadowCar);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      shadow?.dispose();
      root.dispose(false, true);
      for (const m of model.materials) m.dispose();
    },
  };
}
