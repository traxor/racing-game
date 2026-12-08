// Pure helper for SkidMarks: which slots of a ring buffer were written, as at most two contiguous ranges
// (so a frame's writes upload as one or two small sub-ranges instead of the whole buffer).

/** Fills `out` = [start0, count0, start1, count1] for `count` slots written from `start` in a ring of `max`;
 *  returns the number of ranges (0, 1 or 2). Consecutive writes only (the ring head advances by one). */
export function ringRanges(start: number, count: number, max: number, out: Int32Array | number[]): number {
  if (count <= 0 || max <= 0) return 0;
  if (count >= max) {
    out[0] = 0;
    out[1] = max;
    return 1;
  }
  const s = ((start % max) + max) % max;
  if (s + count <= max) {
    out[0] = s;
    out[1] = count;
    return 1;
  }
  out[0] = s;
  out[1] = max - s;
  out[2] = 0;
  out[3] = count - (max - s);
  return 2;
}
