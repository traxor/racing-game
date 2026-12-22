// ArenaGraph (v40 WP3, docs/PLAN-v40-battle-arena.md "Bots"): the arena's floor as a coarse grid for the bots. Pure and DOM-free; built once per
// track (cached) from `track.arena.bounds`, the solid obstacles (walls, cover, drums as oriented boxes / circles) and the ramp footprints.
// A cell is blocked when its centre lies within `clearM` of a solid; a cost field (Dijkstra, metres, 8 neighbours, no corner cutting) turns
// "steer to this item box / repair kit / enemy" into a lookup. Dynamic hazards (oil, mines, barriers, the crane) are the brain's business.
import { TUNING } from "../../config/tuning";
import { orientedBoxDistance } from "../../track/City";
import type { SolidObstacle, TrackLayout } from "../../track/TrackLayout";

const DIAG = Math.SQRT2;
/** The 8 neighbours: dx, dz, step cost factor. */
const NB: readonly (readonly [number, number, number])[] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, DIAG],
  [1, -1, DIAG],
  [-1, 1, DIAG],
  [-1, -1, DIAG],
];

/** A point on a path (scratch for `ArenaGraph.waypoint`). */
export interface PathPoint {
  x: number;
  z: number;
  /** Path cost (m) still to go from the asking position, Infinity = unreachable. */
  left: number;
}

export class ArenaGraph {
  readonly cell: number;
  readonly cols: number;
  readonly rows: number;
  readonly minX: number;
  readonly minZ: number;
  /** 1 = blocked. */
  readonly blocked: Uint8Array;
  private readonly fields = new Map<string, Float32Array>();
  // heap scratch (Dijkstra): entries are (cost, cell)
  private heapC = new Float32Array(0);
  private heapI = new Int32Array(0);
  private heapN = 0;

  constructor(track: TrackLayout) {
    const arena = track.arena;
    if (!arena) throw new Error("ArenaGraph: the track has no arena");
    const A = TUNING.ai.arena;
    this.cell = A.cellM;
    const b = arena.bounds;
    this.minX = b.minX;
    this.minZ = b.minZ;
    this.cols = Math.max(1, Math.ceil((b.maxX - b.minX) / this.cell));
    this.rows = Math.max(1, Math.ceil((b.maxZ - b.minZ) / this.cell));
    this.blocked = new Uint8Array(this.cols * this.rows);
    const solids = track.obstacles;
    const ramps = rampBoxes(track);
    const clear = A.clearM;
    for (let iz = 0; iz < this.rows; iz++)
      for (let ix = 0; ix < this.cols; ix++) {
        const x = this.minX + (ix + 0.5) * this.cell;
        const z = this.minZ + (iz + 0.5) * this.cell;
        let bad = x < b.minX + clear || x > b.maxX - clear || z < b.minZ + clear || z > b.maxZ - clear;
        for (let k = 0; k < solids.length && !bad; k++) bad = solidDistance(solids[k]!, x, z) < clear;
        for (let k = 0; k < ramps.length && !bad; k++) {
          const r = ramps[k]!;
          bad = orientedBoxDistance(x, z, r.x, r.z, r.ha, r.hl, r.heading) < 1;
        }
        if (bad) this.blocked[iz * this.cols + ix] = 1;
      }
  }

  cellX(x: number): number {
    return Math.min(this.cols - 1, Math.max(0, Math.floor((x - this.minX) / this.cell)));
  }

  cellZ(z: number): number {
    return Math.min(this.rows - 1, Math.max(0, Math.floor((z - this.minZ) / this.cell)));
  }

  index(x: number, z: number): number {
    return this.cellZ(z) * this.cols + this.cellX(x);
  }

  centreX(i: number): number {
    return this.minX + ((i % this.cols) + 0.5) * this.cell;
  }

  centreZ(i: number): number {
    return this.minZ + (Math.floor(i / this.cols) + 0.5) * this.cell;
  }

  /** Is the point inside a blocked cell (or outside the grid)? */
  blockedAt(x: number, z: number): boolean {
    if (
      x < this.minX ||
      z < this.minZ ||
      x > this.minX + this.cols * this.cell ||
      z > this.minZ + this.rows * this.cell
    )
      return true;
    return this.blocked[this.index(x, z)] === 1;
  }

