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

/** A stretch of road with its own half-width (pinch points, overtaking zones). Same shape as BankSection. */
export interface WidthSection {
  /** Arc length range (from the DSL origin, before `startAt`) where the half-width is at full value. */
  from: number;
  to: number;
  /** Metres to taper in before `from` and out after `to`. Keep ramp >= WIDTH_TAPER * |halfWidth - default|. */
  ramp: number;
  /** Road half-width in the section, metres. */
  halfWidth: number;
}

/** Minimum taper length per metre of half-width change (a 1:6 taper reads as a smooth widening, not a kink). */
export const WIDTH_TAPER = 6;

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
  /** Default road half-width, metres (the map's halfWidth). Required with `widths`. */
  halfWidth?: number;
  /** Sections with their own half-width; sections must not overlap (ramps included). */
  widths?: WidthSection[];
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

/** World pose (x, z, heading in radians, 0 = +Z, + = right) of the path at DSL arc length `s` from the origin. */
export function roadPoseAt(spec: RoadSpec, s: number): { x: number; z: number; heading: number } {
  const p = poseAt(spec, s);
  return { x: p.x, z: p.z, heading: p.h };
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

/** Road half-width at arc length s (from the DSL origin): the default, eased to each section's value. */
export function halfWidthAt(base: number, widths: readonly WidthSection[], s: number, L = Infinity): number {
  let hw = base;
  for (const sec of widths) {
    // the nearest periodic copy of s, so a section near the DSL origin tapers across it
    const ss = Number.isFinite(L) ? s + L * Math.round(((sec.from + sec.to) / 2 - s) / L) : s;
    const up = sec.ramp > 0 ? smooth((ss - (sec.from - sec.ramp)) / sec.ramp) : ss >= sec.from ? 1 : 0;
    const down = sec.ramp > 0 ? 1 - smooth((ss - sec.to) / sec.ramp) : ss <= sec.to ? 1 : 0;
    hw += (sec.halfWidth - base) * up * down;
  }
  return hw;
}

/** Problems with a spec's width sections (overlaps, tapers steeper than WIDTH_TAPER); empty when fine. */
export function widthProblems(spec: RoadSpec): string[] {
  const out: string[] = [];
  const ws = [...(spec.widths ?? [])].sort((a, b) => a.from - b.from);
  if (ws.length && spec.halfWidth === undefined) out.push("widths need RoadSpec.halfWidth");
  const base = spec.halfWidth ?? 0;
  ws.forEach((w, i) => {
    if (w.to < w.from) out.push(`width section ${w.from}..${w.to}: to < from`);
    if (w.ramp < WIDTH_TAPER * Math.abs(w.halfWidth - base) - 1e-9)
      out.push(
        `width section ${w.from}..${w.to}: ramp ${w.ramp} m < ${WIDTH_TAPER} x ${Math.abs(w.halfWidth - base).toFixed(2)} m`,
      );
    const next = ws[i + 1];
    if (next && w.to + w.ramp > next.from - next.ramp)
      out.push(`width sections ${w.from}..${w.to} and ${next.from}..${next.to} overlap`);
  });
  return out;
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
  // width tapers: points at the section edges and every quarter of each ramp, so the spline follows the easing
  const widths = spec.widths ?? [];
  if (widths.length && spec.halfWidth === undefined) throw new Error("roadDsl: widths need RoadSpec.halfWidth");
  for (const w of widths) {
    for (const [a, b] of [
      [w.from - w.ramp, w.from],
      [w.to, w.to + w.ramp],
    ] as const) {
      for (let k = 0; k <= 4; k++) at.push((((a + ((b - a) * k) / 4) % L) + L) % L);
    }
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
      ...(widths.length ? { halfWidth: Math.round(halfWidthAt(spec.halfWidth!, widths, world, L) * 100) / 100 } : {}),
    };
  });
}

/** The DSL arc length (metres from the DSL origin, before `startAt`) of the point on the path nearest to world (x, z),
 *  and that distance. Straights project onto the segment, arcs onto the circle (clamped to the swept angle). */
