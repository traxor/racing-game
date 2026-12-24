// Boundary: the invisible wall around the drivable area. Pure and DOM-free (no Babylon): samples a
// "blocked" field on a coarse grid over the terrain square, extracts its zero contours with marching
// squares (the outer loop plus islands) and simplifies them. TrackBuilder turns the contours into
// wall colliders.
//
// field(x, z) = distanceToRoad - boundary.distance. Water is not walled off: the lake bed is the terrain
// heightfield, so a car can drive into the lake (and pays for it, see vehicle/Damage.ts), unless the map walls it off
// (BoundarySpec.wallWater: water nodes are blocked, so the wall follows the shore).
//   - cells on the road or a bridge deck (distanceToRoad <= 0) are never blocked.
// Blocked = field > 0.

export interface BoundaryPoint {
  x: number;
  z: number;
}
export type BoundaryContour = BoundaryPoint[];

export interface BoundarySource {
  /** Terrain square side, centred on the origin. */
  size: number;
  /** Horizontal distance to the nearest road edge, < 0 on the road. */
  distanceToRoad(x: number, z: number): number;
  /** Tighter distances along arc ranges (BoundarySpec.ranges, e.g. a tunnel): needs `roadArc` and `length`. */
  ranges?: readonly { from: number; to: number; distance: number }[];
  /** Lap distance of the nearest road point to (x, z). */
  roadArc?(x: number, z: number): number;
  /** Lap length, metres (the ranges wrap). */
  length?: number;
  /** BoundarySpec.wallWater: true where (x, z) is water, which is then blocked off the road like the area beyond the
   *  distance (bridge decks stay open: distanceToRoad <= 0 wins). */
  isWater?(x: number, z: number): boolean;
}

import { runSync } from "../core/slicing";
import type { Sliced } from "../core/slicing";
import { inArcRange } from "./arcRanges";

export const BOUNDARY_GRID = 4; // m
/** Coarse pre-pass of computeBoundaryGen: nodes per block side, how fast the road distance can change (m per m), and
 *  the extra clearance (m) between a skipped block and the wall. */
const FAR_BLOCK = 16;
const FAR_LIPSCHITZ = 1.5;
const FAR_MARGIN_M = 3 * BOUNDARY_GRID;
const SIMPLIFY_TOLERANCE = 1; // m (Douglas-Peucker)

/** The blocked field at (x, z): > 0 blocked, < 0 open. */
export function blockedField(src: BoundarySource, distance: number, x: number, z: number): number {
  const dr = src.distanceToRoad(x, z);
  if (src.isWater) {
    // walled water: the field must stay continuous across the shore, or the contour between a node deep in the road
    // (a flat -1) and a water node (+1) lands halfway, metres inside the road. Road nodes give their (negative) depth
    // and a water node its distance (at least 0.05), so the wall sits at the road edge or beyond.
    if (dr <= 0) return Math.min(dr, -0.05);
    if (src.isWater(x, z)) return Math.max(0.05, Math.min(dr, 1));
  } else if (dr <= 0) return -1;
  if (src.ranges && src.ranges.length > 0 && src.roadArc && src.length && dr < distance) {
    // inside an arc range the wall is nearer: look the nearest road point's arc up (only where it can matter)
    const s = src.roadArc(x, z);
    for (const r of src.ranges) if (inArcRange(s, r, src.length)) distance = Math.min(distance, r.distance);
  }
  return dr - distance;
}

export function computeBoundary(src: BoundarySource, distance: number, coarse = true): BoundaryContour[] {
  return runSync(computeBoundaryGen(src, distance, coarse));
}