  /** The free cell nearest to the point (the point's own cell when it is free); -1 when the grid has no free cell. */
  nearestFree(x: number, z: number): number {
    const i0 = this.index(x, z);
    if (this.blocked[i0] === 0) return i0;
    const cx = i0 % this.cols;
    const cz = Math.floor(i0 / this.cols);
    const maxR = Math.max(this.cols, this.rows);
    for (let r = 1; r <= maxR; r++) {
      let best = -1;
      let bestD = Infinity;
      for (let dz = -r; dz <= r; dz++)
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const ix = cx + dx;
          const iz = cz + dz;
          if (ix < 0 || iz < 0 || ix >= this.cols || iz >= this.rows) continue;
          const i = iz * this.cols + ix;
          if (this.blocked[i] === 1) continue;
          const d = (this.centreX(i) - x) ** 2 + (this.centreZ(i) - z) ** 2;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
      if (best >= 0) return best;
    }
    return -1;
  }

  /** Is the straight segment free of blocked cells (sampled every half cell)? `avoid`: one bot's extra cells (1 = not through here). */
  clearLine(ax: number, az: number, bx: number, bz: number, avoid: Uint8Array | null = null): boolean {
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(len / (this.cell * 0.5)));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      if (this.blockedAt(x, z) || (avoid !== null && avoid[this.index(x, z)] === 1)) return false;
    }
    return true;
  }

  /**
   * Cost field (metres of path) to the nearest of `points` (a blocked point snaps to the nearest free cell). Cached per `key` when given.
   * `avoid`: one bot's blocker memory. A step into such a cell costs `TUNING.ai.arena.blockCost` times as much (dear, not closed, so
   * nothing becomes unreachable); such a field is the bot's own and is never read from or written to the shared cache.
   */
  field(points: readonly { x: number; z: number }[], key?: string, avoid: Uint8Array | null = null): Float32Array {
    if (avoid !== null) key = undefined;
    if (key !== undefined) {
      const c = this.fields.get(key);
      if (c) return c;
    }
    const out = new Float32Array(this.cols * this.rows).fill(Infinity);
    this.heapN = 0;
    const blockCost = TUNING.ai.arena.blockCost;
    for (const p of points) {
      const i = this.nearestFree(p.x, p.z);
      if (i < 0 || out[i] === 0) continue;
      out[i] = 0;
      this.push(0, i);
    }
    while (this.heapN > 0) {
      const c = this.heapC[0]!;
      const i = this.heapI[0]!;
      this.pop();
      if (c > out[i]!) continue;
      const cx = i % this.cols;
      const cz = Math.floor(i / this.cols);
      for (let k = 0; k < 8; k++) {
        const nb = NB[k]!;
        const nx = cx + nb[0];
        const nz = cz + nb[1];
        if (nx < 0 || nz < 0 || nx >= this.cols || nz >= this.rows) continue;
        const j = nz * this.cols + nx;
        if (this.blocked[j] === 1) continue;
        // no corner cutting: a diagonal needs both orthogonal cells free
        if (nb[2] !== 1 && (this.blocked[cz * this.cols + nx] === 1 || this.blocked[nz * this.cols + cx] === 1))
          continue;
        const nc = c + nb[2] * this.cell * (avoid !== null && avoid[j] === 1 ? blockCost : 1);
        if (nc < out[j]!) {
          out[j] = nc;
          this.push(nc, j);
        }
      }
    }
    if (key !== undefined) this.fields.set(key, out);
    return out;
  }

  /** Cost (m) at a point of a field; the point's own cell, or the nearest free one when it stands in a blocked cell. */
  costAt(field: Float32Array, x: number, z: number): number {
    const i = this.index(x, z);
    if (this.blocked[i] === 0) return field[i]!;
    const f = this.nearestFree(x, z);
    return f < 0 ? Infinity : field[f]!;
  }

  /**
   * The point to steer at on the way down `field` from (x, z): follow the cheapest neighbours for up to `lookM` metres, then take the
   * furthest point of that walk the car can see in a straight line. `out.left` = the cost left from the car's cell.
   */
  waypoint(
    field: Float32Array,
    x: number,
    z: number,
    lookM: number,
    out: PathPoint,
    avoid: Uint8Array | null = null,
  ): PathPoint {
    let i = this.index(x, z);
    if (this.blocked[i] === 1) {
      const f = this.nearestFree(x, z);
      if (f >= 0) i = f;
    }
    out.left = field[i]!;
    out.x = this.centreX(i);
    out.z = this.centreZ(i);
    if (!(out.left < Infinity)) return out;
    let walked = 0;
    let best = i;
    let bestSeen = i;
    for (let guard = 0; guard < 64 && field[i]! > 0; guard++) {
      const cx = i % this.cols;
      const cz = Math.floor(i / this.cols);
      let next = -1;
      let nextC = field[i]!;
      for (let k = 0; k < 8; k++) {
        const nb = NB[k]!;
        const nx = cx + nb[0];
        const nz = cz + nb[1];
        if (nx < 0 || nz < 0 || nx >= this.cols || nz >= this.rows) continue;
        const j = nz * this.cols + nx;
        if (this.blocked[j] === 1 || field[j]! >= nextC) continue;
        if (nb[2] !== 1 && (this.blocked[cz * this.cols + nx] === 1 || this.blocked[nz * this.cols + cx] === 1))
          continue;
        nextC = field[j]!;
        next = j;
      }
      if (next < 0) break;
      walked += this.cell;
      i = next;
      best = i;
      if (this.clearLine(x, z, this.centreX(i), this.centreZ(i), avoid)) bestSeen = i;
      if (walked >= lookM) break;
    }
    // aim at the furthest cell in sight; when nothing past the first step is, the walk's first step
    const pick = bestSeen !== this.index(x, z) ? bestSeen : best;
    out.x = this.centreX(pick);
    out.z = this.centreZ(pick);
    return out;
  }

  /** Number of cached fields (tests). */
  get fieldCount(): number {
    return this.fields.size;
  }

  private push(c: number, i: number): void {
    if (this.heapN >= this.heapC.length) {
      const cap = Math.max(256, this.heapC.length * 2);
      const nc = new Float32Array(cap);
      const ni = new Int32Array(cap);
      nc.set(this.heapC);
      ni.set(this.heapI);
      this.heapC = nc;
      this.heapI = ni;
    }
    let k = this.heapN++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (this.heapC[p]! <= c) break;
      this.heapC[k] = this.heapC[p]!;
      this.heapI[k] = this.heapI[p]!;
      k = p;
    }
    this.heapC[k] = c;
    this.heapI[k] = i;
  }

  private pop(): void {
    const n = --this.heapN;
    if (n === 0) return;
    const c = this.heapC[n]!;
    const i = this.heapI[n]!;
    let k = 0;
    for (;;) {
      let l = 2 * k + 1;
      if (l >= n) break;
      if (l + 1 < n && this.heapC[l + 1]! < this.heapC[l]!) l++;
      if (this.heapC[l]! >= c) break;
      this.heapC[k] = this.heapC[l]!;
      this.heapI[k] = this.heapI[l]!;
      k = l;
    }
    this.heapC[k] = c;
    this.heapI[k] = i;
  }
}

