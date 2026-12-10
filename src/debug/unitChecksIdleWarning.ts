// Unit suites: the idle warning (src/race/idleWarning.ts, v19 WP3 step 4): what to show from the clocks, and the client's
// estimate against a model of the server (the same ActivityTracker stepped on the server's ticks) with input lead,
// snapshot delay and rate, a hidden tab and a wreck hold. Pure logic.
import { TUNING } from "../config/tuning";
import { CAR_FLAG_WRECKED } from "../net/protocol";
import { ActivityTracker, isNeutral } from "../race/activity";
import { IdleEstimate, idleWarning, idleWarningText, retireOutlook, retiredNote } from "../race/idleWarning";
import type { IdleSnapshot, IdleWarnLimits, IdleWarning, RetireReason } from "../race/idleWarning";
import { NEUTRAL_INPUT } from "../types";
import type { InputState } from "../types";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = 1 / 60;
const RULE = { pedalThreshold: 0.05, steerDeadZone: 0.15 };
const LIMITS: IdleWarnLimits = { idleS: 20, noProgressS: 90, graceAfterGoS: 10, warnS: 10 };

function outlookChecks(r: UnitRecorder): void {
  const t = TUNING.race.idle;
  r.ok("TUNING.race.idle.warnS: 10 s (under idleS)", t.warnS === 10 && t.warnS < t.idleS, String(t.warnS));
  r.eq("idle 9.9 s at race time 30: no warning (10.1 s left)", idleWarning(9.9, 9.9, 30, LIMITS), null);
  r.eq("idle 10 s: the warning starts at 10", idleWarning(10, 10, 30, LIMITS), { reason: "idle", seconds: 10 });
  r.eq("idle 12.3 s: 7.7 s left counts 8", idleWarning(12.3, 12.3, 30, LIMITS), { reason: "idle", seconds: 8 });
  r.eq("idle 19.99 s: counts 1", idleWarning(19.99, 19.99, 30, LIMITS), { reason: "idle", seconds: 1 });
  r.eq("idle past the limit: never below 1", idleWarning(25, 25, 30, LIMITS), { reason: "idle", seconds: 1 });
  r.eq(
    "the grace period: idle 3 s at race time 3 retires at 20 s, not before (no warning yet)",
    idleWarning(3, 3, 3, LIMITS),
    null,
  );
  r.eq(
    "the grace period holds a short idle limit: idleS 5, idle 5 s at race time 5 retires at the 10 s grace end",
    retireOutlook(5, 5, 5, { ...LIMITS, idleS: 5 }),
    { reason: "idle", left: 5 },
  );
  r.eq("driving but no gate for 82.5 s: stalled, 7.5 s left counts 8", idleWarning(0.5, 82.5, 120, LIMITS), {
    reason: "stalled",
    seconds: 8,
  });
  r.eq(
    "both near: the sooner one (stalled 3 s left beats idle 5 s left)",
    idleWarning(15, 87, 120, LIMITS)?.reason,
    "stalled",
  );
  r.eq("a tie goes to idle (the server checks it first)", retireOutlook(20, 90, 120, LIMITS).reason, "idle");
  r.eq(
    "texts",
    [
      idleWarningText({ reason: "idle", seconds: 7 }),
      idleWarningText({ reason: "stalled", seconds: 7 }),
      retiredNote("idle"),
      retiredNote("stalled"),
      retiredNote(null),
    ],
    [
      "DRIVE OR YOU WILL BE RETIRED IN 7",
      "PASS A CHECKPOINT OR YOU WILL BE RETIRED IN 7",
      "RETIRED: NO INPUT",
      "RETIRED: NO PROGRESS",
      "RETIRED",
    ],
  );
}

// ------------------------------------------------------------------ client estimate vs a server model

const GO = 180; // 3 s countdown
const LEAD = 4; // input lead (ticks): the client samples tick T + LEAD at server tick T
const DELAY = 3; // a snapshot reaches the client this many ticks after the server made it
const SNAP_EVERY = 2;
const KEEP = 120; // NetClient keeps about 2 s of snapshots

const DRIVE: InputState = { ...NEUTRAL_INPUT, throttle: 1 };
const STEER: InputState = { ...NEUTRAL_INPUT, steer: 1 };

interface Script {
  /** The input the client samples for tick `t` (race time of that tick `rt`), or null: nothing sampled (hidden tab). */
  input(t: number, rt: number): InputState | null;
  /** The client runs a frame at server tick T (ingests snapshots, reads the warning). Default always. */
  frame?(rt: number): boolean;
  gate?(rt: number): boolean;
  /** The snapshot made at race time `rt` reaches the client (default true). */
  link?(rt: number): boolean;
  wrecked?(rt: number): boolean;
  finishAt?: number;
  seconds: number;
}

