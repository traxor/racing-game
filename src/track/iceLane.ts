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
export function iceLaneSegments(src: IceLaneSource, surfaces: readonly SurfaceRange[], step = 12): IceLaneSegment[] {
  const out: IceLaneSegment[] = [];
  const K = src.count;
  const iceAt = (k: number): boolean => surfaceAtDistance(surfaces, (k + 0.5) * src.ds, src.length) === "ice";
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
      out.push({ ax: src.px[a % K]!, az: src.pz[a % K]!, bx: src.px[b % K]!, bz: src.pz[b % K]!, hw, capA: 0, capB: 0 });
    }
    if (out.length > first) {
      out[first]!.capA = 1;
      out[out.length - 1]!.capB = 1;
    }
    k = e;
  }
  return out;
}
