// Pure scheduling helpers for the scenery / city visibility passes (docs/PLAN-v9-performance.md WP2.4).
// A pass over N items is split over `every` frames: frame k visits [start, end) so each item is visited exactly
// once per cycle, with no frame doing more than ceil(N / every) items.

/** The half-open item range visited on `phase` (0..every-1) of a cycle over `count` items. */
export function sliceRange(count: number, phase: number, every: number): { start: number; end: number } {
  const p = ((phase % every) + every) % every;
  return { start: Math.floor((count * p) / every), end: Math.floor((count * (p + 1)) / every) };
}

/** True when the camera moved more than `limit` metres (horizontally) since the last frame: teleport / reset / cut. */
export function cameraJumped(lx: number, lz: number, x: number, z: number, limit: number): boolean {
  return Math.hypot(x - lx, z - lz) > limit;
}

/** Camera movement per frame above this (m) forces a full visibility pass (about 540 km/h at 60 fps). */
export const JUMP_LIMIT = 40;

/** Shadow caster adds/removes applied per frame (one op = one chunk group or city item). */
export const CASTER_OPS_PER_FRAME = 8;
