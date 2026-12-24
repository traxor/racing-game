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
import { isIceBody, isIceSheetBody, isRampBody, isSolidGround, surfaceOfHit } from "../track/RoadSurface";
import type { WheelSurface } from "../track/RoadSurface";
import { CollisionGroup, GROUND_QUERY } from "../types";
import type { IceHoleQuery } from "../race/IceHoles";
import type { InputState } from "../types";
import type { VehicleState } from "./CarState";
import { NEUTRAL_MODS } from "./Damage";
import type { DamageMods } from "./Damage";
import {
  DRIFT_ENTERING,
  DRIFT_EXITING,
  driftTargetSlip,
  gripYawRate,
  isDriftActive,
  newDriftPhaseState,
  stepDriftPhase,
  tyreLoadFactor,
} from "./driftModel";
import type { DriftPhaseState, DriftStepInput } from "./driftModel";
import { iceWheelGrip, iceWheelTraction } from "./iceGrip";
import { wetBlend, wetWheelGrip, wetWheelTraction, wheelWetness } from "./wetGrip";

/** Read-only unit axes for rotateByQuaternionToRef (it never writes to its source): no Vector3.Up() allocation per call. */
const AXIS_RIGHT: Readonly<Vector3> = new Vector3(1, 0, 0);
const AXIS_UP: Readonly<Vector3> = new Vector3(0, 1, 0);
const AXIS_FORWARD: Readonly<Vector3> = new Vector3(0, 0, 1);
const DEG = Math.PI / 180;

/** The V2 engine's raycast entry point (the barrel's IPhysicsEngine type does not list it). */
interface RaycastEngine {
  raycastToRef(from: Vector3, to: Vector3, result: PhysicsRaycastResult, query?: { collideWith?: number }): void;
}

export interface WheelState {
  grounded: boolean;
  /** The wheel ray hit the terrain instead of the road (only meaningful while grounded). Ice-lane wheels are not off-road. */
  offRoad: boolean;
  /** What the wheel stands on (only meaningful while grounded): asphalt, the ploughed ice lane, wet / puddle road, or off-road (snow / grass). */
  surface: WheelSurface;
  /** 0..1 how wet the surface under the wheel is (rain on asphalt, 1 on wet / puddle ranges; v31 WP5). */
  wet: number;
  /** Off-road on the lake's ice sheet (snow over ice: skid marks and audio look at it; handling is plain snow). */
  iceSheet: boolean;
  /** 0 (fully extended) .. 1 (fully compressed over the travel range). */
  compression: number;
  steerAngle: number;
  spin: number;
  localAnchor: Vector3;
}

