// Which road an object lies on, for the bots on a map with route branches (v31 WP4b). `piece` of a car, hazard, box, kit or pad is
// the road `track.nearest` found it on: 0 on the shared road, a branch's id on that branch. A bot's own `routePiece` is the branch
// it chose up to `decideM` (220 m) BEFORE the fork, so comparing the two pieces alone drops everything on the shared trunk ahead of
// the fork (a bot that chose a branch would ignore an oil slick, a box or a stopped car there). Only an object that lies inside the
// lap range of a fork, on a road the bot will not drive, is on another road: on the shared road before `from` and after `to` it
// applies to everybody. Near the mouths (`TUNING.ai.route.mouthM` past a fork, before a merge) the two roads lie side by side,
// `nearest` is a toss-up there and cars on either can really touch, so nothing is filtered. Pure, allocation-free.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";

/**
 * Is the object at lap distance `s` (m, mapped lap distance for a branch) on `objPiece` on a road other than the one a bot driving
 * `route` takes there? `route` is the branch piece the bot drives (0 = the main road). False on the shared road (outside every
 * branch's range, the wrap included) and in the mouths.
 */
export function onOtherRoad(track: TrackLayout, s: number, objPiece: number, route: number): boolean {
  const branches = track.branches;
  if (!branches || branches.length === 0) return objPiece !== route;
  const L = track.length;
  const mouth = TUNING.ai.route.mouthM;
  for (let k = 0; k < branches.length; k++) {
    const b = branches[k]!;
    // distance past the fork (wrapped into [0, L)) and the length of the range: inside when the first is below the second
    const span = b.to >= b.from ? b.to - b.from : b.to + L - b.from;
    let past = s - b.from;
    past -= L * Math.floor(past / L);
    if (past >= span) continue; // not in this fork's range: the next one may hold it
    if (past < mouth || span - past < mouth) return false; // the mouths: both roads run side by side
    // between the mouths the road a bot drives there is its branch (when it chose that one), else the main road
    const mine = route === b.piece ? b.piece : 0;
    return objPiece !== mine;
  }
  return false; // the shared road: before a fork, after a merge, between two forks
}

/**
 * The road a world point really lies on (0 = the main road, else a branch's piece): the nearest of every road by distance. A route
 * VIEW's `nearest` answers for its own route only (the main view says 0 for a box on a branch, a branch view says 0 or its own
 * piece), which is what the line wants but not what "which road is this box on" needs. Allocates (setup only: the item-spot cache).
 */
export function truePiece(track: TrackLayout, pos: Parameters<TrackLayout["nearest"]>[0]): number {
  const branches = track.branches;
  if (!branches || branches.length === 0 || !track.nearestOnPiece) return track.nearest(pos).piece ?? 0;
  let best = Infinity;
  let piece = 0;
  for (let p = 0; p <= branches.length; p++) {
    const r = track.nearestOnPiece(pos, p);
    const dy = pos.y - r.height; // a road on another level (a bridge over a branch) is not the road the point lies on
    const d = r.distance * r.distance + dy * dy;
    if (d < best) {
      best = d;
      piece = p;
    }
  }
  return piece;
}
