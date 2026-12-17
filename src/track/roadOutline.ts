// The outline of two roads that run into each other (a route branch at its fork and merge): where one road's edge lies
// on the other road, its edge line, kerb or curb stops, so the lines follow the outside of both roads together and meet
// in a point instead of crossing. Pure maths over the splines, visual only.
import { newHit, roadSurfaceHeight } from "./TrackSpline";
import type { RoadHit, TrackSpline } from "./TrackSpline";

/** The roads a road shares its ground with. `from` / `to`: the arc range of THIS road beside `spline` (default: all).
 *  `spline` may be the road itself where it crosses itself at street level (`selfCrossings`). */
export interface OutlineRoad {
  spline: TrackSpline;
  from?: number;
  to?: number;
}

/** Two roads further apart in height than this are a crossover, not a junction (m). */
const SAME_LEVEL = 2.5;
/** On the shared first metres both edges coincide: the main road keeps its paint, the branch gives way (m). */
const TIE = 0.02;

/** Two passes of one road closer than this along it are the same pass (m). */
const SAME_PASS = 45;

/** Arc distance between two points of a road (the short way round a lap). */
function arcGap(sp: TrackSpline, a: number, b: number): number {
  const d = Math.abs(a - b);
  return sp.closed ? Math.min(d, sp.length - d) : d;
}

/** The arc ranges where a road runs over itself on one level (a street crossing, not a bridge). */
export function selfCrossings(sp: TrackSpline): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  const hits: RoadHit[] = [newHit(), newHit(), newHit(), newHit()];
  const reach = 2 * sp.maxHalfWidth + 2;
  const step = 4; // frames
  for (let i = 0; i < sp.count; i += step) {
    const s = i * sp.ds;
    const n = sp.roadHits(sp.px[i]!, sp.pz[i]!, reach, hits);
    if (n < 2) continue;
    if (!hits.slice(0, n).some((h) => arcGap(sp, h.s, s) > SAME_PASS && Math.abs(h.y - sp.py[i]!) <= SAME_LEVEL))
      continue;
    const last = out[out.length - 1];
    const pad = step * sp.ds;
    if (last && s - pad <= last.to) last.to = s + pad;
    else out.push({ from: s - pad, to: s + pad });
  }
  return out;
}

/** Frames looked at either side of the nearest one (a tight corner's edge is far from its nearest centre frame). */
const WINDOW = 30;

/** Signed distance of (x, z) to the strip between `sp`'s two painted lines around frame `i0`: > 0 inside, < 0 outside.
 *  Measured on the drawn strip itself: across a tight corner the distance from the centreline is not it. */
function depthAt(sp: TrackSpline, i0: number, x: number, z: number, offset: number): number {
  let inside = false;
  let best = Infinity;
  const last = sp.closed ? Infinity : sp.count - 1;
  const cross = (ax: number, az: number, bx: number, bz: number): number => (bx - ax) * (z - az) - (bz - az) * (x - ax);
  const near = (ax: number, az: number, bx: number, bz: number): void => {
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  };
  let have = false;
  let lx0 = 0;
  let lz0 = 0;
  let rx0 = 0;
  let rz0 = 0;
  for (let i = i0 - WINDOW; i <= i0 + WINDOW; i++) {
    if (!sp.closed && (i < 0 || i > last)) continue;
    const k = sp.wrap(i);
    const w = sp.hw[k]! + offset;
    const lx = sp.px[k]! - sp.rx[k]! * w;
    const lz = sp.pz[k]! - sp.rz[k]! * w;
    const rx = sp.px[k]! + sp.rx[k]! * w;
    const rz = sp.pz[k]! + sp.rz[k]! * w;
    if (have) {
      near(lx0, lz0, lx, lz);
      near(rx0, rz0, rx, rz);
      if (!inside) {
        const diag = cross(rx0, rz0, lx, lz);
        const a = cross(lx0, lz0, rx0, rz0);
        const b = cross(lx, lz, lx0, lz0);
        const c = cross(rx0, rz0, rx, rz);
        const d = cross(rx, rz, lx, lz);
        inside =
          (a >= 0 && diag >= 0 && b >= 0) ||
          (a <= 0 && diag <= 0 && b <= 0) ||
          (c >= 0 && d >= 0 && diag <= 0) ||
          (c <= 0 && d <= 0 && diag >= 0);
      }
    }
    have = true;
    lx0 = lx;
    lz0 = lz;
    rx0 = rx;
    rz0 = rz;
  }
  return inside ? best : -best;
}

