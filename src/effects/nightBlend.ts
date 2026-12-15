// A night map's lit look can fade in over the race clock (Five Boroughs: dusk turning to night). Pure: the level 0..1 that
// `Scenery.setNight` takes (lit windows, neon, signals, lamp lenses), from the race time and `NightTheme.blend`.
import type { NightBlend } from "../maps/types";

/** The night level at race time `t` seconds: `start` until `fromS`, smoothstep up to 1 at `toS`, then 1. No blend = 1. */
export function nightLevelAt(t: number, blend: NightBlend | undefined): number {
  if (!blend) return 1;
  const span = Math.max(1e-6, blend.toS - blend.fromS);
  const u = Math.min(1, Math.max(0, (t - blend.fromS) / span));
  const s = u * u * (3 - 2 * u);
  return Math.min(1, Math.max(0, blend.start + (1 - blend.start) * s));
}