export function nearestArcInfo(spec: RoadSpec, x: number, z: number): { s: number; dist: number } {
  let p: Pose = { x: spec.x ?? 0, z: spec.z ?? 0, h: (spec.heading ?? 0) * DEG };
  let s0 = 0;
  let best = { s: 0, dist: Infinity };
  const consider = (s: number, px: number, pz: number): void => {
    const d = Math.hypot(x - px, z - pz);
    if (d < best.dist) best = { s, dist: d };
  };
  for (const seg of spec.segments) {
    if ("straight" in seg) {
      const dx = Math.sin(p.h);
      const dz = Math.cos(p.h);
      const t = Math.max(0, Math.min(seg.straight, (x - p.x) * dx + (z - p.z) * dz));
      consider(s0 + t, p.x + dx * t, p.z + dz * t);
      p = { x: p.x + dx * seg.straight, z: p.z + dz * seg.straight, h: p.h };
      s0 += seg.straight;
    } else {
      const sg = Math.sign(seg.turn);
      const r = seg.radius;
      const sweep = Math.abs(seg.turn) * DEG;
      const len = sweep * r;
      const cx = p.x + sg * r * Math.cos(p.h);
      const cz = p.z - sg * r * Math.sin(p.h);
      const at = (d: number): [number, number] => {
        const h2 = p.h + sg * (d / r);
        return [cx - sg * r * Math.cos(h2), cz + sg * r * Math.sin(h2)];
      };
      const vx = x - cx;
      const vz = z - cz;
      if (Math.hypot(vx, vz) > 1e-9) {
        const h2 = Math.atan2(sg * vz, -sg * vx);
        let delta = (sg * (h2 - p.h)) % (2 * Math.PI);
        if (delta < 0) delta += 2 * Math.PI;
        if (delta <= sweep) {
          const [px, pz] = at(delta * r);
          consider(s0 + delta * r, px, pz);
        }
      }
      const [ax, az] = at(0);
      consider(s0, ax, az);
      const [bx, bz] = at(len);
      consider(s0 + len, bx, bz);
      const h2 = p.h + sg * sweep;
      p = { x: bx, z: bz, h: h2 };
      s0 += len;
    }
  }
  return best;
}

/** `nearestArcInfo(...).s`: the arc length of the path point nearest to world (x, z). */
export function nearestArc(spec: RoadSpec, x: number, z: number): number {
  return nearestArcInfo(spec, x, z).s;
}

/** Converts a DSL arc length to a lap distance (metres from the start line, what MapDefinition bridges / items / ramps use). */
export function arcToLap(spec: RoadSpec, s: number): number {
  const L = roadLength(spec.segments);
  return (((s - (spec.startAt ?? 0)) % L) + L) % L;
}

export interface FilletResult {
  /** DSL origin (the midpoint of the leg from point 0 to point 1) and heading in degrees: spread into a RoadSpec. */
  x: number;
  z: number;
  heading: number;
  segments: RoadSegment[];
  startAt?: number;
  /** Radii that did not fit and were shrunk, and similar notes. */
  warnings: string[];
  /** Radius actually used per point (0 = the corner was straight). */
  radii: number[];
  /** Closure of the produced path (closureError): below 1 cm and 1e-6 rad by construction. */
  closure: { dx: number; dz: number; dh: number };
}

/**
 * Rounds the corners of a CLOSED polyline (world x / z, driving order, the last point joins the first) with
 * constant-radius arcs tangent to both legs: straights and arcs for a RoadSpec (`{ x, z, heading, segments }`).
 * `radii`: one radius per point (index = point index), or one for all. A collinear point (no turn) stays straight; every other
 * corner gets its arc, however slight (a tiny arc keeps the closure exact). When the tangent lengths of two neighbouring corners exceed the leg between them, both radii shrink in
 * proportion and a warning is recorded (the legs through the origin are limited to half each, so the origin, the
 * midpoint of leg 0 -> 1, lies on a straight). Heading: 0 = +Z, + = turning right (the DSL's convention).
 */
