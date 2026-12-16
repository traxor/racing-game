// Bot driving controller: pure pursuit on the racing line plus a speed-profile tracking pedal loop. A pure function of
// (car, track, the bot's own memory, TUNING.ai.control): no RNG, no clock, no allocation per tick (the output is written
// into the memory's scratch InputState). Steering geometry mirrors vehicle/RaycastVehicle.ts (a bicycle model with the
// speed-sensitive max steer angle); the pedals mirror its longitudinal model through ai/SpeedProfile.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import type { InputState } from "../types";
import type { Car } from "../vehicle/Car";
import type { CarSpec } from "../vehicle/CarClass";
import { driftPlan } from "./DriftPlan";
import type { DriftPlan } from "./DriftPlan";
import { driftControl, newDriftMemory, resetDriftMemory } from "./DriftControl";
import type { DriftMemory } from "./DriftControl";
import { lineIndexAhead, racingLine } from "./RacingLine";
import type { RacingLine } from "./RacingLine";
import { ProfileSlot, lineSteps, longitudinalModel, speedProfile } from "./SpeedProfile";
import type { LongitudinalModel } from "./SpeedProfile";

const G = Math.abs(TUNING.sim.gravity);

/**
 * What the human model feeds the controller each tick (scratch, owned by the HumanModel). All zero/false = the ideal
 * driver. A late (+) or early (-) braking point is `shiftM`: while `shiftActive` (the car is before the next corner's
 * turn-in), braking distances to the points up to `peakAhead` waypoints ahead are read `shiftM` longer, and the target
 * speed is looked up `shiftM` metres further back along the profile.
 */
export interface DriveMods {
  shiftActive: boolean;
  shiftM: number;
  /** Waypoints from the car to the next corner's apex (the braking scan shift covers points up to it). */
  peakAhead: number;
  /** Extra lateral offset from the line the bot steers for (m, + = right). */
  offsetM: number;
  /** The skill's high-speed fear (see SpeedProfile.cornerBudget); constant per bot. */
  fear: number;
  /** Offset from the line chosen by the traffic tactics (m, + = right); adds to `offsetM`. */
  trafficOffsetM: number;
  /** Speed limit for traffic (m/s); Infinity = none. */
  speedCap: number;
  /** Recovery: steer for the point (aimX, aimZ) instead of the racing line (no line feedback, no curvature feed-forward). */
  aimActive: boolean;
  aimX: number;
  aimZ: number;
  /** A ramp take (ai/Combat): follow the centreline at the fixed lateral `centreLat` (m, + = right) instead of the racing
   *  line plus offsets: the same pursuit, damping and feed-forward, referenced to the road (the line swings across the
   *  road there, and its curvature and heading would pull the car with it). Ignored while `aimActive`. */
  centreActive: boolean;
  centreLat: number;
  /** The car is on the ploughed ice lane (the line's waypoint under it is ice): set by HumanModel.pre, read by drive and post. */
  onIce: boolean;
  /** The car is in a puddle range (v31 WP5; the line's waypoint under it is `puddle`): set by HumanModel.pre. */
  onPuddle: boolean;
  /** The launch window (the countdown and `TUNING.ai.launch.launchS` after GO): no exit-throttle cap, no throttle noise, no lift. */
  launch: boolean;
  /** Seconds since GO (0 during the countdown); only meaningful while `launch`. */
  goT: number;
  /** Traffic or tactics forbid a powerslide now (a car alongside, an overtake or avoid move): set by BotDriver. */
  driftBlock: boolean;
}

export function newDriveMods(): DriveMods {
  return {
    shiftActive: false,
    shiftM: 0,
    peakAhead: 0,
    offsetM: 0,
    fear: 0,
    trafficOffsetM: 0,
    speedCap: Infinity,
    aimActive: false,
    aimX: 0,
    aimZ: 0,
    centreActive: false,
    centreLat: 0,
    onIce: false,
    onPuddle: false,
    launch: false,
    goT: 0,
    driftBlock: false,
  };
}

const NO_MODS: DriveMods = newDriveMods();

