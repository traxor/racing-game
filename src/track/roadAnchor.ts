// Road anchor (docs/PLAN-v28-respawn.md): the last place a racer was properly on the race route, and where a wrecked car comes
// back from it. Pure: the track queries, the gate window and the blocker lists are arguments (no scene, no DOM, no clock),
// so the sim, the server and a predicting client compute the same spot from the same state.
//
//   anchorSample: once per tick per racer; decides whether this tick is "on the road" (upright, grounded, inside the road edge
//                 on its own deck, in gate order, not in a ramp flight, not on an ice hole / in water) and writes the anchor.
//   respawnSpot:  from an anchor: back off along the road, clamp inside the edge, face the road direction, step back while the
//                 spot is blocked (ramp zone, ice hole, ground hazard, another car), never behind the last passed gate.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import type { Spot } from "../types";
import { rampFlightZone } from "./rampFlight";
import type { NearestResult, TrackLayout } from "./TrackLayout";

/** Where a racer last was on the route: lap distance (0..length), lateral offset (+ right), deck height. (No tick stamp: a client replaying the same ticks from another tick counter must reach a bit-identical state.) */
export interface RoadAnchor {
  dist: number;
  lateral: number;
  y: number;
  /** v31 WP4b: the route piece the racer was on (0 / absent = the main road, 1.. = a route branch); `dist` is the mapped lap distance. */
  piece?: number;
}

/** The track queries the anchor maths use (a TrackLayout satisfies it; unit checks pass a synthetic road). */
export type AnchorTrack = Pick<TrackLayout, "length" | "waypoints" | "halfWidthAt" | "spotAt">;

/** An unwrapped lap-distance interval [from, to] (to >= from; may run past the lap length): where a racer's anchor may lie. */
export interface GateWindow {
  from: number;
  to: number;
}

/** Ramp flight / landing zones as lap-distance intervals (rampFlightZone of every ramp, not wrapped). */
export type FlightZones = readonly (readonly [number, number])[];

/** What the sampler reads of one car this tick. */
export interface AnchorSample {
  x: number;
  y: number;
  z: number;
  /** World up component of the car's up axis (1 = upright). */
  upY: number;
  wheelsGrounded: number;
  wrecked: boolean;
  /** Falling through ice / sunk. */
  sunk: boolean;
  /** Water depth under the car, metres. */
  waterDepth: number;
}

/** Everything about the track and the race the pure functions need. `holeAt(x, z, pad)`: an ice hole (any phase but closed) within `pad` of the point. */
export interface AnchorContext {
  track: AnchorTrack;
  window: GateWindow;
  zones: FlightZones;
  holeAt?: (x: number, z: number, pad: number) => boolean;
  /** v31 Container Port: the route piece a respawn at lap distance `dist` on `piece` should use instead (the lane it would face is shut by a
   *  crane's container and the other lane is open), or -1 to keep `piece`. A car put behind a resting container would wait up to a crane cycle. */
  openRoute?: (piece: number, dist: number) => number;
}

/** A disc a respawn keeps clear of (mine, spike strip, oil slick, barrier). */
export interface BlockerDisc {
  x: number;
  z: number;
  r: number;
}

/** Things a respawn spot must not overlap. */
export interface Blockers {
  /** Other cars (centres, x / z). */
  cars: readonly { x: number; z: number }[];
  discs: readonly BlockerDisc[];
}

export const NO_BLOCKERS: Blockers = { cars: [], discs: [] };

const wrap = (d: number, L: number): number => ((d % L) + L) % L;

/** Index of the waypoint nearest to lap distance `d`. */
export function wpIndexAt(track: AnchorTrack, d: number): number {
  const n = track.waypoints.length;
  return Math.round((wrap(d, track.length) / track.length) * n) % n;
}

/**
 * The lap-distance interval a racer's anchor may lie in: from the last gate it passed in order to the next gate it must cross
 * (the lap line for the last gate). `lastPassed` -1 = still on the grid (the interval starts `startBackM` before the line and
 * ends at the line). The gate order is the anti-shortcut rule: an anchor never lies ahead of the racer's gate state.
 */
export function gateWindow(
  gates: readonly { distance: number }[],
  lastPassed: number,
  next: number,
  length: number,
  startBackM: number = TUNING.respawn.startBackM,
  out: GateWindow = { from: 0, to: 0 },
): GateWindow {
  if (gates.length === 0 || lastPassed < 0) {
    out.from = -startBackM;
    out.to = gates.length === 0 ? length : gates[0]!.distance;
    return out;
  }
  const from = gates[lastPassed]!.distance;
  const to = next === 0 ? length : gates[next]!.distance;
  out.from = from;
  out.to = to > from ? to : to + length;
  return out;
}

/** Offset of lap distance `d` from the start of `w` (0..length). */
export function windowOffset(w: GateWindow, d: number, length: number): number {
  return wrap(d - w.from, length);
}

/** Is `d` within `pad` metres of a ramp flight zone (wrapped)? */
export function inFlightZone(zones: FlightZones, d: number, length: number, pad = 0): boolean {
  for (const [from, to] of zones) {
    const len = to - from + 2 * pad;
    if (wrap(d - (from - pad), length) <= len) return true;
  }
  return false;
}

