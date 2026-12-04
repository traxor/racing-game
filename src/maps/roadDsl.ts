// Road DSL: describes a closed centreline as straights and constant-radius arcs (so radii are exact and
// readable), plus an elevation profile and banked sections, and samples it into MapDefinition control
// points. Pure maths, no Babylon. The segments must close on themselves (end where they started, same
// heading); `closureError` reports how well they do.
import type { ControlPoint } from "./types";

export type RoadSegment =
  | { straight: number }
  /** Constant-radius arc: `turn` in degrees, + = right, - = left. */
  | { turn: number; radius: number };

export interface BankSection {
  /** Arc length range (from the DSL origin, before `startAt`) where the bank is at full value. */
  from: number;
  to: number;
  /** Metres to ease in before `from` and out after `to`. */
  ramp: number;
  /** Radians, + lowers the right edge (see ControlPoint.bank). */
  bank: number;
}

export interface RoadSpec {
  /** DSL origin, world metres and heading in degrees (0 = +Z, + = turning right). */
  x?: number;
  z?: number;
  heading?: number;
  segments: RoadSegment[];
  /** Arc length (from the DSL origin) of the start line. */
  startAt?: number;
  /** Road height keyframes [s, y], s from the DSL origin; periodic smooth interpolation. */
  elevation?: [number, number][];
  banks?: BankSection[];
}

const DEG = Math.PI / 180;

interface Pose {
  x: number;
  z: number;
  h: number; // radians
}

export function roadLength(segments: readonly RoadSegment[]): number {
  let L = 0;
  for (const s of segments) L += "straight" in s ? s.straight : Math.abs(s.turn) * DEG * s.radius;
  return L;
}

/** Pose after walking the segments up to arc length `s` from the origin pose. `radius` is the radius of
 *  the segment the point is in (Infinity on a straight). */
function poseAt(spec: RoadSpec, s: number): Pose & { radius: number } {
  let p: Pose = { x: spec.x ?? 0, z: spec.z ?? 0, h: (spec.heading ?? 0) * DEG };
  let left = s;
  for (const seg of spec.segments) {
    const len = "straight" in seg ? seg.straight : Math.abs(seg.turn) * DEG * seg.radius;
    const d = Math.min(left, len);
    if ("straight" in seg) {
      p = { x: p.x + Math.sin(p.h) * d, z: p.z + Math.cos(p.h) * d, h: p.h };
    } else {
      const sg = Math.sign(seg.turn);
      const h2 = p.h + sg * (d / seg.radius);
      const cx = p.x + sg * seg.radius * Math.cos(p.h);
      const cz = p.z - sg * seg.radius * Math.sin(p.h);
      p = { x: cx - sg * seg.radius * Math.cos(h2), z: cz + sg * seg.radius * Math.sin(h2), h: h2 };
    }
    left -= d;
    if (left <= 1e-9) return { ...p, radius: "straight" in seg ? Infinity : seg.radius };
  }
  return { ...p, radius: Infinity };
}

/** Distance and heading error between the end and the start of the path. */
export function closureError(spec: RoadSpec): { dx: number; dz: number; dh: number } {
  const end = poseAt(spec, roadLength(spec.segments));
  const dh = ((((end.h - (spec.heading ?? 0) * DEG) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
  return { dx: end.x - (spec.x ?? 0), dz: end.z - (spec.z ?? 0), dh };
}

const smooth = (t: number): number => {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

/** Periodic Catmull-Rom through keyframes [s, y] (ascending s) over a loop of length L. */
function elevationAt(keys: readonly [number, number][], L: number, s: number): number {
  const n = keys.length;
  s = ((s % L) + L) % L;
  let i = -1;
  for (let k = 0; k < n; k++) if (keys[k]![0] <= s) i = k;
  if (i < 0) {
    i = n - 1;
    s += L;
  }
  const at = (k: number): [number, number] => {
    const kk = ((k % n) + n) % n;
    return [keys[kk]![0] + Math.floor(k / n) * L, keys[kk]![1]];
  };
  const p0 = at(i - 1);
  const p1 = at(i);
  const p2 = at(i + 1);
  const p3 = at(i + 2);
  const h = p2[0] - p1[0];
  const t = (s - p1[0]) / h;
  const m1 = ((p2[1] - p0[1]) / (p2[0] - p0[0])) * h;
  const m2 = ((p3[1] - p1[1]) / (p3[0] - p1[0])) * h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p1[1] + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2[1] + (t3 - t2) * m2;
}

export function bankAt(banks: readonly BankSection[], s: number): number {
  let b = 0;
  for (const sec of banks) {
    const up = smooth((s - (sec.from - sec.ramp)) / sec.ramp);
    const down = 1 - smooth((s - sec.to) / sec.ramp);
    b += sec.bank * up * down;
  }
  return b;
}

/** Samples the road into control points; point 0 is at `startAt`. Points sit exactly on segment
 *  boundaries and every few metres inside arcs (so the spline reproduces the radii). */
export function buildRoad(spec: RoadSpec): ControlPoint[] {
  const L = roadLength(spec.segments);
  const start = (((spec.startAt ?? 0) % L) + L) % L;
  const keys = spec.elevation;
  const banks = spec.banks ?? [];
  // arc lengths of all sample points
  const at: number[] = [];
  let s0 = 0;
  for (const seg of spec.segments) {
    const len = "straight" in seg ? seg.straight : Math.abs(seg.turn) * DEG * seg.radius;
    const maxStep = "straight" in seg ? 20 : Math.max(2.5, Math.min(12, seg.radius * 0.2));
    const n = Math.max(1, Math.ceil(len / maxStep));
    for (let k = 0; k < n; k++) at.push(s0 + (len * k) / n);
    s0 += len;
  }
  at.push(start);
  at.sort((a, b) => a - b);
  const uniq = at.filter((v, i) => i === 0 || v - at[i - 1]! > 0.05);
  const i0 = uniq.findIndex((v) => Math.abs(v - start) <= 0.05);
  const ordered = [...uniq.slice(i0), ...uniq.slice(0, i0)];
  return ordered.map((world) => {
    const p = poseAt(spec, world);
    const y = keys && keys.length >= 2 ? elevationAt(keys, L, world) : 0;
    return {
      x: Math.round(p.x * 100) / 100,
      y: Math.round(y * 100) / 100,
      z: Math.round(p.z * 100) / 100,
      bank: Math.round(bankAt(banks, world) * 1000) / 1000,
    };
  });
}
