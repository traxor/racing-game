// Unit suites: the tutorial's objective strip (fraction, tone, text at start / mid / done) for every objective type. Pure logic.
import {
  DRIFT_GRACE_S,
  SLOW_DOWN_MIN_KMH,
  newObjState,
  objectiveProgress,
  slowDownTarget,
  speedIsLow,
  tickObjective,
} from "../tutorial/objectives";
import type { ObjSample, ObjState } from "../tutorial/objectives";
import { TUTORIAL_STEPS } from "../tutorial/script";
import type { ObjectiveRule, TutorialStep } from "../tutorial/script";
import { objectiveText } from "../tutorial/tutorialText";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = 1 / 60;
const SAMPLE: ObjSample = {
  speedKmh: 0,
  offRoad: false,
  drifting: false,
  boostBurnedS: 0,
  finished: false,
  rookieOily: false,
  heading: 0,
  towing: false,
  anchored: false,
  lockLost: false,
  way: 0,
  wayTotal: 0,
};
const step = (id: string): TutorialStep => TUTORIAL_STEPS.find((s) => s.id === id)!;

/** The strip's text and bar for the current state of a step's objective. */
function strip(
  st: TutorialStep,
  s: ObjState,
  speed: number,
  done = false,
): { text: string; fraction: number; tone: string } {
  const pr = objectiveProgress(st.objective!.spec, s, speed);
  return {
    text: objectiveText(st, { progress: pr.progress, target: pr.target, done, tone: pr.tone, aux: pr.aux }),
    fraction: done ? 1 : pr.fraction,
    tone: pr.tone,
  };
}
const tick = (rl: ObjectiveRule, s: ObjState, p: Partial<ObjSample>, n = 1): void => {
  for (let i = 0; i < n; i++) tickObjective(rl, s, { ...SAMPLE, ...p }, DT, false);
};

