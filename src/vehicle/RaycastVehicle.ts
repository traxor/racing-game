// RaycastVehicle: per-wheel raycast suspension, grip, steering, drift and boost forces on top of Havok.
//
// One ray per wheel is cast down the chassis' local -Y against the GROUND group only. Each grounded
// wheel gets a spring/damper force along the ground normal, a lateral grip force (cancels sideways
// velocity at the contact, capped by mu * load so it can slide) and its share of the drive / brake
// force. Everything is applied as impulses (force * dt) at world points; Havok integrates them in the
// next physics step. All numbers come from the car's CarSpec (this.spec resolved per class).
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import type { Scene } from "@babylonjs/core/scene";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { TUNING } from "../config/tuning";
import { suspensionFullLength } from "./CarClass";
import type { CarSpec } from "./CarClass";
import { isRoadHit } from "../track/RoadSurface";
import { CollisionGroup } from "../types";
import type { InputState } from "../types";
import type { VehicleState } from "./CarState";
import { NEUTRAL_MODS } from "./Damage";
import type { DamageMods } from "./Damage";

/** The V2 engine's raycast entry point (the barrel's IPhysicsEngine type does not list it). */
interface RaycastEngine {
  raycastToRef(from: Vector3, to: Vector3, result: PhysicsRaycastResult, query?: { collideWith?: number }): void;
}

export interface WheelState {
  grounded: boolean;
  /** The wheel ray hit the terrain instead of the road (only meaningful while grounded). */
  offRoad: boolean;
  /** 0 (fully extended) .. 1 (fully compressed over the travel range). */
  compression: number;
  steerAngle: number;
  spin: number;
  localAnchor: Vector3;
}

