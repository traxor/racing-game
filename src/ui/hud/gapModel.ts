// Gaps in seconds to the car ahead and behind (plan v31 WP7). The gap is the distance along the lap divided by the speed of
// the car that has to cover it (the rear car for "ahead", the own car for "behind"), floored at `gapMinSpeed` so a standing car
// does not show an infinite gap. Pure.
import { TUNING } from "../../config/tuning";

export interface GapRacer {
  /** Distance driven in total (laps * lap length + progress), metres. */
  distance: number;
  /** Speed, m/s. */
  speed: number;
}

export interface GapView {
  /** Seconds to the car ahead (positive), null when leading. */
  ahead: number | null;
  /** Seconds the car behind is back (positive), null when last. */
  behind: number | null;
}

/** Time for the chaser to cover `metres` at `speed`. */
export function gapSeconds(metres: number, speed: number): number {
  const v = Math.max(TUNING.longMap.hud.gapMinSpeed, speed);
  return Math.min(TUNING.longMap.hud.gapMaxS, Math.max(0, metres) / v);
}

/** The gaps of `me` among `others` (every other racer still racing). */
export function gaps(me: GapRacer, others: readonly GapRacer[]): GapView {
  let ahead: GapRacer | null = null;
  let behind: GapRacer | null = null;
  for (const o of others) {
    if (o.distance > me.distance) {
      if (!ahead || o.distance < ahead.distance) ahead = o;
    } else if (!behind || o.distance > behind.distance) behind = o;
  }
  return {
    ahead: ahead ? gapSeconds(ahead.distance - me.distance, me.speed) : null,
    behind: behind ? gapSeconds(me.distance - behind.distance, behind.speed) : null,
  };
}

/** "+1.4" / "-2.3" style text, "" when none. */
export function gapText(seconds: number | null, sign: "+" | "-"): string {
  return seconds === null ? "" : `${sign}${seconds.toFixed(1)}`;
}
