// Static hazards a recovering bot steers around: solid scenery (trees, rocks, logs as circles) and the boundary contours
// (segments), in one uniform grid built once per track and cached. Pure and deterministic, no allocation per query.
// A query looks at the 3x3 cells around a point, so a clearance must stay below `CELL` metres.
import type { SolidObstacle, TrackLayout } from "../track/TrackLayout";

/** Cell edge (m). Queries reach at most this far from a point. */
export const HAZARD_CELL = 12;
/** Step (m) at which a boundary segment is sampled into the grid (below the cell size, so no cell is skipped). */
const SEGMENT_STEP = 4;

/** The effective collision radius of a solid obstacle: a log or rock is covered by its longest half-extent. */
export function obstacleRadius(o: SolidObstacle): number {
  return Math.max(o.radius, (o.length ?? 0) / 2, o.halfAlong ?? 0);
}

export class HazardGrid {
  private readonly cx: Float64Array;
  private readonly cz: Float64Array;
  private readonly cr: Float64Array;
  private readonly sx0: Float64Array;
  private readonly sz0: Float64Array;
  private readonly sx1: Float64Array;
  private readonly sz1: Float64Array;
  private readonly circleCells = new Map<number, number[]>();
  private readonly segmentCells = new Map<number, number[]>();
  readonly circleCount: number;
  readonly segmentCount: number;

  constructor(obstacles: readonly SolidObstacle[], contours: readonly (readonly { x: number; z: number }[])[]) {
    this.circleCount = obstacles.length;
    this.cx = new Float64Array(obstacles.length);
    this.cz = new Float64Array(obstacles.length);
    this.cr = new Float64Array(obstacles.length);
    obstacles.forEach((o, i) => {
      this.cx[i] = o.x;
      this.cz[i] = o.z;
      this.cr[i] = obstacleRadius(o);
      push(this.circleCells, cellKey(o.x, o.z), i);
    });
    let segs = 0;
    for (const c of contours) segs += c.length;
    this.sx0 = new Float64Array(segs);
    this.sz0 = new Float64Array(segs);
    this.sx1 = new Float64Array(segs);
    this.sz1 = new Float64Array(segs);
    let k = 0;
    for (const c of contours) {
      for (let i = 0; i < c.length; i++) {
        const a = c[i]!;
        const b = c[(i + 1) % c.length]!;
        this.sx0[k] = a.x;
        this.sz0[k] = a.z;
        this.sx1[k] = b.x;
        this.sz1[k] = b.z;
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        const steps = Math.max(1, Math.ceil(len / SEGMENT_STEP));
        let last = NaN;
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const key = cellKey(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
          if (key !== last) push(this.segmentCells, key, k);
          last = key;
        }
        k++;
      }
    }
    this.segmentCount = k;
  }

  /**
   * Distance (m) from (x, z) to the nearest hazard's edge (a circle's rim or a boundary segment), looking only at the
   * 3x3 cells around the point; `limit` when nothing is that close (negative inside a circle).
   */
  clearance(x: number, z: number, limit = HAZARD_CELL): number {
    let best = limit;
    const ix = Math.floor(x / HAZARD_CELL);
    const iz = Math.floor(z / HAZARD_CELL);
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const key = (ix + dx) * 65536 + (iz + dz);
        const circles = this.circleCells.get(key);
        if (circles) {
          for (let n = 0; n < circles.length; n++) {
            const i = circles[n]!;
            const d = Math.hypot(x - this.cx[i]!, z - this.cz[i]!) - this.cr[i]!;
            if (d < best) best = d;
          }
        }
        const segs = this.segmentCells.get(key);
        if (segs) {
          for (let n = 0; n < segs.length; n++) {
            const i = segs[n]!;
            const d = segmentDistance(x, z, this.sx0[i]!, this.sz0[i]!, this.sx1[i]!, this.sz1[i]!);
            if (d < best) best = d;
          }
        }
      }
    return best;
  }
}

function cellKey(x: number, z: number): number {
  return Math.floor(x / HAZARD_CELL) * 65536 + Math.floor(z / HAZARD_CELL);
}

function push(map: Map<number, number[]>, key: number, id: number): void {
  const list = map.get(key);
  if (list) {
    if (list[list.length - 1] !== id) list.push(id);
  } else map.set(key, [id]);
}

/** Distance from a point to a segment. */
export function segmentDistance(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 1e-12 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

const grids = new WeakMap<TrackLayout, HazardGrid>();

/** The hazard grid of `track`, built on first use and cached per layout. */
export function hazardGrid(track: TrackLayout): HazardGrid {
  let g = grids.get(track);
  if (!g) {
    g = new HazardGrid(track.obstacles, track.boundary);
    grids.set(track, g);
  }
  return g;
}
