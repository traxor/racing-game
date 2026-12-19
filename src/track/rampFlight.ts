// Jump ramp maths (docs/PLAN-v3-maps.md WP3): take-off angle, ballistic flight in the road frame, air box placement,
// landing zones and the analytic ramp top surface. Pure (no Babylon, no DOM): used by Track (heightAt, air boxes),
// Checkpoints (gates out of flight zones), the unit checks, and the AI.
//
// Road-frame approximation: the road under the flight is a straight line through the lip's road point with a
// constant downhill grade (default 0 = flat). Heights are world-vertical, distances along the road from the lip.
import { TUNING } from "../config/tuning";
import type { RampSpec, TrackPlacement } from "../maps/types";
import { resolveCarSpec, suspensionFullLength } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import type { CarSpec } from "../vehicle/CarClass";

/** Gravity magnitude used by every flight here (TUNING.sim.gravity is negative). */
export const RAMP_GRAVITY = Math.abs(TUNING.sim.gravity);
/** A table's landing zone runs at least this far past the end of its down slope, metres. */
export const TABLE_LANDING_MARGIN = 5;
/** How far a ramp's front edge (run-up start, table end) sits below the road, metres: no step for the wheels. */
export const RAMP_EDGE_SINK = 0.03;
/** How far the ramp solid reaches below the road (no gap on a slightly curved road), metres. */
export const RAMP_BASE_SINK = 0.12;
/** Landing zones and flight zones are sized for this multiple of the design speed (unit checks, checkpoints). */
export const RAMP_FAST_FACTOR = 1.3;
/** Flight zones run this much further than the point-mass landing: a real car leaves the lip with a little extra
 *  lift from the suspension and lands about 8-10% further (scripts/probes/rampLaunch.ts). */
export const RAMP_ZONE_STRETCH = 1.15;

export interface RampFlight {
  /** Horizontal launch speed component and vertical one (world), m/s. */
  vx: number;
  vy: number;
  /** Along-road distance from the take-off point to the apex (0 when launched downward), metres. */
  apexDistance: number;
  /** Apex height above the take-off point (world vertical), metres. */
  apexRise: number;
  /** Seconds from take-off to the apex. */
  apexTime: number;
  /** Along-road distance from the take-off point to where the trajectory meets the road (see `drop`). */
  landingDistance: number;
  /** Seconds from take-off to the landing. */
  landingTime: number;
}

export interface FlightOptions {
  /** Take-off point height above the road surface under it (the lip height for wheels), metres. Default 0. */
  drop?: number;
  /** Downhill grade of the road over the flight, dy/dx (> 0 = downhill, < 0 = uphill). Default 0. */
  downGrade?: number;
  /** Gravity magnitude, m/s^2. Default RAMP_GRAVITY. */
  g?: number;
}

/** Take-off angle of a ramp relative to the road, radians: atan(height / length). */
export function rampAngle(spec: Pick<RampSpec, "height" | "length">): number {
  return Math.atan2(spec.height, spec.length);
}

/** Along-road length of a horizontal span over a road with grade `grade`. */
const alongOf = (horizontal: number, grade: number): number => horizontal * Math.sqrt(1 + grade * grade);

/**
 * Ballistic flight of a point leaving the ramp at `speed` (m/s), `angle` above the road (radians). The road falls
 * `downGrade` per metre ahead, so the launch is `angle - atan(downGrade)` above the horizontal; the landing is where
 * the parabola meets the road line `drop` metres below the take-off point.
 */
export function rampFlight(speed: number, angle: number, opts: FlightOptions = {}): RampFlight {
  const g = opts.g ?? RAMP_GRAVITY;
  const grade = opts.downGrade ?? 0;
  const drop = Math.max(0, opts.drop ?? 0);
  const phi = angle - Math.atan(grade);
  const vx = speed * Math.cos(phi);
  const vy = speed * Math.sin(phi);
  const apexTime = Math.max(0, vy / g);
  const apexX = vx * apexTime;
  const apexRise = vy > 0 ? (vy * vy) / (2 * g) : 0;
  // y(t) = vy t - g t^2 / 2 meets the road -drop - grade * vx t:  g/2 t^2 - (vy + grade vx) t - drop = 0
  const b = vy + grade * vx;
  const disc = b * b + 2 * g * drop;
  const landingTime = vx > 0 || b > 0 || drop > 0 ? (b + Math.sqrt(Math.max(0, disc))) / g : 0;
  return {
    vx,
    vy,
    apexDistance: alongOf(apexX, grade),
    apexRise,
    apexTime,
    landingDistance: alongOf(vx * landingTime, grade),
    landingTime,
  };
}