/** computeBoundary as a resumable computation (core/slicing.ts): safe points between field rows, the same result. */
/** `coarse` false queries every node (the reference the coarse pre-pass must match: a unit check). */
export function* computeBoundaryGen(src: BoundarySource, distance: number, coarse = true): Sliced<BoundaryContour[]> {
  const h = BOUNDARY_GRID;
  const half = src.size / 2;
  // nodes cover the terrain square plus a one-node ring. The ring and the outermost nodes of the square are always blocked, so
  // every contour closes, and closes on the ground: with the ring alone the wall of a road that runs along the map's edge stood
  // between the last ground and the ring, up to a node past it, and a car dropped out of the world in the gap (Iron Gorge).
  const n = Math.ceil(src.size / h) + 1; // nodes inside the square
  const W = n + 2;
  const x0 = -half - h; // x of node column 0
  const field = new Float32Array(W * W);
  // Coarse pre-pass: a block of FAR_BLOCK x FAR_BLOCK nodes whose centre is far enough from the road that no node in it
  // (nor a neighbour of one) can be near the wall is blocked outright (field 1) without a road query per node. The
  // distance to the road changes at most FAR_LIPSCHITZ m per m (the road width tapers slowly), and the margin keeps the
  // nodes next to the wall exact, so the contours are the same as with every node queried. (The 5000 m Training Grounds
  // square was 1.5 M road queries: ~46 s of loading.)
  const B = FAR_BLOCK;
  const nb = coarse ? Math.ceil(W / B) : 0;
  const far = new Uint8Array(nb * nb);
  const reach = FAR_LIPSCHITZ * Math.SQRT1_2 * B * h + FAR_MARGIN_M;
  for (let bj = 0; bj < nb; bj++) {
    yield (0.1 * bj) / nb;
    for (let bi = 0; bi < nb; bi++) {
      const cx = Math.min(half, Math.max(-half, x0 + (bi * B + (B - 1) / 2) * h));
      const cz = Math.min(half, Math.max(-half, x0 + (bj * B + (B - 1) / 2) * h));
      if (src.distanceToRoad(cx, cz) > distance + reach) far[bj * nb + bi] = 1;
    }
  }
  for (let j = 0; j < W; j++) {
    yield 0.1 + (0.8 * j) / W;
    for (let i = 0; i < W; i++) {
      if (i <= 1 || j <= 1 || i >= W - 2 || j >= W - 2 || (coarse && far[((j / B) | 0) * nb + ((i / B) | 0)] === 1)) {
        field[j * W + i] = 1;
        continue;
      }
      const x = Math.min(half, x0 + i * h);
      const z = Math.min(half, x0 + j * h);
      field[j * W + i] = blockedField(src, distance, x, z);
    }
  }
  // (a side that is no multiple of the grid: the last column stands at the edge, where its field was read, not past it)
  const px = (i: number): number => Math.min(half, x0 + i * h);

  // ---- marching squares: a contour point lives on a grid edge (id = 2 * node + (0: +x edge, 1: +z edge))
  const edgeId = (i: number, j: number, vertical: boolean): number => 2 * (j * W + i) + (vertical ? 1 : 0);
  const pointOf = new Map<number, BoundaryPoint>();
  const point = (i: number, j: number, vertical: boolean): number => {
    const id = edgeId(i, j, vertical);
    if (!pointOf.has(id)) {
      const a = field[j * W + i]!;
      const b = vertical ? field[(j + 1) * W + i]! : field[j * W + i + 1]!;
      const t = a === b ? 0.5 : Math.min(1, Math.max(0, a / (a - b)));
      pointOf.set(
        id,
        vertical ? { x: px(i), z: px(j) + t * (px(j + 1) - px(j)) } : { x: px(i) + t * (px(i + 1) - px(i)), z: px(j) },
      );
    }
    return id;
  };
  const adj = new Map<number, number[]>();
  const link = (a: number, b: number): void => {
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  };
  for (let j = 0; j < W - 1; j++) {
    for (let i = 0; i < W - 1; i++) {
      const f00 = field[j * W + i]!;
      const f10 = field[j * W + i + 1]!;
      const f01 = field[(j + 1) * W + i]!;
      const f11 = field[(j + 1) * W + i + 1]!;
      const c = (f00 > 0 ? 1 : 0) | (f10 > 0 ? 2 : 0) | (f11 > 0 ? 4 : 0) | (f01 > 0 ? 8 : 0);
      if (c === 0 || c === 15) continue;
      // edges: bottom (z = j, +x edge of (i, j)), right (x = i + 1, +z edge of (i + 1, j)),
      // top (z = j + 1, +x edge of (i, j + 1)), left (x = i, +z edge of (i, j))
      const bottom = (): number => point(i, j, false);
      const right = (): number => point(i + 1, j, true);
      const top = (): number => point(i, j + 1, false);
      const left = (): number => point(i, j, true);
      switch (c) {
        case 1:
        case 14:
          link(left(), bottom());
          break;
        case 2:
        case 13:
          link(bottom(), right());
          break;
        case 3:
        case 12:
          link(left(), right());
          break;
        case 4:
        case 11:
          link(right(), top());
          break;
        case 6:
        case 9:
          link(bottom(), top());
          break;
        case 7:
        case 8:
          link(left(), top());
          break;
        case 5:
        case 10: {
          // saddle: decide by the cell centre
          const centreBlocked = (f00 + f10 + f01 + f11) / 4 > 0;
          const diag00 = c === 5; // blocked corners (0,0) and (1,1)
          if (centreBlocked === diag00) {
            link(left(), top());
            link(bottom(), right());
          } else {
            link(left(), bottom());
            link(right(), top());
          }
          break;
        }
      }
    }
  }

  // ---- chain the segments into closed loops
  const visited = new Set<number>();
  const loops: BoundaryContour[] = [];
  const ids = [...adj.keys()].sort((a, b) => a - b);
  for (const start of ids) {
    if (visited.has(start)) continue;
    const loop: number[] = [];
    let prev = -1;
    let cur = start;
    do {
      visited.add(cur);
      loop.push(cur);
      const nb = adj.get(cur)!;
      const next = nb[0] !== prev ? nb[0]! : nb[1]!;
      prev = cur;
      cur = next;
    } while (cur !== start && !visited.has(cur));
    if (loop.length >= 4)
      loops.push(
        simplifyClosed(
          loop.map((id) => pointOf.get(id)!),
          SIMPLIFY_TOLERANCE,
        ),
      );
  }
  // largest loop first (the outer boundary), the rest are islands
  loops.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
  return loops.filter((l) => l.length >= 3);
}

