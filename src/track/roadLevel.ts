// roadLevel: which road level a car placed by (x, z, heading) belongs on. Where the road crosses itself (Skyline Loop's
// expressway over its feeder street, Pinewood's bridge) heightAt's default is the highest surface, which drops a car
// meant for the street below onto the deck. Pure (TrackLayout queries only), DOM-free.
import type { TrackLayout } from "./TrackLayout";

/** Extra reach beyond the road half-width within which a centreline point still counts as "this road". */
const REACH_M = 6;

/** Height of the road level at (x, z) that runs closest to `heading` (radians, 0 = +z, x = sin, z = cos): among the
 *  centreline points within half-width + 6 m, the best heading match wins (ties: the nearer one), and heightAt picks
 *  the surface nearest that point's height. Off the road (no centreline point in reach) or without a heading: the
 *  highest surface, as heightAt. */
export function placementHeight(track: TrackLayout, x: number, z: number, heading?: number): number {
  if (heading === undefined || !Number.isFinite(heading)) return track.heightAt(x, z);
  const wp = track.waypoints;
  const n = wp.length;
  const hx = Math.sin(heading);
  const hz = Math.cos(heading);
  let best = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = wp[i]!;
    const dx = p.x - x;
    const dz = p.z - z;
    const d = Math.hypot(dx, dz);
    if (d > track.halfWidthAt(i) + REACH_M) continue;
    const q = wp[(i + 1) % n]!;
    const tx = q.x - p.x;
    const tz = q.z - p.z;
    const tl = Math.hypot(tx, tz) || 1;
    // alignment dominates; distance only breaks near ties (1 m costs as much as ~0.01 of alignment)
    const score = (tx * hx + tz * hz) / tl - 0.01 * d;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  if (best < 0) return track.heightAt(x, z);
  return track.heightAt(x, z, wp[best]!.y);
}