/** Signed Menger curvature of three points in the horizontal plane (+ = turning right), as RacingLine measures it. */
function menger(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  const abx = bx - ax;
  const abz = bz - az;
  const bcx = cx - bx;
  const bcz = cz - bz;
  const cross = abz * bcx - abx * bcz;
  const denom = Math.hypot(abx, abz) * Math.hypot(bcx, bcz) * Math.hypot(cx - ax, cz - az);
  return denom > 1e-9 ? (2 * cross) / denom : 0;
}

/** The bot's own controller state (one per bot). */
export interface ControlMemory {
  /** Last waypoint index of the car on the track (hint for `nearest`); -1 = none yet. */
  hint: number;
  prevHeading: number;
  hasPrev: boolean;
  /** Speed-error integral (pedal units). */
  integral: number;
  /** Adaptive grip scale, TUNING.ai.control.gripMin..gripMax, quantised. */
  gripScale: number;
  /** Unquantised grip scale. */
  gripRaw: number;
  /** The input the controller wrote this tick (scratch, reused). */
  readonly out: InputState;
  // --- last tick's values, for debug and tests
  vStar: number;
  lineOffset: number;
  latError: number;
  steer: number;
  brakeDemand: number;
  aLat: number;
  lineIndex: number;
  /** The last grounded tick's steer and throttle (held while no wheel is grounded); `hasAir` = they are set. */
  airSteer: number;
  airThrottle: number;
  hasAir: boolean;
  /** The bot's own blended speed profile (SpeedProfile.speedProfile): kept across resets, rebuilt when the request changes. */
  readonly profile: ProfileSlot;
  /** The same without the slide budget (used while a slide is blocked). */
  readonly profileGrip: ProfileSlot;
  /** Conditional mandatory jumps taken as FREE this tick (bit set = off, ai/jumpState.ts); 0 = every jump pinned. Set by the BotDriver, read by Tactics too. */
  rampsOff: number;
  /** The powerslide state (ai/DriftControl); `enabled` false = this bot never slides (every difficulty below hard). */
  readonly drift: DriftMemory;
  /** The drift plan the memory's budget was built for. */
  driftPlanFor: DriftPlan | null;
}

export function newControlMemory(): ControlMemory {
  return {
    hint: -1,
    prevHeading: 0,
    hasPrev: false,
    integral: 0,
    gripScale: 1,
    gripRaw: 1,
    out: {
      throttle: 0,
      brake: 0,
      steer: 0,
      drift: false,
      useItem: false,
      useSecondary: false,
      useFront: false,
      lookBack: false,
      reset: false,
    },
    vStar: 0,
    lineOffset: 0,
    latError: 0,
    steer: 0,
    brakeDemand: 0,
    aLat: 0,
    lineIndex: 0,
    airSteer: 0,
    airThrottle: 0,
    hasAir: false,
    profile: new ProfileSlot(),
    profileGrip: new ProfileSlot(),
    rampsOff: 0,
    drift: newDriftMemory(),
    driftPlanFor: null,
  };
}

export function resetControlMemory(m: ControlMemory): void {
  m.hint = -1;
  m.hasPrev = false;
  m.integral = 0;
  m.gripScale = 1;
  m.gripRaw = 1;
  m.vStar = 0;
  m.steer = 0;
  m.lineIndex = 0;
  m.lineOffset = 0;
  m.latError = 0;
  m.hasAir = false;
  resetDriftMemory(m.drift);
}

const models = new WeakMap<CarSpec, LongitudinalModel>();
const iceModels = new WeakMap<CarSpec, LongitudinalModel>();
const wetModels = new WeakMap<CarSpec, Map<number, LongitudinalModel>>();
/** The brakes the car has: dry, the ice lane's, or (rain maps) the wet asphalt's at the line's planned wetness. */
function modelOf(spec: CarSpec, ice = false, wet = 0): LongitudinalModel {
  if (!ice && wet > 0) {
    let byWet = wetModels.get(spec);
    if (!byWet) wetModels.set(spec, (byWet = new Map<number, LongitudinalModel>()));
    const key = Math.round(wet * 100);
    let w = byWet.get(key);
    if (!w) byWet.set(key, (w = longitudinalModel(spec, false, key / 100)));
    return w;
  }
  const cache = ice ? iceModels : models;
  let m = cache.get(spec);
  if (!m) {
    m = longitudinalModel(spec, ice);
    cache.set(spec, m);
  }
  return m;
}

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** Max front-wheel angle (rad) at speed `v`, as RaycastVehicle computes it (including damage to the steering). */
export function maxSteerAngle(spec: CarSpec, v: number, steerAngleMod: number): number {
  const ratio = clamp(v / (spec.maxSpeedKmh / 3.6), 0, 1);
  return (
    (spec.steerAngleAtTopSpeed +
      (spec.maxSteerAngle - spec.steerAngleAtTopSpeed) * (1 - Math.pow(ratio, spec.steerCurve))) *
    steerAngleMod
  );
}

