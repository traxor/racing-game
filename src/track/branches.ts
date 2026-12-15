// Route branches (v31 WP4b, docs/PLAN-v31-maps.md "Changing course"): pure maths of a second road between two lap
// distances of the main road. A branch is an open TrackSpline that starts and ends on the main road (same position,
// height, width, bank and direction, so the junctions blend). The lap distance of a car on a branch is the MAPPED
// distance `from + (arc / branch length) * (to - from)`: positions, gaps and standings stay comparable between the
// routes, and the gates, the race manager and the bots all work in that one coordinate. Piece ids: 0 = the main road,
// 1.. = branch index + 1. No scene, no DOM.
import type { ControlPoint, RouteBranchSpec } from "../maps/types";
import { TrackSpline } from "./TrackSpline";
import type { Frame } from "./TrackSpline";
import type { Checkpoint } from "./TrackLayout";
import { TUNING } from "../config/tuning";

/** The id a course phase uses for the main road ("close the main route": a bot choosing at a fork must not take it). Not a branch id. */
export const MAIN_ROUTE_ID = "main";

/** The most branches a map may have (no nesting, ranges apart). */
export const MAX_BRANCHES = 3;

/** One built branch. */
export interface BranchRoute {
  /** Index in `MapDefinition.branches`; the piece id is `index + 1`. */
  readonly index: number;
  readonly piece: number;
  readonly id: string;
  readonly spec: RouteBranchSpec;
  /** The open road. */
  readonly spline: TrackSpline;
  /** Main lap distances of the fork and the merge. */
  readonly from: number;
  readonly to: number;
  /** `to - from`. */
  readonly span: number;
  /** Arc length of the branch, metres. */
  readonly length: number;
  /** The junction run (m): the first / last `j` metres of the branch are the main road's own distance, 1:1. */
  readonly j: number;
  /** Horizontal bounding box of the branch road (centreline), grown by its widest half-width. */
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * Checks the built branches' lengths against the main road they replace (`TUNING.track.branch.minLenRatio`): a branch must be
 * neither a tiny shortcut nor a huge detour, `length / span` within [minLenRatio, 1 / minLenRatio], or the mapped lap distance
 * stretches too far for standings and gaps. Returns a problem text or null.
 */
export function branchLengthProblem(routes: readonly { id: string; length: number; span: number }[]): string | null {
  const min = TUNING.track.branch.minLenRatio;
  for (const b of routes) {
    const ratio = b.length / Math.max(1e-6, b.span);
    if (ratio < min || ratio > 1 / min)
      return `branch ${b.id} is ${b.length.toFixed(0)} m for ${b.span.toFixed(0)} m of main road (ratio ${ratio.toFixed(2)}, allowed ${min}..${(1 / min).toFixed(2)})`;
  }
  return null;
}

/** Validates the branch list of a map against its lap length; returns a problem text or null. */
export function branchProblem(specs: readonly RouteBranchSpec[], lapLength: number): string | null {
  if (specs.length > MAX_BRANCHES) return `more than ${MAX_BRANCHES} branches`;
  const ids = new Set<string>();
  for (const b of specs) {
    if (ids.has(b.id) || b.id === MAIN_ROUTE_ID) return `duplicate or reserved branch id ${b.id}`;
    ids.add(b.id);
    if (!(b.from >= 0 && b.to > b.from && b.to <= lapLength)) return `branch ${b.id}: bad range ${b.from}..${b.to}`;
    if (b.points.length < 2) return `branch ${b.id}: needs at least 2 control points`;
  }
  const sorted = [...specs].sort((a, b) => a.from - b.from);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i]!.from < sorted[i - 1]!.to)
      return `branches ${sorted[i - 1]!.id} and ${sorted[i]!.id} overlap (nested)`;
  return null;
}

/** The main road's control point at lap distance `d`, plus `along` metres along its 3D tangent (the junction run). */
function mainPoint(main: TrackSpline, d: number, along: number, hwOverride?: number): ControlPoint {
  const f: Frame = main.frame(d);
  return {
    x: f.x + f.tx * along,
    y: f.y + f.ty * along,
    z: f.z + f.tz * along,
    halfWidth: hwOverride ?? f.hw,
    bank: f.bank,
  };
}

/** Builds one branch: the main road's frame at `from`, a run along its tangent, the interior points, the run into the
 *  merge and the main road's frame at `to` (plus a phantom point past each end that fixes the end tangents). */
