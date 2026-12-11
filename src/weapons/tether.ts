// Tethers (docs/PLAN-v23-tether-shadow.md, shared system A): the pure maths of a cable between two ends, each a car (local
// attach point) or a fixed world point. FORCES, not Havok constraints: a spring-damper pull along the cable, tension
// only (a slack cable pushes nothing), capped, applied at both ends by the session (race/Tethers.ts) in the per-car step.
// Everything here is DOM-free, deterministic and allocation-free per tick (callers pass scratch objects). The pool, the
// car access and the rays live in race/Tethers.ts; items (Grapple, Chain shot) only ask that system for tethers.
import { TUNING } from "../config/tuning";
import type { SolidObstacle } from "../track/TrackLayout";

/** What a tether is for (items pick the numbers, the look and the audio from it). */
export type TetherKind = "harpoon" | "anchor" | "chain";

/** Why a tether ended. "tension": over breakN; "slip": an end drifted; "los": the cable to an anchor was blocked;
 *  "ttl": timed out; "wreck": a car end was wrecked; "reset": a car end was reset / respawned / teleported; "manual":
 *  released by the item / the player (fire button released, debug, session end); "clothesline": a car drove through an anchor cable (Grapple). */
export type TetherBreakCause = "tension" | "slip" | "los" | "ttl" | "wreck" | "reset" | "manual" | "clothesline";

/** free: an unused pool slot; live: pulls; broken: ended, listed for `snapHoldS` more so the whip can play. */
export type TetherState = "free" | "live" | "broken";

/** One end. `car` >= 0: index into the session's car list and (x, y, z) is the attach point in CAR space (x right, y up from
 *  the root origin, z forward). `car` -1: a fixed world point (x, y, z) (an anchor). */
export interface TetherEnd {
  car: number;
  x: number;
  y: number;
  z: number;
}

/** A pooled tether record. Written by the system only; items read it through `Tethers.get` / `forCar`. */
export interface Tether {
  /** Unique, increasing id of the current use of the slot (-1 while free). */
  id: number;
  state: TetherState;
  /** Set when state is "broken". */
  cause: TetherBreakCause | null;
  kind: TetherKind;
  /** Car index credited for what the cable does (-1 nobody). */
  owner: number;
  a: TetherEnd;
  b: TetherEnd;
  /** Rest length now, metres (a reel shrinks it; STATE: the online snapshot carries it). */
  rest: number;
  /** The rest length is kept within [minLen, maxLen]. */
  minLen: number;
  maxLen: number;
  /** Metres per second the rest length shrinks (a winch / harpoon tow); 0 = fixed. */
  reelSpeed: number;
  /** N per metre of stretch. */
  stiffness: number;
  /** N*s per metre of stretching speed (applied while stretching only). */
  damping: number;
  /** Cap of the pull on each end, N. */
  maxForceN: number;
  /** The UNCAPPED spring force that snaps the cable, N. */
  breakN: number;
  /** Slipping clutch (harpoon / chain): when the spring force would exceed this, the rope pays out (`rest` grows) so the
   *  pull holds at slipN instead of building up to breakN; 0 = no clutch. Below breakN and maxForceN. */
  slipN: number;
  /** An end's slip angle over this cuts the line (degrees); 0 = the rule is off. */
  breakSlipDeg: number;
  /** Lifetime, s (0 = none), and seconds lived. */
  ttl: number;
  age: number;
  /** Seconds the slip rule has held. */
  slipT: number;
  /** Check line of sight every `losEveryTicks` (set for anchored cables). */
  los: boolean;
  // ---- written each tick, read by the visuals / audio
  /** Pull applied last tick (capped), N, and the cable length, m. */
  tension: number;
  length: number;
  /** World positions of both ends at the last step (a snapped cable keeps drawing from here). */
  wa: { x: number; y: number; z: number };
  wb: { x: number; y: number; z: number };
  /** Seconds since it broke. */
  brokenAge: number;
}

export function newTether(): Tether {
  return {
    id: -1,
    state: "free",
    cause: null,
    kind: "harpoon",
    owner: -1,
    a: { car: -1, x: 0, y: 0, z: 0 },
    b: { car: -1, x: 0, y: 0, z: 0 },
    rest: 0,
    minLen: 0,
    maxLen: 0,
    reelSpeed: 0,
    stiffness: 0,
    damping: 0,
    maxForceN: 0,
    breakN: 0,
    slipN: 0,
    breakSlipDeg: 0,
    ttl: 0,
    age: 0,
    slipT: 0,
    los: false,
    tension: 0,
    length: 0,
    wa: { x: 0, y: 0, z: 0 },
    wb: { x: 0, y: 0, z: 0 },
    brokenAge: 0,
  };
}

