// TrackSpline: closed centripetal Catmull-Rom through MapDefinition.controlPoints, sampled by arc
// length into frames (position, tangent, banked right/up, half-width) about every metre, plus the
// spatial queries every other track module builds on. Pure maths (no Babylon, no DOM): deterministic.
//
// Conventions (src/types.ts): heading = atan2(forward.x, forward.z); right of a horizontal heading h
// is (cos h, 0, -sin h). Bank + lowers the road's right edge.
import type { ControlPoint } from "../maps/types";

/** Frames per waypoint: waypoints[i] = frame i * WAYPOINT_STEP. Frame spacing is ~1 m, so ~5 m. */
export const WAYPOINT_STEP = 5;
/** Spatial grid cell size, metres. */
const CELL = 16;

/** One sampled cross-section of the road (a snapshot; the spline itself stores flat arrays). */
export interface Frame {
  s: number;
  x: number;
  y: number;
  z: number;
  /** Unit 3D tangent. */
  tx: number;
  ty: number;
  tz: number;
  /** Unit banked right vector (lies in the road surface, across the road). */
  rx: number;
  ry: number;
  rz: number;
  /** Unit banked up vector (road surface normal). */
  ux: number;
  uy: number;
  uz: number;
  hw: number;
  bank: number;
  heading: number;
}

/** Where a query point projects onto one pass of the road. */
export interface RoadHit {
  /** Segment start frame index and fraction 0..1 towards the next frame. */
  i: number;
  t: number;
  /** Horizontal distance to the centreline, metres (>= 0). */
  dist: number;
  /** Signed horizontal offset, + = right of the driving direction. */
  lateral: number;
  /** Centreline height, half-width and bank at the projection. */
  y: number;
  hw: number;
  bank: number;
  /** Cosine of the road pitch (for the cross-slope height). */
  cosPitch: number;
  /** Arc length of the projection. */
  s: number;
  /** Segment direction (horizontal, unit): the road's driving direction at the projection. */
  dirX: number;
  dirZ: number;
  /** Centreline height gradient along the road (dy per metre of horizontal travel). */
  slope: number;
  /** Route piece of the road (0 = the main road, 1.. = a branch; set by RoadNet, a plain spline always writes 0). */
  piece: number;
  /** Lap distance of the projection: `s` on the main road, the mapped distance on a branch (track/branches.ts). */
  lap: number;
}

const TWO_PI = Math.PI * 2;

export function wrapAngle(a: number): number {
  a %= TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  else if (a < -Math.PI) a += TWO_PI;
  return a;
}

/** Surface height at horizontal lateral offset l from the centreline (see RoadHit). */
export function roadSurfaceHeight(hit: Pick<RoadHit, "y" | "bank" | "cosPitch">, l: number): number {
  return hit.y - hit.cosPitch * Math.tan(hit.bank) * l;
}

export class TrackSpline {
  /** Lap length, metres (an open spline: its arc length). */
  readonly length: number;
  /** false: an open spline (a route branch, docs/PLAN-v31-maps.md WP4b): frames 0..count-1 run from its start to its end,
   *  nothing wraps. Default true: the closed lap. */
  readonly closed: boolean;
  /** Number of frames (closed: a multiple of WAYPOINT_STEP; open: that plus one, the end frame). Frame 0 = start line = control point 0. */
  readonly count: number;
  /** Frame spacing, metres (about 1). */
  readonly ds: number;
  readonly px: Float64Array;
  readonly py: Float64Array;
  readonly pz: Float64Array;
  readonly tx: Float64Array;
  readonly ty: Float64Array;
  readonly tz: Float64Array;
  readonly rx: Float64Array;
  readonly ry: Float64Array;
  readonly rz: Float64Array;
  readonly ux: Float64Array;
  readonly uy: Float64Array;
  readonly uz: Float64Array;
  readonly hw: Float64Array;
  readonly bank: Float64Array;
  readonly heading: Float64Array;
  /** Signed horizontal curvature (1/m), + = turning right, smoothed over about 7 m. */
  readonly curvature: Float64Array;
  /** Largest half-width of any frame. */
  readonly maxHalfWidth: number;

  // spatial grid over frame positions (2D)
  private readonly gx0: number;
  private readonly gz0: number;
  private readonly gw: number;
  private readonly gh: number;
  private readonly cells: Int32Array[];