/** Distance (m) from a point to a solid's surface (negative inside). */
function solidDistance(o: SolidObstacle, x: number, z: number): number {
  if (o.halfAlong !== undefined && o.kind === "building")
    return orientedBoxDistance(x, z, o.x, o.z, o.radius, o.halfAlong, o.heading ?? 0);
  if (o.length !== undefined && o.length > 0) {
    // a log: a capsule along its heading
    const h = o.heading ?? 0;
    const sx = Math.sin(h);
    const sz = Math.cos(h);
    const t = Math.max(-o.length / 2, Math.min(o.length / 2, (x - o.x) * sx + (z - o.z) * sz));
    return Math.hypot(x - (o.x + sx * t), z - (o.z + sz * t)) - o.radius;
  }
  return Math.hypot(x - o.x, z - o.z) - Math.max(o.radius, o.halfAlong ?? 0);
}

interface RampBox {
  x: number;
  z: number;
  ha: number;
  hl: number;
  heading: number;
}

/** The ramps' footprints (a kicker runs `length` back from its lip, a table also `top` past it). The bots keep off them: an arena ramp is for show and for the air box. */
function rampBoxes(track: TrackLayout): RampBox[] {
  const out: RampBox[] = [];
  for (const r of track.ramps) {
    const back = r.spec.length;
    const fwd = r.spec.kind === "table" ? (r.spec.top ?? 0) : 0;
    const len = back + fwd;
    const h = r.lip.heading;
    const mid = (fwd - back) / 2; // the box centre along the heading from the lip
    out.push({
      x: r.lip.position.x + Math.sin(h) * mid,
      z: r.lip.position.z + Math.cos(h) * mid,
      ha: r.spec.width / 2,
      hl: len / 2,
      heading: h,
    });
  }
  return out;
}

const graphs = new WeakMap<TrackLayout, ArenaGraph>();

/** The track's arena graph (built on first use, cached; prime it at load). */
export function arenaGraph(track: TrackLayout): ArenaGraph {
  let g = graphs.get(track);
  if (!g) {
    g = new ArenaGraph(track);
    graphs.set(track, g);
  }
  return g;
}

/** Every item box and repair kit as a numbered hotspot with its cost-field key (box i = `box:i`, kit i = `kit:i`). */
export function hotspotFields(g: ArenaGraph, track: TrackLayout): void {
  track.pickupSpots.forEach((p, i) => g.field([{ x: p.x, z: p.z }], `box:${i}`));
  track.repairKitSpots.forEach((p, i) => g.field([{ x: p.x, z: p.z }], `kit:${i}`));
}