function area(c: BoundaryContour): number {
  let a = 0;
  for (let i = 0; i < c.length; i++) {
    const p = c[i]!;
    const q = c[(i + 1) % c.length]!;
    a += p.x * q.z - q.x * p.z;
  }
  return a / 2;
}

function distToSegment(p: BoundaryPoint, a: BoundaryPoint, b: BoundaryPoint): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2 : 0;
  t = Math.min(1, Math.max(0, t));
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz));
}

/** Douglas-Peucker on a closed polyline: split at point 0 and the point farthest from it. */
function simplifyClosed(pts: BoundaryPoint[], tol: number): BoundaryContour {
  if (pts.length < 8) return pts;
  let far = 0;
  let best = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i]!.x - pts[0]!.x, pts[i]!.z - pts[0]!.z);
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const a = pts.slice(0, far + 1);
  const b = [...pts.slice(far), pts[0]!];
  const sa = simplifyOpen(a, tol);
  const sb = simplifyOpen(b, tol);
  return [...sa.slice(0, -1), ...sb.slice(0, -1)];
}

function simplifyOpen(pts: BoundaryPoint[], tol: number): BoundaryPoint[] {
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop()!;
    let worst = -1;
    let idx = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = distToSegment(pts[i]!, pts[lo]!, pts[hi]!);
      if (d > worst) {
        worst = d;
        idx = i;
      }
    }
    if (worst > tol && idx >= 0) {
      keep[idx] = 1;
      stack.push([lo, idx], [idx, hi]);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}
