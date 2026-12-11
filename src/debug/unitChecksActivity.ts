// Unit suites: the online activity rule (src/race/activity.ts) and InputQueue freshness. Pure logic.
import { TUNING } from "../config/tuning";
import { ActivityTracker, isNeutral } from "../race/activity";
import type { Activity, ActivitySample, IdleRetireLimits } from "../race/activity";
import { InputQueue } from "../race/InputQueue";
import { NEUTRAL_INPUT } from "../types";
import type { InputState } from "../types";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = 1 / 60;
const RULE = { pedalThreshold: 0.05, steerDeadZone: 0.15 };
const LIMITS: IdleRetireLimits = { idleS: 20, noProgressS: 90, graceAfterGoS: 10 };

const inp = (o: Partial<InputState>): InputState => ({ ...NEUTRAL_INPUT, ...o });

function neutralChecks(r: UnitRecorder): void {
  r.ok("neutral input is neutral", isNeutral(NEUTRAL_INPUT, RULE));
  r.eq(
    "small noise stays neutral (pedals at the threshold, steer inside the dead zone)",
    [
      isNeutral(inp({ throttle: 0.05 }), RULE),
      isNeutral(inp({ brake: 0.04 }), RULE),
      isNeutral(inp({ steer: -0.15 }), RULE),
    ],
    [true, true, true],
  );
  r.eq(
    "any pedal, steer beyond the dead zone or any button counts as driving",
    [
      inp({ throttle: 0.2 }),
      inp({ brake: 1 }),
      inp({ steer: 0.3 }),
      inp({ steer: -1 }),
      inp({ drift: true }),
      inp({ useItem: true }),
      inp({ useSecondary: true }),
      inp({ useFront: true }),
      inp({ lookBack: true }),
      inp({ reset: true }),
    ].map((i) => isNeutral(i, RULE)),
    [false, false, false, false, false, false, false, false, false, false],
  );
  const t = TUNING.race.idle;
  r.ok(
    "TUNING.race.idle: the accepted numbers (idle 20 s, no progress 90 s, grace 10 s) and a small dead zone",
    t.idleS === 20 && t.noProgressS === 90 && t.graceAfterGoS === 10 && t.steerDeadZone > 0 && t.steerDeadZone <= 0.25,
    JSON.stringify(t),
  );
}

/** Runs the tracker from race time 0 for `seconds`, with `sample(t)` per tick; returns the first non-active state and
 *  its race time, or null. */
function run(
  tr: ActivityTracker,
  seconds: number,
  sample: (t: number, k: number) => ActivitySample,
  limits = LIMITS,
  t0 = 0,
): { state: Activity; at: number } | null {
  const ticks = Math.round(seconds / DT);
  for (let k = 1; k <= ticks; k++) {
    const t = t0 + k * DT;
    const s = tr.step(DT, t, sample(t, k), limits);
    if (s !== "active") return { state: s, at: t };
  }
  return null;
}

const idle = (): ActivitySample => ({ drove: false, progressed: false, hold: false });

function trackerChecks(r: UnitRecorder): void {
  // idle from GO: retired at idleS (after the grace)
  let res = run(new ActivityTracker(), 60, idle);
  r.ok(
    "idle from GO: idle at 20 s",
    !!res && res.state === "idle" && Math.abs(res.at - 20) < 1.5 * DT,
    JSON.stringify(res),
  );

  // driving but never a gate: stalled at noProgressS
  res = run(new ActivityTracker(), 200, () => ({ drove: true, progressed: false, hold: false }));
  r.ok(
    "driving, no gate: stalled at 90 s",
    !!res && res.state === "stalled" && Math.abs(res.at - 90) < 1.5 * DT,
    JSON.stringify(res),
  );

  // driving and a gate every 60 s: never retired
  res = run(new ActivityTracker(), 400, (_t, k) => ({ drove: true, progressed: k % 3600 === 0, hold: false }));
  r.eq("driving with a gate every 60 s: never retired (a slow racer is not cut off)", res, null);

  // a touch of input every 19 s keeps the idle clock from running out
  res = run(new ActivityTracker(), 120, (_t, k) => ({
    drove: k % 1140 === 0,
    progressed: k % 3600 === 0,
    hold: false,
  }));
  r.eq("one input every 19 s: not idle", res, null);

  // the grace period: a short idle limit never retires before graceAfterGoS, then at once
  const short: IdleRetireLimits = { idleS: 2, noProgressS: 90, graceAfterGoS: 10 };
  res = run(new ActivityTracker(), 30, idle, short);
  r.ok(
    "idle limit under the grace: retired at the grace, not before",
    !!res && res.state === "idle" && Math.abs(res.at - 10) < 1.5 * DT,
    JSON.stringify(res),
  );

  // hold (wrecked): the clocks stand still, without restarting
  const tr = new ActivityTracker();
  run(tr, 15, idle); // idle for 15 s
  const held = run(tr, 30, () => ({ drove: false, progressed: false, hold: true }), LIMITS, 15);
  r.eq("held (wrecked) for 30 s: no retirement while held", held, null);
  r.near("held: the idle clock kept its 15 s", tr.idleFor, 15, 1e-6);
  res = run(tr, 10, idle, LIMITS, 45);
  r.ok(
    "after the hold the idle clock resumes: idle 5 s later",
    !!res && res.state === "idle" && Math.abs(res.at - 50) < 1.5 * DT,
    JSON.stringify(res),
  );

  // idle wins over stalled when both run out on the same tick
  const both = new ActivityTracker();
  both.idleFor = 30;
  both.stalledFor = 100;
  r.eq("idle reported before stalled", both.status(50, LIMITS), "idle");
  r.eq("grace: active whatever the clocks", both.status(9.9, LIMITS), "active");

  // a reset press is input, not progress: a wedged car pressing reset is stalled, not idle
  res = run(new ActivityTracker(), 200, (_t, k) => ({ drove: k % 300 === 0, progressed: false, hold: false }));
  r.ok(
    "reset every 5 s, never a gate: stalled at 90 s, never idle",
    !!res && res.state === "stalled",
    JSON.stringify(res),
  );

  both.reset();
  r.eq("reset() zeroes the clocks", [both.idleFor, both.stalledFor], [0, 0]);
}

function queueChecks(r: UnitRecorder): void {
  const q = new InputQueue();
  q.take(0);
  r.eq("nothing queued: not fresh (neutral repeated)", q.fresh, false);
  q.push(1, { throttle: 1 });
  const a = q.take(1);
  r.ok("a queued tick is fresh", q.fresh && a.throttle === 1, `fresh ${q.fresh}`);
  const b = q.take(2);
  r.ok("the next tick with nothing queued repeats it, not fresh", !q.fresh && b.throttle === 1, `fresh ${q.fresh}`);
  q.push(5, { steer: 1 });
  q.take(3);
  r.eq("a future tick does not make an earlier one fresh", q.fresh, false);
  q.take(6);
  r.eq("taking past the queued tick: fresh", q.fresh, true);
  q.clear();
  r.eq("clear(): not fresh", q.fresh, false);
}

export function activitySuites(): UnitSuite[] {
  return [
    { name: "unit: activity neutral input", run: neutralChecks },
    { name: "unit: activity tracker", run: trackerChecks },
    { name: "unit: input queue freshness", run: queueChecks },
  ];
}
