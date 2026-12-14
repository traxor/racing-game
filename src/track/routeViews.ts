// Route views (v31 WP4b, docs/PLAN-v31-maps.md "Changing course"): one full lap of a map with route branches as a plain
// TrackLayout. The view of piece p is the main road with the range of branch p replaced by that branch: the waypoint at
// lap index i of a replaced stretch lies on the branch at the same FRACTION of its length (the mapped lap distance, see
// track/branches.ts), so the view has the same waypoint count and the same index <-> lap distance mapping as the track.
// Everything that reads a lap as a closed loop of waypoints (the racing line, the speed profile, the drift plan, the
// controller, tactics, recovery, the autopilot) works on a view unchanged, and a bot on a branch simply drives the view of
// that branch. View 0 is the main route (branches excluded from `nearest`).
//
// Waypoint spacing in a replaced stretch is (branch length / main length) x ~5 m: the maps keep the ratio inside
// [TUNING.track.branch.minLenRatio, 1 / minLenRatio] (a unit check). Pure and DOM-free (no scene). Views are cached per track.
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Checkpoint, LaneClosure, NearestResult, TrackLayout } from "./TrackLayout";
import type { RoadSurfaceKind } from "../maps/types";
import type { Spot } from "../types";

const cache = new WeakMap<TrackLayout, TrackLayout[]>();

/** Does this layout have route branches? */
export function hasBranches(track: TrackLayout): boolean {
  return (track.branches?.length ?? 0) > 0 && track.nearestOnPiece !== undefined;
}

const phaseCache = new WeakMap<TrackLayout, Map<string, TrackLayout>>();

/**
 * The view of route `piece` (0 = the main road, 1.. = a branch) of `track`; `track` itself when it has no branches.
 * `closures` (a course phase's closed lane spans, v31 WP4a) give a variant of that view whose racing line stays out of
 * them: cached per closure set (`key`, from `closureKey`).
 */
export function routeView(
  track: TrackLayout,
  piece: number,
  closures?: readonly LaneClosure[],
  key = "",
): TrackLayout {
  let base = track;
  if (hasBranches(track)) {
    let views = cache.get(track);
    if (!views) {
      views = [];
      for (let p = 0; p <= track.branches!.length; p++) views.push(buildView(track, p));
      cache.set(track, views);
    }
    base = views[Math.min(Math.max(piece, 0), views.length - 1)]!;
  }
  if (!closures || closures.length === 0) return base;
  let perBase = phaseCache.get(base);
  if (!perBase) {
    perBase = new Map();
    phaseCache.set(base, perBase);
  }
  const k = `${hasBranches(track) ? piece : 0}|${key}`;
  let v = perBase.get(k);
  if (!v) {
    const o = Object.create(base) as Record<string | symbol, unknown>;
    // a closure counts for this route: on its own piece, or on the main road outside the stretch this view replaces
    const vp = hasBranches(track) ? piece : 0;
    const br = vp > 0 ? track.branches!.find((b) => b.piece === vp) : undefined;
    o.laneClosures = closures.filter(
      (c) => c.piece === vp || (c.piece === 0 && !(br && c.to > br.from && c.from < br.to)),
    );
    v = o as unknown as TrackLayout;
    perBase.set(k, v);
  }
  return v;
}

/** The piece of the view's own route (0 for a view of the main road). Views remember it for the consumers that need it. */
export const VIEW_PIECE = Symbol("routeViewPiece");

function buildView(track: TrackLayout, piece: number): TrackLayout {
  const v = Object.create(track) as Record<string | symbol, unknown>;
  v[VIEW_PIECE] = piece;
  const br = piece > 0 ? track.branches!.find((b) => b.piece === piece)! : null;
  const n = track.waypoints.length;
  const L = track.length;
  const spacing = L / n;
  const inRange = (d: number): boolean => br !== null && d > br.from && d < br.to;

  if (br) {
    const wps: Vector3[] = [];
    for (let i = 0; i < n; i++) {
      const d = i * spacing;
      wps.push(inRange(d) ? track.spotAt(d, 0, 0, piece).position : track.waypoints[i]!);
    }
    v.waypoints = wps;
  }
  v.halfWidthAt = (index: number, pc?: number): number => {
    if (pc !== undefined) return track.halfWidthAt(index, pc);
    return inRange(index * spacing) ? track.halfWidthAt(index, piece) : track.halfWidthAt(index, 0);
  };
  v.spotAt = (distance: number, lateral: number, headingOffset?: number, pc?: number): Spot =>
    track.spotAt(distance, lateral, headingOffset ?? 0, pc ?? (inRange(distance) ? piece : 0));
  v.surfaceAt = (distance: number, pc?: number): RoadSurfaceKind =>
    track.surfaceAt(distance, pc ?? (inRange(distance) ? piece : 0));
  v.checkpoints = track.checkpoints.map((g): Checkpoint => {
    if (!br || !g.alts) return g;
    const twin = g.alts.find((a) => a.piece === piece);
    return twin ? { ...twin, alts: undefined } : g;
  });
  // the nearest point on THIS route: the main road outside the replaced range, the branch inside it
  v.nearest = (position: Vector3, hint?: number): NearestResult => {
    const rm = track.nearestOnPiece!(position, 0, hint);
    if (!br) return rm;
    const rb = track.nearestOnPiece!(position, piece);
    const lapMain = rm.progress * L;
    // the main road between the fork and the merge is the OTHER route: only the branch counts there
    if (lapMain > br.from && lapMain < br.to) return rb;
    return rb.distance < rm.distance ? rb : rm;
  };
  v.nearestOnPiece = (position: Vector3, pc: number, hint?: number): NearestResult =>
    track.nearestOnPiece!(position, pc, hint);
  return v as unknown as TrackLayout;
}

/** The route piece a view stands for (0 for the main road, and for a layout that is not a view). */
export function viewPiece(track: TrackLayout): number {
  return ((track as unknown as Record<symbol, unknown>)[VIEW_PIECE] as number | undefined) ?? 0;
}