/** What `evalTether` writes (reuse one). `dx, dy, dz`: unit vector from end a to end b. */
export interface TetherEval {
  dx: number;
  dy: number;
  dz: number;
  /** Cable length now, m. */
  len: number;
  /** Stretching speed (+ = the ends move apart along the cable), m/s. */
  rate: number;
  /** The spring force before the cap, N (>= 0; 0 while slack). The break rule reads this. */
  raw: number;
  /** The pull applied to each end, N (raw, capped): end a is pulled along +d, end b along -d. */
  force: number;
}

export function newTetherEval(): TetherEval {
  return { dx: 0, dy: 0, dz: 1, len: 0, rate: 0, raw: 0, force: 0 };
}

/**
 * Spring-damper force of a cable of rest length `rest` between two moving points, tension only: nothing while the cable
 * is slack (len <= rest), `stiffness * stretch + damping * stretchingSpeed` while it is taut, never negative (the damping
 * cannot push a cable that is being shortened by the cars: a rope does not push). `force` = `raw` capped at `maxForceN`.
 * (ax, ay, az) / (avx, avy, avz): end a's position and velocity, then end b's.
 */
export function evalTether(
  t: Readonly<Pick<Tether, "rest" | "stiffness" | "damping" | "maxForceN">>,
  ax: number,
  ay: number,
  az: number,
  avx: number,
  avy: number,
  avz: number,
  bx: number,
  by: number,
  bz: number,
  bvx: number,
  bvy: number,
  bvz: number,
  out: TetherEval,
): TetherEval {
  const x = bx - ax;
  const y = by - ay;
  const z = bz - az;
  const len = Math.sqrt(x * x + y * y + z * z);
  out.len = len;
  if (len < 1e-6) {
    out.dx = 0;
    out.dy = 0;
    out.dz = 1;
    out.rate = 0;
    out.raw = 0;
    out.force = 0;
    return out;
  }
  const dx = x / len;
  const dy = y / len;
  const dz = z / len;
  out.dx = dx;
  out.dy = dy;
  out.dz = dz;
  const rate = (bvx - avx) * dx + (bvy - avy) * dy + (bvz - avz) * dz;
  out.rate = rate;
  const stretch = len - t.rest;
  if (stretch <= 0) {
    out.raw = 0;
    out.force = 0;
    return out;
  }
  let f = t.stiffness * stretch + t.damping * Math.max(0, rate);
  if (f < 0) f = 0;
  out.raw = f;
  out.force = f > t.maxForceN ? t.maxForceN : f;
  return out;
}

/**
 * The reel (a winch): shrinks the rest length by `reelSpeed * dt` toward `minLen`, but never further below the actual
 * length than the cable can stretch within its force cap (0.9 * min(maxForce, breakN) / stiffness), so a reel faster than
 * the cars can follow holds a steady pull (the cap) instead of stretching the cable to its break. Returns the new rest.
 */
export function reelRest(
  t: Readonly<Pick<Tether, "rest" | "minLen" | "maxLen" | "reelSpeed" | "stiffness" | "maxForceN" | "breakN">>,
  len: number,
  dt: number,
): number {
  if (t.reelSpeed <= 0) return t.rest;
  const maxStretch = (0.9 * Math.min(t.maxForceN, t.breakN)) / Math.max(1, t.stiffness);
  const target = Math.max(t.minLen, t.rest - t.reelSpeed * dt);
  const floor = Math.max(t.minLen, len - maxStretch);
  return Math.min(t.rest, Math.max(target, floor), t.maxLen);
}

/**
 * The slipping clutch: the rest length that holds the pull at `slipN` when the cable is stretched past it. Solves
 * `stiffness * stretch + damping * max(0, rate) = slipN` for the stretch and returns `len - stretch`, never below the
 * current rest (it only pays out), never above `maxLen`, keeping at least a 5 cm stretch. Returns `t.rest` unchanged when slipN is 0 or the pull is below it.
 * `len` / `rate` come from `evalTether`.
 */
const CLUTCH_MIN_STRETCH_M = 0.05;

/** The pull of a clutched cable: `f` (the spring force) held at slipN. */
export function clutchForce(slipN: number, f: number): number {
  return slipN > 0 && f > slipN ? slipN : f;
}

export function clutchRest(
  t: Readonly<Pick<Tether, "rest" | "maxLen" | "stiffness" | "damping" | "slipN">>,
  len: number,
  rate: number,
): number {
  if (t.slipN <= 0) return t.rest;
  const stretch = len - t.rest;
  if (stretch <= 0) return t.rest;
  const f = t.stiffness * stretch + t.damping * Math.max(0, rate);
  if (f <= t.slipN) return t.rest;
  // a minimum stretch keeps the line taut when the damper alone is over slipN (a very fast target): `clutchForce` caps it
  const keep = Math.max(CLUTCH_MIN_STRETCH_M, (t.slipN - t.damping * Math.max(0, rate)) / Math.max(1, t.stiffness));
  return Math.min(t.maxLen, Math.max(t.rest, len - keep));
}

