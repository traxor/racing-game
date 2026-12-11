// The online activity rule (docs/PLAN-v19-spectate.md WP1), pure and DOM-free: a human racer who has not finished
// stays in the race while they keep driving (fresh, non-neutral input) and keep making progress (new checkpoint
// gates). One who stops is retired (DNF) by RaceSession. Sim time only, so the server's decision is deterministic.
import type { InputState } from "../types";

/** RaceSessionOptions.idleRetire (TUNING.race.idle on the server). Race seconds. */
export interface IdleRetireLimits {
  /** No fresh non-neutral input for this long: "idle". */
  idleS: number;
  /** No new checkpoint gate for this long: "stalled". */
  noProgressS: number;
  /** Nobody is retired before this race time (the clocks still run from GO). */
  graceAfterGoS: number;
}

/** What counts as driving: a pedal above `pedalThreshold`, steer beyond `steerDeadZone`. */
export interface NeutralRule {
  pedalThreshold: number;
  steerDeadZone: number;
}

export type Activity = "active" | "idle" | "stalled";

/** True when the input does nothing a driver would do: no pedal, steer inside the dead zone, no button held. Generous
 *  on purpose (any button counts, look back included): a false idle retirement is worse than a late one. */
export function isNeutral(input: Readonly<InputState>, rule: NeutralRule): boolean {
  return (
    input.throttle <= rule.pedalThreshold &&
    input.brake <= rule.pedalThreshold &&
    Math.abs(input.steer) <= rule.steerDeadZone &&
    !input.drift &&
    !input.useItem &&
    !input.useSecondary &&
    !input.useFront &&
    !input.lookBack &&
    !input.reset
  );
}

/** One tick's view of a racer for the tracker. */
export interface ActivitySample {
  /** Fresh (a newly received input tick, not a repeat of the last one) and not neutral. */
  drove: boolean;
  /** Passed a new checkpoint gate this tick. */
  progressed: boolean;
  /** The clocks stand still this tick (the car is wrecked and waiting to respawn): neither advances nor restarts. */
  hold: boolean;
}

/** Margin for the accumulated tick sums (20 s of 1/60 ticks can sum to 19.999...). */
const EPS = 1e-6;

/**
 * Per-racer clocks: seconds since the last driving input and since the last gate, accumulated tick by tick (so a hold
 * pauses them without restarting them: a parked car that keeps getting wrecked is still retired). Call `step` once per
 * racing tick; nothing before GO (the countdown never counts).
 */
export class ActivityTracker {
  idleFor = 0;
  stalledFor = 0;

  reset(): void {
    this.idleFor = 0;
    this.stalledFor = 0;
  }

  /** Advances the clocks by `dt` and returns the racer's state at race time `raceTime` (after this tick). */
  step(dt: number, raceTime: number, s: ActivitySample, limits: IdleRetireLimits): Activity {
    if (s.drove) this.idleFor = 0;
    else if (!s.hold) this.idleFor += dt;
    if (s.progressed) this.stalledFor = 0;
    else if (!s.hold) this.stalledFor += dt;
    return this.status(raceTime, limits);
  }

  /** The state for the current clocks: active during the grace period, else idle before stalled. */
  status(raceTime: number, limits: IdleRetireLimits): Activity {
    if (raceTime + EPS < limits.graceAfterGoS) return "active";
    if (this.idleFor + EPS >= limits.idleS) return "idle";
    if (this.stalledFor + EPS >= limits.noProgressS) return "stalled";
    return "active";
  }
}
