// Per-class speed profile along the racing line, as precomputed data: corner limit, a forward pass with the car's real
// acceleration (engine, drag, rolling resistance, the speed limiter, slope) and a backward pass with its braking (with a
// friction-circle reduction in corners), both round the closed loop. The longitudinal model mirrors
// vehicle/RaycastVehicle.ts: drive = min(engineForce, drag + roll + mass * limiterGain * (limit - v)), the net force is
// drive - drag - roll, brakes are brakeForce, gravity acts along the slope.
import { TUNING } from "../config/tuning";
import type { CarSpec } from "../vehicle/CarClass";
import { wetBlend } from "../vehicle/wetGrip";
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
export function longitudinalModel(spec: CarSpec, ice = false, wet = 0): LongitudinalModel {
  const m = spec.mass;
  const topSpeed = spec.maxSpeedKmh / 3.6;
  const tr = ice ? spec.ice.tractionFactor : wetBlend(spec.wet.tractionFactor, wet);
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

/** Step (m/s^2) of the cornering-budget grid the cached profiles are computed on (about 2% of a class's grip). */
export const GRIP_BAND = 1;
/** Step of the high-speed fear grid. */
export const FEAR_BAND = 0.1;
const FEAR_LEVELS = Math.round(1 / FEAR_BAND) + 2;

const round2 = (x: number): number => Math.round(x * 100) / 100;

/** One number naming a profile request (aLat and fear rounded to 0.01): equal keys give the same profile. */
export const profileKey = (aLat: number, fear: number, drift = 0, rampsOff = 0): number =>
  Math.round(aLat * 100) * 128 + Math.round(Math.min(1, Math.max(0, fear)) * 100) + drift * 1e9 + rampsOff * 1e13;

/**
 * A raised cornering budget inside the drift zones (ai/DriftPlan): `gain` x the budget at the waypoints where `mask` is 1.
 * `level` names the request for the caches (the plan numbers its distinct budgets, `DriftPlan.makeZoneSet`); no budget is
 * `undefined`, and then every profile is the one a bot without drift gets, bit for bit.
 */
export interface DriftBudget {
  /** Per waypoint cornering budget multiplier (>= 1). */
  readonly gains: Float64Array;
  readonly level: number;
}

interface ClassProfiles {
  curve: number;
  onset: number;
  /** Grid profiles by gridIndex * FEAR_LEVELS + fearIndex (a number, no string key). Bounded by the grid. */
  readonly grid: Map<number, Float64Array>;
}

// keyed by the resolved spec object: one cached instance per (class, assist), so an assisted car never reads the plain
// class's profiles
const profiles = new WeakMap<RacingLine, Map<CarSpec, ClassProfiles>>();

function classProfiles(line: RacingLine, spec: CarSpec): ClassProfiles {
  let perLine = profiles.get(line);
  if (!perLine) {
    perLine = new Map<CarSpec, ClassProfiles>();
    profiles.set(line, perLine);
  }
  let cp = perLine.get(spec);
  const C = TUNING.ai.control;
  if (!cp || cp.curve !== C.fearCurve || cp.onset !== C.fearOnset) {
    cp = { curve: C.fearCurve, onset: C.fearOnset, grid: new Map() };
    perLine.set(spec, cp);
  }
  return cp;
}

/** The profile at grid point (i, j): grip i * GRIP_BAND, fear j * FEAR_BAND, computed on first use (or primed at load). */
function gridProfile(
  line: RacingLine,
  spec: CarSpec,
  cp: ClassProfiles,
  i: number,
  j: number,
  drift?: DriftBudget,
  rampsOff = 0,
): Float64Array {
  const key = i * FEAR_LEVELS + j + (drift ? drift.level * 1e6 : 0) + rampsOff * 1e10;
  let prof = cp.grid.get(key);
  if (!prof) {
    prof = computeSpeedProfile(line, spec, i * GRIP_BAND, j * FEAR_BAND, drift, rampsOff);
    cp.grid.set(key, prof);
  }
  return prof;
}

/**
 * The grid points a request for cornering budgets `aLo..aHi` and `fear` reads: computes (and caches) them now. Loading
 * calls this for every bot so the first ticks find them (ai/prime.ts); yields after each profile.
 */
export function* primeProfileGrid(
  line: RacingLine,
  spec: CarSpec,
  aLo: number,
  aHi: number,
  fear: number,
  drift?: DriftBudget,
  rampsOff = 0,
): Generator<undefined> {
  const cp = classProfiles(line, spec);
  const i0 = Math.floor(round2(aLo) / GRIP_BAND);
  const i1 = Math.ceil(round2(aHi) / GRIP_BAND);
  const f = round2(Math.min(1, Math.max(0, fear))) / FEAR_BAND;
  const j0 = Math.floor(f);
  const j1 = Math.ceil(f);
  for (let i = i1; i >= i0; i--) {
    for (let j = j0; j <= j1; j++) {
      gridProfile(line, spec, cp, i, j, drift, rampsOff);
      yield;
    }
  }
}

/** A bot's own blended profile (see speedProfile): reused while the request is unchanged. */
export class ProfileSlot {
  line: RacingLine | null = null;
  spec: CarSpec | null = null;
  key = -1;
  data: Float64Array | null = null;
}

/**
 * Target speed (m/s) at each waypoint of the line for a car of `spec` that corners at `aLat` m/s^2 (already scaled by
 * skill) and loses `fear` of it at top speed (see cornerBudget), both rounded to 0.01. Only the profiles on a coarse grid
 * (`GRIP_BAND` x `FEAR_BAND`) are ever computed, one per (line, class, grid point), cached and bounded by the grid;
 * the request is the bilinear blend of the (up to four) surrounding ones, so bots keep their own small grip and fear
 * differences (the smooth profile varies by well under 0.1% over a band). On a grid point it is the profile itself.
 * With a `slot` the blend is written into the slot's array and reused until the request changes (no allocation per
 * tick); without one a fresh array is returned (the callers that cache the result).
 */
export function speedProfile(
  line: RacingLine,
  spec: CarSpec,
  aLat: number,
  fear = 0,
  slot?: ProfileSlot,
  drift?: DriftBudget,
  rampsOff = 0,
): Float64Array {
  const a = round2(aLat);
  const f = round2(Math.min(1, Math.max(0, fear)));
  const key = profileKey(a, f, drift ? drift.level : 0, rampsOff);
  if (slot && slot.data && slot.key === key && slot.line === line && slot.spec === spec) return slot.data;
  const cp = classProfiles(line, spec);
  const x = a / GRIP_BAND;
  const y = f / FEAR_BAND;
  const i = Math.floor(x);
  const j = Math.floor(y);
  const t = x - i;
  const u = y - j;
  const p00 = gridProfile(line, spec, cp, i, j, drift, rampsOff);
  let out: Float64Array;
  if (t === 0 && u === 0) {
    if (!slot) return p00;
    out = slot.data && slot.data.length === p00.length ? slot.data : new Float64Array(p00.length);
    out.set(p00);
  } else {
    const n = p00.length;
    out = slot?.data && slot.data.length === n ? slot.data : new Float64Array(n);
    const p10 = t > 0 ? gridProfile(line, spec, cp, i + 1, j, drift, rampsOff) : p00;
    const p01 = u > 0 ? gridProfile(line, spec, cp, i, j + 1, drift, rampsOff) : p00;
    const p11 = t > 0 && u > 0 ? gridProfile(line, spec, cp, i + 1, j + 1, drift, rampsOff) : p00;
    for (let k = 0; k < n; k++) {
      const lo = p00[k]! + t * (p10[k]! - p00[k]!);
      const hi = p01[k]! + t * (p11[k]! - p01[k]!);
      out[k] = lo + u * (hi - lo);
    }
  }
  if (slot) {
    slot.line = line;
    slot.spec = spec;
    slot.key = key;
    slot.data = out;
  }
  return out;
}

/**
 * Waypoints of the jump ramps the line goes over (ai/Ramps side 0): from `approachM` before the run-up to the end of the
 * landing zone. Inside, the profile is one constant speed (no braking into the lip, none in the air) of at least
 * `lineMinSpeed` x the design speed, and the landing zone counts as straight. Empty on maps whose line passes every ramp.
 */
export function rampZones(line: RacingLine, rampsOff = 0): { from: number; to: number; floor: number }[] {
  const out: { from: number; to: number; floor: number }[] = [];
  for (const r of line.ramps ?? []) {
    if (r.side !== 0) continue;
    // a conditional jump that is off (`rampsOff` bit set) has no floor (docs/AI.md, race/Jumps.ts): and when its kicker is gone with it
    // (`whileJump`: the bridge is a flat deck) there is no zone at all, the road is plain road
    const off = r.condBit >= 0 && ((rampsOff >> r.condBit) & 1) === 1;
    if (off && r.absent) continue;
    out.push({ from: r.zoneFrom, to: r.zoneTo, floor: off ? 0 : r.jumpFloor });
  }
  return out;
}

const inZone = (i: number, z: { from: number; to: number }): boolean =>
  z.from <= z.to ? i >= z.from && i <= z.to : i >= z.from || i <= z.to;

export function computeSpeedProfile(
  line: RacingLine,
  spec: CarSpec,
  aLat: number,
  fear = 0,
  drift?: DriftBudget,
  rampsOff = 0,
): Float64Array {
  const n = line.n;
  const model = longitudinalModel(spec, false, line.wet);
  const zones = rampZones(line, rampsOff);
  const pinned = new Uint8Array(n);
  let kappa: Float64Array = line.kappa;
  if (zones.length > 0) {
    kappa = new Float64Array(line.kappa);
    for (const z of zones) for (let i = 0; i < n; i++) if (inZone(i, z)) kappa[i] = 0;
  }
  const ice: IceCtx | null = line.hasIce
    ? { mask: line.ice, model: longitudinalModel(spec, true), grip: iceGripScale(spec) }
    : null;
  const wet = wetCtx(line, spec, fear);
  const v = profilePasses(line, model, kappa, aLat, fear, pinned, null, ice, drift, wet);
  if (zones.length === 0) return v;
  // pin each zone to one speed: what the free profile reaches there, within [lineMinSpeed, lineMaxSpeed] x design
  const R = TUNING.ai.ramps;
  const target = new Float64Array(n);
  for (const z of zones) {
    let lo = Infinity;
    for (let i = 0; i < n; i++) if (inZone(i, z)) lo = Math.min(lo, v[i]!);
    const d = TUNING.ramps.designSpeed;
    // a mandatory jump (v31): its design speed is a FLOOR at the lip (the zone is flown at least that fast, up to 1.3x it)
    const t =
      z.floor > 0
        ? Math.min(model.topSpeed, Math.max(z.floor, Math.min(z.floor * R.jumpMaxFactor, lo)))
        : Math.min(model.topSpeed, Math.max(R.lineMinSpeed * d, Math.min(R.lineMaxSpeed * d, lo)));
    for (let i = 0; i < n; i++)
      if (inZone(i, z)) {
        pinned[i] = 1;
        target[i] = t;
      }
  }
  return profilePasses(line, model, kappa, aLat, fear, pinned, target, ice, drift, wet);
}

/** Rain (v31 WP5): the wet grip scale of the whole line, and the puddle waypoints with their speed cap and grip. */
interface WetCtx {
  readonly grip: number;
  readonly puddleGrip: number;
  readonly puddle: Uint8Array | null;
  /** m/s: the top speed through a puddle (just under the class's aquaplane onset, less for a fearful bot). */
  readonly cap: number;
}

function wetCtx(line: RacingLine, spec: CarSpec, fear: number): WetCtx | null {
  if (line.wet <= 0 && !line.hasPuddle) return null;
  const A = TUNING.ai.rain;
  const kmh = Math.max(A.minKmh, spec.wet.aquaplaneKmh - A.marginKmh - A.fearMarginKmh * Math.min(1, Math.max(0, fear)));
  return {
    grip: wetBlend(spec.wet.gripFactor, line.wet),
    puddleGrip: spec.wet.puddleGripFactor,
    puddle: line.hasPuddle ? line.puddle : null,
    cap: kmh / 3.6,
  };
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
  drift?: DriftBudget,
  wet: WetCtx | null = null,
): Float64Array {
  const n = line.n;
  const { ds, slope } = lineSteps(line);
  const v = new Float64Array(n);
  // on the ice lane the cornering budget and the brakes/drive are the class's ice versions
  const gripAt = (i: number): number =>
    (ice && ice.mask[i] ? ice.grip : wet ? (wet.puddle && wet.puddle[i] ? wet.puddleGrip : wet.grip) : 1) *
    (drift ? drift.gains[i]! : 1);
  const modelAt = (i: number): LongitudinalModel => (ice && ice.mask[i] ? ice.model : model);
  for (let i = 0; i < n; i++) {
    v[i] = target && pinned[i] ? target[i]! : cornerSpeed(Math.abs(kappa[i]!), aLat * gripAt(i), fear, model.topSpeed);
    if (wet?.puddle && wet.puddle[i] && !pinned[i]) v[i] = Math.min(v[i]!, wet.cap); // the backward pass brakes for it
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
