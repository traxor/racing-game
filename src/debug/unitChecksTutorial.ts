// Unit suites: tutorial director, gates, objectives, zones, script validation (WP2). Pure logic: no scene.
import { ACTION_BIT, gateConfirm, gateStep, heldMask, newGateState } from "../tutorial/gates";
import {
  failureOutcome,
  newObjState,
  noteDecoy,
  noteDummyHit,
  noteRookieHit,
  noteShieldHit,
  tickObjective,
} from "../tutorial/objectives";
import type { ObjSample } from "../tutorial/objectives";
import { Trail, RookieDriver } from "../tutorial/rookieDriver";
import { TUTORIAL_STEPS, TUTORIAL_TUNING, TUTORIAL_ZONE_IDS } from "../tutorial/script";
import type { GateSpec, ObjectiveRule, TutorialStep } from "../tutorial/script";
import { checkScript } from "../tutorial/scriptCheck";
import { TutorialDirector, newPlayerSample } from "../tutorial/TutorialDirector";
import type { PlayerSample, TutorialHost } from "../tutorial/TutorialDirector";
import { checkZones, lapDistance, zoneReached } from "../tutorial/zones";
import { NEUTRAL_INPUT } from "../types";
import type { InputState, ItemId } from "../types";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = 1 / 60;
const inp = (o: Partial<InputState> = {}): InputState => ({ ...NEUTRAL_INPUT, ...o });
const MIN = TUTORIAL_TUNING.minCardS;

/** Feeds `n` frozen samples of `input`; returns the first result that passed (or the last). */
function feed(g: ReturnType<typeof newGateState>, gate: GateSpec, input: InputState, seconds: number): boolean {
  const n = Math.round(seconds / DT);
  let passed = false;
  for (let i = 0; i < n; i++) passed = gateStep(g, gate, heldMask(input), DT, MIN).passed || passed;
  return passed;
}

