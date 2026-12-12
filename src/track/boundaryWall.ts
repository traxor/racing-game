// Boundary wall placement (pure, DOM-free). The invisible wall is a chain of thin boxes along the boundary contours
// (TrackBuilder.buildBoundaryWall). Its road-facing face sits ON the contour (the box centre is half the thickness
// outward), and where a building backs the contour the piece slides on outward to the facade, so a car stops at the
// visible wall (a building, or a blockade placed by track/City.ts) and not metres short of it.
//
// Each piece is a straight box: centre (cx, cz), unit direction (dx, dz), length, and `offset` = how far the centre
// sits outward from the contour line. Steps between neighbouring pieces and corner wedges wider than `WALL_MIN_STEP`
// get a connector piece (`connector: true`) so the wall stays closed.
import { orientedBoxDistance } from "./City";
import type { BoundaryContour } from "./Boundary";

/** City.ts backs a boundary sample when a footprint is this close (keep in step with City.ts `BACKED`). */
export const WALL_BACKED = 2.5;
/** A piece never ends closer to a facade than this (z-fighting / numeric slack), metres. */
export const WALL_FACADE_SLACK = 0.05;
/** Samples along a piece, metres. */
const SAMPLE = 1;
/** A visible blockade within this of a sample means the sample is not building-backed. */
const BLOCKADE_NEAR = 0.4;
/** Joints with a smaller lateral step than this need no connector (a car cannot pass 0.5 m, pieces overlap too). */
export const WALL_MIN_STEP = 0.5;
/** A backed piece whose facade gaps differ by more than this is split (down to `minPiece`). */
const SPLIT_SPREAD = 0.7;
/** Halvings of an 8 m piece (8 -> 4 -> 2 -> 1). */
const MAX_SPLIT = 3;

export interface WallPiece {
  cx: number;
  cz: number;
  dx: number;
  dz: number;
  /** Length along (dx, dz) without the end overlap the builder adds. */
  length: number;
  /** Centre offset from the contour line, outward (thickness / 2 + the slide to the facade). */
  offset: number;
  connector: boolean;
  /** Unit outward normal (away from the road; a connector takes its predecessor's). */
  nx: number;
  nz: number;
  /** Contour index it was cut from (diagnostics). */
  contour: number;
}

