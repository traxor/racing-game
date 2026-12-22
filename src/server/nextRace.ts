// The automatic start of the next race (v0.48): pure state of the lobby countdown, so GameServer only runs the timer.
// After a race that ended normally the server picks the next map (`nextMapId`) and arms a start; while the host has not
// chosen a map himself the votes move the selection (`votedNextMap`); a host `lobby` message is his choice (votes stop
// moving it, the countdown stays); `cancelNextRace` or any race start clears it.
import { MAX_LAPS } from "../net/protocol";
import { nextMapId, votedNextMap } from "../race/raceEnd";

export interface NextRaceSelection {
  mapId: string;
  laps: number;
}

export class NextRacePlan {
  private deadlineMs: number | null = null;
  private pickedByHost = false;
  /** The map of the race that just ended: the votes are ranked from the map after it. */
  private lastMapId = "";

  get armed(): boolean {
    return this.deadlineMs !== null;
  }
  get hostPicked(): boolean {
    return this.pickedByHost;
  }

  /** Starts the countdown: `delayMs` from `nowMs`, after a race on `lastMapId`. */
  arm(nowMs: number, delayMs: number, lastMapId: string): void {
    this.deadlineMs = nowMs + Math.max(0, delayMs);
    this.pickedByHost = false;
    this.lastMapId = lastMapId;
  }

  clear(): void {
    this.deadlineMs = null;
    this.pickedByHost = false;
  }

  /** The host chose a map / laps himself. Only counts while armed. */
  hostPick(): void {
    if (this.armed) this.pickedByHost = true;
  }

  /** Milliseconds left (0 when due); null when not armed. */
  inMs(nowMs: number): number | null {
    return this.deadlineMs === null ? null : Math.max(0, Math.round(this.deadlineMs - nowMs));
  }

  due(nowMs: number): boolean {
    return this.deadlineMs !== null && nowMs >= this.deadlineMs;
  }

  /** The map the next race is on without a host pick: the vote winner, else the map after the last one. */
  select(
    order: readonly string[],
    votes: readonly (string | null)[],
    lapsOf: (id: string) => number,
  ): NextRaceSelection {
    const mapId = votedNextMap(order, this.lastMapId, votes);
    return { mapId, laps: clampLaps(lapsOf(mapId)) };
  }

  /** The first selection right after a race (no votes yet). */
  initial(order: readonly string[], lapsOf: (id: string) => number): NextRaceSelection {
    const mapId = nextMapId(order, this.lastMapId);
    return { mapId, laps: clampLaps(lapsOf(mapId)) };
  }
}

/**
 * Whether the next race may start by itself: at least one connected human was at the keyboard. `away` are the players
 * the race just ended retired for giving no input; `endedBy` pressed End race, so is there whatever the rule said.
 * Without this an away player whose tab still answers pings keeps the server racing for ever. A human who was not a
 * racer (joined meanwhile) counts as present: the next race retires them if they are away too.
 */
export function anyonePresent(humans: readonly number[], away: readonly number[], endedBy: number | null): boolean {
  return humans.some((id) => id === endedBy || !away.includes(id));
}

export function clampLaps(laps: number): number {
  return Math.max(1, Math.min(MAX_LAPS, Math.round(laps)));
}

/**
 * Delay from the end of the server race to the automatic start: the clients show the results for `resultsToLobbyS`
 * (counted from the result, which the server sent `lingerMs` before the race ended), then the lobby counts `nextRaceS`.
 */
export function nextRaceDelayMs(resultsToLobbyS: number, nextRaceS: number, lingerMs: number): number {
  return Math.max(0, resultsToLobbyS * 1000 - lingerMs) + nextRaceS * 1000;
}
