// Skyhammer flight maths (v26, docs/PLAN-v26-skyhammer.md section 2): pure, no Babylon, no scene. Three phases by age:
// climb (straight up to the apex), cruise (an arc to a point `diveHeightM` above the target) and dive (straight down while the
// x/z tracks the target at a capped rate). SkyMissile.ts drives it; the unit checks test it.
import { TUNING } from "../config/tuning";

export type SkyTuning = (typeof TUNING.weapons)["skyhammer"];

export interface Pt {
  x: number;
  y: number;
  z: number;
}

export type SkyPhase = "climb" | "cruise" | "dive";

/** The timing of one shot, fixed at launch from the distance. */
export interface SkyPlan {
  climbS: number;
  /** Seconds of the cruise (between minCruiseS and maxCruiseS). */
  cruiseS: number;
  /** The speed the cruise would need over the launch distance (informational; the flight is a function of the age). */
  cruiseSpeed: number;
  /** Seconds of the dive from `diveHeightM` above the target at `diveSpeed`. */
  diveS: number;
  /** Press to impact, seconds (the dive ends at the target, if it is not hit sooner). */
  totalS: number;
}

/** Cruise duration for a straight distance `distM`: the distance at max(cruiseSpeed, distM / maxCruiseS), clamped to the min / max. */
export function cruiseDuration(
  distM: number,
  T: SkyTuning = TUNING.weapons.skyhammer,
): { cruiseS: number; speed: number } {
  const speed = Math.max(T.cruiseSpeed, distM / T.maxCruiseS);
  const cruiseS = Math.min(T.maxCruiseS, Math.max(T.minCruiseS, distM / speed));
  return { cruiseS, speed: distM / cruiseS };
}

/** The plan of a shot whose apex is `apex` and whose first cruise end (the point above the target) is `cruiseEnd`. */
export function planFlight(apex: Pt, cruiseEnd: Pt, T: SkyTuning = TUNING.weapons.skyhammer): SkyPlan {
  const dist = Math.hypot(cruiseEnd.x - apex.x, cruiseEnd.y - apex.y, cruiseEnd.z - apex.z);
  const c = cruiseDuration(dist, T);
  const diveS = T.diveHeightM / T.diveSpeed;
  return { climbS: T.climbS, cruiseS: c.cruiseS, cruiseSpeed: c.speed, diveS, totalS: T.climbS + c.cruiseS + diveS };
}

export function skyPhase(age: number, plan: SkyPlan): SkyPhase {
  if (age < plan.climbS) return "climb";
  if (age < plan.climbS + plan.cruiseS) return "cruise";
  return "dive";
}

/** Climb position at `age`: straight up from `start` to `start.y + apexM`, easing in and out. */
export function climbPos(out: Pt, start: Pt, age: number, T: SkyTuning = TUNING.weapons.skyhammer): Pt {
  const u = Math.min(1, Math.max(0, age / T.climbS));
  out.x = start.x;
  out.z = start.z;
  out.y = start.y + T.apexM * u * u * (3 - 2 * u);
  return out;
}

/** Cruise position at `u` (0 = apex, 1 = the point above the target): the straight line plus a bulge of `arcM` at mid-flight. */
export function cruisePos(out: Pt, apex: Pt, end: Pt, u: number, T: SkyTuning = TUNING.weapons.skyhammer): Pt {
  const k = Math.min(1, Math.max(0, u));
  out.x = apex.x + (end.x - apex.x) * k;
  out.z = apex.z + (end.z - apex.z) * k;
  out.y = apex.y + (end.y - apex.y) * k + T.arcM * Math.sin(Math.PI * k);
  return out;
}

/** Moves (x, z) of `cur` toward (tx, tz) by at most `maxStep` metres (the dive's lateral rate cap x dt). Returns the distance left. */
export function stepToward(cur: Pt, tx: number, tz: number, maxStep: number): number {
  const dx = tx - cur.x;
  const dz = tz - cur.z;
  const d = Math.hypot(dx, dz);
  if (d <= maxStep || d < 1e-9) {
    cur.x = tx;
    cur.z = tz;
    return 0;
  }
  const k = maxStep / d;
  cur.x += dx * k;
  cur.z += dz * k;
  return d - maxStep;
}

/** Seconds the dive still needs to come down from height `y` to `targetY` (never negative). */
export function diveTimeLeft(y: number, targetY: number, T: SkyTuning = TUNING.weapons.skyhammer): number {
  return Math.max(0, (y - targetY) / T.diveSpeed);
}
