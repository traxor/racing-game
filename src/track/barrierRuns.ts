// Barrier / bridge parapet runs, shared by the visual strips and the colliders of TrackBuilder.buildBarriers, so the
// invisible walls can never overhang or diverge from the drawn ones (pure, DOM-free).

/** A stretch of frames a..b (inclusive; b is the first frame of the next state) with one look: parapet or barrier. */
export interface BarrierRun {
  a: number;
  b: number;
  /** 1 = bridge parapet (follows the flare), 0 = plain barrier. */
  kind: 0 | 1;
}

/** One collider box inside a run: frames i0..i1, with `openA` / `openB` set where a neighbouring box of the same
 *  run continues (only there the box overlaps, so a sliding car finds no seam). */
export interface BarrierBox {
  i0: number;
  i1: number;
  openA: boolean;
  openB: boolean;
}

/** The runs of one side: every maximal stretch of equal (bridge, wanted) that has a wall at all. */
export function barrierRuns(isBridge: ArrayLike<number>, want: ArrayLike<number>, K: number): BarrierRun[] {
  const runs: BarrierRun[] = [];
  let a = 0;
  while (a < K) {
    const kind = isBridge[a]!;
    const wanted = want[a]!;
    let b = a;
    while (b < K && isBridge[b + 1] === kind && want[b + 1] === wanted) b++;
    b = Math.min(K, b + 1);
    if (wanted || kind) runs.push({ a, b, kind: kind ? 1 : 0 });
    a = b;
  }
  return runs;
}

/** Signed lateral offset of the wall's inner face at a frame: the half width, plus the flare on a parapet. */
export function barrierLateral(kind: 0 | 1, side: number, hw: number, flare: number): number {
  return side * (hw + (kind ? flare : 0));
}

/** Boxes of at most `step` frames from a to b (the last one shorter). */
export function barrierBoxes(run: BarrierRun, step: number): BarrierBox[] {
  const boxes: BarrierBox[] = [];
  for (let i = run.a; i < run.b; i += step) {
    const i1 = Math.min(run.b, i + step);
    boxes.push({ i0: i, i1, openA: i > run.a, openB: i1 < run.b });
  }
  return boxes;
}

/** Shape numbers of a wall piece's chamfers (TUNING.track.build). */
export interface BarrierChamfer {
  /** m past the joint along the chord. */
  length: number;
  /** m the road-facing face recedes over the chamfer. */
  drop: number;
  /** m the back face recedes (smaller: the wall is thin). */
  backDrop: number;
}

/** Plan-view outline of a wall piece in its own frame (m; origin at the chord's centre, z along the chord, x positive away
 *  from the road, so the road-facing face is x = -thickness/2 and spans exactly z = -len/2..len/2). An end that meets a
 *  neighbour (open) continues past the joint as a shallow chamfer receding behind the neighbour's road-facing face, so a
 *  car sliding along the run never meets an end face; a run's own end is flat. Counter-clockwise seen from +y, as
 *  [x, z] pairs, convex. */
export function barrierPiecePlan(
  len: number,
  thickness: number,
  openA: boolean,
  openB: boolean,
  ch: BarrierChamfer,
): [number, number][] {
  const h = len / 2;
  const t = thickness / 2;
  const pts: [number, number][] = [];
  // road face from the a end to the b end, then around the b end, the back face back to the a end
  if (openA) pts.push([-t + ch.drop, -h - ch.length]);
  pts.push([-t, -h]);
  pts.push([-t, h]);
  if (openB) pts.push([-t + ch.drop, h + ch.length]);
  if (openB) pts.push([t - ch.backDrop, h + ch.length]);
  pts.push([t, h]);
  pts.push([t, -h]);
  if (openA) pts.push([t - ch.backDrop, -h - ch.length]);
  return pts;
}

/** The piece's hull vertices (flat x,y,z; y from -height/2 to height/2) in the frame of {@link barrierPiecePlan}. */
export function barrierPieceHull(
  len: number,
  thickness: number,
  height: number,
  openA: boolean,
  openB: boolean,
  ch: BarrierChamfer,
): number[] {
  const out: number[] = [];
  for (const y of [-height / 2, height / 2])
    for (const [x, z] of barrierPiecePlan(len, thickness, openA, openB, ch)) out.push(x, y, z);
  return out;
}
