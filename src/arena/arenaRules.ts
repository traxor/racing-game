// Battle arena rules (docs/PLAN-v40-battle-arena.md): lives, KOs, deaths and when the match is over. Pure and DOM-free,
// no clock: the sim tick is passed in. Fed by the one wreck decision the kill feed already makes (`RaceSession.onWreckResolved`),
// so the score and the kill feed can never disagree.
import { TUNING } from "../config/tuning";
import type { ArenaMode, ArenaOptions } from "./arenaSetup";

/** One racer's arena record. */
export interface ArenaRacer {
  lives: number;
  kos: number;
  deaths: number;
  /** Tick of the latest KO this racer scored (-1 = none): the last tie-break. */
  lastKoTick: number;
  /** Last car standing: out of lives. */
  out: boolean;
  /** Tick the racer ran out of lives (-1 while it has one). */
  outTick: number;
}

/** What one wreck did to the score. */
export interface WreckOutcome {
  victim: number;
  /** The racer credited with the KO, or -1 (the world, a self wreck, a wreck nobody was credited with). */
  credited: number;
  /** Last car standing: the victim ran out of lives. */
  eliminated: boolean;
}

/** Live numbers of the cars the rules need for the tie-break at the cap (health fraction 0..1). */
export type HealthOf = (racer: number) => number;

export class ArenaRules {
  readonly mode: ArenaMode;
  readonly lives: number;
  /** KO race: the match length. Last car standing: `TUNING.arena.capS`. */
  readonly limitS: number;
  readonly racers: ArenaRacer[];
  /** Tick the match ended (-1 while running). */
  endTick = -1;
  private readonly tickDt: number;

  constructor(mode: ArenaMode, opts: ArenaOptions, racerCount: number, tickDt: number = TUNING.sim.fixedDt) {
    this.mode = mode;
    this.lives = opts.lives;
    this.limitS = mode === "koRace" ? opts.durationS : TUNING.arena.capS;
    this.tickDt = tickDt;
    this.racers = Array.from({ length: racerCount }, () => ({
      lives: mode === "lastStanding" ? opts.lives : 0,
      kos: 0,
      deaths: 0,
      lastKoTick: -1,
      out: false,
      outTick: -1,
    }));
  }

  /** Match seconds at `tick` (the tick counted from GO). */
  elapsedS(tick: number): number {
    return tick * this.tickDt;
  }

  /** Seconds left on the clock (KO race length / the Last car standing cap), never negative. */
  leftS(tick: number): number {
    return Math.max(0, this.limitS - this.elapsedS(tick));
  }

  /** The racer still has a life (always true in a KO race). */
  hasLife(i: number): boolean {
    const r = this.racers[i];
    return !!r && !r.out;
  }

  isOut(i: number): boolean {
    return !this.hasLife(i);
  }

  /** The wreck of `i` stays (no respawn): Last car standing, out of lives. */
  holdsWreck(i: number): boolean {
    return this.mode === "lastStanding" && this.isOut(i);
  }

  /** Racers with a life. */
  aliveCount(): number {
    let n = 0;
    for (const r of this.racers) if (!r.out) n++;
    return n;
  }

  /**
   * One resolved wreck. The victim loses a life (Last car standing; out at 0) or gains a death (KO race); `killer` (the
   * kill feed's credit: -1 = nobody; the victim itself, an eliminated or out racer still counts) gains a KO. A wreck after
   * the match ended or of a racer already out changes nothing.
   */
  onWreck(victim: number, killer: number, tick: number): WreckOutcome {
    const none: WreckOutcome = { victim, credited: -1, eliminated: false };
    const v = this.racers[victim];
    if (!v || v.out || this.endTick >= 0) return none;
    v.deaths++;
    let eliminated = false;
    if (this.mode === "lastStanding") {
      v.lives = Math.max(0, v.lives - 1);
      if (v.lives === 0) {
        v.out = true;
        v.outTick = tick;
        eliminated = true;
      }
    }
    const k = killer !== victim ? this.racers[killer] : undefined;
    if (k) {
      k.kos++;
      k.lastKoTick = tick;
    }
    return { victim, credited: k ? killer : -1, eliminated };
  }

  /** A racer left or was retired (idle): out of the match without a death. Last car standing only; a KO race has no elimination. */
  retire(i: number, tick: number): void {
    const r = this.racers[i];
    if (this.mode !== "lastStanding" || !r || r.out || this.endTick >= 0) return;
    r.out = true;
    r.outTick = tick;
    r.lives = 0;
  }

  /**
   * Is the match over at `tick`? Last car standing: at most one racer has a life (with 2+ racers), or the cap is reached.
   * KO race: the clock reached 0. The first tick it holds is remembered in `endTick`.
   */
  done(tick: number): boolean {
    if (this.endTick >= 0) return true;
    let over: boolean;
    if (this.mode === "lastStanding")
      over = (this.racers.length > 1 && this.aliveCount() <= 1) || this.leftS(tick) <= 0;
    else over = this.leftS(tick) <= 0;
    if (over) this.endTick = tick;
    return over;
  }

  /** The cap decided it (Last car standing: more than one racer still had a life at the end). */
  decidedByCap(): boolean {
    return this.mode === "lastStanding" && this.endTick >= 0 && this.aliveCount() > 1;
  }
}
