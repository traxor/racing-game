// Powerslide model, pure logic (no Babylon, no DOM): the slip angle the drift aims for and the phase state machine
// (idle -> entering -> holding -> exiting -> idle). RaycastVehicle turns these into forces.
//
// Conventions: beta = heading - velocity direction on the ground plane (rad), + = nose right of travel. `side` is the
// drift's side (+1 right, -1 left); beta * side > 0 means the nose points into the turn. steerInto = steer * side.

/** The numbers this module reads (a subset of CarSpec; angles in degrees, times in s). */
export interface DriftSpec {
  driftMinSpeedKmh: number;
  driftSlipCounter: number;
  driftSlipNeutral: number;
  driftSlipFull: number;
  driftSlipThrottle: number;
  driftSlipLoose: number;
  driftSlipDamage: number;
  driftSlipCap: number;
  driftEntrySteer: number;
  driftEntryBeta: number;
  driftFlickWindow: number;
  driftSwitchTime: number;
  driftSwitchSteer: number;
  driftSpinBeta: number;
  driftAirTime: number;
  driftExitSpeedMargin: number;
  driftExitDoneDeg: number;
  driftExitDoneYaw: number;
  driftExitMinTime: number;
  driftExitMaxTime: number;
  driftEnterTime: number;
  driftHoldFrac: number;
  /** A class perk (Torque): a clean exit after a slide held this long (s) earns a push (RaycastVehicle). Absent = none. */
  perk?: { driftExitPush?: { minHoldS: number } };
}

/** The part of DamageMods the slip target reads. */
export interface DriftMods {
  rearGrip: number;
}

export const DRIFT_IDLE = 0;
export const DRIFT_ENTERING = 1;
export const DRIFT_HOLDING = 2;
export const DRIFT_EXITING = 3;

const DEG = Math.PI / 180;

/** Plain, JSON-safe state of the phase machine (mirrors the drift fields of VehicleState). */
export interface DriftPhaseState {
  /** DRIFT_IDLE .. DRIFT_EXITING. */
  phase: number;
  /** +1 right, -1 left, 0 while idle and never drifted. */
  side: number;
  /** Seconds in the current phase. */
  phaseTime: number;
  /** Seconds left of the flick window (a brake or throttle lift opened it); idle only. */
  flickTimer: number;
  /** Seconds the opposite steer has been held (side switch). */
  switchTimer: number;
  /** Seconds with fewer than 2 wheels grounded. */
  airTime: number;
  /** Throttle of the previous tick (lift detection). */
  prevThrottle: number;
  /** Exiting only: the button was up at the exit or at some tick since, so pressing it again re-enters (a fresh press). */
  exitReleased: boolean;
  /** Seconds in the current slide (entering + holding) since it was entered, side-switched or re-entered. */
  heldTime: number;
  /** Exiting: the slide was ended by the button (not a spin, a low speed or an air time) after `perk.driftExitPush.minHoldS`. */
  pushArmed: boolean;
  /** True for the one tick on which the exit ended clean (slip and yaw error gone, not the time limit) with the push armed. */
  cleanExit: boolean;
}

export function newDriftPhaseState(): DriftPhaseState {
  return {
    phase: DRIFT_IDLE,
    side: 0,
    phaseTime: 0,
    flickTimer: 0,
    switchTimer: 0,
    airTime: 0,
    prevThrottle: 0,
    exitReleased: false,
    heldTime: 0,
    pushArmed: false,
    cleanExit: false,
  };
}

/** True while the car counts as drifting (the display flag). */
export function isDriftActive(phase: number): boolean {
  return phase === DRIFT_ENTERING || phase === DRIFT_HOLDING;
}

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/**
 * The slip angle (rad, >= 0 on the drift's side) the drift settles at. Interpolates counter / neutral / full steer
 * angles, adds the throttle term (lifting tightens), the loose off-road term and the rear-damage term; capped.
 */
