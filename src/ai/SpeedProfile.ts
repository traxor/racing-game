// Per-class speed profile along the racing line, as precomputed data: corner limit, a forward pass with the car's real
// acceleration (engine, drag, rolling resistance, the speed limiter, slope) and a backward pass with its braking (with a
// friction-circle reduction in corners), both round the closed loop. The longitudinal model mirrors
// vehicle/RaycastVehicle.ts: drive = min(engineForce, drag + roll + mass * limiterGain * (limit - v)), the net force is
// drive - drag - roll, brakes are brakeForce, gravity acts along the slope.
import { TUNING } from "../config/tuning";
import type { CarSpec } from "../vehicle/CarClass";
import type { RacingLine } from "./RacingLine";

const G = Math.abs(TUNING.sim.gravity);

export interface LongitudinalModel {
  /** Net acceleration (m/s^2) at speed v (m/s) on a slope with sin(theta) = `slope` (+ = uphill), full throttle. */
  accel(v: number, slope: number): number;
  /** Peak braking deceleration of the brakes alone, brakeForce / mass (m/s^2). */
  readonly brakeDecel: number;
  /** Total deceleration (m/s^2, > 0) at speed v with the brakes fully on: brakes + drag + rolling resistance + slope. */
  brake(v: number, slope: number): number;
  /** The physical top speed on flat ground (m/s): spec.maxSpeedKmh. */
  readonly topSpeed: number;
}

/**
 * The car's longitudinal behaviour (undamaged, no boost): on asphalt, or with `ice` on the ploughed ice lane, where the
 * drive and brake force are scaled by the class's `spec.ice.tractionFactor` and the rolling resistance by `rollingFactor`
 * (the same numbers RaycastVehicle applies per wheel, so tuning stays in `TUNING.car.ice` / `TUNING.carClasses`).
 */
export function longitudinalModel(spec: CarSpec, ice = false): LongitudinalModel {
  const m = spec.mass;
  const topSpeed = spec.maxSpeedKmh / 3.6;
  const tr = ice ? spec.ice.tractionFactor : 1;
  const rr = spec.rollingResistance * (ice ? spec.ice.rollingFactor : 1);
  const resist = (v: number): number => spec.airDrag * v * v + rr * (m * G + spec.downforce * v * v);
  return {
    topSpeed,
    brakeDecel: (spec.brakeForce * tr) / m,
    accel(v, slope) {
      const f = resist(v);
      const drive = Math.min(spec.engineForce, Math.max(0, f + m * spec.limiterGain * (topSpeed - v))) * tr;
      return (drive - f) / m - G * slope;
    },
    brake(v, slope) {
      return (spec.brakeForce * tr + resist(v)) / m + G * slope;
    },
  };
}

/** The lateral grip scale of the ice lane for the class (`spec.ice.gripFactor`: mu and lateral grip together). */
export const iceGripScale = (spec: CarSpec): number => spec.ice.gripFactor;

interface Steps {
  /** Distance travelled from waypoint i to i+1 (m, along the slope). */
  readonly ds: Float64Array;
  /** sin(theta) of that segment, + = uphill. */
  readonly slope: Float64Array;
}

const stepCache = new WeakMap<RacingLine, Steps>();

/** Segment lengths and slopes of the line (segment i runs from waypoint i to i+1, wrapping). */
export function lineSteps(line: RacingLine): Steps {
  let st = stepCache.get(line);
  if (!st) {
    const n = line.n;
    const ds = new Float64Array(n);
    const slope = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const dh = Math.hypot(line.x[j]! - line.x[i]!, line.z[j]! - line.z[i]!);
      const dy = line.y[j]! - line.y[i]!;
      ds[i] = Math.hypot(dh, dy);
      slope[i] = ds[i]! > 1e-9 ? dy / ds[i]! : 0;
    }
    st = { ds, slope };
    stepCache.set(line, st);
  }
  return st;
}

