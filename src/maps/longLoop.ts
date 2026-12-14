// A procedural closed loop for the long-map technology spike (plan v31 WP7, dev map `long-test`): a polar curve with a few
// harmonics and some Gaussian bumps (the S-bends), hills on top, resampled to control points about `spacing` metres apart.
// Pure and deterministic; the road DSL is for hand-authored maps, this is for a lap of ~15 km.
import type { ControlPoint } from "./types";

export interface LoopSpec {
  /** Mean radius, metres. */
  radius: number;
  /** [relative amplitude, harmonic, phase] added to the radius: r = R * (1 + sum a * sin(k * t + p)). */
  harmonics: [number, number, number][];
  /** [centre angle (rad), width (rad), metres] radial Gaussian bumps: the tighter bends. */
  bumps: [number, number, number][];
  /** Height harmonics [metres, harmonic, phase]: y = base + sum a * sin(k * t + p). */
  hills: [number, number, number][];
  baseHeight: number;
  /** Angle (rad) of control point 0 (the start line). */
  startAngle: number;
  /** Control point spacing, metres. */
  spacing: number;
}

export interface Loop {
  points: ControlPoint[];
  /** Polyline length, metres (a hair under the spline's). */
  length: number;
  /** Arc length (m, from the start) of angle t. */
  arcAt(t: number): number;
}

const TWO_PI = Math.PI * 2;

export function loopRadius(spec: LoopSpec, t: number): number {
  let f = 1;
  for (const [a, k, p] of spec.harmonics) f += a * Math.sin(k * t + p);
  let r = spec.radius * f;
  for (const [c, w, b] of spec.bumps) {
    let d = t - c;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    r += b * Math.exp(-((d / w) ** 2));
  }
  return r;
}

export function loopHeight(spec: LoopSpec, t: number): number {
  let y = spec.baseHeight;
  for (const [a, k, p] of spec.hills) y += a * Math.sin(k * t + p);
  return y;
}

/** The loop as control points at a uniform arc spacing, starting at `startAngle`, driving with increasing angle. */
export function generateLoop(spec: LoopSpec): Loop {
  const fine = 40000;
  const ts = new Float64Array(fine + 1);
  const cum = new Float64Array(fine + 1);
  let px = 0;
  let pz = 0;
  for (let i = 0; i <= fine; i++) {
    const t = spec.startAngle + (i / fine) * TWO_PI;
    const r = loopRadius(spec, t);
    const x = r * Math.cos(t);
    const z = r * Math.sin(t);
    ts[i] = t;
    cum[i] = i === 0 ? 0 : cum[i - 1]! + Math.hypot(x - px, z - pz);
    px = x;
    pz = z;
  }
  const length = cum[fine]!;
  const count = Math.max(8, Math.round(length / spec.spacing));
  const points: ControlPoint[] = [];
  let j = 0;
  for (let n = 0; n < count; n++) {
    const s = (n / count) * length;
    while (j < fine - 1 && cum[j + 1]! <= s) j++;
    const f = (s - cum[j]!) / Math.max(1e-9, cum[j + 1]! - cum[j]!);
    const t = ts[j]! + (ts[j + 1]! - ts[j]!) * f;
    const r = loopRadius(spec, t);
    points.push({ x: r * Math.cos(t), y: loopHeight(spec, t), z: r * Math.sin(t) });
  }
  const arcAt = (t: number): number => {
    const u = (((t - spec.startAngle) % TWO_PI) + TWO_PI) % TWO_PI;
    const i = Math.min(fine - 1, Math.floor((u / TWO_PI) * fine));
    return cum[i]!;
  };
  return { points, length, arcAt };
}