export function driftTargetSlip(
  steerInto: number,
  throttle: number,
  offFrac: number,
  spec: DriftSpec,
  mods: DriftMods,
): number {
  const s = clamp(steerInto, -1, 1);
  const base =
    s >= 0
      ? spec.driftSlipNeutral + (spec.driftSlipFull - spec.driftSlipNeutral) * s
      : spec.driftSlipNeutral + (spec.driftSlipNeutral - spec.driftSlipCounter) * s;
  const deg =
    base +
    spec.driftSlipThrottle * clamp(throttle, 0, 1) +
    spec.driftSlipLoose * clamp(offFrac, 0, 1) +
    spec.driftSlipDamage * clamp(1 - mods.rearGrip, 0, 1);
  return clamp(deg, 0, spec.driftSlipCap) * DEG;
}

export interface DriftStepInput {
  /** The drift button. */
  drift: boolean;
  steer: number;
  throttle: number;
  brake: number;
  speedKmh: number;
  /** Grounded wheels. */
  grounded: number;
  /** Measured slip angle (rad, signed). */
  beta: number;
  /** driftTargetSlip for the current side (rad, >= 0). */
  targetBeta: number;
  /** Exiting: |measured yaw rate - grip yaw rate| (rad/s); default 0. */
  yawErr?: number;
  dt: number;
}

/**
 * The steady yaw rate (rad/s) the gripping tyres produce for a front wheel angle: v * tan(delta) / L, capped at the
 * lateral grip limit aLatMax / v. Signed like the steer: positive steer (a right turn) gives a positive yaw rate, the
 * same sign as `Vector3.Dot(angVel, up)` (Babylon is left-handed, +Y up: positive yaw turns the nose to the right).
 * 0 below ~1 m/s.
 */
export function gripYawRate(steerAngle: number, speed: number, wheelBase: number, aLatMax: number): number {
  if (speed < 1 || wheelBase <= 0) return 0;
  const mag = Math.min(Math.abs((speed * Math.tan(steerAngle)) / wheelBase), aLatMax / speed);
  return steerAngle < 0 ? -mag : mag;
}

/**
 * One tick of the phase machine; mutates `s`. Entry: button held, speed > min, 2+ wheels grounded, |steer| > entry
 * steer or |beta| > entry beta (side latched from the steer, else from beta). A brake or throttle lift in the flick
 * window before entry makes it a flick (RaycastVehicle boosts the nose swing by flickTimer). Exit: button released,
 * speed below min - margin, airborne too long, or spun; the exit ends on slip + yaw error (see stepDriftPhase body) and a fresh press re-enters. Side switch: the opposite steer held for driftSwitchTime.
 */