function gates(r: UnitRecorder): void {
  const press = (
    ...any: (
      | "throttle"
      | "brake"
      | "steerLeft"
      | "steerRight"
      | "drift"
      | "primary"
      | "secondary"
      | "front"
      | "lookBack"
      | "reset"
    )[]
  ): GateSpec => ({ kind: "press", any });
  const thr = press("throttle");
  // a press that starts after the card is up counts
  let g = newGateState(0);
  r.ok("gate: idle samples do not pass", !feed(g, thr, inp(), 1));
  r.ok("gate: a fresh press after minCardS passes", feed(g, thr, inp({ throttle: 1 }), 0.1));
  // held from before the freeze does not count
  g = newGateState(heldMask(inp({ throttle: 1 })));
  r.ok("gate: throttle held from before the freeze does not pass", !feed(g, thr, inp({ throttle: 1 }), 2));
  r.ok("gate: ...release and press again passes", (feed(g, thr, inp(), 0.1), feed(g, thr, inp({ throttle: 1 }), 0.1)));
  // a press before the card has been up minCardS is discarded
  g = newGateState(0);
  r.ok("gate: a press before minCardS does not pass", !feed(g, thr, inp({ throttle: 1 }), MIN * 0.6));
  r.ok("gate: ...even when still held after minCardS", !feed(g, thr, inp({ throttle: 1 }), 1));
  // the Front fire button (v23): a fresh press passes, one held from before the freeze does not
  const front = press("front");
  g = newGateState(0);
  r.ok("gate: no front press, no pass", !feed(g, front, inp({ useSecondary: true }), 1));
  r.ok("gate: a fresh Front fire press passes", feed(g, front, inp({ useFront: true }), 0.1));
  g = newGateState(heldMask(inp({ useFront: true })));
  r.ok("gate: Front fire held from before the freeze does not pass", !feed(g, front, inp({ useFront: true }), 2));
  // any: either steer direction
  const steer = press("steerLeft", "steerRight");
  g = newGateState(0);
  feed(g, steer, inp(), 0.6);
  r.ok("gate: any (steer left) passes", feed(g, steer, inp({ steer: -0.8 }), 0.05));
  g = newGateState(0);
  feed(g, steer, inp(), 0.6);
  r.ok("gate: any (steer right) passes", feed(g, steer, inp({ steer: 0.8 }), 0.05));
  g = newGateState(0);
  feed(g, steer, inp(), 0.6);
  r.ok("gate: a tiny stick deflection does not pass", !feed(g, steer, inp({ steer: 0.1 }), 0.3));
  // all + any: drift AND a direction
  const drift: GateSpec = { kind: "press", all: ["drift"], any: ["steerLeft", "steerRight"] };
  g = newGateState(0);
  feed(g, drift, inp(), 0.6);
  r.ok("gate: all+any: drift alone does not pass", !feed(g, drift, inp({ drift: true }), 0.3));
  g = newGateState(0);
  feed(g, drift, inp(), 0.6);
  r.ok("gate: all+any: steer alone does not pass", !feed(g, drift, inp({ steer: 1 }), 0.3));
  g = newGateState(0);
  feed(g, drift, inp(), 0.6);
  feed(g, drift, inp({ steer: 1 }), 0.2);
  r.ok("gate: all+any: drift pressed while steering passes", feed(g, drift, inp({ steer: 1, drift: true }), 0.05));
  g = newGateState(heldMask(inp({ steer: 1 })));
  r.ok(
    "gate: all+any: steer held from before + a fresh drift passes",
    (feed(g, drift, inp({ steer: 1 }), 0.6), feed(g, drift, inp({ steer: 1, drift: true }), 0.05)),
  );
  // look back then primary
  const lb: GateSpec = { kind: "press", all: ["lookBack", "primary"] };
  g = newGateState(0);
  feed(g, lb, inp(), 0.6);
  r.ok("gate: look back alone does not pass", !feed(g, lb, inp({ lookBack: true }), 0.3));
  r.ok("gate: ...then primary while looking back passes", feed(g, lb, inp({ lookBack: true, useItem: true }), 0.05));
  // hold gates are plain press gates
  const hold: GateSpec = { kind: "press", any: ["primary"], hold: true };
  g = newGateState(0);
  feed(g, hold, inp(), 0.6);
  r.ok(
    "gate: hold gate passes on the press and stays satisfied while held",
    feed(g, hold, inp({ useItem: true }), 0.05) && feed(g, hold, inp({ useItem: true }), 0.2),
  );
  // confirm gates
  const confirm: GateSpec = { kind: "confirm" };
  g = newGateState(0);
  feed(g, confirm, inp(), 0.2);
  gateConfirm(g, MIN); // too early: ignored
  r.ok("gate: confirm() before minCardS is ignored", !feed(g, confirm, inp(), 0.6));
  gateConfirm(g, MIN);
  r.ok("gate: confirm() once accepting passes", feed(g, confirm, inp(), DT));
  g = newGateState(0);
  feed(g, confirm, inp(), 0.6);
  r.ok("gate: a new Drift press continues a confirm card", feed(g, confirm, inp({ drift: true }), 0.05));
  g = newGateState(heldMask(inp({ drift: true })));
  r.ok("gate: Drift held from before does not continue a confirm card", !feed(g, confirm, inp({ drift: true }), 1));
  // confirm() also satisfies a press gate (touch Pedals: auto gas is already held)
  g = newGateState(heldMask(inp({ throttle: 1 })));
  feed(g, thr, inp({ throttle: 1 }), 0.6);
  gateConfirm(g, MIN);
  r.ok("gate: confirm() passes a press gate", feed(g, thr, inp({ throttle: 1 }), DT));
  g = newGateState(0);
  feed(g, thr, inp(), 0.2);
  gateConfirm(g, MIN);
  r.ok("gate: confirm() on a press gate before minCardS is ignored", !feed(g, thr, inp(), 0.6));
  r.eq(
    "gate: the held mask of an input",
    heldMask(inp({ throttle: 1, drift: true, reset: true })),
    ACTION_BIT.throttle | ACTION_BIT.drift | ACTION_BIT.reset,
  );
}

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
};
const rule = (spec: ObjectiveRule["spec"], more: Partial<ObjectiveRule> = {}): ObjectiveRule => ({ spec, ...more });

