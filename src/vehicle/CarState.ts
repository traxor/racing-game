// CarState: everything needed to put a car back exactly where it was (multiplayer prediction / reconciliation,
// server snapshots). Plain data (JSON-safe, no Babylon objects), so it can be copied, compared and sent.
// Lead-owned contract: Car.getState/setState must round-trip every field.
import type { ItemId } from "../types";
import type { HazardMemState } from "../race/GroundHazards";
import type { RoadAnchor } from "../track/roadAnchor";
import type { Loadout } from "../weapons/loadout";
import type { GearboxState } from "./gearbox";

export type Vec3 = [number, number, number];

/** RaycastVehicle internals that carry over between ticks. */
export interface VehicleState {
  /** Smoothed steering angle (rad). */
  steer: number;
  /** 0..1 blend of the drift forces (tyre relief, path force, yaw control). */
  driftBlend: number;
  /** Powerslide phase (driftModel.ts): 0 idle, 1 entering, 2 holding, 3 exiting. */
  driftPhase: number;
  /** +1 right, -1 left, 0 never drifted. */
  driftSide: number;
  driftPhaseTime: number;
  flickTimer: number;
  switchTimer: number;
  /** Seconds with fewer than 2 wheels grounded (drift airborne timer). */
  driftAirTime: number;
  /** Throttle of the previous tick (flick detection). */
  prevThrottle: number;
  /** Exiting: the drift button was released during the exit (a fresh press re-enters). Absent = false. */
  exitReleased?: boolean;
  /** Torque perk (CarPerk.driftExitPush): seconds in the current slide, the exit armed for the push, and the push time left. Absent = 0 / false. */
  driftHeldTime?: number;
  driftPushArmed?: boolean;
  pushLeft?: number;
  boostTimeLeft: number;
  flippedTime: number;
  drifting: boolean;
  /** Previous suspension length per wheel (damper velocity). */
  prevLen: [number, number, number, number];
  /** Last non-ramp ground normal while grounded (the in-air levelling target); absent = world up. */
  airUp?: Vec3;
}

/** CarHealth (src/vehicle/Damage.ts). */
export interface HealthState {
  health: number;
  wrecked: boolean;
  /** Spawn protection seconds left (v28); absent = 0. */
  protectLeft?: number;
  wreckLeft: number;
  skipImpact: number;
  /** Missile-hit crash grace: seconds left, and seconds settled so far (see TUNING.damage.knock). */
  knockLeft?: number;
  knockCalm?: number;
  /** Who threw the car (index, -1 none) and with what, whether the knock had airtime, whether the roof landing was paid (v22). */
  knockSource?: number;
  knockItem?: ItemId;
  knockAir?: boolean;
  roofDone?: boolean;
  /** Knock slide (lateral grip loss after a blast): seconds of recovery left, its length and the starting multiplier. */
  slideLeft?: number;
  slideTotal?: number;
  slideMin?: number;
  /** Chain wrap (v23 Chain shot): seconds left, the steer clamp (+-, input scale) and the lateral grip multiplier it holds. Absent = none. */
  wrapLeft?: number;
  wrapSteer?: number;
  wrapGrip?: number;
  /** Ramp landing grace (Damage.ts stepRampGrace): last grounded tick on a ramp, in a ramp flight, grace seconds left. */
  rampTouch?: boolean;
  rampAir?: boolean;
  rampGraceLeft?: number;
  /** Crash budget window (TUNING.damage.crash): hit points already taken in the current window, ticks left in it. */
  crashHp?: number;
  crashTicks?: number;
  /** Damage per part (src/vehicle/Damage.ts DAMAGE_PARTS order), 0..100. */
  parts: number[];
  /** v35 body damage per zone (src/vehicle/bodyDamage.ts BODY_ZONES order), 0..100; absent = all 0. Presentation only. */
  body?: number[];
}

/** StuckDetector (src/vehicle/stuckDetector.ts): seconds undrivable and still, seconds drivable since, anchor x/z. */
export interface StuckState {
  time: number;
  drivable: number;
  ax: number;
  az: number;
}

export interface CarState {
  /** Chassis root position and rotation (quaternion x, y, z, w). */
  pos: Vec3;
  rot: [number, number, number, number];
  linVel: Vec3;
  angVel: Vec3;
  /** Chassis velocity at the end of the previous tick (impact damage dv). */
  prevVel: Vec3;
  vehicle: VehicleState;
  hp: HealthState;
  /** What is mounted (roof / front / rear): plain data, copied on get/set. */
  loadout: Loadout;
  hitCount: number;
  /** Stuck-hint timer; absent = fresh. */
  stuck?: StuckState;
  /** Gearbox (gear, RPM, shift); absent = fresh. */
  gearbox?: GearboxState;
  /** Per-wheel oil grip multipliers the last hazard pass wrote (read by the next tick's vehicle update); absent = all 1. */
  oil?: [number, number, number, number];
  /** What the session's hazard pass remembers about this car (oily tyres, last wheel contacts); absent = fresh. */
  hz?: HazardMemState;
  /** Indices of the boost pads the car is inside (the Havok trigger memory the pads top the boost up from); absent = none. */
  pads?: number[];
  /** Item boxes this car has taken so far and the last item one gave (pickUpItem); absent = none. A predicting client reads the
   *  server's count to tell that a box it drove through gave it something, a top-up included (v20 WP4). */
  pick?: { n: number; id: ItemId };
  /** The road anchor (v28, track/roadAnchor.ts): where this racer was last on the route; absent = none yet. */
  anchor?: RoadAnchor;
}

/** Largest position distance (m) and velocity difference (m/s) between two states: replay divergence. */
export function stateDivergence(a: CarState, b: CarState): { pos: number; vel: number } {
  const d = (p: Vec3, q: Vec3): number => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  return { pos: d(a.pos, b.pos), vel: d(a.linVel, b.linVel) };
}

/**
 * The first difference between two states, as a path ("vehicle.steer", "hp.parts.2") with both values, or null when they
 * are identical bit for bit (numbers compared with Object.is, so -0 differs from 0 and NaN equals NaN). A missing field
 * and a present one differ. Used by the prediction checks to say exactly which field broke an exact replay.
 */
export function stateDiff(a: unknown, b: unknown, path = ""): string | null {
  if (typeof a === "number" && typeof b === "number")
    return Object.is(a, b) ? null : `${path}: ${String(a)} vs ${String(b)}`;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object")
    return a === b ? null : `${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: array vs object`;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  for (const k of ka) {
    if (!kb.includes(k)) return `${path}.${k}: present vs missing`;
    const d = stateDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
    if (d) return d;
  }
  for (const k of kb) if (!ka.includes(k)) return `${path}.${k}: missing vs present`;
  return null;
}
