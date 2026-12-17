// Keeps the ground out of the road. A height grid (2-24 m cells) is only right at its points: between them its flat triangles
// cut through a road that dips, banks or curves, and the ground stands in the lanes. This pass checks the road's own surface
// against the triangles and lowers the corners of every triangle that comes closer than `gap` under it, as little as needed.
// It only ever lowers, and a grid that is already clear is not touched. Pure, deterministic, DOM-free.
import type { Sliced } from "../core/slicing";
import type { TrackSpline } from "./TrackSpline";

/** A square-cell height grid: point (ix, iz) at (x0 + ix * cell, z0 + iz * cell), triangles split along the b-c diagonal. */
export interface GroundGrid {
  x0: number;
  z0: number;
  cell: number;
  /** Points per side. */
  n: number;
  get(ix: number, iz: number): number;
  set(ix: number, iz: number, h: number): void;
}

/** A row-major grid over a heights array. */
export function arrayGrid(heights: Float32Array, n: number, x0: number, z0: number, cell: number): GroundGrid {
  return {
    x0,
    z0,
    cell,
    n,
    get: (ix, iz) => heights[iz * n + ix]!,
    set: (ix, iz, h) => {
      heights[iz * n + ix] = h;
    },
  };
}

/** Sweeps over the road samples that were too high; each sweep fixes them one by one, which can lift none. */
const MAX_SWEEPS = 24;
const DONE = 1e-3;

/** Lowers `grid` to at least `gap` metres under the roads of `splines`; returns how many road samples needed it. Resumable
 *  (core/slicing.ts). */
export function* clearRoadGen(grid: GroundGrid, splines: readonly TrackSpline[], gap: number): Sliced<number> {
  const { x0, z0, cell, n } = grid;
  const step = Math.min(0.5, cell / 4); // between road samples, both ways
  // the samples that are too high: x, z in cells, the allowed height
  const bad: number[] = [];
  /** Lowers the triangle under a sample to `cap` there (the smallest change of its three corners); returns by how much it was over. */
  const fix = (gx: number, gz: number, cap: number, apply: boolean): number => {
    const ix = Math.min(n - 2, Math.floor(gx));
    const iz = Math.min(n - 2, Math.floor(gz));
    const fx = gx - ix;
    const fz = gz - iz;
    const low = fx + fz <= 1;
    // corners: b = (1, 0) and c = (0, 1) are in both triangles, the third is a = (0, 0) or d = (1, 1)
    const wb = low ? fx : 1 - fz;
    const wc = low ? fz : 1 - fx;
    const wo = 1 - wb - wc;
    const o = low ? 0 : 1;
    const hb = grid.get(ix + 1, iz);
    const hc = grid.get(ix, iz + 1);
    const ho = grid.get(ix + o, iz + o);
    const over = hb * wb + hc * wc + ho * wo - cap;
    if (over <= 0 || !apply) return over;
    const k = over / (wb * wb + wc * wc + wo * wo);
    if (wb > 0) grid.set(ix + 1, iz, hb - k * wb);
    if (wc > 0) grid.set(ix, iz + 1, hc - k * wc);
    if (wo > 0) grid.set(ix + o, iz + o, ho - k * wo);
    return over;
  };
  for (const sp of splines) {
    const last = sp.closed ? sp.count : sp.count - 1;
    const subs = Math.max(1, Math.ceil(sp.ds / step)); // between two frames the ribbon is flat
    for (let i = 0; i < last; i++) {
      if (i % 500 === 0) yield;
      const j = sp.wrap(i + 1);
      const m = Math.max(2, Math.ceil((2 * Math.max(sp.hw[i]!, sp.hw[j]!)) / step));
      for (let u = 0; u < subs; u++) {
        const t = u / subs;
        const s = 1 - t;
        const hw0 = sp.hw[i]!;
        const hw1 = sp.hw[j]!;
        for (let q = 0; q <= m; q++) {
          const side = (2 * q) / m - 1;
          const l0 = side * hw0 * s;
          const l1 = side * hw1 * t;
          const gx = (sp.px[i]! * s + sp.px[j]! * t + sp.rx[i]! * l0 + sp.rx[j]! * l1 - x0) / cell;
          const gz = (sp.pz[i]! * s + sp.pz[j]! * t + sp.rz[i]! * l0 + sp.rz[j]! * l1 - z0) / cell;
          if (gx < 0 || gz < 0 || gx > n - 1 || gz > n - 1) continue;
          const cap = sp.py[i]! * s + sp.py[j]! * t + sp.ry[i]! * l0 + sp.ry[j]! * l1 - gap;
          if (fix(gx, gz, cap, false) > 0) bad.push(gx, gz, cap);
        }
      }
    }
  }
  for (let sweep = 0; sweep < MAX_SWEEPS && bad.length > 0; sweep++) {
    yield;
    let worst = 0;
    for (let k = 0; k < bad.length; k += 3) worst = Math.max(worst, fix(bad[k]!, bad[k + 1]!, bad[k + 2]!, true));
    if (worst < DONE) break;
  }
  return bad.length / 3;
}
