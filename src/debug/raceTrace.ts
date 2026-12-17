// The race trace: what every bot did and WHY, for debugging sim races (pack races, probes). Headless tooling only: it reads
// the session between ticks and changes nothing, and no real race builds one (BotDriver.explain is called from here alone).
//   - during a jam (the caller passes the jam tracker's stretch): the slow cars in road coordinates, what limits each one's
//     speed, the barriers / parked cars near them, plus a tally of the reasons over the stretch;
//   - on request (TraceOptions.window): the same rows for any cars over any stretch of the race;
//   - an event log: state changes, what started an unstuck, resets, hits with attacker and item, wrecks, barriers.
// Pack checks print the longest jam of a failed race with it; by hand: scripts/probes/aiRaceTrace.ts (docs/AI.md).
import type { BotWhy } from "../ai/types";
import type { RaceSession } from "../race/RaceSession";
import type { DebugSnapshot } from "../types";

export interface TraceOptions {
  /** Keep the rows of every car (or `cars`) from / to these race times (s). */
  window?: { from: number; to: number };
  cars?: readonly number[];
  /** Seconds between two frames of a jam / a window. */
  everyS?: number;
  /** Record the event log. */
  events?: boolean;
}

export interface TraceJam {
  /** Race time (s) the stretch began, and its length. */
  from: number;
  lengthS: number;
  frames: string[][];
  /** Car-seconds per reason (reasonOf), the slow cars only. */
  why: Map<string, number>;
}

export interface TraceEvent {
  t: number;
  text: string;
}

/** Cars below this speed are the ones a jam is made of (the pack checks' PILE_SPEED_KMH). */
const SLOW_KMH = 20;
/** Obstacles this close to a traced car are listed (m). */
const NEAR_M = 30;
/** A limit below this (m/s) is what holds a car; above it the car is free to go. */
const HOLD_MS = 3;
/** A jam of fewer seconds than this is dropped from `jams`. */
const MIN_JAM_S = 3;
const DEG = 180 / Math.PI;

/** One short phrase for what keeps a car slow: the recovery leg, else the limit in force, else "free". */
export function reasonOf(w: BotWhy, speedMs: number): string {
  if (w.leg !== null) return `${w.state} ${w.leg}${w.state === "unstuck" ? (w.planned ? " planned" : " fixed") : ""}`;
  const state = w.state.split(" ")[0]!;
  const h = w.holds[0];
  const moving = Math.abs(speedMs) < 1 ? "standing" : "rolling";
  return `${state}: ${h !== undefined && h.capMs < HOLD_MS ? h.by : "free"}, ${moving}`;
}

/** The reasons of a jam, longest first, as "12.3 s reason". */
export function tallyLines(why: ReadonlyMap<string, number>, max = 8): string[] {
  return [...why.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, max)
    .map(([k, s]) => `${s.toFixed(1)} s ${k}`);
}

const f1 = (x: number): string => x.toFixed(1);

export class RaceTrace {
  /** Jams of MIN_JAM_S or more, in race order. */
  readonly jams: TraceJam[] = [];
  readonly events: TraceEvent[] = [];
  /** Frames of the requested window. */
  readonly frames: string[][] = [];
  private session: RaceSession | null = null;
  private open: TraceJam | null = null;
  private lastT = 0;
  private nextWindowT = -Infinity;
  private nextJamT = 0;
  private readonly prevState: string[] = [];
  private readonly prevResets: number[] = [];
  private readonly prevWrecked: boolean[] = [];
  private barriers = 0;

  constructor(private readonly opts: TraceOptions = {}) {}

  attach(session: RaceSession): void {
    this.session = session;
    if (!this.opts.events) return;
    const before = session.onDamageEvent;
    session.onDamageEvent = (target, e) => {
      before?.(target, e);
      if (target >= session.racers.length || (e.lost < 1 && !e.wrecked)) return;
      const by = e.source === target ? "itself" : e.source >= 0 ? `#${e.source}` : "the world";
      this.log(this.lastT, `#${target} loses ${f1(e.lost)} HP: ${e.kind}${e.item ? ` (${e.item})` : ""} by ${by}${e.wrecked ? ", WRECKED" : ""}`);
    };
  }

  private log(t: number, text: string): void {
    this.events.push({ t, text });
  }

  /** One sample, after an advance: `jamRunS` = the length of the jam stretch running now (0 = none). */
  sample(s: DebugSnapshot, jamRunS: number): void {
    const session = this.session;
    if (session === null) return;
    const t = s.raceTime;
    const dt = Math.max(0, t - this.lastT);
    this.lastT = t;
    const every = this.opts.everyS ?? 1;
    if (this.opts.events) this.watch(s, session);
    const w = this.opts.window;
    if (w !== undefined && t >= w.from && t <= w.to && t >= this.nextWindowT - 1e-6) {
      this.nextWindowT = t + every;
      this.frames.push(this.frame(s, session, this.opts.cars ?? s.racers.map((_, i) => i)));
    }
    if (jamRunS <= 0) {
      this.close();
      return;
    }
    if (this.open !== null && jamRunS < this.open.lengthS) this.close(); // a new stretch right after the last
    const jam: TraceJam = this.open ?? { from: t - jamRunS, lengthS: 0, frames: [], why: new Map<string, number>() };
    this.open = jam;
    if (jam.lengthS === 0) this.nextJamT = t;
    jam.lengthS = jamRunS;
    const slow: number[] = [];
    s.racers.forEach((r, i) => {
      if (r.wrecked || r.finished || r.speedKmh >= SLOW_KMH) return;
      slow.push(i);
      const why = session.botOf(i)?.explain(session.racers[i]!);
      if (!why) return;
      const k = reasonOf(why, r.forwardSpeed);
      jam.why.set(k, (jam.why.get(k) ?? 0) + dt);
    });
    if (t >= this.nextJamT - 1e-6) {
      this.nextJamT = t + every;
      jam.frames.push(this.frame(s, session, slow));
    }
  }