function objectives(r: UnitRecorder): void {
  let s = newObjState();
  let rl = rule({ type: "speedAtLeast", kmh: 60 }, { by: "bendsIn" });
  r.eq("objective: speed below target pends", tickObjective(rl, s, { ...SAMPLE, speedKmh: 40 }, DT, false), "pending");
  r.eq("objective: speed reached is done", tickObjective(rl, s, { ...SAMPLE, speedKmh: 61 }, DT, false), "done");
  s = newObjState();
  r.eq(
    "objective: speed not reached by the zone fails",
    tickObjective(rl, s, { ...SAMPLE, speedKmh: 40 }, DT, true),
    "failed",
  );

  rl = rule({ type: "stayOnRoad", maxOffRoadS: 2 }, { by: "bendsOut" });
  s = newObjState();
  let res = "pending";
  for (let i = 0; i < 100; i++) res = tickObjective(rl, s, { ...SAMPLE, offRoad: true }, DT, false); // 1.67 s
  r.eq("objective: off road for less than the allowance pends", res, "pending");
  for (let i = 0; i < 40; i++) res = tickObjective(rl, s, { ...SAMPLE, offRoad: true }, DT, false);
  r.eq("objective: off road beyond the allowance fails", res, "failed");
  s = newObjState();
  r.eq("objective: reaching the end zone on the road is done", tickObjective(rl, s, SAMPLE, DT, true), "done");

  rl = rule({ type: "speedBelowAt", kmh: 55 }, { by: "hairpinIn" });
  s = newObjState();
  r.eq(
    "objective: speedBelowAt is decided at the zone only",
    tickObjective(rl, s, { ...SAMPLE, speedKmh: 200 }, DT, false),
    "pending",
  );
  r.eq(
    "objective: slow enough at the zone is done",
    tickObjective(rl, s, { ...SAMPLE, speedKmh: 50 }, DT, true),
    "done",
  );
  s = newObjState();
  r.eq("objective: too fast at the zone fails", tickObjective(rl, s, { ...SAMPLE, speedKmh: 80 }, DT, true), "failed");

  rl = rule({ type: "driftSeconds", seconds: 1.5 }, { by: "sweeperOut" });
  s = newObjState();
  for (let i = 0; i < 60; i++) tickObjective(rl, s, { ...SAMPLE, drifting: true }, DT, false); // 1 s
  tickObjective(rl, s, SAMPLE, DT, false); // the slide ends: the run restarts
  for (let i = 0; i < 60; i++) res = tickObjective(rl, s, { ...SAMPLE, drifting: true }, DT, false);
  r.eq("objective: two short slides do not add up", res, "pending");
  for (let i = 0; i < 40; i++) res = tickObjective(rl, s, { ...SAMPLE, drifting: true }, DT, false);
  r.eq("objective: one continuous slide of 1.5 s is done", res, "done");

  rl = rule({ type: "hitDummy", item: "hornet", count: 2, distinct: true }, { by: "hornetOut" });
  s = newObjState();
  noteDummyHit(s, rl, 0, 5, 0, "hornet", 5, 0);
  noteDummyHit(s, rl, 0, 5, 0, "hornet", 5, 0);
  r.eq(
    "objective: two hits on the same dummy do not satisfy `distinct`",
    tickObjective(rl, s, SAMPLE, DT, false),
    "pending",
  );
  noteDummyHit(s, rl, 0, 6, 0, "missile", 5, 0); // wrong item
  noteDummyHit(s, rl, 0, 7, 1, "hornet", 5, 0); // wrong shooter
  r.eq("objective: other items and other shooters do not count", tickObjective(rl, s, SAMPLE, DT, false), "pending");
  noteDummyHit(s, rl, 0, 6, 0, "hornet", 0, 4); // fully absorbed still counts as a hit
  r.eq("objective: a second dummy satisfies `distinct`", tickObjective(rl, s, SAMPLE, DT, false), "done");
  r.eq("objective: not done by the zone fails", tickObjective(rl, newObjState(), SAMPLE, DT, true), "failed");

  rl = rule({ type: "rookieHit", item: "spikes" }, { timeoutS: 7 });
  s = newObjState();
  r.eq("objective: rookieHit pends", tickObjective(rl, s, SAMPLE, DT, false), "pending");
  noteRookieHit(s, "oil");
  r.eq("objective: another hazard kind does not count", tickObjective(rl, s, SAMPLE, DT, false), "pending");
  noteRookieHit(s, "spikes");
  r.eq("objective: the right hazard is done", tickObjective(rl, s, SAMPLE, DT, false), "done");
  s = newObjState();
  r.eq(
    "objective: oil counts from the Rookie's oily tyres",
    tickObjective(
      rule({ type: "rookieHit", item: "oil" }, { timeoutS: 7 }),
      s,
      { ...SAMPLE, rookieOily: true },
      DT,
      false,
    ),
    "done",
  );
  s = newObjState();
  let t = "pending";
  for (let i = 0; i < 7 * 60 + 2; i++) t = tickObjective(rl, s, SAMPLE, DT, false);
  r.eq("objective: a scripted event that never comes times out (passes anyway)", t, "timeout");

  s = newObjState();
  rl = rule({ type: "missileDecoyed" }, { timeoutS: 6 });
  noteDecoy(s);
  r.eq("objective: a decoy is done", tickObjective(rl, s, SAMPLE, DT, false), "done");
  s = newObjState();
  noteShieldHit(s);
  r.eq(
    "objective: a shield hit is done",
    tickObjective(rule({ type: "shieldHit" }, { timeoutS: 6 }), s, SAMPLE, DT, false),
    "done",
  );

  rl = rule({ type: "boostSeconds", seconds: 1 }, { by: "boostOut" });
  s = newObjState();
  tickObjective(rl, s, { ...SAMPLE, boostBurnedS: 10 }, DT, false); // burned before the step does not count
  r.eq(
    "objective: boost seconds count from the start of the objective",
    tickObjective(rl, s, { ...SAMPLE, boostBurnedS: 10.5 }, DT, false),
    "pending",
  );
  r.eq(
    "objective: ...one second of fuel is done",
    tickObjective(rl, s, { ...SAMPLE, boostBurnedS: 11 }, DT, false),
    "done",
  );
  r.eq(
    "objective: finish waits for the line",
    tickObjective(rule({ type: "finish" }), newObjState(), SAMPLE, DT, false),
    "pending",
  );
  r.eq(
    "objective: finish is done at the line",
    tickObjective(rule({ type: "finish" }), newObjState(), { ...SAMPLE, finished: true }, DT, false),
    "done",
  );

  // retry / pass-anyway decisions
  const rr = rule(
    { type: "speedBelowAt", kmh: 55 },
    { by: "hairpinIn", retry: { zone: "brakeBoard", back: 80, speedKmh: 95, max: 2 } },
  );
  r.eq("retry: the first failure retries", failureOutcome(rr, 1), "retry");
  r.eq("retry: the failure that reaches max passes anyway", failureOutcome(rr, 2), "passAnyway");
  r.eq("retry: a rule without retry passes anyway at once", failureOutcome(rule({ type: "finish" }), 1), "passAnyway");
}

