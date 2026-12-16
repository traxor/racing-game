// Static hazards a recovering bot steers around: solid scenery (trees, rocks, logs as circles), jump ramps beside the
// racing line (boxes) and the boundary contours
// (segments), in one uniform grid built once per track and cached. Pure and deterministic, no allocation per query.
// A query looks at the 3x3 cells around a point, so a clearance must stay below `CELL` metres.
import { orientedBoxDistance } from "../track/City";
import type { SolidObstacle, TrackLayout } from "../track/TrackLayout";
import { rampObstacleBits, rampObstacles } from "./Ramps";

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
  /** City buildings: exact oriented boxes (across half-extent, along half-extent, heading); NaN `bw` = a circle. */
  private readonly bw: Float64Array;
  private readonly bl: Float64Array;
  private readonly bh: Float64Array;
  private readonly sx0: Float64Array;
  private readonly sz0: Float64Array;
  private readonly sx1: Float64Array;
  private readonly sz1: Float64Array;
  private readonly circleCells = new Map<number, number[]>();
  private readonly segmentCells = new Map<number, number[]>();
  readonly circleCount: number;
  readonly segmentCount: number;
  /** Per obstacle: the `rampsOff` bit of a jump kicker that is gone while its conditional jump is off (ai/Ramps `rampGone`), else -1. */
  private readonly goneBit: Int8Array;
  /** Conditional jumps taken as FREE right now (scratch the caller sets before its queries: the grid is shared per layout, the sim is one thread). */
  rampsOff = 0;

  constructor(
    obstacles: readonly SolidObstacle[],
    contours: readonly (readonly { x: number; z: number }[])[],
    /** Obstacle index -> `rampsOff` bit (see `goneBit`); absent = every obstacle always stands. */
    goneBits?: ReadonlyMap<number, number>,
  ) {
    this.circleCount = obstacles.length;
    this.goneBit = new Int8Array(obstacles.length).fill(-1);
    goneBits?.forEach((bit, i) => (this.goneBit[i] = bit));
    this.cx = new Float64Array(obstacles.length);
    this.cz = new Float64Array(obstacles.length);
    this.cr = new Float64Array(obstacles.length);
    this.bw = new Float64Array(obstacles.length).fill(NaN);
    this.bl = new Float64Array(obstacles.length);
    this.bh = new Float64Array(obstacles.length);
    obstacles.forEach((o, i) => {
      this.cx[i] = o.x;
      this.cz[i] = o.z;
      this.cr[i] = obstacleRadius(o);
      if (o.kind === "building") {
        // a 40 m building is not a circle: exact box distance, registered in every cell its footprint overlaps
        this.bw[i] = o.radius;
        this.bl[i] = o.halfAlong ?? o.radius;
        this.bh[i] = o.heading ?? 0;
        const ext = Math.hypot(o.radius, o.halfAlong ?? o.radius);
        for (let ix = Math.floor((o.x - ext) / HAZARD_CELL); ix <= Math.floor((o.x + ext) / HAZARD_CELL); ix++)
          for (let iz = Math.floor((o.z - ext) / HAZARD_CELL); iz <= Math.floor((o.z + ext) / HAZARD_CELL); iz++) {
            const d = orientedBoxDistance(
              (ix + 0.5) * HAZARD_CELL,
              (iz + 0.5) * HAZARD_CELL,
              o.x,
              o.z,
              this.bw[i]!,
              this.bl[i]!,
              this.bh[i]!,
            );
            if (d <= HAZARD_CELL * Math.SQRT1_2) push(this.circleCells, ix * 65536 + iz, i);
          }
        return;
      }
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
            const gone = this.goneBit[i]!;
            if (gone >= 0 && ((this.rampsOff >> gone) & 1) === 1) continue;
            const bw = this.bw[i]!;
            const d =
              bw === bw
                ? orientedBoxDistance(x, z, this.cx[i]!, this.cz[i]!, bw, this.bl[i]!, this.bh[i]!)
                : Math.hypot(x - this.cx[i]!, z - this.cz[i]!) - this.cr[i]!;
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

/** The hazard grid of `track`, built on first use and cached per layout. The jump ramps the racing line passes beside are
 *  solid boxes in it (their sides and the kicker's lip face are walls; ai/Ramps), so a rejoin never steers into one. */
export function hazardGrid(track: TrackLayout): HazardGrid {
  let g = grids.get(track);
  if (!g) {
    const ramps = track.ramps && track.ramps.length > 0 ? rampObstacles(track) : [];
    // the ramp obstacles follow the track's: a kicker that exists only while its jump is on is skipped while it is off
    let gone: Map<number, number> | undefined;
    if (ramps.length > 0) {
      const bits = rampObstacleBits(track);
      bits.forEach((b, k) => {
        if (b < 0) return;
        gone ??= new Map<number, number>();
        gone.set(track.obstacles.length + k, b);
      });
    }
    g = new HazardGrid(ramps.length > 0 ? [...track.obstacles, ...ramps] : track.obstacles, track.boundary, gone);
    grids.set(track, g);
  }
  return g;
}