// ------------------------------------------------------------------ cars

/** Root height of a car class at rest on flat ground (mirrors restHeightOf in src/vehicle/restPose.ts; the unit
 *  suite checks they agree). */
export function carRestHeight(spec: CarSpec): number {
  const staticCompression = (spec.mass * RAMP_GRAVITY) / 4 / spec.springStiffness;
  return -spec.anchorY + suspensionFullLength(spec) - staticCompression + spec.wheelRadius;
}

/** Height of a class's chassis collision box centre above the road at rest. */
export function carCentreHeight(spec: CarSpec): number {
  return carRestHeight(spec) + spec.chassisCenterY;
}

/** The classes the air boxes were placed for. Pinned (v37): new classes must not move every map's air boxes, flight
 *  zones and the gates shifted out of them. */
const AIR_BOX_CLASSES: readonly CarClassId[] = ["striker", "bulwark", "wasp", "lance"];

/** Mean chassis centre height over the reference classes: the air box aims at it. */
export function meanCarCentreHeight(): number {
  let s = 0;
  for (const id of AIR_BOX_CLASSES) s += carCentreHeight(resolveCarSpec(id));
  return s / AIR_BOX_CLASSES.length;
}

// ------------------------------------------------------------------ air boxes

/** Cube centre above an item box's placement point (PickupBox: hover height + half the cube). */
export function boxCentreLift(): number {
  return TUNING.pickup.hoverHeight + TUNING.pickup.size * 0.5;
}

/** Air box trigger half extents (PickupBox): half its height, half its length along the road. */
export function airTriggerHalf(): { halfHeight: number; halfLength: number } {
  return { halfHeight: TUNING.ramps.airTriggerHeight / 2, halfLength: (TUNING.pickup.size * 1.6) / 2 };
}

export interface AirBoxOptions {
  /** Take-off speed the box is placed for, m/s. Default TUNING.ramps.designSpeed. */
  speed?: number;
  /** Chassis centre height above the ramp surface. Default meanCarCentreHeight(). */
  centreHeight?: number;
  /** Downhill grade of the road over the flight (FlightOptions.downGrade). Default 0. */
  downGrade?: number;
  g?: number;
}

/** Chassis centre of a car at take-off from the lip: along-road offset (behind the lip) and height above the lip's
 *  road point. The centre sits `centreHeight` above the ramp surface along the ramp normal. */
function launchCentre(spec: RampSpec, centreHeight: number): { x: number; y: number } {
  const th = rampAngle(spec);
  return { x: -centreHeight * Math.sin(th), y: spec.height + centreHeight * Math.cos(th) };
}

/** Where the air box of a ramp goes: at the apex of the chassis centre's flight at the design speed (distance along
 *  the lap and lateral = the ramp's), `height` above the road so the cube centre is on that apex, but at least
 *  TUNING.ramps.airBoxMinHeight (the trigger then clears a car driving on the road under it). Tables hop from the end
 *  of their run-up like a kicker. */
export function airBoxPlacement(spec: RampSpec, opts: AirBoxOptions = {}): TrackPlacement & { height: number } {
  const speed = opts.speed ?? TUNING.ramps.designSpeed;
  const grade = opts.downGrade ?? 0;
  const c = launchCentre(spec, opts.centreHeight ?? meanCarCentreHeight());
  const f = rampFlight(speed, rampAngle(spec), { downGrade: grade, g: opts.g });
  const apexX = c.x + f.vx * f.apexTime; // horizontal from the lip
  const apexY = c.y + f.apexRise; // above the lip's road point
  const roadAtApex = -grade * apexX;
  const height = Math.max(TUNING.ramps.airBoxMinHeight, apexY - roadAtApex - boxCentreLift());
  return { distance: spec.distance + alongOf(apexX, grade), lateral: spec.lateral, height };
}

export interface BoxWindow {
  /** Along-road distance of the box centre from the lip, metres. */
  distance: number;
  /** Box (trigger) centre height above the lip's road point, metres. */
  centreHeight: number;
}

/**
 * Take-off speeds whose chassis box passes through an air box trigger: [vmin, vmax] around `around` (default
 * the design speed), or null if that speed misses. The chassis box (half height / half length `car`) overlaps the
 * trigger (half extents `trigger`) while the car is still in the air (its centre above `centreHeight` over the
 * road). Scans 0.05 m/s steps up to `vMax` (vmax = vMax means "no upper limit found").
 */