export function filletPolyline(
  points: readonly (readonly [number, number])[],
  radii: readonly number[] | number,
  opts: { startAt?: number } = {},
): FilletResult {
  const n = points.length;
  if (n < 3) throw new Error("filletPolyline: need at least 3 points");
  const rad = Array.from({ length: n }, (_, i) => (typeof radii === "number" ? radii : (radii[i] ?? 0)));
  const warnings: string[] = [];
  // leg i: point i -> point i + 1
  const legLen: number[] = [];
  const legHead: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % n]!;
    legLen.push(Math.hypot(b[0] - a[0], b[1] - a[1]));
    legHead.push(Math.atan2(b[0] - a[0], b[1] - a[1]));
    if (legLen[i]! < 1e-6) throw new Error(`filletPolyline: points ${i} and ${(i + 1) % n} coincide`);
  }
  const wrap = (a: number): number => ((((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  // corner i joins leg i - 1 and leg i
  const turn: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = wrap(legHead[i]! - legHead[(i + n - 1) % n]!);
    turn.push(Math.abs(t) < 1e-6 ? 0 : t); // any real kink gets its (tiny) arc: dropping it would break the closure
    if (turn[i] === 0) rad[i] = 0;
  }
  const tang = (i: number): number => (turn[i] === 0 ? 0 : rad[i]! * Math.tan(Math.abs(turn[i]!) / 2));
  // each corner shrinks by the tightest ratio of its two legs (tangent lengths before shrinking), so two neighbours
  // sharing a short leg shrink in proportion and the result is symmetric; leg 0 gives each end at most half of it
  const t0s = rad.map((_, i) => tang(i));
  const factor = new Array<number>(n).fill(1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n; // leg i runs from corner i to corner j
    const ti = t0s[i]!;
    const tj = t0s[j]!;
    if (i === 0) {
      const half = legLen[0]! / 2;
      if (ti > half) factor[0] = Math.min(factor[0]!, half / ti);
      if (tj > half) factor[1] = Math.min(factor[1]!, half / tj);
    } else if (ti + tj > legLen[i]!) {
      const k = legLen[i]! / (ti + tj);
      factor[i] = Math.min(factor[i]!, k);
      factor[j] = Math.min(factor[j]!, k);
    }
  }
  for (let i = 0; i < n; i++) {
    if (factor[i]! >= 1) continue;
    warnings.push(
      `corner ${i}: radius ${rad[i]!.toFixed(2)} shrunk to ${(rad[i]! * factor[i]!).toFixed(2)} to fit its legs`,
    );
    rad[i] = rad[i]! * factor[i]!;
  }
  // the shrunk corners can only have loosened the other legs; walk the path from the midpoint of leg 0
  const segments: RoadSegment[] = [];
  const pushStraight = (len: number): void => {
    if (len < 1e-9) return;
    const last = segments[segments.length - 1];
    if (last && "straight" in last) last.straight += len;
    else segments.push({ straight: len });
  };
  const x0 = (points[0]![0] + points[1]![0]) / 2;
  const z0 = (points[0]![1] + points[1]![1]) / 2;
  let carry = legLen[0]! / 2; // length of the current leg still to walk
  for (let k = 1; k <= n; k++) {
    const i = k % n; // corner index: 1, 2, ..., n - 1, 0
    const t = tang(i);
    pushStraight(carry - t);
    if (t > 0) segments.push({ turn: turn[i]! / DEG, radius: rad[i]! });
    const nextLeg = i;
    carry = (k === n ? legLen[0]! / 2 : legLen[nextLeg]!) - t;
  }
  pushStraight(carry);
  const out: FilletResult = {
    x: x0,
    z: z0,
    heading: legHead[0]! / DEG,
    segments,
    warnings,
    radii: rad.map((r, i) => (turn[i] === 0 ? 0 : r)),
    closure: { dx: 0, dz: 0, dh: 0 },
  };
  if (opts.startAt !== undefined) out.startAt = opts.startAt;
  out.closure = closureError(out);
  return out;
}
