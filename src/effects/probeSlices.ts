// Pure schedule of the car reflection cube's sliced refresh (CarReflectionProbe): a cycle of `n` render frames draws
// the six faces once, `6 / n` of them per frame, instead of all six in every n-th frame.
//
// Face order (ReflectionProbe: 0 +x, 1 -x, 2 -y, 3 +y, 4 +z, 5 -z): the four side faces are the costly ones (road,
// scenery, cars), up sees only the sky, down the road, so a slice pairs a side face with a vertical one where it can.
// Face 5 is LAST on purpose: Babylon builds the cube's mip chain after face 5, so the chain is made once per cycle,
// when the cycle completes, and never from a half-finished cube.

/** Faces in the order the slices take them. */
export const FACE_ORDER: readonly number[] = [0, 3, 4, 2, 1, 5];

/** Cycle length (frames) for a requested refresh interval: 1..6, rounded; never longer than asked. */
export function cycleFrames(every: number): number {
  if (!(every >= 1)) return 1;
  return Math.min(6, Math.floor(every + 0.5));
}

export interface ProbeSlice {
  /** Faces to draw this frame, ascending (face 5 is therefore last in the cycle's final slice). */
  faces: number[];
  /** First slice of a cycle: the origin is captured here and held until `end`. */
  start: boolean;
  /** Last slice of a cycle: the mip chain is built (face 5 is in it) and the cube is complete. */
  end: boolean;
}

/**
 * The slice of render number `frame` (0, 1, 2 ... counting probe renders) for an interval of `every`. Faces are spread
 * evenly (every 4: 1, 2, 1, 2 faces), so the average is 6 / every faces per frame and a cycle is exactly cycleFrames long.
 */
export function probeSlice(frame: number, every: number): ProbeSlice {
  const n = cycleFrames(every);
  const i = ((Math.floor(frame) % n) + n) % n;
  const from = Math.floor((6 * i) / n);
  const to = Math.floor((6 * (i + 1)) / n);
  const faces = FACE_ORDER.slice(from, to).sort((a, b) => a - b);
  return { faces, start: i === 0, end: i === n - 1 };
}