  /**
   * `open`: the list is the centreline of an open road including a phantom point at each end (the first and the last point
   * only steer the end tangents; the road runs from points[1] to points[n-2]).
   */
  constructor(points: readonly ControlPoint[], defaultHalfWidth: number, open = false) {
    const n = points.length;
    if (n < 4) throw new Error("TrackSpline needs at least 4 control points");
    this.closed = !open;
    // 5 channels: x, y, z, halfWidth, bank
    const P = points.map((p) => [p.x, p.y, p.z, p.halfWidth ?? defaultHalfWidth, p.bank ?? 0]);
    const out = [0, 0, 0, 0, 0];
    const evalAt = (seg: number, t: number, res: number[]): void => {
      const p0 = P[(seg - 1 + n) % n]!;
      const p1 = P[seg % n]!;
      const p2 = P[(seg + 1) % n]!;
      const p3 = P[(seg + 2) % n]!;
      const t0 = 0;
      const t1 = t0 + Math.sqrt(Math.max(Math.hypot(p1[0]! - p0[0]!, p1[1]! - p0[1]!, p1[2]! - p0[2]!), 1e-3));
      const t2 = t1 + Math.sqrt(Math.max(Math.hypot(p2[0]! - p1[0]!, p2[1]! - p1[1]!, p2[2]! - p1[2]!), 1e-3));
      const t3 = t2 + Math.sqrt(Math.max(Math.hypot(p3[0]! - p2[0]!, p3[1]! - p2[1]!, p3[2]! - p2[2]!), 1e-3));
      const u = t1 + (t2 - t1) * t;
      for (let k = 0; k < 5; k++) {
        const a1 = ((t1 - u) / (t1 - t0)) * p0[k]! + ((u - t0) / (t1 - t0)) * p1[k]!;
        const a2 = ((t2 - u) / (t2 - t1)) * p1[k]! + ((u - t1) / (t2 - t1)) * p2[k]!;
        const a3 = ((t3 - u) / (t3 - t2)) * p2[k]! + ((u - t2) / (t3 - t2)) * p3[k]!;
        const b1 = ((t2 - u) / (t2 - t0)) * a1 + ((u - t0) / (t2 - t0)) * a2;
        const b2 = ((t3 - u) / (t3 - t1)) * a2 + ((u - t1) / (t3 - t1)) * a3;
        res[k] = ((t2 - u) / (t2 - t1)) * b1 + ((u - t1) / (t2 - t1)) * b2;
      }
    };

    // dense sampling (about every 0.4 m) with cumulative 3D chord length
    const segT: number[] = []; // segment index + t, as seg + t
    const cum: number[] = [];
    let total = 0;
    let prev: number[] | null = null;
    const segFirst = open ? 1 : 0;
    const segEnd = open ? n - 2 : n; // exclusive
    for (let seg = segFirst; seg < segEnd; seg++) {
      const a = P[seg]!;
      const b = P[(seg + 1) % n]!;
      const chord = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!);
      const steps = Math.max(4, Math.ceil(chord / 0.4));
      for (let k = 0; k < steps; k++) {
        evalAt(seg, k / steps, out);
        if (prev) total += Math.hypot(out[0]! - prev[0]!, out[1]! - prev[1]!, out[2]! - prev[2]!);
        prev = out.slice();
        segT.push(seg + k / steps);
        cum.push(total);
      }
    }
    if (open) evalAt(n - 3, 1, out);
    else evalAt(0, 0, out);
    total += Math.hypot(out[0]! - prev![0]!, out[1]! - prev![1]!, out[2]! - prev![2]!);
    segT.push(open ? n - 2 : n);
    cum.push(total);

    this.length = total;
    const segCount = Math.max(WAYPOINT_STEP * 4, WAYPOINT_STEP * Math.round(total / WAYPOINT_STEP));
    this.ds = total / segCount;
    this.count = open ? segCount + 1 : segCount;
    const K = this.count;
    const f64 = (): Float64Array => new Float64Array(K);
    this.px = f64();
    this.py = f64();
    this.pz = f64();
    this.tx = f64();
    this.ty = f64();
    this.tz = f64();
    this.rx = f64();
    this.ry = f64();
    this.rz = f64();
    this.ux = f64();
    this.uy = f64();
    this.uz = f64();
    this.hw = f64();
    this.bank = f64();
    this.heading = f64();
    this.curvature = f64();