function zones(r: UnitRecorder): void {
  const L = 3000;
  r.ok("zone: before the line (grid) nothing is reached", !zoneReached(lapDistance(-0.002, L), 275));
  r.ok("zone: passing a zone reaches it", zoneReached(lapDistance(0.1, L), 275));
  r.ok("zone: past the finish (progress > 1) every zone stays reached", zoneReached(lapDistance(1.02, L), 2990));
  r.ok("zone: a backward teleport (retry) un-reaches it", !zoneReached(lapDistance(0.05, L), 275));
  r.eq(
    "zone: checkZones accepts the script's ids in order",
    checkZones(TUTORIAL_ZONE_IDS.map((id, i) => ({ id, distance: 100 + i * 10 }))),
    [],
  );
  r.ok("zone: checkZones reports a missing zone", checkZones([{ id: "bendsIn", distance: 5 }]).length > 0);
  r.ok(
    "zone: checkZones reports an out-of-order zone",
    checkZones(TUTORIAL_ZONE_IDS.map((id, i) => ({ id, distance: id === "bendsOut" ? 1 : 100 + i * 10 }))).some((p) =>
      p.includes("bendsOut"),
    ),
  );
}

function script(r: UnitRecorder): void {
  r.eq("script: no problems", checkScript(TUTORIAL_STEPS), []);
  const bad: TutorialStep[] = [
    { id: "a", chapter: 1, kind: "freeze", at: null },
    { id: "a", chapter: 1, kind: "hint", at: "bendsOut", gate: { kind: "confirm" } },
  ];
  const problems = checkScript(bad);
  r.ok(
    "script: a freeze without a gate is reported",
    problems.some((p) => p.includes("without a gate")),
  );
  r.ok(
    "script: a gate on a hint is reported",
    problems.some((p) => p.includes("only freeze steps")),
  );
  r.ok(
    "script: duplicate ids are reported",
    problems.some((p) => p.includes("duplicate")),
  );
  r.ok(
    "script: untaught items are reported",
    problems.some((p) => p.includes("not taught")),
  );
  r.eq(
    "script: every freeze step has a gate and only they do",
    TUTORIAL_STEPS.filter((s) => (s.kind === "freeze") !== (s.gate !== undefined)).map((s) => s.id),
    [],
  );
}