export function stepDriftPhase(s: DriftPhaseState, i: DriftStepInput, spec: DriftSpec): void {
  const dt = i.dt;
  // flick window: opened while idle by a brake press or a throttle lift
  if (s.phase === DRIFT_IDLE) {
    const lifted = s.prevThrottle > 0.5 && i.throttle < 0.3;
    if (i.brake > 0.3 || lifted) s.flickTimer = spec.driftFlickWindow;
    else s.flickTimer = Math.max(0, s.flickTimer - dt);
  } else s.flickTimer = Math.max(0, s.flickTimer - dt);
  s.prevThrottle = i.throttle;
  s.cleanExit = false;
  s.airTime = i.grounded < 2 ? s.airTime + dt : 0;
  s.phaseTime += dt;

  const kmh = i.speedKmh;
  const spinRad = spec.driftSpinBeta * DEG;
  switch (s.phase) {
    case DRIFT_IDLE: {
      const steerOk = Math.abs(i.steer) > spec.driftEntrySteer;
      const betaOk = Math.abs(i.beta) > spec.driftEntryBeta * DEG && Math.abs(i.beta) < spinRad;
      if (i.drift && kmh > spec.driftMinSpeedKmh && i.grounded >= 2 && (steerOk || betaOk)) {
        s.side = steerOk ? (i.steer > 0 ? 1 : -1) : i.beta > 0 ? 1 : -1;
        s.phase = DRIFT_ENTERING;
        s.phaseTime = 0;
        s.switchTimer = 0;
        s.heldTime = 0;
        s.pushArmed = false;
      }
      break;
    }
    case DRIFT_ENTERING:
    case DRIFT_HOLDING: {
      s.heldTime += dt;
      if (
        !i.drift ||
        kmh < spec.driftMinSpeedKmh - spec.driftExitSpeedMargin ||
        s.airTime > spec.driftAirTime ||
        Math.abs(i.beta) > spinRad
      ) {
        s.phase = DRIFT_EXITING;
        s.phaseTime = 0;
        s.switchTimer = 0;
        s.exitReleased = !i.drift;
        // the perk push needs a button release at speed on the ground after a long enough slide (not a spin / stall / air exit)
        s.pushArmed =
          !!spec.perk?.driftExitPush &&
          i.drift === false &&
          s.heldTime >= spec.perk.driftExitPush.minHoldS &&
          Math.abs(i.beta) <= spinRad &&
          kmh >= spec.driftMinSpeedKmh - spec.driftExitSpeedMargin &&
          s.airTime <= spec.driftAirTime;
        break;
      }
      // side switch: holding the opposite steer first shrinks the angle (the target is the counter angle); only
      // after it has been held for driftSwitchTime does the side re-latch and the car swings to the other side
      if (i.steer * s.side < -spec.driftSwitchSteer) s.switchTimer += dt;
      else s.switchTimer = Math.max(0, s.switchTimer - 2 * dt);
      if (s.switchTimer >= spec.driftSwitchTime) {
        s.side = -s.side;
        s.switchTimer = 0;
        s.phase = DRIFT_ENTERING;
        s.phaseTime = 0;
        s.heldTime = 0; // a counter-steer swap starts a new slide
        break;
      }
      if (
        s.phase === DRIFT_ENTERING &&
        (i.beta * s.side >= spec.driftHoldFrac * i.targetBeta || s.phaseTime >= spec.driftEnterTime)
      ) {
        s.phase = DRIFT_HOLDING;
        s.phaseTime = 0;
      }
      break;
    }
    default: {
      // exiting: a fresh press re-enters; otherwise it ends once the slip and the yaw error are gone (or at the max time)
      if (!i.drift) s.exitReleased = true;
      else if (s.exitReleased && kmh > spec.driftMinSpeedKmh && i.grounded >= 2 && Math.abs(i.beta) < spinRad) {
        if (i.steer * s.side < -spec.driftSwitchSteer) s.side = i.steer > 0 ? 1 : -1;
        s.phase = DRIFT_ENTERING;
        s.phaseTime = 0;
        s.switchTimer = 0;
        s.exitReleased = false;
        s.heldTime = 0;
        s.pushArmed = false;
        break;
      }
      const done =
        Math.abs(i.beta) < spec.driftExitDoneDeg * DEG &&
        (i.yawErr ?? 0) < spec.driftExitDoneYaw &&
        s.phaseTime >= spec.driftExitMinTime;
      if (done || s.phaseTime >= spec.driftExitMaxTime) {
        s.cleanExit = done && s.pushArmed;
        s.pushArmed = false;
        s.phase = DRIFT_IDLE;
        s.phaseTime = 0;
        s.flickTimer = 0;
        s.exitReleased = false;
      }
    }
  }
}

/**
 * Tyre load sensitivity: peak grip per unit load falls as the wheel is loaded beyond its static share, and rises when
 * unloaded. `loadRatio` = N / N_static. 1 at the static load, monotone decreasing in load, clamped to 0.75..1.05.
 */
export function tyreLoadFactor(loadRatio: number, sensitivity: number): number {
  const f = 1 - sensitivity * (loadRatio - 1);
  return f < 0.75 ? 0.75 : f > 1.05 ? 1.05 : f;
}