    // resample at uniform arc length
    let j = 0;
    for (let k = 0; k < K; k++) {
      const s = k * this.ds;
      while (j < cum.length - 2 && cum[j + 1]! <= s) j++;
      const c0 = cum[j]!;
      const c1 = cum[j + 1]!;
      const f = c1 > c0 ? (s - c0) / (c1 - c0) : 0;
      const st = segT[j]! + (segT[j + 1]! - segT[j]!) * f;
      const seg = Math.min(open ? n - 3 : n - 1, Math.floor(st));
      evalAt(seg, st - seg, out);
      this.px[k] = out[0]!;
      this.py[k] = out[1]!;
      this.pz[k] = out[2]!;
      this.hw[k] = Math.max(0.5, out[3]!);
      this.bank[k] = out[4]!;
    }
    // frames
    let maxHw = 0;
    for (let k = 0; k < K; k++) {
      const a = open ? Math.min(k + 1, K - 1) : (k + 1) % K;
      const b = open ? Math.max(k - 1, 0) : (k - 1 + K) % K;
      let tx = this.px[a]! - this.px[b]!;
      let ty = this.py[a]! - this.py[b]!;
      let tz = this.pz[a]! - this.pz[b]!;
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      this.tx[k] = tx;
      this.ty[k] = ty;
      this.tz[k] = tz;
      const h = Math.atan2(tx, tz);
      this.heading[k] = h;
      // r0 = normalize(cross(up, t)) = (tz, 0, -tx) / |.|; u0 = cross(t, r0)
      const hl = Math.hypot(tx, tz) || 1;
      const r0x = tz / hl;
      const r0z = -tx / hl;
      const u0x = ty * r0z; // cross(t, r0) with r0.y = 0
      const u0y = tz * r0x - tx * r0z;
      const u0z = -ty * r0x;
      const cb = Math.cos(this.bank[k]!);
      const sb = Math.sin(this.bank[k]!);
      this.rx[k] = r0x * cb - u0x * sb;
      this.ry[k] = -u0y * sb;
      this.rz[k] = r0z * cb - u0z * sb;
      this.ux[k] = u0x * cb + r0x * sb;
      this.uy[k] = u0y * cb;
      this.uz[k] = u0z * cb + r0z * sb;
      if (this.hw[k]! > maxHw) maxHw = this.hw[k]!;
    }
    this.maxHalfWidth = maxHw;
    const W = 3;
    for (let k = 0; k < K; k++) {
      const ka = open ? Math.min(k + W, K - 1) : (k + W) % K;
      const kb = open ? Math.max(k - W, 0) : (k - W + K) % K;
      const dh = wrapAngle(this.heading[ka]! - this.heading[kb]!);
      this.curvature[k] = dh / ((open ? ka - kb : 2 * W) * this.ds);
    }

