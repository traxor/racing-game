// CarCamera: chase camera following the player car (speed-based FOV, shake on hits).
// Browser only: never constructed headless. It is render-only and never feeds back into the sim.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import type { TunnelShape } from "../track/Tunnel";
import type { Car } from "./Car";

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** A car jump larger than this (m) between two camera updates is treated as a cut (snap). */
const CUT_DISTANCE = 8;

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** Signed travel speed (m/s): the velocity's magnitude, negative when reversing. */
function travelSpeed(t: Car): number {
  return (t.renderForwardSpeed < 0 ? -1 : 1) * (t.renderSpeedKmh / 3.6);
}

/** Far plane from the draw-distance setting; the sky (infinite-distance, <= ~870 m to its corners) must stay inside it. */
export function cameraFar(graphics?: Pick<GraphicsConfig, "drawDistance">): number {
  const g = TUNING.graphics;
  return clamp(g.farBase * (graphics?.drawDistance ?? 1), g.farMin, g.farMax);
}

/**
 * Critically damped spring on one axis with velocity feed-forward (exact, frame-rate independent). The feed-forward
 * is the car's own (physically smooth) velocity, not the ideal pose's finite difference: that would make the camera
 * reproduce every twitch of the ideal (yaw changes, distance changes, snapshot kinks online) unfiltered. Only the
 * car's translation is fed forward; the orbit round the car and distance changes go through the spring.
 */
class Spring {
  x = 0;
  v = 0;

  set(x: number, v: number): void {
    this.x = x;
    this.v = v;
  }

  step(ideal: number, vt: number, w: number, dt: number): void {
    // Over this step the target is assumed to have moved at vt and to end at `ideal`, so it started at
    // ideal - vt*dt. The error against that moving reference decays critically damped; any other motion of the
    // ideal (orbit, distance) shows up as error and is filtered instead of passed through.
    const e = this.x - (ideal - vt * dt);
    const vr = this.v - vt;
    const j = vr + w * e;
    const ex = Math.exp(-w * dt);
    this.x = ideal + (e + j * dt) * ex;
    this.v = vt + (vr - w * j * dt) * ex;
  }
}

export class CarCamera {
  readonly camera: FreeCamera;

  /** The car the camera follows (the sandbox can point it at another car). */
  target: Car;
  /** true: update() leaves the camera where it is (the sandbox's free-fly camera moves it). */
  frozen = false;
  /** v38: the kill cam drives the camera (replay/ReplayCamera.ts): update() leaves it alone; releasing the hold snaps back. */
  private held = false;
  /** Maps with tunnels: the chase camera is soft-clamped into the tube while it is inside a tunnel's range, so it never
   *  clips through a wall or the arch on the curve (RaceSession sets it). The springs keep their own unclamped state. */
  tunnel: TunnelShape | null = null;
  private readonly clamped = { x: 0, y: 0, z: 0 };
  /** Incremented on every snap (camera cut): post-processing drops its temporal history. */
  cuts = 0;
  /** Smoothed yaw the camera sits behind (follows the car heading, damped). */
  private yaw = 0;
  private readonly pos = new Vector3();
  /** Car render position at the previous update: the feed-forward is the car's displayed motion, so a paused or
   *  frozen sim (velocity still set, position not moving) does not carry the camera away. */
  private readonly lastCarPos = new Vector3();
  private readonly carVel = new Vector3();
  private readonly look = new Vector3();
  private readonly sp = [new Spring(), new Spring(), new Spring()];
  private readonly sl = [new Spring(), new Spring(), new Spring()];
  private lastFwdSpeed = 0;
  private accelSmooth = 0;
  private readonly ideal = new Vector3();
  private readonly lookIdeal = new Vector3();
  private fov: number = TUNING.camera.baseFov;
  private shakeAmount = 0;
  private shakeTime = 0;
  private boostBlend = 0;
  /** Look back held: the camera sits in front of the car looking back, snapped (no spring, no lag). */
  private lookBack = false;
  /** 0..1, smoothed `drifting` flag: blends the drift lean and FOV in and out (never a step). */
  private driftBlend = 0;
  /** Breakable ice: where the camera holds while the target is sunk (above the ice surface, looking down into the hole). */
  private sunkHold: Vector3 | null = null;
  /** Ground height query (ice surface for the sunk hold); set by the session on frozen-lake maps. */
  groundAt: ((x: number, z: number, nearY: number) => number) | null = null;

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

