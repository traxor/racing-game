// Unit suites: tutorial director, gates, objectives, zones, script validation (WP2). Pure logic: no scene.
import { ACTION_BIT, gateConfirm, gateMask, gateStep, heldMask, newGateState } from "../tutorial/gates";
import type { GateResult } from "../tutorial/gates";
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
import { nextPlaygroundItem, PLAYGROUND_ORDER, playgroundCoversAll } from "../tutorial/playground";
import { itemMeta } from "../weapons/loadout";
import {
  PLAYGROUND_STEP_ID,
  TUTORIAL_STEPS,
  TUTORIAL_TUNING,
  TUTORIAL_ZONE_IDS,
  buttonOfItem,
} from "../tutorial/script";
import type { GateSpec, ObjectiveRule, TutorialStep } from "../tutorial/script";
import { checkScript } from "../tutorial/scriptCheck";
import { REFILL_DELAY_S, TutorialDirector, newPlayerSample } from "../tutorial/TutorialDirector";
import type { PlayerSample, TutorialHost } from "../tutorial/TutorialDirector";
import { checkZones, lapDistance, zoneReached } from "../tutorial/zones";
import { ITEM_IDS, NEUTRAL_INPUT } from "../types";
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
  way: 0,
  wayTotal: 0,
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

  rl = rule({ type: "speedBelowAt", kmh: 80 }, { by: "hairpinIn" });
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
  for (let i = 0; i < 15; i++) tickObjective(rl, s, SAMPLE, DT, false); // the slide ends (0.25 s, past the grace): the run restarts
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
    { type: "speedBelowAt", kmh: 80 },
    { by: "hairpinIn", retry: { zone: "brakeBoard", back: 60, speedKmh: 130, max: 2 } },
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
  /** Charges of the mounted items (giveItem fills an item to FULL_CHARGES; a test lowers it to "use" the item). */
  charges: Map<ItemId, number>;
  dir: TutorialDirector;
}

const FULL_CHARGES = 3;