function types(r: UnitRecorder): void {
  // speedAtLeast: the live speed
  let st = step("throttle");
  let s = newObjState();
  let v = strip(st, s, 0);
  r.eq("strip speedAtLeast: start", [v.text, v.fraction], ["Reach 60 km/h  0 km/h", 0]);
  v = strip(st, s, 42);
  r.eq("strip speedAtLeast: live speed", [v.text, v.fraction], ["Reach 60 km/h  42 km/h", 0.7]);
  r.eq("strip speedAtLeast: done", strip(st, s, 70, true).text, "Reach 60 km/h  60/60");

  // stayOnRoad: metres through the bends, a warning while off the road
  st = step("steer");
  let rl = st.objective!;
  s = newObjState();
  tick(rl, s, { way: 0, wayTotal: 300 });
  v = strip(st, s, 60);
  r.eq(
    "strip stayOnRoad: start",
    [v.text, v.fraction, v.tone],
    ["Stay on the road through the bends  300 m to go", 0, "normal"],
  );
  tick(rl, s, { way: 120, wayTotal: 300 });
  v = strip(st, s, 60);
  r.eq(
    "strip stayOnRoad: the way grows on the road",
    [v.text, v.fraction],
    ["Stay on the road through the bends  180 m to go", 0.4],
  );
  tick(rl, s, { way: 130, wayTotal: 300, offRoad: true }, 30); // 0.5 s off
  v = strip(st, s, 60);
  r.eq(
    "strip stayOnRoad: off the road warns with the allowance left",
    [v.text, v.tone],
    ["Get back on the road!  1.5 s left", "warn"],
  );
  tick(rl, s, { way: 140, wayTotal: 300, offRoad: true }, 150); // past the allowance
  r.eq("strip stayOnRoad: the allowance clamps at 0", strip(st, s, 60).text, "Get back on the road!  0.0 s left");
  s = newObjState();
  tick(rl, s, { way: 100, wayTotal: 300 });
  tick(rl, s, { way: 90, wayTotal: 300 });
  r.eq("strip stayOnRoad: the way is monotone", s.way, 100);
  r.eq("strip stayOnRoad: done", strip(st, s, 60, true).text, "Stay on the road through the bends");

  // speedBelowAt: live speed, good once slow enough (the verdict's comparison)
  st = step("puddle");
  s = newObjState();
  v = strip(st, s, 123);
  r.eq("strip speedBelowAt: too fast", [v.text, v.tone], ["Slow below 95 km/h before the puddle  123 km/h", "normal"]);
  r.ok("strip speedBelowAt: the bar grows as the car slows", strip(st, s, 100).fraction > v.fraction && v.fraction > 0);
  v = strip(st, s, 72);
  r.eq(
    "strip speedBelowAt: slow enough",
    [v.text, v.fraction, v.tone],
    ["Good speed, hold it to the puddle  72 km/h", 1, "good"],
  );
  r.eq(
    "strip speedBelowAt: the limit itself is not slow enough",
    [speedIsLow(95, 95), strip(st, s, 95).tone],
    [false, "normal"],
  );
  r.eq("strip speedBelowAt: done", strip(st, s, 72, true).text, "Slow below 95 km/h before the puddle");
  const at = tickObjective(st.objective!, s, { ...SAMPLE, speedKmh: 94.9 }, DT, true);
  r.eq("strip speedBelowAt: good means the verdict is done", [strip(st, s, 94.9).tone, at], ["good", "done"]);

  // slowDown: km/h lost out of half the speed at the start, whatever that speed was
  st = step("brake");
  rl = st.objective!;
  for (const [from, want] of [
    [188, 95],
    [130, 65],
    [60, 30],
  ] as const) {
    s = newObjState();
    tick(rl, s, { speedKmh: from });
    v = strip(st, s, from);
    r.eq(`strip slowDown from ${from}: start`, [v.text, v.fraction], [`Lose half your speed  0 / ${want} km/h`, 0]);
    const part = tickObjective(rl, s, { ...SAMPLE, speedKmh: from - want + 1 }, DT, false);
    v = strip(st, s, from - want + 1);
    r.eq(
      `strip slowDown from ${from}: one km/h short`,
      [part, v.text],
      ["pending", `Lose half your speed  ${want - 1} / ${want} km/h`],
    );
    const full = tickObjective(rl, s, { ...SAMPLE, speedKmh: from - want }, DT, false);
    r.eq(`strip slowDown from ${from}: done at once`, [full, strip(st, s, from - want).fraction], ["done", 1]);
  }
  s = newObjState();
  tick(rl, s, { speedKmh: 100 });
  tick(rl, s, { speedKmh: 120 });
  v = strip(st, s, 90);
  r.eq("strip slowDown: speeding up first does not count", v.text, "Lose half your speed  30 / 50 km/h");
  tick(rl, s, { speedKmh: 110 });
  r.eq("strip slowDown: speeding up again takes it back", strip(st, s, 110).text, "Lose half your speed  10 / 50 km/h");
  r.eq("strip slowDown: a crawling car still has to slow down", slowDownTarget(4, 0.5), SLOW_DOWN_MIN_KMH);
  s = newObjState();
  r.eq(
    "strip slowDown: holding the speed to the turn fails",
    tickObjective(rl, s, { ...SAMPLE, speedKmh: 130 }, DT, true),
    "failed",
  );
  r.eq("strip slowDown: done", strip(st, s, 60, true).text, "Lose half your speed");

  // reach: metres to go
  for (const [id, words] of [
    ["crossing", "Cross when the road is clear"],
    ["jump", "Clear the gap"],
    ["rockfall", "Get past the falling rocks"],
  ] as const) {
    st = step(id);
    rl = st.objective!;
    s = newObjState();
    tick(rl, s, { way: 0, wayTotal: 80 });
    r.eq(`strip reach ${id}: start`, [strip(st, s, 0).text, strip(st, s, 0).fraction], [`${words}  80 m to go`, 0]);
    tick(rl, s, { way: 50, wayTotal: 80 });
    r.eq(`strip reach ${id}: mid`, [strip(st, s, 0).text, strip(st, s, 0).fraction], [`${words}  30 m to go`, 0.625]);
    r.eq(`strip reach ${id}: done`, strip(st, s, 0, true).text, words);
  }

  // driftSeconds: the current run, with a grace for a flicker
  st = step("drift");
  rl = st.objective!;
  s = newObjState();
  tick(rl, s, { drifting: true }, 48); // 0.8 s
  v = strip(st, s, 80);
  r.eq("strip drift: live run", v.text, "Drift 0.8 / 1.5 s");
  tick(rl, s, {}, 6); // a 0.1 s flicker
  tick(rl, s, { drifting: true }, 6);
  r.ok(
    "strip drift: a flicker does not break the run and its gap is not counted",
    Math.abs(s.driftRun - 0.9) < 1e-6,
    String(s.driftRun),
  );
  tick(rl, s, {}, Math.round((DRIFT_GRACE_S + 0.05) / DT));
  v = strip(st, s, 80);
  r.eq("strip drift: the number returns to 0 when the drift ends", [v.text, v.fraction], ["Drift 0.0 / 1.5 s", 0]);
  s = newObjState();
  let res = "pending";
  for (let i = 0; i < 100 && res === "pending"; i++)
    res = tickObjective(rl, s, { ...SAMPLE, drifting: true }, DT, false);
  r.eq("strip drift: one continuous run completes", res, "done");
  r.eq("strip drift: done", strip(st, s, 80, true).text, "Drift 1.5 / 1.5 s");

  // counts: the oil hit agrees with the verdict
  st = step("oil");
  rl = st.objective!;
  s = newObjState();
  r.eq("strip rookieHit: start", objectiveProgress(rl.spec, s, 0, false).progress, 0);
  r.eq("strip rookieHit: oil through the slick counts", objectiveProgress(rl.spec, s, 0, true).progress, 1);
  r.eq("strip rookieHit: done", strip(st, s, 0, true).text.endsWith("1/1"), true);
  st = step("seeker");
  s = newObjState();
  v = strip(st, s, 0);
  r.eq("strip hitDummy: start", [v.text, v.fraction], ["Hit a target  0/1", 0]);
  r.eq("strip hitDummy: done", strip(st, s, 0, true).text, "Hit a target  1/1");

  // no counter for repaired / finish
  r.eq("strip repaired: no bar without a way", strip(step("repair"), newObjState(), 0).fraction, -1);
  r.eq("strip finish: no bar", strip(step("finish"), newObjState(), 0).fraction, -1);
}

function everyDoneText(r: UnitRecorder): void {
  let n = 0;
  for (const st of TUTORIAL_STEPS) {
    if (!st.objective) continue;
    n++;
    const t = objectiveText(st, { progress: 0, target: 1, done: true });
    r.ok(`done text ${st.id}: not empty, no unfinished count`, t.length > 0 && !/(^|\D)0\/\d/.test(t), t);
    const sentence = ["stayOnRoad", "reach", "speedBelowAt", "slowDown"].includes(st.objective.spec.type);
    r.ok(
      `done text ${st.id}: the sentence types carry no live number`,
      !sentence || !/\d/.test(t.replace(/\d+ km\/h before/, "")),
      t,
    );
  }
  r.ok("every objective step has a done text", n > 10, String(n));
}

export function tutorialStripSuites(): UnitSuite[] {
  return [
    { name: "unit: tutorial strip types", run: types },
    { name: "unit: tutorial strip done texts", run: everyDoneText },
  ];
}