/** Slip angle in degrees of a car end for the slip rule: its |slip| when moving forward faster than `minSpeed`, else 0
 *  (a reversing or slow car is not drifting). `slipRad` = Car.slipAngle, `fwd` / `lat` = forward / lateral speed. */
export function endSlipDeg(slipRad: number, fwd: number, lat: number, minSpeed: number): number {
  if (fwd <= 0 || fwd * fwd + lat * lat < minSpeed * minSpeed) return 0;
  return (Math.abs(slipRad) * 180) / Math.PI;
}

/**
 * The break rules of one live tether for this tick, in order: "tension" (raw spring force over breakN), "slip" (the larger
 * end slip over `breakSlipDeg` for `slipHoldS`, after `slipGraceS` of age), "ttl". Wreck / reset / los are decided by the
 * system (they need cars and rays). Updates `t.slipT`. `slipA` / `slipB` come from `endSlipDeg` (0 for a world end).
 */
export function breakCause(t: Tether, raw: number, slipA: number, slipB: number, dt: number): TetherBreakCause | null {
  const T = TUNING.weapons.tether;
  if (raw > t.breakN) return "tension";
  if (t.breakSlipDeg > 0 && t.age >= T.slipGraceS && Math.max(slipA, slipB) > t.breakSlipDeg) {
    t.slipT += dt;
    if (t.slipT >= T.slipHoldS) return "slip";
  } else t.slipT = 0;
  if (t.ttl > 0 && t.age >= t.ttl) return "ttl";
  return null;
}

/** Catenary-ish sag of a slack cable: a parabola with the cable's excess length, metres at the middle, capped. */
export function sagDepth(len: number, rest: number, maxSag: number): number {
  const slack = rest - len;
  if (slack <= 0 || len < 0.2) return 0;
  return Math.min(maxSag, Math.sqrt((3 * len * slack) / 8));
}

/** Centripetal force a mass needs to hold a circle of radius r at speed v: m v^2 / r (N). */
export function centripetalN(mass: number, speed: number, radius: number): number {
  return radius > 1e-3 ? (mass * speed * speed) / radius : 0;
}

/** Can a cable with this cap hold a circle? `tyreN` = what the tyres add on their own (0 = the cable alone). */
export function swingHolds(mass: number, speed: number, radius: number, capN: number, tyreN = 0): boolean {
  return centripetalN(mass, speed, radius) <= capN + tyreN;
}

// ---------------------------------------------------------------- anchor search

/** A world anchor on an obstacle's surface. */
export interface AnchorHit {
  /** Index into the obstacle list (-1 = none). */
  index: number;
  x: number;
  y: number;
  z: number;
  /** Horizontal distance from the car to the anchor, m. */
  dist: number;
  /** Absolute angle off the car's nose, rad. */
  angle: number;
}

export function newAnchorHit(): AnchorHit {
  return { index: -1, x: 0, y: 0, z: 0, dist: 0, angle: 0 };
}

export interface AnchorSearch {
  /** Furthest / nearest surface distance, m. */
  range: number;
  minRange: number;
  /** Half angle of the search cone around the nose, degrees. */
  coneDeg: number;
  /** Score = distance + angleWeight * (angle / cone): a smaller score wins. */
  angleWeight: number;
  /** Anchor height above the obstacle's base: min(height * 0.6, maxH), at least minH. */
  maxH: number;
  minH: number;
  /** Grapple (v23): +1 prefers a post on the car's right, -1 on its left (the inside of the way it is steering); 0 = no preference. */
  sideSign: number;
  /** Score added to a post on the other side (m). */
  sidePenaltyM: number;
}

export function defaultAnchorSearch(): AnchorSearch {
  const T = TUNING.weapons.tether;
  return {
    range: T.anchorRangeM,
    minRange: T.anchorMinRangeM,
    coneDeg: T.anchorConeDeg,
    angleWeight: T.anchorAngleWeightM,
    maxH: T.anchorHeightM,
    minH: T.anchorMinHeightM,
    sideSign: 0,
    sidePenaltyM: 0,
  };
}

/** The point of an obstacle's footprint nearest to (px, pz), written to `out` (x, z only). Trunks are circles, rocks and
 *  buildings oriented boxes (`radius` across x `halfAlong` along `heading`), logs capsules along `heading`. */
