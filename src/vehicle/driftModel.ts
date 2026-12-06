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
  driftExitTime: number;
  driftEnterTime: number;
  driftHoldFrac: number;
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
}

export function newDriftPhaseState(): DriftPhaseState {
  return { phase: DRIFT_IDLE, side: 0, phaseTime: 0, flickTimer: 0, switchTimer: 0, airTime: 0, prevThrottle: 0 };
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
export function driftTargetSlip(steerInto: number, throttle: number, offFrac: number, spec: DriftSpec, mods: DriftMods): number {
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
  dt: number;
}

/**
 * One tick of the phase machine; mutates `s`. Entry: button held, speed > min, 2+ wheels grounded, |steer| > entry
 * steer or |beta| > entry beta (side latched from the steer, else from beta). A brake or throttle lift in the flick
 * window before entry makes it a flick (RaycastVehicle boosts the nose swing by flickTimer). Exit: button released,
 * speed below min - margin, airborne too long, or spun. Side switch: the opposite steer held for driftSwitchTime.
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
      }
      break;
    }
    case DRIFT_ENTERING:
    case DRIFT_HOLDING: {
      if (!i.drift || kmh < spec.driftMinSpeedKmh - spec.driftExitSpeedMargin || s.airTime > spec.driftAirTime || Math.abs(i.beta) > spinRad) {
        s.phase = DRIFT_EXITING;
        s.phaseTime = 0;
        s.switchTimer = 0;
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
        break;
      }
      if (s.phase === DRIFT_ENTERING && (i.beta * s.side >= spec.driftHoldFrac * i.targetBeta || s.phaseTime >= spec.driftEnterTime)) {
        s.phase = DRIFT_HOLDING;
        s.phaseTime = 0;
      }
      break;
    }
    default: {
      // exiting: runs its course, then idle
      if (s.phaseTime >= spec.driftExitTime) {
        s.phase = DRIFT_IDLE;
        s.phaseTime = 0;
        s.flickTimer = 0;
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