export function airBoxSpeedBand(
  spec: RampSpec,
  box: BoxWindow,
  trigger: { halfHeight: number; halfLength: number },
  car: { centreHeight: number; halfHeight: number; halfLength: number },
  opts: { downGrade?: number; g?: number; around?: number; vMax?: number } = {},
): [number, number] | null {
  const grade = opts.downGrade ?? 0;
  const g = opts.g ?? RAMP_GRAVITY;
  const vMax = opts.vMax ?? 80;
  const th = rampAngle(spec);
  const c = launchCentre(spec, car.centreHeight);
  const xb = box.distance / Math.sqrt(1 + grade * grade);
  const hits = (v: number): boolean => {
    const phi = th - Math.atan(grade);
    const vx = v * Math.cos(phi);
    const vy = v * Math.sin(phi);
    const x0 = xb - trigger.halfLength - car.halfLength;
    const x1 = xb + trigger.halfLength + car.halfLength;
    for (let k = 0; k <= 40; k++) {
      const x = x0 + ((x1 - x0) * k) / 40;
      const t = (x - c.x) / vx;
      if (t < 0) continue;
      const y = c.y + vy * t - 0.5 * g * t * t;
      if (y < -grade * x + car.centreHeight) return false; // landed before reaching this point
      if (Math.abs(y - box.centreHeight) <= trigger.halfHeight + car.halfHeight) return true;
    }
    return false;
  };
  const step = 0.05;
  const v0 = opts.around ?? TUNING.ramps.designSpeed;
  if (!hits(v0)) return null;
  let lo = v0;
  while (lo - step > 0.5 && hits(lo - step)) lo -= step;
  let hi = v0;
  while (hi + step <= vMax && hits(hi + step)) hi += step;
  return [lo, hi];
}

// ------------------------------------------------------------------ zones

/** Along-road extent of a ramp's solid relative to its lip: [start of the run-up, end] (kicker end = lip). */
export function rampExtent(spec: RampSpec): [number, number] {
  const L = spec.length;
  return spec.kind === "table" ? [-L, (spec.top ?? TUNING.ramps.tableTop) + L] : [-L, 0];
}

/** Arc distances [lip, landing end] of a ramp at take-off `speed`: a kicker lands where the wheels (leaving the lip
 *  `height` above the road) meet the road; a table at least TABLE_LANDING_MARGIN past its down slope. */
export function landingZone(
  spec: RampSpec,
  speed = TUNING.ramps.designSpeed,
  opts: { downGrade?: number; g?: number } = {},
): [number, number] {
  const f = rampFlight(speed, rampAngle(spec), { drop: spec.height, downGrade: opts.downGrade, g: opts.g });
  let to = f.landingDistance;
  if (spec.kind === "table") to = Math.max(to, rampExtent(spec)[1] + TABLE_LANDING_MARGIN);
  return [spec.distance, spec.distance + to];
}

/** Arc distances [start of the run-up, landing end at RAMP_FAST_FACTOR x design speed, stretched by
 *  RAMP_ZONE_STRETCH]: no checkpoint gate, pad, item box or other ramp belongs in here. Not wrapped into the lap. */
export function rampFlightZone(spec: RampSpec, opts: { downGrade?: number } = {}): [number, number] {
  const [, to] = landingZone(spec, TUNING.ramps.designSpeed * RAMP_FAST_FACTOR, opts);
  return [spec.distance + rampExtent(spec)[0], spec.distance + (to - spec.distance) * RAMP_ZONE_STRETCH];
}

// ------------------------------------------------------------------ surface

/** Ramp top height above its base plane at `a` metres along the road from the lip (null outside the ramp). The
 *  front edge starts RAMP_EDGE_SINK below the road; a kicker rises to `height` at the lip (a = 0); a table stays at
 *  `height` for `top` metres, then falls back over `length` metres. */
export function rampProfile(spec: RampSpec, a: number): number | null {
  const [a0, a1] = rampExtent(spec);
  if (a < a0 || a > a1) return null;
  const L = spec.length;
  const H = spec.height;
  const e = RAMP_EDGE_SINK;
  if (a <= 0) return -e + ((H + e) * (a + L)) / L;
  const T = spec.top ?? TUNING.ramps.tableTop;
  if (a <= T) return H;
  return H - ((H + e) * (a - T)) / L;
}

/** The ramp's rigid frame: the lip centre on the road surface and the road frame there (unit tangent, banked right
 *  and up vectors). Ramp-local (a along, l right, h up) maps to world as lip + a t + l r + h u. */
export interface RampFrame {
  spec: RampSpec;
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  /** Downhill grade of the road at the lip (> 0 = downhill). */
  downGrade: number;
}

/** The subset of a TrackSpline Frame the ramp frame needs (centreline point and vectors). */
export interface RoadFrameLike {
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
}