/** Braking deceleration available with the friction circle: brake * sqrt(1 - (v^2 |k| / aLat)^2), at least 0.3 of it. */
export function brakeAvailable(brake: number, v: number, kappa: number, aLat: number): number {
  const u = Math.min(1, (v * v * Math.abs(kappa)) / aLat);
  return brake * Math.max(0.3, Math.sqrt(1 - u * u));
}

/**
 * Lateral acceleration (m/s^2) a driver of nominal budget `aLat` will use at speed v: the budget, less `fear` of it at
 * top speed (a person commits less in fast corners; a straight has no corner, so top speed is never capped). The
 * reduction ramps in linearly from `fearOnset` x top speed.
 */
export function cornerBudget(aLat: number, fear: number, v: number, topSpeed: number): number {
  if (fear <= 0) return aLat;
  const v0 = TUNING.ai.control.fearOnset * topSpeed;
  const x = Math.min(1, Math.max(0, (v - v0) / Math.max(topSpeed - v0, 1e-6)));
  return aLat * (1 - fear * Math.pow(x, TUNING.ai.control.fearCurve));
}

/** The speed (m/s) at which a corner of curvature k is taken: v^2 k = cornerBudget(v), by bisection (monotone). */
function cornerSpeed(k: number, aLat: number, fear: number, topSpeed: number): number {
  if (k < 1e-6) return topSpeed;
  if (fear <= 0) return Math.min(topSpeed, Math.sqrt(aLat / k));
  if (topSpeed * topSpeed * k <= cornerBudget(aLat, fear, topSpeed, topSpeed)) return topSpeed;
  let lo = 0;
  let hi = topSpeed;
  for (let i = 0; i < 40; i++) {
    const mid = 0.5 * (lo + hi);
    if (mid * mid * k > cornerBudget(aLat, fear, mid, topSpeed)) hi = mid;
    else lo = mid;
  }
  return lo;
}

const profiles = new WeakMap<RacingLine, Map<string, Float64Array>>();

/**
 * Target speed (m/s) at each waypoint of the line for a car of `spec` that corners at `aLat` m/s^2 (already scaled by
 * skill) and loses `fear` of it at top speed (see cornerBudget): cached per (line, class, aLat rounded to 0.01, fear
 * rounded to 0.01).
 */
export function speedProfile(line: RacingLine, spec: CarSpec, aLat: number, fear = 0): Float64Array {
  const a = Math.round(aLat * 100) / 100;
  const f = Math.round(fear * 100) / 100;
  const key = `${spec.classId}|${a}|${f}|${TUNING.ai.control.fearCurve}|${TUNING.ai.control.fearOnset}`;
  let perLine = profiles.get(line);
  if (!perLine) {
    perLine = new Map<string, Float64Array>();
    profiles.set(line, perLine);
  }
  let prof = perLine.get(key);
  if (!prof) {
    prof = computeSpeedProfile(line, spec, a, f);
    perLine.set(key, prof);
  }
  return prof;
}

/**
 * Waypoints of the jump ramps the line goes over (ai/Ramps side 0): from `approachM` before the run-up to the end of the
 * landing zone. Inside, the profile is one constant speed (no braking into the lip, none in the air) of at least
 * `lineMinSpeed` x the design speed, and the landing zone counts as straight. Empty on maps whose line passes every ramp.
 */
export function rampZones(line: RacingLine): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const r of line.ramps ?? []) if (r.side === 0) out.push({ from: r.zoneFrom, to: r.zoneTo });
  return out;
}

const inZone = (i: number, z: { from: number; to: number }): boolean =>
  z.from <= z.to ? i >= z.from && i <= z.to : i >= z.from || i <= z.to;