  /** The race is over: closes a jam that was still running. */
  finish(): void {
    this.close();
  }

  private close(): void {
    if (this.open !== null && this.open.lengthS >= MIN_JAM_S - 1e-6) this.jams.push(this.open);
    this.open = null;
  }

  get longest(): TraceJam | null {
    let best: TraceJam | null = null;
    for (const j of this.jams) if (best === null || j.lengthS > best.lengthS) best = j;
    return best;
  }

  private watch(s: DebugSnapshot, session: RaceSession): void {
    const t = s.raceTime;
    s.racers.forEach((r, i) => {
      const bot = session.botOf(i);
      if (!bot) return;
      const rec = bot.recover;
      const state = rec.state;
      const was = this.prevState[i];
      if (was !== undefined && was !== state)
        this.log(t, `#${i} ${was} -> ${state}${state === "unstuck" ? ` (${rec.machine.stuckBy}, ${rec.escapePlanned ? "planned" : "fixed"} reverse)` : ""}`);
      this.prevState[i] = state;
      const resets = rec.machine.resets;
      if (resets > (this.prevResets[i] ?? 0)) this.log(t, `#${i} presses reset`);
      this.prevResets[i] = resets;
      if (r.wrecked && !this.prevWrecked[i]) this.log(t, `#${i} is wrecked`);
      this.prevWrecked[i] = r.wrecked;
    });
    const n = session.barrierList.length;
    if (n !== this.barriers) this.log(t, `barriers on the road: ${this.barriers} -> ${n}`);
    this.barriers = n;
  }

  /** Header (time, obstacles near the cars) and one row per car: lap distance, lateral, heading to the road, speed, reason. */
  private frame(s: DebugSnapshot, session: RaceSession, cars: readonly number[]): string[] {
    const track = session.track;
    const place = (p: { x: number; y: number; z: number }): string => {
      const n = track.nearest(p as never);
      return `${f1(n.progress * track.length)} m, ${f1(n.lateral)}`;
    };
    const near = (p: { x: number; z: number }): boolean =>
      cars.some((i) => Math.hypot(session.racers[i]!.position.x - p.x, session.racers[i]!.position.z - p.z) < NEAR_M);
    const things = [
      ...session.barrierList.filter((b) => near(b.position)).map((b) => `barrier ${place(b.position)}`),
      ...session.cars.slice(session.racers.length).filter((c) => near(c.position)).map((c) => `parked ${place(c.position)}`),
    ];
    const rows = [`t ${f1(s.raceTime)}${things.length > 0 ? `  [${things.join(" | ")}]` : ""}`];
    for (const i of cars) {
      const r = s.racers[i]!;
      const car = session.racers[i]!;
      const n = track.nearest(car.position);
      const h = Math.atan2(Math.sin(car.heading - n.heading), Math.cos(car.heading - n.heading)) * DEG;
      let row = `#${i} ${f1(n.progress * track.length).padStart(7)} m ${f1(n.lateral).padStart(5)} h${h.toFixed(0).padStart(4)} ${f1(r.forwardSpeed).padStart(5)} m/s`;
      const w = r.wrecked || r.finished ? null : session.botOf(i)?.explain(car);
      if (r.wrecked) row += "  wrecked";
      else if (r.finished) row += "  finished";
      else if (w) {
        row += `  ${reasonOf(w, r.forwardSpeed)}`;
        if (w.leg !== null) row += w.state === "unstuck" ? ` (by ${w.stuckBy})` : "";
        else {
          if (w.holds.length > 0) row += `  caps ${w.holds.map((c) => `${c.by} ${f1(c.capMs)}`).join(", ")}`;
          if (w.lead !== null) row += `  lead ${w.lead === "hazard" ? "hazard" : w.lead >= session.racers.length ? "parked" : `#${w.lead}`} ${f1(w.leadGapM)} m`;
          row += `  off ${f1(w.offsetM)}->${f1(w.targetM)}${w.corridor ? " corridor" : ""}${w.shut ? " SHUT" : ""}`;
        }
        row += `  want ${f1(w.wantMs)} pedals ${f1(w.throttle)}/${f1(w.brake)} steer ${f1(w.steer)}`;
      }
      rows.push(row);
    }
    return rows;
  }
}

/** A jam as text: header, the tally of reasons, then the frames (at most `maxFrames`). */
export function jamLines(j: TraceJam, maxFrames = 12): string[] {
  const out = [`${f1(j.lengthS)} s from t ${f1(j.from)}; car-seconds: ${tallyLines(j.why).join(" | ")}`];
  for (const fr of j.frames.slice(0, maxFrames)) out.push(...fr.map((l, k) => (k === 0 ? l : `  ${l}`)));
  return out;
}
