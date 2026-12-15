// Checkpoints: gate generation from the spline and the deterministic gate-crossing test. Pure maths
// (no Babylon, no DOM), shared by the Track (headless and browser), RaceManager and the gate visuals.
import { TUNING } from "../config/tuning";
import type { MapDefinition, RampSpec } from "../maps/types";
import { rampFlightZone } from "./rampFlight";
import { jumpZones, planJumps } from "./jumps";
import type { Checkpoint } from "./TrackLayout";
import type { TrackSpline } from "./TrackSpline";

/** Gate at arc distance s (wrapped into the lap). */
function gateAt(spline: TrackSpline, index: number, s: number): Checkpoint {
  const f = spline.frame(s);
  return {
    index,
    distance: ((s % spline.length) + spline.length) % spline.length,
    x: f.x,
    y: f.y,
    z: f.z,
    heading: f.heading,
    halfSpan: f.hw + TUNING.race.checkpoints.margin,
  };
}

/** Number of gates besides the start/finish line for a lap of length L. */
export function gateCountFor(L: number): number {
  const c = TUNING.race.checkpoints;
  return Math.min(c.maxGates, Math.max(c.minGates, Math.round(L / c.metresPerGate)));
}

/** Gap between a shifted gate and the ramp flight zone it was moved out of, metres. */
const ZONE_GAP = 3;

/** Flight zones [from, to] of the map's ramps (rampFlightZone with the road grade at each lip), not wrapped. */
export function rampFlightZones(spline: TrackSpline, ramps: readonly RampSpec[]): [number, number][] {
  return ramps.map((r) => {
    const f = spline.frame(r.distance);
    return rampFlightZone(r, { downGrade: -f.ty / Math.max(1e-6, Math.hypot(f.tx, f.tz)) });
  });
}

/** Signed lap offset of s from the zone start, wrapped into [0, L). */
const offsetIn = (s: number, from: number, L: number): number => (((s - from) % L) + L) % L;

/** Moves s out of every ramp flight zone (to just past its end or just before its run-up, whichever is closer), so a
 *  gate never sits under a car in the air (gateCrossing's heightWindow). */
export function shiftOutOfZones(s: number, zones: readonly [number, number][], L: number): number {
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (const [from, to] of zones) {
      const off = offsetIn(s, from - ZONE_GAP, L);
      const len = to - from + 2 * ZONE_GAP;
      if (off <= 0 || off >= len) continue;
      s = off < len / 2 ? from - ZONE_GAP : to + ZONE_GAP;
      s = ((s % L) + L) % L;
      moved = true;
    }
    if (!moved) break;
  }
  return s;
}

/** Metres a generated gate keeps from a route branch's fork and merge: there the roads part, and a car already on the
 *  branch would pass beside a main-road gate (a twin exists only strictly inside the branch's range). */
export const FORK_CLEAR_M = 60;

/** The fork and merge of every route branch as zones a generated gate is moved out of. */
export function forkZones(map: Pick<MapDefinition, "branches">): [number, number][] {
  const out: [number, number][] = [];
  for (const b of map.branches ?? []) for (const d of [b.from, b.to]) out.push([d - FORK_CLEAR_M, d + FORK_CLEAR_M]);
  return out;
}

/** Gate 0 = start/finish line; then `map.checkpoints` if given, else a handful of gates (gateCountFor)
 *  spread evenly over the lap, each moved to the sharpest corner within `apexSnap` x the spacing (a gate at
 *  an apex catches corner cuts best), then out of any ramp's flight zone and away from a branch's fork / merge (shiftOutOfZones). Explicit lists are
 *  kept as given (the unit suite checks them against the zones). */
export function generateCheckpoints(spline: TrackSpline, map: MapDefinition): Checkpoint[] {
  const L = spline.length;
  let dists: number[];
  if (map.checkpoints && map.checkpoints.length > 0) {
    dists = [...map.checkpoints].filter((d) => d > 0 && d < L).sort((a, b) => a - b);
  } else {
    const cfg = TUNING.race.checkpoints;
    const n = gateCountFor(L);
    const step = L / (n + 1);
    const win = step * cfg.apexSnap;
    dists = [];
    for (let i = 1; i <= n; i++) {
      const nominal = i * step;
      let best = nominal;
      let bestC = cfg.apexCurvature;
      const k0 = Math.ceil((nominal - win) / spline.ds);
      const k1 = Math.floor((nominal + win) / spline.ds);
      for (let k = k0; k <= k1; k++) {
        const c = Math.abs(spline.curvature[spline.wrap(k)]!);
        if (c > bestC) {
          bestC = c;
          best = k * spline.ds;
        }
      }
      dists.push(best);
    }
    const zones = [
      ...rampFlightZones(spline, map.ramps ?? []),
      ...jumpZones(planJumps(map, spline)),
      ...forkZones(map),
    ];
    if (zones.length) dists = dists.map((d) => shiftOutOfZones(d, zones, L)).sort((a, b) => a - b);
  }
  return [0, ...dists].map((s, i) => gateAt(spline, i, s));
}

interface Pos {
  x: number;
  y: number;
  z: number;
}

/** Did the segment prev -> cur cross the gate? +1 forward, -1 backward, 0 none. The crossing must lie
 *  within the gate span in x/z and within `heightWindow` of the gate height. */
export function gateCrossing(
  prev: Pos,
  cur: Pos,
  gate: Checkpoint,
  heightWindow: number = TUNING.race.checkpoints.heightWindow,
): -1 | 0 | 1 {
  const fx = Math.sin(gate.heading);
  const fz = Math.cos(gate.heading);
  const d0 = (prev.x - gate.x) * fx + (prev.z - gate.z) * fz;
  const d1 = (cur.x - gate.x) * fx + (cur.z - gate.z) * fz;
  let dir: -1 | 1;
  if (d0 < 0 && d1 >= 0) dir = 1;
  else if (d0 >= 0 && d1 < 0) dir = -1;
  else return 0;
  const t = d0 / (d0 - d1);
  const x = prev.x + (cur.x - prev.x) * t;
  const z = prev.z + (cur.z - prev.z) * t;
  const y = prev.y + (cur.y - prev.y) * t;
  // right of the heading is (cos h, -sin h)
  const lateral = (x - gate.x) * fz - (z - gate.z) * fx;
  if (Math.abs(lateral) > gate.halfSpan) return 0;
  if (gate.y - y > heightWindow || y - gate.y > (gate.above ?? heightWindow)) return 0;
  return dir;
}

/**
 * Gives every gate (and its branch twins) with no other road level over it the taller window above (`openSkyAbove`): a car
 * thrown over it by a blast or a bump still passes it. A gate under another road (a crossover, a branch over the main road) keeps
 * `heightWindow`, so a car on the upper deck does not pass the gate below. `splines`: every drivable road (the lap, the branches).
 */
export function openSkyGates(gates: readonly Checkpoint[], splines: readonly TrackSpline[]): void {
  const c = TUNING.race.checkpoints;
  const covered = (g: Checkpoint): boolean => {
    const reach = g.halfSpan + 15;
    const r2 = reach * reach;
    for (const sp of splines)
      for (let k = 0; k < sp.count; k++) {
        if (sp.py[k]! < g.y + 2) continue;
        const dx = sp.px[k]! - g.x;
        const dz = sp.pz[k]! - g.z;
        if (dx * dx + dz * dz < r2) return true;
      }
    return false;
  };
  for (const g of gates)
    for (const x of [g, ...(g.alts ?? [])]) {
      if (x.index === 0) continue; // the line: keep it plain
      if (!covered(x)) x.above = c.openSkyAbove;
    }
}