  /** Ideal pose for the current (render) car state, using `this.yaw` and the speed-dependent distance. */
  private computeIdeal(): void {
    const c = TUNING.camera;
    const t = this.target;
    const p = t.renderPosition;
    const dist =
      c.distance +
      (c.distanceAtTopSpeed - c.distance) * clamp(t.renderSpeedKmh / this.target.spec.maxSpeedKmh, 0, 1.3) +
      clamp(c.accelPull * this.accelSmooth, -0.5, 1.2);
    const sy = Math.sin(this.yaw);
    const cy = Math.cos(this.yaw);
    this.ideal.set(p.x - sy * dist, p.y + c.height, p.z - cy * dist);
    this.lookIdeal.set(p.x + sy * c.lookAhead, p.y + 0.7, p.z + cy * c.lookAhead);
  }

  /** Rear view on/off (the local player's Look back button). Switching snaps the camera, in and out. */
  setLookBack(on: boolean): void {
    if (on === this.lookBack) return;
    this.lookBack = on;
    this.snap();
  }

  /** Jump straight to the ideal pose (after teleport / reset). */
  snap(): void {
    this.cuts++;
    this.yaw = this.target.renderHeading + (this.lookBack ? Math.PI : 0);
    this.accelSmooth = 0;
    this.lastFwdSpeed = travelSpeed(this.target);
    this.lastCarPos.copyFrom(this.target.renderPosition);
    this.computeIdeal();
    const v = this.target.renderVelocity;
    const vel = [v.x, v.y, v.z];
    const id = [this.ideal.x, this.ideal.y, this.ideal.z];
    const li = [this.lookIdeal.x, this.lookIdeal.y, this.lookIdeal.z];
    for (let i = 0; i < 3; i++) {
      this.sp[i]!.set(id[i]!, vel[i]!);
      this.sl[i]!.set(li[i]!, vel[i]!);
    }
    this.pos.copyFrom(this.ideal);
    this.look.copyFrom(this.lookIdeal);
    this.shakeAmount = 0;
    this.boostBlend = this.target.boosting ? 1 : 0;
    this.driftBlend = this.target.drifting ? 1 : 0;
    this.fov = TUNING.camera.baseFov;
    this.apply();
  }

  /** Hit shake, 0..1 (keeps the strongest recent value). */
  shake(amount: number): void {
    this.shakeAmount = Math.max(this.shakeAmount, clamp(amount, 0, 1));
  }

  /** The kill cam takes the camera (true) or gives it back (false: a camera cut back behind the target). */
  hold(on: boolean): void {
    if (on === this.held) return;
    this.held = on;
    if (!on) this.snap();
    else this.cuts++;
  }
  get isHeld(): boolean {
    return this.held;
  }