// ------------------------------------------------------------------ the director against a fake world

interface Fake {
  host: TutorialHost;
  p: PlayerSample;
  log: string[];
  mounted: Set<ItemId>;
  dir: TutorialDirector;
}

function fakeWorld(steps?: readonly TutorialStep[]): Fake {
  const p = newPlayerSample();
  const log: string[] = [];
  const mounted = new Set<ItemId>();
  const host: TutorialHost = {
    trackLength: 3000,
    racerCount: 2,
    sample: (o) => Object.assign(o, p, { rookie: p.rookie }),
    hasItem: (id) => mounted.has(id),
    giveItem: (id) => {
      mounted.add(id);
      log.push(`give:${id}`);
    },
    teleportPlayer: (d, kmh) => {
      p.s = d;
      log.push(`tp:${Math.round(d)}@${kmh}`);
    },
    setPlayerCondition: (h, f) => log.push(`cond:${h}/${f}`),
    pointAt: (d, out) => {
      out.x = 0;
      out.z = d;
    },
    rookieTeleport: (d) => log.push(`rookieTp:${Math.round(d)}`),
    rookieRestore: () => log.push("rookieRestore"),
    rookiePark: () => log.push("rookiePark"),
    rookieFire: (id) => log.push(`rookieFire:${id}`),
  };
  const zones = new Map(TUTORIAL_ZONE_IDS.map((id, i) => [id, 100 + i * 50] as const));
  const dir = new TutorialDirector(host, zones, steps);
  return { host, p, log, mounted, dir };
}

const zoneD = (id: string): number => 100 + TUTORIAL_ZONE_IDS.indexOf(id as (typeof TUTORIAL_ZONE_IDS)[number]) * 50;

