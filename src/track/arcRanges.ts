// Arc-range queries shared by the road surfaces and the tunnels (docs/PLAN-v8-snow.md). Pure, DOM-free.
// Ranges are lap distances from the start line; `to` may be past the lap length (wraps) or below `from` (wraps).
import { TUNING } from "../config/tuning";
import type { ArcRange, RoadSurfaceKind, SurfaceRange, TunnelSpec } from "../maps/types";

/** Signed offset of distance `d` past `from` inside a lap of `length`, in [0, length). */
export function lapOffset(d: number, from: number, length: number): number {
  return (((d - from) % length) + length) % length;
}

/** Span of a range in lap metres (wrapping `to < from` or `to > length` both work). */
export function rangeSpan(r: ArcRange, length: number): number {
  const span = r.to - r.from;
  return span >= 0 ? Math.min(span, length) : span + length;
}

/** Distance `d` is inside the range (inclusive). */
export function inArcRange(d: number, r: ArcRange, length: number): boolean {
  return lapOffset(d, r.from, length) <= rangeSpan(r, length);
}

/** Road surface at lap distance `d`: the first matching range's kind, else asphalt. */
export function surfaceAtDistance(surfaces: readonly SurfaceRange[], d: number, length: number): RoadSurfaceKind {
  for (const s of surfaces) if (inArcRange(d, s, length)) return s.kind;
  return "asphalt";
}

const smooth = (t: number): number => {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

/** How deep inside a tunnel lap distance `d` is: 0 outside, ramping (smoothstep) to 1 over TUNING.track.tunnel.portalRamp
 *  metres inside each portal. The max over all tunnels. */
export function tunnelDepthAt(tunnels: readonly TunnelSpec[], d: number, length: number): number {
  const ramp = TUNING.track.tunnel.portalRamp;
  let best = 0;
  for (const t of tunnels) {
    const span = rangeSpan(t, length);
    const o = lapOffset(d, t.from, length);
    if (o > span) continue;
    const v = smooth(Math.min(o, span - o) / ramp);
    if (v > best) best = v;
  }
  return best;
}
