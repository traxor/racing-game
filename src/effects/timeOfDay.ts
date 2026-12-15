// Time of day over a race (docs/PLAN-v31-maps.md section 13, `EnvironmentTheme.sunSweep`): the sun light sinks, warms and
// dims as a pure function of the race time (and the rain), so every client and the headless checks agree. Pure maths, no Babylon.
// Only the directional light moves (its shadows lengthen, its colour goes golden): the baked sky image, the fog and the sun disc
// sprite stay, which keeps every material and post-process as compiled (nothing is recompiled during a race).
import type { EnvironmentTheme } from "../maps/types";

export interface SunState {
  /** Direction the light travels (unit). */
  direction: [number, number, number];
  color: [number, number, number];
  intensity: number;
}

/** Lowest elevation the sweep may reach, radians (the shadow never lies flat). */
const MIN_ELEVATION = 0.06;

const smooth = (t: number): number => {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

/** How far the day has moved at race time `t`: 0 at the start, 1 once `overS` has passed (a smooth ease). */
export function dayProgress(sweep: NonNullable<EnvironmentTheme["sunSweep"]>, t: number): number {
  return smooth(t / Math.max(1, sweep.overS));
}

/** The sun at race time `t` seconds with rain intensity `rain` (0..1), or null when the theme has no sweep. */
export function sunAt(theme: EnvironmentTheme, t: number, rain = 0): SunState | null {
  const sw = theme.sunSweep;
  if (!sw) return null;
  const f = dayProgress(sw, t);
  const [dx, dy, dz] = theme.sunDirection;
  const len = Math.hypot(dx, dy, dz) || 1;
  // the vector towards the sun: azimuth kept, elevation lowered
  let tx = -dx / len;
  let ty = -dy / len;
  let tz = -dz / len;
  const horiz = Math.hypot(tx, tz) || 1;
  const e0 = Math.asin(Math.max(-1, Math.min(1, ty)));
  const e = Math.max(MIN_ELEVATION, e0 - (sw.sinkDeg * Math.PI * f) / 180);
  tx = (tx / horiz) * Math.cos(e);
  tz = (tz / horiz) * Math.cos(e);
  ty = Math.sin(e);
  const c = theme.sunColor;
  const k = Math.max(0, Math.min(1, f));
  return {
    direction: [-tx, -ty, -tz],
    color: [c[0] + (sw.warm[0] - c[0]) * k, c[1] + (sw.warm[1] - c[1]) * k, c[2] + (sw.warm[2] - c[2]) * k],
    intensity: theme.sunIntensity * (1 + (sw.dim - 1) * f) * (1 - sw.rainDim * Math.max(0, Math.min(1, rain))),
  };
}

/** Elevation of a sun state's light above the horizon, degrees. */
export function elevationDeg(s: SunState): number {
  return (Math.asin(Math.max(-1, Math.min(1, -s.direction[1]))) * 180) / Math.PI;
}