interface SimOut {
  /** Server: race time of the retirement and why (null: never). */
  retiredAt: number | null;
  reason: RetireReason | null;
  /** Client: race time the warning first showed, and its reason then. */
  firstWarn: number | null;
  firstReason: RetireReason | null;
  /** Client warning by race time (sampled at the frames). */
  warnAt: (rt: number) => IdleWarning | null | undefined;
  /** Largest |client left - server left| while both are within 12 s of a retirement (s). */
  maxErr: number;
  est: IdleEstimate;
}

function simulate(sc: Script): SimOut {
  const est = new IdleEstimate(LIMITS, RULE, DT);
  const server = new ActivityTracker();
  const sent = new Map<number, InputState>();
  const snaps: IdleSnapshot[] = [];
  let serial = 0;
  let retiredAt: number | null = null;
  let reason: RetireReason | null = null;
  let firstWarn: number | null = null;
  let firstReason: RetireReason | null = null;
  let maxErr = 0;
  const warns = new Map<number, IdleWarning | null>();
  const end = GO + Math.round(sc.seconds / DT);
  for (let T = 0; T <= end; T++) {
    const rt = (T - GO) * DT;
    // the client samples the input for T + LEAD (its frame runs; a hidden tab samples nothing)
    const frame = sc.frame?.(rt) ?? true;
    const ti = T + LEAD;
    const inp = frame && retiredAt === null ? sc.input(ti, (ti - GO) * DT) : null;
    if (inp) {
      sent.set(ti, inp);
      est.sent(ti, inp);
    }
    // the server tick
    const racing = T >= GO;
    const finished = sc.finishAt !== undefined && rt >= sc.finishAt;
    const wrecked = racing && !!sc.wrecked?.(rt);
    const gate = racing && !!sc.gate?.(rt);
    if (gate) serial++;
    if (racing && retiredAt === null && !finished) {
      const got = sent.get(T);
      const st = server.step(
        DT,
        rt,
        { drove: !!got && !isNeutral(got, RULE), progressed: gate, hold: wrecked },
        LIMITS,
      );
      if (st !== "active") {
        retiredAt = rt;
        reason = st;
      }
    }
    if (T % SNAP_EVERY === 0 && (sc.link?.(rt) ?? true))
      snaps.push({
        tick: T,
        clock: racing
          ? { phase: "racing", countdown: 0, raceTime: rt }
          : { phase: "countdown", countdown: (GO - T) * DT, raceTime: 0 },
        racers: [{ serial, finishTime: finished ? sc.finishAt! : null, retired: retiredAt !== null }],
        cars: [{ f: wrecked ? CAR_FLAG_WRECKED : 0 }],
      });
    if (!frame) continue;
    // the client's frame: the snapshots that arrived and are still kept
    const visible = snaps.filter((s) => s.tick <= T - DELAY && s.tick > T - DELAY - KEEP);
    est.ingest(visible, 0);
    const w = est.warning(Math.max(T, est.lastSentTick));
    warns.set(Math.round(rt * 100), w);
    if (w && firstWarn === null) {
      firstWarn = rt;
      firstReason = w.reason;
    }
    if (racing && retiredAt === null && !finished) {
      const truth = retireOutlook(server.idleFor, server.stalledFor, rt, LIMITS);
      const mine = est.project(Math.max(T, est.lastSentTick));
      if (mine && truth.left < 12 && mine.left < 12) maxErr = Math.max(maxErr, Math.abs(truth.left - mine.left));
    }
  }
  return {
    retiredAt,
    reason,
    firstWarn,
    firstReason,
    warnAt: (rt) => warns.get(Math.round(rt * 100)),
    maxErr,
    est,
  };
}

const fmt = (o: SimOut): string =>
  `server ${o.reason}@${o.retiredAt?.toFixed(2)}, warn ${o.firstReason}@${o.firstWarn?.toFixed(2)}, err ${o.maxErr.toFixed(3)}`;

