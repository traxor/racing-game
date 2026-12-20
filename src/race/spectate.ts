// Spectator mode (v19 WP3, docs/PLAN-v19-spectate.md): which racer a finished (or retired) player watches. Pure and
// DOM-free: RaceSession feeds it the standings and turns a target change into setViewCar; the HUD banner and the App
// controls read the session. Racer indices throughout (the index into RaceSession.racers).

/** What spectating needs of one racer (indexed by racer). */
export interface SpectateRacer {
  /** Race position, 1 = leader. */
  position: number;
  /** Has a finish time. */
  finished: boolean;
  /** Retired or left the race (DNF). */
  retired: boolean;
  /** Battle arena (Last car standing): out of lives, so not a car to watch (the "has a life" rule). Absent = false. */
  eliminated?: boolean;
}

/** Still racing: no finish time, not retired / left and (arena) not out of lives. */
export const stillRacing = (r: SpectateRacer): boolean => !r.finished && !r.retired && !r.eliminated;

/**
 * The cars a spectator can watch: every racer still racing except the own one, by race position (ties by index).
 * Fills and returns `out` (reused by the caller, no allocation per frame).
 */
export function spectateCandidates(racers: readonly SpectateRacer[], own: number, out: number[] = []): number[] {
  out.length = 0;
  for (let i = 0; i < racers.length; i++) if (i !== own && stillRacing(racers[i]!)) out.push(i);
  out.sort((a, b) => racers[a]!.position - racers[b]!.position || a - b);
  return out;
}

/** The own racer is done (finished or retired) and somebody is still racing: spectator mode starts. */
export function shouldSpectate(racers: readonly SpectateRacer[], own: number): boolean {
  const me = racers[own];
  if (!me || stillRacing(me)) return false;
  return racers.some((r, i) => i !== own && stillRacing(r));
}

/**
 * The first car to watch: the one just ahead of the spectator's own position if it is still racing, else the leader of
 * the cars still racing (for a finished player: the car right behind them). null when nobody is left.
 */
export function firstTarget(
  cands: readonly number[],
  racers: readonly SpectateRacer[],
  ownPosition: number,
): number | null {
  if (cands.length === 0) return null;
  for (const i of cands) if (racers[i]!.position === ownPosition - 1) return i;
  return cands[0]!;
}

/**
 * The next (`dir` 1) or previous (-1) car by race position, wrapping. `current` is the watched racer; when it is no
 * longer a candidate (it finished, retired or left), `fromPosition` (its last known position) says where it was, so
 * "next" is the first car at or behind that spot (a car that moved up into it when the watched one dropped out counts).
 * null when nobody is left.
 */
export function cycleTarget(
  cands: readonly number[],
  racers: readonly SpectateRacer[],
  current: number | null,
  dir: 1 | -1,
  fromPosition = 0,
): number | null {
  const n = cands.length;
  if (n === 0) return null;
  const at = current === null ? -1 : cands.indexOf(current);
  if (at >= 0) return cands[(at + dir + n) % n]!;
  if (dir === 1) {
    for (const i of cands) if (racers[i]!.position >= fromPosition) return i;
    return cands[0]!;
  }
  for (let k = n - 1; k >= 0; k--) if (racers[cands[k]!]!.position < fromPosition) return cands[k]!;
  return cands[n - 1]!;
}

/** Hold on a car that finished / retired / left before moving on, and the minimum time between two switches. */
export interface SpectateTiming {
  holdS: number;
  cooldownS: number;
}

/**
 * The spectator state machine: on / off, the watched racer (null = the own car: nobody left to watch) and the auto-advance
 * hold. Time comes in as `step(dt)`, so it runs on frame time in the browser and on any clock in a test.
 */
export class Spectator {
  /** Spectator mode is on (it may be watching the own car again when nobody is left: `target` null). */
  active = false;
  /** The racer watched, or null for the own car. */
  target: number | null = null;
  /**
   * A pure spectator (online, no own racer: own index -1): once nobody is left racing, the view stays on the last car
   * watched instead of returning to the own car (there is none). Off for a finished / retired racer.
   */
  holdLast = false;
  private lastPos = 0;
  /** Seconds the watched car has not been a candidate (-1: it is). */
  private goneFor = -1;
  /** Seconds since the last switch (a press within `cooldownS` is ignored: a fast swap can grow the engine voice pool). */
  private sinceSwitch = Infinity;
  private readonly cands: number[] = [];

  constructor(private readonly timing: SpectateTiming) {}

  /** The candidates of the last start / step / cycle (racer indices by position). */
  get candidates(): readonly number[] {
    return this.cands;
  }

  /** Turns spectator mode on at the first target; false (stays off) when nobody is left to watch. */
  start(racers: readonly SpectateRacer[], own: number): boolean {
    spectateCandidates(racers, own, this.cands);
    if (this.cands.length === 0) return false;
    this.active = true;
    this.setTarget(firstTarget(this.cands, racers, racers[own]?.position ?? 0), racers);
    return true;
  }

  /** Off: back to the own car. */
  stop(): void {
    this.active = false;
    this.target = null;
    this.goneFor = -1;
    this.lastPos = 0;
    this.sinceSwitch = Infinity;
    this.cands.length = 0;
  }

  /** Next / previous car (a spectator's press). True when the target changed; ignored within the cooldown. */
  cycle(dir: 1 | -1, racers: readonly SpectateRacer[], own: number): boolean {
    if (!this.active || this.sinceSwitch < this.timing.cooldownS) return false;
    spectateCandidates(racers, own, this.cands);
    const next = cycleTarget(this.cands, racers, this.target, dir, this.lastPos);
    if (next === null || next === this.target) return false;
    this.setTarget(next, racers);
    return true;
  }

  /**
   * Per frame: keeps the watched car's last position and, `holdS` after it stopped racing (finished, retired, left),
   * moves to the next car by position, or back to the own car (null) when nobody is left. True when the target changed.
   */
  step(dt: number, racers: readonly SpectateRacer[], own: number): boolean {
    this.sinceSwitch += dt;
    if (!this.active) return false;
    spectateCandidates(racers, own, this.cands);
    const t = this.target;
    if (t === null) return false;
    if (this.cands.includes(t)) {
      this.lastPos = racers[t]!.position;
      this.goneFor = -1;
      return false;
    }
    this.goneFor = this.goneFor < 0 ? dt : this.goneFor + dt;
    if (this.goneFor < this.timing.holdS) return false;
    const next = cycleTarget(this.cands, racers, null, 1, this.lastPos);
    if (next === null && this.holdLast) return false; // nobody left: keep watching the last car
    this.setTarget(next, racers);
    return true;
  }

  private setTarget(t: number | null, racers: readonly SpectateRacer[]): void {
    this.target = t;
    this.goneFor = -1;
    this.sinceSwitch = 0;
    this.lastPos = t === null ? 0 : (racers[t]?.position ?? 0);
  }
}