const FRONT = [true, true, false, false];
const UNIT_GRIP: readonly number[] = [1, 1, 1, 1];

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export class RaycastVehicle {
  readonly wheels: WheelState[] = [];
  boostTimeLeft = 0;
  /** Seconds left of the Torque perk push after a clean drift exit (CarPerk.driftExitPush). */
  private pushLeft = 0;
  wheelsGrounded = 0;
  /** Grounded wheels on the terrain (not the road). */
  wheelsOffRoad = 0;
  /** Grounded wheels on the ploughed ice lane (docs/PLAN-v8-snow.md WP1). */
  wheelsOnIce = 0;
  drifting = false;
  /** Grounded wheels whose ray hit a ramp (ramps are road too). */
  wheelsOnRamp = 0;
  /** In-air levelling on (Car turns it off while a missile knock grace runs, so the tumble stays). */
  airAssist = true;
  /** Lateral grip multiplier of the knock slide after a blast (1 = none; Car sets it each tick). Not applied to drive / brake force. */
  knockGrip = 1;
  /** The road's wetness 0..1 (rain, v31 WP5; Car sets it each tick from the session's weather). */
  wetness = 0;
  /** A course phase's surface under the car this tick (null: none); replaces a road wheel's surface in `classify`. */
  phaseSurface: "asphalt" | "ice" | "wet" | "puddle" | null = null;
  /** Mean oily level of the four wheels, 0..1, and whether a wheel is in a slick now (Car sets them each tick; TUNING.weapons.oil). */
  oilLevel = 0;
  oilInSlick = false;
  /** Seconds spent on the side / roof and nearly still (Car flips the car back when this is long enough). */
  flippedTime = 0;

  private readonly physics: RaycastEngine;
  private readonly body: PhysicsBody;
  private readonly chassis: TransformNode;
  private readonly ray = new PhysicsRaycastResult();
  private readonly prevLen: number[] = [0, 0, 0, 0];
  private steer = 0;
  /** The smoothed steering angle (a near car on the client takes the server's between snapshots, net/nearCars.ts). */
  setSteerAngle(a: number): void {
    this.steer = a;
  }
  private driftBlend = 0;
  private readonly dp: DriftPhaseState = newDriftPhaseState();
  private readonly gravity = Math.abs(TUNING.sim.gravity);
  /** Last non-ramp ground normal (load-weighted) while grounded: the in-air levelling target. */
  private readonly airUp = new Vector3(0, 1, 0);
  /** Body inertia (kg m^2) about the chassis' right (pitch), up (yaw) and forward (roll) axes, as Car sets it. */
  private readonly inertiaPitch: number;
  private readonly inertiaYaw: number;
  private readonly inertiaRoll: number;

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
  private readonly rg = new Vector3(); // drift: ground-plane right axis, then the velocity's right
  private readonly vg = new Vector3(); // drift: planar velocity
  /** A scaled copy, consumed by the very next add / subtract (stands in for a per-tick `.scale()` allocation). */
  private readonly sc = new Vector3();
  /** The drift phase machine's input, refilled field by field every tick (stepDriftPhase never keeps it). */
  private readonly stepIn: DriftStepInput = {
    drift: false,
    steer: 0,
    throttle: 0,
    brake: 0,
    speedKmh: 0,
    grounded: 0,
    beta: 0,
    targetBeta: 0,
    yawErr: 0,
    dt: 0,
  };
  private readonly contact: Vector3[] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private readonly normals: Vector3[] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private readonly loads = [0, 0, 0, 0];
  // ground guard, per lower body corner (same order as the wheels): where it is, the ground normal under it, the speed it must
  // leave the ground with, the impulse so far, and whether it is close enough to matter this tick
  private readonly guardAt: Vector3[] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private readonly guardN: Vector3[] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private readonly guardV = [0, 0, 0, 0];
  private readonly guardJ = [0, 0, 0, 0];
  private readonly guardOn = [false, false, false, false];
  /** The strongest ground guard impulse of this tick (N s, 0 = none), where it struck and the ground's normal there. */
  guardHit = 0;
  readonly guardHitPoint = new Vector3();
  readonly guardHitNormal = new Vector3();
  /** The guard left the ground to Havok this tick although the body may be at it (tilted, slow, a step, a steep face, a ramp). */
  guardRefused = false;
  private readonly comLocal: Vector3;
  private readonly spec: CarSpec;
  /** The off-road numbers in force: the class's, or its snow version on alpine maps (setSnowSurface). */
  private off: CarSpec["offRoad"];
  /** Fraction of the grounded wheels on ice in the last tick (steering return reads it before the rays are cast). */
  private iceFrac = 0;
  /** Mean wetness of the grounded wheels in the last tick (0 on a dry map). */
  private wetFrac = 0;
  /** The session's ice holes (frozen-lake maps only): wheel rays over an open hole fall through the ice. */
  iceHoles: IceHoleQuery | null = null;

  constructor(scene: Scene, body: PhysicsBody, chassis: TransformNode, spec: CarSpec) {
    this.spec = spec;
    this.off = spec.offRoad;
    this.comLocal = new Vector3(0, spec.centerOfMassY, 0);
    this.physics = scene.getPhysicsEngine() as unknown as RaycastEngine;
    this.body = body;
    this.chassis = chassis;
    const c = this.spec;
    this.inertiaPitch = (c.mass * (c.height * c.height + c.length * c.length) * c.pitchInertiaScale) / 12;
    this.inertiaYaw = (c.mass * (c.width * c.width + c.length * c.length) * c.yawInertiaScale) / 12;
    this.inertiaRoll = (c.mass * (c.width * c.width + c.height * c.height) * c.rollInertiaScale) / 12;
    const anchorY = c.anchorY;
    for (let i = 0; i < 4; i++) {
      const x = i % 2 === 0 ? -c.trackHalf : c.trackHalf;
      const z = FRONT[i] ? c.wheelBaseHalf : -c.wheelBaseHalf;
      this.wheels.push({
        grounded: false,
        offRoad: false,
        surface: "asphalt",
        wet: 0,
        iceSheet: false,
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

  /** Powerslide phase (driftModel.ts DRIFT_*). */
  get driftPhase(): number {
    return this.dp.phase;
  }

  /** The drift's side: +1 right, -1 left, 0 never drifted. */
  get driftSide(): number {
    return this.dp.side;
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

  /** Alpine maps (terrain.surface "alpine"): off-road is deep snow, the class's offRoad numbers x TUNING.car.snow (per class). */
  setSnowSurface(on: boolean): void {
    const o = this.spec.offRoad;
    const sn = this.spec.snow;
    this.off = on
      ? {
          ...o,
          maxSpeedKmh: o.maxSpeedKmh * sn.speedScale,
          gripFactor: o.gripFactor * sn.gripScale,
          wobble: o.wobble * sn.wobbleScale,
        }
      : o;
  }

  resetState(): void {
    this.boostTimeLeft = 0;
    this.pushLeft = 0;
    this.flippedTime = 0;
    this.steer = 0;
    this.driftBlend = 0;
    Object.assign(this.dp, newDriftPhaseState());
    this.drifting = false;
    this.wheelsGrounded = 0;
    this.wheelsOffRoad = 0;
    this.wheelsOnIce = 0;
    this.iceFrac = 0;
    this.wetFrac = 0;
    this.wheelsOnRamp = 0;
    this.airUp.set(0, 1, 0);
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.grounded = false;
      w.offRoad = false;
      w.surface = "asphalt";
      w.iceSheet = false;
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
      driftPhase: this.dp.phase,
      driftSide: this.dp.side,
      driftPhaseTime: this.dp.phaseTime,
      flickTimer: this.dp.flickTimer,
      switchTimer: this.dp.switchTimer,
      driftAirTime: this.dp.airTime,
      prevThrottle: this.dp.prevThrottle,
      exitReleased: this.dp.exitReleased,
      driftHeldTime: this.dp.heldTime,
      driftPushArmed: this.dp.pushArmed,
      pushLeft: this.pushLeft,
      boostTimeLeft: this.boostTimeLeft,
      flippedTime: this.flippedTime,
      drifting: this.drifting,
      prevLen: [this.prevLen[0]!, this.prevLen[1]!, this.prevLen[2]!, this.prevLen[3]!],
      airUp: [this.airUp.x, this.airUp.y, this.airUp.z],
    };
  }

  setState(s: VehicleState): void {
    this.steer = s.steer;
    this.driftBlend = s.driftBlend;
    this.dp.phase = s.driftPhase;
    this.dp.side = s.driftSide;
    this.dp.phaseTime = s.driftPhaseTime;
    this.dp.flickTimer = s.flickTimer;
    this.dp.switchTimer = s.switchTimer;
    this.dp.airTime = s.driftAirTime;
    this.dp.prevThrottle = s.prevThrottle;
    this.dp.exitReleased = s.exitReleased ?? false;
    this.dp.heldTime = s.driftHeldTime ?? 0;
    this.dp.pushArmed = s.driftPushArmed ?? false;
    this.pushLeft = s.pushLeft ?? 0;
    this.boostTimeLeft = s.boostTimeLeft;
    this.flippedTime = s.flippedTime;
    this.drifting = s.drifting;
    for (let i = 0; i < 4; i++) this.prevLen[i] = s.prevLen[i];
    if (s.airUp) this.airUp.set(s.airUp[0], s.airUp[1], s.airUp[2]);
    else this.airUp.set(0, 1, 0);
  }

  /** Casts the wheel rays at the current pose (`probe`) and takes the damper memory (previous suspension lengths) from the compression they find. */
  probeAndSettle(): void {
    this.probe(this.steer);
    const L0 = this.fullLength;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i]!;
      this.prevLen[i] = w.grounded ? clamp(L0 - w.compression * 2 * this.spec.suspensionTravel, 0.02, L0) : L0;
    }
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
    AXIS_UP.rotateByQuaternionToRef(q, this.up);
    const L0 = this.fullLength;
    const rayLen = L0 + c.wheelRadius;
    const ray = this.ray;
    let grounded = 0;
    let offRoadWheels = 0;
    let iceWheels = 0;
    let rampWheels = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i]!;
      w.steerAngle = FRONT[i] ? steer : 0;
      w.localAnchor.rotateByQuaternionToRef(q, this.from);
      this.from.addInPlace(pos);
      this.to.copyFrom(this.up).scaleInPlace(-rayLen).addInPlace(this.from);
      this.castGround(ray);
      if (!ray.hasHit) {
        w.grounded = false;
        w.offRoad = false;
        w.surface = "asphalt";
        w.iceSheet = false;
        w.compression = 0;
        continue;
      }
      const len = clamp(ray.hitDistance - c.wheelRadius, 0.02, L0);
      w.grounded = true;
      this.classify(w, ray.body, ray.hitPointWorld.x, ray.hitPointWorld.z);
      if (w.offRoad) offRoadWheels++;
      else if (w.surface === "ice") iceWheels++;
      if (isRampBody(ray.body)) rampWheels++;
      w.compression = clamp((L0 - len) / (2 * c.suspensionTravel), 0, 1);
      this.normals[i]!.copyFrom(ray.hitNormalWorld);
      this.contact[i]!.copyFrom(ray.hitPointWorld);
      grounded++;
    }
    this.wheelsGrounded = grounded;
    this.wheelsOffRoad = offRoadWheels;
    this.wheelsOnIce = iceWheels;
    this.wheelsOnRamp = rampWheels;
  }

  /**
   * The wheel ray from `this.from` to `this.to` against the ground. A hit on an ice body inside an open ice hole
   * (docs/PLAN-v8-snow.md WP2b) is cast again without ICE: it finds the lake bed out of the suspension's reach and the wheel
   * loses contact. One cheap flag test when there are no holes.
   */
  private castGround(ray: PhysicsRaycastResult): void {
    ray.reset(this.from, this.to);
    this.physics.raycastToRef(this.from, this.to, ray, { collideWith: GROUND_QUERY });
    const holes = this.iceHoles;
    if (holes === null || !ray.hasHit || !holes.active()) return;
    const body = ray.body;
    if (!isIceBody(body) && !isIceSheetBody(body)) return;
    if (!holes.open(ray.hitPointWorld.x, ray.hitPointWorld.z)) return;
    ray.reset(this.from, this.to);
    this.physics.raycastToRef(this.from, this.to, ray, { collideWith: CollisionGroup.GROUND });
  }

  private classify(w: WheelState, body: PhysicsBody | undefined, x: number, z: number): void {
    let surface = surfaceOfHit(body, x, z);
    if (this.phaseSurface !== null && surface !== "offroad") surface = this.phaseSurface;
    w.surface = surface;
    w.wet = wheelWetness(surface, this.wetness);
    w.offRoad = surface === "offroad";
    w.iceSheet = w.offRoad && isIceSheetBody(body);
  }

  /**
   * A flipped car whose body rests on the ground (a short ray straight down from the centre of mass) loses its slide to
   * friction (TUNING.car.flipScrubDecel along the ground plane) and its spin to damping, so a roof slide down a slope ends
   * instead of lasting for ten seconds. A car in the air has nothing below it and tumbles on.
   */
  private scrubFlipped(dt: number): void {
    const c = this.spec;
    this.from.copyFrom(this.com);
    this.to.copyFrom(this.com);
    this.to.y -= c.flipScrubReach;
    const ray = this.ray;
    ray.reset(this.from, this.to);
    this.physics.raycastToRef(this.from, this.to, ray, { collideWith: GROUND_QUERY });
    if (!ray.hasHit) return;
    const n = ray.hitNormalWorld;
    const vel = this.vel;
    // velocity in the ground plane
    const vn = Vector3.Dot(vel, n);
    const tx = vel.x - n.x * vn;
    const ty = vel.y - n.y * vn;
    const tz = vel.z - n.z * vn;
    const ts = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (ts > 1e-4) {
      const k = Math.max(0, ts - c.flipScrubDecel * dt) / ts - 1; // <= 0: the change as a share of the tangential velocity
      vel.x += tx * k;
      vel.y += ty * k;
      vel.z += tz * k;
    }
    const damp = Math.exp(-c.flipScrubSpin * dt);
    this.angVel.scaleInPlace(damp);
    this.body.setLinearVelocity(vel);
    this.body.setAngularVelocity(this.angVel);
  }

  /**
   * One tick of forces. `mods` = handling multipliers from part damage (Damage.ts handlingMods); `gripMul` = an extra
   * per-wheel multiplier on lateral grip and mu for this tick only (the oil slicks the wheels are in).
   */
  update(
    dt: number,
    input: InputState,
    mods: Readonly<DamageMods> = NEUTRAL_MODS,
    gripMul: readonly number[] = UNIT_GRIP,
  ): void {
    const c = this.spec;
    const q = this.chassis.rotationQuaternion as Quaternion;
    const pos = this.chassis.position;
    const body = this.body;
    body.getLinearVelocityToRef(this.vel);
    body.getAngularVelocityToRef(this.angVel);
    const vel = this.vel;
    AXIS_RIGHT.rotateByQuaternionToRef(q, this.right);
    AXIS_UP.rotateByQuaternionToRef(q, this.up);
    AXIS_FORWARD.rotateByQuaternionToRef(q, this.fwd);
    this.comLocal.rotateByQuaternionToRef(q, this.com);
    this.com.addInPlace(pos);

    const speed = vel.length();
    const maxSpeed = c.maxSpeedKmh / 3.6; // undamaged: steering speed sensitivity
    const topSpeed = maxSpeed * mods.topSpeed; // the speed limit after engine damage
    const boostMax = (c.boostMaxSpeedKmh / 3.6) * mods.boostMax;
    const boosting = this.boostTimeLeft > 0;

    const throttle = clamp(input.throttle, 0, 1);
    const brake = clamp(input.brake, 0, 1);

    // ------------------------------------------------ steering angle (speed sensitive, smoothed)
    const speedRatio = clamp(speed / maxSpeed, 0, 1);
    const maxAngle =
      (c.steerAngleAtTopSpeed + (c.maxSteerAngle - c.steerAngleAtTopSpeed) * (1 - Math.pow(speedRatio, c.steerCurve))) *
      mods.steerAngle;
    // damaged front wheels: a steady pull toward the bent side plus a small wobble (a pure function of position)
    const dmgWobble =
      mods.steerWobble > 0 ? mods.steerWobble * clamp(speed / 15, 0, 1) * Math.sin(pos.x * 0.61 + pos.z * 0.83) : 0;
    const targetSteer = (clamp(input.steer, -1, 1) + mods.steerBias + dmgWobble) * maxAngle;
    // turning in follows steerSpeed; returning toward centre (smaller magnitude or a sign change) is quicker
    const returning = Math.abs(targetSteer) < Math.abs(this.steer) || targetSteer * this.steer < 0;
    const iceSteerReturn = 1 + (c.ice.steerReturnScale - 1) * this.iceFrac;
    const steerRate = returning ? Math.max(c.steerReturnSpeed * iceSteerReturn, c.steerSpeed) : c.steerSpeed;
    this.steer += (targetSteer - this.steer) * (1 - Math.exp(-steerRate * mods.steerSpeed * dt));

    // ------------------------------------------------ suspension rays
    const L0 = this.fullLength;
    const rayLen = L0 + c.wheelRadius;
    const ray = this.ray;
    let grounded = 0;
    let offRoadWheels = 0;
    let iceWheels = 0;
    let rampWheels = 0;
    let totalLoad = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.localAnchor.rotateByQuaternionToRef(q, this.from);
      this.from.addInPlace(pos);
      this.to.copyFrom(this.up).scaleInPlace(-rayLen).addInPlace(this.from);
      this.castGround(ray);
      if (!ray.hasHit) {
        w.grounded = false;
        w.offRoad = false;
        w.surface = "asphalt";
        w.iceSheet = false;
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
      this.classify(w, ray.body, ray.hitPointWorld.x, ray.hitPointWorld.z);
      if (w.offRoad) offRoadWheels++;
      else if (w.surface === "ice") iceWheels++;
      if (isRampBody(ray.body)) rampWheels++;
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
    this.wheelsOnIce = iceWheels;
    this.wheelsOnRamp = rampWheels;
    this.iceFrac = grounded > 0 ? iceWheels / grounded : 0;
    let wetSum = 0;
    for (let i = 0; i < 4; i++) if (this.wheels[i]!.grounded) wetSum += this.wheels[i]!.wet;
    this.wetFrac = grounded > 0 ? wetSum / grounded : 0;
    if (this.up.y < 0.35 && speed < 4) this.flippedTime += dt;
    else this.flippedTime = 0;
    if (this.up.y < 0.35) this.scrubFlipped(dt);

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
      // airborne: the drift phase holds until driftAirTime has passed, then exits
      // yawErr 0 = the field's default (stepDriftPhase reads `yawErr ?? 0`)
      const airIn = this.fillStepIn(input.drift, input.steer, throttle, brake, speed * 3.6, grounded, 0, dt);
      stepDriftPhase(this.dp, airIn, c);
      this.drifting = isDriftActive(this.dp.phase);
      if (!this.drifting) {
        this.driftBlend = Math.max(
          0,
          this.driftBlend - (this.dp.phase === DRIFT_EXITING ? c.driftExitBlendRate : c.driftBlendRate) * dt,
        );
      }
      this.boostTimeLeft = Math.max(0, this.boostTimeLeft - dt);
      for (let i = 0; i < 4; i++) this.wheels[i].steerAngle = FRONT[i] ? this.steer : 0;
      if (this.airAssist) this.airControl(dt, input.steer);
      return;
    }

    // ------------------------------------------------ ground frame
    // average ground normal weighted by load
    this.n.set(0, 0, 0);
    const sc = this.sc;
    for (let i = 0; i < 4; i++)
      if (this.wheels[i].grounded) this.n.addInPlace(this.normals[i].scaleToRef(this.loads[i] + 1, sc));
    this.n.normalize();
    // the in-air levelling target: the road the car drives on, not the ramp it takes off from
    if (rampWheels === 0) this.airUp.copyFrom(this.n);
    // forward projected on the ground plane
    const gf = this.tmp.copyFrom(this.fwd);
    gf.subtractInPlace(this.n.scaleToRef(Vector3.Dot(gf, this.n), sc));
    gf.normalize();
    const fwdSpeed = Vector3.Dot(vel, gf);

    // ------------------------------------------------ drift state (phase machine, see driftModel.ts)
    const off = this.off;
    const offFrac = grounded > 0 ? offRoadWheels / grounded : 0;
    // ice (ploughed lane): the powerslide's angle, scrub and path force are blended by the share of grounded wheels on ice
    const ICE = c.ice;
    const iceFrac = this.iceFrac;
    const iceAngle = (1 + (ICE.driftAngleScale - 1) * iceFrac) * wetBlend(c.wet.driftAngleScale, this.wetFrac);
    const iceScrub = (1 + (ICE.driftScrubScale - 1) * iceFrac) * wetBlend(c.wet.driftScrubScale, this.wetFrac);
    // wet (rain, wet and puddle ranges): the same blends by the mean wetness of the grounded wheels (exactly 1 on a dry road)
    const wetFrac = this.wetFrac;
    const iceGrip = (1 + (ICE.gripFactor - 1) * iceFrac) * wetBlend(c.wet.gripFactor, wetFrac);
    const dp = this.dp;
    Vector3.CrossToRef(this.n, gf, this.rg); // right axis on the ground plane
    const latSpeed = Vector3.Dot(vel, this.rg);
    const beta = fwdSpeed * fwdSpeed + latSpeed * latSpeed < 1 ? 0 : Math.atan2(-latSpeed, fwdSpeed); // + = nose right of travel
    const sideNow = dp.side !== 0 ? dp.side : input.steer >= 0 ? 1 : -1;
    const oilOff = this.oilLevel > TUNING.weapons.oil.driftCapOff; // an oily car spins: no powerslide caps, no new drift
    const stepIn = this.fillStepIn(
      input.drift && !oilOff,
      input.steer,
      throttle,
      brake,
      speed * 3.6,
      grounded,
      beta,
      dt,
    );
    stepIn.targetBeta = driftTargetSlip(input.steer * sideNow, throttle, offFrac, c, mods) * iceAngle;
    // the yaw rate the gripping front tyres would produce for the current wheel angle (world sign: + = right); the exit
    // ends when the measured yaw rate has settled onto it
    const yawW = Vector3.Dot(this.angVel, this.up);
    const gripOffNow = (1 + (off.gripFactor - 1) * offFrac) * iceGrip;
    const vGround = Math.hypot(fwdSpeed, latSpeed);
    const aLatMax =
      0.5 *
      (c.frontMu + c.rearMu) *
      gripOffNow *
      mods.rearMu *
      (this.gravity + (c.downforce * vGround * vGround) / c.mass);
    const gripYawW = gripYawRate(this.steer, vGround, 2 * c.wheelBaseHalf, aLatMax);
    stepIn.yawErr = Math.abs(yawW - gripYawW);
    stepDriftPhase(dp, stepIn, c);
    if (dp.cleanExit && c.perk.driftExitPush) this.pushLeft = c.perk.driftExitPush.durationS;
    this.drifting = isDriftActive(dp.phase);
    // exit: the tyres' grip comes back with the slip closing (|beta| / driftExitRegripDeg), never faster than driftExitBlendRate
    const exitingNow = dp.phase === DRIFT_EXITING;
    const dRate = this.drifting ? c.driftBlendRate : exitingNow ? c.driftExitBlendRate : c.driftBlendRate;
    const blendTarget = this.drifting ? 1 : exitingNow ? clamp(Math.abs(beta) / (c.driftExitRegripDeg * DEG), 0, 1) : 0;
    this.driftBlend += clamp(blendTarget - this.driftBlend, -dRate * dt, dRate * dt);

    // ------------------------------------------------ longitudinal command
    const dragN = c.airDrag * speed * speed;
    const rollN = c.rollingResistance * totalLoad * (1 + (ICE.rollingFactor - 1) * iceFrac);
    // off the asphalt: the speed limit blends towards the off-road limit by the fraction of grounded wheels off-road
    const offLimit = (off.maxSpeedKmh / 3.6) * mods.topSpeed * (boosting ? boostMax / topSpeed : 1);
    const baseLimit = boosting ? boostMax : topSpeed;
    const limit = baseLimit + (Math.min(baseLimit, offLimit) - baseLimit) * offFrac;
    // thrust available to hold the speed limit (compensates drag so top speed converges to the limit)
    // while sliding the limiter reads the speed along the velocity, so a drift cannot beat the top speed by 1/cos(slip)
    const limSpeed = fwdSpeed + (Math.max(fwdSpeed, Math.hypot(fwdSpeed, latSpeed)) - fwdSpeed) * this.driftBlend;
    const fLimitFwd = Math.max(0, dragN + rollN + c.mass * c.limiterGain * (limit - limSpeed));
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
    if (this.pushLeft > 0 && c.perk.driftExitPush) {
      // the Torque push: a fraction of the boost force, never past the speed limit in force
      const room = clamp((limit - fwdSpeed) / 6, 0, 1);
      drive += c.boostForce * mods.boostForce * c.perk.driftExitPush.force * room;
    }
    if (limSpeed > limit) {
      // above the limit (boost ended, or running onto the grass): bleed the excess off
      drive -= c.mass * (c.overspeedDrag + off.rollingDrag * offFrac) * (limSpeed - limit);
      if (drive < -c.mass * 40) drive = -c.mass * 40;
    }

    // rough ground: a small steering noise on the front wheels, a pure function of position (deterministic)
    const wobble =
      offFrac > 0
        ? off.wobble *
          offFrac *
          clamp(speed / 15, 0, 1) *
          (0.6 * Math.sin(pos.x * 0.37 + pos.z * 0.53) + 0.4 * Math.sin(pos.x * 1.3 - pos.z * 0.9))
        : 0;
    const groundedShare = grounded / 4;
    const driveTotal = drive * groundedShare;

    // ------------------------------------------------ per-wheel forces
    const lift = c.gripLift;
    let sumLoad = 0;
    let sumLat = 0; // net lateral tyre force (N): what the cornering scrub below is proportional to
    const staticLoad = (c.mass * this.gravity) / 4;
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
      this.f.copyFrom(this.fwd).scaleInPlace(cs).addInPlace(this.right.scaleToRef(sn, sc));
      this.f.subtractInPlace(n.scaleToRef(Vector3.Dot(this.f, n), sc));
      this.f.normalize();
      this.r.copyFrom(this.right).scaleInPlace(cs).subtractInPlace(this.fwd.scaleToRef(sn, sc));
      this.r.subtractInPlace(n.scaleToRef(Vector3.Dot(this.r, n), sc));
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
      // the drift hands the sideways force over to the centre-of-mass path force below: tyre grip is relieved
      const relief = 1 - (front ? c.driftFrontRelief : c.driftRearRelief) * this.driftBlend;
      let grip = gripBase * relief;
      let mu = muBase * relief;
      if (!front) {
        grip *= mods.rearGrip;
        mu *= mods.rearMu;
      }
      if (w.surface === "ice") {
        // ice x oil x knock slide multiply, then clamp at the floor: oil on ice is very bad but still steerable
        const gm = iceWheelGrip(ICE, gripMul[i]!, this.knockGrip);
        grip *= mods.wheelGrip[i] * gm;
        mu *= mods.wheelGrip[i] * gm;
      } else if (w.wet > 0) {
        // wet asphalt / a puddle (v31 WP5): the wet multiplier (aquaplaning above the class's float speed) x oil x knock
        const wm = wetWheelGrip(c.wet, w.wet, w.surface === "puddle", vGround * 3.6) * gripMul[i]! * this.knockGrip;
        grip *= mods.wheelGrip[i] * wm;
        mu *= mods.wheelGrip[i] * wm;
      } else {
        grip *= mods.wheelGrip[i] * gripMul[i]! * this.knockGrip;
        mu *= mods.wheelGrip[i] * gripMul[i]! * this.knockGrip;
      }
      if (w.offRoad) {
        grip *= off.gripFactor;
        mu *= off.gripFactor;
      }
      let fLat = -vLat * grip * wheelMass;
      mu *= tyreLoadFactor(N / staticLoad, c.loadSensitivity);
      const maxLat = mu * N;
      fLat = clamp(fLat, -maxLat, maxLat);
      sumLat += fLat;

      // longitudinal
      let fLong: number;
      const share = sumLoad > 0 ? N / sumLoad : 0.25;
      if (neutral) {
        // engine braking, fading into a parking brake at very low speed
        const eb = c.engineBraking * 0.25 * groundedShare * (1 - c.driftCoastRelief * this.driftBlend);
        fLong = clamp(-vLong * wheelMass * c.holdGain, -eb, eb);
      } else if (braking) {
        const want = driveTotal * share;
        const maxStop = (wheelMass * Math.abs(vLong)) / dt;
        // brake force opposes the wheel's motion and never reverses it
        fLong = -Math.sign(vLong) * Math.min(Math.abs(want), maxStop);
      } else {
        fLong = driveTotal * share;
      }
      // a wheel in oil also loses its drive / brake bite (this is what yaws a car that drives through a one-sided slick)
      if (!neutral)
        fLong *=
          w.surface === "ice"
            ? iceWheelTraction(ICE, gripMul[i]!)
            : w.wet > 0
              ? wetWheelTraction(c.wet, w.wet, w.surface === "puddle", vGround * 3.6) * gripMul[i]!
              : gripMul[i]!;
      // rolling resistance
      if (!neutral) {
        const rr = c.rollingResistance * N * (w.surface === "ice" ? ICE.rollingFactor : 1);
        fLong -= clamp((vLong * wheelMass) / dt, -rr, rr);
      }
      // a damaged wheel drags (the car pulls toward it)
      const wd = mods.wheelDrag[i];
      if (wd > 0) {
        const dr = wd * N;
        fLong -= clamp((vLong * wheelMass) / dt, -dr, dr);
      }

      this.force.copyFrom(this.f).scaleInPlace(fLong).addInPlace(this.r.scaleToRef(fLat, sc)).scaleInPlace(dt);
      this.point.copyFrom(n).scaleInPlace(lift).addInPlace(this.contact[i]);
      body.applyImpulse(this.force, this.point);
    }

    // ------------------------------------------------ cornering scrub: gripping tyres that make lateral force cost speed
    // (the drift block has its own scrub, so this fades out with driftBlend)
    if (c.corneringDrag > 0 && speed > 1 && Math.abs(input.steer) > 0.05) {
      // only while gripping: fades out between corneringDragSlipDeg and +corneringDragFadeDeg of body slip (spins, tumbles)
      const slipFade = clamp(1 - (Math.abs(beta) / DEG - c.corneringDragSlipDeg) / c.corneringDragFadeDeg, 0, 1);
      // the scrub eases off at speed (a fast sweeper must not starve the engine): full below corneringDragFromKmh,
      // corneringDragFast of it from corneringDragFromKmh + corneringDragSpanKmh up
      const fastT = clamp((speed * 3.6 - c.corneringDragFromKmh) / c.corneringDragSpanKmh, 0, 1);
      const speedFade = 1 - fastT * (1 - c.corneringDragFast);
      const k = c.corneringDrag * speedFade * Math.abs(sumLat) * (1 - this.driftBlend) * slipFade;
      if (k > 0) {
        // capped (an impact or a landing spikes the tyre force) and never more than the speed there is
        const fDrag = Math.min(k, c.mass * c.corneringDragMaxAccel, (c.mass * speed) / dt);
        this.force.copyFrom(vel).scaleInPlace((-fDrag * dt) / speed);
        body.applyImpulse(this.force, this.com);
      }
    }

    // ------------------------------------------------ drift: slip-angle control, path force, scrub, exit alignment
    if (this.driftBlend > 0 && !oilOff) {
      const blend = this.driftBlend;
      const side = dp.side;
      const vg = this.vg.copyFrom(vel).subtractInPlace(this.n.scaleToRef(Vector3.Dot(vel, this.n), sc));
      const vSpeed = vg.length();
      if (vSpeed > 1) {
        const sinB = Math.sin(beta);
        const exiting = dp.phase === DRIFT_EXITING;
        const betaIn = beta * side; // + = nose inside the drift's side
        const gripOff = (1 + (off.gripFactor - 1) * offFrac) * iceGrip;
        const mu = 0.5 * (c.frontMu + c.rearMu);
        // path force: the sideways pull that turns the velocity, at the centre of mass
        const ramp = clamp(betaIn / (c.driftTurnRampDeg * DEG), 0, 1);
        const aPath =
          c.driftTurnShare *
          mu *
          (this.gravity + (c.downforce * vSpeed * vSpeed) / c.mass) *
          ramp *
          gripOff *
          mods.rearMu *
          blend;
        // yaw: path turn rate + slip-angle error feedback (stronger while entering, more with a flick)
        let yawTarget: number; // rad/s, positive = into the drift's side
        const turnRate = aPath / vSpeed; // velocity direction change into the side, rad/s
        let extraTurn = 0; // exit: velocity rotated toward the heading, rad/s (signed in world terms)
        if (exiting) {
          // regrip: the yaw rate settles onto what the front wheels ask for (steer held in: the nose keeps turning, slower;
          // centred: 0; counter: back), and only the part of the steer not asking for the turn swings the nose back
          const k = c.driftExitK;
          const steerInto = clamp(input.steer * side, 0, 1);
          const noseShare = 1 - steerInto;
          yawTarget = gripYawW * side + noseShare * Math.max(-k * (1 - c.driftExitAlign) * betaIn, -c.driftExitYaw);
          // the path closes the slip: more of it the more the steer holds the turn (the yaw keeps rotating, so this is the
          // closing rate on top of the car's own turn)
          const alignShare = c.driftExitAlign + (1 - c.driftExitAlign) * steerInto;
          extraTurn = clamp(k * alignShare * beta, -c.driftExitMaxTurn, c.driftExitMaxTurn);
        } else {
          const target = driftTargetSlip(input.steer * side, throttle, offFrac, c, mods) * iceAngle;
          const flick = dp.flickTimer / c.driftFlickWindow;
          const entering = dp.phase === DRIFT_ENTERING;
          let k = c.driftYawK * mods.steerSpeed * (entering ? c.driftEnterBoost + c.driftFlickBoost * flick : 1);
          if (betaIn > c.driftSlipCap * iceAngle * DEG) k *= 2; // stiff restoring term beyond the cap
          // the slip angle opens slowly (driftSlipRate, a flick opens it faster) and closes at driftSlipReturnRate, so
          // holding the steer keeps the car rotating instead of snapping to its angle
          const openRate = c.driftSlipRate * mods.steerSpeed * (1 + c.driftFlickBoost * flick);
          const slipRate = clamp(k * (target - betaIn), -c.driftSlipReturnRate, openRate);
          yawTarget = Math.max(turnRate + slipRate, -c.driftCounterYaw);
        }
        const wy = yawW * side;
        const yawGain = exiting ? c.driftExitYawGain : c.driftYawGain;
        const yawAcc = exiting ? c.driftExitYawMaxAccel : c.driftYawMaxAccel;
        const alpha = clamp(yawGain * (yawTarget - wy), -yawAcc, yawAcc) * blend * side;
        const inertiaYaw = ((c.mass * (c.width * c.width + c.length * c.length)) / 12) * c.yawInertiaScale;
        this.tmp.copyFrom(this.up).scaleInPlace(inertiaYaw * alpha * dt);
        body.applyAngularImpulse(this.tmp);

        // forces along / across the velocity: path force toward the side, scrub against the velocity
        vg.scaleInPlace(1 / vSpeed); // planar velocity direction
        Vector3.CrossToRef(this.n, vg, this.rg); // the velocity's right
        // sliding friction: the tyres scrub sideways in proportion to how far the travel direction is from the nose
        const scrub =
          (c.driftSlideFriction * iceScrub + off.driftScrub * offFrac) * this.gravity * Math.abs(sinB) * blend;
        let along = -scrub;
        const across = side * aPath;
        // exit alignment: rotate the velocity toward the heading, keeping its magnitude (as an impulse)
        let dvAlong = 0;
        let dvAcross = 0;
        if (extraTurn !== 0) {
          const ang = extraTurn * dt;
          dvAlong = vSpeed * (Math.cos(ang) - 1);
          dvAcross = vSpeed * Math.sin(ang);
        }
        along = Math.max(along, -vSpeed / dt);
        this.force.copyFrom(vg).scaleInPlace(c.mass * (along * dt + dvAlong));
        this.force.addInPlace(this.rg.scaleToRef(c.mass * (across * dt + dvAcross), sc));
        body.applyImpulse(this.force, this.com);
      }
    }

    // ------------------------------------------------ oil: the steering yaw is amplified (the car spins the way it is steered)
    if (this.oilLevel > 0) {
      const O = TUNING.weapons.oil;
      const share = this.oilInSlick ? 1 : O.spinResidual;
      const speedFactor = clamp(fwdSpeed / O.spinFullSpeed, -1, 1); // reversing flips the direction
      const alpha = clamp(input.steer, -1, 1) * O.spinGain * share * speedFactor * this.oilLevel;
      if (alpha !== 0) {
        const inertiaYaw = ((c.mass * (c.width * c.width + c.length * c.length)) / 12) * c.yawInertiaScale;
        this.tmp.copyFrom(this.up).scaleInPlace(inertiaYaw * alpha * dt);
        body.applyAngularImpulse(this.tmp);
      }
    }

    this.boostTimeLeft = Math.max(0, this.boostTimeLeft - dt);
    this.pushLeft = Math.max(0, this.pushLeft - dt);
  }

  /**
   * Holds the body box off the ground on a landing (TUNING.car.groundGuard). Call after update(), right before the physics step:
   * each lower corner that this step would carry into the ground gets the impulse, along the ground's normal, that leaves it just
   * above the surface (never a pull, at most `pushOut` of separating speed). Returns true when the guard answers for the ground
   * this tick: the caller then takes the seamed ground meshes out of the body's collisions, so Havok cannot stop the car at the
   * edge of a road triangle ahead of it. False (Havok's contacts as usual) while the body is clear of the ground, slow, tilted far over, or
   * when a corner meets a step, a steep face or a front corner is on solid ground (a ramp, a moving deck).
   */
  guardGround(dt: number): boolean {
    const G = TUNING.car.groundGuard;
    const c = this.spec;
    const up = this.up;
    this.guardHit = 0;
    this.guardRefused = true;
    if (up.y < G.minUpY) return false;
    const { vel, angVel, com, rel, vP, force } = this;
    this.body.getLinearVelocityToRef(vel);
    if (vel.x * vel.x + vel.z * vel.z < G.minSpeed * G.minSpeed) return false;
    this.body.getAngularVelocityToRef(angVel);
    vel.y -= this.gravity * dt; // the step adds gravity before it moves the body
    const pos = this.chassis.position;
    const bottom = c.chassisCenterY - c.height / 2;
    // cheap way out while driving: every wheel's own ground plane says its corner stays clear
    let clear = this.wheelsGrounded === 4;
    for (let i = 0; i < 4; i++) {
      const sx = i % 2 === 0 ? -c.width / 2 : c.width / 2;
      const sz = FRONT[i] ? c.length / 2 : -c.length / 2;
      const corner = this.guardAt[i]!;
      corner.copyFrom(this.right).scaleInPlace(sx).addInPlace(up.scaleToRef(bottom, this.sc));
      corner.addInPlace(this.fwd.scaleToRef(sz, this.sc)).addInPlace(pos);
      if (!clear) continue;
      corner.subtractToRef(this.contact[i]!, this.tmp);
      if (this.nextGap(i, Vector3.Dot(this.tmp, this.normals[i]!), this.normals[i]!, dt) < G.near) clear = false;
    }
    if (clear) return (this.guardRefused = false);
    let near = false;
    for (let i = 0; i < 4; i++) {
      const corner = this.guardAt[i]!;
      corner.subtractToRef(com, rel);
      Vector3.CrossToRef(angVel, rel, vP);
      vP.addInPlace(vel);
      // the ground where the corner will be after the step
      this.to.copyFrom(vP).scaleInPlace(dt).addInPlace(corner);
      this.from.copyFrom(this.to);
      this.from.y = Math.max(this.to.y, corner.y) + G.reach;
      const cornerY = this.to.y;
      this.to.y -= G.depth;
      const ray = this.ray;
      this.castGround(ray);
      this.guardOn[i] = false;
      this.guardJ[i] = 0;
      if (!ray.hasHit) {
        // over a drop (a jump's gap, the side of a deck): only what lies on the corner's way there counts, the road it is about to
        // leave or the face of a bank
        this.from.copyFrom(corner);
        this.to.copyFrom(vP).scaleInPlace(dt).addInPlace(corner);
        this.castGround(ray);
        if (!ray.hasHit) continue;
      }
      const n = this.guardN[i]!.copyFrom(ray.hitNormalWorld);
      if (isSolidGround(ray.body)) {
        // the nose on a ramp: a take-off stays exactly what Havok makes of it. A tail still over the ramp's end is Havok's too
        // (the body always collides with solid ground), but it does not stop the guard from holding the nose off the road.
        corner.subtractToRef(ray.hitPointWorld, this.tmp);
        if (FRONT[i] && this.nextGap(i, Vector3.Dot(this.tmp, n), n, dt) < G.near) return false;
        continue;
      }
      if (n.y < G.minNormalY) {
        // a steep face at the corner's height is a wall; one well below it (a bank beside the road) is a drop
        if (ray.hitPointWorld.y > cornerY - G.near) return false;
        continue;
      }
      corner.subtractToRef(ray.hitPointWorld, this.tmp);
      const gap = Vector3.Dot(this.tmp, n);
      if (gap < -G.below) return false;
      this.guardV[i] = Math.min((G.margin - gap) / dt, G.pushOut); // the least separating speed that ends the step at the margin
      this.guardOn[i] = true;
      if (this.nextGap(i, gap, n, dt) < G.near) near = true;
    }
    if (!near) return (this.guardRefused = false);
    for (let pass = 0; pass < G.iterations; pass++) {
      for (let i = 0; i < 4; i++) {
        if (!this.guardOn[i]) continue;
        const n = this.guardN[i]!;
        this.guardAt[i]!.subtractToRef(com, rel);
        Vector3.CrossToRef(angVel, rel, vP);
        vP.addInPlace(vel);
        const short = this.guardV[i]! - Vector3.Dot(vP, n);
        // response of the corner's normal speed to a unit impulse along n
        const arm = Vector3.CrossToRef(rel, n, this.tmp);
        const p = Vector3.Dot(arm, this.right);
        const y = Vector3.Dot(arm, up);
        const r = Vector3.Dot(arm, this.fwd);
        const k = 1 / c.mass + (p * p) / this.inertiaPitch + (y * y) / this.inertiaYaw + (r * r) / this.inertiaRoll;
        const before = this.guardJ[i]!;
        const j = Math.max(0, before + short / k); // the summed impulse only ever pushes
        this.guardJ[i] = j;
        const dj = j - before;
        if (dj === 0) continue;
        vel.addInPlace(n.scaleToRef(dj / c.mass, this.sc));
        angVel.addInPlace(this.right.scaleToRef((p * dj) / this.inertiaPitch, this.sc));
        angVel.addInPlace(up.scaleToRef((y * dj) / this.inertiaYaw, this.sc));
        angVel.addInPlace(this.fwd.scaleToRef((r * dj) / this.inertiaRoll, this.sc));
      }
    }
    for (let i = 0; i < 4; i++) {
      const j = this.guardJ[i]!;
      if (!this.guardOn[i] || j === 0) continue;
      this.body.applyImpulse(force.copyFrom(this.guardN[i]!).scaleInPlace(j), this.guardAt[i]!);
      if (j > this.guardHit) {
        this.guardHit = j;
        this.guardHitPoint.copyFrom(this.guardAt[i]!);
        this.guardHitNormal.copyFrom(this.guardN[i]!);
      }
    }
    this.guardRefused = false;
    return true;
  }

  /**
   * Would the body box, left to Havok, touch road or terrain in this step (or is it tilted too far to tell by its lower corners)?
   * Asked only for a car that has lost its ground contacts (Car.restoreGround), while `guardRefused`.
   */
  bodyAtGround(dt: number): boolean {
    const G = TUNING.car.groundGuard;
    const c = this.spec;
    const up = this.up;
    if (up.y < G.minUpY) return true;
    const { vel, angVel, com, rel, vP } = this;
    this.body.getLinearVelocityToRef(vel);
    this.body.getAngularVelocityToRef(angVel);
    vel.y -= this.gravity * dt;
    const bottom = c.chassisCenterY - c.height / 2;
    for (let i = 0; i < 4; i++) {
      const corner = this.guardAt[i]!;
      corner.copyFrom(this.right).scaleInPlace(i % 2 === 0 ? -c.width / 2 : c.width / 2);
      corner.addInPlace(up.scaleToRef(bottom, this.sc));
      corner.addInPlace(this.fwd.scaleToRef(FRONT[i] ? c.length / 2 : -c.length / 2, this.sc));
      corner.addInPlace(this.chassis.position);
      corner.subtractToRef(com, rel);
      Vector3.CrossToRef(angVel, rel, vP);
      vP.addInPlace(vel);
      this.to.copyFrom(vP).scaleInPlace(dt).addInPlace(corner);
      this.from.copyFrom(this.to);
      this.from.y = Math.max(this.to.y, corner.y) + G.reach;
      this.to.y -= G.near;
      this.castGround(this.ray);
      if (this.ray.hasHit && !isSolidGround(this.ray.body)) return true;
    }
    return false;
  }

  /** The smaller gap of corner `i` after the step, by its own speed and by the body's (Havok looks ahead along the latter). */
  private nextGap(i: number, gap: number, n: Vector3, dt: number): number {
    this.guardAt[i]!.subtractToRef(this.com, this.rel);
    Vector3.CrossToRef(this.angVel, this.rel, this.vP);
    const vn = Vector3.Dot(this.vel, n);
    return gap + Math.min(vn, vn + Vector3.Dot(this.vP, n)) * dt;
  }

  /** Refills the reused drift phase input (targetBeta and yawErr reset to 0; the caller sets them when it has them). */
  private fillStepIn(
    drift: boolean,
    steer: number,
    throttle: number,
    brake: number,
    speedKmh: number,
    grounded: number,
    beta: number,
    dt: number,
  ): DriftStepInput {
    const s = this.stepIn;
    s.drift = drift;
    s.steer = steer;
    s.throttle = throttle;
    s.brake = brake;
    s.speedKmh = speedKmh;
    s.grounded = grounded;
    s.beta = beta;
    s.targetBeta = 0;
    s.yawErr = 0;
    s.dt = dt;
    return s;
  }

  /**
   * No wheel grounded (TUNING.car.air): pitch/roll PD control that turns the up axis toward the last non-ramp road
   * normal (lands flat), and a small capped yaw rate from the steer. Torques are x the body's inertia, so every class
   * gets the same angular accelerations. Uses this.up/right/fwd/angVel from update().
   */
  private airControl(dt: number, steerIn: number): void {
    const A = this.spec.air;
    const up = this.up;
    const target = this.airUp;
    // tilt error: the rotation (axis * angle) that takes `up` onto the target, split into pitch and roll
    const axis = Vector3.CrossToRef(up, target, this.tmp);
    const sinA = axis.length();
    const cosA = Vector3.Dot(up, target);
    const angle = Math.atan2(sinA, cosA);
    const k = sinA > 1e-6 ? angle / sinA : 1;
    const errPitch = Vector3.Dot(axis, this.right) * k;
    const errRoll = Vector3.Dot(axis, this.fwd) * k;
    const wPitch = Vector3.Dot(this.angVel, this.right);
    const wRoll = Vector3.Dot(this.angVel, this.fwd);
    const wYaw = Vector3.Dot(this.angVel, up);
    const cap = A.levelMaxAccel;
    const aPitch = clamp(A.levelStiffness * errPitch - A.levelDamping * wPitch, -cap, cap);
    const aRoll = clamp(A.levelStiffness * errRoll - A.levelDamping * wRoll, -cap, cap);
    const steer = clamp(steerIn, -1, 1);
    // the yaw input waits for a real flight (dp.airTime: seconds with < 2 wheels grounded), so crest hops stay as they were
    const aYaw =
      this.dp.airTime >= A.yawDelay && Math.abs(steer) > 0.05
        ? clamp(A.yawGain * (steer * A.yawRate - wYaw), -A.yawMaxAccel, A.yawMaxAccel)
        : 0;
    const imp = this.force;
    imp.copyFrom(this.right).scaleInPlace(this.inertiaPitch * aPitch * dt);
    this.tmp.copyFrom(this.fwd).scaleInPlace(this.inertiaRoll * aRoll * dt);
    imp.addInPlace(this.tmp);
    this.tmp.copyFrom(up).scaleInPlace(this.inertiaYaw * aYaw * dt);
    imp.addInPlace(this.tmp);
    this.body.applyAngularImpulse(imp);
  }
}