const FRONT = [true, true, false, false];

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export class RaycastVehicle {
  readonly wheels: WheelState[] = [];
  boostTimeLeft = 0;
  wheelsGrounded = 0;
  /** Grounded wheels on the terrain (not the road). */
  wheelsOffRoad = 0;
  drifting = false;
  /** Seconds spent on the side / roof and nearly still (Car flips the car back when this is long enough). */
  flippedTime = 0;

  private readonly physics: RaycastEngine;
  private readonly body: PhysicsBody;
  private readonly chassis: TransformNode;
  private readonly ray = new PhysicsRaycastResult();
  private readonly prevLen: number[] = [0, 0, 0, 0];
  private steer = 0;
  private driftBlend = 0;
  private readonly gravity = Math.abs(TUNING.sim.gravity);

  // scratch
  private readonly vel = new Vector3();
  private readonly angVel = new Vector3();
  private readonly fwd = new Vector3();
  private readonly right = new Vector3();
  private readonly up = new Vector3();
  private readonly com = new Vector3();
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly rel = new Vector3();
  private readonly vP = new Vector3();
  private readonly n = new Vector3();
  private readonly f = new Vector3();
  private readonly r = new Vector3();
  private readonly force = new Vector3();
  private readonly point = new Vector3();
  private readonly tmp = new Vector3();
  private readonly contact: Vector3[] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private readonly normals: Vector3[] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private readonly loads = [0, 0, 0, 0];
  private readonly comLocal: Vector3;
  private readonly spec: CarSpec;

  constructor(scene: Scene, body: PhysicsBody, chassis: TransformNode, spec: CarSpec) {
    this.spec = spec;
    this.comLocal = new Vector3(0, spec.centerOfMassY, 0);
    this.physics = scene.getPhysicsEngine() as unknown as RaycastEngine;
    this.body = body;
    this.chassis = chassis;
    const c = this.spec;
    const anchorY = c.anchorY;
    for (let i = 0; i < 4; i++) {
      const x = i % 2 === 0 ? -c.trackHalf : c.trackHalf;
      const z = FRONT[i] ? c.wheelBaseHalf : -c.wheelBaseHalf;
      this.wheels.push({
        grounded: false,
        offRoad: false,
        compression: 0,
        steerAngle: 0,
        spin: 0,
        localAnchor: new Vector3(x, anchorY, z),
      });
    }
  }

  get boosting(): boolean {
    return this.boostTimeLeft > 0;
  }

  /** World-space ground contact point of wheel i (valid while `wheels[i].grounded`; read-only, do not mutate). */
  contactPoint(i: number): Vector3 {
    return this.contact[i]!;
  }

  /** World-space ground normal at wheel i's contact (valid while `wheels[i].grounded`; read-only). */
  groundNormal(i: number): Vector3 {
    return this.normals[i]!;
  }

  /** Full droop length from the anchor to the wheel centre. */
  get fullLength(): number {
    return suspensionFullLength(this.spec);
  }

  resetState(): void {
    this.boostTimeLeft = 0;
    this.flippedTime = 0;
    this.steer = 0;
    this.driftBlend = 0;
    this.drifting = false;
    this.wheelsGrounded = 0;
    this.wheelsOffRoad = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.grounded = false;
      w.offRoad = false;
      w.steerAngle = 0;
      w.compression = 0;
      this.prevLen[i] = 0;
    }
  }

  /** The state that carries over between ticks (everything else is recomputed in update() before use). */
  getState(): VehicleState {
    return {
      steer: this.steer,
      driftBlend: this.driftBlend,
      boostTimeLeft: this.boostTimeLeft,
      flippedTime: this.flippedTime,
      drifting: this.drifting,
      prevLen: [this.prevLen[0]!, this.prevLen[1]!, this.prevLen[2]!, this.prevLen[3]!],
    };
  }

  setState(s: VehicleState): void {
    this.steer = s.steer;
    this.driftBlend = s.driftBlend;
    this.boostTimeLeft = s.boostTimeLeft;
    this.flippedTime = s.flippedTime;
    this.drifting = s.drifting;
    for (let i = 0; i < 4; i++) this.prevLen[i] = s.prevLen[i];
  }

  /**
   * Replica: casts the wheel rays at the chassis' current pose and fills the per-wheel state (grounded, compression,
   * contact point/normal, offRoad, steerAngle) plus wheelsGrounded/wheelsOffRoad, without applying any force or
   * touching the simulation state (suspension damper memory, drift, boost). `steer` = the car's smoothed steer angle.
   */
  probe(steer: number): void {
    const c = this.spec;
    const q = this.chassis.rotationQuaternion as Quaternion;
    const pos = this.chassis.position;
    Vector3.Up().rotateByQuaternionToRef(q, this.up);
    const L0 = this.fullLength;
    const rayLen = L0 + c.wheelRadius;
    const ray = this.ray;
    let grounded = 0;
    let offRoadWheels = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i]!;
      w.steerAngle = FRONT[i] ? steer : 0;
      w.localAnchor.rotateByQuaternionToRef(q, this.from);
      this.from.addInPlace(pos);
      this.to.copyFrom(this.up).scaleInPlace(-rayLen).addInPlace(this.from);
      ray.reset(this.from, this.to);
      this.physics.raycastToRef(this.from, this.to, ray, { collideWith: CollisionGroup.GROUND });
      if (!ray.hasHit) {
        w.grounded = false;
        w.offRoad = false;
        w.compression = 0;
        continue;
      }
      const len = clamp(ray.hitDistance - c.wheelRadius, 0.02, L0);
      w.grounded = true;
      w.offRoad = !isRoadHit(ray.body, ray.hitPointWorld.x, ray.hitPointWorld.z);
      if (w.offRoad) offRoadWheels++;
      w.compression = clamp((L0 - len) / (2 * c.suspensionTravel), 0, 1);
      this.normals[i]!.copyFrom(ray.hitNormalWorld);
      this.contact[i]!.copyFrom(ray.hitPointWorld);
      grounded++;
    }
    this.wheelsGrounded = grounded;
    this.wheelsOffRoad = offRoadWheels;
  }

  /** One tick of forces. `mods` = handling multipliers from part damage (Damage.ts handlingMods). */
  update(dt: number, input: InputState, mods: Readonly<DamageMods> = NEUTRAL_MODS): void {
    const c = this.spec;
    const q = this.chassis.rotationQuaternion as Quaternion;
    const pos = this.chassis.position;
    const body = this.body;
    body.getLinearVelocityToRef(this.vel);
    body.getAngularVelocityToRef(this.angVel);
    const vel = this.vel;
    Vector3.Right().rotateByQuaternionToRef(q, this.right);
    Vector3.Up().rotateByQuaternionToRef(q, this.up);
    Vector3.Forward().rotateByQuaternionToRef(q, this.fwd);
    this.comLocal.rotateByQuaternionToRef(q, this.com);
    this.com.addInPlace(pos);

    const speed = vel.length();
    const maxSpeed = c.maxSpeedKmh / 3.6; // undamaged: steering speed sensitivity
    const topSpeed = maxSpeed * mods.topSpeed; // the speed limit after engine damage
    const boostMax = (c.boostMaxSpeedKmh / 3.6) * mods.boostMax;
    const boosting = this.boostTimeLeft > 0;

    // ------------------------------------------------ steering angle (speed sensitive, smoothed)
    const speedRatio = clamp(speed / maxSpeed, 0, 1);
    const maxAngle =
      (c.steerAngleAtTopSpeed + (c.maxSteerAngle - c.steerAngleAtTopSpeed) * (1 - Math.pow(speedRatio, c.steerCurve))) * mods.steerAngle;
    // damaged front wheels: a steady pull toward the bent side plus a small wobble (a pure function of position)
    const dmgWobble = mods.steerWobble > 0 ? mods.steerWobble * clamp(speed / 15, 0, 1) * Math.sin(pos.x * 0.61 + pos.z * 0.83) : 0;
    const targetSteer = (clamp(input.steer, -1, 1) + mods.steerBias + dmgWobble) * maxAngle;
    this.steer += (targetSteer - this.steer) * (1 - Math.exp(-c.steerSpeed * mods.steerSpeed * dt));

    // ------------------------------------------------ suspension rays
    const L0 = this.fullLength;
    const rayLen = L0 + c.wheelRadius;
    const ray = this.ray;
    let grounded = 0;
    let offRoadWheels = 0;
    let totalLoad = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.localAnchor.rotateByQuaternionToRef(q, this.from);
      this.from.addInPlace(pos);
      this.to.copyFrom(this.up).scaleInPlace(-rayLen).addInPlace(this.from);
      ray.reset(this.from, this.to);
      this.physics.raycastToRef(this.from, this.to, ray, { collideWith: CollisionGroup.GROUND });
      if (!ray.hasHit) {
        w.grounded = false;
        w.offRoad = false;
        w.compression = 0;
        this.loads[i] = 0;
        this.prevLen[i] = L0;
        continue;
      }
      const dist = ray.hitDistance;
      const len = clamp(dist - c.wheelRadius, 0.02, L0);
      const x = L0 - len; // spring compression, metres
      const rate = (this.prevLen[i] - len) / dt; // compression speed
      this.prevLen[i] = len;
      let load = c.springStiffness * x + c.springDamping * rate;
      if (load < 0) load = 0;
      w.grounded = true;
      w.offRoad = !isRoadHit(ray.body, ray.hitPointWorld.x, ray.hitPointWorld.z);
      if (w.offRoad) offRoadWheels++;
      w.compression = clamp(x / (2 * c.suspensionTravel), 0, 1);
      this.normals[i].copyFrom(ray.hitNormalWorld);
      this.contact[i].copyFrom(ray.hitPointWorld);
      this.loads[i] = load;
      totalLoad += load;
      grounded++;
      // spring force along the ground normal at the contact point
      this.force.copyFrom(this.normals[i]).scaleInPlace(load * dt);
      body.applyImpulse(this.force, this.contact[i]);
    }
    this.wheelsGrounded = grounded;
    this.wheelsOffRoad = offRoadWheels;
    if (this.up.y < 0.35 && speed < 4) this.flippedTime += dt;
    else this.flippedTime = 0;

    // ------------------------------------------------ drag + downforce at the centre of mass
    if (speed > 0.01) {
      const drag = c.airDrag * speed; // F = airDrag * v^2 opposing velocity
      this.force.copyFrom(vel).scaleInPlace(-drag * dt);
      body.applyImpulse(this.force, this.com);
    }
    if (grounded > 0) {
      this.force.copyFrom(this.up).scaleInPlace(-c.downforce * speed * speed * dt);
      body.applyImpulse(this.force, this.com);
    }

    if (grounded === 0) {
      this.drifting = false;
      this.driftBlend = Math.max(0, this.driftBlend - c.driftBlendRate * dt);
      this.boostTimeLeft = Math.max(0, this.boostTimeLeft - dt);
      for (let i = 0; i < 4; i++) this.wheels[i].steerAngle = FRONT[i] ? this.steer : 0;
      return;
    }

    // ------------------------------------------------ ground frame
    // average ground normal weighted by load
    this.n.set(0, 0, 0);
    for (let i = 0; i < 4; i++) if (this.wheels[i].grounded) this.n.addInPlace(this.normals[i].scale(this.loads[i] + 1));
    this.n.normalize();
    // forward projected on the ground plane
    const gf = this.tmp.copyFrom(this.fwd);
    gf.subtractInPlace(this.n.scale(Vector3.Dot(gf, this.n)));
    gf.normalize();
    const fwdSpeed = Vector3.Dot(vel, gf);

    // ------------------------------------------------ drift state
    const wantDrift = input.drift && speed * 3.6 > c.driftMinSpeedKmh;
    this.drifting = wantDrift && grounded >= 2;
    const dTarget = this.drifting ? 1 : 0;
    this.driftBlend += clamp(dTarget - this.driftBlend, -c.driftBlendRate * dt, c.driftBlendRate * dt);

    // ------------------------------------------------ longitudinal command
    const throttle = clamp(input.throttle, 0, 1);
    const brake = clamp(input.brake, 0, 1);
    const dragN = c.airDrag * speed * speed;
    const rollN = c.rollingResistance * totalLoad;
    // off the asphalt: the speed limit blends towards the off-road limit by the fraction of grounded wheels off-road
    const off = c.offRoad;
    const offFrac = grounded > 0 ? offRoadWheels / grounded : 0;
    const offLimit = (off.maxSpeedKmh / 3.6) * mods.topSpeed * (boosting ? boostMax / topSpeed : 1);
    const baseLimit = boosting ? boostMax : topSpeed;
    const limit = baseLimit + (Math.min(baseLimit, offLimit) - baseLimit) * offFrac;
    // thrust available to hold the speed limit (compensates drag so top speed converges to the limit)
    const fLimitFwd = Math.max(0, dragN + rollN + c.mass * c.limiterGain * (limit - fwdSpeed));
    const reverseMax = c.reverseMaxSpeedKmh / 3.6;
    const fLimitRev = Math.max(0, dragN + rollN + c.mass * c.limiterGain * (reverseMax + fwdSpeed));

    let drive = 0; // signed force along the wheel direction, summed over all wheels
    let braking = false; // drive is a brake (must not reverse the wheel velocity)
    let neutral = false;
    if (throttle > 0 && brake === 0 && fwdSpeed > -1) {
      drive = Math.min(c.engineForce * mods.drive * throttle * (1 - c.driftEngineCut * this.driftBlend), fLimitFwd);
    } else if (brake > 0 && throttle === 0 && fwdSpeed <= 0.8) {
      drive = -Math.min(c.reverseForce * brake, fLimitRev);
    } else if (brake > 0 && fwdSpeed > 0.8) {
      drive = -c.brakeForce * brake;
      braking = true;
    } else if (throttle > 0 && fwdSpeed <= -1) {
      drive = c.brakeForce * throttle;
      braking = true;
    } else if (throttle === 0 && brake === 0) {
      neutral = true;
    } else {
      neutral = true; // both pedals: hold
    }
    if (boosting) {
      const fade = clamp(this.boostTimeLeft / c.boostFadeTime, 0, 1);
      const room = clamp((boostMax - fwdSpeed) / 6, 0, 1);
      drive += c.boostForce * mods.boostForce * fade * room;
    }
    if (fwdSpeed > limit) {
      // above the limit (boost ended, or running onto the grass): bleed the excess off
      drive -= c.mass * (c.overspeedDrag + off.rollingDrag * offFrac) * (fwdSpeed - limit);
      if (drive < -c.mass * 40) drive = -c.mass * 40;
    }

    // rough ground: a small steering noise on the front wheels, a pure function of position (deterministic)
    const wobble =
      offFrac > 0
        ? off.wobble * offFrac * clamp(speed / 15, 0, 1) * (0.6 * Math.sin(pos.x * 0.37 + pos.z * 0.53) + 0.4 * Math.sin(pos.x * 1.3 - pos.z * 0.9))
        : 0;
    const groundedShare = grounded / 4;
    const driveTotal = drive * groundedShare;
    const driftYaw = this.driftBlend;

    // ------------------------------------------------ per-wheel forces
    const lift = c.gripLift;
    let sumLoad = 0;
    for (let i = 0; i < 4; i++) if (this.wheels[i].grounded) sumLoad += this.loads[i];
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const front = FRONT[i];
      w.steerAngle = front ? this.steer + wobble : 0;
      if (!w.grounded) continue;
      const N = this.loads[i];
      const n = this.normals[i];
      // wheel axes on the ground plane
      const cs = Math.cos(w.steerAngle);
      const sn = Math.sin(w.steerAngle);
      this.f.copyFrom(this.fwd).scaleInPlace(cs).addInPlace(this.right.scale(sn));
      this.f.subtractInPlace(n.scale(Vector3.Dot(this.f, n)));
      this.f.normalize();
      this.r.copyFrom(this.right).scaleInPlace(cs).subtractInPlace(this.fwd.scale(sn));
      this.r.subtractInPlace(n.scale(Vector3.Dot(this.r, n)));
      this.r.normalize();

      // contact point velocity
      this.contact[i].subtractToRef(this.com, this.rel);
      Vector3.CrossToRef(this.angVel, this.rel, this.vP);
      this.vP.addInPlace(vel);
      const vLong = Vector3.Dot(this.vP, this.f);
      const vLat = Vector3.Dot(this.vP, this.r);
      const wheelMass = N / this.gravity;

      // lateral grip
      const gripBase = front ? c.frontGrip : c.rearGrip;
      const muBase = front ? c.frontMu : c.rearMu;
      let grip = gripBase;
      let mu = muBase;
      if (!front) {
        grip = gripBase + (c.driftRearGrip - gripBase) * this.driftBlend;
        mu = muBase + (c.driftRearMu - muBase) * this.driftBlend;
      }
      if (!front) {
        grip *= mods.rearGrip;
        mu *= mods.rearMu;
      }
      grip *= mods.wheelGrip[i];
      mu *= mods.wheelGrip[i];
      if (w.offRoad) {
        grip *= off.gripFactor;
        mu *= off.gripFactor;
      }
      let fLat = -vLat * grip * wheelMass;
      const maxLat = mu * N;
      fLat = clamp(fLat, -maxLat, maxLat);

      // longitudinal
      let fLong: number;
      const share = sumLoad > 0 ? N / sumLoad : 0.25;
      if (neutral) {
        // engine braking, fading into a parking brake at very low speed
        const eb = c.engineBraking * 0.25 * groundedShare;
        fLong = clamp(-vLong * wheelMass * c.holdGain, -eb, eb);
      } else if (braking) {
        const want = driveTotal * share;
        const maxStop = (wheelMass * Math.abs(vLong)) / dt;
        // brake force opposes the wheel's motion and never reverses it
        fLong = -Math.sign(vLong) * Math.min(Math.abs(want), maxStop);
      } else {
        fLong = driveTotal * share;
      }
      // rolling resistance
      if (!neutral) {
        const rr = c.rollingResistance * N;
        fLong -= clamp(vLong * wheelMass / dt, -rr, rr);
      }
      // a damaged wheel drags (the car pulls toward it)
      const wd = mods.wheelDrag[i];
      if (wd > 0) {
        const dr = wd * N;
        fLong -= clamp((vLong * wheelMass) / dt, -dr, dr);
      }

      this.force.copyFrom(this.f).scaleInPlace(fLong).addInPlace(this.r.scale(fLat)).scaleInPlace(dt);
      this.point.copyFrom(n).scaleInPlace(lift).addInPlace(this.contact[i]);
      body.applyImpulse(this.force, this.point);
    }

    // ------------------------------------------------ drift yaw-rate controller
    // Rear grip is reduced while drifting; this PD term steers the yaw rate towards a target set by
    // the steering input, so a drift is a controllable slide (and counter-steer / releasing steer
    // damps a spin-out) rather than a runaway oversteer.
    if (driftYaw > 0) {
      const wy = Vector3.Dot(this.angVel, this.up);
      const target = clamp(input.steer, -1, 1) * c.driftYawRate * clamp(speed / 20, 0, 1);
      const alpha = clamp(c.driftYawGain * (target - wy), -c.driftYawMaxAccel, c.driftYawMaxAccel) * driftYaw;
      const inertiaYaw = (c.mass * (c.width * c.width + c.length * c.length)) / 12 * c.yawInertiaScale;
      this.tmp.copyFrom(this.up).scaleInPlace(inertiaYaw * alpha * dt);
      body.applyAngularImpulse(this.tmp);
    }

    this.boostTimeLeft = Math.max(0, this.boostTimeLeft - dt);
  }
}