export function buildBranch(
  spec: RouteBranchSpec,
  index: number,
  main: TrackSpline,
  defaultHalfWidth: number,
): BranchRoute {
  const j = spec.junction ?? TUNING.track.branch.junctionM;
  const interiorHw = spec.halfWidth ?? defaultHalfWidth;
  const pts: ControlPoint[] = [];
  pts.push(mainPoint(main, spec.from, -j)); // phantom: only steers the tangent at the fork
  pts.push(mainPoint(main, spec.from, 0));
  pts.push({ ...mainPoint(main, spec.from, j), halfWidth: main.frame(spec.from).hw });
  for (const p of spec.points) pts.push({ ...p, halfWidth: p.halfWidth ?? interiorHw });
  pts.push({ ...mainPoint(main, spec.to, -j), halfWidth: main.frame(spec.to).hw });
  pts.push(mainPoint(main, spec.to, 0));
  pts.push(mainPoint(main, spec.to, j)); // phantom
  const spline = new TrackSpline(pts, defaultHalfWidth, true);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let k = 0; k < spline.count; k++) {
    minX = Math.min(minX, spline.px[k]!);
    maxX = Math.max(maxX, spline.px[k]!);
    minZ = Math.min(minZ, spline.pz[k]!);
    maxZ = Math.max(maxZ, spline.pz[k]!);
  }
  const g = spline.maxHalfWidth;
  return {
    index,
    piece: index + 1,
    id: spec.id,
    spec,
    spline,
    from: spec.from,
    to: spec.to,
    span: spec.to - spec.from,
    length: spline.length,
    j,
    minX: minX - g,
    maxX: maxX + g,
    minZ: minZ - g,
    maxZ: maxZ + g,
  };
}

/** Mapped (main) lap distance of arc length `s` on branch `b`. */
export function mapToLap(b: Pick<BranchRoute, "from" | "span" | "length" | "j">, s: number): number {
  // the junction runs (the road beside the main road at the fork and the merge) map 1:1, so a car there has the same
  // lap distance on either road; the stretch between them maps linearly onto the rest of the range
  const j = b.j;
  if (s <= j) return b.from + Math.max(s, 0);
  if (s >= b.length - j) return b.from + b.span - (b.length - Math.min(s, b.length));
  return b.from + j + ((s - j) / (b.length - 2 * j)) * (b.span - 2 * j);
}

/** Arc length on branch `b` at main lap distance `d` (clamped to the branch). */
export function arcOfLap(b: Pick<BranchRoute, "from" | "span" | "length" | "j">, d: number): number {
  const j = b.j;
  const x = d - b.from;
  if (x <= j) return Math.max(x, 0);
  if (x >= b.span - j) return b.length - (b.span - Math.min(x, b.span));
  return j + ((x - j) / (b.span - 2 * j)) * (b.length - 2 * j);
}

/** The branch whose range holds main lap distance `d` (open at the ends: strictly inside), or null. */
export function branchAtLap(branches: readonly BranchRoute[], d: number): BranchRoute | null {
  for (const b of branches) if (d > b.from && d < b.to) return b;
  return null;
}

/** The twin of gate `g` on branch `b` (same index and lap distance, the branch road's position and heading). */
export function twinGate(g: Checkpoint, b: BranchRoute, margin: number): Checkpoint {
  const f = b.spline.frame(arcOfLap(b, g.distance));
  return {
    index: g.index,
    distance: g.distance,
    x: f.x,
    y: f.y,
    z: f.z,
    heading: f.heading,
    halfSpan: f.hw + margin,
    piece: b.piece,
  };
}

/** Gates strictly inside a branch's range get a twin on that branch (`alts`): passing the gate or any twin counts. Gate 0
 *  (the line) is always main-only. A gate outside every range is crossed by every route, so it needs no twin. */
export function pairGates(gates: Checkpoint[], branches: readonly BranchRoute[], margin: number): void {
  for (const g of gates) {
    if (g.index === 0) continue;
    for (const b of branches) {
      if (g.distance <= b.from || g.distance >= b.to) continue;
      (g.alts ??= []).push(twinGate(g, b, margin));
    }
  }
}

/** Subtracts `cuts` from the barrier setting (true / false / a list of arc ranges): a barrier that would wall a fork or a
 *  merge off stops short of it. Returns the setting unchanged when there is nothing to cut. */
export function barriersWithGaps(
  barriers: boolean | readonly { from: number; to: number }[],
  lap: number,
  cuts: readonly { from: number; to: number }[],
): boolean | { from: number; to: number }[] {
  if (barriers === false || cuts.length === 0)
    return barriers === true || barriers === false ? barriers : [...barriers];
  let ranges: { from: number; to: number }[] =
    barriers === true ? [{ from: 0, to: lap }] : barriers.map((r) => ({ ...r }));
  for (const c of cuts) {
    const next: { from: number; to: number }[] = [];
    for (const r of ranges) {
      if (c.to <= r.from || c.from >= r.to) {
        next.push(r);
        continue;
      }
      if (c.from > r.from) next.push({ from: r.from, to: c.from });
      if (c.to < r.to) next.push({ from: c.to, to: r.to });
    }
    ranges = next;
  }
  return ranges;
}

/** The main road's barrier gaps at the forks and merges of `branches`: [from - back, from + openM] and [to - openM, to + back]. */
export function forkBarrierCuts(branches: readonly BranchRoute[]): { from: number; to: number }[] {
  const T = TUNING.track.branch;
  const out: { from: number; to: number }[] = [];
  for (const b of branches) {
    out.push({ from: b.from - T.barrierBackM, to: b.from + T.barrierOpenM });
    out.push({ from: b.to - T.barrierOpenM, to: b.to + T.barrierBackM });
  }
  return out;
}
