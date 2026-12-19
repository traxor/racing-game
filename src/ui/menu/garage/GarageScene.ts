// GarageScene: the confined room that shows off the player's car behind every menu screen with a car (garage, race setup,
// lobby). Its own small scene next to the map flyover (Backdrop3D owns both: built behind the boot splash, freed when the
// menu is left). The room is garageRoom.ts; this file is the car on its turntable, the camera and the lifecycle.
//
// Space: the turntable centre is the origin, floor at y = 0, the camera looks from +z (and a little +x) toward -z.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { GraphicsConfig } from "../../../app/GraphicsConfig";
import type { AssetLibrary } from "../../../assets/AssetLibrary";
import type { BuildPacing } from "../../../core/slicing";
import { SliceCancelled } from "../../../core/slicing";
import type { CarClassId } from "../../../vehicle/CarClass";
import { buildShowroomCar } from "../../../vehicle/Showroom";
import type { ShowroomCar } from "../../../vehicle/Showroom";
import type { TurntableSpin } from "../turntable";
import { carTurnRadius, garageCamera, REF_CAR_RADIUS } from "./garageCamera";
import type { CarFrame } from "./garageCamera";
import { buildGarageRoom } from "./garageRoom";
import type { GarageRoom } from "./garageRoom";

/** Turntable state: the yaw carries over a rebuild, the framing is the screen's. */
export interface Turntable {
  readonly spin: TurntableSpin;
  frame: CarFrame | null;
}

/** Car spin, rad/s. */
const TURNTABLE_SPIN = 0.4;

export class GarageScene {
  readonly scene: Scene;
  disposed = false;
  private readonly camera: FreeCamera;
  private room: GarageRoom | null = null;
  private car: ShowroomCar | null = null;
  private t = 0;
  private readonly look = new Vector3();

  constructor(
    private readonly engine: AbstractEngine,
    readonly graphics: GraphicsConfig,
    private readonly turntable: Turntable,
  ) {
    this.scene = new Scene(engine);
    this.scene.clearColor = new Color4(0.01, 0.012, 0.016, 1);
    this.camera = new FreeCamera("garageCamera", new Vector3(2.6, 1.7, 6.2), this.scene);
    this.camera.minZ = 0.1;
    this.camera.maxZ = 80;
    this.camera.fov = 0.85;
    this.camera.inputs.clear();
    this.scene.activeCamera = this.camera;
  }

  /** Builds the room; resolves true when it can render, false when disposed meanwhile. */
  async build(assets: AssetLibrary | null, pacing: BuildPacing): Promise<boolean> {
    try {
      const room = await buildGarageRoom(this.scene, this.camera, this.graphics, assets, pacing);
      if (this.disposed) {
        room.dispose();
        return false;
      }
      this.room = room;
    } catch (e) {
      if (e instanceof SliceCancelled) return false;
      throw e;
    }
    this.placeCamera(0);
    return true;
  }

  /** Puts this car on the turntable; a paint change only repaints it, the same car again does nothing. */
  setCar(classId: CarClassId, color: readonly [number, number, number]): void {
    if (this.disposed || !this.room) return;
    const c = new Color3(color[0], color[1], color[2]);
    if (this.car?.spec.classId === classId) {
      (this.car.model.materials[0] as PBRMaterial).albedoColor = c; // materials[0] is the paint (CarModel)
      return;
    }
    if (this.car) this.room.removeCar(this.car);
    this.car?.dispose();
    this.car = buildShowroomCar(this.scene, classId, c);
    this.room.addCar(this.car);
  }

  /** Turns the car, moves the camera and renders one frame. */
  frame(dt: number): void {
    if (this.disposed || !this.room) return;
    const step = Math.min(dt, 0.1);
    this.t += step;
    this.turntable.spin.advance(step, TURNTABLE_SPIN);
    const yaw = this.turntable.spin.yaw;
    if (this.car) {
      this.car.root.position.y = this.room.carFloorY;
      this.car.root.rotation.y = yaw;
      this.car.update();
    }
    this.placeCamera(this.t);
    this.room.update(step, this.t, yaw);
    this.scene.render();
  }

  private placeCamera(t: number): void {
    const shot = garageCamera(
      this.turntable.frame,
      this.engine.getAspectRatio(this.camera),
      t,
      this.room?.carFloorY ?? 0,
      this.car ? carTurnRadius(this.car.spec.length, this.car.spec.width) : REF_CAR_RADIUS,
    );
    this.camera.fov = shot.fov;
    this.camera.position.set(...shot.position);
    this.look.set(...shot.look);
    this.camera.setTarget(this.look);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.car?.dispose();
    this.car = null;
    this.room?.dispose();
    this.room = null;
    this.scene.dispose();
  }
}
