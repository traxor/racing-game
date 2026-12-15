// RoadNet: the main road plus its route branches (v31 WP4b) behind the spline queries the track modules use: every road
// pass near a point (`roadHits`), the distance to the nearest road edge and the lap distance of the nearest road point. On a
// map without branches it is the main spline and nothing else. Pure, DOM-free.
import { mapToLap } from "./branches";
import type { BranchRoute } from "./branches";
import { newHit } from "./TrackSpline";
import type { RoadHit, TrackSpline } from "./TrackSpline";
import { TUNING } from "../config/tuning";

function copyHit(d: RoadHit, s: RoadHit): void {
  d.i = s.i;
  d.t = s.t;
  d.dist = s.dist;
  d.lateral = s.lateral;
  d.y = s.y;
  d.hw = s.hw;
  d.bank = s.bank;
  d.cosPitch = s.cosPitch;
  d.s = s.s;
  d.dirX = s.dirX;
  d.dirZ = s.dirZ;
  d.slope = s.slope;
  d.piece = s.piece;
  d.lap = s.lap;
}

export class RoadNet {
  readonly splines: TrackSpline[];
  readonly maxHalfWidth: number;
  private readonly scratch: RoadHit[] = [];
  private readonly one = newHit();

  constructor(
    readonly main: TrackSpline,
    readonly branches: readonly BranchRoute[],
  ) {
    this.splines = [main, ...branches.map((b) => b.spline)];
    this.maxHalfWidth = Math.max(...this.splines.map((s) => s.maxHalfWidth));
  }

  get hasBranches(): boolean {
    return this.branches.length > 0;
  }

  /** Distance from (x, z) to the branch's bounding box (0 inside). */
  private boxDistance(b: BranchRoute, x: number, z: number): number {
    return Math.hypot(Math.max(b.minX - x, 0, x - b.maxX), Math.max(b.minZ - z, 0, z - b.maxZ));
  }

  /** Is (x, z) within `reach` of the branch's bounding box? */
  near(b: BranchRoute, x: number, z: number, reach: number): boolean {
    return x >= b.minX - reach && x <= b.maxX + reach && z >= b.minZ - reach && z <= b.maxZ + reach;
  }

  /** Every distinct road pass within `maxDist` of (x, z), nearest first, over the main road and every branch (see
   *  TrackSpline.roadHits). Branch hits carry `piece` and the mapped `lap`. */
  roadHits(x: number, z: number, maxDist: number, out: RoadHit[]): number {
    let n = this.main.roadHits(x, z, maxDist, out);
    if (this.branches.length === 0) return n;
    const scratch = this.scratch;
    let added = false;
    for (const b of this.branches) {
      if (!this.near(b, x, z, maxDist)) continue;
      const m = b.spline.roadHits(x, z, maxDist, scratch);
      for (let q = 0; q < m; q++) {
        while (out.length <= n) out.push(newHit());
        const h = out[n]!;
        copyHit(h, scratch[q]!);
        h.piece = b.piece;
        h.lap = mapToLap(b, h.s);
        n++;
        added = true;
      }
    }
    if (added) {
      for (let a = 1; a < n; a++) {
        for (let c = a; c > 0 && out[c]!.dist < out[c - 1]!.dist; c--) {
          const tmp = out[c]!;
          out[c] = out[c - 1]!;
          out[c - 1] = tmp;
        }
      }
    }
    return n;
  }

  /** Horizontal distance from (x, z) to the nearest road edge (< 0 on a road), over every piece. */
  distanceToRoad(x: number, z: number, hits: RoadHit[]): number {
    const n = this.roadHits(x, z, this.maxHalfWidth + 24, hits);
    if (n > 0) {
      let best = Infinity;
      for (let q = 0; q < n; q++) {
        const h = hits[q]!;
        best = Math.min(best, h.dist - h.hw);
      }
      return best;
    }
    // far from every road: the nearest centreline point of each piece
    let best = Infinity;
    for (let k = 0; k < this.splines.length; k++) {
      const sp = this.splines[k]!;
      // a branch whose bounding box is already farther than the best edge found cannot be nearer: skip its global search
      if (k > 0 && this.boxDistance(this.branches[k - 1]!, x, z) - sp.maxHalfWidth >= best) continue;
      const { i } = sp.nearestFrame3D(x, 0, z, undefined, 0, true);
      const h = sp.project(x, z, i, this.one);
      best = Math.min(best, h.dist - h.hw);
    }
    return best;
  }

  /** Lap distance of the road point nearest to (x, z) (by the distance to the road edge), mapped on a branch. */
  roadArc(x: number, z: number, hits: RoadHit[]): number {
    const n = this.roadHits(x, z, this.maxHalfWidth + 24, hits);
    if (n > 0) {
      let best = Infinity;
      let arc = 0;
      for (let q = 0; q < n; q++) {
        const h = hits[q]!;
        if (h.dist - h.hw < best) {
          best = h.dist - h.hw;
          arc = h.lap;
        }
      }
      return arc;
    }
    let best = Infinity;
    let arc = 0;
    for (const b of [null, ...this.branches]) {
      const sp = b ? b.spline : this.main;
      if (b && this.boxDistance(b, x, z) - sp.maxHalfWidth >= best) continue;
      const { i } = sp.nearestFrame3D(x, 0, z, undefined, 0, true);
      const h = sp.project(x, z, i, this.one);
      if (h.dist - h.hw < best) {
        best = h.dist - h.hw;
        arc = b ? mapToLap(b, h.s) : h.s;
      }
    }
    return arc;
  }
}

/** Reach (m) within which a branch is searched for a point near its bounding box (TUNING.track.branch.nearM). */
export function branchSearchReach(): number {
  return TUNING.track.branch.nearM;
}