export interface WallBuilding {
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  heading: number;
}
export interface WallSegment {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export interface WallPlacementOptions {
  thickness: number;
  /** Longest piece, metres. */
  piece: number;
  /** Shortest piece a backed edge is split to, metres. */
  minPiece: number;
  /** Larger on the blocked side of the contour (the boundary field, or the road distance). */
  outward(x: number, z: number): number;
  /** Building footprints that back the contour (none: only the half-thickness shift applies). */
  buildings?: readonly WallBuilding[];
  /** Visible blockades on the contour (a sample next to one is unbacked). */
  blockades?: readonly WallSegment[];
}

const CELL = 32;
const key = (ix: number, iz: number): number => ix * 65536 + iz;

/** Nearest-building and near-blockade queries over a coarse grid. */
export class FacadeIndex {
  private readonly bCells = new Map<number, number[]>();
  private readonly sCells = new Map<number, number[]>();
  constructor(
    private readonly buildings: readonly WallBuilding[],
    private readonly segments: readonly WallSegment[],
  ) {
    buildings.forEach((b, i) => {
      const r = Math.hypot(b.halfWidth, b.halfDepth);
      this.insert(this.bCells, i, b.x - r, b.z - r, b.x + r, b.z + r);
    });
    segments.forEach((s, i) =>
      this.insert(this.sCells, i, Math.min(s.x0, s.x1), Math.min(s.z0, s.z1), Math.max(s.x0, s.x1), Math.max(s.z0, s.z1)),
    );
  }
  private insert(map: Map<number, number[]>, i: number, x0: number, z0: number, x1: number, z1: number): void {
    for (let ix = Math.floor(x0 / CELL); ix <= Math.floor(x1 / CELL); ix++)
      for (let iz = Math.floor(z0 / CELL); iz <= Math.floor(z1 / CELL); iz++) {
        const k = key(ix, iz);
        const l = map.get(k);
        if (l) l.push(i);
        else map.set(k, [i]);
      }
  }
  /** Distance to the nearest building footprint, or `limit` when none is closer. */
  nearest(x: number, z: number, limit: number): number {
    let best = limit;
    for (let ix = Math.floor((x - limit) / CELL); ix <= Math.floor((x + limit) / CELL); ix++)
      for (let iz = Math.floor((z - limit) / CELL); iz <= Math.floor((z + limit) / CELL); iz++)
        for (const i of this.bCells.get(key(ix, iz)) ?? []) {
          const b = this.buildings[i]!;
          const d = orientedBoxDistance(x, z, b.x, b.z, b.halfWidth, b.halfDepth, b.heading);
          if (d < best) best = d;
        }
    return best;
  }
  /** How far (m, to `limit`) one can walk from (x, z) along the unit direction (nx, nz) before touching a footprint. */
  reach(x: number, z: number, nx: number, nz: number, limit: number): number {
    const STEP = 0.1;
    for (let t = 0; t < limit; t += STEP) if (this.nearest(x + nx * t, z + nz * t, 1e-3) < 1e-3) return Math.max(0, t - STEP);
    return limit;
  }
  /** True when a blockade segment is within `r` of (x, z). */
  nearBlockade(x: number, z: number, r: number): boolean {
    for (let ix = Math.floor((x - r) / CELL); ix <= Math.floor((x + r) / CELL); ix++)
      for (let iz = Math.floor((z - r) / CELL); iz <= Math.floor((z + r) / CELL); iz++)
        for (const i of this.sCells.get(key(ix, iz)) ?? []) {
          const s = this.segments[i]!;
          const dx = s.x1 - s.x0;
          const dz = s.z1 - s.z0;
          const l2 = dx * dx + dz * dz;
          let t = l2 > 1e-12 ? ((x - s.x0) * dx + (z - s.z0) * dz) / l2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          if (Math.hypot(x - (s.x0 + dx * t), z - (s.z0 + dz * t)) <= r) return true;
        }
    return false;
  }
}

/** The slide to the facade (metres, >= 0) for the stretch [t0, t1] of an edge from (ax, az) along (dx, dz): the
 *  smallest facade gap of its 1 m samples, 0 as soon as one sample is not building-backed. `backedShare` is the share
 *  of backed samples, `spread` the range of their gaps. */
export function facadeSlide(
  index: FacadeIndex | null,
  ax: number,
  az: number,
  dx: number,
  dz: number,
  t0: number,
  t1: number,
  nx: number,
  nz: number,
): { slide: number; backedShare: number; spread: number } {
  if (!index) return { slide: 0, backedShare: 0, spread: 0 };
  const n = Math.max(1, Math.ceil((t1 - t0) / SAMPLE));
  let min = Infinity;
  let max = -Infinity;
  let backed = 0;
  for (let k = 0; k <= n; k++) {
    const t = t0 + ((t1 - t0) * k) / n;
    const x = ax + dx * t;
    const z = az + dz * t;
    const g = index.nearest(x, z, WALL_BACKED);
    if (g < WALL_BACKED && !index.nearBlockade(x, z, BLOCKADE_NEAR)) {
      backed++;
      // the wall moves along the normal: how far until it touches the facade there (never less than the straight gap)
      const gg = Math.max(0, g, index.reach(x, z, nx, nz, WALL_BACKED + 1.5));
      if (gg < min) min = gg;
      if (gg > max) max = gg;
    }
  }
  const all = backed === n + 1;
  return { slide: all ? Math.max(0, min - WALL_FACADE_SLACK) : 0, backedShare: backed / (n + 1), spread: backed > 0 ? max - min : 0 };
}

interface Cut {
  px0: number;
  pz0: number;
  px1: number;
  pz1: number;
  nx: number;
  nz: number;
  offset: number;
}

/** The wall pieces along `contours`. */
export function placeWall(contours: readonly BoundaryContour[], opts: WallPlacementOptions): WallPiece[] {
  const index = opts.buildings && opts.buildings.length > 0 ? new FacadeIndex(opts.buildings, opts.blockades ?? []) : null;
  const half = opts.thickness / 2;
  const out: WallPiece[] = [];
  const probe = Math.max(1.5, opts.thickness);
  contours.forEach((c, ci) => {
    const cuts: Cut[] = [];
    const addCut = (
      ax: number,
      az: number,
      dx: number,
      dz: number,
      nx: number,
      nz: number,
      t0: number,
      t1: number,
      depth: number,
    ): void => {
      const f = facadeSlide(index, ax, az, dx, dz, t0, t1, nx, nz);
      const split =
        depth < MAX_SPLIT &&
        t1 - t0 >= opts.minPiece * 2 &&
        ((f.backedShare > 0 && f.backedShare < 1) || (f.backedShare === 1 && f.spread > SPLIT_SPREAD));
      if (split) {
        const tm = (t0 + t1) / 2;
        addCut(ax, az, dx, dz, nx, nz, t0, tm, depth + 1);
        addCut(ax, az, dx, dz, nx, nz, tm, t1, depth + 1);
        return;
      }
      cuts.push({ px0: ax + dx * t0, pz0: az + dz * t0, px1: ax + dx * t1, pz1: az + dz * t1, nx, nz, offset: half + f.slide });
    };
    for (let i = 0; i < c.length; i++) {
      const a = c[i]!;
      const b = c[(i + 1) % c.length]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 1e-3) continue;
      const dx = (b.x - a.x) / len;
      const dz = (b.z - a.z) / len;
      // outward = the blocked side, decided over the whole edge (a vote of its piece midpoints)
      const pieces = Math.max(1, Math.ceil(len / opts.piece));
      let vote = 0;
      for (let k = 0; k < pieces; k++) {
        const tm = ((k + 0.5) / pieces) * len;
        const mx = a.x + dx * tm;
        const mz = a.z + dz * tm;
        vote += Math.sign(opts.outward(mx - dz * probe, mz + dx * probe) - opts.outward(mx + dz * probe, mz - dx * probe));
      }
      const s = vote >= 0 ? 1 : -1;
      const nx = -dz * s;
      const nz = dx * s;
      for (let k = 0; k < pieces; k++) addCut(a.x, a.z, dx, dz, nx, nz, (k / pieces) * len, ((k + 1) / pieces) * len, 0);
    }
    for (let i = 0; i < cuts.length; i++) {
      const p = cuts[i]!;
      const x0 = p.px0 + p.nx * p.offset;
      const z0 = p.pz0 + p.nz * p.offset;
      const ex = p.px1 + p.nx * p.offset;
      const ez = p.pz1 + p.nz * p.offset;
      const len = Math.hypot(ex - x0, ez - z0);
      out.push({ cx: (x0 + ex) / 2, cz: (z0 + ez) / 2, dx: (ex - x0) / len, dz: (ez - z0) / len, length: len, offset: p.offset, connector: false, nx: p.nx, nz: p.nz, contour: ci });
      if (cuts.length < 2) continue;
      // close the joint: from the end of p's centre line to the start of the next piece's
      const q = cuts[(i + 1) % cuts.length]!;
      const sx = q.px0 + q.nx * q.offset;
      const sz = q.pz0 + q.nz * q.offset;
      const d = Math.hypot(sx - ex, sz - ez);
      if (d > WALL_MIN_STEP)
        out.push({ cx: (ex + sx) / 2, cz: (ez + sz) / 2, dx: (sx - ex) / d, dz: (sz - ez) / d, length: d, offset: p.offset, connector: true, nx: p.nx, nz: p.nz, contour: ci });
    }
  });
  return out;
}