function fakeWorld(steps?: readonly TutorialStep[]): Fake {
  const p = newPlayerSample();
  const log: string[] = [];
  const mounted = new Set<ItemId>();
  const charges = new Map<ItemId, number>();
  const host: TutorialHost = {
    trackLength: 3000,
    racerCount: 2,
    sample: (o) => Object.assign(o, p, { rookie: p.rookie }),
    giveItem: (id) => {
      mounted.add(id);
      charges.set(id, FULL_CHARGES);
      log.push(`give:${id}`);
    },
    itemCharges: (id) => charges.get(id) ?? 0,
    resetTargets: () => log.push("targets"),
    restorePlayer: (h) => log.push(`restore:${h}`),
    capPlayerSpeed: (k) => log.push(`cap:${k}`),
    strikeShield: () => log.push("strike"),
    clearRookieShots: () => log.push("clearShots"),
    teleportPlayer: (d, kmh) => {
      p.s = d;
      log.push(`tp:${Math.round(d)}@${kmh}`);
    },
    setPlayerCondition: (h, f) => log.push(`cond:${h}/${f}`),
    pointAt: (d, out) => {
      out.x = 0;
      out.z = d;
    },
    rookieTeleport: (d) => {
      p.rookie.x = p.x;
      p.rookie.z = p.z - TUTORIAL_TUNING.rookieGapM; // the Rookie stands the follow gap behind the player
      log.push(`rookieTp:${Math.round(d)}`);
    },
    rookieRestore: () => log.push("rookieRestore"),
    rookiePark: () => log.push("rookiePark"),
    fixStrayDummies: (dt) => log.push(`stray:${dt > 0}`),
    rookieFire: (id) => log.push(`rookieFire:${id}`),
  };
  const zones = new Map(TUTORIAL_ZONE_IDS.map((id, i) => [id, 100 + i * 50] as const));
  const dir = new TutorialDirector(host, zones, steps);
  return { host, p, log, mounted, charges, dir };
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
  // v24: the timeout runs from the item's use; a timeout is a failed attempt, a rule without attempts left passes anyway
  const to = fakeWorld(rk.slice(1));
  to.p.s = 500;
  to.p.missileWarning = true;
  run(to, DT * 2);
  run(to, 0.6, inp());
  run(to, DT * 2, inp({ useSecondary: true }));
  run(to, 12);
  r.eq(
    "director: no use of the item, no timeout (however long it takes)",
    [to.dir.view.step?.id, to.dir.view.phase, to.dir.view.reminder],
    ["fire", "active", true],
  );
  to.charges.set("flares", FULL_CHARGES - 1); // used
  run(to, 6.5);
  r.eq(
    "director: a timeout after the use is a failed attempt: a rule with one attempt passes anyway, not completed",
    [to.dir.view.completed.includes("fire"), to.dir.view.step?.id === "fire", to.dir.view.notice?.kind],
    [false, false, "passAnyway"],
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

// ------------------------------------------------------------------ v24 (docs/PLAN-v24-tutorial-foolproof.md)

/** First result of a feed that passed (null: none): its `via`. */
function viaOf(
  g: ReturnType<typeof newGateState>,
  gate: GateSpec,
  input: InputState,
  seconds: number,
): GateResult["via"] {
  const n = Math.round(seconds / DT);
  const out: GateResult = { accepting: false, passed: false, via: null };
  for (let i = 0; i < n; i++) {
    gateStep(g, gate, heldMask(input), DT, MIN, out);
    if (out.passed) return out.via;
  }
  return null;
}

function v24Gates(r: UnitRecorder): void {
  const prim: GateSpec = { kind: "press", any: ["primary"] };
  const driftGate: GateSpec = { kind: "press", all: ["drift"], any: ["steerLeft", "steerRight"] };
  const confirm: GateSpec = { kind: "confirm" };
  let g = newGateState(0);
  viaOf(g, prim, inp(), 0.6);
  r.eq(
    "v24 gate: a fresh Drift press passes a press gate (continue)",
    viaOf(g, prim, inp({ drift: true }), 0.1),
    "continue",
  );
  g = newGateState(0);
  viaOf(g, prim, inp(), 0.6);
  r.eq("v24 gate: the gate's own button passes as press", viaOf(g, prim, inp({ useItem: true }), 0.1), "press");
  g = newGateState(heldMask(inp({ drift: true })));
  r.eq("v24 gate: Drift held from before the freeze does not continue", viaOf(g, prim, inp({ drift: true }), 1), null);
  g = newGateState(0);
  viaOf(g, prim, inp(), 0.2);
  r.eq("v24 gate: Drift before minCardS does not continue", viaOf(g, prim, inp({ drift: true }), 0.2), null);
  g = newGateState(0);
  viaOf(g, driftGate, inp(), 0.6);
  r.eq(
    "v24 gate: the drift step's own gate is not passed by Drift alone",
    viaOf(g, driftGate, inp({ drift: true }), 0.5),
    null,
  );
  g = newGateState(0);
  viaOf(g, driftGate, inp(), 0.6);
  r.eq(
    "v24 gate: ...it passes as press with a direction",
    viaOf(g, driftGate, inp({ drift: true, steer: 1 }), 0.1),
    "press",
  );
  g = newGateState(0);
  viaOf(g, driftGate, inp(), 0.6);
  gateConfirm(g, MIN);
  r.eq("v24 gate: confirm() passes the drift step too (continue)", viaOf(g, driftGate, inp(), DT), "continue");
  g = newGateState(0);
  viaOf(g, confirm, inp(), 0.6);
  r.eq(
    "v24 gate: a confirm gate passes by Drift as continue",
    viaOf(g, confirm, inp({ drift: true }), 0.1),
    "continue",
  );
  g = newGateState(0);
  viaOf(g, confirm, inp(), 0.6);
  r.eq(
    "v24 gate: a confirm gate ignores the item buttons",
    viaOf(g, confirm, inp({ useItem: true, useFront: true }), 0.5),
    null,
  );
  const only: GateSpec = { kind: "press", any: ["secondary"], only: true };
  g = newGateState(0);
  viaOf(g, only, inp(), 0.6);
  gateConfirm(g, MIN);
  r.eq("v24 gate: an only gate ignores confirm()", viaOf(g, only, inp(), DT), null);
  g = newGateState(0);
  viaOf(g, only, inp(), 0.6);
  r.eq("v24 gate: ...and a fresh Drift press", viaOf(g, only, inp({ drift: true }), 0.1), null);
  g = newGateState(0);
  viaOf(g, only, inp(), 0.6);
  r.eq("v24 gate: ...but passes on its own button as press", viaOf(g, only, inp({ useSecondary: true }), 0.1), "press");
  r.ok(
    "v24 gate: every gate's mask carries Drift (pressed feedback)",
    [prim, driftGate, confirm].every((gt) => (gateMask(gt) & ACTION_BIT.drift) !== 0),
  );
  r.eq("v24 gate: a press gate's mask keeps its own buttons", gateMask(prim), ACTION_BIT.primary | ACTION_BIT.drift);
}

function v24Objectives(r: UnitRecorder): void {
  const rl = rule({ type: "rookieHit", item: "oil" }, { timeoutS: 7, maxAttempts: 3 });
  let s = newObjState();
  s.useGated = true;
  let res = "pending";
  for (let i = 0; i < 20 * 60; i++) res = tickObjective(rl, s, SAMPLE, DT, false);
  r.eq("v24 objective: a use-gated timeout never fires before the use", res, "pending");
  s.usedS = 0;
  for (let i = 0; i < 6 * 60; i++) res = tickObjective(rl, s, SAMPLE, DT, false);
  r.eq("v24 objective: ...6 s after the use still pends", res, "pending");
  for (let i = 0; i < 1.1 * 60; i++) res = tickObjective(rl, s, SAMPLE, DT, false);
  r.eq("v24 objective: ...7 s after the use is a timeout", res, "timeout");
  s = newObjState(); // not gated: from the start, as before
  for (let i = 0; i < 7.1 * 60; i++) res = tickObjective(rl, s, SAMPLE, DT, false);
  r.eq("v24 objective: an ungated timeout counts from the start", res, "timeout");
  r.eq("v24 retry: maxAttempts without a retry: attempts left", failureOutcome(rl, 2), "retry");
  r.eq("v24 retry: ...the last one passes anyway", failureOutcome(rl, 3), "passAnyway");
}

function v24Script(r: UnitRecorder): void {
  const bad: TutorialStep[] = [
    {
      id: "nr",
      chapter: 3,
      kind: "freeze",
      at: "seekerAim",
      gate: { kind: "confirm" },
      objective: { spec: { type: "speedAtLeast", kmh: 1 }, by: "seekerOut" },
    },
    { id: "ai1", chapter: 3, kind: "freeze", at: "seekerOut", gate: { kind: "confirm" }, aim: true },
    {
      id: "ai2",
      chapter: 3,
      kind: "freeze",
      at: "dartsAim",
      gate: { kind: "press", any: ["primary"] },
      give: "darts",
      aim: true,
    },
    { id: "on", chapter: 3, kind: "freeze", at: "dartsOut", gate: { kind: "press", any: ["secondary"], only: true } },
    { id: "rr", chapter: 3, kind: "freeze", at: "dartsOut", gate: { kind: "confirm" }, rookieRefire: 1, strike: true },
  ];
  const problems = checkScript(bad);
  const has = (txt: string): boolean => problems.some((p) => p.includes(txt));
  r.ok("v24 script: a by zone without a retry is reported", has("nr: an objective with a by zone needs a retry"));
  r.ok("v24 script: an only gate without freezeOn is reported", has("on: an only gate needs freezeOn"));
  r.eq(
    "v24 script: Flares and Smoke have the only gate",
    TUTORIAL_STEPS.filter((st) => st.gate?.kind === "press" && st.gate.only).map((st) => st.id),
    ["flares", "smoke"],
  );
  r.ok("v24 script: aim without give is reported", has("ai1: aim without give"));
  r.ok("v24 script: an aim step with a press gate is reported", has("ai2: an aim step needs a confirm gate"));
  r.ok("v24 script: rookieRefire without rookieFire is reported", has("rr: rookieRefire without rookieFire"));
  r.ok("v24 script: strike without rookieFire is reported", has("rr: strike without rookieFire"));
  const step = (id: string): TutorialStep => TUTORIAL_STEPS.find((st) => st.id === id)!;
  r.eq(
    "v24 script: the aim steps",
    TUTORIAL_STEPS.filter((st) => st.aim).map((st) => st.id),
    ["darts", "lookBack", "chainShot", "chainPair", "harpoon", "anchor"],
  );
  r.ok(
    "v24 script: every aim step has an item and a confirm gate",
    TUTORIAL_STEPS.filter((st) => st.aim).every((st) => st.give && st.gate?.kind === "confirm"),
  );
  r.eq(
    "v24 script: every fixed objective step has a retry",
    TUTORIAL_STEPS.filter((st) => st.objective?.by && st.at !== null && !st.objective.retry).map((st) => st.id),
    [],
  );
  r.eq(
    "v24 script: Gatling needs 6 hits, retries 3x",
    [step("gatling").objective?.spec, step("gatling").objective?.retry?.max],
    [{ type: "hitDummy", item: "gatling", count: 6 }, 3],
  );
  r.eq(
    "v24 script: Tail-gunner / Ram plate / Boost have a retry with 3 attempts",
    ["tailgunner", "ramPlate", "boost"].map((id) => step(id).objective?.retry?.max),
    [3, 3, 3],
  );
  r.eq(
    "v24 script: Tail-gunner starts further back (its dummies are behind)",
    step("tailgunner").objective?.retry?.back,
    120,
  );
  r.eq(
    "v24 script: the Rookie steps allow 3 attempts",
    ["oil", "spikes", "mine", "barrier", "flares", "smoke"].map((id) => step(id).objective?.maxAttempts),
    [3, 3, 3, 3, 3, 3],
  );
  r.ok(
    "v24 script: Rear guard: Seeker, one refire, a scripted strike, no timeout",
    step("rearGuard").rookieFire === "missile" &&
      step("rearGuard").rookieRefire === 1 &&
      step("rearGuard").strike === true &&
      step("rearGuard").objective?.timeoutS === undefined,
  );
  r.eq(
    "v24 script: buttons of the items",
    ITEM_IDS.map((id) => buttonOfItem(id)),
    [
      "primary", // missile
      "primary", // darts
      "primary", // tailgunner
      "primary", // hornet
      "secondary", // flares
      "primary", // gatling
      null, // ramplate
      null, // rearguard
      "secondary", // oil
      "secondary", // spikes
      "secondary", // barrier
      "secondary", // mine
      "secondary", // boost
      "secondary", // smoke
      "primary", // chainshot
      "front", // grapple
      "primary", // skyhammer
    ],
  );
}

const PRESS = (a: "primary" | "secondary" | "front"): GateSpec => ({ kind: "press", any: [a] });
const CONF: GateSpec = { kind: "confirm" };
const seekerStep: TutorialStep = {
  id: "seeker",
  chapter: 3,
  kind: "freeze",
  at: "seekerAim",
  gate: PRESS("primary"),
  give: "missile",
  objective: {
    spec: { type: "hitDummy", item: "missile", count: 1 },
    by: "seekerOut",
    retry: { zone: "seekerAim", back: 60, speedKmh: 60, max: 3 },
  },
};
const dartsStep: TutorialStep = {
  id: "darts",
  chapter: 3,
  kind: "freeze",
  at: "dartsAim",
  gate: CONF,
  give: "darts",
  aim: true,
  objective: {
    spec: { type: "hitDummy", item: "darts", count: 1 },
    by: "dartsOut",
    retry: { zone: "dartsAim", back: 60, speedKmh: 60, max: 3 },
  },
};
const oilStep: TutorialStep = {
  id: "oil",
  chapter: 5,
  kind: "freeze",
  at: "oilDrop",
  gate: PRESS("secondary"),
  give: "oil",
  objective: { spec: { type: "rookieHit", item: "oil" }, timeoutS: 7, maxAttempts: 3 },
};
const count = (w: Fake, entry: string): number => w.log.filter((l) => l === entry).length;
/** Puts the player at a step's zone: the card comes up (frozen). */
function toCard(w: Fake, zone: string): void {
  w.p.s = zoneD(zone) + 1;
  run(w, DT * 2);
}
/** Leaves the card the way a press gate asks (a fresh press after the card is accepting). */
function dismiss(w: Fake, input: InputState): void {
  run(w, 0.6, inp());
  run(w, DT * 2, input);
}

function v24Attempts(r: UnitRecorder): void {
  // fresh item, targets and player at every attempt; a wasted use is a counted failure and a retry
  let w = fakeWorld([seekerStep]);
  toCard(w, "seekerAim");
  r.eq(
    "v24 attempt: the card is up with the item handed over once",
    [w.dir.currentPhase, count(w, "give:missile")],
    ["frozen", 1],
  );
  r.ok(
    "v24 attempt: fresh targets and a restored player at the start",
    count(w, "targets") === 1 && count(w, "restore:0.5") === 1,
    w.log.join(),
  );
  dismiss(w, inp({ useItem: true }));
  r.eq("v24 attempt: the press resumes", w.dir.view.phase, "active");
  w.charges.set("missile", 0); // fired the whole item, no hit
  run(w, 0.9);
  r.eq("v24 attempt: spent for 0.9 s: not handed over yet", count(w, "give:missile"), 1);
  run(w, 0.2);
  r.eq(
    "v24 attempt: spent for 1 s: handed over again, the attempt goes on (no failure)",
    [count(w, "give:missile"), w.charges.get("missile"), w.dir.view.phase, w.dir.view.failures, w.dir.view.attempt],
    [2, FULL_CHARGES, "active", 0, 1],
  );
  run(w, 8);
  r.eq(
    "v24 attempt: ...there is no 'spent' failure any more (still the same attempt 8 s later)",
    [w.dir.view.phase, w.dir.view.attempt],
    ["active", 1],
  );
  w.p.s = zoneD("seekerOut") + 1; // the deadline zone, the item was used and nothing landed
  run(w, DT * 2);
  r.eq(
    "v24 attempt: the deadline zone after a use is a counted failure and a retry",
    [w.dir.view.phase, w.dir.view.failures, w.dir.view.attempt],
    ["retrying", 1, 2],
  );
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  r.ok("v24 attempt: the retry teleports back", w.log.includes(`tp:${zoneD("seekerAim") - 60}@60`), w.log.join());
  toCard(w, "seekerAim");
  r.eq(
    "v24 attempt: the next attempt hands over a fresh item (full charges)",
    [count(w, "give:missile"), w.charges.get("missile"), w.dir.currentPhase],
    [4, FULL_CHARGES, "frozen"],
  );

  // arriving at the `by` zone without using the item: a restart that does not count
  w = fakeWorld([seekerStep]);
  toCard(w, "seekerAim");
  dismiss(w, inp({ drift: true })); // Continue
  w.p.s = zoneD("seekerOut") + 1;
  run(w, DT * 2);
  r.eq(
    "v24 attempt: the deadline zone without a use restarts without a failure",
    [w.dir.view.phase, w.dir.view.failures, w.dir.view.attempt],
    ["retrying", 0, 2],
  );

  // ...the second arrival without a use counts (a player who never presses cannot loop on a step for ever)
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  toCard(w, "seekerAim");
  dismiss(w, inp({ drift: true }));
  w.p.s = zoneD("seekerOut") + 1;
  run(w, DT * 2);
  r.eq(
    "v24 attempt: ...the next arrival without a use is a counted failure",
    [w.dir.view.phase, w.dir.view.failures, w.dir.view.attempt],
    ["retrying", 1, 3],
  );

  // driving backward more than 80 m behind the start point
  w = fakeWorld([seekerStep]);
  toCard(w, "seekerAim");
  dismiss(w, inp({ drift: true }));
  w.p.s = zoneD("seekerAim") - 60 - 70;
  run(w, DT * 2);
  r.eq("v24 attempt: 70 m behind the start point is still fine", w.dir.view.phase, "active");
  w.p.s = zoneD("seekerAim") - 60 - 90;
  run(w, DT * 2);
  r.eq(
    "v24 attempt: more than 80 m behind restarts without a failure",
    [w.dir.view.phase, w.dir.view.failures, w.dir.view.attempt],
    ["retrying", 0, 2],
  );

  // reset (R / pad Y) during a started step: the director teleports to the step's checkpoint, the session must not
  w = fakeWorld([seekerStep]);
  r.eq("v24 reset: before anything is finished the session resets as usual", w.dir.onPlayerReset(), false);
  toCard(w, "seekerAim");
  dismiss(w, inp({ drift: true }));
  r.eq("v24 reset: a started step takes the reset itself (true)", w.dir.onPlayerReset(), true);
  r.eq(
    "v24 reset: ...restarts without a failure",
    [w.dir.view.phase, w.dir.view.failures, w.dir.view.attempt, w.dir.view.notice?.kind],
    ["retrying", 0, 2, "retry"],
  );
  r.ok("v24 reset: ...and the Rookie's shots are cleared", count(w, "clearShots") >= 1);
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  r.ok(
    "v24 reset: the director teleported the player to the step's checkpoint",
    w.log.includes(`tp:${zoneD("seekerAim") - 60}@60`),
  );
  toCard(w, "seekerAim");
  r.eq("v24 reset: the item is fresh again (at the teleport and at the card)", count(w, "give:missile"), 3);
  const fade = fakeWorld([seekerStep]);
  toCard(fade, "seekerAim");
  dismiss(fade, inp({ drift: true }));
  fade.dir.onPlayerReset();
  run(fade, 0.1);
  r.eq(
    "v24 reset: a reset during the fade is swallowed (true, no second fade)",
    [fade.dir.onPlayerReset(), fade.dir.view.attempt, fade.dir.currentPhase],
    [true, 2, "retrying"],
  );

  // respawn after a wreck, retry step
  w = fakeWorld([seekerStep]);
  toCard(w, "seekerAim");
  dismiss(w, inp({ drift: true }));
  w.dir.onPlayerRespawn();
  r.eq(
    "v24 respawn: a wreck restarts the step as a counted failure",
    [w.dir.view.phase, w.dir.view.failures, w.dir.view.attempt],
    ["retrying", 1, 2],
  );

  // a step without a retry stretch (the Rookie steps): the checkpoint is 60 m before its zone, at 60 km/h
  w = fakeWorld([oilStep]);
  w.p.s = 500;
  toCard(w, "oilDrop");
  dismiss(w, inp({ useSecondary: true }));
  r.eq("v24 reset: the oil step is running", w.dir.view.phase, "active");
  r.eq("v24 reset: a Rookie step takes the reset itself too (true)", w.dir.onPlayerReset(), true);
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  r.ok(
    "v24 reset: ...to 60 m before its zone at 60 km/h",
    w.log.includes(`tp:${zoneD("oilDrop") - 60}@60`),
    w.log.join(),
  );
  toCard(w, "oilDrop");
  r.eq(
    "v24 reset: ...and the step starts again from its zone: the card again, no failure, a fresh item",
    [w.dir.currentPhase, w.dir.view.failures, w.dir.view.attempt, count(w, "give:oil"), count(w, "restore:0.5")],
    ["frozen", 0, 2, 3, 2],
  );
  dismiss(w, inp({ useSecondary: true }));
  w.dir.onPlayerRespawn();
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  toCard(w, "oilDrop");
  r.eq(
    "v24 respawn: a wreck restarts the oil step too (counted)",
    [w.dir.currentPhase, w.dir.view.failures, w.dir.view.attempt],
    ["frozen", 1, 3],
  );

  // wrecked on every attempt: the step passes anyway after the allowed attempts
  w = fakeWorld([oilStep]);
  toCard(w, "oilDrop");
  for (let a = 1; a <= 3; a++) {
    if (a > 1) toCard(w, "oilDrop");
    dismiss(w, inp({ useSecondary: true }));
    w.dir.onPlayerRespawn();
    run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  }
  r.eq(
    "v24 respawn: wrecked on every attempt passes the step anyway (not completed)",
    [w.dir.view.finished, w.dir.view.notice?.kind, w.dir.view.completed.includes("oil")],
    [true, "passAnyway", false],
  );

  // timeout from the use; counted failures; pass anyway after the allowed attempts
  w = fakeWorld([oilStep]);
  toCard(w, "oilDrop");
  for (let a = 1; a <= 3; a++) {
    r.eq(`v24 attempt: oil attempt ${a} shows its card`, [w.dir.currentPhase, w.dir.view.attempt], ["frozen", a]);
    dismiss(w, inp({ useSecondary: true }));
    run(w, 7.5);
    r.eq(`v24 attempt: ...no use, no timeout (${a})`, w.dir.view.phase, "active");
    w.charges.set("oil", 0); // dropped it
    run(w, 7.1);
    if (a < 3)
      r.eq(
        `v24 attempt: ...a timeout after the use restarts the step (${a})`,
        [w.dir.currentPhase, w.dir.view.failures, count(w, "give:oil")],
        ["frozen", a, 2 * a + 1], // a card hand-over per attempt + the refill 1 s after the drop
      );
  }
  r.eq(
    "v24 attempt: the third counted failure passes the step anyway (not completed)",
    [w.dir.view.finished, w.dir.view.notice?.kind, w.dir.view.completed.includes("oil")],
    [true, "passAnyway", false],
  );

  // a Rookie step (no deadline zone): 15 s after the card without a use is a counted failure; three of them pass the step
  w = fakeWorld([oilStep]);
  toCard(w, "oilDrop");
  for (let a = 1; a <= 3; a++) {
    dismiss(w, inp({ drift: true })); // Continue: the item stays unused
    run(w, 14);
    r.eq(
      `v24 unused: 14 s without a press is no failure (${a})`,
      [w.dir.view.phase, w.dir.view.failures],
      ["active", a - 1],
    );
    run(w, 1.2);
    if (a < 3)
      r.eq(
        `v24 unused: 15 s without a press restarts the step as a counted failure (${a})`,
        [w.dir.currentPhase, w.dir.view.failures, count(w, "give:oil")],
        ["frozen", a, a + 1],
      );
  }
  r.eq(
    "v24 unused: the third unused attempt passes the step anyway (not completed)",
    [w.dir.view.finished, w.dir.view.notice?.kind, w.dir.view.completed.includes("oil")],
    [true, "passAnyway", false],
  );

  // the reminder
  w = fakeWorld([oilStep]);
  toCard(w, "oilDrop");
  dismiss(w, inp({ useSecondary: true }));
  run(w, 4);
  r.eq("v24 reminder: not yet at 4 s", w.dir.view.reminder, false);
  run(w, 1.5);
  r.eq("v24 reminder: after 5 s without a use", w.dir.view.reminder, true);
  w.charges.set("oil", 0);
  run(w, DT * 3);
  r.eq("v24 reminder: gone once the item is used", w.dir.view.reminder, false);

  // the aim step: Continue leaves the card, the speed is capped, the item is not fired
  w = fakeWorld([dartsStep]);
  toCard(w, "dartsAim");
  run(w, 0.6, inp());
  run(w, DT * 2, inp({ useItem: true }));
  r.eq("v24 aim: the item button does not leave an aim card", w.dir.currentPhase, "frozen");
  run(w, DT * 2, inp());
  w.dir.confirm();
  run(w, DT * 2, inp());
  r.eq("v24 aim: Continue does", w.dir.view.phase, "active");
  r.ok("v24 aim: the player's speed is capped at the retry speed + 20", w.log.includes("cap:80"), w.log.join());
  r.ok("v24 aim: no cap on a step that is not an aim step", !fakeCapped(seekerStep));
}

function fakeCapped(st: TutorialStep): boolean {
  const w = fakeWorld([st]);
  toCard(w, st.at!);
  dismiss(w, inp({ useItem: true }));
  return w.log.some((l) => l.startsWith("cap:"));
}

function v24Lock(r: UnitRecorder): void {
  const P = ACTION_BIT.primary;
  // no item button is ever blocked before or during a card
  let w = fakeWorld([seekerStep]);
  r.eq("v24 mask: nothing is locked while the step waits for its zone", w.dir.lockedButtons, 0);
  toCard(w, "seekerAim");
  r.eq("v24 mask: ...nor while the card is up", w.dir.lockedButtons, 0);
  dismiss(w, inp({ useItem: true }));
  r.eq("v24 mask: leaving the card by the item's own button: it fires, nothing locked", w.dir.lockedButtons, 0);
  for (const [name, st] of [
    ["a rear item", oilStep],
    ["a roof item", seekerStep],
  ] as const) {
    w = fakeWorld([st]);
    r.eq(`v24 mask: ${name}: no lock while waiting`, w.dir.lockedButtons, 0);
    toCard(w, st.at!);
    r.eq(`v24 mask: ${name}: no lock on the card`, w.dir.lockedButtons, 0);
  }
  w = fakeWorld([seekerStep]);
  toCard(w, "seekerAim");
  dismiss(w, inp({ drift: true }));
  run(w, DT * 3, inp());
  w.dir.onPlayerReset();
  r.eq("v24 mask: nothing locked while retrying either", w.dir.lockedButtons, 0);

  // Continue by Drift: the item button held through the Continue stays dead until released; Drift too
  w = fakeWorld([dartsStep]);
  toCard(w, "dartsAim");
  run(w, 0.6, inp());
  w.dir.confirm();
  run(w, DT * 2, inp({ useItem: true, drift: true })); // mashing the item button and Drift while continuing
  r.eq("v24 mask: the aim step resumed", w.dir.view.phase, "active");
  r.eq("v24 mask: a held item button stays dead after Continue, with Drift", w.dir.lockedButtons, P | ACTION_BIT.drift);
  run(w, DT * 5, inp({ useItem: true, drift: true }));
  r.eq("v24 mask: ...while held", w.dir.lockedButtons, P | ACTION_BIT.drift);
  run(w, DT * 2, inp({ drift: true }));
  r.eq("v24 mask: the item button released: free, Drift still held: dead", w.dir.lockedButtons, ACTION_BIT.drift);
  run(w, DT * 2, inp());
  r.eq("v24 mask: all released: nothing locked", w.dir.lockedButtons, 0);
  // a press gate left by Continue with the item button held: dead until released
  w = fakeWorld([seekerStep]);
  w.p.s = zoneD("seekerAim") + 1;
  run(w, DT * 2, inp({ useItem: true })); // the item button is held through the freeze
  run(w, 0.6, inp({ useItem: true }));
  w.dir.confirm();
  run(w, DT * 2, inp({ useItem: true }));
  r.eq("v24 mask: Continue on a press card with its button held: the button is dead", w.dir.lockedButtons, P);
  run(w, DT * 2, inp());
  r.eq("v24 mask: ...until released", w.dir.lockedButtons, 0);

  // a Drift press that dismisses a press card
  w = fakeWorld([seekerStep]);
  toCard(w, "seekerAim");
  dismiss(w, inp({ drift: true }));
  r.eq("v24 mask: Drift continued the card: Drift is swallowed", w.dir.lockedButtons, ACTION_BIT.drift);
  run(w, DT * 3, inp({ drift: true }));
  r.eq("v24 mask: ...until released", w.dir.lockedButtons, ACTION_BIT.drift);
  run(w, DT * 2, inp());
  r.eq("v24 mask: ...released", w.dir.lockedButtons, 0);

  // the drift step keeps its own gate: Drift + a direction is its action, never swallowed
  const driftStep: TutorialStep = {
    id: "drift",
    chapter: 2,
    kind: "freeze",
    at: "sweeperIn",
    gate: { kind: "press", all: ["drift"], any: ["steerLeft", "steerRight"] },
    objective: {
      spec: { type: "driftSeconds", seconds: 1.5 },
      by: "sweeperOut",
      retry: { zone: "sweeperIn", back: 70, speedKmh: 85, max: 2 },
    },
  };
  w = fakeWorld([driftStep]);
  toCard(w, "sweeperIn");
  run(w, 0.6, inp());
  run(w, 0.3, inp({ drift: true }));
  r.eq("v24 mask: Drift alone does not leave the drift card", w.dir.currentPhase, "frozen");
  run(w, DT * 2, inp({ drift: true, steer: 1 }));
  r.eq("v24 mask: Drift + steer does, and Drift is not locked", [w.dir.view.phase, w.dir.lockedButtons], ["active", 0]);
  w = fakeWorld([driftStep]);
  toCard(w, "sweeperIn");
  run(w, 0.6, inp());
  w.dir.confirm();
  run(w, DT * 2, inp());
  r.eq("v24 mask: Enter / tap continues the drift card too", w.dir.view.phase, "active");
}

/** Auto-refill (v24, as built after the first test round): an item that is gone for 1 s is handed over again. */
function v24Refill(r: UnitRecorder): void {
  // before the card: the item came from a box and was fired early
  let w = fakeWorld([seekerStep]);
  run(w, 3);
  r.eq("v24 refill: no refill before the player has had the item", count(w, "give:missile"), 0);
  w.charges.set("missile", FULL_CHARGES); // a box
  run(w, DT * 3);
  w.charges.set("missile", 0); // fired it
  run(w, 0.9);
  r.eq("v24 refill: gone 0.9 s: not yet", count(w, "give:missile"), 0);
  run(w, 0.2);
  r.eq(
    "v24 refill: gone 1 s before the card: handed over again",
    [count(w, "give:missile"), w.charges.get("missile"), w.dir.view.phase],
    [1, FULL_CHARGES, "waiting"],
  );
  // not on a card
  toCard(w, "seekerAim");
  const gives = count(w, "give:missile");
  w.charges.set("missile", 0);
  run(w, 3);
  r.eq(
    "v24 refill: none while the card is up (the world is stopped)",
    [count(w, "give:missile"), w.dir.currentPhase],
    [gives, "frozen"],
  );
  // a partial item fired before the card is topped up when the card comes up
  w = fakeWorld([seekerStep]);
  w.charges.set("missile", FULL_CHARGES);
  w.p.s = zoneD("seekerAim") + 1;
  w.dir.step(DT, inp()); // the step starts: the item is handed over, the world eases out
  w.charges.set("missile", 1); // fired during the ease-out
  w.dir.arrive();
  r.eq(
    "v24 refill: a card comes up with a full item (partial charges topped up)",
    [w.dir.currentPhase, w.charges.get("missile")],
    ["frozen", FULL_CHARGES],
  );

  // during the objective
  w = fakeWorld([seekerStep]);
  toCard(w, "seekerAim");
  dismiss(w, inp({ useItem: true }));
  w.charges.set("missile", 0);
  run(w, 1.1);
  r.eq(
    "v24 refill: a miss during the objective brings the item back (same attempt, no teleport)",
    [count(w, "give:missile"), w.charges.get("missile"), w.dir.view.attempt, w.log.some((l) => l.startsWith("tp:"))],
    [2, FULL_CHARGES, 1, false],
  );
  // a live harpoon is not a gone item
  const hp: TutorialStep = { ...dartsStep, id: "hp", give: "grapple" };
  w = fakeWorld([hp]);
  toCard(w, "dartsAim");
  run(w, 0.6, inp());
  w.dir.confirm();
  run(w, DT * 2, inp());
  w.charges.set("grapple", 0);
  w.p.towing = true;
  run(w, 3);
  r.eq("v24 refill: no refill while the harpoon tows", count(w, "give:grapple"), 1);
  w.p.towing = false;
  run(w, 1.1);
  r.eq("v24 refill: ...and one after it lets go", count(w, "give:grapple"), 2);

  // a broken shield
  const guard: TutorialStep = {
    id: "g",
    chapter: 5,
    kind: "freeze",
    at: "guardZone",
    gate: CONF,
    give: "rearguard",
    objective: { spec: { type: "shieldHit" } },
  };
  w = fakeWorld([guard]);
  toCard(w, "guardZone");
  run(w, 0.6, inp());
  w.dir.confirm();
  run(w, DT * 2, inp());
  r.eq("v24 refill: the shield is mounted at the card", w.charges.get("rearguard"), FULL_CHARGES);
  w.charges.set("rearguard", 0); // broken
  run(w, 1.1);
  r.eq(
    "v24 refill: a broken shield is handed over again",
    [count(w, "give:rearguard"), w.charges.get("rearguard")],
    [2, FULL_CHARGES],
  );

  // usedS keeps running across a refill: the timeout counts from the first use
  w = fakeWorld([oilStep]);
  toCard(w, "oilDrop");
  dismiss(w, inp({ useSecondary: true }));
  run(w, 2);
  w.charges.set("oil", 0); // dropped it
  run(w, 1.2);
  r.eq("v24 refill: the oil is handed over again after the drop", count(w, "give:oil"), 2);
  run(w, 5);
  r.eq(
    "v24 refill: 6.2 s after the first use (a refill in between): still on",
    [w.dir.currentPhase, w.dir.view.failures],
    ["active", 0],
  );
  run(w, 1.2);
  r.eq(
    "v24 refill: 7 s after the FIRST use: the timeout fires (the refill did not restart the clock)",
    [w.dir.currentPhase, w.dir.view.failures],
    ["frozen", 1],
  );
}

/** Reset and wreck respawns go to a checkpoint in every phase (v24, as built). */
function v24Reset(r: UnitRecorder): void {
  const A = zoneD("seekerAim");
  const hitDone = (w: Fake): void => {
    toCard(w, "seekerAim");
    dismiss(w, inp({ drift: true }));
    w.dir.onDamage(5, 0, "missile", 20, 0);
    run(w, DT * 2);
  };
  // between steps: the place the last step was finished
  let w = fakeWorld([seekerStep, dartsStep]);
  hitDone(w);
  r.eq(
    "v24 reset: the first step is done, the second waits",
    [w.dir.view.completed.includes("seeker"), w.dir.view.step?.id],
    [true, "darts"],
  );
  w.p.s = A + 30;
  r.eq("v24 reset: between steps the director takes the reset", w.dir.onPlayerReset(), true);
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  r.ok("v24 reset: ...to where the last step was finished", w.log.includes(`tp:${A + 1}@60`), w.log.join());
  r.ok("v24 reset: ...the player is made whole", count(w, "restore:0.5") >= 2);
  r.eq(
    "v24 reset: ...the next step still waits for its zone (not started)",
    [w.dir.view.phase, w.dir.view.failures, w.dir.view.attempt],
    ["waiting", 0, 1],
  );
  // past the current step's own checkpoint: that one
  w.p.s = zoneD("dartsAim") - 60 + 5;
  run(w, DT);
  w.dir.onPlayerReset();
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  r.ok(
    "v24 reset: past the next step's checkpoint it goes there",
    w.log.includes(`tp:${zoneD("dartsAim") - 60}@60`),
    w.log.join(),
  );
  // a wreck between steps: back to the same place, no failure
  w.p.s = A + 30;
  w.dir.onPlayerRespawn();
  r.eq(
    "v24 respawn: between steps: the same fade, no failure",
    [w.dir.view.phase, w.dir.view.failures],
    ["retrying", 0],
  );
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);

  // the first step: nothing finished, no checkpoint: the session's own reset
  const go: TutorialStep = {
    id: "go",
    chapter: 1,
    kind: "freeze",
    at: null,
    gate: { kind: "press", any: ["throttle"] },
    objective: { spec: { type: "speedAtLeast", kmh: 60 }, by: "bendsIn" },
  };
  w = fakeWorld([go]);
  w.p.s = -5;
  run(w, DT);
  r.eq(
    "v24 reset: the very first step (not finished anything): the session resets (false)",
    w.dir.onPlayerReset(),
    false,
  );
  dismiss(w, inp({ throttle: 1 }));
  r.eq("v24 reset: ...also while it runs", w.dir.onPlayerReset(), false);
  w.dir.onPlayerRespawn();
  r.eq(
    "v24 respawn: ...and a wreck there leaves it to the session",
    [w.dir.view.phase, w.dir.view.failures],
    ["active", 0],
  );

  // after the tutorial: the session's
  w.p.speedKmh = 80;
  w.p.s = 50;
  run(w, DT * 3);
  w.dir.skipAll();
  r.eq("v24 reset: finished: the session resets (false)", w.dir.onPlayerReset(), false);

  // a step that passes anyway after a wreck: back to its own checkpoint
  w = fakeWorld([
    oilStep,
    {
      ...dartsStep,
      at: "scoreZone",
      objective: { ...dartsStep.objective!, by: undefined, retry: undefined, timeoutS: 5 },
    },
  ]);
  toCard(w, "oilDrop");
  for (let a = 1; a <= 3; a++) {
    if (a > 1) toCard(w, "oilDrop");
    dismiss(w, inp({ useSecondary: true }));
    w.dir.onPlayerRespawn();
    run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  }
  r.eq(
    "v24 respawn: the third wreck passes the step anyway",
    [w.dir.view.completed.includes("oil"), w.dir.view.step?.id],
    [false, "darts"],
  );
  r.ok(
    "v24 respawn: ...and the player goes back to the passed step's checkpoint",
    count(w, `tp:${zoneD("oilDrop") - 60}@60`) === 3,
  );

  // the Reset card: pressing Reset leaves it; the press itself is a Reset between steps
  const resetCard: TutorialStep = {
    id: "rc",
    chapter: 6,
    kind: "freeze",
    at: "resetZone",
    gate: { kind: "press", any: ["reset"] },
  };
  const after: TutorialStep = { id: "af", chapter: 6, kind: "hint", at: "scoreZone" };
  w = fakeWorld([resetCard, after]);
  toCard(w, "resetZone");
  run(w, 0.6, inp());
  w.dir.frozenInput(inp({ reset: true }), DT); // the gate passes: easing in (the latched press arrives next tick)
  r.eq("v24 reset: the Reset card passes on the press (easing in)", w.dir.currentPhase, "easingIn");
  w.dir.settle(); // headless: the world runs at once
  w.dir.step(DT, inp({ reset: true })); // the first tick carries the latched press
  r.eq(
    "v24 reset: the latched press of the Reset card is swallowed (true, no fade)",
    [w.dir.onPlayerReset(), w.dir.currentPhase],
    [true, "waiting"],
  );
  r.eq(
    "v24 reset: ...the card step is completed, the next waits",
    [w.dir.view.completed.includes("rc"), w.dir.view.step?.id],
    [true, "af"],
  );
  w.dir.step(DT, inp());
  r.eq(
    "v24 reset: ...a later press is a real Reset between steps",
    [w.dir.onPlayerReset(), w.dir.currentPhase],
    [true, "retrying"],
  );
}

function v24Rookie(r: UnitRecorder): void {
  const guard: TutorialStep = {
    id: "guard",
    chapter: 5,
    kind: "freeze",
    at: "guardZone",
    gate: CONF,
    give: "rearguard",
    setup: { rookie: "follow" },
    rookieFire: "missile",
    rookieRefire: 1,
    strike: true,
    objective: { spec: { type: "shieldHit" } },
  };
  const confirmCard = (w: Fake): void => {
    run(w, 0.6, inp());
    w.dir.confirm();
    run(w, DT * 2, inp());
  };
  let w = fakeWorld([guard]);
  toCard(w, "guardZone");
  confirmCard(w);
  r.eq("v24 rear guard: the Rookie fires a Seeker at the resume", count(w, "rookieFire:missile"), 1);
  run(w, 0.4);
  r.eq("v24 rear guard: no second shot while the first may still be appearing", count(w, "rookieFire:missile"), 1);
  run(w, 0.5);
  r.eq("v24 rear guard: shot gone, no hit: it fires again", count(w, "rookieFire:missile"), 2);
  r.eq("v24 rear guard: no strike yet", count(w, "strike"), 0);
  run(w, 0.3);
  r.eq("v24 rear guard: both shots gone: the scripted strike, once", count(w, "strike"), 1);
  run(w, 0.5);
  r.eq("v24 rear guard: ...still waiting for the shield hit", w.dir.view.step?.id, "guard");
  run(w, 0.7);
  r.eq(
    "v24 rear guard: no shield hit even after the strike: done anyway, never passed anyway",
    [w.dir.view.completed.includes("guard"), w.dir.view.notice?.kind],
    [true, "done"],
  );
  // a shot in the air is never refired; a shield hit ends it
  w = fakeWorld([guard]);
  toCard(w, "guardZone");
  confirmCard(w);
  w.p.rookieShotLive = true;
  run(w, 3);
  r.eq(
    "v24 rear guard: a live shot is waited for (no refire, no strike)",
    [count(w, "rookieFire:missile"), count(w, "strike")],
    [1, 0],
  );
  w.dir.onShieldHit();
  run(w, DT * 2);
  r.ok("v24 rear guard: the shield hit completes it", w.dir.view.completed.includes("guard"));
  // a shield hit after the first shot: nothing more is fired
  w = fakeWorld([guard]);
  toCard(w, "guardZone");
  confirmCard(w);
  run(w, 0.2);
  w.dir.onShieldHit();
  run(w, 2);
  r.eq("v24 rear guard: hit by the first shot: no refire", count(w, "rookieFire:missile"), 1);

  // flares / smoke: while armed, a lost missile is fired again; the cap is 8 s
  const flares: TutorialStep = {
    id: "fl",
    chapter: 5,
    kind: "freeze",
    at: "flaresZone",
    freezeOn: "missileWarning",
    gate: PRESS("secondary"),
    give: "flares",
    setup: { rookie: "follow" },
    rookieFire: "missile",
    rookieRefire: 2,
    objective: { spec: { type: "missileDecoyed" }, timeoutS: 6, maxAttempts: 3 },
  };
  w = fakeWorld([flares]);
  w.p.s = zoneD("flaresZone") + 1;
  run(w, DT * 2);
  r.eq("v24 flares: armed, one shot", [w.dir.currentPhase, count(w, "rookieFire:missile")], ["waiting", 1]);
  run(w, 3);
  r.eq("v24 flares: no warning and the shot gone: it fires again, twice at most", count(w, "rookieFire:missile"), 3);
  r.eq("v24 flares: ...and has not frozen with nothing in the air (cap 8 s)", w.dir.currentPhase, "waiting");
  run(w, 5.2);
  r.eq("v24 flares: ...frozen at the 8 s cap", [w.dir.currentPhase, count(w, "rookieFire:missile")], ["frozen", 3]);
  w = fakeWorld([flares]);
  w.p.s = zoneD("flaresZone") + 1;
  run(w, 1);
  w.p.missileWarning = true;
  run(w, DT * 2);
  r.eq("v24 flares: the warning freezes at once", w.dir.currentPhase, "frozen");
  // a non-retry restart on a freezeOn step re-arms and fires the Rookie again
  dismiss(w, inp({ useSecondary: true }));
  w.charges.set("flares", 0);
  w.p.missileWarning = false;
  const before = count(w, "rookieFire:missile");
  run(w, 6.2);
  r.eq(
    "v24 flares: a timeout after the use re-arms the step (waiting) and the Rookie shoots again",
    [w.dir.currentPhase, w.dir.view.failures, count(w, "rookieFire:missile") > before, count(w, "give:flares")],
    ["waiting", 1, true, 3], // the card, the refill 1 s after the use, the new attempt
  );

  // break free: a harpoon that missed is fired again until something breaks
  const brk: TutorialStep = {
    id: "free",
    chapter: 4,
    kind: "freeze",
    at: "breakIn",
    gate: CONF,
    setup: { rookie: "follow" },
    rookieFire: "grapple",
    rookieHoldFront: true,
    rookieRefire: 2,
    objective: {
      spec: { type: "tetherBroken", cause: "slip" },
      by: "breakOut",
      retry: { zone: "breakIn", back: 60, speedKmh: 70, max: 3 },
    },
  };
  w = fakeWorld([brk]);
  toCard(w, "breakIn");
  confirmCard(w);
  run(w, 3);
  r.eq("v24 break free: a missed harpoon is fired again (2 refires)", count(w, "rookieFire:grapple"), 3);
  w = fakeWorld([brk]);
  toCard(w, "breakIn");
  confirmCard(w);
  w.p.rookieShotLive = true; // latched on the player
  run(w, 3);
  r.eq("v24 break free: a live harpoon is not refired", count(w, "rookieFire:grapple"), 1);

  // the Rookie is put 15..45 m behind before it shoots, and the shot waits 0.5 s
  const shot: TutorialStep = {
    id: "shot",
    chapter: 5,
    kind: "freeze",
    at: "guardZone",
    gate: CONF,
    setup: { rookie: "follow" },
    rookieFire: "missile",
    objective: { spec: { type: "shieldHit" } },
  };
  const hint: TutorialStep = { id: "h", chapter: 5, kind: "hint", at: null, setup: { rookie: "follow" } };
  w = fakeWorld([hint, { ...shot, setup: undefined }]);
  run(w, DT * 2); // the hint puts the Rookie behind
  w.p.rookie.z = w.p.z - 60; // dropped back, but not "lost"
  const tp = count(w, `rookieTp:${Math.round(-TUTORIAL_TUNING.rookieGapM)}`);
  toCard(w, "guardZone");
  confirmCard(w);
  r.eq("v24 rookie shot: a Rookie 60 m behind is put back and the shot is delayed", count(w, "rookieFire:missile"), 0);
  r.ok("v24 rookie shot: ...the Rookie was re-placed", w.log.filter((l) => l.startsWith("rookieTp")).length > tp);
  run(w, 0.7);
  r.eq("v24 rookie shot: ...and fires after 0.5 s", count(w, "rookieFire:missile"), 1);
}

/** v24 round 3: after a Reset / wreck teleport the current step's item is mounted fresh, in every moment of the step. */
function v24ResetRefill(r: UnitRecorder): void {
  const fade = TUTORIAL_TUNING.retryFadeS + DT * 2;
  const gives = (w: Fake, id: string): number => count(w, `give:${id}`);
  const fresh = (w: Fake, id: ItemId): boolean => w.charges.get(id) === FULL_CHARGES;
  const ids = ["missile", "darts"] as const;
  const steps = [seekerStep, dartsStep];
  // each moment: [label, what the player did to the item before pressing Reset]
  type Moment = { label: string; zone: number | null; prep: (w: Fake, id: ItemId) => void };
  const moments: Moment[] = [
    { label: "between steps, item not picked up", zone: null, prep: (w, id) => w.charges.delete(id) },
    { label: "between steps, box item fired", zone: null, prep: (w, id) => w.charges.set(id, 1) },
    { label: "between steps, item fully spent", zone: null, prep: (w, id) => w.charges.set(id, 0) },
  ];
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k]!;
    for (const m of moments) {
      const w = fakeWorld(steps.slice(k));
      if (k === 1) {
        // darts is second: finish the seeker first (its objective done)
        const w0 = fakeWorld(steps);
        toCard(w0, "seekerAim");
        dismiss(w0, inp({ useItem: true }));
        w0.dir.onDamage(5, 0, "missile", 20, 0);
        run(w0, DT * 2);
        w0.p.s = zoneD("seekerAim") + 40;
        run(w0, DT);
        m.prep(w0, id);
        const n0 = gives(w0, id);
        r.eq(`reset refill: darts, ${m.label}: the director takes the reset`, w0.dir.onPlayerReset(), true);
        run(w0, fade);
        r.ok(
          `reset refill: darts, ${m.label}: mounted fresh after the fade`,
          fresh(w0, id),
          String(w0.charges.get(id)),
        );
        r.eq(`reset refill: darts, ${m.label}: handed over once per teleport`, gives(w0, id) - n0, 1);
        continue;
      }
      w.p.s = zoneD("seekerAim") - 200;
      run(w, DT);
      m.prep(w, id);
      const n = gives(w, id);
      r.eq(
        `reset refill: ${id}, ${m.label}: the director's checkpoint needs a finished step (session resets)`,
        w.dir.onPlayerReset(),
        false,
      );
      r.eq(`reset refill: ${id}, ${m.label}: ...and hands over nothing itself`, gives(w, id) - n, 0);
    }
  }

  // a started step: Reset at every moment of the card and the objective
  const started = (): Fake => {
    const w = fakeWorld([seekerStep, dartsStep]);
    toCard(w, "seekerAim");
    return w;
  };
  // (c) the card's ease-out: the zone was reached, the world is slowing down, the item is already fired
  let w = fakeWorld([seekerStep, dartsStep]);
  w.p.s = zoneD("seekerAim") + 1;
  w.dir.step(DT, inp());
  r.eq("reset refill: (c) the ease-out phase is reached", w.dir.currentPhase, "easingOut");
  w.charges.set("missile", 0);
  w.dir.onPlayerReset();
  r.eq("reset refill: (c) a Reset during the ease-out fades and teleports", w.dir.currentPhase, "retrying");
  run(w, fade);
  r.ok("reset refill: (c) ...the item is mounted fresh", fresh(w, "missile"), String(w.charges.get("missile")));
  r.eq("reset refill: (c) ...no card is up during the fade", w.dir.view.accepting, false);
  // (d) right after the card (the press on the card fired the single charge)
  w = started();
  dismiss(w, inp({ useItem: true }));
  w.charges.set("missile", 0);
  r.eq("reset refill: (d) right after the card: the director takes the reset", w.dir.onPlayerReset(), true);
  const nd = gives(w, "missile");
  run(w, TUTORIAL_TUNING.retryFadeS / 2 + DT * 2);
  r.ok("reset refill: (d) ...fresh at the teleport, before the fade ends", fresh(w, "missile"));
  r.eq("reset refill: (d) ...handed over once per teleport", gives(w, "missile") - nd, 1);
  run(w, fade);
  r.eq("reset refill: (d) ...the step starts again from its zone (card again)", w.dir.currentPhase, "waiting");
  toCard(w, "seekerAim");
  r.eq("reset refill: (d) ...and the card comes up again", w.dir.currentPhase, "frozen");
  // (e) part used: darts with 1 of 3 charges
  w = fakeWorld([dartsStep]);
  w.p.s = zoneD("dartsAim") - 80;
  toCard(w, "dartsAim");
  run(w, 0.6);
  w.dir.confirm();
  run(w, DT * 3);
  w.charges.set("darts", 1);
  w.dir.onPlayerReset();
  run(w, fade);
  r.ok("reset refill: (e) part used: fresh with full charges", fresh(w, "darts"), String(w.charges.get("darts")));
  // (f) fully spent, the mount is empty
  w.charges.delete("darts");
  w.p.s = zoneD("dartsAim") - 10;
  run(w, DT);
  w.dir.onPlayerReset();
  run(w, fade);
  r.ok("reset refill: (f) fully spent: fresh again", fresh(w, "darts"), String(w.charges.get("darts")));
  // (g) twice in a row: the second press during the fade is swallowed, one after it is another teleport and another hand-over
  w = started();
  dismiss(w, inp({ useItem: true }));
  w.charges.set("missile", 0);
  w.dir.onPlayerReset();
  const ng = gives(w, "missile");
  r.eq("reset refill: (g) a second press during the fade is swallowed", w.dir.onPlayerReset(), true);
  run(w, fade);
  r.eq("reset refill: (g) ...one teleport, one hand-over", gives(w, "missile") - ng, 1);
  w.charges.set("missile", 0);
  w.dir.onPlayerReset();
  run(w, fade);
  r.ok("reset refill: (g) a press after the fade: fresh again", fresh(w, "missile"));
  r.eq("reset refill: (g) ...a second hand-over", gives(w, "missile") - ng, 2);
  // the 1 s refill works after a Reset even though the item is spent before the zone
  w.charges.set("missile", 0);
  run(w, REFILL_DELAY_S + 0.1);
  r.ok("reset refill: the 1 s refill tops up after a Reset (before the zone)", fresh(w, "missile"));
  // a wreck respawn takes the same path
  w = started();
  dismiss(w, inp({ useItem: true }));
  w.charges.delete("missile");
  w.dir.onPlayerRespawn();
  run(w, fade);
  r.ok("reset refill: a wreck respawn mounts the item fresh too", fresh(w, "missile"));
  // a Reset leaves the dummies alone between steps and repairs them on a restart
  w = fakeWorld([seekerStep, dartsStep]);
  toCard(w, "seekerAim");
  dismiss(w, inp({ useItem: true }));
  w.dir.onDamage(5, 0, "missile", 20, 0);
  run(w, DT * 2);
  w.p.s = zoneD("seekerAim") + 40;
  w.log.length = 0;
  w.dir.onPlayerReset();
  run(w, fade);
  r.ok("reset refill: a Reset between steps hands the next step's item over", gives(w, "darts") === 1, w.log.join());
}

