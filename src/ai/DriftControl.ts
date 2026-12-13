// The bot's powerslide law (plan v25 WP2). A pure function of (car, line, drift plan, its own small memory): no RNG, no
// clock, no allocation. It runs after the controller has computed its grip-driving command and may override the drift
// button, the steer and the throttle, in a drift zone only.
//
// Physics it relies on (vehicle/RaycastVehicle drift block): while the button is held and the car slides, the nose yaws
// ahead of the velocity (slip angle beta, opening at `driftSlipRate`, the steer into the turn picks the target angle),
// the path force turns the velocity at ~driftTurnShare x grip and sliding friction scrubs speed. On release the exit
// rotates the velocity toward the nose at up to `driftExitMaxTurn` with no grip cap. So the bot presses the button early
// (the nose needs time to swing), holds it with the steer into the corner, and releases it while the velocity still has
// to turn by about the slip angle: the exit rotation then ends the corner along the line.
import { TUNING } from "../config/tuning";
import type { Car } from "../vehicle/Car";
import { DRIFT_EXITING, DRIFT_IDLE } from "../vehicle/driftModel";
import type { DriftPlan, ZoneSet } from "./DriftPlan";
import type { RacingLine } from "./RacingLine";

export const SLIDE_NONE = 0;
export const SLIDE_HOLD = 1; // the button is down on purpose
export const SLIDE_EXIT = 2; // released on purpose: the exit rotation is finishing the corner

/** One bot's drift state (owned by its ControlMemory). */
export interface DriftMemory {
  /** The bot may slide at all (skill) and the feature is not switched off. */
  enabled: boolean;
  /** The bot's class id and skill tier (1 hard, 2 expert): which table rows it reads. */
  cls: string;
  tier: number;
  /** Per-zone parameters of this bot (from the baked table, set with the plan) and the speed-profile budget they imply. */
  zones: ZoneSet | null;
  /** A zone set that replaces the table's (the tuner and the tests). */
  custom: ZoneSet | null;
  state: number;
  /** Zone index of the current slide, -1 none. */
  zone: number;
  /** Slides begun in the current zone visit (a re-press needs more turn left than the first). */
  slideIn: number;
  /** Seconds in the current state. */
  t: number;
  /** Ticks since the car left the road / since the last slide ended (hold-off for the adaptive grip). */
  quiet: number;
  // --- tests and tuning
  slides: number;
  holdTicks: number;
  peakBeta: number;
  lastRelease: number;
  /** The road edge on the outside of the zone's corner (m from the car centre) and the car's speed toward it (set by the controller). */
  outRoom: number;
  outSpeed: number;
  /** Last tick's measured values. */
  e: number;
  beta: number;
  /** The slide law wants this brake (a flick: a brake tap with the button press); 0 = the controller's own. */
  brake: number;
  /** The slide law wrote the steer this tick (the caller keeps the controller's steer otherwise). */
  steer: number;
  throttle: number;
  drift: boolean;
  override: boolean;
}

export function newDriftMemory(): DriftMemory {
  return {
    enabled: false,
    cls: "striker",
    tier: 0,
    zones: null,
    custom: null,
    state: SLIDE_NONE,
    zone: -1,
    slideIn: 0,
    t: 0,
    quiet: 1e6,
    slides: 0,
    holdTicks: 0,
    peakBeta: 0,
    lastRelease: 0,
    outRoom: 99,
    outSpeed: 0,
    e: 0,
    beta: 0,
    steer: 0,
    throttle: 0,
    brake: 0,
    drift: false,
    override: false,
  };
}

export function resetDriftMemory(m: DriftMemory): void {
  m.state = SLIDE_NONE;
  m.zone = -1;
  m.slideIn = 0;
  m.t = 0;
  m.quiet = 1e6;
}

