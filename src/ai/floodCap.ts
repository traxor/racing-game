// A puddle that a course phase adds mid-race (the tide that floods a road, v31 phases; v32 WP-C). The racing line's puddle mask and
// the speed profiles are cached per layout and built before the race, so they know only the puddles the map has from the start.
// This is the live part: the bot looks along its line at the surface now (`TrackLayout.surfaceAt` reads the phase overrides) and
// caps its speed so it is at the puddle speed when it gets there, braking at a comfortable rate. Pure, no allocation.
import { TUNING } from "../config/tuning";
import type { RacingLine } from "./RacingLine";

/**
 * The speed (m/s) a bot at line index `idx` must not exceed for the puddles ahead that the line's own mask does not know; Infinity
 * when there are none. `capMs` is the puddle speed of the class (SpeedProfile's aquaplane cap), `surfaceAt` the live road surface by lap distance.
 */
export function floodSpeedCap(
  line: RacingLine,
  idx: number,
  lapLength: number,
  capMs: number,
  surfaceAt: (distance: number) => string,
): number {
  const F = TUNING.ai.flood;
  const n = line.n;
  const spacing = line.length / n;
  const stride = Math.max(1, Math.round(F.strideM / spacing));
  const steps = Math.ceil(F.horizonM / (spacing * stride));
  let cap = Infinity;
  for (let k = 0; k <= steps; k++) {
    const i = (idx + k * stride) % n;
    if (line.puddle[i] === 1) continue; // already in the profile
    if (surfaceAt((i * lapLength) / n) !== "puddle") continue;
    const d = Math.max(0, k * stride * spacing - F.cushionM);
    cap = Math.min(cap, Math.sqrt(capMs * capMs + 2 * F.brakeDecel * d));
  }
  return cap;
}
