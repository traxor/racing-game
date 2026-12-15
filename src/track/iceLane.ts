// iceLane: the ploughed ice lane as a chain of straight segments in world xz, for the road shader (scenery/TrackShadingPlugin
// "ice" look): the fragment shader has no arc distance, so it tests its world position against these segments.
// Pure (no Babylon, no DOM).
import type { SurfaceRange } from "../maps/types";
import { surfaceAtDistance } from "./arcRanges";

export interface IceLaneSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  /** Half-width of the road over the segment, metres. */
  hw: number;
  /** 1 when no neighbouring segment continues at this end (a ploughed edge: the ice ends square there), else 0. */
  capA: number;
  capB: number;
}

/** Most segments the shader takes (uniform array size). */
export const MAX_ICE_SEGMENTS = 64;

/** Frame data the chain is built from (TrackSpline-like: position and half-width per frame, `ds` metres apart). */
export interface IceLaneSource {
  count: number;
  ds: number;
  length: number;
  px: ArrayLike<number>;
  pz: ArrayLike<number>;
  hw: ArrayLike<number>;
}

/**
 * Chain of `step`-metre segments over the road's ice ranges (frames classified like the road colliders: by the segment
 * midpoint). A run that is longer than MAX_ICE_SEGMENTS x step is coarsened so the whole run still fits.
 */
export function iceLaneSegments(
  src: IceLaneSource,
  surfaces: readonly SurfaceRange[],
  step = 12,
  kind: SurfaceRange["kind"] = "ice",
): IceLaneSegment[] {
  const out: IceLaneSegment[] = [];
  const K = src.count;
  const iceAt = (k: number): boolean => surfaceAtDistance(surfaces, (k + 0.5) * src.ds, src.length) === kind;
  let total = 0;
  for (let k = 0; k < K; k++) if (iceAt(k)) total++;
  const stride = Math.max(1, Math.round(step / src.ds), Math.ceil(total / MAX_ICE_SEGMENTS));
  let k = 0;
  while (k < K) {
    if (!iceAt(k)) {
      k++;
      continue;
    }
    let e = k;
    while (e < K && iceAt(e)) e++;
    // run of ice frames [k, e): frame k .. frame e are its points
    const first = out.length;
    for (let a = k; a < e; a += stride) {
      const b = Math.min(e, a + stride);
      const hw = (src.hw[a % K]! + src.hw[b % K]!) / 2;
      out.push({
        ax: src.px[a % K]!,
        az: src.pz[a % K]!,
        bx: src.px[b % K]!,
        bz: src.pz[b % K]!,
        hw,
        capA: 0,
        capB: 0,
      });
    }
    if (out.length > first) {
      out[first]!.capA = 1;
      out[out.length - 1]!.capB = 1;
    }
    k = e;
  }
  return out;
}

/** The shader's uniform data: per segment two vec4 (ax, az, bx, bz) and (hw, capA, capB, 0), zero-padded (hw 0 ends the
 *  loop), and the lane's padded world bounds (minX, minZ, maxX, maxZ) that gate the loop. */
export function packIceLane(segs: readonly IceLaneSegment[]): {
  data: Float32Array;
  bounds: [number, number, number, number];
} {
  const data = new Float32Array(MAX_ICE_SEGMENTS * 8);
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  let maxHw = 0;
  segs.slice(0, MAX_ICE_SEGMENTS).forEach((s, i) => {
    data.set([s.ax, s.az, s.bx, s.bz, s.hw, s.capA, s.capB, 0], i * 8);
    minX = Math.min(minX, s.ax, s.bx);
    maxX = Math.max(maxX, s.ax, s.bx);
    minZ = Math.min(minZ, s.az, s.bz);
    maxZ = Math.max(maxZ, s.az, s.bz);
    maxHw = Math.max(maxHw, s.hw);
  });
  const pad = maxHw + 2;
  return { data, bounds: [minX - pad, minZ - pad, maxX + pad, maxZ + pad] };
}
