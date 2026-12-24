// Car: a drivable car entity (visual mesh + physics body + controller).
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { HavokPlugin } from "@babylonjs/core/Physics/v2/Plugins/havokPlugin";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { PhysicsPrestepType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import { Matrix, Quaternion } from "@babylonjs/core/Maths/math.vector";
import type { Node } from "@babylonjs/core/node";
import type { BodyBuffers } from "./CarModel";
import type { DamageGeometry } from "./carBody/damageBuild";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { CarPerk } from "../config/tuning";
import { CollisionGroup, GROUND_QUERY } from "../types";
import { NEUTRAL_INPUT } from "../types";
import type { InputState, ItemId, Spot } from "../types";
import {
  CAR_FLAG_AIMBACK,
  CAR_FLAG_BOOSTING,
  CAR_FLAG_BRAKING,
  CAR_FLAG_DRIFTING,
  CAR_FLAG_FIRING,
  CAR_FLAG_OVERHEAT,
  CAR_FLAG_SMOKING,
  CAR_FLAG_PROTECTED,
  CAR_FLAG_STUCK,
  CAR_FLAG_THROTTLE,
  CAR_FLAG_WRECKED,
  decodeLoadout,
} from "../net/protocol";
import { newGunState, resetGun } from "../weapons/gatling";
import type { GunState } from "../weapons/gatling";
import { cloneLoadout, emptyLoadout, isShield, itemMetaFor, loadoutAbsorb } from "../weapons/loadout";
import type { Loadout, MountedItem } from "../weapons/loadout";
import { isRam, ramSplit } from "../weapons/ram";
import type { NetCar } from "../net/protocol";
import { RaycastVehicle } from "./RaycastVehicle";
import { gearboxSpecOf, resolveCarSpec, suspensionFullLength, withoutPerk } from "./CarClass";
import type { CarAssist, CarClassId, CarSpec } from "./CarClass";
import type { CarTune } from "./carTune";
import type { CarState } from "./CarState";
import { newGearbox, stepGearbox } from "./gearbox";
import type { GearboxSpec, GearboxState } from "./gearbox";
import type { DamageEvent, HitKind, HitResult, HitSpec } from "./Damage";
import {
  BODY_BITS_PER_ZONE,
  BODY_LEVEL_MAX,
  BODY_LEVEL_AT,
  BODY_ZONE_COUNT,
  unpackLevels,
  validBodyBits,
} from "./bodyDamage";
import { wreckBits } from "./damageSchedule";
import {
  CarHealth,
  PART_COUNT,
  PART_MAX,
  blastSpinShare,
  blastRollShare,
  handlingMods,
  hitAngle,
  impactDv,
  neutralMods,
  waterBog,
} from "./Damage";
import type { CarEnvironment, DamageMods } from "./Damage";
import type { WheelSurface } from "../track/RoadSurface";
import type { RoadAnchor } from "../track/roadAnchor";
import type { IPhysicsCollisionEvent } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import type { Observer } from "@babylonjs/core/Misc/observable";
import { buildCarModel } from "./CarModel";
import type { CarLook } from "./carLook";
import { mountPoints } from "./carBody/profiles";
import { restHeightOf, wheelAnchorOf } from "./restPose";
import type { CarModel, WheelParts } from "./CarModel";
import { ContactShadow } from "./ContactShadow";
import { StuckDetector } from "./stuckDetector";
import { hermite3 } from "../net/Interpolator";
import { oilSummary } from "../race/GroundHazards";
import {
  applyCorrection,
  clearCorrection,
  isClear,
  correctionBetween,
  decayCorrection,
  newCorrection,
  replayShare,
} from "../net/correctionSmoothing";
import type { RenderCorrection } from "../net/correctionSmoothing";
import { stepIceSink } from "../race/IceHoles";
import type { IceSinkState } from "../race/IceHoles";

/** What a session adds to a car's CarState (see Car.stateExtras): `capture` writes its fields into `out`, `restore` reads them (absent = fresh). */
export interface CarStateExtras {
  capture(out: CarState): void;
  restore(s: CarState): void;
}

export interface CarOptions {
  name: string;
  spot: Spot;
  color: Color3;
  /** racer: driven (local/autopilot/external control, laps, respawn at checkpoints); dummy: a parked target. */
  role: "racer" | "dummy";
  /** Water level + ground height query (health: water damage). Absent: a dry world. */
  env?: CarEnvironment;
  /** Car class (default striker): selects the resolved CarSpec. */
  carClass?: CarClassId;
  /** Performance bonus of an expert AI bot (CarClass.ts `CarAssist`); absent = the plain class. */
  assist?: CarAssist;
  /** Upgrades (vehicle/carTune.ts); wins over `assist`. Default stock. */
  tune?: CarTune;
  /** The tutorial: the class perk is off (the lessons use the base item numbers). */
  noPerk?: boolean;
  /** v35: the body geometry that can show damage (damageSchedule.ts `damageModeOf`); absent / "off" = the plain body (the sim, the server). */
  damage?: "off" | "base" | "dense";
  /** v37: the car's cosmetic look (carLook.ts); its paint is `color`. Absent = plain paint. */
  look?: CarLook;
}

type WheelVisual = WheelParts;

/** A bumper shield event of the sim (drained by the session each tick: net events and effects). */
export interface ShieldEvent {
  slot: "front" | "rear";
  kind: "hit" | "break";
}

/** What the chassis collides with; a car that falls through an ice hole drops ICE from it (setIceCollide). */
const CHASSIS_COLLIDE =
  GROUND_QUERY |
  CollisionGroup.SOLID |
  CollisionGroup.WALL |
  CollisionGroup.CAR |
  CollisionGroup.PROJECTILE |
  CollisionGroup.TRIGGER |
  CollisionGroup.PROP;

/** Which Car owns a chassis body (car-to-car contacts, the ram plate). */
/** Read-only unit axes for rotateByQuaternionToRef (it never writes to its source): no Vector3.Up() allocation per call. */
const AXIS_RIGHT: Readonly<Vector3> = new Vector3(1, 0, 0);
const AXIS_UP: Readonly<Vector3> = new Vector3(0, 1, 0);
const AXIS_FORWARD: Readonly<Vector3> = new Vector3(0, 0, 1);

const CAR_BY_BODY = new WeakMap<PhysicsBody, Car>();

/** The V2 engine's raycast entry point (the barrel's IPhysicsEngine type does not list it). */
interface GroundProbe {
  raycastToRef(from: Vector3, to: Vector3, result: PhysicsRaycastResult, query?: { collideWith?: number }): void;
}

/** Slack (m) below a grounded car's lowest wheel reach before the ground under its centre counts for its water depth
 *  (a tilted car's low wheel reaches a little further). */
const WATER_GROUNDED_SLACK = 0.5;

/**
 * Water depth under a car (m): the water over the ground under its centre (waterLevel - ground), unless the car is
 * clearly above that ground: its lowest possible wheel point (root height less `reach`, the root's height over the
 * wheel bottoms at full droop) counts instead when it is higher. A car on the ground (or the canal bed) always reaches
 * it (grounded: within WATER_GROUNDED_SLACK more), so the result is the plain depth; a car flying over the water, or
 * still grounded on a ramp lip with the canal under its centre, has depth 0 until its wheels go under. Pure.
 */
export function waterDepthAt(
  waterLevel: number,
  ground: number,
  rootY: number,
  grounded: boolean,
  reach: number,
): number {
  const lowest = rootY - reach - (grounded ? WATER_GROUNDED_SLACK : 0);
  return Math.max(0, waterLevel - Math.max(ground, lowest));
}

/** Smallest crash size (m/s per tick) that bumps `Car.impactSeq`; the damage threshold is TUNING.damage.impactThreshold (5). */
const AUDIO_IMPACT_DV = 2.5;
/** Seconds a contact keeps `Car.inContact` true. */
const SCRAPE_HOLD_S = 0.15;

/** The numbers of one Chain shot wrap (TUNING.weapons.chainshot.wrap / pair.wrap / lying.wrap). */
export interface WrapSpec {
  durationS: number;
  steerMax: number;
  gripMul: number;
  partHp: number;
  partGain: number;
  spin: number;
}

const ROLL_SIGN = 1; // (Babylon is left-handed; both signs checked by scripts/probes/knockRoll.ts) an impulse about +forward leans the top left: the right wheels lift
const PITCH_SIGN = -1; // an impulse about -right lifts the nose (the top leans backward)

export class Car {
  readonly name: string;
  readonly role: "racer" | "dummy";
  /** Index in the session's `cars` (racers first, then dummies); set by RaceSession, -1 until then. Credits ram hits. */
  index = -1;
  /** Drives through item boxes and repair kits without taking them (RacerSpec.noPickups, the tutorial's Rookie). */
  noPickups = false;
  readonly root: TransformNode;
  readonly body: PhysicsBody;
  readonly vehicle: RaycastVehicle;
  readonly meshes: AbstractMesh[] = [];
  /** What is mounted on the car (roof / front / rear): see weapons/loadout.ts. */
  loadout: Loadout = emptyLoadout();
  /** The last items this car rolled from a box, newest first (at most 2; plain data): the roll penalises repeats. */
  recentRolls: ItemId[] = [];
  /** Item boxes taken (pickUpItem) and the last item one gave: part of CarState (`pick`). */
  pickCount = 0;
  lastPick: ItemId | null = null;
  hitCount = 0;
  /** Bumper shield hits and breaks since the session last drained them (sim only; capped). */
  readonly shieldEvents: ShieldEvent[] = [];
  /** Gatling state (timing, turret aim, presentation): see weapons/gatling.ts. Reset whenever no gatling is mounted. */
  readonly gun: GunState = newGunState();
  private mounts!: ReturnType<typeof mountPoints>;
  /** Look back is held (set by the item router every racing tick; aims the roof weapon backward). */
  lookBackHeld = false;
  /**
   * Per-wheel lateral grip and mu multiplier from the oil slicks the wheels are in (1 = none), written by the session's
   * hazard pass after each physics step and read by the next tick's vehicle update (see race/GroundHazards.ts).
   */
  readonly oil: [number, number, number, number] = [1, 1, 1, 1];
  /**
   * State the session keeps on this car's behalf (the hazard pass's memory, the boost pads it is inside): set by
   * RaceSession so that getState / setState carry it. Absent (no session) = nothing more to carry.
   */
  stateExtras: CarStateExtras | null = null;
  private readonly oilNow = { level: 0, inSlick: false };

  readonly position = new Vector3();
  readonly forward = new Vector3(0, 0, 1);
  readonly right = new Vector3(1, 0, 0);
  readonly up = new Vector3(0, 1, 0);
  readonly velocity = new Vector3();
  speedKmh = 0;
  /** Water depth under the car centre (water level - ground height), 0 on dry land. */
  waterDepth = 0;
  /** Breakable ice (docs/PLAN-v8-snow.md WP2b): none / falling through a hole (the chassis ignores ice) / sunk. */
  iceState: IceSinkState = "none";
  /** Seconds since the car sank. */
  sunkTime = 0;
  /** Car index of the player whose hole the car fell into (-1 = nobody, or no hole yet). */
  sunkBy = -1;
  /** Set on the tick the car sinks; the session drains it into the `sunk` event and the effects. */
  justSunk = false;
  /** Set for one tick when a skimming car lands hard on a hole's far rim (the session emits the iceRim event and clears it). */
  justRim = false;
  /** What wrecked the car, for the drowned wreck (null = the usual damage). Cleared on respawn. */
  wreckCause: "drowned" | "fell" | null = null;
  /** Index of the mandatory jump (Track.jumps) the car fell into, for the wreck that follows (-1 = none). Cleared on respawn. */
  fellJump = -1;
  private holeOwner = -1;
  private readonly pushV = new Vector3();
  private readonly pushAt = new Vector3();
  private chassisShape!: PhysicsShapeBox;
  /** A second box like `chassisShape`, swapped in when the body needs lost ground contacts back (see `restoreGround`). */
  private spareShape!: PhysicsShapeBox;
  forwardSpeed = 0;
  lateralSpeed = 0;
  heading = 0;
  /** Yaw rate about the car's up axis, rad/s (+ = heading increasing, i.e. turning right). 0 on replicas. */
  yawRate = 0;
  /** Slip angle: heading minus the velocity direction on the ground, rad (+ = nose right of travel); 0 below 1 m/s. */
  slipAngle = 0;

  /** Resolved class spec: every per-car number (handling, size, damage) comes from here. */
  readonly spec: CarSpec;
  /** Gearbox numbers of the class (HUD and engine sound read the redline / limiter from here). */
  readonly gearboxSpec: GearboxSpec;
  /** Automatic gearbox: a view of the drivetrain (gear, RPM, shifts); never feeds back into the physics. */
  private readonly gb: GearboxState = newGearbox();
  /** Throttle of the last tick (online replicas: the server's CAR_FLAG_THROTTLE as 1 / 0). */
  throttle = 0;
  /** Health state (src/vehicle/Damage.ts). */
  readonly hp: CarHealth;
  /** Where this car respawns by default (dummies; the player respawns at a checkpoint). */
  spot: Spot;
  private readonly env: CarEnvironment | null;
  private readonly prevVel = new Vector3();
  /** Stuck-hint timer (offline / server: ticked in postPhysics). */
  private readonly stuck: StuckDetector;
  /** Replica: the server's CAR_FLAG_STUCK of the displayed snapshot. */
  private netStuck = false;
  /** Handling multipliers from part damage, refreshed every tick (Damage.ts handlingMods). */
  readonly mods: DamageMods = neutralMods();
  // strongest chassis contact of the current tick (impact attribution), car-local; cleared in postPhysics
  private contactImpulse = 0;
  /** Why the chassis' collide mask is not the full CHASSIS_COLLIDE: falling through an ice hole, or held by the ground guard. */
  private iceCollide = true;
  private guarded = false;
  /** The guard took the ground away since `chassisShape` was set: Havok may give this shape no contacts with it any more. */
  private groundLost = false;
  private readonly contactLocal = new Vector3();
  private contactNormalUp = 0;
  /** The car the strongest contact of this tick struck, or null (wall, scenery, ground). */
  private contactCar: Car | null = null;
  private collisionObserver: Observer<IPhysicsCollisionEvent> | null = null;
  /**
   * Presentation read-outs for the audio view (never read by the sim): `impactSeq` counts ticks whose crash size
   * (`impactDv`) reached AUDIO_IMPACT_DV, `lastImpactDv` is the latest such size, `scrapeLeft` the seconds a chassis
   * contact (wall, scenery, another car) was last felt (refreshed on every contact event).
   */
  impactSeq = 0;
  lastImpactDv = 0;
  private scrapeLeft = 0;

  /** Render-only pose between the previous and current tick (= the tick pose headless / in replica mode). */
  readonly renderPosition = new Vector3();
  readonly renderForward = new Vector3();
  readonly renderVelocity = new Vector3();
  renderHeading = 0;
  renderSpeedKmh = 0;
  renderForwardSpeed = 0;
  // tick history for render interpolation (never read by the sim)
  private readonly rPrevPos = new Vector3();
  private readonly rCurrPos = new Vector3();
  private readonly rPrevVel = new Vector3();
  private readonly rCurrVel = new Vector3();
  private readonly rPrevRot = new Quaternion();
  private readonly rCurrRot = new Quaternion();
  private readonly rPrevLen = [0, 0, 0, 0];
  private readonly rCurrLen = [0, 0, 0, 0];
  private renderPoseApplied = false;
  private renderAlpha = 1;
  private drawn = false;
  /**
   * Render only (online prediction): the offset between the pose the physics says and the pose drawn, left by a
   * reconciliation replay and fading with wall time (net/correctionSmoothing.ts). Added on top of the tick-interpolated pose
   * in applyRenderPose; the physics body, `rCurrPos` / `rCurrRot` and every sim field never carry it.
   */
  readonly renderCorrection: RenderCorrection = newCorrection();
  /** The last `rebaseRenderCorrection`'s own share: how far the replay moved the physics pose (m), without the offset that was still fading. */
  rebaseDelta = 0;
  /** The pose the last applyRenderPose drew (interpolated + correction): position and rotation (x, y, z, w). */
  readonly drawnPos: number[] = [0, 0, 0];
  readonly drawnRot: number[] = [0, 0, 0, 1];
  private readonly simPos = [0, 0, 0];
  private readonly simRot = [0, 0, 0, 1];
  private readonly hermTmp = [0, 0, 0];
  private readonly hermIn: [number[], number[], number[], number[]] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  /** Bound once: handing `() => this.hitFrom()` to the damage model every tick allocated two closures per car. */
  private readonly hitFromFn = (): { angle: number; below: boolean } => this.hitFrom();
  private readonly ramFn = (loss: number, from: { angle: number; below: boolean }): number => this.ram(loss, from);
  private readonly tmpV = new Vector3();
  private readonly dvTmp = new Vector3();
  private readonly scene: Scene;
  private readonly wheelVisuals: WheelVisual[] = [];
  private model!: CarModel;
  private shimmerT = 0;
  private braking = false;
  private shown = true;
  private contactShadow: ContactShadow | null = null;
  /** The meshes that define the outline (body, glass, trim, tyres), for the motion blur mask's merged proxy. */
  get maskOutlineMeshes(): readonly Mesh[] {
    return this.model.maskOutline;
  }
  /** Weapon mount and shield meshes (they come and go), drawn one by one by the motion blur mask. */
  get maskDynamicMeshes(): readonly Mesh[] {
    return this.model.maskDynamic;
  }
  /** Class id (the mask's proxy geometry is shared per class). */
  get maskClassId(): string {
    return this.spec.classId;
  }
  /** The contact-shadow blob (browser only), for the motion blur mask. */
  get contactShadowMesh(): Mesh | null {
    return this.contactShadow?.maskMesh ?? null;
  }
  private readonly materials: PBRMaterial[] = [];
  private disposed = false;
  private damageOpt: "off" | "base" | "dense" = "off";
  /** The paint colour the car was built with (flying parts copy it). */
  readonly paintColor: Color3;
  /** The cosmetic look the car was built with (null = plain paint). */
  private look: CarLook | null = null;

  constructor(scene: Scene, opts: CarOptions) {
    this.scene = scene;
    this.name = opts.name;
    this.role = opts.role;
    this.spot = opts.spot;
    this.env = opts.env ?? null;
    this.spec = opts.noPerk
      ? withoutPerk(resolveCarSpec(opts.carClass, opts.assist, opts.tune))
      : resolveCarSpec(opts.carClass, opts.assist, opts.tune);
    this.gearboxSpec = gearboxSpecOf(this.spec);
    this.mounts = mountPoints(this.spec);
    this.hp = new CarHealth(this.spec.damage, this.spec.air);
    this.hp.absorb = (angle, hp) =>
      loadoutAbsorb(this.loadout, angle, hp, (slot, broke) => this.pushShieldEvent(slot, broke ? "break" : "hit"));
    const c = this.spec;

    this.root = new TransformNode(`${opts.name}_root`, scene);
    const pose = this.surfacePose(opts.spot);
    this.root.rotationQuaternion = pose.rotation;
    this.root.position.copyFrom(pose.position);

    // physics body: one box, low friction so wall scrapes do not spin the car
    this.body = new PhysicsBody(this.root, PhysicsMotionType.DYNAMIC, false, scene);
    const chassisBox = (): PhysicsShapeBox => {
      const shape = new PhysicsShapeBox(
        new Vector3(0, c.chassisCenterY, 0),
        Quaternion.Identity(),
        new Vector3(c.width, c.height, c.length),
        scene,
      );
      shape.material = { friction: c.chassisFriction, restitution: c.chassisRestitution };
      shape.filterMembershipMask = CollisionGroup.CAR;
      shape.filterCollideMask = CHASSIS_COLLIDE;
      return shape;
    };
    this.chassisShape = chassisBox();
    this.spareShape = chassisBox();
    this.body.shape = this.chassisShape;
    const m = c.mass;
    // NB: Havok multiplies the inertia given here by the mass, so pass inertia per unit mass.
    this.body.setMassProperties({
      mass: m,
      centerOfMass: new Vector3(0, c.centerOfMassY, 0),
      inertia: new Vector3(
        ((c.height * c.height + c.length * c.length) / 12) * c.pitchInertiaScale,
        ((c.width * c.width + c.length * c.length) / 12) * c.yawInertiaScale,
        ((c.width * c.width + c.height * c.height) / 12) * c.rollInertiaScale,
      ),
      inertiaOrientation: Quaternion.Identity(),
    });
    this.body.setLinearDamping(0);
    this.body.setAngularDamping(c.angularDamping);
    this.body.disablePreStep = true; // physics drives the node; teleport() toggles this briefly

    this.damageOpt = opts.damage ?? "off";
    this.paintColor = opts.color.clone();
    this.look = opts.look ?? null;
    this.buildVisuals(opts.color);
    this.vehicle = new RaycastVehicle(scene, this.body, this.root, this.spec);
    this.vehicle.setSnowSurface(this.env?.surface === "alpine");
    this.vehicle.iceHoles = this.env?.ice?.query ?? null;
    // chassis contacts: where a crash struck (point + normal of the strongest contact per tick)
    this.body.setCollisionCallbackEnabled(true);
    this.collisionObserver = this.body.getCollisionObservable().add((e) => this.onContact(e));
    CAR_BY_BODY.set(this.body, this);
    this.stuck = new StuckDetector(this.spec.stuck);
    this.cache();
    this.resetRenderHistory();
  }

  /** Root height at which the suspension is at its static compression on flat ground. */
  private restHeight(): number {
    return restHeightOf(this.spec);
  }

  /** World position of a weapon mount (from the class's mount points; the cached sim pose, not the render pose). */
  /** The roof gatling's barrel tips in the rendered pose (world) and the turret's axes; false without a gatling. */
  gunMuzzleWorld(pos: Vector3, dir: Vector3, right: Vector3, up: Vector3): boolean {
    return this.model.gunMuzzle(pos, dir, right, up);
  }

  mountWorld(slot: "roof" | "front" | "rear", out: Vector3): Vector3 {
    const m = this.mounts[slot];
    const y = m.y - this.restHeight();
    out.set(
      this.position.x + this.right.x * m.x + this.up.x * y + this.forward.x * m.z,
      this.position.y + this.right.y * m.x + this.up.y * y + this.forward.y * m.z,
      this.position.z + this.right.z * m.x + this.up.z * y + this.forward.z * m.z,
    );
    return out;
  }

  /** Height of the root above the ground at rest (emitters and attachments hang this far below the root). */
  get rideHeight(): number {
    return this.restHeight();
  }

  /**
   * Show the "press R to reset" hint: undrivable and still for TUNING.car.stuck.seconds. Offline / server: this car's
   * detector; online replica: the server's CAR_FLAG_STUCK (the replica's own detector never runs).
   */
  get stuckHint(): boolean {
    return this.stuck.showHint || this.netStuck;
  }

  get wheelsGrounded(): number {
    return this.vehicle.wheelsGrounded;
  }
  /** Grounded wheels that are on the terrain rather than the road. */
  get wheelsOffRoad(): number {
    return this.vehicle.wheelsOffRoad;
  }
  /** Grounded wheels on the ploughed ice lane. */
  get wheelsOnIce(): number {
    return this.vehicle.wheelsOnIce;
  }
  /** Two or more wheels off the asphalt. */
  get offRoad(): boolean {
    return this.vehicle.wheelsOffRoad >= 2;
  }
  get boosting(): boolean {
    return this.vehicle.boostTimeLeft > 0;
  }
  /** Brake lights on (last input braking). */
  get isBraking(): boolean {
    return this.braking;
  }
  /** Powerslide phase (driftModel.ts DRIFT_*: 0 idle, 1 entering, 2 holding, 3 exiting). */
  get driftPhase(): number {
    return this.vehicle.driftPhase;
  }
  get drifting(): boolean {
    return this.vehicle.drifting;
  }
  /** Gear: -1 reverse, 0 neutral, 1..n. */
  get gear(): number {
    return this.gb.gear;
  }
  get rpm(): number {
    return this.gb.rpm;
  }
  /** Smoothed throttle 0..1 (0 when wrecked). */
  get engineLoad(): number {
    return this.gb.load;
  }
  /** Increments at the start of every gear shift. */
  get shiftSeq(): number {
    return this.gb.shiftSeq;
  }
  get shiftDir(): -1 | 0 | 1 {
    return this.gb.shiftDir;
  }
  get shifting(): boolean {
    return this.gb.shiftLeft > 0;
  }
  /** A chassis contact was felt within the last ~0.15 s (audio: metal scrape while it slides along a wall). */
  get inContact(): boolean {
    return this.scrapeLeft > 0;
  }
  /** Bouncing on the rev limiter. */
  get onLimiter(): boolean {
    return this.gb.limiter;
  }
  private stepGears(dt: number, throttle: number, brake: number): void {
    const fwd = this.forwardSpeed;
    stepGearbox(
      this.gb,
      {
        fwdSpeed: fwd,
        latSpeed: this.lateralSpeed,
        throttle,
        brake,
        grounded: this.vehicle.wheelsGrounded > 0,
        drifting: this.vehicle.drifting,
        wrecked: this.hp.wrecked,
        reversing: fwd < -0.5 && brake > 0.05,
      },
      this.gearboxSpec,
      dt,
    );
  }
  /** Per-wheel state (index 0,1 = front, 2,3 = rear; even = left). */
  get wheelStates(): readonly {
    grounded: boolean;
    offRoad: boolean;
    surface: WheelSurface;
    wet: number;
    iceSheet: boolean;
  }[] {
    return this.vehicle.wheels;
  }
  /** World ground contact point of wheel i (read-only; valid while that wheel is grounded). */
  wheelContact(i: number): Vector3 {
    return this.vehicle.contactPoint(i);
  }
  /** World ground normal under wheel i (read-only; valid while that wheel is grounded). */
  wheelNormal(i: number): Vector3 {
    return this.vehicle.groundNormal(i);
  }

  /** Water surface height of the map (undefined without water). */
  get waterLevel(): number | undefined {
    return this.env?.waterLevel;
  }

  get health(): number {
    return this.hp.health;
  }
  /** Out of health: no control, smoking, respawn pending (RaceSession respawns when `wreckOver`). */
  get wrecked(): boolean {
    return this.hp.wrecked;
  }

  /** Wrecked, or at 0 HP / a destroyed engine and wrecked on the next tick: too late to take a box or a kit. */
  get wreckPending(): boolean {
    return this.hp.wreckPending();
  }

  /** Spawn protection (v28, after a wreck respawn): seconds left, 0 = none. Nothing removes HP or parts and no weapon effect lands while > 0. */
  get protectLeft(): number {
    return this.hp.protectLeft;
  }
  /** The car is spawn-protected (protectLeft > 0). Replicas: the server's CAR_FLAG_PROTECTED. */
  get isProtected(): boolean {
    return this.hp.protectLeft > 0;
  }
  /** Starts spawn protection for `s` seconds (the wreck respawn; call after `restore()`, which clears it). */
  startProtect(s: number): void {
    this.hp.startProtect(s);
  }
  /** Ends spawn protection now (a reset press). */
  clearProtect(): void {
    this.hp.protectLeft = 0;
  }
  /** Where this racer was last on the route (v28, track/roadAnchor.ts); null = none yet (a wreck then comes back at the gate / grid slot). */
  anchor: RoadAnchor | null = null;

  /** Damage per part (Damage.ts DAMAGE_PARTS order), 0..100. */
  get damage(): readonly number[] {
    return this.hp.parts;
  }

  /**
   * v35 body damage as a packed integer of 10 levels (bodyDamage.ts packLevels), right in every mode: a replica (online client,
   * spectator, own predicted car) shows what the SERVER said (`netBody`, never its own prediction); an offline car and the server
   * read their own zones. No allocation: read it every frame.
   */
  get bodyDamageBits(): number {
    return this.netBody >= 0 ? this.netBody : this.hp.bodyBits();
  }

  /** The 10 body levels (0..7, BODY_ZONES order) of `bodyDamageBits`. The array is reused: read it, do not keep it. */
  get bodyLevels(): readonly number[] {
    const bits = this.bodyDamageBits;
    if (bits !== this.bodyLevelsOf) {
      unpackLevels(bits, this.bodyLevelsArr);
      this.bodyLevelsOf = bits;
    }
    return this.bodyLevelsArr;
  }
  /** The server's packed body levels (NetCar.bd), or -1 = this car is not a replica: its own zones count. */
  private netBody = -1;
  private bodyLevelsOf = 0;
  private readonly bodyLevelsArr: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);

  /** Replica: the server's body levels (a missing or bad value = none). Every path that shows a snapshot goes through here. */
  setNetBodyBits(bits: number | undefined): void {
    this.netBody = bits !== undefined && validBodyBits(bits) ? bits : 0;
  }

  // ---- v35 body damage on screen (vehicle/damageSchedule.ts): what the mesh shows follows what the car is
  /** True when this car was built with the deformable body (a race car with the setting on at the race start). */
  get hasBodyShape(): boolean {
    return this.model.bodyShape !== null;
  }
  /** The packed body levels the mesh shows now. */
  get bodyDrawnBits(): number {
    return this.drawnBits;
  }
  /** The packed levels the car must show: its body levels, or what a wreck shows (bodyDamage.ts wreckLevels) while wrecked. */
  get bodyShownBits(): number {
    return this.hp.wrecked ? wreckBits(this.bodyDamageBits) : this.bodyDamageBits;
  }
  /**
   * Draws the body with the packed levels `bits` (one damage update: rewrites the vertex buffers). No-op without a deformable body.
   * `before` (flying parts, effects/PartDebris.ts) runs just ahead of the rewrite with what the body shows NOW (dents, hanging
   * pose), the one moment a part that is about to come off can still be copied.
   */
  drawBody(bits: number, before?: (shown: readonly BodyBuffers[], geo: DamageGeometry) => void): void {
    const shape = this.model.bodyShape;
    if (!shape || bits === this.drawnBits) return;
    if (before && this.model.damageGeometry) before(shape.shown(this.drawnBits === 0), this.model.damageGeometry);
    shape.apply(unpackLevels(bits, this.drawLevels));
    this.bodyDrawn(bits);
  }
  /**
   * `drawBody` spread over frames (the race): begins here, `stepBody` does the work. `before` runs now: the loose parts fly at the
   * moment of the hit, the body follows a few frames later. The mesh and `bodyDrawnBits` change only when the work is done.
   */
  beginBody(bits: number, before?: (shown: readonly BodyBuffers[], geo: DamageGeometry) => void): void {
    const shape = this.model.bodyShape;
    if (!shape || bits === this.drawnBits) return;
    if (before && this.model.damageGeometry) before(shape.shown(this.drawnBits === 0), this.model.damageGeometry);
    shape.begin(unpackLevels(bits, this.drawLevels));
    this.pendingBits = bits;
  }
  /** Works about `budgetMs` on a begun redraw; true when nothing is left to do. */
  stepBody(budgetMs: number): boolean {
    if (this.pendingBits < 0) return true;
    if (!this.model.bodyShape!.step(budgetMs)) return false;
    this.bodyDrawn(this.pendingBits);
    return true;
  }
  private bodyDrawn(bits: number): void {
    this.model.surface?.set(unpackLevels(bits, this.drawLevels), this.hp.wrecked);
    this.drawnBits = bits;
    this.pendingBits = -1;
  }
  /** The damage geometry of the deformable body (null without one): part ranges for the flying parts. */
  get bodyGeometry(): DamageGeometry | null {
    return this.model.damageGeometry;
  }
  /** The model frame's world matrix, current (the flying parts start from it). */
  modelWorld(out: Matrix): Matrix {
    const m = this.model.damageGeometry?.meshes[0]?.mesh;
    if (!m) return out.copyFrom(Matrix.IdentityReadOnly);
    // parents first: a stale ancestor would give last frame's pose
    const chain: TransformNode[] = [];
    for (let n: Node | null = m; n; n = n.parent) if (n instanceof TransformNode) chain.push(n);
    for (let i = chain.length - 1; i >= 0; i--) chain[i]!.computeWorldMatrix(true);
    return out.copyFrom(m.getWorldMatrix());
  }

  // ---- v35 wheels that come off a wreck (effects/PartDebris.ts drives them; visual only: the physics wheel never leaves)
  private readonly wheelOff: boolean[] = [false, false, false, false];
  private readonly wheelHome: (Node | null)[] = [null, null, null, null];
  /** Takes wheel visual `i` off the car (it keeps its world pose; the caller moves it). False when it is off already or the car has no visual wheel. */
  detachWheel(i: number): boolean {
    const v = this.wheelVisuals[i];
    if (!v || this.wheelOff[i]) return false;
    v.pivot.computeWorldMatrix(true);
    this.wheelHome[i] = v.pivot.parent;
    v.pivot.setParent(null);
    if (!v.pivot.rotationQuaternion) v.pivot.rotationQuaternion = Quaternion.Identity();
    this.wheelOff[i] = true;
    return true;
  }
  /** Puts every detached wheel back (respawn, reset, dispose, the setting going off). */
  attachWheels(): void {
    for (let i = 0; i < 4; i++) {
      if (!this.wheelOff[i]) continue;
      const v = this.wheelVisuals[i]!;
      v.pivot.parent = this.wheelHome[i] as TransformNode | null;
      v.pivot.rotationQuaternion = null;
      v.pivot.rotation.set(0, 0, 0);
      v.spin.rotation.set(0, 0, 0);
      this.wheelOff[i] = false;
    }
  }
  wheelDetached(i: number): boolean {
    return this.wheelOff[i] === true;
  }
  get wheelsOff(): number {
    return (
      (this.wheelOff[0] ? 1 : 0) + (this.wheelOff[1] ? 1 : 0) + (this.wheelOff[2] ? 1 : 0) + (this.wheelOff[3] ? 1 : 0)
    );
  }
  /** The visual wheel `i` (pivot = hub, spin = the turning part). */
  wheelVisual(i: number): WheelParts | undefined {
    return this.wheelVisuals[i];
  }
  /** Draws the undamaged body (the damage setting went off). */
  restoreBody(): void {
    const shape = this.model.bodyShape;
    this.pendingBits = -1; // a begun redraw is dropped (the deformer finishes it before its next run)
    if (!shape || this.drawnBits === 0) return;
    shape.restore();
    this.model.surface?.set(null, false);
    this.drawnBits = 0;
  }
  /** v35 WP4: paint wear on / off (the setting is high); the lights and cracked glass follow the drawn levels in any setting. */
  setSurfaceWear(on: boolean): void {
    this.model.surface?.setWear(on);
  }
  /** v35 WP4: how far the crushed tail has moved the exhaust tips (x y z, model frame, m); null = a car without damage geometry. Live array. */
  get exhaustOffset(): readonly number[] | null {
    return this.model.bodyShape?.exhaustOffset ?? null;
  }
  /** v35 WP4: the four lamps as drawn (head L, head R, tail L, tail R: 0 whole, 1 cracked, 2 out); null = a car without damage geometry. */
  get lampStates(): readonly (0 | 1 | 2)[] | null {
    return this.model.surface?.lamps ?? null;
  }
  private drawnBits = 0;
  private pendingBits = -1; // the levels a begun redraw is working towards, -1 = none
  private readonly drawLevels: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);

  /** Debug: sets one body zone to `level` 0..7 (a replica changes what it shows; the server's next snapshot replaces it). */
  setBodyLevel(zone: number, level: number): void {
    if (zone < 0 || zone >= BODY_ZONE_COUNT) return;
    const l = level > 0 ? Math.min(BODY_LEVEL_MAX, Math.floor(level)) : 0;
    if (this.netBody >= 0) {
      const sh = 2 ** (BODY_BITS_PER_ZONE * zone);
      this.netBody += (l - (Math.floor(this.netBody / sh) & 7)) * sh;
    } else this.hp.setBody(zone, BODY_LEVEL_AT[l]!);
  }

  /** Current top speed without boost after engine damage, km/h. */
  get topSpeedKmh(): number {
    return this.spec.maxSpeedKmh * this.mods.topSpeed;
  }

  /** Sets one part's damage (index in DAMAGE_PARTS, or -1 for every part); engine 100 wrecks on the next tick. */
  setDamage(part: number, pct: number): void {
    if (part < 0) for (let i = 0; i < PART_COUNT; i++) this.hp.setPart(i, pct);
    else this.hp.setPart(part, pct);
    handlingMods(this.hp.parts, this.mods);
  }

  /** A hit of `hp` struck from `angleDeg` in the car frame (0 front, 90 right), through the same path as a crash. */
  applyImpactAt(angleDeg: number, hp: number): void {
    this.applyHit({ hp, fromAngleDeg: angleDeg, kind: "crash", partGain: TUNING.damage.parts.hitGain });
  }

  /**
   * A spike strip punctured wheel `wheel`: `part` is added to that wheel's part damage (so the wheel handling effects apply)
   * and `hp` hit points are lost. A hit from below: shields do not cover it.
   */
  puncture(wheel: number, part: number, hp: number, source = -1): void {
    if (this.hp.wrecked || this.hp.protectLeft > 0) return;
    this.hp.setPart(wheel, (this.hp.parts[wheel] ?? 0) + part);
    this.hp.puncture(hp, source);
    handlingMods(this.hp.parts, this.mods);
  }

  /** Keeps the strongest chassis contact of this tick (car-local point, vertical share of the normal). */
  private onContact(e: IPhysicsCollisionEvent): void {
    if (e.point) this.noteContact(e.impulse, e.point, e.normal, CAR_BY_BODY.get(e.collidedAgainst) ?? null);
  }

  /** Keeps the strongest body contact of the tick (Havok's, or the ground guard's push on a landing). */
  private noteContact(impulse: number, point: Vector3, normal: Vector3 | null, other: Car | null): void {
    if (impulse <= this.contactImpulse) return;
    this.contactImpulse = impulse;
    this.contactCar = other;
    const q = this.root.rotationQuaternion as Quaternion;
    const rel = this.tmpV.copyFrom(point).subtractInPlace(this.root.position);
    const r = AXIS_RIGHT.rotateByQuaternionToRef(q, this.contactLocal);
    const x = Vector3.Dot(rel, r);
    const f = AXIS_FORWARD.rotateByQuaternionToRef(q, this.contactLocal);
    const z = Vector3.Dot(rel, f);
    const u = AXIS_UP.rotateByQuaternionToRef(q, this.contactLocal);
    const y = Vector3.Dot(rel, u);
    this.contactNormalUp = normal ? Math.abs(Vector3.Dot(normal, u)) : 0;
    this.contactLocal.set(x, y, z);
  }

  /** Where this tick's crash came from: the strongest contact, else the opposite of the velocity change. */
  private hitFrom(): { angle: number; below: boolean } {
    const c = this.spec;
    const P = TUNING.damage.parts;
    if (this.contactImpulse > 0) {
      return {
        angle: hitAngle(this.contactLocal.x, this.contactLocal.z, c.width / 2, c.length / 2),
        below: this.contactNormalUp > P.belowNormalY,
      };
    }
    // the obstacle pushed the car away from it: the struck side is opposite the velocity change
    const dx = this.prevVel.x - this.velocity.x;
    const dy = this.prevVel.y - this.velocity.y;
    const dz = this.prevVel.z - this.velocity.z;
    const lx = dx * this.right.x + dy * this.right.y + dz * this.right.z;
    const ly = dx * this.up.x + dy * this.up.y + dz * this.up.z;
    const lz = dx * this.forward.x + dy * this.forward.y + dz * this.forward.z;
    const len = Math.hypot(lx, ly, lz) || 1;
    return { angle: hitAngle(lx, lz), below: -ly / len > P.belowNormalY };
  }

  /** A repair kit: full HP, no part damage (CarHealth.repairKit); handling follows. False = not taken (wrecked, nothing to repair). */
  repairKit(): boolean {
    if (!this.hp.repairKit()) return false;
    handlingMods(this.hp.parts, this.mods);
    return true;
  }

  /** Takedown (CarPerk.takedownHp): repairs `hp` HP, capped at the class max; part damage stays. Returns the HP gained (0 for a wrecked car). */
  healBy(hp: number): number {
    if (this.hp.wrecked || this.hp.health <= 0 || hp <= 0) return 0;
    const to = Math.min(this.spec.damage.maxHealth, this.hp.health + hp);
    const gained = to - this.hp.health;
    this.hp.health = to;
    return gained;
  }

  /** Sets the health (0 wrecks the car on the next tick). */
  setHealth(hp: number): void {
    this.hp.health = Math.max(0, Math.min(this.spec.damage.maxHealth, hp));
  }

  /** Full health, not wrecked (respawn, reset). The next impact check is skipped. */
  restore(): void {
    this.attachWheels();
    this.resetIce();
    this.wreckCause = null;
    this.fellJump = -1;
    this.oil.fill(1);
    this.hp.reset();
    handlingMods(this.hp.parts, this.mods);
    this.hp.skipImpact = 2;
    this.stuck.reset();
    this.cache();
    this.resetRenderHistory();
    this.prevVel.copyFrom(this.velocity);
  }

  /**
   * An external push for this tick (force zones, the jump launch assist): (ax, ay, az) is a world acceleration in m/s^2 applied for
   * dt seconds as an impulse at the centre of mass (no torque). Havok wakes a sleeping body.
   */
  push(ax: number, ay: number, az: number, dt: number): void {
    const m = this.spec.mass * dt;
    const com = this.pushAt.copyFrom(this.position);
    com.x += this.up.x * this.spec.centerOfMassY;
    com.y += this.up.y * this.spec.centerOfMassY;
    com.z += this.up.z * this.spec.centerOfMassY;
    this.body.applyImpulse(this.pushV.set(ax * m, ay * m, az * m), com);
  }

  /** Fell into a mandatory jump's chasm (docs/PLAN-v31-maps.md): wrecked now, whatever its health or protection. */
  fall(jump: number): void {
    if (this.hp.wrecked) return;
    this.wreckCause = "fell";
    this.fellJump = jump;
    this.hp.fall();
  }

  /** Counts the wreck down; true on the tick the car is due to respawn. Call once per tick. */
  wreckOver(dt: number): boolean {
    return this.hp.tickWreck(dt);
  }

  /** Skip the crash check for `ticks` ticks after an impulse that applies its own damage (missile). */
  ignoreImpact(ticks = 2): void {
    this.hp.skipImpact = Math.max(this.hp.skipImpact, ticks);
  }

  /**
   * One tick. `engineThrottle` (optional) is what the gearbox sees as the throttle instead of `input.throttle`: the
   * countdown grid hold feeds the physics both pedals, while the engine should only rev when the driver asks for it.
   */
  update(dt: number, input: InputState, engineThrottle?: number): void {
    if (this.hp.wrecked) input = NEUTRAL_INPUT;
    else if (this.waterDepth > 0) {
      // bogged down: the engine fades out with depth, and the water drags the car to a halt
      const bog = waterBog(this.waterDepth);
      if (bog > 0) {
        input = { ...input, throttle: input.throttle * (1 - bog) };
        const k = Math.max(0, 1 - TUNING.damage.water.drag * bog * dt);
        this.body.getLinearVelocityToRef(this.velocity);
        this.body.setLinearVelocity(this.tmpV.set(this.velocity.x * k, this.velocity.y, this.velocity.z * k));
        this.prevVel.x *= k;
        this.prevVel.z *= k;
      }
    }
    const wrapSteer = this.hp.wrapSteerMax();
    if (wrapSteer < 1 && !this.hp.wrecked && Math.abs(input.steer) > wrapSteer)
      input = { ...input, steer: input.steer < 0 ? -wrapSteer : wrapSteer }; // a chain round the wheels: the steering barely moves
    handlingMods(this.hp.parts, this.mods);
    this.vehicle.airAssist = this.hp.knockLeft <= 0; // a missile tumble is not levelled out
    this.vehicle.knockGrip = Math.min(this.hp.knockGrip(), this.hp.wrapGripMul());
    oilSummary(this.oil, this.oilNow);
    this.vehicle.oilLevel = this.oilNow.level;
    this.vehicle.wetness = this.env?.wetness ? this.env.wetness() : 0;
    this.vehicle.phaseSurface = this.env?.phaseSurface ? this.env.phaseSurface(this.position.x, this.position.z) : null;
    this.vehicle.oilInSlick = this.oilNow.inSlick;
    this.vehicle.update(dt, input, this.mods, this.oil);
    this.setGuarded(this.vehicle.guardGround(dt));
    if (this.groundLost && this.vehicle.guardRefused && this.vehicle.bodyAtGround(dt)) this.restoreGround();
    if (this.vehicle.guardHit > 0)
      this.noteContact(this.vehicle.guardHit, this.vehicle.guardHitPoint, this.vehicle.guardHitNormal, null);
    this.braking = input.brake > 0.05;
    this.throttle = engineThrottle ?? input.throttle;
    this.stepGears(dt, this.throttle, input.brake);
    if (this.vehicle.flippedTime > this.spec.flipRecoverTime) this.recoverUpright();
  }

  /** Stuck on the roof / side: put the car back on its wheels where it is (same heading). */
  private recoverUpright(): void {
    const heading = Math.atan2(this.forward.x, this.forward.z);
    const p = this.root.position;
    // p.y is only a hint of which surface we are on (e.g. under or on a bridge); the pose is
    // found by ray casts from just above it
    // not a fresh start for the stuck timer: a car that keeps falling back over / stays wedged must still get the hint
    const stuck = this.stuck.snapshot();
    this.teleport({ position: new Vector3(p.x, p.y - this.restHeight(), p.z), heading }, 0);
    this.stuck.restore(stuck);
  }

  /**
   * Root position and rotation that rest the car on the ground below `spot` (spot.position.y is the
   * surface height there). The surface is probed with one ray per wheel against the GROUND group, so
   * the car is aligned to slopes and banking; without hits (or no physics yet) it stands level at the
   * spot's height.
   */
  private surfacePose(spot: Spot): { position: Vector3; rotation: Quaternion; forward: Vector3 } {
    const c = this.spec;
    const h = spot.heading;
    const fwd = new Vector3(Math.sin(h), 0, Math.cos(h));
    const right = new Vector3(Math.cos(h), 0, -Math.sin(h));
    const level = {
      position: new Vector3(spot.position.x, spot.position.y + this.restHeight(), spot.position.z),
      rotation: Quaternion.RotationAxis(Vector3.Up(), h),
      forward: fwd,
    };
    const engine = this.scene.getPhysicsEngine() as unknown as GroundProbe | null;
    if (!engine || typeof engine.raycastToRef !== "function") return level;
    const pts: Vector3[] = [];
    const ray = new PhysicsRaycastResult();
    for (const [sx, sz] of [
      [-1, 1],
      [1, 1],
      [-1, -1],
      [1, -1],
    ] as const) {
      const x = spot.position.x + right.x * sx * c.trackHalf + fwd.x * sz * c.wheelBaseHalf;
      const z = spot.position.z + right.z * sx * c.trackHalf + fwd.z * sz * c.wheelBaseHalf;
      const from = new Vector3(x, spot.position.y + 2.5, z);
      const to = new Vector3(x, spot.position.y - 4, z);
      ray.reset(from, to);
      engine.raycastToRef(from, to, ray, { collideWith: GROUND_QUERY });
      if (!ray.hasHit) return level;
      pts.push(ray.hitPointWorld.clone());
    }
    const [fl, fr, bl, br] = pts as [Vector3, Vector3, Vector3, Vector3];
    const normal = Vector3.Cross(fl.subtract(br), fr.subtract(bl)).normalize();
    if (normal.y < 0) normal.scaleInPlace(-1);
    if (normal.y < 0.5) return level; // not a drivable surface
    const f = fwd.subtract(normal.scale(Vector3.Dot(fwd, normal))).normalize();
    const r = Vector3.Cross(normal, f).normalize();
    const centre = fl.add(fr).add(bl).add(br).scale(0.25).add(normal.scale(this.restHeight()));
    return { position: centre, rotation: Quaternion.RotationQuaternionFromAxis(r, normal, f), forward: f };
  }

  postPhysics(dt: number): void {
    this.cache();
    this.captureRenderTick(false);
    const hp = this.hp;
    const veh = this.vehicle;
    const dv = impactDv(this.prevVel, this.velocity, this.dvTmp);
    if (dv >= AUDIO_IMPACT_DV && hp.skipImpact === 0) {
      this.impactSeq++;
      this.lastImpactDv = dv;
    }
    this.scrapeLeft = this.contactImpulse > 0 ? SCRAPE_HOLD_S : Math.max(0, this.scrapeLeft - dt);
    hp.impact(dv, this.hitFromFn, this.ramFn, veh.wheelsGrounded === 0 || veh.wheelsOffRoad > 0);
    hp.rampTick(veh.wheelsGrounded, veh.wheelsOnRamp > 0, dt);
    const touching = veh.wheelsGrounded > 0 || this.contactImpulse > 0;
    hp.roofTick(this.up.y, !touching, touching); // v22: a knocked car landing on its roof / side
    hp.knockTick(this.vehicle.wheelsGrounded === 4 && this.up.y > 0.9, dt);
    hp.slideTick(this.vehicle.wheelsGrounded >= 2, dt);
    hp.wrapTick(dt);
    hp.protectTick(dt);
    if (this.env?.ice) this.stepIce(dt);
    hp.water(this.waterDepth, dt);
    this.prevVel.copyFrom(this.velocity);
    this.contactImpulse = 0;
    this.contactCar = null;
    hp.checkWreck();
    this.stuck.update(dt, {
      x: this.position.x,
      z: this.position.z,
      upY: this.up.y,
      wheelsGrounded: veh.wheelsGrounded,
    });
  }

  /** The chassis collides with ice (default) or not (falling through a hole). */
  private setIceCollide(on: boolean): void {
    this.iceCollide = on;
    this.applyCollideMask();
  }

  /** The ground guard answers for the ground this tick: Havok leaves out the seamed road and terrain meshes. */
  private setGuarded(on: boolean): void {
    if (on === this.guarded) return;
    this.guarded = on;
    if (on) this.groundLost = true;
    this.applyCollideMask();
  }

  /**
   * Gives the body its contacts with road and terrain back. The mask alone does not: Havok only looks at the filter when a pair of
   * bodies first comes near, so a group given back to the same shape can stay without contacts for as long as the car is over that
   * mesh, and a car that rolls after a landing sinks through the road. A shape Havok has not seen on this body makes it find every
   * pair again, so the spare box takes over. Only when the body is about to touch the ground: the swap also drops the contacts the
   * body has with everything else, and a car on its wheels does not need it.
   */
  private restoreGround(): void {
    const spare = this.spareShape;
    this.spareShape = this.chassisShape;
    this.chassisShape = spare;
    this.applyCollideMask();
    this.body.shape = spare;
    this.groundLost = false;
  }

  private applyCollideMask(): void {
    const off = this.guarded ? GROUND_QUERY : this.iceCollide ? 0 : CollisionGroup.ICE;
    this.chassisShape.filterCollideMask = CHASSIS_COLLIDE & ~off;
  }

  /** Back on the ice for good: a respawn / teleport / restore. */
  private resetIce(): void {
    if (this.iceState !== "none") this.setIceCollide(true);
    this.iceState = "none";
    this.sunkTime = 0;
    this.sunkBy = -1;
    this.justSunk = false;
    this.justRim = false;
    this.holeOwner = -1;
  }

  /**
   * Breakable ice, once per tick after the physics step: a car whose centre is inside a hole (current radius less
   * `sinkMargin`) drops ICE from its chassis mask and falls; if its centre leaves the hole while the chassis is still above
   * the surface the ice comes back (a fast car skims and bangs onto the far rim); once the root is below the surface it is
   * sunk: wrecked after `sinkWreckS` whatever its health ("drowned", credited to the hole's owner by the session).
   */
  private stepIce(dt: number): void {
    const ice = this.env!.ice!;
    const H = TUNING.ice.holes;
    const p = this.position;
    if (this.iceState === "none" && (!ice.query.active() || this.hp.protectLeft > 0)) return; // protected: no fall through an open hole
    const hole = this.iceState === "sunk" ? null : ice.holes.holeAt(p.x, p.z, ice.tick(), -H.sinkMargin);
    const iceY = this.env!.groundHeight(p.x, p.z, p.y);
    const next = stepIceSink(this.iceState, hole !== null, p.y, iceY + this.restHeight());
    if (next !== this.iceState) {
      if (next === "falling") {
        this.setIceCollide(false);
        this.body.applyImpulse(this.tmpV.set(0, -1, 0), this.position); // a parked (sleeping) car must wake up and fall
        this.holeOwner = hole?.owner ?? -1;
      } else if (next === "none") {
        this.setIceCollide(true);
        if (this.velocity.y < -H.rimMinDropMs) this.justRim = true; // skimmed out and banged onto the far rim
      } else {
        this.justSunk = true;
        this.sunkTime = 0;
        this.sunkBy = this.holeOwner;
      }
      this.iceState = next;
    }
    if (next === "sunk") {
      this.sunkTime += dt;
      if (this.sunkTime >= H.sinkWreckS && !this.hp.wrecked) {
        this.wreckCause = "drowned";
        this.hp.health = 0; // checkWreck (end of this postPhysics) wrecks it
      }
    }
  }

  /**
   * Ram plate: a car-to-car crash from inside the front plate's sector moves most of its damage onto the other car
   * and shoves it (TUNING.weapons.ram). Returns the crash hit points that stay on this car (the plate absorbs those).
   */
  private ram(loss: number, from: { angle: number; below: boolean }): number {
    const other = this.contactCar;
    if (other === null || other.hp.wrecked || !isRam(this.loadout, from.angle, from.below, true)) return loss;
    const R = TUNING.weapons.ram;
    const { keep, moved } = ramSplit(loss, R.damageShare);
    const rel = this.tmpV.copyFrom(this.position).subtractInPlace(other.position);
    const angle = hitAngle(
      Vector3.Dot(rel, other.right),
      Vector3.Dot(rel, other.forward),
      other.spec.width / 2,
      other.spec.length / 2,
    );
    // shove along the line between the cars (flat) with a bit of lift
    const dx = other.position.x - this.position.x;
    const dz = other.position.z - this.position.z;
    const len = Math.hypot(dx, dz) || 1;
    const push = new Vector3(
      (dx / len) * R.impulse * (1 - R.upFraction),
      R.impulse * R.upFraction,
      (dz / len) * R.impulse * (1 - R.upFraction),
    );
    other.applyHit({
      hp: moved * R.damageMul,
      fromAngleDeg: angle,
      kind: "crash",
      partGain: TUNING.damage.parts.hitGain,
      impulse: push,
      point: other.position,
      source: this.index, // the one crash that is credited: it comes from this car's Ram plate
      item: "ramplate",
    });
    return keep;
  }

  private pushShieldEvent(slot: "front" | "rear", kind: "hit" | "break"): void {
    const ev = this.shieldEvents;
    for (let i = ev.length - 1; i >= 0 && i >= ev.length - 4; i--)
      if (ev[i]!.slot === slot && ev[i]!.kind === kind) return; // one per tick is enough
    if (ev.length < 16) ev.push({ slot, kind });
  }

  /** The shield on `slot` fell off by itself (its time ran out): same event as a break. */
  expireShield(slot: "front" | "rear"): void {
    this.pushShieldEvent(slot, "break");
  }

  /** Takes the shield events since the last call (the session turns them into net events and effects). */
  drainShieldEvents(out: ShieldEvent[]): void {
    out.length = 0;
    for (const e of this.shieldEvents) out.push(e);
    this.shieldEvents.length = 0;
  }

  /** Takes the health losses since the last call (CarHealth.drainDamageEvents; the entries are shared, read them at once). */
  drainDamageEvents(out: DamageEvent[]): void {
    this.hp.drainDamageEvents(out);
  }

  /** Replica: make the body a kinematic proxy (no simulation reacts to it; the static world stays raycastable). */
  makeReplicaProxy(): void {
    this.netBody = 0; // a replica shows the server's body damage from now on (setNetBodyBits)
    this.body.setMotionType(PhysicsMotionType.ANIMATED);
    this.body.disablePreStep = false;
  }

  /**
   * Replica, own car with prediction on: a simulated body again (the constructor's setup). The caller puts the car at a
   * state (`setState`) right after, which also pushes the transform to the body.
   */
  makePredicted(): void {
    this.body.setMotionType(PhysicsMotionType.DYNAMIC);
    this.body.disablePreStep = true;
    this.netStuck = false; // the car's own stuck detector runs again
    this.clearRenderCorrection();
  }

  /**
   * Replica, a remote car as a collision proxy of the predicted car: at pose `p` / `q` moving with `v` / `w` (the
   * kinematic body is carried to it by the next physics step's pre-step and moves at that velocity during the step).
   */
  setProxyKinematics(
    p: readonly [number, number, number],
    q: readonly [number, number, number, number],
    v: readonly [number, number, number],
    w: readonly [number, number, number],
  ): void {
    this.root.position.set(p[0], p[1], p[2]);
    (this.root.rotationQuaternion as Quaternion).set(q[0], q[1], q[2], q[3]);
    this.root.computeWorldMatrix(true);
    const plugin = this.scene.getPhysicsEngine()!.getPhysicsPlugin() as HavokPlugin;
    plugin.setPhysicsBodyTransformation(this.body, this.root); // the proxy's pre-step type is TELEPORT (makeReplicaProxy)
    this.body.setLinearVelocity(this.tmpV.set(v[0], v[1], v[2]));
    this.body.setAngularVelocity(this.dvTmp.set(w[0], w[1], w[2]));
  }

  /**
   * Replica: shows the car at a (interpolated) snapshot state: transform, every cached field the visuals, HUD and
   * effects read, the display flags (boosting/drifting/braking), health, held item, and the wheel rays (probe) so
   * wheel visuals, skid marks and dust follow the ground. `dt` = seconds since the previous call (wreck countdown).
   */
  applyNetState(
    s: Pick<NetCar, "p" | "q" | "v" | "st" | "f" | "hp" | "dm" | "ld" | "gt" | "gh" | "sl" | "wr" | "bd">,
    dt: number,
  ): void {
    this.setNetBodyBits(s.bd);
    const q = this.root.rotationQuaternion as Quaternion;
    this.root.position.set(s.p[0], s.p[1], s.p[2]);
    q.set(s.q[0], s.q[1], s.q[2], s.q[3]);
    q.normalize();
    // a remote car that just left the near tier is still blending from where the forward simulation drew it
    if (!isClear(this.renderCorrection)) {
      const pos = this.corrPos;
      const rot = this.corrRot;
      pos[0] = s.p[0];
      pos[1] = s.p[1];
      pos[2] = s.p[2];
      rot[0] = q.x;
      rot[1] = q.y;
      rot[2] = q.z;
      rot[3] = q.w;
      applyCorrection(this.renderCorrection, pos, rot);
      this.root.position.set(pos[0]!, pos[1]!, pos[2]!);
      q.set(rot[0]!, rot[1]!, rot[2]!, rot[3]!);
    }
    this.root.computeWorldMatrix(true);
    this.position.copyFrom(this.root.position);
    AXIS_FORWARD.rotateByQuaternionToRef(q, this.forward);
    AXIS_RIGHT.rotateByQuaternionToRef(q, this.right);
    AXIS_UP.rotateByQuaternionToRef(q, this.up);
    this.velocity.set(s.v[0], s.v[1], s.v[2]);
    this.speedKmh = this.velocity.length() * 3.6;
    this.forwardSpeed = Vector3.Dot(this.velocity, this.forward);
    this.lateralSpeed = Vector3.Dot(this.velocity, this.right);
    this.heading = Math.atan2(this.forward.x, this.forward.z);
    this.yawRate = 0;
    this.slipAngle = slipOf(this.forwardSpeed, this.lateralSpeed);
    this.updateWaterDepth();
    this.braking = (s.f & CAR_FLAG_BRAKING) !== 0;
    this.throttle = (s.f & CAR_FLAG_THROTTLE) !== 0 ? 1 : 0;
    this.vehicle.boostTimeLeft = s.f & CAR_FLAG_BOOSTING ? 1 : 0;
    this.vehicle.drifting = (s.f & CAR_FLAG_DRIFTING) !== 0;
    this.hp.health = s.hp;
    this.applyNetProtect(s.f, dt);
    for (let i = 0; i < PART_COUNT; i++) this.hp.parts[i] = s.dm?.[i] ?? 0;
    handlingMods(this.hp.parts, this.mods);
    // a Chain shot wrap (v23): the chain round the wheels is drawn from it
    if (s.wr) {
      this.hp.wrapLeft = s.wr[0];
      this.hp.wrapSteer = s.wr[1];
      this.hp.wrapGrip = s.wr[2];
    } else if (this.hp.wrapLeft > 0) this.hp.clearWrap();
    this.netStuck = (s.f & CAR_FLAG_STUCK) !== 0;
    const wrecked = (s.f & CAR_FLAG_WRECKED) !== 0;
    if (this.hp.wrecked && !wrecked) this.iceState = "none"; // replica: a sunk car respawned (the `sunk` event sets "sunk")
    if (wrecked) this.hp.wreckLeft = this.hp.wrecked ? Math.max(0, this.hp.wreckLeft - dt) : TUNING.damage.wreckSeconds;
    else this.hp.wreckLeft = 0;
    this.hp.wrecked = wrecked;
    this.applyNetItems(s, dt);
    this.vehicle.probe(s.st);
    this.stepGears(dt, this.throttle, this.braking ? 1 : 0);
    this.syncRenderFields();
  }

  /**
   * Replica, a remote car that is simulated here (the near tier): the parts of a snapshot state that are not physics, from the
   * (interpolated) state of the render tick: the mounted items and shields, the gatling. The pose, the velocities, the health
   * and the flags of the car are the simulation's own.
   */
  applyNetPresentation(
    s: Pick<NetCar, "f" | "ld" | "gt" | "gh" | "sl"> & Partial<Pick<NetCar, "wr" | "bd">>,
    dt: number,
  ): void {
    this.setNetBodyBits(s.bd);
    this.applyNetItems(s, dt);
    this.applyNetProtect(s.f, dt);
    // a Chain shot wrap (v23) starts here when the snapshot says so; the simulation then counts it down itself and the snapshot
    // only ends it early when the run is about to end anyway (the snapshot is the render tick, a little behind the simulation)
    if (s.wr) {
      if (this.hp.wrapLeft <= 0) {
        this.hp.wrapLeft = s.wr[0];
        this.hp.wrapSteer = s.wr[1];
        this.hp.wrapGrip = s.wr[2];
      }
    } else if (this.hp.wrapLeft > 0 && this.hp.wrapLeft < 0.35) this.hp.clearWrap();
  }

  /** v28 spawn protection on a replica: only the flag is known, so a nominal protectS counts down from the first snapshot that shows it. */
  private applyNetProtect(f: number, dt: number): void {
    const hp = this.hp;
    hp.protectLeft =
      (f & CAR_FLAG_PROTECTED) !== 0
        ? hp.protectLeft > 0
          ? Math.max(0.001, hp.protectLeft - dt)
          : (this.spec.perk.protectS ?? TUNING.respawn.protectS)
        : 0;
  }

  private applyNetItems(s: Pick<NetCar, "f" | "ld" | "gt" | "gh" | "sl">, dt: number): void {
    // a shield's seconds left ride in `sl` (tenths); without it, count the old value down here
    const prevShield = [this.loadout.front, this.loadout.rear];
    decodeLoadout(s.ld, this.loadout);
    [this.loadout.front, this.loadout.rear].forEach((cur, i) => {
      if (cur === null || !isShield(cur)) return;
      const wire = s.sl?.[i];
      if (wire !== undefined && wire > 0) {
        cur.ttl = wire / 10;
        return;
      }
      const prev = prevShield[i]!;
      if (prev === null || prev.id !== cur.id || cur.hp > prev.hp) return;
      cur.ttl = Math.max(0.01, prev.ttl - dt);
    });
    // gatling: the flags say whether it fires, which way it aims and whether it is overheated (the session slews the yaw)
    const g = this.gun;
    g.firing = (s.f & CAR_FLAG_FIRING) !== 0;
    g.back = (s.f & CAR_FLAG_AIMBACK) !== 0;
    g.locked = (s.f & CAR_FLAG_OVERHEAT) !== 0;
    g.target = s.gt ?? -1;
    if (this.loadout.roof?.id === "gatling") this.loadout.roof.heat = (s.gh ?? 0) / 100;
    else resetGun(g);
    // the Smoke trail: the hold timer is not replicated, the flag says the trail is being laid (weapons/smokeItem.ts smokeTrailing)
    const rear = this.loadout.rear;
    if (rear !== null && rear.id === "smoke")
      rear.heat = (s.f & CAR_FLAG_SMOKING) !== 0 ? TUNING.weapons.smoke.holdDelayS : 0;
  }

  /**
   * Replica: after `setProxyKinematics` put this remote car at a dead-reckoned pose, the cached sim pose (position, axes, velocity:
   * what the tether ends of the predicted step read) follows it. The next `applyNetState` writes the drawn pose again.
   */
  syncCachedPose(v: readonly [number, number, number]): void {
    const q = this.root.rotationQuaternion as Quaternion;
    this.position.copyFrom(this.root.position);
    AXIS_FORWARD.rotateByQuaternionToRef(q, this.forward);
    AXIS_RIGHT.rotateByQuaternionToRef(q, this.right);
    AXIS_UP.rotateByQuaternionToRef(q, this.up);
    this.velocity.set(v[0], v[1], v[2]);
  }

  /**
   * After `setState` put the car at a state that was built from a snapshot (net/nearCars.ts): casts the wheel rays at the new
   * pose and takes the suspension lengths of the damper memory from them, so the first simulated tick sees no jump in the
   * compression speed. Does not touch anything else.
   */
  settleSuspension(): void {
    this.vehicle.probeAndSettle();
  }

  private syncRenderFields(): void {
    this.renderPosition.copyFrom(this.position);
    this.renderForward.copyFrom(this.forward);
    this.renderVelocity.copyFrom(this.velocity);
    this.renderHeading = this.heading;
    this.renderSpeedKmh = this.speedKmh;
    this.renderForwardSpeed = this.forwardSpeed;
  }

  private wheelLen(i: number): number {
    const w = this.vehicle.wheels[i];
    const L0 = suspensionFullLength(this.spec);
    return w.grounded ? L0 - w.compression * 2 * this.spec.suspensionTravel : L0;
  }

  /** Shifts the tick history (curr -> prev) and captures the current tick from the physics state. */
  private captureRenderTick(reset: boolean): void {
    if (!reset) {
      this.rPrevPos.copyFrom(this.rCurrPos);
      this.rPrevVel.copyFrom(this.rCurrVel);
      this.rPrevRot.copyFrom(this.rCurrRot);
      for (let i = 0; i < 4; i++) this.rPrevLen[i] = this.rCurrLen[i];
    }
    this.rCurrPos.copyFrom(this.root.position);
    this.rCurrVel.copyFrom(this.velocity);
    this.rCurrRot.copyFrom(this.root.rotationQuaternion as Quaternion);
    for (let i = 0; i < 4; i++) this.rCurrLen[i] = this.wheelLen(i);
    if (reset) {
      this.rPrevPos.copyFrom(this.rCurrPos);
      this.rPrevVel.copyFrom(this.rCurrVel);
      this.rPrevRot.copyFrom(this.rCurrRot);
      for (let i = 0; i < 4; i++) this.rPrevLen[i] = this.rCurrLen[i];
    }
  }

  /** Every discontinuity (spawn, teleport, state restore, respawn): nothing interpolates across the jump. */
  resetRenderHistory(): void {
    this.captureRenderTick(true);
    this.renderPoseApplied = false;
    this.renderAlpha = 1;
  }

  /**
   * Render only: moves root to the pose `alpha` of the way from the previous to the current tick and fills the
   * render* fields. Call restorePhysicsPose() after rendering. Never in replica mode.
   */
  applyRenderPose(alpha: number): void {
    const a = Math.min(1, Math.max(0, alpha));
    this.simPoseAt(a);
    const sp = this.simPos;
    const sr = this.simRot;
    const c = this.renderCorrection;
    // the correction of a replay still fading out: added on top of the interpolated pose (everything that reads the
    // drawn pose below sees the corrected one)
    if (c.x !== 0 || c.y !== 0 || c.z !== 0 || c.qw !== 1) applyCorrection(c, sp, sr);
    this.drawnPos[0] = sp[0]!;
    this.drawnPos[1] = sp[1]!;
    this.drawnPos[2] = sp[2]!;
    this.drawnRot[0] = sr[0]!;
    this.drawnRot[1] = sr[1]!;
    this.drawnRot[2] = sr[2]!;
    this.drawnRot[3] = sr[3]!;
    this.root.position.set(sp[0]!, sp[1]!, sp[2]!);
    const q = this.root.rotationQuaternion as Quaternion;
    q.set(sr[0]!, sr[1]!, sr[2]!, sr[3]!);
    this.root.computeWorldMatrix(true);
    this.renderPosition.copyFrom(this.root.position);
    AXIS_FORWARD.rotateByQuaternionToRef(q, this.renderForward);
    this.renderHeading = Math.atan2(this.renderForward.x, this.renderForward.z);
    Vector3.LerpToRef(this.rPrevVel, this.rCurrVel, a, this.renderVelocity);
    this.renderSpeedKmh = this.renderVelocity.length() * 3.6;
    this.renderForwardSpeed = Vector3.Dot(this.renderVelocity, this.renderForward);
    this.renderAlpha = a;
    this.renderPoseApplied = true;
    this.drawn = true;
  }

  /** The alpha of the last applyRenderPose, and whether one has been drawn at all (prediction reads them). */
  get lastRenderAlpha(): number {
    return this.renderAlpha;
  }
  get hasDrawnPose(): boolean {
    return this.drawn;
  }

  /** The tick-interpolated sim pose at `a` (0..1 between the previous and the current tick) into simPos / simRot. */
  private simPoseAt(a: number): void {
    // Hermite between the two ticks (continuous velocity across ticks, no 60 Hz kinks in curves)
    const hp = this.hermTmp;
    const [ap, av, bp, bv] = this.hermIn;
    ap[0] = this.rPrevPos.x;
    ap[1] = this.rPrevPos.y;
    ap[2] = this.rPrevPos.z;
    av[0] = this.rPrevVel.x;
    av[1] = this.rPrevVel.y;
    av[2] = this.rPrevVel.z;
    bp[0] = this.rCurrPos.x;
    bp[1] = this.rCurrPos.y;
    bp[2] = this.rCurrPos.z;
    bv[0] = this.rCurrVel.x;
    bv[1] = this.rCurrVel.y;
    bv[2] = this.rCurrVel.z;
    hermite3(ap, av, bp, bv, TUNING.sim.fixedDt, a, hp);
    this.simPos[0] = hp[0]!;
    this.simPos[1] = hp[1]!;
    this.simPos[2] = hp[2]!;
    Quaternion.SlerpToRef(this.rPrevRot, this.rCurrRot, a, this.slerpTmp);
    const q = this.slerpTmp;
    this.simRot[0] = q.x;
    this.simRot[1] = q.y;
    this.simRot[2] = q.z;
    this.simRot[3] = q.w;
  }
  private readonly slerpTmp = new Quaternion();
  private readonly corrPos = [0, 0, 0];
  private readonly corrRot = [0, 0, 0, 1];

  /** Fades the render correction by `dt` seconds of wall time (once per rendered frame, before applyRenderPose). */
  stepRenderCorrection(dt: number, halfLifeScale = 1): void {
    decayCorrection(this.renderCorrection, dt, halfLifeScale);
  }

  /** Drops the render correction (a hard reset: respawn, teleport, prediction switched on / off). */
  clearRenderCorrection(): void {
    clearCorrection(this.renderCorrection);
  }

  /**
   * After a reconciliation replay: sets the render correction so the car is still drawn at `drawnPos` / `drawnRot` (the
   * pose drawn before the replay, x y z / x y z w) at tick-alpha `alpha`, whatever the replay did to the physics pose; it
   * then fades. Stacks on a fading correction because the drawn pose contained it. Returns the size of the jump it hides
   * (m), or -1 when it is too big to blend (teleport: nothing is drawn differently, the offset is cleared).
   */
  rebaseRenderCorrection(drawnPos: readonly number[], drawnRot: readonly number[], alpha: number): number {
    this.simPoseAt(Math.min(1, Math.max(0, alpha)));
    this.rebaseDelta = replayShare(this.renderCorrection, drawnPos, this.simPos);
    const jump = Math.hypot(
      drawnPos[0]! - this.simPos[0]!,
      drawnPos[1]! - this.simPos[1]!,
      drawnPos[2]! - this.simPos[2]!,
    );
    return correctionBetween(this.renderCorrection, drawnPos, drawnRot, this.simPos, this.simRot) ? jump : -1;
  }

  /** Writes the physics (current tick) pose back to root after a render. Render fields stay as they are. */
  restorePhysicsPose(): void {
    if (!this.renderPoseApplied) return;
    this.root.position.copyFrom(this.rCurrPos);
    (this.root.rotationQuaternion as Quaternion).copyFrom(this.rCurrRot);
    this.root.computeWorldMatrix(true);
    this.renderPoseApplied = false;
  }

  private updateWaterDepth(): void {
    const env = this.env;
    if (this.iceState === "sunk" && env && env.waterLevel !== undefined) {
      this.waterDepth = Math.max(1, env.waterLevel - (this.position.y - 0.5)); // under the ice: deep enough to bog and flood
      return;
    }
    this.waterDepth =
      env && env.waterLevel !== undefined
        ? waterDepthAt(
            env.waterLevel,
            env.groundHeight(this.position.x, this.position.z, this.position.y),
            this.position.y,
            this.vehicle.wheelsGrounded > 0,
            -this.spec.anchorY + suspensionFullLength(this.spec) + this.spec.wheelRadius,
          )
        : 0;
  }

  private cache(): void {
    const q = this.root.rotationQuaternion as Quaternion;
    this.position.copyFrom(this.root.position);
    AXIS_FORWARD.rotateByQuaternionToRef(q, this.forward);
    AXIS_RIGHT.rotateByQuaternionToRef(q, this.right);
    AXIS_UP.rotateByQuaternionToRef(q, this.up);
    this.body.getLinearVelocityToRef(this.velocity);
    this.speedKmh = this.velocity.length() * 3.6;
    this.forwardSpeed = Vector3.Dot(this.velocity, this.forward);
    this.lateralSpeed = Vector3.Dot(this.velocity, this.right);
    this.heading = Math.atan2(this.forward.x, this.forward.z);
    this.body.getAngularVelocityToRef(this.tmpV);
    this.yawRate = Vector3.Dot(this.tmpV, this.up);
    this.slipAngle = slipOf(this.forwardSpeed, this.lateralSpeed);
    this.updateWaterDepth();
    this.syncRenderFields();
  }

  applyBoost(duration: number): void {
    this.vehicle.boostTimeLeft = Math.max(this.vehicle.boostTimeLeft, duration);
  }

  /**
   * Direct weapon hit: `point` = the blast position (picks the side and the parts struck). `hit` overrides the Seeker's
   * damage (hit points, part damage gain, kind); without it the hit is a Seeker's.
   */
  onHit(
    impulse: Vector3,
    point: Vector3,
    hit?: { hp: number; partGain: number; kind: HitKind },
    spin = 0,
    source?: number,
    item?: ItemId,
    roll = 0,
    fromAbove = false,
  ): void {
    this.hitCount++;
    const rel = this.tmpV.copyFrom(point).subtractInPlace(this.position);
    const angle = hitAngle(
      Vector3.Dot(rel, this.right),
      Vector3.Dot(rel, this.forward),
      this.spec.width / 2,
      this.spec.length / 2,
    );
    let rollImp = 0;
    let pitchImp = 0;
    if (roll !== 0) {
      const sh = blastRollShare(
        Vector3.Dot(rel, this.right),
        Vector3.Dot(rel, this.forward),
        this.spec.width / 2,
        this.spec.length / 2,
        this.forwardSpeed < -1 ? -1 : 1,
      );
      rollImp = roll * sh.roll;
      pitchImp = roll * sh.pitch;
    }
    this.applyHit({
      hp: hit?.hp ?? TUNING.damage.missileDamage,
      fromAngleDeg: angle,
      kind: hit?.kind ?? "missile",
      partGain: hit?.partGain ?? TUNING.damage.parts.missileGain,
      impulse,
      point,
      spin: spin * blastSpinShare(Vector3.Dot(rel, this.right), Vector3.Dot(rel, this.forward)),
      source,
      item,
      roll: rollImp,
      pitch: pitchImp,
      fromAbove,
    });
  }

  /**
   * The one hit entry point for weapons and debug hits: shields (loadout) intercept by sector, the rest costs HP and
   * parts (CarHealth.applyHit), handling follows the parts. A missile also knocks the car about: crash-damage grace
   * and the impulse at `point`.
   */
  applyHit(
    h: HitSpec & { impulse?: Vector3; point?: Vector3; spin?: number; roll?: number; pitch?: number },
  ): HitResult {
    const result = this.hp.applyHit(h);
    // spawn protection: the hit is recorded (immune) but nothing lands: no knock, slide, shove, spin or tumble
    if (this.hp.protectLeft > 0) return result;
    handlingMods(this.hp.parts, this.mods);
    const K = TUNING.damage.knock;
    if (h.kind === "missile") {
      this.ignoreImpact(2);
      this.hp.startKnock(h.source, h.item);
      this.hp.startSlide(K.gripMul, K.gripRecoverS);
    } else if (h.kind === "rocket") {
      this.ignoreImpact(2); // the nudge is not a crash
      this.hp.startSlide(K.rocketGripMul, K.rocketRecoverS);
    }
    if (h.impulse && h.point) {
      // The shove acts at the blast point's side and end but at the height of the centre of mass, and the lift at the centre:
      // the blasts are far stronger than they were, and an impulse above the centre of mass rolls a fast car over (or
      // pitches it end over end). The yaw comes from the offset along the car (and from `spin`).
      const com = this.tmpV.copyFrom(this.position).addInPlace(this.up.scale(this.spec.centerOfMassY));
      const at = h.point.clone();
      at.y = com.y;
      const flat = h.impulse.clone();
      flat.y = 0;
      this.body.applyImpulse(flat, at);
      this.body.applyImpulse(new Vector3(0, h.impulse.y, 0), com);
    }
    if (h.spin) this.body.applyAngularImpulse(Vector3.Up().scaleInPlace(h.spin)); // the blast swings the car round
    // The controlled tumble (v22, blastRollShare): about the car's own forward axis (roll: + lifts the right wheels) and
    // right axis (pitch: + lifts the nose). Havok divides by the inertia, so a heavy class rolls less by itself.
    // A shield that soaked the hit soaks the tumble by the same share (a blocked blast shoves but does not flip the car).
    const through = h.hp > 0 ? Math.max(0, 1 - result.absorbed / h.hp) : 1;
    if (h.roll) this.body.applyAngularImpulse(this.forward.scale(ROLL_SIGN * h.roll * through));
    if (h.pitch) this.body.applyAngularImpulse(this.right.scale(PITCH_SIGN * h.pitch * through));
    return result;
  }

  /**
   * A Chain shot wraps the car (v23, weapons/chainshot.ts): `hp` of damage through the one hit entry point (shields intercept by
   * the sector the chain came from: `dirX, dirZ` is its flight direction), then, unless a shield soaked the whole hit, the wrap
   * itself (CarHealth.startWrap: steering clamp + lateral grip for `w.durationS`), part damage on the two rear wheels and, for
   * a car that was powersliding, a yaw impulse that spins it out. Returns false when a shield blocked it (no wrap).
   */
  applyWrap(w: WrapSpec, hp: number, dirX: number, dirZ: number, source: number, item: ItemId, below = false): boolean {
    if (this.hp.wrecked || this.hp.protectLeft > 0) return false;
    this.hitCount++;
    const fromRight = -(dirX * this.right.x + dirZ * this.right.z);
    const fromFwd = -(dirX * this.forward.x + dirZ * this.forward.z);
    const result = this.applyHit({
      hp,
      fromAngleDeg: hitAngle(fromRight, fromFwd),
      kind: "bullet", // no knock, no slide of its own (a "rocket" / "missile" hit would start one)
      partGain: 0, // the wheels are damaged below, not the part the angle points at
      noDent: true, // v35: the wrap shows on the wheels and the chain, not as a body dent
      below, // a chain lying on the road comes from under the wheels: no shield sector
      source,
      item,
    });
    if (result.absorbed > 0 && result.lost <= 0) return false; // a shield took it all
    this.hp.startWrap(w.durationS, w.steerMax, w.gripMul);
    this.hp.wrapParts(w.partHp, w.partGain);
    handlingMods(this.hp.parts, this.mods);
    if (w.spin > 0 && this.vehicle.drifting) {
      const side = this.vehicle.driftSide >= 0 ? 1 : -1;
      this.body.applyAngularImpulse(Vector3.Up().scaleInPlace(side * w.spin));
    }
    return true;
  }

  /** Presentation: the shield on `slot` took a hit (a short flash). Called by the session from the sim drain / a net event. */
  flashShield(slot: "front" | "rear"): void {
    this.model.flashShield(slot);
  }

  teleport(spot: Spot, speedMs = 0): void {
    this.resetIce();
    const pose = this.surfacePose(spot);
    this.root.rotationQuaternion = pose.rotation;
    this.root.position.copyFrom(pose.position);
    this.root.computeWorldMatrix(true);
    const plugin = this.scene.getPhysicsEngine()!.getPhysicsPlugin() as HavokPlugin;
    this.body.setPrestepType(PhysicsPrestepType.TELEPORT);
    plugin.setPhysicsBodyTransformation(this.body, this.root);
    this.body.setPrestepType(PhysicsPrestepType.DISABLED);
    this.body.setLinearVelocity(pose.forward.scale(speedMs));
    this.body.setAngularVelocity(Vector3.Zero());
    this.vehicle.resetState();
    Object.assign(this.gb, newGearbox());
    this.throttle = 0;
    this.stuck.reset();
    this.cache();
    this.resetRenderHistory();
    this.prevVel.copyFrom(this.velocity);
    this.hp.skipImpact = 2; // a teleport is not a crash
    this.hp.clearRampGrace();
  }

  /**
   * Cuts the speed to at most `maxMs` (direction kept) without a crash: the previous-tick velocity the impact check compares
   * against is scaled by the same factor, so the cut is not read as a collision. Returns true when it cut.
   */
  capSpeed(maxMs: number): boolean {
    this.body.getLinearVelocityToRef(this.velocity);
    const v = this.velocity;
    const sp = Math.hypot(v.x, v.y, v.z);
    if (!(sp > maxMs) || sp <= 0) return false;
    const k = maxMs / sp;
    this.body.setLinearVelocity(this.tmpV.set(v.x * k, v.y * k, v.z * k));
    this.velocity.scaleInPlace(k);
    this.prevVel.scaleInPlace(k);
    this.ignoreImpact(2);
    return true;
  }

  /**
   * Writes the physics pose and velocities of the current tick into `out` at `off`: x y z, quaternion x y z w, linear velocity
   * x y z, angular velocity x y z (13 numbers; the near-car history, net/nearCars.ts). No allocation. Call between steps, not
   * while the render pose is applied (the root then holds the interpolated pose).
   */
  writePoseVel(out: { [i: number]: number }, off: number): void {
    const q = this.root.rotationQuaternion as Quaternion;
    const p = this.root.position;
    const lv = this.dvTmp;
    this.body.getLinearVelocityToRef(lv); // not the cached `velocity` (it is read before the physics step)
    this.body.getAngularVelocityToRef(this.tmpV);
    const av = this.tmpV;
    out[off] = p.x;
    out[off + 1] = p.y;
    out[off + 2] = p.z;
    out[off + 3] = q.x;
    out[off + 4] = q.y;
    out[off + 5] = q.z;
    out[off + 6] = q.w;
    out[off + 7] = lv.x;
    out[off + 8] = lv.y;
    out[off + 9] = lv.z;
    out[off + 10] = av.x;
    out[off + 11] = av.y;
    out[off + 12] = av.z;
  }

  /**
   * Moves the car to a new pose and velocities (the layout of `writePoseVel`) and nothing else: the vehicle state (suspension,
   * drift timers, gearbox ...) keeps running. The render history moves by the same offset (no jump between its two ticks;
   * the caller hides the jump with `rebaseRenderCorrection`), and the last tick's velocity by the velocity change (a nudge is
   * not a crash). `net`: fields of the server's state that are copied in too (steer, hit points, part damage).
   */
  nudgePoseVel(
    pv: { [i: number]: number },
    off: number,
    net?: { st: number; hp: number; dm?: readonly number[]; bd?: number },
  ): void {
    this.restorePhysicsPose();
    const q = this.root.rotationQuaternion as Quaternion;
    const p = this.root.position;
    const dx = pv[off]! - p.x;
    const dy = pv[off + 1]! - p.y;
    const dz = pv[off + 2]! - p.z;
    // the rotation offset (new * inverse(old)) applies to the previous render tick too
    const oldInv = this.slerpTmp.copyFrom(q);
    oldInv.x = -oldInv.x;
    oldInv.y = -oldInv.y;
    oldInv.z = -oldInv.z;
    this.nudgeQ.set(pv[off + 3]!, pv[off + 4]!, pv[off + 5]!, pv[off + 6]!).multiplyToRef(oldInv, this.nudgeQ);
    this.nudgeQ.normalize();
    this.rPrevPos.x += dx;
    this.rPrevPos.y += dy;
    this.rPrevPos.z += dz;
    this.nudgeQ.multiplyToRef(this.rPrevRot, this.rPrevRot);
    this.rPrevRot.normalize();
    const cur = this.body.getLinearVelocity();
    const dvx = pv[off + 7]! - cur.x;
    const dvy = pv[off + 8]! - cur.y;
    const dvz = pv[off + 9]! - cur.z;
    p.set(pv[off]!, pv[off + 1]!, pv[off + 2]!);
    q.set(pv[off + 3]!, pv[off + 4]!, pv[off + 5]!, pv[off + 6]!);
    q.normalize();
    this.root.computeWorldMatrix(true);
    const plugin = this.scene.getPhysicsEngine()!.getPhysicsPlugin() as HavokPlugin;
    this.body.setPrestepType(PhysicsPrestepType.TELEPORT);
    plugin.setPhysicsBodyTransformation(this.body, this.root);
    this.body.setPrestepType(PhysicsPrestepType.DISABLED);
    this.body.setLinearVelocity(this.tmpV.set(pv[off + 7]!, pv[off + 8]!, pv[off + 9]!));
    this.body.setAngularVelocity(this.dvTmp.set(pv[off + 10]!, pv[off + 11]!, pv[off + 12]!));
    this.prevVel.x += dvx;
    this.prevVel.y += dvy;
    this.prevVel.z += dvz;
    this.cache();
    if (net) {
      // the cheap server fields stay in step: the smoothed steer, and the hit points and part damage (a crash the server did not
      // have must not wreck or cripple the local copy: it would stop dead while the real car drives on)
      if (Number.isFinite(net.st)) this.vehicle.setSteerAngle(net.st);
      const hp = this.hp;
      hp.health = net.hp;
      hp.wrecked = false;
      hp.wreckLeft = 0;
      for (let i = 0; i < hp.parts.length; i++) hp.parts[i] = net.dm?.[i] ?? 0;
      handlingMods(hp.parts, this.mods);
      this.setNetBodyBits(net.bd);
    }
    this.vehicle.probeAndSettle(); // the damper memory at the new pose: a nudge of a few cm must not read as a compression speed
    this.rCurrPos.copyFrom(this.root.position);
    this.rCurrRot.copyFrom(q);
    this.rCurrVel.copyFrom(this.velocity);
  }
  private readonly nudgeQ = new Quaternion();

  /** Plain-data snapshot of everything that carries over between ticks (see CarState). */
  getState(): CarState {
    const q = this.root.rotationQuaternion as Quaternion;
    const p = this.root.position;
    const lv = this.body.getLinearVelocity();
    const av = this.body.getAngularVelocity();
    const s: CarState = {
      pos: [p.x, p.y, p.z],
      rot: [q.x, q.y, q.z, q.w],
      linVel: [lv.x, lv.y, lv.z],
      angVel: [av.x, av.y, av.z],
      prevVel: [this.prevVel.x, this.prevVel.y, this.prevVel.z],
      vehicle: this.vehicle.getState(),
      hp: this.hp.getState(),
      loadout: cloneLoadout(this.loadout),
      hitCount: this.hitCount,
      stuck: this.stuck.snapshot(),
      gearbox: { ...this.gb },
    };
    if (this.anchor) s.anchor = { ...this.anchor };
    const o = this.oil;
    if (o[0] !== 1 || o[1] !== 1 || o[2] !== 1 || o[3] !== 1) s.oil = [o[0], o[1], o[2], o[3]];
    if (this.pickCount > 0 && this.lastPick !== null) s.pick = { n: this.pickCount, id: this.lastPick };
    this.stateExtras?.capture(s);
    return s;
  }

  /**
   * Puts the car exactly at `s` (same transform push as teleport(), no skipImpact: it is part of the state). Clears the
   * render history (nothing interpolates across the jump) unless `keepRender`: a reconciliation replay then steps the car
   * on, and the ticks it runs rebuild the history (call `resetRenderHistory` if it runs fewer than two).
   */
  setState(s: CarState, keepRender = false): void {
    const q = this.root.rotationQuaternion as Quaternion;
    this.root.position.set(s.pos[0], s.pos[1], s.pos[2]);
    q.set(s.rot[0], s.rot[1], s.rot[2], s.rot[3]);
    this.root.computeWorldMatrix(true);
    const plugin = this.scene.getPhysicsEngine()!.getPhysicsPlugin() as HavokPlugin;
    this.body.setPrestepType(PhysicsPrestepType.TELEPORT);
    plugin.setPhysicsBodyTransformation(this.body, this.root);
    this.body.setPrestepType(PhysicsPrestepType.DISABLED);
    this.body.setLinearVelocity(this.tmpV.set(s.linVel[0], s.linVel[1], s.linVel[2]));
    this.body.setAngularVelocity(this.dvTmp.set(s.angVel[0], s.angVel[1], s.angVel[2]));
    this.vehicle.setState(s.vehicle);
    this.hp.setState(s.hp);
    handlingMods(this.hp.parts, this.mods);
    this.contactImpulse = 0;
    this.contactCar = null;
    this.loadout = cloneLoadout(s.loadout);
    this.hitCount = s.hitCount;
    this.stuck.restore(s.stuck);
    Object.assign(this.gb, s.gearbox ?? newGearbox());
    const o = s.oil;
    this.oil[0] = o ? o[0] : 1;
    this.oil[1] = o ? o[1] : 1;
    this.oil[2] = o ? o[2] : 1;
    this.oil[3] = o ? o[3] : 1;
    this.pickCount = s.pick?.n ?? 0;
    this.lastPick = s.pick?.id ?? null;
    this.anchor = s.anchor ? { ...s.anchor } : null;
    this.stateExtras?.restore(s);
    this.cache();
    if (!keepRender) this.resetRenderHistory();
    this.prevVel.set(s.prevVel[0], s.prevVel[1], s.prevVel[2]);
  }

  /** Spawn-protection shimmer: ~6 Hz pulse, fading out over the last 0.5 s (uniform only). */
  private updateProtectShimmer(dt: number): void {
    const left = this.hp.protectLeft;
    if (left <= 0) {
      if (this.shimmerT > 0) this.model.setShield(0);
      this.shimmerT = 0;
      return;
    }
    this.shimmerT += dt;
    const pulse = 0.5 + 0.5 * Math.sin(this.shimmerT * Math.PI * 2 * 6);
    this.model.setShield(Math.min(1, left / 0.5) * (0.35 + 0.65 * pulse));
  }

  /**
   * Draws the car (default) or nothing at all in any pass (main, shadows, depth, probe, motion mask): far parked cars.
   * The root node is disabled, so every mesh below it (body, wheels, weapon mounts, shields) is out whatever its own flag says;
   * the physics body goes on (Babylon's Physics V2 never reads a node's enabled state). The contact-shadow blob is a separate
   * root mesh and is suppressed with it. Idempotent.
   */
  setShown(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.root.setEnabled(on);
    this.contactShadow?.setSuppressed(!on);
  }

  get isShown(): boolean {
    return this.shown;
  }

  updateVisuals(dt: number): void {
    if (!this.shown) return; // nothing draws: the next frame it is shown again catches up
    const c = this.spec;
    this.model.setBraking(this.braking, dt);
    this.model.surface?.tick(dt, this.hp.wrecked);
    this.updateProtectShimmer(dt);
    const roof = this.loadout.roof;
    this.model.setWeapons(roof, this.loadout.front, this.loadout.rear);
    this.model.setShields(
      shieldView(this.loadout.front, this.spec.perk),
      shieldView(this.loadout.rear, this.spec.perk),
      dt,
    );
    if (roof?.id === "gatling") this.model.setGun(this.gun.yaw, this.gun.barrel);
    else if (this.gun.flash > 0) this.gun.flash = 0; // the gun left the roof mid-burst: nothing may stay lit
    const L0 = suspensionFullLength(this.spec);
    const speed = this.forwardSpeed;
    for (let i = 0; i < 4; i++) {
      const w = this.vehicle.wheels[i];
      const v = this.wheelVisuals[i];
      w.spin += (speed / c.wheelRadius) * dt;
      if (this.wheelOff[i]) continue; // a wreck threw it off (PartDebris moves it)
      const len = this.renderPoseApplied
        ? this.rPrevLen[i] + (this.rCurrLen[i] - this.rPrevLen[i]) * this.renderAlpha
        : w.grounded
          ? L0 - w.compression * 2 * c.suspensionTravel
          : L0;
      v.pivot.position.set(w.localAnchor.x, w.localAnchor.y - len, w.localAnchor.z);
      v.pivot.rotation.y = w.steerAngle;
      // a damaged wheel leans in at the top (bent suspension) and wobbles as it turns
      const dmg = Math.min(1, (this.hp.parts[i] ?? 0) / PART_MAX);
      const side = i % 2 === 0 ? 1 : -1;
      v.pivot.rotation.z = side * dmg * TUNING.damage.parts.wheelCamber;
      v.spin.rotation.x = w.spin;
      v.spin.rotation.y = dmg * TUNING.damage.parts.wheelWobble * Math.sin(w.spin);
    }
    this.contactShadow?.update(this);
  }

  /** Idempotent (a shape must be released exactly once). Babylon's `PhysicsBody.dispose()` never releases the shape. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.collisionObserver) this.body.getCollisionObservable().remove(this.collisionObserver);
    this.collisionObserver = null;
    this.attachWheels();
    this.contactShadow?.dispose();
    this.contactShadow = null;
    this.body.dispose();
    this.chassisShape.dispose();
    this.spareShape.dispose();
    this.model.setProbeOverride(null, null);
    this.root.dispose(false, true); // children: model root, wheel pivots, meshes
    for (const m of this.materials) m.dispose();
  }

  // ------------------------------------------------------------------ visuals (see CarModel.ts)
  /** Paint/glass/rim reflection source: a dynamic cube, or null for the environment reflection map. */
  setReflectionTexture(tex: BaseTexture | null): void {
    this.model.setReflectionTexture(tex);
  }

  /** Probe feedback guard (see CarModel.setProbeOverride). */
  setProbeOverride(rt: RenderTargetTexture | null, standIn: BaseTexture | null): void {
    this.model.setProbeOverride(rt, standIn);
  }

  /** The static environment as a reflection map (see CarModel.setEnvironmentTexture). */
  setEnvironmentTexture(tex: BaseTexture | null): void {
    this.model.setEnvironmentTexture(tex);
  }

  /** Night maps: headlight and tail light lenses glow (see CarModel.setNight). */
  setNight(on: boolean): void {
    this.model.setNight(on);
  }

  /** Tunnel maps: 0 = daylight .. 1 = deep inside a tunnel; the car's reflections and direct light drop (CarModel). */
  setTunnelDark(k: number): void {
    this.model.setTunnelDark(k);
  }

  /** Far (reduced) weapon models: a distant car or the low preset (CarModel.setWeaponsFar). */
  setWeaponsFar(far: boolean): void {
    this.model.setWeaponsFar(far);
  }

  /** Leaves out the brake discs and calipers of a distant car (CarModel.setWheelsFar). */
  setWheelsFar(far: boolean): void {
    this.model.setWheelsFar(far);
  }

  /** v37: changes the cosmetic look live (colours / finish / livery: uniforms only). */
  setLook(look: CarLook): void {
    this.look = look;
    this.model.setLook(look);
  }

  /** Per-map paint look: scales the HDR reflection on the body paint. */
  setPaintEnvScale(scale: number): void {
    this.model.setPaintEnvScale(scale);
  }

  private buildVisuals(color: Color3): void {
    const anchors = [0, 1, 2, 3].map((i) => this.wheelAnchor(i));
    this.model = buildCarModel(this.scene, this.root, this.name, this.spec, color, -this.restHeight(), anchors, {
      damage: this.damageOpt,
      ...(this.look ? { look: this.look } : {}),
    });
    this.meshes.push(...this.model.meshes);
    this.materials.push(...this.model.materials);
    this.wheelVisuals.push(...this.model.wheels);
    // browser only: a headless (NullEngine) engine has no rendering canvas
    if (this.scene.getEngine().getRenderingCanvas()) {
      try {
        this.contactShadow = new ContactShadow(this.scene, this.name, this.spec);
      } catch (e) {
        console.warn("[car] contact shadow unavailable", e);
      }
    }
  }

  private wheelAnchor(i: number): Vector3 {
    return wheelAnchorOf(this.spec, i);
  }
}

/** What the model shows of a bumper shield: its item and hit points as a fraction of full (null = nothing mounted). */
function shieldView(m: MountedItem | null, perk: CarPerk): { id: ItemId; frac: number } | null {
  if (m === null || !isShield(m)) return null;
  const full = itemMetaFor(m.id, perk).shield!.hp;
  return { id: m.id, frac: Math.max(0, Math.min(1, m.hp / full)) };
}

/** Slip angle from the body-frame planar velocity (rad, + = nose right of travel); 0 below 1 m/s. */
function slipOf(forward: number, lateral: number): number {
  return forward * forward + lateral * lateral < 1 ? 0 : Math.atan2(-lateral, forward);
}