/**
 * One tick of driving: writes and returns `mem.out`. `aLatBase` (m/s^2) is the cornering budget before the bot's own
 * adaptive grip scale and damage (classGrip x skill grip usage).
 */
export function drive(
  car: Car,
  track: TrackLayout,
  mem: ControlMemory,
  aLatBase: number,
  dt: number,
  mods: DriveMods = NO_MODS,
): InputState {
  const C = TUNING.ai.control;
  const spec = car.spec;
  const line: RacingLine = racingLine(track);
  const n = line.n;
  const spacing = line.length / n;
  const out = mem.out;
  const px = car.position.x;
  const pz = car.position.z;
  const heading = car.heading;

  // ---- where am I on the line
  let near = track.nearest(car.position, mem.hint < 0 ? undefined : mem.hint);
  if (mem.hint >= 0 && near.distance > 25) near = track.nearest(car.position);
  let idx = near.index;
  mem.hint = idx;
  // refine along the line: the nearest centreline waypoint can be a few waypoints off the line's nearest point
  const ni = (idx + 1) % n;
  let tx = line.x[ni]! - line.x[idx]!;
  let tz = line.z[ni]! - line.z[idx]!;
  const along0 = ((px - line.x[idx]!) * tx + (pz - line.z[idx]!) * tz) / (Math.hypot(tx, tz) || 1);
  const shift = Math.round(along0 / spacing);
  if (shift !== 0) {
    idx = (((idx + shift) % n) + n) % n;
    const nj = (idx + 1) % n;
    tx = line.x[nj]! - line.x[idx]!;
    tz = line.z[nj]! - line.z[idx]!;
  }
  mem.lineIndex = idx;
  const lineH = Math.atan2(tx, tz);
  const dxl = px - line.x[idx]!;
  const dzl = pz - line.z[idx]!;
  // + = the car is right of the line (road normal (cos h, -sin h))
  const latLine = dxl * Math.cos(lineH) - dzl * Math.sin(lineH);
  const offM = mods.offsetM + mods.trafficOffsetM;
  const aim = mods.aimActive;
  const centre = !aim && mods.centreActive;
  const lat = aim ? 0 : centre ? near.lateral - mods.centreLat : latLine - offM; // error to the line the bot is steering for (line + the human's and the traffic offset)
  mem.latError = latLine;
  mem.lineOffset = line.offset[idx]!;

  const vFwd = car.forwardSpeed;
  const v = Math.max(vFwd, 0);
  const vSpeed = car.speedKmh / 3.6;
  const yawRate = mem.hasPrev ? wrapAngle(heading - mem.prevHeading) / dt : 0;
  mem.prevHeading = heading;
  mem.hasPrev = true;

  // ---- adaptive grip: slip and running wide in a corner lower it, calm driving restores it
  const kHere = line.kappa[idx]!;
  const dm = mem.drift;
  // a powerslide (ours) is not a slip to correct: no grip drop and no counter-steer while it runs and for a moment after
  const sliding = dm.enabled && (dm.state !== 0 || dm.quiet < C.driftQuietTicks);
  const slip = vSpeed > 8 ? Math.atan2(Math.abs(car.lateralSpeed), Math.max(Math.abs(vFwd), 5)) : 0;
  const wide = Math.abs(kHere) > C.cornerCurvature && lat * (kHere > 0 ? 1 : -1) < -C.wideThreshold;
  let drop = 0;
  if (slip > C.slipThreshold) drop = (slip - C.slipThreshold) / C.slipThreshold;
  if (wide) drop = Math.max(drop, 0.5);
  if (sliding) drop = 0;
  if (drop > 0) mem.gripRaw -= C.gripDropRate * drop * dt;
  else mem.gripRaw += C.gripRecoverRate * dt;
  // damaged wheels widen the range downward (a slow, bounded estimate may need to go lower than on a healthy car)
  const worstWheel = Math.min(
    car.mods.wheelGrip[0],
    car.mods.wheelGrip[1],
    car.mods.wheelGrip[2],
    car.mods.wheelGrip[3],
  );
  const gripFloor = C.gripMin + (C.gripMinDamaged - C.gripMin) * clamp((1 - worstWheel) / C.gripDamageSpan, 0, 1);
  mem.gripRaw = clamp(mem.gripRaw, gripFloor, C.gripMax);
  mem.gripScale = Math.round(mem.gripRaw / C.gripQuantum) * C.gripQuantum;

  // ---- steering: pure pursuit toward a look-ahead point on the line
  const L = clamp(v * C.lookAheadSeconds, C.lookAheadMin, C.lookAheadMax);
  // The look-ahead point is L metres ahead of the car's own position along the line, interpolated between waypoints: an
  // integer waypoint would step the pursuit angle once per waypoint (a sawtooth in the steering while off the line).
  const ti = lineIndexAhead(line, idx, L);
  const alongNow = (px - line.x[idx]!) * Math.sin(lineH) + (pz - line.z[idx]!) * Math.cos(lineH);
  const fr = clamp(alongNow / spacing, -0.5, 0.5);
  const ti0 = fr >= 0 ? ti : (ti - 1 + n) % n;
  const ti1 = (ti0 + 1) % n;
  const w1 = fr >= 0 ? fr : 1 + fr;
  let tgx = line.x[ti0]! + (line.x[ti1]! - line.x[ti0]!) * w1;
  let tgz = line.z[ti0]! + (line.z[ti1]! - line.z[ti0]!) * w1;
  let kFF = kHere;
  let refH = lineH;
  if (aim) {
    tgx = mods.aimX;
    tgz = mods.aimZ;
  } else if (centre) {
    // the centreline at `centreLat`: the look-ahead point interpolated between centre waypoints, the road's heading and
    // curvature at the car
    const w = track.waypoints;
    const nc = w.length;
    const hc = track.length / nc;
    const ci = near.index;
    refH = near.heading;
    const alongC = (px - w[ci]!.x) * Math.sin(refH) + (pz - w[ci]!.z) * Math.cos(refH);
    const frc = clamp(alongC / hc, -0.5, 0.5);
    const tc = (ci + Math.max(1, Math.round(L / hc))) % nc;
    const c0 = frc >= 0 ? tc : (tc - 1 + nc) % nc;
    const c1 = (c0 + 1) % nc;
    const wc = frc >= 0 ? frc : 1 + frc;
    const a = w[c0]!;
    const b = w[c1]!;
    const thc = Math.atan2(b.x - a.x, b.z - a.z);
    tgx = a.x + (b.x - a.x) * wc + Math.cos(thc) * mods.centreLat;
    tgz = a.z + (b.z - a.z) * wc - Math.sin(thc) * mods.centreLat;
    const k = TUNING.ai.line.curvatureSpan;
    const p = w[(ci - k + nc) % nc]!;
    const q = w[(ci + k) % nc]!;
    kFF = menger(p.x, p.z, w[ci]!.x, w[ci]!.z, q.x, q.z);
  } else if (offM !== 0) {
    const th = Math.atan2(line.x[ti1]! - line.x[ti0]!, line.z[ti1]! - line.z[ti0]!);
    tgx += Math.cos(th) * offM;
    tgz -= Math.sin(th) * offM;
  }
  const ddx = tgx - px;
  const ddz = tgz - pz;
  const ld = Math.max(Math.hypot(ddx, ddz), 1);
  const alpha = wrapAngle(Math.atan2(ddx, ddz) - heading);
  const kPursuit = (2 * Math.sin(alpha)) / ld;
  const latRate = aim ? 0 : vSpeed * Math.sin(wrapAngle(heading - refH));
  const ff = aim ? 0 : C.curvatureFeedForward;
  const kWanted = (1 - ff) * kPursuit + ff * kFF - C.lateralGain * lat - C.lateralRateGain * latRate;
  const maxAngle = Math.max(maxSteerAngle(spec, vSpeed, car.mods.steerAngle), 0.02);
  const wheelbase = 2 * spec.wheelBaseHalf;
  let kSteer = kWanted;
  if (aim) {
    // pure pursuit assumes a near target: with the aim far to one side (or behind) it asks for too little curvature, so
    // the more the aim is off the nose, the more of the full-lock curvature is demanded (a U-turn on the grass)
    const kLock = Math.tan(maxAngle) / wheelbase;
    const share = clamp((Math.abs(alpha) - C.aimLockFrom) / C.aimLockSpan, 0, 1);
    if (share > 0) kSteer = Math.sign(alpha) * Math.max(Math.abs(kWanted), kLock * share);
  }
  let delta = Math.atan(wheelbase * kSteer);
  // yaw-rate loop: the kinematic angle for the wanted yaw rate is wheelbase * rate / v; add the shortfall (understeer)
  if (v > 4) {
    const rWanted = v * kSteer;
    delta += clamp(
      C.yawGain * ((wheelbase * (rWanted - yawRate)) / v),
      -C.yawMaxExtra * maxAngle,
      C.yawMaxExtra * maxAngle,
    );
  }
  // counter-steer toward the slide direction beyond the deadband
  if (vSpeed > 8 && !sliding) {
    const beta = Math.atan2(car.lateralSpeed, Math.max(Math.abs(vFwd), 5));
    const ex = Math.abs(beta) - C.slipDeadband;
    if (ex > 0) delta += C.counterSteerGain * ex * Math.sign(beta);
  }
  const steer = clamp(delta / maxAngle, -1, 1);
  mem.steer = steer;

  // ---- speed target from the profile
  const dmgGrip =
    (car.mods.wheelGrip[0] + car.mods.wheelGrip[1] + car.mods.wheelGrip[2] + car.mods.wheelGrip[3]) * 0.25;
  const aLat = aLatBase * mem.gripScale * (1 - C.damagedGripBlend * (1 - dmgGrip));
  mem.aLat = aLat;
  if (dm.enabled) {
    const plan = driftPlan(track);
    if (mem.driftPlanFor !== plan) {
      mem.driftPlanFor = plan;
      dm.zones = dm.custom ?? plan.zoneSetFor(dm.cls, dm.tier);
    }
  }
  // Where a slide is not possible now (traffic, a tactic, an item detour, a boost) the corner is taken on grip: the
  // grip profile (its own slot), not the faster entry speed the slide was tuned for.
  const gripOnly = dm.enabled && dm.state === 0 && mods.driftBlock;
  const prof = gripOnly
    ? speedProfile(line, spec, aLat, mods.fear, mem.profileGrip, undefined, mem.rampsOff)
    : speedProfile(line, spec, aLat, mods.fear, mem.profile, dm.enabled ? dm.zones?.budget : undefined, mem.rampsOff);
  const topCap = (spec.maxSpeedKmh / 3.6) * car.mods.topSpeed;
  const onIce = mods.onIce;
  const model = modelOf(spec, onIce, line.wet); // the brakes the car has now (ice: the class's traction factor; rain: the wet one)
  const { ds, slope } = lineSteps(line);

  let pi = lineIndexAhead(line, idx, Math.max(v * C.previewSeconds, spacing));
  if (mods.shiftActive) pi = (((pi - Math.round(mods.shiftM / spacing)) % n) + n) % n;
  const vProfile = Math.min(prof[pi]!, topCap);
  mem.vStar = vProfile;
  const vStar = Math.min(vProfile, mods.speedCap); // traffic ahead may lower it

  // braking demand: the deceleration needed to reach each slower point ahead at its profile speed, vs. the full brake
  const bFull = model.brake(v, slope[idx]!);
  const scan = (v * v) / (2 * Math.max(0.5 * model.brakeDecel, 1)) + C.brakeScanMargin;
  let demand = 0;
  let dist = -along0; // distance from the car to waypoint idx + k (the car is `along0`-ish past waypoint idx)
  if (dist < 0) dist = 0;
  for (let k = 1; k < n; k++) {
    dist += ds[(idx + k - 1) % n]!;
    if (dist > scan) break;
    const p = Math.min(prof[(idx + k) % n]!, topCap);
    if (v > p) {
      const dEff = mods.shiftActive && k <= mods.peakAhead ? dist + mods.shiftM : dist;
      const need = (v * v - p * p) / (2 * Math.max(dEff, 1));
      const d = need / bFull;
      if (d > demand) demand = d;
    }
  }
  mem.brakeDemand = demand;

  // ---- pedals: feed-forward hold throttle + PI on the speed error; the brake comes from the demand or a negative loop
  const resist = spec.airDrag * v * v + spec.rollingResistance * (spec.mass * G + spec.downforce * v * v);
  const thrHold = clamp((resist + spec.mass * G * slope[idx]!) / (spec.engineForce * car.mods.drive), 0, 1);
  const eV = vStar - v;
  let u = thrHold + C.speedP * eV + mem.integral;
  const saturated = (u > 1 && eV > 0) || (u < 0 && eV < 0);
  if (!saturated && demand < C.brakeStart) {
    mem.integral = clamp(mem.integral + C.speedI * eV * dt, -C.integralMax, C.integralMax);
  } else {
    mem.integral *= 1 - 2 * dt; // leak while saturated or braking: no windup
  }
  u = thrHold + C.speedP * eV + mem.integral;

  let throttle = clamp(u, 0, 1);
  const thrFree = throttle; // the pedal loop's throttle before the steer-based exit cap (a slide has no exit cap)
  let brake = 0;
  if (demand > C.brakeStart) brake = clamp((demand - C.brakeStart) / (1 - C.brakeStart), 0, 1);
  if (u < -C.brakeDeadband) brake = Math.max(brake, clamp((-u - C.brakeDeadband) * C.brakeGain, 0, 1));
  if (brake > 0) {
    throttle = 0;
    brake *= 1 - C.trailBraking * Math.abs(steer);
  } else {
    // on ice the power comes in later and gentler (a spin under power is the usual way to lose the lane)
    const exitK = C.exitThrottle * (onIce ? TUNING.ai.ice.exitThrottleScale : 1);
    const cap = Math.max(C.exitMinThrottle, 1 - exitK * Math.max(0, Math.abs(steer) - C.exitFree));
    if (!aim && !mods.launch) throttle = Math.min(throttle, Math.max(cap, thrHold)); // a recovery aim has its own speed limit
  }

  if (car.wheelsGrounded === 0 && mem.hasAir) {
    // in the air (a jump, a crest): the steer only yaws the car (TUNING.car.air) and the pedals do nothing, so hold the
    // take-off steer and throttle (no spike: the human model's rate limits see a constant) and keep the brake off
    mem.steer = mem.airSteer;
    out.throttle = mem.airThrottle;
    out.brake = 0;
    out.steer = mem.airSteer;
    out.drift = false;
    out.useItem = false;
    out.reset = false;
    return out;
  }
  mem.hasAir = true;
  let outSteer = steer;
  let outDrift = false;
  if (dm.enabled && mem.driftPlanFor) {
    // the road edge on the outside of the corner: the car's lateral position and its speed toward it (the guard brakes)
    const zi = mem.driftPlanFor.at[idx]!;
    if (zi >= 0) {
      const sideZ = mem.driftPlanFor.zones[zi]!.side;
      const hw = track.halfWidthAt(near.index);
      dm.outRoom = hw + sideZ * near.lateral;
      dm.outSpeed = -sideZ * vSpeed * Math.sin(wrapAngle(Math.atan2(car.velocity.x, car.velocity.z) - near.heading));
    }
    driftControl(car, line, mem.driftPlanFor, dm, {
      idx,
      spacing,
      aLat,
      latLine,
      outRoom: dm.outRoom,
      outSpeed: dm.outSpeed,
      braking: demand >= C.brakeStart || u < -C.brakeDeadband,
      blocked: aim || centre || mods.driftBlock || onIce,
    });
    if (dm.override) {
      outDrift = dm.drift;
      outSteer = dm.steer;
      if (dm.brake > 0) brake = Math.max(brake, dm.brake);
      throttle = brake > 0 ? 0 : dm.throttle >= 0 ? dm.throttle : thrFree;
    }
  }
  mem.airSteer = outSteer;
  mem.airThrottle = throttle;
  out.throttle = throttle;
  out.brake = brake;
  out.steer = outSteer;
  out.drift = outDrift;
  out.useItem = false;
  out.reset = false;
  return out;
}
