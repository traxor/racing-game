// CarCamera: chase camera following the player car (speed-based FOV, shake on hits).
// Browser only: never constructed headless. It is render-only and never feeds back into the sim.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import type { Car } from "./Car";

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** Far plane from the draw-distance setting; the sky (infinite-distance, <= ~870 m to its corners) must stay inside it. */
export function cameraFar(graphics?: Pick<GraphicsConfig, "drawDistance">): number {
  const g = TUNING.graphics;
  return clamp(g.farBase * (graphics?.drawDistance ?? 1), g.farMin, g.farMax);
}

export class CarCamera {
  readonly camera: FreeCamera;

  /** The car the camera follows (the sandbox can point it at another car). */
  target: Car;
  /** true: update() leaves the camera where it is (the sandbox's free-fly camera moves it). */
  frozen = false;
  /** Incremented on every snap (camera cut): post-processing drops its temporal history. */
  cuts = 0;
  /** Smoothed yaw the camera sits behind (follows the car heading, damped). */
  private yaw = 0;
  private readonly pos = new Vector3();
  private readonly look = new Vector3();
  private readonly ideal = new Vector3();
  private readonly lookIdeal = new Vector3();
  private fov: number = TUNING.camera.baseFov;
  private shakeAmount = 0;
  private shakeTime = 0;
  private boostBlend = 0;

  constructor(scene: Scene, target: Car, graphics?: GraphicsConfig) {
    this.target = target;
    this.camera = new FreeCamera("carCamera", new Vector3(0, 3, -8), scene);
    this.camera.minZ = 0.2;
    this.camera.maxZ = cameraFar(graphics);
    this.camera.fov = TUNING.camera.baseFov;
    this.camera.inputs.clear(); // never user controlled
    scene.activeCamera = this.camera;
    this.snap();
  }

  /** Live graphics change: new far plane for the draw distance. */
  setGraphics(graphics: Pick<GraphicsConfig, "drawDistance">): void {
    this.camera.maxZ = cameraFar(graphics);
  }

  /** Ideal pose for the current car state, using `this.yaw`. */
  private computeIdeal(): void {
    const c = TUNING.camera;
    const t = this.target;
    const sy = Math.sin(this.yaw);
    const cy = Math.cos(this.yaw);
    this.ideal.set(t.position.x - sy * c.distance, t.position.y + c.height, t.position.z - cy * c.distance);
    this.lookIdeal.set(t.position.x + sy * c.lookAhead, t.position.y + 0.7, t.position.z + cy * c.lookAhead);
  }

  /** Jump straight to the ideal pose (after teleport / reset). */
  snap(): void {
    this.cuts++;
    this.yaw = this.target.heading;
    this.computeIdeal();
    this.pos.copyFrom(this.ideal);
    this.look.copyFrom(this.lookIdeal);
    this.shakeAmount = 0;
    this.boostBlend = this.target.boosting ? 1 : 0;
    this.fov = TUNING.camera.baseFov;
    this.apply();
  }

  /** Hit shake, 0..1 (keeps the strongest recent value). */
  shake(amount: number): void {
    this.shakeAmount = Math.max(this.shakeAmount, clamp(amount, 0, 1));
  }

  update(dt: number): void {
    if (this.frozen) return;
    const c = TUNING.camera;
    const t = this.target;
    dt = Math.min(dt, 0.1);

    // Yaw: follow the car heading, but lean towards the velocity direction when travelling fast so a
    // drift shows the car's side. Damped with rotationLerp.
    let desired = t.heading;
    const planar = Math.hypot(t.velocity.x, t.velocity.z);
    if (planar > 8 && t.forwardSpeed > 0) {
      const velYaw = Math.atan2(t.velocity.x, t.velocity.z);
      desired += wrapAngle(velYaw - t.heading) * 0.35;
    }
    this.yaw += wrapAngle(desired - this.yaw) * (1 - Math.exp(-c.rotationLerp * dt));

    this.computeIdeal();
    const kp = 1 - Math.exp(-c.positionLerp * dt);
    Vector3.LerpToRef(this.pos, this.ideal, kp, this.pos);
    Vector3.LerpToRef(this.look, this.lookIdeal, 1 - Math.exp(-c.positionLerp * 1.6 * dt), this.look);

    // FOV widens with speed and more while boosting
    const maxSpeed = TUNING.car.maxSpeedKmh;
    const speedRatio = clamp(t.speedKmh / maxSpeed, 0, 1.4);
    this.boostBlend += ((t.boosting ? 1 : 0) - this.boostBlend) * (1 - Math.exp(-6 * dt));
    const targetFov = c.baseFov + c.maxFovAdd * speedRatio * speedRatio + c.boostFovAdd * this.boostBlend;
    this.fov += (targetFov - this.fov) * (1 - Math.exp(-4 * dt));
    this.camera.fov = this.fov;

    this.shakeTime += dt;
    this.shakeAmount = Math.max(0, this.shakeAmount - c.shakeDecay * dt);
    this.apply();
  }

  private apply(): void {
    const c = TUNING.camera;
    let ox = 0;
    let oy = 0;
    if (this.shakeAmount > 0.001) {
      const a = this.shakeAmount * this.shakeAmount * c.shakeMaxOffset;
      const t = this.shakeTime * 47;
      ox = (Math.sin(t * 1.3) + Math.sin(t * 2.9 + 1.7)) * 0.5 * a;
      oy = (Math.sin(t * 1.9 + 0.4) + Math.sin(t * 3.7)) * 0.5 * a;
    }
    this.camera.position.set(this.pos.x + ox, this.pos.y + oy, this.pos.z);
    this.camera.setTarget(this.look);
  }
}