/** Ticks the director `seconds` with the player at distance p.s and the given input; headless-style freeze (immediate). */
function run(w: Fake, seconds: number, input: InputState = inp()): void {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    if (w.dir.currentPhase === "frozen") w.dir.frozenInput(input, DT);
    else w.dir.step(DT, input);
    const ph = w.dir.currentPhase;
    if (ph === "easingOut") w.dir.arrive();
    else if (ph === "easingIn") w.dir.settle();
  }
}

function director(r: UnitRecorder): void {
  const steps: TutorialStep[] = [
    {
      id: "go",
      chapter: 1,
      kind: "freeze",
      at: null,
      gate: { kind: "press", any: ["throttle"] },
      objective: { spec: { type: "speedAtLeast", kmh: 60 }, by: "bendsIn" },
    },
    {
      id: "turn",
      chapter: 1,
      kind: "freeze",
      at: "bendsIn",
      gate: { kind: "press", any: ["steerLeft", "steerRight"] },
      objective: {
        spec: { type: "stayOnRoad", maxOffRoadS: 1 },
        by: "bendsOut",
        retry: { zone: "bendsIn", back: 50, speedKmh: 60, max: 2 },
      },
    },
    { id: "tip", chapter: 1, kind: "hint", at: "brakeBoard" },
    {
      id: "shoot",
      chapter: 3,
      kind: "freeze",
      at: "seekerAim",
      gate: { kind: "confirm" },
      give: "missile",
      objective: { spec: { type: "hitDummy", item: "missile", count: 1 }, by: "seekerOut" },
    },
    { id: "end", chapter: 5, kind: "objective", at: null, objective: { spec: { type: "finish" } } },
  ];
  const w = fakeWorld(steps);
  const v = w.dir.view;
  r.eq("director: starts waiting on the first step", [v.phase, v.stepIndex], ["waiting", 0]);
  w.p.s = -5;
  run(w, DT);
  r.eq("director: an `at: null` freeze step freezes at once", w.dir.currentPhase, "frozen");
  r.ok("director: the card is not accepting before minCardS", !v.accepting);
  run(w, 0.3, inp({ throttle: 1 }));
  r.eq("director: a press before minCardS does not pass", w.dir.currentPhase, "frozen");
  run(w, 0.4, inp());
  r.ok("director: accepting once the card has been up", v.accepting);
  run(w, DT * 2, inp({ throttle: 1 }));
  r.eq("director: a fresh press resumes (objective running)", [v.phase, v.step?.id], ["active", "go"]);
  w.p.speedKmh = 70;
  run(w, DT * 2);
  r.eq("director: reaching the speed completes the step", v.completed.includes("go"), true);
  r.eq("director: the next step waits for its zone", [v.phase, v.step?.id], ["waiting", "turn"]);

  // retry flow: the turn step fails (off road too long), retries once, then passes anyway
  w.p.s = zoneD("bendsIn") + 1;
  run(w, DT * 2);
  r.eq("director: reaching the zone freezes the step", w.dir.currentPhase, "frozen");
  run(w, 0.6, inp());
  run(w, DT * 2, inp({ steer: 1 }));
  r.eq("director: steer press resumes", v.phase, "active");
  w.p.offRoad = true;
  run(w, 1.2);
  r.eq(
    "director: too long off road fails and starts a retry",
    [v.phase, v.failures, v.notice?.kind],
    ["retrying", 1, "retry"],
  );
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  r.ok(
    "director: the retry teleports before the zone at the speed",
    w.log.includes(`tp:${zoneD("bendsIn") - 50}@60`),
    w.log.join(","),
  );
  r.eq(
    "director: after the fade the step waits for its zone again",
    [v.phase, v.step?.id, v.failures],
    ["waiting", "turn", 1],
  );
  w.p.offRoad = false;
  w.p.s = zoneD("bendsIn") + 1;
  run(w, DT * 2);
  r.eq("director: the freeze comes again", w.dir.currentPhase, "frozen");
  run(w, 0.6, inp());
  run(w, DT * 2, inp({ steer: -1 }));
  w.p.offRoad = true;
  run(w, 1.2);
  r.eq(
    "director: the failure that reaches max passes anyway (not completed)",
    [v.step?.id, v.completed.includes("turn"), v.notice?.kind],
    ["tip", false, "passAnyway"],
  );
  w.p.offRoad = false;

  // hint: shows, completes at once, the next step can become current while the toast is up
  w.p.s = zoneD("brakeBoard") + 1;
  run(w, DT * 2);
  r.eq(
    "director: a hint completes at once and shows a toast",
    [v.completed.includes("tip"), v.hint?.stepId, v.step?.id],
    [true, "tip", "shoot"],
  );
  run(w, TUTORIAL_TUNING.hintS + 0.2);
  r.eq("director: the hint toast goes away", v.hint, null);

  // give: override from the moment the step is current; handed over at the freeze when the box was missed
  r.eq("director: the current step's give is the roll override", w.dir.rollOverride, "missile");
  w.p.s = zoneD("seekerAim") + 1;
  run(w, DT * 2);
  r.ok("director: a missed item is handed over at the freeze", w.log.includes("give:missile"));
  run(w, 0.6, inp());
  w.dir.confirm();
  run(w, DT * 2, inp());
  r.eq("director: confirm() resumes a confirm card", v.phase, "active");
  w.dir.onDamage(5, 0, "missile", 20, 0); // car 5 is a dummy (racerCount 2)
  run(w, DT * 2);
  r.ok("director: a hit on a dummy completes the objective step", v.completed.includes("shoot"));
  r.eq("director: the last step is the finish", v.step?.id, "end");
  w.p.finished = true;
  run(w, DT * 2);
  r.eq(
    "director: crossing the line ends the tutorial",
    [v.finished, v.phase, w.dir.rollOverride],
    [true, "finished", null],
  );
  r.eq("director: completed lists only the steps that were done", [...v.completed], ["go", "tip", "shoot", "end"]);

  // skip
  const k = fakeWorld(steps);
  k.p.s = -5;
  run(k, DT);
  r.eq(
    "director: skipStep on a freeze card resumes and moves on",
    (k.dir.skipStep(), run(k, DT * 3), [k.dir.view.step?.id, k.dir.view.completed.length]),
    ["turn", 0],
  );
  k.dir.skipAll();
  r.eq("director: skipAll finishes", [k.dir.view.finished, k.dir.view.phase], [true, "finished"]);

  // the Rookie: held until a step says follow; follows with the gap; fires and parks as scripted
  const rk: TutorialStep[] = [
    { id: "rook", chapter: 4, kind: "freeze", at: null, gate: { kind: "confirm" }, setup: { rookie: "follow" } },
    {
      id: "fire",
      chapter: 4,
      kind: "freeze",
      at: null,
      freezeOn: "missileWarning",
      gate: { kind: "press", any: ["secondary"] },
      give: "flares",
      rookieFire: "missile",
      objective: { spec: { type: "missileDecoyed" }, timeoutS: 6 },
    },
    { id: "gone", chapter: 4, kind: "hint", at: null, setup: { rookie: "park" } },
  ];
  const q = fakeWorld(rk);
  q.p.s = 500;
  q.p.speedKmh = 100;
  run(q, DT);
  r.eq(
    "rookie: held (both pedals) before it is told to follow",
    [q.dir.rookieInput.throttle, q.dir.rookieInput.brake],
    [1, 1],
  );
  run(q, 0.6);
  q.dir.confirm();
  run(q, DT * 2);
  r.ok(
    "rookie: follow teleports it `rookieGapM` behind the player",
    q.log.includes(`rookieTp:${500 - TUTORIAL_TUNING.rookieGapM}`),
    q.log.join(","),
  );
  r.ok("rookie: its fire waits for the step start (freezeOn: at the zone)", q.log.includes("rookieFire:missile"));
  r.eq("director: freezeOn waits for the missile warning", q.dir.currentPhase, "waiting");
  q.p.missileWarning = true;
  run(q, DT * 2);
  r.eq("director: ...then freezes", q.dir.currentPhase, "frozen");
  run(q, 0.6, inp());
  run(q, DT * 2, inp({ useSecondary: true }));
  q.dir.onDecoy();
  run(q, DT * 2);
  r.eq(
    "director: a decoy completes the flares step; the next step parks the Rookie",
    [q.dir.view.completed.includes("fire"), q.log.includes("rookiePark")],
    [true, true],
  );
  // timeout passes anyway
  const to = fakeWorld(rk.slice(1));
  to.p.s = 500;
  to.p.missileWarning = true;
  run(to, DT * 2);
  run(to, 0.6, inp());
  run(to, DT * 2, inp({ useSecondary: true }));
  run(to, 6.5);
  r.eq(
    "director: an objective that times out passes anyway, not completed",
    [to.dir.view.completed.includes("fire"), to.dir.view.step?.id === "fire"],
    [false, false],
  );
}