export function computeSpeedProfile(line: RacingLine, spec: CarSpec, aLat: number, fear = 0): Float64Array {
  const n = line.n;
  const model = longitudinalModel(spec);
  const zones = rampZones(line);
  const pinned = new Uint8Array(n);
  let kappa: Float64Array = line.kappa;
  if (zones.length > 0) {
    kappa = new Float64Array(line.kappa);
    for (const z of zones) for (let i = 0; i < n; i++) if (inZone(i, z)) kappa[i] = 0;
  }
  const ice: IceCtx | null = line.hasIce
    ? { mask: line.ice, model: longitudinalModel(spec, true), grip: iceGripScale(spec) }
    : null;
  const v = profilePasses(line, model, kappa, aLat, fear, pinned, null, ice);
  if (zones.length === 0) return v;
  // pin each zone to one speed: what the free profile reaches there, within [lineMinSpeed, lineMaxSpeed] x design
  const R = TUNING.ai.ramps;
  const target = new Float64Array(n);
  for (const z of zones) {
    let lo = Infinity;
    for (let i = 0; i < n; i++) if (inZone(i, z)) lo = Math.min(lo, v[i]!);
    const d = TUNING.ramps.designSpeed;
    const t = Math.min(model.topSpeed, Math.max(R.lineMinSpeed * d, Math.min(R.lineMaxSpeed * d, lo)));
    for (let i = 0; i < n; i++)
      if (inZone(i, z)) {
        pinned[i] = 1;
        target[i] = t;
      }
  }
  return profilePasses(line, model, kappa, aLat, fear, pinned, target, ice);
}

/** The ice lane as the passes see it: the waypoints on it, the class's ice longitudinal model and its grip scale. */
interface IceCtx {
  readonly mask: Uint8Array;
  readonly model: LongitudinalModel;
  readonly grip: number;
}

/** The corner limit, then alternating forward and backward passes; `pinned` points keep `target` and are not lowered. */
function profilePasses(
  line: RacingLine,
  model: LongitudinalModel,
  kappa: Float64Array,
  aLat: number,
  fear: number,
  pinned: Uint8Array,
  target: Float64Array | null,
  ice: IceCtx | null,
): Float64Array {
  const n = line.n;
  const { ds, slope } = lineSteps(line);
  const v = new Float64Array(n);
  // on the ice lane the cornering budget and the brakes/drive are the class's ice versions
  const gripAt = (i: number): number => (ice && ice.mask[i] ? ice.grip : 1);
  const modelAt = (i: number): LongitudinalModel => (ice && ice.mask[i] ? ice.model : model);
  for (let i = 0; i < n; i++) {
    v[i] = target && pinned[i] ? target[i]! : cornerSpeed(Math.abs(kappa[i]!), aLat * gripAt(i), fear, model.topSpeed);
  }
  // alternate the passes (two laps each settle the wrap) until nothing moves: lowering a value in the backward pass
  // can break an acceleration pair on a steep climb, and the forward pass then restores it
  for (let round = 0; round < 50; round++) {
    let moved = 0;
    for (let i = 0; i < 2 * n; i++) {
      const p = i % n;
      const q = (p + 1) % n;
      if (pinned[q]) continue;
      const a = modelAt(p).accel(v[p]!, slope[p]!);
      const lim = Math.sqrt(Math.max(0, v[p]! * v[p]! + 2 * a * ds[p]!));
      if (lim < v[q]!) {
        moved = Math.max(moved, v[q]! - lim);
        v[q] = lim;
      }
    }
    for (let i = 2 * n - 1; i >= 0; i--) {
      const p = i % n;
      const q = (p + 1) % n;
      if (pinned[p]) continue;
      // the segment p..q is braked over on the surface of p (the car brakes before it reaches q)
      const b = brakeAvailable(
        modelAt(p).brake(v[q]!, slope[p]!),
        v[q]!,
        kappa[q]!,
        cornerBudget(aLat * gripAt(p), fear, v[q]!, model.topSpeed),
      );
      const lim = Math.sqrt(v[q]! * v[q]! + 2 * b * ds[p]!);
      if (lim < v[p]!) {
        moved = Math.max(moved, v[p]! - lim);
        v[p] = lim;
      }
    }
    if (moved < 1e-12) break;
  }
  return v;
}

/** Lap time (s) of the profile: the sum of ds / mean speed of each segment. */
export function predictedLapTime(line: RacingLine, profile: Float64Array): number {
  const n = line.n;
  const { ds } = lineSteps(line);
  let t = 0;
  for (let i = 0; i < n; i++) t += ds[i]! / (0.5 * (profile[i]! + profile[(i + 1) % n]!));
  return t;
}