  update(dt: number): void {
    if (this.frozen || this.held) return;
    const c = TUNING.camera;
    const t = this.target;
    dt = Math.min(dt, 0.1);
    if (dt <= 1e-5) return;

    // Feed-forward: the car's displayed motion this frame. A jump (respawn, retarget) is a camera cut.
    const p = t.renderPosition;
    if (Vector3.DistanceSquared(p, this.lastCarPos) > CUT_DISTANCE * CUT_DISTANCE) {
      this.snap();
      return;
    }
    p.subtractToRef(this.lastCarPos, this.carVel).scaleInPlace(1 / dt);
    this.lastCarPos.copyFrom(p);

    if (t.iceState === "sunk") {
      this.updateSunk(dt);
      return;
    }
    this.sunkHold = null;

    if (this.lookBack) {
      // Rear view: straight to the ideal pose every frame (the springs follow so releasing the button is clean).
      this.yaw = t.renderHeading + Math.PI;
      this.accelSmooth = 0;
      this.lastFwdSpeed = travelSpeed(t);
      this.computeIdeal();
      const id = [this.ideal.x, this.ideal.y, this.ideal.z];
      const li = [this.lookIdeal.x, this.lookIdeal.y, this.lookIdeal.z];
      const vel = [this.carVel.x, this.carVel.y, this.carVel.z];
      for (let i = 0; i < 3; i++) {
        this.sp[i]!.set(id[i]!, vel[i]!);
        this.sl[i]!.set(li[i]!, vel[i]!);
      }
      this.pos.copyFrom(this.ideal);
      this.look.copyFrom(this.lookIdeal);
      this.shakeTime += dt;
      this.shakeAmount = Math.max(0, this.shakeAmount - c.shakeDecay * dt);
      this.apply();
      return;
    }

    // Yaw: follow the car heading, but lean towards the velocity direction when travelling fast so a
    // drift shows the car's side. Damped with rotationLerp.
    const rv = t.renderVelocity;
    // The lean fades in with speed and out as the slip angle approaches 90 degrees (a spin), so it never switches
    // on/off in one frame (a jump in the desired yaw becomes a kick in the camera's orbit).
    // A powerslide leans further (driftLean): the camera follows the travel direction and shows the car's flank.
    this.driftBlend += ((t.drifting ? 1 : 0) - this.driftBlend) * (1 - Math.exp(-c.driftBlendRate * dt));
    const lean = c.velocityLean + (c.driftLean - c.velocityLean) * this.driftBlend;
    let desired = t.renderHeading;
    const planar = Math.hypot(rv.x, rv.z);
    if (planar > 1e-3) {
      const slip = wrapAngle(Math.atan2(rv.x, rv.z) - t.renderHeading);
      const speedW = clamp((planar - 6) / 6, 0, 1);
      desired += slip * lean * speedW * Math.max(0, Math.cos(slip));
    }
    this.yaw += wrapAngle(desired - this.yaw) * (1 - Math.exp(-c.rotationLerp * dt));

    // Smoothed forward acceleration drives a bounded extra pull-back distance.
    // The travel speed, not the forward component: in a slide the forward component drops by cos(slip) and jumps back
    // on the exit, which read as a braking / boost kick in the chase distance.
    const spd = travelSpeed(t);
    const acc = (spd - this.lastFwdSpeed) / dt;
    this.accelSmooth += (acc - this.accelSmooth) * (1 - Math.exp(-4 * dt));
    this.lastFwdSpeed = spd;

    this.computeIdeal();
    const id = [this.ideal.x, this.ideal.y, this.ideal.z];
    const li = [this.lookIdeal.x, this.lookIdeal.y, this.lookIdeal.z];
    const vel = [this.carVel.x, this.carVel.y, this.carVel.z];
    for (let i = 0; i < 3; i++) {
      this.sp[i]!.step(id[i]!, vel[i]!, c.positionOmega, dt);
      this.sl[i]!.step(li[i]!, vel[i]!, c.lookOmega, dt);
    }
    this.pos.set(this.sp[0]!.x, this.sp[1]!.x, this.sp[2]!.x);
    this.look.set(this.sl[0]!.x, this.sl[1]!.x, this.sl[2]!.x);

    // FOV widens with speed and more while boosting
    const maxSpeed = this.target.spec.maxSpeedKmh;
    const speedRatio = clamp(t.renderSpeedKmh / maxSpeed, 0, 1.4);
    this.boostBlend += ((t.boosting ? 1 : 0) - this.boostBlend) * (1 - Math.exp(-6 * dt));
    const targetFov =
      c.baseFov +
      c.maxFovAdd * speedRatio * speedRatio +
      c.boostFovAdd * this.boostBlend +
      c.driftFovAdd * this.driftBlend;
    this.fov += (targetFov - this.fov) * (1 - Math.exp(-4 * dt));
    this.camera.fov = this.fov;

    this.shakeTime += dt;
    this.shakeAmount = Math.max(0, this.shakeAmount - c.shakeDecay * dt);
    this.apply();
  }

  /**
   * The target went under the ice: the camera stops at the surface (it never follows the car under water) and looks down at
   * the car through the hole.
   */
  private updateSunk(dt: number): void {
    const c = TUNING.camera;
    const p = this.target.renderPosition;
    if (!this.sunkHold) {
      const hold = this.pos.clone();
      const surface = this.groundAt ? this.groundAt(p.x, p.z, p.y + 1) : hold.y - 1;
      hold.y = Math.max(hold.y, surface + 0.9);
      this.sunkHold = hold;
    }
    const h = this.sunkHold;
    const id = [h.x, h.y, h.z];
    const li = [p.x, p.y, p.z];
    for (let i = 0; i < 3; i++) {
      this.sp[i]!.step(id[i]!, 0, c.positionOmega * 0.6, dt);
      this.sl[i]!.step(li[i]!, 0, c.lookOmega, dt);
    }
    this.pos.set(this.sp[0]!.x, this.sp[1]!.x, this.sp[2]!.x);
    this.look.set(this.sl[0]!.x, this.sl[1]!.x, this.sl[2]!.x);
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
    if (this.tunnel) {
      const c = this.clamped;
      c.x = this.pos.x + ox;
      c.y = this.pos.y + oy;
      c.z = this.pos.z;
      this.tunnel.clampInside(c);
      this.camera.position.set(c.x, c.y, c.z);
    } else this.camera.position.set(this.pos.x + ox, this.pos.y + oy, this.pos.z);
    this.camera.setTarget(this.look);
  }
}
