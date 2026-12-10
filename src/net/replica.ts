// Contract between the network client (src/net/NetClient.ts) and a RaceSession in replica mode (lead-owned).
// A replica session builds the same scene/track/cars as a local race but runs no gameplay sim: every frame it places
// the cars from server snapshots interpolated interpDelayTicks() (>= INTERP_DELAY_TICKS) behind the estimated server time, and derives all
// cosmetics (skid marks, particles, missile visuals, explosions, HUD) from that replicated state.
import type { NetRacer, NetSnapshot } from "./protocol";

/** Minimum (base) delay: remote state is shown at least this many ticks behind the estimated server tick (100 ms at 60 Hz): about three snapshot
 *  intervals, so one lost/late snapshot does not stall interpolation. */
export const INTERP_DELAY_TICKS = 6;
/** With no newer snapshot, extrapolate from the last one at most this many ticks, then hold. */
export const MAX_EXTRAPOLATE_TICKS = 6;

export interface ReplicaSource {
  /** The race's racers (racer index = car index; no dummies online). */
  readonly racers: readonly NetRacer[];
  /** This client's racer index (the view car); -1 for a spectator who only watches (no own racer, protocol `spectate`). */
  readonly myIndex: number;
  readonly mapId: string;
  readonly laps: number;
  /** Estimated server tick right now, fractional (clock-synced from pongs/snapshots, advances with wall time). */
  serverTick(): number;
  /** Snapshots received for the current race, ascending by tick, oldest dropped after ~2 s. Each snapshot is delivered
   *  once in this list; consumers track the newest tick they processed (events/race states must be applied for every
   *  snapshot in order, even ones interpolation skips). */
  snapshots(): readonly NetSnapshot[];
  /** Current interpolation delay in ticks (fractional, >= INTERP_DELAY_TICKS): adaptive jitter buffer (InterpDelay),
   *  changes smoothly. Render at `serverTick() - interpDelayTicks()`. Call once per frame. */
  interpDelayTicks(): number;
  /** The latest live damage board numbers of `racer` (rounded dealt, wrecks) from the snapshots' `stats` (about once a second). */
  liveDamage?(racer: number): { dealt: number; wrecks: number };
  /** The server-measured latency code of `racer` (ms >= 0, -1 bot, -2 left, -3 unknown), about once a second. */
  liveLatency?(racer: number): number;
}