/** The flight zones of a track's ramps (rampFlightZone with the road grade at each lip, taken from the waypoint heights). */
export function flightZonesOf(track: Pick<TrackLayout, "ramps" | "waypoints" | "length">): FlightZones {
  const out: [number, number][] = [];
  const n = track.waypoints.length;
  const h = track.length / n;
  for (const pose of track.ramps) {
    const spec = pose.spec;
    const i = Math.round(wrap(spec.distance, track.length) / h) % n;
    const a = track.waypoints[i]!.y;
    const b = track.waypoints[(i + 1) % n]!.y;
    out.push(rampFlightZone(spec, { downGrade: (a - b) / h }));
  }
  return out;
}

/**
 * One tick of the anchor rule. `near` = `track.nearest(position, hint)` for this car. Writes `out` and returns true when this
 * tick counts as being on the road; false leaves `out` untouched (the caller keeps the old anchor).
 */
export function anchorSample(near: NearestResult, s: AnchorSample, ctx: AnchorContext, out: RoadAnchor): boolean {
  const R = TUNING.respawn;
  if (s.wrecked || s.sunk || s.upY <= 0.8 || s.wheelsGrounded < 3 || s.waterDepth > R.maxWaterM) return false;
  const hw = ctx.track.halfWidthAt(near.index, near.piece);
  if (Math.abs(near.lateral) > hw - R.edgeMarginM) return false;
  if (Math.abs(s.y - near.height) > R.deckTolM) return false;
  const L = ctx.track.length;
  const dist = wrap(near.progress * L, L);
  const w = ctx.window;
  if (windowOffset(w, dist, L) > w.to - w.from + R.gateSlackM) return false;
  if (inFlightZone(ctx.zones, dist, L)) return false;
  if (ctx.holeAt?.(s.x, s.z, R.hazardClearM)) return false;
  out.dist = dist;
  out.lateral = near.lateral;
  out.y = near.height;
  if (near.piece !== undefined) out.piece = near.piece;
  return true;
}

/** Result of respawnSpot: the spot and where on the route it lies. */
export interface RespawnPick {
  spot: Spot;
  dist: number;
  lateral: number;
  /** The route piece the spot lies on (the anchor's). */
  piece?: number;
  /** How many `backM` steps back from the anchor it took (0 = the plain back-off). */
  steps: number;
}

const tmpCandidates: number[] = [0, 0, 0, 0];

function blocked(spot: Vector3, d: number, ctx: AnchorContext, b: Blockers): boolean {
  const R = TUNING.respawn;
  const L = ctx.track.length;
  if (inFlightZone(ctx.zones, d, L, R.hazardClearM)) return true;
  if (ctx.holeAt?.(spot.x, spot.z, R.hazardClearM)) return true;
  for (const c of b.cars) {
    const dx = c.x - spot.x;
    const dz = c.z - spot.z;
    if (dx * dx + dz * dz < R.clearM * R.clearM) return true;
  }
  for (const h of b.discs) {
    const dx = h.x - spot.x;
    const dz = h.z - spot.z;
    const r = h.r + R.hazardClearM;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

/**
 * Where a wrecked car with `anchor` comes back: `backM` behind the anchor along the road (never behind the window start = the
 * last passed gate), the lateral offset clamped inside the edge margin, facing the road direction. A blocked spot tries the
 * other lateral offsets (as given, the centre, +-half the free width), then steps back in `backM` increments up to `maxBackM`.
 * Returns null when nothing is free (the caller falls back to the last gate / grid slot).
 */
export function respawnSpot(
  anchor: RoadAnchor,
  ctx: AnchorContext,
  blockers: Blockers = NO_BLOCKERS,
): RespawnPick | null {
  const R = TUNING.respawn;
  const L = ctx.track.length;
  const w = ctx.window;
  const anchorOff = windowOffset(w, anchor.dist, L);
  if (anchorOff > w.to - w.from + R.gateSlackM) return null; // the anchor is outside the gate window: stale
  const maxSteps = Math.max(1, Math.round(R.maxBackM / R.backM));
  for (let step = 0; step < maxSteps; step++) {
    let off = anchorOff - R.backM * (step + 1);
    const last = off <= 0;
    if (last) off = 0;
    const d = wrap(w.from + off, L);
    let piece = anchor.piece;
    const alt = ctx.openRoute ? ctx.openRoute(piece ?? 0, d) : -1;
    if (alt >= 0) piece = alt;
    const free = Math.max(0, ctx.track.halfWidthAt(wpIndexAt(ctx.track, d), piece) - R.edgeMarginM);
    const base = Math.max(-free, Math.min(free, anchor.lateral));
    tmpCandidates[0] = base;
    tmpCandidates[1] = 0;
    tmpCandidates[2] = -free * 0.5;
    tmpCandidates[3] = free * 0.5;
    for (let k = 0; k < 4; k++) {
      const lat = tmpCandidates[k]!;
      const spot = ctx.track.spotAt(d, lat, 0, piece);
      if (blocked(spot.position, d, ctx, blockers)) continue;
      return { spot, dist: d, lateral: lat, steps: step, piece };
    }
    if (last) break;
  }
  return null;
}
