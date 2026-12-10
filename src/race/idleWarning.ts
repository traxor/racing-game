// The idle warning (docs/PLAN-v19-spectate.md WP3 step 4, decision D4): the online client's own estimate of the server's
// activity rule (src/race/activity.ts), so the player is warned before the server retires them. Pure and DOM-free: no
// wire field, the same ActivityTracker and limits as the server, fed with what this client actually sent and what the
// snapshots say about the own racer.
//
// How it follows the server: the snapshots confirm the state up to their tick (gate serial, wrecked, finished, retired,
// the race clock); the inputs this client sampled for each tick say whether that tick was "driving" (a tick with no
// sampled input, e.g. while the tab was hidden or skipped by NetClient's catch-up, is idle, as on the server, which
// repeats the last input as not fresh). The clocks are stepped tick by tick through each new snapshot, then projected
// forward through the ticks sent since (or the server's current tick, whichever is later) with the snapshot's hold,
// so time keeps counting from the wall clock even when no snapshot or frame arrives.
import { CAR_FLAG_WRECKED } from "../net/protocol";
import { ActivityTracker, isNeutral } from "./activity";
import type { IdleRetireLimits, NeutralRule } from "./activity";
import type { InputState } from "../types";

/** TUNING.race.idle as the client reads it: the server's limits plus the warning lead. */
export interface IdleWarnLimits extends IdleRetireLimits {
  /** The warning shows from this many seconds before retirement. */
  warnS: number;
}

export type RetireReason = "idle" | "stalled";

/** What the next retirement would be for, and in how many race seconds (never below 0). */
export interface RetireOutlook {
  reason: RetireReason;
  left: number;
}

/** The warning to show: why, and the whole seconds to count down (>= 1). */
export interface IdleWarning {
  reason: RetireReason;
  seconds: number;
}

const EPS = 1e-6;

/**
 * The soonest retirement for these clocks at race time `raceTime`: each clock's time to its limit, but never before the
 * grace period ends. Idle wins a tie (the server checks it first).
 */
export function retireOutlook(
  idleFor: number,
  stalledFor: number,
  raceTime: number,
  limits: IdleRetireLimits,
): RetireOutlook {
  const grace = Math.max(0, limits.graceAfterGoS - raceTime);
  const idle = Math.max(grace, limits.idleS - idleFor, 0);
  const stalled = Math.max(grace, limits.noProgressS - stalledFor, 0);
  return stalled + EPS < idle ? { reason: "stalled", left: stalled } : { reason: "idle", left: idle };
}

/** The warning for these clocks, or null while retirement is more than `warnS` away. The count is the whole seconds
 *  left, rounded up, at least 1 (0 is the moment the server retires). */
export function idleWarning(
  idleFor: number,
  stalledFor: number,
  raceTime: number,
  limits: IdleWarnLimits,
): IdleWarning | null {
  return warningFor(retireOutlook(idleFor, stalledFor, raceTime, limits), limits.warnS);
}

/** The warning for an outlook: null while it is more than `warnS` away, else the whole seconds left (rounded up, >= 1). */
export function warningFor(o: RetireOutlook, warnS: number): IdleWarning | null {
  if (o.left > warnS + EPS) return null;
  return { reason: o.reason, seconds: Math.max(1, Math.ceil(o.left - EPS)) };
}

/** The banner line: "DRIVE OR YOU WILL BE RETIRED IN 7" / "PASS A CHECKPOINT OR YOU WILL BE RETIRED IN 7". */
export function idleWarningText(w: IdleWarning): string {
  return `${w.reason === "idle" ? "DRIVE" : "PASS A CHECKPOINT"} OR YOU WILL BE RETIRED IN ${w.seconds}`;
}

/** The note for a player the server retired: the estimate's reason, or a plain "RETIRED" when it had none. */
export function retiredNote(reason: RetireReason | null): string {
  return reason === "idle" ? "RETIRED: NO INPUT" : reason === "stalled" ? "RETIRED: NO PROGRESS" : "RETIRED";
}

/** The parts of a snapshot the estimate reads (NetSnapshot fits). */
export interface IdleSnapshot {
  tick: number;
  clock: { phase: string; countdown: number; raceTime: number };
  racers: readonly { serial: number; finishTime: number | null; retired: boolean }[];
  cars: readonly ({ f: number } | undefined)[];
}

/** How many sampled input ticks are remembered (about 68 s at 60 Hz; older ticks count as idle). */
const RING = 4096;

/**
 * The client's estimate of the server's activity clocks for its own racer. Feed it `sent` for every input tick the client
 * samples and `ingest` with the snapshots; read `warning(nowTick)`. Stops for good once the own racer finished or was
 * retired (`done`; `retiredFor` keeps the estimate's reason at that moment).
 */
export class IdleEstimate {
  /** The clocks as confirmed by the newest ingested snapshot (stepped through its tick). */
  readonly tracker = new ActivityTracker();
  /** The newest snapshot tick stepped through (-1: none yet). */
  confirmedTick = -1;
  /** The server tick of GO, from the snapshot clock (null: not known yet). */
  goTick: number | null = null;
  /** The own car was wrecked in the newest snapshot (the clocks hold). */
  hold = false;
  done: "finished" | "retired" | null = null;
  /** Why the estimate thinks the server retired the player (null: not retired, or no warning was due). */
  retiredFor: RetireReason | null = null;
  /** The newest input tick sampled. */
  lastSentTick = -1;
  private lastSerial = NaN;
  private readonly ringTick = new Int32Array(RING).fill(-1);
  private readonly ringDrove = new Uint8Array(RING);
  private readonly dt: number;