/** v24 round 3: playground mode. */
function v24Playground(r: UnitRecorder): void {
  r.ok("playground: the sequence covers every item once", playgroundCoversAll());
  const slots = PLAYGROUND_ORDER.map((id) => itemMeta(id).slot);
  r.ok(
    "playground: the first six alternate roof, rear, front twice (the mounts fill with different things)",
    slots.slice(0, 6).join() === "roof,rear,front,roof,rear,front",
    slots.slice(0, 6).join(),
  );
  // a box never gives an item already mounted; consecutive boxes differ; the counter cycles
  const mounted = new Set<ItemId>();
  let counter = 0;
  const seen: ItemId[] = [];
  for (let i = 0; i < 40; i++) {
    const n = nextPlaygroundItem(mounted, counter);
    counter = n.counter;
    if (mounted.has(n.item) || n.item === seen[seen.length - 1]) r.ok("playground: no repeat", false, n.item);
    seen.push(n.item);
    mounted.delete([...mounted].find((m) => itemMeta(m).slot === itemMeta(n.item).slot) as ItemId); // the slot's item is replaced
    mounted.add(n.item);
  }
  r.eq("playground: 40 boxes give all 17 items", new Set(seen).size, 17);
  r.eq(
    "playground: a box skips an item that is mounted",
    nextPlaygroundItem(new Set<ItemId>(["missile"]), 0).item,
    "oil",
  );

  // the director
  const steps: TutorialStep[] = [
    { id: PLAYGROUND_STEP_ID, chapter: 6, kind: "freeze", at: "playground", gate: CONF, setup: { rookie: "follow" } },
    { id: "finish", chapter: 6, kind: "objective", at: null, objective: { spec: { type: "finish" } } },
  ];
  const w = fakeWorld(steps);
  const v = w.dir.view;
  r.eq("playground: not before the step is passed", [v.playground, w.dir.rollItem([null, null, null])], [false, null]);
  toCard(w, "playground");
  r.eq("playground: the card comes up", w.dir.currentPhase, "frozen");
  dismiss(w, inp());
  w.dir.confirm();
  run(w, 0.6);
  w.dir.confirm();
  run(w, DT * 4);
  r.eq(
    "playground: after the card: playground mode, the finish step runs",
    [v.playground, v.step?.id],
    [true, "finish"],
  );
  r.eq("playground: no objective progress counter text for finish", v.objective !== null, true);
  const a = w.dir.rollItem([null, null, null]);
  const b = w.dir.rollItem([a, null, null]);
  const c = w.dir.rollItem([a, b, null]);
  r.eq("playground: boxes give the sequence", [a, b, c], ["missile", "oil", "grapple"]);
  r.eq("playground: a mounted item is skipped", w.dir.rollItem(["darts", "smoke", "ramplate"]), "tailgunner");
  // Reset: the playground zone, free, no notice, no card, no hand-over
  w.log.length = 0;
  w.p.s = zoneD("playground") + 120;
  r.eq("playground: the director takes the reset", w.dir.onPlayerReset(), true);
  r.eq("playground: ...no notice", v.notice, null);
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  r.ok(
    "playground: ...to the playground zone at 40 km/h",
    w.log.includes(`tp:${zoneD("playground")}@40`),
    w.log.join(),
  );
  r.ok("playground: ...nothing handed over", !w.log.some((l) => l.startsWith("give:")));
  r.eq(
    "playground: ...back to running, no card, no failure",
    [v.phase === "frozen", v.failures, v.notice],
    [false, 0, null],
  );
  // a wreck respawn takes the same path and costs nothing
  w.dir.onPlayerRespawn();
  r.eq("playground: a wreck is free too", [v.notice, v.failures], [null, 0]);
  run(w, TUTORIAL_TUNING.retryFadeS + DT * 2);
  // the Rookie: wrecked for 3 s is repaired and put back; strayed dummies are watched every tick
  w.log.length = 0;
  w.p.rookieWrecked = true;
  run(w, 2.9);
  r.ok("playground: a Rookie wrecked for under 3 s is left", !w.log.includes("rookieRestore"));
  run(w, 0.3);
  r.ok(
    "playground: ...after 3 s it is repaired and re-placed",
    w.log.includes("rookieRestore") && w.log.some((l) => l.startsWith("rookieTp")),
    w.log.join(),
  );
  w.p.rookieWrecked = false;
  w.log.length = 0;
  run(w, 0.1);
  r.ok(
    "playground: the strayed-dummy watch runs every tick",
    w.log.some((l) => l.startsWith("stray:")),
  );
  // the line ends the tutorial
  w.p.finished = true;
  run(w, DT * 3);
  r.eq("playground: crossing the line finishes the tutorial", [v.finished, v.playground], [true, false]);
  // skipping the step also enters the mode
  const w2 = fakeWorld(steps);
  w2.dir.skipStep();
  r.eq("playground: skipping the playground step enters the mode", w2.dir.view.playground, true);
  // not in the old step list's other steps
  r.eq(
    "playground: the script's playground step sits between the last world hazard (rockfall, v31) and finish",
    TUTORIAL_STEPS.map((s) => s.id).slice(-3),
    ["rockfall", PLAYGROUND_STEP_ID, "finish"],
  );
  r.eq("playground: the zone is the last one", TUTORIAL_ZONE_IDS[TUTORIAL_ZONE_IDS.length - 1], "playground");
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
    { name: "unit: tutorial v24 gates", run: v24Gates },
    { name: "unit: tutorial v24 objectives", run: v24Objectives },
    { name: "unit: tutorial v24 script validation", run: v24Script },
    { name: "unit: tutorial v24 attempts", run: v24Attempts },
    { name: "unit: tutorial v24 release mask", run: v24Lock },
    { name: "unit: tutorial v24 refill", run: v24Refill },
    { name: "unit: tutorial v24 reset and checkpoints", run: v24Reset },
    { name: "unit: tutorial v24 rookie shots", run: v24Rookie },
    { name: "unit: tutorial reset refill", run: v24ResetRefill },
    { name: "unit: tutorial playground", run: v24Playground },
  ];
}
