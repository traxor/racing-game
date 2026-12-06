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