const DEG = Math.PI / 180;
function wrap(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** What the controller tells the slide law about this tick. */
export interface DriftInputs {
  idx: number;
  spacing: number;
  /** The line's cornering budget the bot is using (m/s^2, before the zone gain). */
  aLat: number;
  /** Lateral position error to the line (m, + = the car is right of it). */
  latLine: number;
  /** The pedal loop wants the brakes (the car is above the profile's speed: no new slide yet). */
  braking: boolean;
  /** Metres from the car centre to the road edge on the outside of the corner (side-signed), and the speed toward it (m/s, + = toward the edge). */
  outRoom: number;
  outSpeed: number;
  /** Something forbids a slide now (recovery aim, a ramp take, traffic): ends a running one. */
  blocked: boolean;
}

/**
 * One tick. Sets `dm.override`: when true, `dm.drift`, `dm.steer` and `dm.throttle` replace the controller's (the brake is
 * the controller's own unless a slide is running, then it is off).
 */
export function driftControl(car: Car, line: RacingLine, plan: DriftPlan, dm: DriftMemory, inp: DriftInputs): void {
  const D = TUNING.ai.drift;
  const spec = car.spec;
  dm.override = false;
  dm.brake = 0;
  const z = inp.idx >= 0 ? plan.at[inp.idx]! : -1;
  const zone = z >= 0 ? plan.zones[z]! : null;
  const n = line.n;
  const grounded = car.wheelsGrounded >= 2;
  const phase = car.driftPhase;
  const vx = car.velocity.x;
  const vz = car.velocity.z;
  const v = Math.hypot(vx, vz);
  const kmh = car.speedKmh;
  if (dm.state === SLIDE_NONE) dm.quiet++;
  else dm.quiet = 0;
  const p = zone !== null && dm.zones ? dm.zones.params[z] : null;
  const allowed =
    dm.enabled &&
    p !== null && p !== undefined &&
    !inp.blocked &&
    grounded &&
    kmh > spec.driftMinSpeedKmh + D.minSpeedMargin * 0.5;
  if (z < 0 && dm.state === SLIDE_NONE) dm.slideIn = 0;
  if (!allowed || !zone || !p) {
    if (dm.state === SLIDE_HOLD && (phase !== DRIFT_IDLE)) {
      // leaving a slide in progress: let go, steer into the corner while the exit finishes
      dm.state = SLIDE_EXIT;
      dm.t = 0;
      dm.lastRelease = dm.peakBeta;
    } else if (dm.state !== SLIDE_NONE && phase === DRIFT_IDLE) {
      dm.state = SLIDE_NONE;
    }
    if (dm.state === SLIDE_EXIT && phase !== DRIFT_EXITING) dm.state = SLIDE_NONE;
    return;
  }
  const side = zone.side;
  const psiV = v > 2 ? Math.atan2(vx, vz) : car.heading;
  const betaIn = wrap(car.heading - psiV) * side; // + = the nose is inside the turn
  dm.beta = betaIn;

  // the turning the velocity still has to do: the line's from here to the corner's end plus the heading error to the line
  const toEnd = ((((zone.end - inp.idx + n + n / 2) % n) + n) % n) - n / 2; // waypoints to the corner end (- = past it)
  const remaining = toEnd >= 0 ? plan.turnBetween(inp.idx, zone.end) * side : 0;
  // + = the car is on the inside of the line (right of it in a right turn): it needs less turn
  const inside = inp.latLine * side;
  const e = remaining + wrap(plan.heading[inp.idx]! - psiV) * side - D.latGain * inside;
  dm.e = e;

  const toStart = ((((zone.start - inp.idx + n + n / 2) % n) + n) % n) - n / 2; // waypoints to the corner start (- = past it)
  dm.t += TUNING.sim.fixedDt;
  // edge guard: the car is heading for the outside edge faster than the corner can turn it: brake (a slide scrubs and brakes hard)
  let guard = 0;
  if (inp.outSpeed > 1) {
    const tEdge = Math.max(inp.outRoom, 0) / inp.outSpeed;
    if (tEdge < D.guardS) guard = Math.min(1, (D.guardS - tEdge) / (D.guardS * D.guardRamp));
  }

  if (dm.state === SLIDE_HOLD) {
    // a slide the car itself ended (too slow, spun, in the air): start over
    if (phase === DRIFT_IDLE || phase === DRIFT_EXITING) {
      dm.state = SLIDE_NONE;
      dm.quiet = 0;
      return;
    }
    dm.holdTicks++;
    dm.peakBeta = Math.max(dm.peakBeta, betaIn);
    let release = false;
    if (betaIn > D.releaseMinBetaDeg * DEG && e <= p.releaseK * betaIn + p.releaseBiasDeg * DEG) release = true;
    if (toEnd < -tailWp(inp.spacing)) release = true;
    if (betaIn > D.spinGuardDeg * DEG) release = true;
    if (kmh < spec.driftMinSpeedKmh + D.minSpeedMargin * 0.5) release = true;
    if (release) {
      dm.state = SLIDE_EXIT;
      dm.t = 0;
      dm.lastRelease = betaIn;
    } else {
      dm.override = true;
      dm.drift = true;
      dm.steer = side * (p.lateDeg > 0 && e < p.lateDeg * DEG ? p.steerLate : p.steer);
      dm.throttle = p.throttle;
      if (dm.t < p.flickS) {
        if (p.flick === 1) dm.brake = D.flickBrake;
        else if (p.flick === 2) dm.throttle = 0;
      }
      if (guard > 0) dm.brake = Math.max(dm.brake, guard * D.guardBrake);
      return;
    }
  }
  if (dm.state === SLIDE_EXIT) {
    if (phase !== DRIFT_EXITING) {
      dm.state = SLIDE_NONE;
      dm.quiet = 0;
    } else {
      // the exit finishes the corner: keep a little steer into it while the slip closes
      dm.override = true;
      dm.drift = false;
      dm.steer = side * p.exitSteer;
      dm.throttle = p.throttle;
      if (guard > 0) dm.brake = Math.max(dm.brake, guard * D.guardBrake);
      // a fresh press re-enters while the corner still wants more turn than the exit will give
      if (toEnd > 0 && e > p.reenterDeg * DEG && kmh > spec.driftMinSpeedKmh + D.minSpeedMargin) {
        dm.state = SLIDE_HOLD;
        dm.slideIn++;
        dm.t = 0;
        dm.slides++;
        dm.drift = true;
        dm.steer = side * p.steer;
      }
      return;
    }
  }
  // not sliding: press at the turn-in when the corner asks for more than grip gives at this speed
  if (phase !== DRIFT_IDLE || (inp.braking && !D.pressWhileBraking)) return; // an exit not ours (or still settling), or still braking for it: wait
  if (kmh <= spec.driftMinSpeedKmh + D.minSpeedMargin) return;
  const lead = (p.leadM + p.leadS * v) / inp.spacing;
  if (toStart > lead || toEnd < 0) return;
  if (e < (dm.zone === z && dm.slideIn > 0 ? Math.min(p.reenterDeg, 999) : D.enterMinDeg) * DEG) return; // nothing left to turn (a mid-corner overshoot, or the line's own heading error)
  const demand = v * v * zone.peakKappa;
  if (demand < D.enterDemand * inp.aLat) return;
  dm.state = SLIDE_HOLD;
  if (dm.zone !== z) dm.slideIn = 0;
  dm.slideIn++;
  dm.zone = z;
  dm.t = 0;
  dm.slides++;
  dm.holdTicks = 0;
  dm.peakBeta = 0;
  dm.override = true;
  dm.drift = true;
  dm.steer = side * p.steer;
  dm.throttle = p.throttle;
  if (p.flickS > 0) {
    if (p.flick === 1) dm.brake = D.flickBrake;
    else if (p.flick === 2) dm.throttle = 0;
  }
}

const tailWp = (spacing: number): number => TUNING.ai.drift.tailM / spacing;