  constructor(
    private readonly limits: IdleWarnLimits,
    private readonly rule: NeutralRule,
    dt: number,
  ) {
    this.dt = dt;
  }

  /** The input sampled for input tick `tick` (what the client sends for it). */
  sent(tick: number, input: Readonly<InputState>): void {
    this.sentDrove(tick, !isNeutral(input, this.rule));
  }

  /** As `sent`, with the driving flag decided by the caller. */
  sentDrove(tick: number, drove: boolean): void {
    const k = ((tick % RING) + RING) % RING;
    this.ringTick[k] = tick;
    this.ringDrove[k] = drove ? 1 : 0;
    if (tick > this.lastSentTick) this.lastSentTick = tick;
  }

  private droveAt(tick: number): boolean {
    const k = ((tick % RING) + RING) % RING;
    return this.ringTick[k] === tick && this.ringDrove[k] === 1;
  }

  /** Steps the confirmed clocks through every snapshot newer than the last one (ascending by tick) for racer `me`. */
  ingest(snaps: readonly IdleSnapshot[], me: number): void {
    for (const s of snaps) if (s.tick > this.confirmedTick) this.snapshot(s, me);
  }

  /** One new snapshot (tick > confirmedTick). */
  snapshot(s: IdleSnapshot, me: number): void {
    if (this.done) {
      this.confirmedTick = s.tick;
      return;
    }
    const dt = this.dt;
    const c = s.clock;
    if (c.phase === "countdown") this.goTick = s.tick + Math.round(c.countdown / dt);
    else if (c.phase === "racing") this.goTick = s.tick - Math.round(c.raceTime / dt);
    const r = s.racers[me];
    const serial = r?.serial ?? 0;
    const hold = ((s.cars[me]?.f ?? 0) & CAR_FLAG_WRECKED) !== 0;
    const from = this.confirmedTick;
    this.confirmedTick = s.tick;
    if ((r && r.finishTime !== null) || c.phase === "finished") {
      // the own racer finished, or the race is over (every human finished or retired): nothing more to warn about
      if (r?.retired && r.finishTime === null) this.retire();
      this.done ??= "finished";
      return;
    }
    const progressedNow = !Number.isNaN(this.lastSerial) && serial !== this.lastSerial;
    this.lastSerial = serial;
    if (c.phase !== "racing" || this.goTick === null) {
      this.hold = hold;
      if (r?.retired) this.retire();
      return;
    }
    // step (from, s.tick] (only racing ticks: from the GO tick on, as the server, whose clock turns to racing before its
    // activity step in the same tick; race time (t - go) * dt); the gate (if any) counts on the snapshot's tick, the hold
    // applies to the whole interval (the snapshot's flag)
    const go = this.goTick;
    const start = Math.max(from + 1, go);
    const lim = this.limits;
    const tr = this.tracker;
    if (start <= s.tick) {
      // ticks older than the ring are not driving: one bulk step
      const ringStart = s.tick - RING + 1;
      if (start < ringStart) {
        tr.step((ringStart - start) * dt, (ringStart - 1 - go) * dt, { drove: false, progressed: false, hold }, lim);
      }
      for (let t = Math.max(start, ringStart); t <= s.tick; t++) {
        tr.step(dt, (t - go) * dt, { drove: this.droveAt(t), progressed: progressedNow && t === s.tick, hold }, lim);
      }
    }
    this.hold = hold;
    if (r?.retired) this.retire();
  }

  private retire(): void {
    if (this.done) return;
    this.done = "retired";
    const o = this.project(Math.max(this.confirmedTick, this.lastSentTick));
    this.retiredFor = o && warningFor(o, this.limits.warnS) ? o.reason : null;
  }

  /**
   * The outlook at server tick `nowTick`: the confirmed clocks stepped on through the ticks after the newest snapshot
   * with the inputs sampled for them (none sampled = idle) and the snapshot's hold. Null before GO or once done.
   */
  project(nowTick: number): RetireOutlook | null {
    const go = this.goTick;
    if (go === null || this.confirmedTick < 0) return null;
    const dt = this.dt;
    let idle = this.tracker.idleFor;
    let stalled = this.tracker.stalledFor;
    const start = Math.max(this.confirmedTick + 1, go);
    if (!this.hold && nowTick >= start) {
      const ringStart = nowTick - RING + 1;
      let t = start;
      if (t < ringStart) {
        idle += (ringStart - t) * dt;
        stalled += (ringStart - t) * dt;
        t = ringStart;
      }
      for (; t <= nowTick; t++) {
        if (this.droveAt(t)) idle = 0;
        else idle += dt;
        stalled += dt;
      }
    }
    if (nowTick < go) return null;
    return retireOutlook(idle, stalled, (nowTick - go) * dt, this.limits);
  }

  /** The warning at server tick `nowTick` (see `project`), or null (not due, before GO, finished or retired). */
  warning(nowTick: number): IdleWarning | null {
    if (this.done) return null;
    const o = this.project(nowTick);
    return o ? warningFor(o, this.limits.warnS) : null;
  }
}
