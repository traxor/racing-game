// Pure helper for the city layout: where two building boxes touch side by side, point the same way and their
// road-facing faces step by a few centimetres, pull the protruding face back onto the other one's plane. A car
// sliding along the row then no longer catches on the step (collider and facade are the same box, so both follow).

/** The part of a building the snap reads and moves (CityBuilding fits). Across axis (cos h, -sin h), along (sin h, cos h). */
export interface SnapBox {
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  heading: number;
}

/** Faces closer than this (metres, measured at the seam) are snapped; any further apart they are left alone. */
export const SNAP_MAX_STEP = 0.25;
/** A step this small is already flush. */
const SNAP_MIN_STEP = 1e-4;
/** Face normals within this angle count as parallel. */
export const SNAP_MAX_ANGLE = (2 * Math.PI) / 180;
/** Boxes closer than this at the seam (negative: overlapping) count as touching. */
const SEAM_GAP = 0.05;
/** The two boxes must share at least this much depth behind the faces. */
const MIN_SHARED_DEPTH = 0.5;
/** A snap never shrinks a box below this half extent. */
const MIN_HALF = 1.5;
/** How far in front of a face to look for the road. */
const ROAD_PROBE = 2;
/** Passes over all pairs (the second one normally finds nothing). */
const MAX_PASSES = 6;

export interface SnapStats {
  /** Face pairs that were made coplanar. */
  pairs: number;
  /** The largest face move, metres. */
  maxMove: number;
}

interface Face {
  /** outward unit normal */
  nx: number;
  nz: number;
  /** 0 = across axis, 1 = along axis; sign of the axis */
  axis: 0 | 1;
  sign: 1 | -1;
}

const facesOf = (b: SnapBox): Face[] => {
  const c = Math.cos(b.heading);
  const s = Math.sin(b.heading);
  return [
    { nx: c, nz: -s, axis: 0, sign: 1 },
    { nx: -c, nz: s, axis: 0, sign: -1 },
    { nx: s, nz: c, axis: 1, sign: 1 },
    { nx: -s, nz: -c, axis: 1, sign: -1 },
  ];
};

/** Half extent toward a face (normal direction) and across it (tangent direction). */
const halves = (b: SnapBox, f: Face): { n: number; t: number } =>
  f.axis === 0 ? { n: b.halfWidth, t: b.halfDepth } : { n: b.halfDepth, t: b.halfWidth };

/**
 * Snap near-coplanar road-facing faces of touching boxes, in place: the protruding box's face moves back (its
 * opposite face stays), never toward the road. `roadDistance` is the horizontal distance to the road edge.
 */
export function snapBuildingFaces(boxes: SnapBox[], roadDistance: (x: number, z: number) => number): SnapStats {
  const stats: SnapStats = { pairs: 0, maxMove: 0 };
  // a box that touches two neighbours can change the other seam: repeat until nothing moves
  for (let pass = 0; pass < MAX_PASSES; pass++) if (snapPass(boxes, roadDistance, stats) === 0) break;
  return stats;
}

function snapPass(boxes: SnapBox[], roadDistance: (x: number, z: number) => number, stats: SnapStats): number {
  let moved = 0;
  const reach = (b: SnapBox): number => Math.hypot(b.halfWidth, b.halfDepth);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (Math.hypot(a.x - b.x, a.z - b.z) > reach(a) + reach(b) + SEAM_GAP) continue;
      const fa = facesOf(a);
      const fb = facesOf(b);
      for (const A of fa) {
        for (const B of fb) {
          const dot = A.nx * B.nx + A.nz * B.nz;
          if (dot < Math.cos(SNAP_MAX_ANGLE)) continue;
          const ha = halves(a, A);
          const hb = halves(b, B);
          const tx = -A.nz;
          const tz = A.nx;
          // tangential ranges (in A's tangent) must touch or overlap: boxes side by side
          const ta = a.x * tx + a.z * tz;
          const tb = b.x * tx + b.z * tz;
          const lo = Math.max(ta - ha.t, tb - hb.t);
          const hi = Math.min(ta + ha.t, tb + hb.t);
          if (lo - hi > SEAM_GAP) continue;
          // face offsets along A's normal
          const nA = a.x * A.nx + a.z * A.nz;
          const nB = b.x * A.nx + b.z * A.nz;
          const dA = nA + ha.n;
          const dBc = nB + hb.n;
          // shared depth behind the faces
          const depth = Math.min(dA, dBc) - Math.max(dA - 2 * ha.n, dBc - 2 * hb.n);
          if (depth < MIN_SHARED_DEPTH) continue;
          // B's face line evaluated at the seam (it may be a hair off parallel)
          const tm = (Math.max(lo, hi) + Math.min(lo, hi)) / 2;
          const px = A.nx * dA + tx * tm;
          const pz = A.nz * dA + tz * tm;
          const sB = hb.n - ((px - b.x) * B.nx + (pz - b.z) * B.nz);
          const step = sB / dot; // B's face line along A's normal, relative to A's face line at the seam
          const mag = Math.abs(step);
          if (mag < SNAP_MIN_STEP || mag > SNAP_MAX_STEP) continue;
          // road-facing: stepping out of the face gets nearer the road
          const mx = px;
          const mz = pz;
          if (roadDistance(mx + A.nx * ROAD_PROBE, mz + A.nz * ROAD_PROBE) > roadDistance(mx, mz) - 0.5) continue;
          // the protruding one (further along the outward normal) moves back
          const moveB = step > 0;
          const mover = moveB ? b : a;
          const mf = moveB ? B : A;
          const mh = moveB ? hb : ha;
          if (mh.n - mag / 2 < MIN_HALF) continue;
          const shift = mag / 2;
          // the face moves back by `mag`: the half extent shrinks by half of it and the centre follows
          if (mf.axis === 0) mover.halfWidth -= shift;
          else mover.halfDepth -= shift;
          mover.x -= mf.nx * shift;
          mover.z -= mf.nz * shift;
          stats.pairs++;
          moved++;
          if (mag > stats.maxMove) stats.maxMove = mag;
        }
      }
    }
  }
  return moved;
}