function rookieRepair(r: UnitRecorder): void {
  const steps: TutorialStep[] = [
    { id: "rook", chapter: 4, kind: "hint", at: null, setup: { rookie: "follow" } },
    {
      id: "oil",
      chapter: 4,
      kind: "objective",
      at: null,
      objective: { spec: { type: "rookieHit", item: "mine" }, timeoutS: 7 },
    },
    { id: "later", chapter: 4, kind: "hint", at: "scoreZone" },
  ];
  const w = fakeWorld(steps);
  w.p.s = 500;
  run(w, DT * 3);
  w.dir.onRookieHit("mine");
  run(w, 2);
  r.ok(
    "rookie: repaired and put back behind the player after a hazard step",
    w.log.includes("rookieRestore") && w.log.filter((l) => l.startsWith("rookieTp")).length === 2,
    w.log.join(","),
  );
}

function rookieDriver(r: UnitRecorder): void {
  const trail = new Trail();
  for (let z = 0; z <= 120; z += 2) trail.push(0, z);
  const d = new RookieDriver();
  const out = { ...NEUTRAL_INPUT };
  d.update({ x: 0, z: 20, heading: 0, speedKmh: 50 }, trail, 100, out);
  r.ok(
    "rookie driver: straight trail ahead: no steering, throttle",
    Math.abs(out.steer) < 0.05 && out.throttle > 0.5 && out.brake === 0,
  );
  d.update({ x: 5, z: 20, heading: 0, speedKmh: 50 }, trail, 100, out);
  r.ok("rookie driver: steers back toward a trail to its left", out.steer < -0.05, String(out.steer));
  d.update({ x: 0, z: 20, heading: 0, speedKmh: 130 }, trail, 100, out);
  r.ok("rookie driver: brakes when faster than the player", out.brake > 0 && out.throttle === 0);
  r.ok("rookie driver: never presses fire or reset", !out.useItem && !out.useSecondary && !out.reset);
  r.ok("rookie driver: reports the trail gap", d.gapM > 80, String(d.gapM));
}

export function tutorialSuites(): UnitSuite[] {
  return [
    { name: "unit: tutorial gate reducer", run: gates },
    { name: "unit: tutorial objectives and retries", run: objectives },
    { name: "unit: tutorial zones", run: zones },
    { name: "unit: tutorial script validation", run: script },
    { name: "unit: tutorial director", run: director },
    { name: "unit: tutorial rookie driver", run: rookieDriver },
    { name: "unit: tutorial rookie repair", run: rookieRepair },
  ];
}
