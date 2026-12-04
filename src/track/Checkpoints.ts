// Checkpoints: gate generation from the spline and the deterministic gate-crossing test. Pure maths
// (no Babylon, no DOM), shared by the Track (headless and browser), RaceManager and the gate visuals.
import { TUNING } from "../config/tuning";
import type { MapDefinition } from "../maps/types";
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

/** Gate 0 = start/finish line; then `map.checkpoints` if given, else a handful of gates (gateCountFor)
 *  spread evenly over the lap, each moved to the sharpest corner within `apexSnap` x the spacing (a gate at
 *  an apex catches corner cuts best). */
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
  if (Math.abs(y - gate.y) > heightWindow) return 0;
  return dir;
}