/**
 * How deep the paint of `sp`'s edge on `side` lies inside the other roads' paint, per frame (metres, > 0 = inside: not
 * drawn). `offset`: where the paint runs, measured outward from the road edge (negative = on the road). Null: nowhere.
 */
export function edgeDepth(
  sp: TrackSpline,
  others: readonly OutlineRoad[],
  side: number,
  offset: number,
  branch: boolean,
): Float32Array | null {
  const out = new Float32Array(sp.count + 1).fill(-1);
  const hits: RoadHit[] = [newHit(), newHit(), newHit(), newHit()];
  let any = false;
  for (let i = 0; i <= sp.count; i++) {
    const k = sp.closed ? sp.wrap(i) : Math.min(i, sp.count - 1);
    const s = k * sp.ds;
    const lat = side * (sp.hw[k]! + offset);
    const x = sp.px[k]! + sp.rx[k]! * lat;
    const z = sp.pz[k]! + sp.rz[k]! * lat;
    const y = sp.py[k]! + sp.ry[k]! * lat;
    for (const o of others) {
      if ((o.from !== undefined && s <= o.from) || (o.to !== undefined && s >= o.to)) continue;
      const n = o.spline.roadHits(x, z, o.spline.maxHalfWidth + 2, hits);
      for (let h = 0; h < n; h++) {
        const t = hits[h]!;
        if (o.spline === sp && arcGap(sp, t.s, s) < SAME_PASS) continue; // this very pass
        if (Math.abs(y - roadSurfaceHeight(t, t.lateral)) > SAME_LEVEL) continue;
        const d = depthAt(o.spline, t.i, x, z, offset) + (branch ? TIE : -TIE);
        if (d > out[i]!) out[i] = d;
        if (d > 0) any = true;
      }
    }
  }
  return any ? out : null;
}

/** The parts of the frame runs [a, b] that are outside (depth <= 0), cut at the crossing point between two frames, so
 *  the ends are fractional frames. Parts shorter than `minLen` frames are dropped. */
export function outsideRuns(
  runs: readonly (readonly [number, number])[],
  depth: Float32Array | null,
  minLen = 2,
): [number, number][] {
  if (!depth) return runs.map(([a, b]) => [a, b]);
  const out: [number, number][] = [];
  for (const [a, b] of runs) {
    let start = depth[a]! <= 0 ? a : -1;
    for (let i = a; i < b; i++) {
      const d0 = depth[i]!;
      const d1 = depth[i + 1]!;
      if (d0 <= 0 === d1 <= 0) continue;
      const x = i + d0 / (d0 - d1);
      if (d1 <= 0) start = x;
      else {
        if (start >= 0 && x - start >= minLen) out.push([start, x]);
        start = -1;
      }
    }
    if (start >= 0 && b - start >= minLen) out.push([start, b]);
  }
  return out;
}

/** The frames a fractional run [a, b] is drawn at: its ends and every whole frame between them. */
export function runFrames(a: number, b: number): number[] {
  const out = [a];
  for (let i = Math.floor(a) + 1; i < b; i++) out.push(i);
  if (b > a) out.push(b);
  return out;
}

const roadHit: RoadHit[] = [newHit(), newHit(), newHit(), newHit()];

/** Is the point on the surface of one of these roads, at about its height (under a bridge it is not)? */
export function onAnyRoad(roads: readonly TrackSpline[], x: number, y: number, z: number): boolean {
  for (const sp of roads) {
    const n = sp.roadHits(x, z, sp.maxHalfWidth + 2, roadHit);
    for (let i = 0; i < n; i++) {
      const t = roadHit[i]!;
      if (Math.abs(t.lateral) < t.hw && Math.abs(roadSurfaceHeight(t, t.lateral) - y) < SAME_LEVEL) return true;
    }
  }
  return false;
}