    // spatial grid
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < K; k++) {
      minX = Math.min(minX, this.px[k]!);
      maxX = Math.max(maxX, this.px[k]!);
      minZ = Math.min(minZ, this.pz[k]!);
      maxZ = Math.max(maxZ, this.pz[k]!);
    }
    this.gx0 = Math.floor(minX / CELL) - 1;
    this.gz0 = Math.floor(minZ / CELL) - 1;
    this.gw = Math.floor(maxX / CELL) - this.gx0 + 2;
    this.gh = Math.floor(maxZ / CELL) - this.gz0 + 2;
    const lists: number[][] = Array.from({ length: this.gw * this.gh }, () => []);
    for (let k = 0; k < K; k++) {
      const cx = Math.floor(this.px[k]! / CELL) - this.gx0;
      const cz = Math.floor(this.pz[k]! / CELL) - this.gz0;
      lists[cz * this.gw + cx]!.push(k);
    }
    this.cells = lists.map((l) => Int32Array.from(l));
  }

  /** Wraps any frame index into 0..count-1 (an open spline clamps instead). */
  wrap(i: number): number {
    const K = this.count;
    if (!this.closed) return i < 0 ? 0 : i >= K ? K - 1 : i;
    return ((i % K) + K) % K;
  }

  /** Interpolated frame at arc length s (any real; wrapped; an open spline clamps to its ends). */
  frame(s: number): Frame {
    const K = this.count;
    let u = s / this.ds;
    let i: number;
    let t: number;
    let j: number;
    if (this.closed) {
      u = ((u % K) + K) % K;
      i = Math.floor(u);
      t = u - i;
      j = (i + 1) % K;
    } else {
      u = u < 0 ? 0 : u > K - 1 ? K - 1 : u;
      i = Math.min(Math.floor(u), K - 2);
      t = u - i;
      j = i + 1;
    }
    const mix = (a: Float64Array): number => a[i]! + (a[j]! - a[i]!) * t;
    const norm = (x: number, y: number, z: number): [number, number, number] => {
      const l = Math.hypot(x, y, z) || 1;
      return [x / l, y / l, z / l];
    };
    const [tx, ty, tz] = norm(mix(this.tx), mix(this.ty), mix(this.tz));
    const [rx, ry, rz] = norm(mix(this.rx), mix(this.ry), mix(this.rz));
    const [ux, uy, uz] = norm(mix(this.ux), mix(this.uy), mix(this.uz));
    return {
      s: u * this.ds,
      x: mix(this.px),
      y: mix(this.py),
      z: mix(this.pz),
      tx,
      ty,
      tz,
      rx,
      ry,
      rz,
      ux,
      uy,
      uz,
      hw: mix(this.hw),
      bank: mix(this.bank),
      heading: Math.atan2(tx, tz),
    };
  }

  /** Frame i as a Frame object (no interpolation). */
  frameAtIndex(i: number): Frame {
    return this.frame(this.wrap(i) * this.ds);
  }

  // ------------------------------------------------------------------ spatial queries

  private cellX(x: number): number {
    return Math.floor(x / CELL) - this.gx0;
  }
  private cellZ(z: number): number {
    return Math.floor(z / CELL) - this.gz0;
  }

  /** Frame index closest to (x, y, z) in 3D. Optional window search around `hintFrame` (cyclic). */
  nearestFrame3D(
    x: number,
    y: number,
    z: number,
    hintFrame?: number,
    window = 48,
    ignoreY = false,
  ): { i: number; d2: number } {
    if (hintFrame !== undefined) {
      let best = -1;
      let bestD2 = Infinity;
      let bestOff = 0;
      for (let off = -window; off <= window; off++) {
        const i = this.wrap(hintFrame + off);
        const dx = this.px[i]! - x;
        const dy = this.py[i]! - y;
        const dz = this.pz[i]! - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = i;
          bestOff = off;
        }
      }
      // trust the local result only if it is close and not at the edge of the window
      if (bestD2 < 15 * 15 && Math.abs(bestOff) < window - 2) return { i: best, d2: bestD2 };
    }
    const cx = this.cellX(x);
    const cz = this.cellZ(z);
    let best = -1;
    let bestD2 = Infinity;
    const maxRing = Math.max(this.gw, this.gh);
    for (let ring = 0; ring <= maxRing; ring++) {
      for (let dz = -ring; dz <= ring; dz++) {
        const zz = cz + dz;
        if (zz < 0 || zz >= this.gh) continue;
        const edgeRow = dz === -ring || dz === ring;
        for (let dx = -ring; dx <= ring; dx += edgeRow || ring === 0 ? 1 : 2 * ring) {
          const xx = cx + dx;
          if (xx < 0 || xx >= this.gw) continue;
          const cell = this.cells[zz * this.gw + xx]!;
          for (let c = 0; c < cell.length; c++) {
            const i = cell[c]!;
            const ddx = this.px[i]! - x;
            const ddy = ignoreY ? 0 : this.py[i]! - y;
            const ddz = this.pz[i]! - z;
            const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
            if (d2 < bestD2) {
              bestD2 = d2;
              best = i;
            }
          }
        }
      }
      // every frame in an unsearched cell is at least ring * CELL away horizontally
      if (best >= 0 && bestD2 <= ring * CELL * ring * CELL) break;
    }
    return { i: best, d2: bestD2 };
  }

  /** Projects (x, z) onto the polyline around frame i (segments i-1..i and i..i+1). */
  project(x: number, z: number, i: number, out: RoadHit): RoadHit {
    const K = this.count;
    const closed = this.closed;
    let bestJ = i;
    let bestT = 0;
    let bestD2 = Infinity;
    for (let seg = 0; seg < 2; seg++) {
      const j = closed ? this.wrap(i - 1 + seg) : Math.min(Math.max(i - 1 + seg, 0), K - 2);
      const k = closed ? (j + 1) % K : j + 1;
      const ax = this.px[j]!;
      const az = this.pz[j]!;
      const bx = this.px[k]! - ax;
      const bz = this.pz[k]! - az;
      const len2 = bx * bx + bz * bz;
      let t = len2 > 1e-12 ? ((x - ax) * bx + (z - az) * bz) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ax + bx * t - x;
      const qz = az + bz * t - z;
      const d2 = qx * qx + qz * qz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestJ = j;
        bestT = t;
      }
    }
    const j = bestJ;
    const k = closed ? (j + 1) % K : j + 1;
    const t = bestT;
    const ax = this.px[j]!;
    const az = this.pz[j]!;
    const bx = this.px[k]! - ax;
    const bz = this.pz[k]! - az;
    const len = Math.hypot(bx, bz) || 1;
    const dirX = bx / len;
    const dirZ = bz / len;
    const qx = ax + bx * t;
    const qz = az + bz * t;
    // right of (dirX, dirZ) = (dirZ, -dirX)
    const lateral = (x - qx) * dirZ - (z - qz) * dirX;
    out.i = j;
    out.t = t;
    out.dist = Math.sqrt(bestD2);
    out.lateral = lateral;
    const dy = this.py[k]! - this.py[j]!;
    out.y = this.py[j]! + dy * t;
    out.hw = this.hw[j]! + (this.hw[k]! - this.hw[j]!) * t;
    out.bank = this.bank[j]! + (this.bank[k]! - this.bank[j]!) * t;
    out.slope = dy / len;
    out.cosPitch = 1 / Math.sqrt(1 + out.slope * out.slope);
    out.s = (j + t) * this.ds;
    out.piece = 0;
    out.lap = out.s;
    out.dirX = dirX;
    out.dirZ = dirZ;
    return out;
  }

  /** Every distinct pass of the road within `maxDist` (horizontal) of (x, z), nearest first.
   *  A crossover (or the two legs of a hairpin) yields one hit per pass. `out` is reused (hits are
   *  written to out[0..n-1]); returns n. */
  roadHits(x: number, z: number, maxDist: number, out: RoadHit[]): number {
    const K = this.count;
    const cx = this.cellX(x);
    const cz = this.cellZ(z);
    const r = Math.ceil(maxDist / CELL);
    const md2 = maxDist * maxDist;
    // candidate frames within maxDist; a pass is a run of consecutive frame indices
    let m = 0;
    let cand = this.cand;
    for (let zz = Math.max(0, cz - r); zz <= Math.min(this.gh - 1, cz + r); zz++) {
      for (let xx = Math.max(0, cx - r); xx <= Math.min(this.gw - 1, cx + r); xx++) {
        const cell = this.cells[zz * this.gw + xx]!;
        for (let c = 0; c < cell.length; c++) {
          const i = cell[c]!;
          const dx = this.px[i]! - x;
          const dz = this.pz[i]! - z;
          if (dx * dx + dz * dz > md2 + 4) continue;
          if (m >= cand.length) {
            const bigger = new Int32Array(cand.length * 2);
            bigger.set(cand);
            this.cand = cand = bigger;
          }
          cand[m++] = i;
        }
      }
    }
    if (m === 0) return 0;
    const sorted = cand.subarray(0, m);
    sorted.sort();
    // split into runs (gap > 3 frames) and keep the closest frame of each; the last run and the first
    // are one pass when they meet across index 0 / K
    const runs: number[] = [0];
    for (let q = 1; q < m; q++) if (sorted[q]! - sorted[q - 1]! > 3) runs.push(q);
    runs.push(m);
    const nRuns = runs.length - 1;
    const wrapMerged = this.closed && nRuns > 1 && sorted[0]! + K - sorted[m - 1]! <= 3;
    const bestOf = (from: number, to: number): { i: number; d: number } => {
      let bi = -1;
      let bd = Infinity;
      for (let q = from; q < to; q++) {
        const i = sorted[q]!;
        const dx = this.px[i]! - x;
        const dz = this.pz[i]! - z;
        const d = dx * dx + dz * dz;
        if (d < bd) {
          bd = d;
          bi = i;
        }
      }
      return { i: bi, d: bd };
    };
    let n = 0;
    for (let k = wrapMerged ? 1 : 0; k < nRuns; k++) {
      let best = bestOf(runs[k]!, runs[k + 1]!);
      if (wrapMerged && k === nRuns - 1) {
        const first = bestOf(runs[0]!, runs[1]!);
        if (first.d < best.d) best = first;
      }
      while (out.length <= n) out.push(newHit());
      const hit = this.project(x, z, best.i, out[n]!);
      if (hit.dist <= maxDist) n++;
    }
    // nearest first (tiny insertion sort)
    for (let a = 1; a < n; a++) {
      for (let b = a; b > 0 && out[b]!.dist < out[b - 1]!.dist; b--) {
        const tmp = out[b]!;
        out[b] = out[b - 1]!;
        out[b - 1] = tmp;
      }
    }
    return n;
  }

  private cand = new Int32Array(1024);
}

export function newHit(): RoadHit {
  return {
    i: 0,
    t: 0,
    dist: 0,
    lateral: 0,
    y: 0,
    hw: 0,
    bank: 0,
    cosPitch: 1,
    s: 0,
    dirX: 0,
    dirZ: 1,
    slope: 0,
    piece: 0,
    lap: 0,
  };
}
