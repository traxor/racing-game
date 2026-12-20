// The kill cam's camera (v38): drives the SAME Babylon camera as the chase camera (CarCamera.hold), no second camera and no
// second render. Smooths between frames of one shot and cuts when the shot changes.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { CarCamera } from "../vehicle/CarCamera";
import type { ShotCamera } from "./killCamShot";

export class ReplayCamera {
  private readonly pos = new Vector3();
  private readonly look = new Vector3();
  private readonly tmp = new Vector3();
  private key = "";

  constructor(private readonly chase: CarCamera) {}

  begin(): void {
    this.chase.hold(true);
    this.key = "";
  }

  /** Puts the camera on `shot`. A new `key` (another shot) is a cut: no smoothing across it. */
  apply(shot: ShotCamera, key: string, dt: number): void {
    const cam = this.chase.camera;
    if (key !== this.key || dt <= 0) {
      this.key = key;
      this.pos.set(shot.px, shot.py, shot.pz);
      this.look.set(shot.tx, shot.ty, shot.tz);
      this.chase.cuts++;
    } else {
      const k = 1 - Math.exp(-16 * dt);
      this.pos.x += (shot.px - this.pos.x) * k;
      this.pos.y += (shot.py - this.pos.y) * k;
      this.pos.z += (shot.pz - this.pos.z) * k;
      this.look.x += (shot.tx - this.look.x) * k;
      this.look.y += (shot.ty - this.look.y) * k;
      this.look.z += (shot.tz - this.look.z) * k;
    }
    cam.position.copyFrom(this.pos);
    cam.setTarget(this.tmp.copyFrom(this.look));
    cam.fov = shot.fov;
  }

  end(): void {
    this.chase.hold(false);
  }
}