function estimateChecks(r: UnitRecorder): void {
  // idle from GO (the pause menu sends neutral input)
  let o = simulate({ input: () => NEUTRAL_INPUT, seconds: 25 });
  r.ok("idle from GO: the server model retires idle at 20 s", o.reason === "idle" && near(o.retiredAt, 20), fmt(o));
  r.ok(
    "... the warning shows from about 10 s before (input lead: at most 0.1 s early, never late)",
    o.firstReason === "idle" && o.firstWarn !== null && o.firstWarn >= 9.88 && o.firstWarn <= 10.01,
    fmt(o),
  );
  r.eq("... counts 5 at race time 15", o.warnAt(15)?.seconds, 5);
  r.eq("... none during the countdown", o.warnAt(-1), null);
  r.ok(
    "... the estimate saw the retirement (no warning after, reason idle)",
    o.est.done === "retired" && o.est.retiredFor === "idle" && o.warnAt(22) === null,
    `${o.est.done} ${o.est.retiredFor}`,
  );
  r.range("... estimate within 0.1 s of the server's clock", o.maxErr, 0, 0.1);

  // drives 15 s, opens the pause menu (neutral), comes back at 31 s
  o = simulate({ input: (_t, rt) => (rt < 15 || rt >= 31 ? DRIVE : NEUTRAL_INPUT), seconds: 60 });
  r.ok("drive, pause at 15 s: warned from about 25 s", near(o.firstWarn, 25, 0.12) && o.firstReason === "idle", fmt(o));
  r.eq("... counts 7 at 28 s", o.warnAt(28)?.seconds, 7);
  r.eq("... driving again at 31 s clears it at once", o.warnAt(31.05), null);
  r.ok("... never retired", o.retiredAt === null && o.est.done === null, fmt(o));

  // fresh steer input, never a gate: stalled; a gate every 30 s: never
  o = simulate({ input: () => STEER, seconds: 95 });
  r.ok("steering, no gate: stalled at 90 s", o.reason === "stalled" && near(o.retiredAt, 90), fmt(o));
  r.ok("... warned from about 80 s, as stalled", near(o.firstWarn, 80, 0.12) && o.firstReason === "stalled", fmt(o));
  r.ok("... the retired note says no progress", o.est.retiredFor === "stalled", `${o.est.retiredFor}`);
  r.range(
    "... estimate within 0.1 s (gates arrive with the snapshot delay: the estimate errs early)",
    o.maxErr,
    0,
    0.1,
  );
  o = simulate({ input: () => STEER, gate: (rt) => Math.abs((rt % 30) - 29) < DT / 2, seconds: 120 });
  r.ok("a gate every 30 s: no warning, never retired", o.firstWarn === null && o.retiredAt === null, fmt(o));

  // wrecked from 12.5 s to 17.5 s while idle: the clocks hold (retired at 25 s); the count freezes during the wreck
  o = simulate({ input: () => NEUTRAL_INPUT, wrecked: (rt) => rt >= 12.5 && rt < 17.5, seconds: 30 });
  r.ok("idle with a 5 s wreck: retired at 25 s", o.reason === "idle" && near(o.retiredAt, 25), fmt(o));
  r.eq("... the count holds at 8 while wrecked", [o.warnAt(13)?.seconds, o.warnAt(16)?.seconds], [8, 8]);
  r.eq("... and runs on after the respawn (5 left at 20 s)", o.warnAt(20)?.seconds, 5);
  r.range("... estimate within 0.15 s (the wreck flag comes with the snapshots)", o.maxErr, 0, 0.15);

  // hidden tab: drives to 8 s, then no frame (nothing sent, nothing read) until 22 s, when the player is back on the
  // pause menu the hide opened (neutral input); snapshots older than 2 s are gone by then
  o = simulate({ input: (_t, rt) => (rt < 8 ? DRIVE : NEUTRAL_INPUT), frame: (rt) => rt < 8 || rt >= 22, seconds: 30 });
  r.ok("hidden tab from 8 s: the server retires idle at 28 s", o.reason === "idle" && near(o.retiredAt, 28), fmt(o));
  r.eq("... the first frame back (22 s) shows the caught-up count (6)", o.warnAt(22)?.seconds, 6);
  // the frames run but the snapshots stop (a stalled link): the count still runs from the inputs sent
  o = simulate({
    input: (_t, rt) => (rt < 5 ? DRIVE : NEUTRAL_INPUT),
    link: (rt) => rt < 12,
    seconds: 30,
  });
  r.eq("snapshots stop at 12 s, idle from 5 s: the count still runs (3 left at 22 s)", o.warnAt(22)?.seconds, 3);

  // finished: no warning afterwards
  o = simulate({ input: (_t, rt) => (rt < 20 ? DRIVE : NEUTRAL_INPUT), finishAt: 20, seconds: 45 });
  r.ok("finished at 20 s, idle after: no warning, never retired", o.firstWarn === null && o.retiredAt === null, fmt(o));
  r.eq("... the estimate is done", o.est.done, "finished");
}

function near(v: number | null, want: number, eps = 2.5 * DT): boolean {
  return v !== null && Math.abs(v - want) <= eps;
}

export function idleWarningSuites(): UnitSuite[] {
  return [
    { name: "unit: idle warning outlook", run: outlookChecks },
    { name: "unit: idle warning estimate", run: estimateChecks },
  ];
}