/** Ramp frame from the road frame at the lip distance (`f` = spline.frame(spec.distance)). */
export function rampFrameOf(spec: RampSpec, f: RoadFrameLike): RampFrame {
  const l = spec.lateral;
  return {
    spec,
    x: f.x + f.rx * l,
    y: f.y + f.ry * l,
    z: f.z + f.rz * l,
    tx: f.tx,
    ty: f.ty,
    tz: f.tz,
    rx: f.rx,
    ry: f.ry,
    rz: f.rz,
    ux: f.ux,
    uy: f.uy,
    uz: f.uz,
    downGrade: -f.ty / Math.max(1e-6, Math.hypot(f.tx, f.tz)),
  };
}

/** World point of ramp-local (a, l, h). */
export function rampLocalToWorld(fr: RampFrame, a: number, l: number, h: number): [number, number, number] {
  return [
    fr.x + fr.tx * a + fr.rx * l + fr.ux * h,
    fr.y + fr.ty * a + fr.ry * l + fr.uy * h,
    fr.z + fr.tz * a + fr.rz * l + fr.uz * h,
  ];
}

/** World height of the ramp top above (x, z), or null when (x, z) is outside the ramp's footprint. Solves the
 *  horizontal position for (a, l) with h on the profile (a few fixed-point steps: the frame is nearly level). */
export function rampTopHeight(fr: RampFrame, x: number, z: number): number | null {
  const spec = fr.spec;
  const [a0, a1] = rampExtent(spec);
  // quick reject: horizontal distance from the lip beyond the ramp's reach
  const dx = x - fr.x;
  const dz = z - fr.z;
  const reach = Math.max(-a0, a1) + spec.width / 2 + 1;
  if (dx * dx + dz * dz > reach * reach) return null;
  // 2x2 solve of [tx rx; tz rz] [a l]^T = (dx, dz) - h (ux, uz)
  const det = fr.tx * fr.rz - fr.rx * fr.tz;
  if (Math.abs(det) < 1e-9) return null;
  let h = 0;
  let a = 0;
  let l = 0;
  for (let it = 0; it < 4; it++) {
    const px = dx - h * fr.ux;
    const pz = dz - h * fr.uz;
    a = (px * fr.rz - fr.rx * pz) / det;
    l = (fr.tx * pz - px * fr.tz) / det;
    const p = rampProfile(spec, Math.min(a1, Math.max(a0, a)));
    h = p ?? 0;
  }
  if (a < a0 || a > a1 || Math.abs(l) > spec.width / 2) return null;
  return fr.y + fr.ty * a + fr.ry * l + fr.uy * h;
}

// ------------------------------------------------------------------ drawbridge gaps

/** A drawbridge leaf's deck gap (RampSpec.gap): over lap distances [from, to) the road has no deck on `side` of the
 *  lateral `inner` (the leaf's inner edge) out to the road edge on that side. */
export interface RampGap {
  /** The gap's side of the road: the sign of the ramp's lateral (+1 = right; a centred ramp counts as right). */
  side: -1 | 1;
  /** Lateral of the gap's inner edge (the leaf's inner edge, m from the centreline, + = right). */
  inner: number;
  /** Lap distances of the lip and of the far end of the gap (`to` = from + gap, may exceed the lap length). */
  from: number;
  to: number;
  /** A mandatory jump's chasm (track/jumps.ts): the whole road width has no deck (side / inner are not used). */
  full?: boolean;
  /** With `full`: lap distances [from, to] along which the road edges always get barriers, so no car drives round the chasm. */
  guard?: [number, number];
}

/** The deck gap of a ramp, or null (no `gap`, or not a kicker). */
export function rampGap(spec: RampSpec): RampGap | null {
  const gap = spec.gap ?? 0;
  if (spec.kind !== "kicker" || !(gap > 0)) return null;
  const side: -1 | 1 = spec.lateral < 0 ? -1 : 1;
  return { side, inner: spec.lateral - (side * spec.width) / 2, from: spec.distance, to: spec.distance + gap };
}

/** True when lap distance `d` lies in [g.from, g.to) (wrapped into a lap of `length` metres). Allocation-free. */
export function inGapAlong(g: RampGap, d: number, length: number): boolean {
  const a = (((d - g.from) % length) + length) % length;
  return a < g.to - g.from;
}

/** True when the road point at lap distance `d`, lateral `lateral` lies inside the gap (beyond the inner edge on the
 *  gap's side; the road edge bounds it anyway). Allocation-free. */
export function inRampGap(g: RampGap, d: number, lateral: number, length: number): boolean {
  if (g.full) return inGapAlong(g, d, length);
  return lateral * g.side > g.inner * g.side && inGapAlong(g, d, length);
}
