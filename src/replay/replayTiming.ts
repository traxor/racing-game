// The kill cam's timing (v38): the replay fills the whole wreck wait, so it ends on the respawn tick. Pure.
//
// Playback is `total` seconds long and equals the wreck wait W (`TUNING.damage.wreckSeconds`). The source clip is `lead` seconds
// before the impact (1.0x), then `tailS` after it; the slow-motion span (+- `slowSpanS` round the impact at `slowSpeed`) adds
// `2 * span * (1 / speed - 1)` seconds, so `lead = W - tailS - that`.
import { TUNING } from "../config/tuning";

export interface ReplayTiming {
  /** Seconds of source before the impact. */
  readonly lead: number;
  /** Seconds of source after the impact. */
  readonly tail: number;
  /** Source length (lead + tail). */
  readonly duration: number;
  /** Playback length: the wreck wait. */
  readonly total: number;
}

/** Shortest lead-up that still shows something (a shorter wait cuts into the tail instead). */
export const MIN_LEAD_S = 0.6;

export function replayTiming(
  wreckS: number = TUNING.damage.wreckSeconds,
  tailS: number = TUNING.replay.tailS,
  span: number = TUNING.replay.slowSpanS,
  slow: number = TUNING.replay.slowSpeed,
): ReplayTiming {
  const slowExtra = 2 * span * (1 / slow - 1);
  let tail = tailS;
  let lead = wreckS - tail - slowExtra;
  if (lead < MIN_LEAD_S) {
    // a very short wait: keep MIN_LEAD_S of lead-up and take the rest out of the tail (never below the slow-motion span)
    lead = MIN_LEAD_S;
    tail = Math.max(span, wreckS - lead - slowExtra);
  }
  return { lead, tail, duration: lead + tail, total: wreckS };
}
