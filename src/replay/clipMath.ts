// Sampling a clip at a source time (v38): positions are Catmull-Rom splines through the four surrounding frames (no stored
// velocity), rotations a slerp; a pose jump over TELEPORT_DISTANCE (a respawn) is never blended. Pure, allocation-free
// (writes into `out`). Also the playback time warp.
import { TELEPORT_DISTANCE } from "../net/Interpolator";
import { CAR_FLOATS, CF, PF, PROJ_FLOATS } from "./frameRing";
import type { ClipCar, ReplayClip } from "./clip";

export interface CarPose {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  steer: number;
  spin: number;
  speed: number;
  flags: number;
  /** False when the car is not in the clip at this time. */
  present: boolean;
}
export const newCarPose = (): CarPose => ({
  x: 0,
  y: 0,
  z: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  steer: 0,
  spin: 0,
  speed: 0,
  flags: 0,
  present: false,
});

/** Index of the last clip frame at or before t (clamped to 0 .. frames-2 so a segment always exists). */
export function segmentAt(clip: Pick<ReplayClip, "times" | "frames">, t: number): number {
  let lo = 0;
  let hi = clip.frames - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (clip.times[mid]! <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return Math.min(ans, Math.max(0, clip.frames - 2));
}

function spline(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

/** Pose of `c` at source time t. Writes `out`. */
export function sampleCar(clip: ReplayClip, c: ClipCar, t: number, out: CarPose): CarPose {
  const n = clip.frames;
  if (n === 0) {
    out.present = false;
    return out;
  }
  const i1 = segmentAt(clip, t);
  const i2 = Math.min(n - 1, i1 + 1);
  if (!c.present[i1] && !c.present[i2]) {
    out.present = false;
    return out;
  }
  const a = c.present[i1] ? i1 : i2;
  const b = c.present[i2] ? i2 : i1;
  const span = clip.times[i2]! - clip.times[i1]!;
  const u = span > 1e-9 ? Math.min(1, Math.max(0, (t - clip.times[i1]!) / span)) : 0;
  const d = c.data;
  const oa = a * CAR_FLOATS;
  const ob = b * CAR_FLOATS;
  out.present = true;
  const jump =
    Math.hypot(d[ob + CF.px]! - d[oa + CF.px]!, d[ob + CF.py]! - d[oa + CF.py]!, d[ob + CF.pz]! - d[oa + CF.pz]!) >
    TELEPORT_DISTANCE;
  if (jump) {
    const o = u < 0.5 ? oa : ob; // not blended: the nearer frame
    out.x = d[o + CF.px]!;
    out.y = d[o + CF.py]!;
    out.z = d[o + CF.pz]!;
    out.qx = d[o + CF.qx]!;
    out.qy = d[o + CF.qy]!;
    out.qz = d[o + CF.qz]!;
    out.qw = d[o + CF.qw]!;
  } else {
    const i0 = Math.max(0, a - 1);
    const i3 = Math.min(n - 1, b + 1);
    const o0 = c.present[i0] ? i0 * CAR_FLOATS : oa;
    const o3 = c.present[i3] ? i3 * CAR_FLOATS : ob;
    const ok = (o: number, ref: number): number =>
      Math.hypot(d[o + CF.px]! - d[ref + CF.px]!, d[o + CF.pz]! - d[ref + CF.pz]!) > TELEPORT_DISTANCE ? ref : o;
    const p0 = ok(o0, oa);
    const p3 = ok(o3, ob);
    out.x = spline(d[p0 + CF.px]!, d[oa + CF.px]!, d[ob + CF.px]!, d[p3 + CF.px]!, u);
    out.y = spline(d[p0 + CF.py]!, d[oa + CF.py]!, d[ob + CF.py]!, d[p3 + CF.py]!, u);
    out.z = spline(d[p0 + CF.pz]!, d[oa + CF.pz]!, d[ob + CF.pz]!, d[p3 + CF.pz]!, u);
    slerp(d, oa + CF.qx, ob + CF.qx, u, out);
  }
  const o = u < 0.5 ? oa : ob;
  out.steer = d[oa + CF.steer]! + (d[ob + CF.steer]! - d[oa + CF.steer]!) * u;
  out.spin = d[oa + CF.spin]! + (d[ob + CF.spin]! - d[oa + CF.spin]!) * u;
  out.speed = d[oa + CF.speed]! + (d[ob + CF.speed]! - d[oa + CF.speed]!) * u;
  out.flags = d[o + CF.flags]!;
  return out;
}

function slerp(d: Float32Array, a: number, b: number, u: number, out: CarPose): void {
  let bx = d[b]!;
  let by = d[b + 1]!;
  let bz = d[b + 2]!;
  let bw = d[b + 3]!;
  const ax = d[a]!;
  const ay = d[a + 1]!;
  const az = d[a + 2]!;
  const aw = d[a + 3]!;
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let s0: number;
  let s1: number;
  if (dot > 0.9995) {
    s0 = 1 - u;
    s1 = u;
  } else {
    const th = Math.acos(dot);
    const sn = Math.sin(th);
    s0 = Math.sin((1 - u) * th) / sn;
    s1 = Math.sin(u * th) / sn;
  }
  const x = ax * s0 + bx * s1;
  const y = ay * s0 + by * s1;
  const z = az * s0 + bz * s1;
  const w = aw * s0 + bw * s1;
  const l = Math.hypot(x, y, z, w) || 1;
  out.qx = x / l;
  out.qy = y / l;
  out.qz = z / l;
  out.qw = w / l;
}

export interface ProjPose {
  x: number;
  y: number;
  z: number;
  kind: number;
  /** Heading from the motion (unit), 0,0,1 when still. */
  dx: number;
  dy: number;
  dz: number;
  present: boolean;
}
export const newProjPose = (): ProjPose => ({ x: 0, y: 0, z: 0, kind: 0, dx: 0, dy: 0, dz: 1, present: false });

/** The index of the projectile slot of clip frame `k` nearest to (x, y, z), -1 if none. */
export function nearestProjectile(clip: ReplayClip, k: number, x: number, y: number, z: number): number {
  const pc = clip.projCount[k] ?? 0;
  let best = -1;
  let bd = Infinity;
  for (let s = 0; s < pc; s++) {
    const o = (k * clip.projSlots + s) * PROJ_FLOATS;
    const dd =
      (clip.projs[o + PF.px]! - x) ** 2 + (clip.projs[o + PF.py]! - y) ** 2 + (clip.projs[o + PF.pz]! - z) ** 2;
    if (dd < bd) {
      bd = dd;
      best = s;
    }
  }
  return best;
}

/**
 * The path of the projectile that ended at (x, y, z) at the last frame: walks the frames backward taking, each frame, the
 * projectile of the same kind nearest to the one before (<= `maxStepM` away). `out` gets xyz per frame, NaN where lost.
 * Returns the number of frames with a position.
 */
export function projectileTrack(
  clip: ReplayClip,
  x: number,
  y: number,
  z: number,
  maxStepM: number,
  out: Float32Array,
  from = clip.frames - 1,
): number {
  let found = 0;
  for (let k = clip.frames - 1; k > from; k--) {
    out[k * 3] = NaN;
    out[k * 3 + 1] = NaN;
    out[k * 3 + 2] = NaN;
  }
  let cx = x;
  let cy = y;
  let cz = z;
  let kind = -1;
  for (let k = Math.min(from, clip.frames - 1); k >= 0; k--) {
    const s = nearestProjectile(clip, k, cx, cy, cz);
    let ok = false;
    if (s >= 0) {
      const o = (k * clip.projSlots + s) * PROJ_FLOATS;
      const dist = Math.hypot(clip.projs[o + PF.px]! - cx, clip.projs[o + PF.py]! - cy, clip.projs[o + PF.pz]! - cz);
      if (dist <= maxStepM && (kind < 0 || clip.projs[o + PF.kind] === kind)) {
        kind = clip.projs[o + PF.kind]!;
        cx = clip.projs[o + PF.px]!;
        cy = clip.projs[o + PF.py]!;
        cz = clip.projs[o + PF.pz]!;
        ok = true;
        found++;
      }
    }
    out[k * 3] = ok ? cx : NaN;
    out[k * 3 + 1] = ok ? cy : NaN;
    out[k * 3 + 2] = ok ? cz : NaN;
  }
  return found;
}

/**
 * Playback time -> source time. Playback runs `total` seconds: the source from 0 to `impact` and on to `duration`, at 1.0x,
 * switching to `slow` x across +- `span` seconds of the impact (source) and back (a hard step: the speed change is felt as the
 * impact's beat, and a smooth ramp would make the length depend on its shape). Returns the source time for playback time p.
 * The map is monotonic and its total playback length is `warpTotal`.
 */
export function warpedLength(duration: number, impact: number, span: number, slow: number): number {
  // slow section: source [impact-span, impact+span] plays at `slow` x (a hard step at both edges)
  const a = Math.max(0, impact - span);
  const b = Math.min(duration, impact + span);
  return a + (b - a) / slow + (duration - b);
}
export function sourceAt(p: number, duration: number, impact: number, span: number, slow: number): number {
  const a = Math.max(0, impact - span);
  const b = Math.min(duration, impact + span);
  if (p <= a) return Math.max(0, p);
  const slowLen = (b - a) / slow;
  if (p <= a + slowLen) return a + (p - a) * slow;
  return Math.min(duration, b + (p - a - slowLen));
}