export function nearestSurfacePoint(o: SolidObstacle, px: number, pz: number, out: { x: number; z: number }): void {
  const h = o.heading ?? 0;
  const sh = Math.sin(h);
  const ch = Math.cos(h);
  if (o.length !== undefined) {
    // capsule: the segment of half length (length / 2 - radius) along heading, grown by radius
    const hl = Math.max(0, o.length / 2 - o.radius);
    const ax = sh;
    const az = ch;
    let s = (px - o.x) * ax + (pz - o.z) * az;
    s = Math.max(-hl, Math.min(hl, s));
    const cx = o.x + ax * s;
    const cz = o.z + az * s;
    const dx = px - cx;
    const dz = pz - cz;
    const d = Math.hypot(dx, dz);
    if (d < 1e-6) {
      out.x = cx;
      out.z = cz;
    } else {
      out.x = cx + (dx / d) * o.radius;
      out.z = cz + (dz / d) * o.radius;
    }
    return;
  }
  if (o.halfAlong !== undefined) {
    // box: local x = (cos h, -sin h), local z = (sin h, cos h); a point inside lands on the nearest face
    const rx = px - o.x;
    const rz = pz - o.z;
    const lx = rx * ch - rz * sh;
    const lz = rx * sh + rz * ch;
    let cx = Math.max(-o.radius, Math.min(o.radius, lx));
    let cz = Math.max(-o.halfAlong, Math.min(o.halfAlong, lz));
    if (cx === lx && cz === lz) {
      // inside: push out through the nearest face
      const dxm = o.radius - Math.abs(lx);
      const dzm = o.halfAlong - Math.abs(lz);
      if (dxm < dzm) cx = lx >= 0 ? o.radius : -o.radius;
      else cz = lz >= 0 ? o.halfAlong : -o.halfAlong;
    }
    out.x = o.x + cx * ch + cz * sh;
    out.z = o.z - cx * sh + cz * ch;
    return;
  }
  const dx = px - o.x;
  const dz = pz - o.z;
  const d = Math.hypot(dx, dz);
  if (d < 1e-6) {
    out.x = o.x + o.radius;
    out.z = o.z;
  } else {
    out.x = o.x + (dx / d) * o.radius;
    out.z = o.z + (dz / d) * o.radius;
  }
}

const surf = { x: 0, z: 0 };

/**
 * The best solid obstacle to hook from a car at (px, py, pz) facing (fx, fz) (unit, horizontal): its surface point within
 * [minRange, range] of the car and inside the cone around the nose, scored by distance plus an angle penalty; obstacles on
 * another road level (|base - py| over 5 m) are skipped. `skip` lists obstacle indices already rejected (e.g. no line of
 * sight). Writes `out` and returns true, or false when none qualifies. Allocation free.
 */
export function pickAnchor(
  obstacles: readonly SolidObstacle[],
  px: number,
  py: number,
  pz: number,
  fx: number,
  fz: number,
  s: Readonly<AnchorSearch>,
  skip: ArrayLike<number>,
  skipCount: number,
  out: AnchorHit,
): boolean {
  const coneRad = (s.coneDeg * Math.PI) / 180;
  let best = Infinity;
  out.index = -1;
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i]!;
    // cheap reject on the centre distance (extent: radius plus the long half axis)
    const ext = o.radius + (o.halfAlong ?? 0) + (o.length !== undefined ? o.length / 2 : 0);
    const cdx = o.x - px;
    const cdz = o.z - pz;
    const lim = s.range + ext;
    if (cdx * cdx + cdz * cdz > lim * lim) continue;
    if (Math.abs(o.y - py) > 5) continue;
    let skipped = false;
    for (let k = 0; k < skipCount; k++) if (skip[k] === i) skipped = true;
    if (skipped) continue;
    nearestSurfacePoint(o, px, pz, surf);
    const dx = surf.x - px;
    const dz = surf.z - pz;
    const dist = Math.hypot(dx, dz);
    if (dist < s.minRange || dist > s.range) continue;
    const ang = Math.abs(Math.atan2(fx * dz - fz * dx, fx * dx + fz * dz)); // 0 ahead .. PI behind
    if (ang > coneRad) continue;
    let score = dist + s.angleWeight * (ang / coneRad);
    // signed side: the cross product is negative to the right of the nose (see the angle above)
    if (s.sideSign !== 0 && ang > 0.2 && (fx * dz - fz * dx) * s.sideSign > 0) score += s.sidePenaltyM;
    if (score >= best) continue;
    best = score;
    out.index = i;
    out.x = surf.x;
    out.z = surf.z;
    out.y = o.y + Math.max(s.minH, Math.min(s.maxH, o.height * 0.6));
    out.dist = dist;
    out.angle = ang;
  }
  return out.index >= 0;
}
