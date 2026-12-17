// Tutorial scenarios ("tutorial: ..." in npm run sim): a headless session on the Training Grounds with `tutorial: true`
// (racers [local player, Rookie]), played by a scripted "student": the autopilot along the road, pressing each card's gate
// after a short delay, holding drift + steer in the sweeper, firing as the cards ask, steering to the repair kit. Headless
// freezes are immediate and deterministic: a frozen advance step runs no sim tick (only the director's input sample).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { lapDistance } from "../tutorial/zones";
import { doneObjectiveText, objectiveText } from "../tutorial/tutorialText";
import { TUTORIAL_MAP_ID, getMap } from "../maps";
import { autopilotInput } from "../race/Autopilot";
import { RaceSession } from "../race/RaceSession";
import { TUTORIAL_STEPS, TUTORIAL_TUNING, buttonOfItem, tutorialStepsFor } from "../tutorial/script";
import type { TutorialRun, TutorialStep } from "../tutorial/script";
import type { GateSpec } from "../tutorial/script";
import type { InputState, ItemId } from "../types";
import { NEUTRAL_INPUT } from "../types";
import { itemMeta } from "../weapons/loadout";
import type { Check, ScenarioResult } from "./scenarios";

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  equal<T>(name: string, value: T, expected: T): void {
    this.checks.push({ name, ok: value === expected, value: String(value), expect: String(expected) });
  }
}

export const TUTORIAL_SCENARIO_NAMES = [
  "tutorial:studentFinishes",
  "tutorial:noBrakeRetries",
  "tutorial:flatOutBrake",
  "tutorial:deterministic",
  "tutorial:lazyStudent",
  "tutorial:newItemsRun",
  "tutorial:newItemsRunSeen2",
  // v24 (docs/PLAN-v24-tutorial-foolproof.md): "fool" students that must still finish every step
  "tutorial:buttonMasher",
  "tutorial:resetter",
  "tutorial:continueOnly",
  "tutorial:badAim",
  "tutorial:rearGuardSwerve",
  "tutorial:wreckMidStep",
  "tutorial:neverPresses",
  // v24 round 2: no item lock, auto-refill, a checkpoint before every step
  "tutorial:continueNoDamage",
  // v24 round 3: the item is back after every Reset / respawn teleport; the playground at the end
  "tutorial:resetRefill",
  "tutorial:playground",
  // a slow player on the Break free step: the Rookie's line ends by itself (reeled in) several times before the first drift
  "tutorial:breakFreeSlow",
  // v31: the world-hazards chapter: a careful student waits for the train; a heedless one is wrecked, restarts and passes anyway
  "tutorial:hazardsCareful",
  "tutorial:hazardsHeedless",
];

const DT = TUNING.sim.fixedDt;
/** Sim-time limit of a full run (seconds): a 3.5 km lap with every freeze is far below it. */
const LIMIT_S = 800;
/** A student who never presses waits out ~40 s at each of the ~20 item steps (3 attempts each): the whole run is about 1100 s. */
const NEVER_PRESSES_LIMIT_S = 1600;
/** The resetRefill student resets ~6 times at each of ~20 item steps. */
const RESET_REFILL_LIMIT_S = 1800;
/** The playground student drives the area this long (seconds of sim time). */
const PLAYGROUND_RUN_S = 60;

/** How the scripted student misbehaves (v24). */
type Mode =
  | "normal"
  | "masher"
  | "resetter"
  | "continueOnly"
  | "badAim"
  | "swerve"
  | "wreck"
  | "neverPress"
  /** Arrives at the aim cards at 120+ km/h (the Continue must not cost health). */
  | "fast"
  /** v24 round 3: presses Reset at every moment of every `give` step (see `rrMoments`) and checks the item 1.5 s later. */
  | "resetRefill"
  /** v24 round 3: in playground mode drives a figure of 8 over the area for 60 s picking up boxes and firing at the dummies. */
  | "playground"
  /** v31: never waits for the train, never slows for the puddle, brakes in front of the gap, walks into the rocks. */
  | "heedless";

interface Options {
  mode?: Mode;
  /** Sim-time limit of the run, seconds (default LIMIT_S). */
  limitS?: number;
  /** The student never brakes for the hairpin. */
  noBrake?: boolean;
  /** The student arrives at the brake card flat out (~180 km/h) and brakes at 100% from the card. */
  flatOut?: boolean;
  /** Stop once the tutorial's current step index reaches this (default: run to the end). */
  stopAtStep?: string;
  /** Steps the student does nothing for: no press at the gate (confirm instead), no extra input (the v23 steps). */
  lazy?: readonly string[];
  /** Begin the tutorial at this chapter (the "New items" entry). */
  tutorialRun?: TutorialRun;
  /** The tutorial version the New items run starts after (default 0: all new steps). */
  tutorialSince?: number;
  /** The student drives straight for this many seconds of the breakFree objective before it starts to drift. */
  breakFreeDelayS?: number;
}

interface RunLog {
  finished: boolean;
  /** "id@tick" in completion order. */
  completed: string[];
  /** "retry:id@tick" / "passAnyway:id@tick" notices. */
  notices: string[];
  ticks: number;
  frozenSteps: number;
  end: string;
  /** Item invariant violations: at each frozen card of a `give` step the mount holds the item with full charges. */
  invariant: string[];
  /** Number of cards checked by the invariant. */
  invariantChecks: number;
  /** Highest `view.attempt` seen per step. */
  attempts: Record<string, number>;
  /** Seconds of sim time per step spent outside waiting / frozen (objective running, easing, retrying). */
  longest: Record<string, number>;
  /** Hits on the player's rear shield during the rearGuard step: "kind:source". */
  guardHits: string[];
  /** Per-step "wrecked once" / "reset once" bookkeeping, for the report. */
  events: string[];
  /** Crash damage the player took within a window after a card was dismissed (1 s), a retry (fade + 1 s) or a refill (1 s). */
  crashes: string[];
  /** Resets whose after-state was wrong (not on the road / centre / heading / past the zone). */
  resetProblems: string[];
  /** Number of resets checked. */
  resetChecks: number;
  /** Steps whose item came back (a refill seen while the step ran). */
  refilled: string[];
  /** The aim cards left by Continue at speed: speed before / 2 ticks after, health before / 1 s after. */
  caps: { id: string; before: number; after: number; hp0: number; hp1: number }[];
  /** resetRefill: every check "step/moment" with its result (ok = the item was mounted with full charges 1.5 s after the Reset). */
  refillChecks: { key: string; ok: boolean; what: string }[];
  /** resetRefill: moments that could not be exercised ("step/moment: why"). */
  refillSkips: string[];
  /** The objective strip per step: the first / largest bar fraction seen while the objective ran, whether the tone was
   *  ever "good" / "warn", the done text (what the strip shows on completion) and the live text at its first / last tick. */
  strip: Record<
    string,
    { first: number; max: number; good: boolean; warn: boolean; done: string; firstText: string; lastText: string }
  >;
  /** flatOut: the speed at the brake card, km/h. */
  brakeCardKmh: number;
  /** Pooled parked cars: cars built, and the cards where a spot ahead of the player had no car on it. */
  pool: { cars: number; cards: number; problems: string[] };
  /** playground: what the student saw in playground mode. */
  pg: {
    ticks: number;
    mounted: Set<string>;
    picks: string[];
    fired: Set<string>;
    hits: number;
    resetCheck: string;
    violations: string[];
    rookieMaxM: number;
  };
}

function press(gate: GateSpec): Partial<InputState> {
  const out: Partial<InputState> = {};
  if (gate.kind === "confirm") return out;
  const actions = [...(gate.all ?? []), ...(gate.any ? [gate.any[0]!] : [])];
  for (const a of actions) {
    switch (a) {
      case "throttle":
        out.throttle = 1;
        break;
      case "brake":
        out.brake = 1;
        break;
      case "steerLeft":
        out.steer = -0.5;
        break;
      case "steerRight":
        out.steer = 0.5;
        break;
      case "drift":
        out.drift = true;
        break;
      case "primary":
        out.useItem = true;
        break;
      case "secondary":
        out.useSecondary = true;
        break;
      case "front":
        out.useFront = true;
        break;
      case "lookBack":
        out.lookBack = true;
        break;
      case "reset":
        out.reset = true;
        break;
    }
  }
  return out;
}

/** Steps the "wreck" student wrecks the car in, right after it used the item. */
const WRECK_STEPS = ["hornet", "gatling", "tailgunner", "boost", "spikes", "mine"];

const SPEED_BY_CHAPTER: Record<number, number> = { 1: 80, 2: 80, 3: 65, 4: 60, 5: 90, 6: 70, 7: 75 };

async function play(ctx: Ctx, opt: Options = {}): Promise<RunLog> {
  const map = getMap(TUTORIAL_MAP_ID)!;
  const session = await RaceSession.create({
    engine: ctx.engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    laps: 1,
    tutorial: true,
    tutorialRun: opt.tutorialRun,
    tutorialSince: opt.tutorialSince,
    racers: [
      { name: "You", control: "local", carClass: "striker" },
      { name: "Rookie", control: "external", carClass: "striker", noPickups: true },
    ],
    dummies: true,
  });
  try {
    const d = session.debug;
    const tut = session.tutorial!;
    const view = tut.view;
    const car = session.racers[0]!;
    const track = session.track;
    const kit = map.repairKits![0]!;
    const log: RunLog = {
      finished: false,
      completed: [],
      notices: [],
      ticks: 0,
      frozenSteps: 0,
      end: "",
      invariant: [],
      invariantChecks: 0,
      attempts: {},
      longest: {},
      guardHits: [],
      events: [],
      crashes: [],
      resetProblems: [],
      resetChecks: 0,
      refilled: [],
      caps: [],
      refillChecks: [],
      refillSkips: [],
      strip: {},
      brakeCardKmh: 0,
      pool: { cars: session.cars.length, cards: 0, problems: [] },
      pg: {
        ticks: 0,
        mounted: new Set(),
        picks: [],
        fired: new Set(),
        hits: 0,
        resetCheck: "not run",
        violations: [],
        rookieMaxM: 0,
      },
    };
    // crash damage the player takes (any cause that is a crash event), by tick
    const crashTicks: number[] = [];
    /** Those of them with a parked car in reach: the student drove into it. */
    const bumpTicks = new Set<number>();
    session.onDamageEvent = (target, e) => {
      if (target >= 2 && e.source === 0 && e.lost > 0 && view.playground) log.pg.hits++;
      if (target === 0 && e.kind === "crash" && e.lost > 0) {
        crashTicks.push(session.currentTick);
        if (
          track.dummySpots.some((sp) => Math.hypot(sp.position.x - car.position.x, sp.position.z - car.position.z) < 6)
        )
          bumpTicks.add(session.currentTick);
        log.events.push(
          `crash:${view.step?.id ?? "-"}/${view.phase}@${session.currentTick}:${e.lost.toFixed(1)}hp src${e.source} v${car.speedKmh.toFixed(0)} s${lapDistance(track.nearest(car.position).progress, track.length).toFixed(0)} near${track.dummySpots
            .map(
              (sp, di) =>
                `${di}:${Math.hypot(sp.position.x - car.position.x, sp.position.z - car.position.z).toFixed(1)}/${lapDistance(track.nearest(sp.position).progress, track.length).toFixed(0)}/${track.nearest(sp.position).lateral.toFixed(1)}`,
            )
            .filter((x) => Number(x.split(":")[1]!.split("/")[0]) < 12)
            .join(",")} lat${track.nearest(car.position).lateral.toFixed(1)}`,
        );
      }
    };
    /** Windows (ticks) in which a crash of the player is a bug of the tutorial: after a card, a retry teleport, a refill. */
    const windows: { from: number; to: number; what: string }[] = [];
    const L = track.length;
    const zoneOf = (id: string): number => map.tutorialZones!.find((z) => z.id === id)!.distance;
    const sNow = (): number => lapDistance(track.nearest(car.position).progress, L);
    const pendingResets: { tick: number; step: string; kind: string; at: string | null }[] = [];
    const pendingCaps: { c: (typeof log.caps)[number]; tick: number }[] = [];
    let waitingTicks = 0;
    let prevCharges = -1;
    let prevChargeStep = "";
    let lastFrozenSpeed = 0;
    const mode: Mode = opt.mode ?? "normal";
    const dummies = track.dummySpots;
    const orig = car.applyHit.bind(car);
    car.applyHit = (spec) => {
      if (view.step?.id === "rearGuard") log.guardHits.push(`${spec.kind}:${spec.source ?? -1}`);
      return orig(spec);
    };
    /** Charges of the step's item on the player's mount (0 = not mounted). */
    const charges = (id: ItemId): number => {
      const m = car.loadout[itemMeta(id).slot];
      return m && m.id === id ? m.charges : 0;
    };
    /** The nearest parked dummy within `maxLat` metres of the car's line: [metres ahead (negative = behind), lateral]. */
    const nearestDummy = (minAhead: number, maxAhead: number, maxLat: number): number | null => {
      const sh = Math.sin(car.heading);
      const ch = Math.cos(car.heading);
      let best: number | null = null;
      for (const sp of dummies) {
        const dx = sp.position.x - car.position.x;
        const dz = sp.position.z - car.position.z;
        const ahead = dx * sh + dz * ch;
        const lat = dx * ch - dz * sh;
        if (ahead < minAhead || ahead > maxAhead || Math.abs(lat) > maxLat) continue;
        if (best === null || Math.abs(ahead) < Math.abs(best)) best = ahead;
      }
      return best;
    };
    let lastAttempt = 0;
    let prevPhase = "";
    let activeTicks = 0; // ticks the current step has been active (continueOnly waits ~1 s before using the item)
    const resetPre = new Set<string>();
    const resetPost = new Set<string>();
    const resetCard = new Set<string>();
    const badShot = new Set<string>(); // badAim: the aim steps whose wasted first shot was fired
    const wrecked = new Set<string>();
    let seenCompleted = 0;
    let lastNoticeKey = "";
    let acceptedFor = 0; // seconds the card has been accepting
    let hold: Partial<InputState> = {};
    let holdLeft = 0;
    let driftDir = 1;
    let lastFlip = 0;
    let gateHeldForever: Partial<InputState> | null = null; // hold gates: kept down while the objective runs
    let confirmed = false;
    let lastStep = "";
    let lastStepIdBefore = "";
    const pgPrev: Record<"roof" | "front" | "rear", { id: string; charges: number } | null> = {
      roof: null,
      front: null,
      rear: null,
    };
    let pgAimedAt = -100;
    let pgResetAt = 0;
    // ---- resetRefill: the moments still to try on the current step, the running sub-sequence, the checks due
    let rrQueue: string[] = [];
    let rrBusyUntil = 0;
    let rrSub: { kind: "b" | "g"; t0: number; stage: number } | null = null;
    const rrDue: { at: number; key: string }[] = [];
    const rrMoments = (st: TutorialStep): string[] => {
      if (!st.give || st.at === null) return [];
      const btn = buttonOfItem(st.give) !== null;
      const q = ["a"];
      if (btn) q.push("b");
      q.push("g");
      if (st.objective) {
        q.push("d"); // (a card with no objective ends its step on the very tick: the next step is the one that is reset)
        if (btn && itemMeta(st.give).charges > 1) q.push("e");
        q.push("f");
      }
      return q;
    };
    /** The mount holds the step's item fresh: full charges, heat 0, shield hp full and life (nearly) full. */
    const freshProblem = (id: ItemId): string | null => {
      const meta = itemMeta(id);
      const m = car.loadout[meta.slot];
      if (!m || m.id !== id) return "item not mounted";
      if (m.charges !== meta.charges) return `charges ${m.charges}/${meta.charges}`;
      if (m.heat !== 0) return `heat ${m.heat.toFixed(2)}`;
      if (meta.shield && (m.hp < meta.shield.hp - 0.01 || m.ttl < meta.shield.ttl - 2))
        return `shield ${m.hp.toFixed(0)} hp ${m.ttl.toFixed(1)} s`;
      return null;
    };

    for (let i = 0; i < ((opt.limitS ?? LIMIT_S) / DT) * 1.5 && !view.finished; i++) {
      const step = view.step;
      if (step && step.id !== lastStep) {
        lastStep = step.id;
        gateHeldForever = null;
        confirmed = false;
        acceptedFor = 0;
        activeTicks = 0;
        lastAttempt = 0;
        if (mode === "resetRefill") {
          for (const m of rrQueue) log.refillSkips.push(`${lastStepIdBefore}/${m}: step ended first`);
          rrQueue = rrMoments(step);
          rrSub = null;
        }
        lastStepIdBefore = step.id;
      }
      if (step) {
        log.attempts[step.id] = Math.max(log.attempts[step.id] ?? 0, view.attempt);
        // item invariant: whenever a card of a `give` step comes up, the mount is fresh and full
        const entering = view.phase === "frozen" && prevPhase !== "frozen";
        const restarted = view.attempt !== lastAttempt && lastAttempt !== 0;
        if (step.give && (entering || (restarted && view.phase !== "retrying"))) {
          const want = itemMeta(step.give).charges;
          const have = charges(step.give);
          log.invariantChecks++;
          if (have !== want)
            log.invariant.push(
              `${step.id}#${view.attempt}/${view.phase}: ${have} charges, want ${want} @${session.currentTick}`,
            );
        }
        if (entering || (restarted && view.phase !== "retrying")) {
          // pooled parked cars: every spot in the 300 m ahead of the player has a car on it (nothing there was shot yet)
          const sc = sNow();
          log.pool.cards++;
          for (let k = 0; k < dummies.length; k++) {
            const ds = lapDistance(track.nearest(dummies[k]!.position).progress, track.length);
            if (ds < sc || ds > sc + 300) continue;
            let found = false;
            for (let j = session.racers.length; j < session.cars.length && !found; j++) {
              const c = session.cars[j]!;
              found = Math.hypot(c.position.x - dummies[k]!.position.x, c.position.z - dummies[k]!.position.z) < 2.5;
            }
            if (!found)
              log.pool.problems.push(
                `${step.id}#${view.attempt}: spot ${k} (${ds.toFixed(0)} m) empty at s=${sc.toFixed(0)}`,
              );
          }
        }
        lastAttempt = view.attempt;
        // longest stretch outside waiting / frozen
        const counting = view.phase !== "waiting" && view.phase !== "frozen" && view.phase !== "finished";
        if (counting && view.phase !== "easingOut") log.longest[step.id] = (log.longest[step.id] ?? 0) + DT;
      }
      // windows: a card was dismissed, a retry fade started, an item was refilled
      if (prevPhase === "frozen" && view.phase !== "frozen") {
        const t = session.currentTick;
        windows.push({ from: t, to: t + Math.round(1 / DT), what: `card ${step?.id}` });
        if (step?.aim && mode === "fast") {
          const c = { id: step.id, before: lastFrozenSpeed, after: -1, hp0: car.health, hp1: -1 };
          log.caps.push(c);
          pendingCaps.push({ c, tick: t });
        }
      }
      // (resetRefill: a Reset between steps can put the car in front of the previous step's pair of dummies, which then
      // stands across the road: no retry window there, the card and refill windows still apply)
      if (mode !== "resetRefill" && prevPhase !== "retrying" && view.phase === "retrying") {
        const t = session.currentTick;
        windows.push({ from: t, to: t + Math.round((TUTORIAL_TUNING.retryFadeS + 1) / DT), what: `retry ${step?.id}` });
      }
      if (view.phase === "frozen") lastFrozenSpeed = car.speedKmh;
      if (view.phase === "frozen" && step?.id === "brake") log.brakeCardKmh = car.speedKmh;
      {
        const ch = step?.give ? charges(step.give) : -1;
        if (step && step.id === prevChargeStep && prevCharges === 0 && ch > 0 && view.phase !== "frozen") {
          const t = session.currentTick;
          windows.push({ from: t, to: t + Math.round(1 / DT), what: `refill ${step.id}` });
          if (!log.refilled.includes(step.id)) log.refilled.push(step.id);
        }
        prevCharges = ch;
        prevChargeStep = step?.id ?? "";
      }
      for (const pc of pendingCaps) {
        if (pc.c.after < 0 && session.currentTick >= pc.tick + 2) pc.c.after = car.speedKmh;
        if (pc.c.hp1 < 0 && session.currentTick >= pc.tick + Math.round(1 / DT)) pc.c.hp1 = car.health;
      }
      for (let k = rrDue.length - 1; k >= 0; k--) {
        const dd = rrDue[k]!;
        if (session.currentTick < dd.at) continue;
        rrDue.splice(k, 1);
        const give = view.step?.give;
        if (!give) {
          log.refillSkips.push(`${dd.key}: the current step has no item`);
          continue;
        }
        const problem = freshProblem(give);
        log.refillChecks.push({ key: `${dd.key}->${view.step!.id}`, ok: problem === null, what: problem ?? "ok" });
      }
      for (let k = pendingResets.length - 1; k >= 0; k--) {
        const pr = pendingResets[k]!;
        if (session.currentTick < pr.tick) continue;
        pendingResets.splice(k, 1);
        log.resetChecks++;
        const n = track.nearest(car.position);
        let he = car.heading - n.heading;
        while (he > Math.PI) he -= 2 * Math.PI;
        while (he < -Math.PI) he += 2 * Math.PI;
        const s = lapDistance(n.progress, L);
        const bad: string[] = [];
        if (car.offRoad) bad.push("off road");
        if (Math.abs(n.lateral) > 5) bad.push(`${n.lateral.toFixed(1)} m off the centre`);
        if (Math.abs(he) > 0.8) bad.push(`heading ${he.toFixed(2)} rad`);
        if (pr.at !== null && s > zoneOf(pr.at) + 15) bad.push(`${(s - zoneOf(pr.at)).toFixed(0)} m past ${pr.at}`);
        if (bad.length > 0) log.resetProblems.push(`${pr.kind}:${pr.step}@${session.currentTick}: ${bad.join(", ")}`);
      }
      prevPhase = view.phase;
      if (view.phase !== "frozen") {
        acceptedFor = 0;
        confirmed = false;
      }
      // the card of the current step was dismissed on the previous iteration (the resetter's "right after the card")
      const prevCardEnded =
        windows.length > 0 &&
        windows[windows.length - 1]!.what === `card ${step?.id}` &&
        windows[windows.length - 1]!.from === session.currentTick;
      let input: Partial<InputState>;
      const lazyNow = !!step && !!opt.lazy?.includes(step.id);
      const noPlay = mode === "neverPress";
      const spamOn = ((i >> 2) & 1) === 1;
      if (view.phase === "frozen" && step?.gate) {
        // frozen: neutral until the card accepts, a short wait (the student reads), then the press (or confirm())
        input = {};
        if (mode === "masher" && !view.accepting) input = { useItem: spamOn, useSecondary: spamOn, useFront: spamOn };
        if (view.accepting) acceptedFor += DT;
        if (acceptedFor > 0.3) {
          // an `only` card (Flares / Smoke) has no Continue: every student presses the item button there
          const onlyCard = step.gate.kind === "press" && step.gate.only === true;
          const viaConfirm =
            step.gate.kind === "confirm" ||
            (!onlyCard && (step.aim || lazyNow || mode === "continueOnly" || mode === "neverPress"));
          if (viaConfirm) {
            if (!confirmed) {
              tut.confirm();
              confirmed = true;
            }
          } else {
            input = press(step.gate);
            hold = input;
            holdLeft = 0.45;
            if (step.gate.kind === "press" && step.gate.hold) gateHeldForever = input;
          }
        }
      } else {
        const chapter = step?.chapter ?? 1;
        const active = view.phase === "active" || view.phase === "easingIn";
        if (active) activeTicks++;
        else activeTicks = 0;
        let target = SPEED_BY_CHAPTER[chapter] ?? 80;
        if (opt.flatOut && step?.id === "brake" && !active) target = 250;
        if (active && step?.id === "repair") target = 45;
        if (active && step?.id === "ramPlate") target = 100; // the plate only hurts at speed
        if (mode === "fast" && step?.aim && !active) target = 130; // arrive at the aim card fast
        if (mode === "resetRefill" && view.phase === "waiting" && "abg".includes(rrQueue[0] ?? "-")) target = 40;
        if (active && step?.id === "crossing") {
          // the careful student stops 25 m before the rails while the train is warned, on the rails or just gone, and goes once the road is open
          const ev = d.worldEvents().find((e) => e.kind === "train");
          const toRails = zoneOf("crossOut") - 40 - sNow();
          if (
            mode !== "heedless" &&
            ev &&
            !(ev.phase === "clear" || (ev.phase === "idle" && ev.nextOpenS > 11)) &&
            toRails < 45 &&
            toRails > -5
          )
            target = 0;
          if (mode === "heedless") target = 70;
        }
        if (active && step?.id === "puddle") target = mode === "heedless" ? 125 : 70;
        if (active && step?.id === "jump") target = mode === "heedless" ? 25 : 90;
        const ap = autopilotInput(car, track, target);
        input = { ...ap };
        if (active && step?.id === "brake") {
          // brakes until the step is done
          input.throttle = 0;
          input.brake = 1;
        }
        if (opt.noBrake && step?.id === "brake") {
          input.throttle = 1;
          input.brake = 0;
        }
        // resetRefill: the step's own play (aim shots) waits until every Reset moment of the step was tried
        const play = active && !lazyNow && !noPlay && !(mode === "resetRefill" && rrQueue.length > 0);
        const pulse = session.currentTick % 20 < 3;
        // v24: the item buttons are locked until the card is dismissed; aim steps are then aimed and fired by the student
        if (play && step?.aim && (mode !== "continueOnly" || activeTicks > 60)) {
          // badAim, first attempt: turn about 40 degrees off the road, then fire into the grass
          if (mode === "badAim" && step.give && charges(step.give) < itemMeta(step.give).charges) badShot.add(step.id);
          const bad = mode === "badAim" && view.attempt === 1 && !badShot.has(step.id);
          let away = false;
          if (bad) {
            const L = track.length;
            const along = (track.nearest(car.position).progress * L) % L;
            const c0 = track.spotAt(along, 0).position;
            const c1 = track.spotAt((along + 10) % L, 0).position;
            let err = car.heading - Math.atan2(c1.x - c0.x, c1.z - c0.z);
            while (err > Math.PI) err -= 2 * Math.PI;
            while (err < -Math.PI) err += 2 * Math.PI;
            away = Math.abs(err) > 0.7;
            input.steer = away ? 0 : 0.8;
          }
          switch (step.id) {
            case "darts":
            case "chainShot":
            case "chainPair":
              if (bad) {
                if (away && pulse) input.useItem = true;
              } else if (
                nearestDummy(step.id === "darts" ? 18 : 12, step.id === "darts" ? 40 : 35, 5) !== null &&
                pulse
              )
                input.useItem = true;
              break;
            case "lookBack":
              if (bad) {
                if (away && pulse) input.useItem = true; // no Look back: the missile flies ahead at nothing
              } else {
                input.lookBack = true;
                if (nearestDummy(-60, -5, 12) !== null && pulse) input.useItem = true;
              }
              break;
            case "harpoon":
            case "anchor":
              if (bad) {
                if (away) input.useFront = true;
              } else input.useFront = true; // held while the harpoon tows / the anchor swings
              break;
          }
        }
        // the objective of a press-gate item step, used by a continue-only student about 1 s after the card
        if (
          mode === "continueOnly" &&
          play &&
          step?.give &&
          !step.aim &&
          step.gate?.kind === "press" &&
          !step.gate.only
        ) {
          const delay = 60;
          if (activeTicks > delay) {
            const g = press(step.gate);
            const hold = step.gate.hold === true;
            // tap-to-use items: a tap 1 s after the card, then one every 2/3 s (a held button is one press)
            if (hold || (activeTicks - delay - 1) % 40 < 3) Object.assign(input, g);
          }
        }
        // v23: the harpoon is broken by a drift: weave until the Rookie's harpoon lets go
        if (play && step?.id === "breakFree" && activeTicks >= (opt.breakFreeDelayS ?? 0) / DT) {
          input.drift = true;
          input.throttle = 1;
          input.brake = 0;
          // weave hard enough to slip (35 degrees) without spinning off: steer to one side until the car points 45 degrees off the
          // road direction, then to the other side
          const L = track.length;
          const along = (track.nearest(car.position).progress * L) % L;
          const c0 = track.spotAt(along, 0).position;
          const c1 = track.spotAt((along + 10) % L, 0).position;
          let err = car.heading - Math.atan2(c1.x - c0.x, c1.z - c0.z);
          while (err > Math.PI) err -= 2 * Math.PI;
          while (err < -Math.PI) err += 2 * Math.PI;
          if (driftDir * err > 0.8 && session.currentTick - lastFlip > 20) {
            driftDir = -driftDir;
            lastFlip = session.currentTick;
          }
          input.steer = driftDir;
        }
        if (active && !noPlay && step?.id === "drift") {
          input.drift = true;
          input.throttle = 1;
          input.brake = 0;
        }
        if (active && step?.id === "repair") {
          // steer for the kit beside the road
          const p = track.spotAt(kit.distance, kit.lateral ?? 0).position;
          const desired = Math.atan2(p.x - car.position.x, p.z - car.position.z);
          let err = desired - car.heading;
          while (err > Math.PI) err -= 2 * Math.PI;
          while (err < -Math.PI) err += 2 * Math.PI;
          const near = Math.hypot(p.x - car.position.x, p.z - car.position.z) < 70;
          if (near) input.steer = Math.max(-1, Math.min(1, err * 1.5));
        }
        if (holdLeft > 0) {
          if (!noPlay) Object.assign(input, hold);
          holdLeft -= DT;
        }
        if (gateHeldForever && active && !noPlay) Object.assign(input, gateHeldForever);
        if (!active && view.phase !== "waiting") gateHeldForever = null;
        if (noPlay) {
          input.useItem = false;
          input.useSecondary = false;
          input.useFront = false;
        }
        // ---- the fools
        if (mode === "masher" && !(step?.give && active)) {
          input.useItem = spamOn;
          input.useSecondary = spamOn;
          input.useFront = spamOn;
        }
        if (mode === "swerve" && step?.id === "rearGuard") {
          input.steer = Math.floor(session.currentTick / Math.round(0.5 / DT)) % 2 === 0 ? 0.6 : -0.6;
        }
        // the resetter presses Reset in every phase it can: between steps, right after the card, right after a use
        if (mode === "resetter" && step && step.at !== null && view.phase !== "retrying") {
          const press = (kind: string, set: Set<string>): void => {
            set.add(step.id);
            input.reset = true;
            log.events.push(`${kind}:${step.id}@${session.currentTick}`);
            pendingResets.push({ tick: session.currentTick + Math.round(1 / DT), step: step.id, kind, at: step.at });
          };
          waitingTicks = view.phase === "waiting" ? waitingTicks + 1 : 0;
          if (view.phase === "waiting" && !resetPre.has(step.id) && waitingTicks > 90 && zoneOf(step.at) - sNow() > 70)
            press("resetPre", resetPre);
          else if (prevCardEnded && step.objective && step.id !== "reset" && !resetCard.has(step.id))
            press("resetCard", resetCard);
          else if (
            step.give &&
            step.objective &&
            buttonOfItem(step.give) !== null &&
            active &&
            charges(step.give) < itemMeta(step.give).charges &&
            !resetPost.has(step.id)
          )
            press("resetAfter", resetPost);
        }
        if (mode === "resetRefill" && step?.give && step.at !== null && rrQueue.length > 0) {
          const tick = session.currentTick;
          const key = (m: string): string => `${step.id}/${m}`;
          const skip = (why: string): void => {
            log.refillSkips.push(`${key(rrQueue[0]!)}: ${why}`);
            rrQueue.shift();
            rrSub = null;
          };
          const meta = itemMeta(step.give);
          const fireOn = (inp: Partial<InputState>): void => {
            const b = buttonOfItem(step.give!);
            if (b === "primary") inp.useItem = true;
            else if (b === "secondary") inp.useSecondary = true;
            else if (b === "front") inp.useFront = true;
          };
          // a Reset press: the student lets go of every item button (a held Boost would burn the fresh fuel)
          const pressReset = (): void => {
            input.reset = true;
            input.useItem = false;
            input.useSecondary = false;
            input.useFront = false;
            gateHeldForever = null;
            holdLeft = 0;
          };
          const dist = zoneOf(step.at) - sNow();
          const waiting = view.phase === "waiting";
          if (rrSub?.kind === "g") {
            if (rrSub.stage === 1 && view.phase === "retrying") rrSub.stage = 2;
            else if (rrSub.stage === 2 && waiting) {
              pressReset(); // the second Reset right after the first one's fade
              rrDue.push({ at: tick + 90, key: key("g") });
              rrBusyUntil = tick + 95;
              rrQueue.shift();
              rrSub = null;
            }
          } else if (rrSub?.kind === "b") {
            const dt0 = tick - rrSub.t0;
            if (dt0 < 3) fireOn(input);
            else if (dt0 === 5) {
              const m = car.loadout[meta.slot];
              if (!m || m.charges < meta.charges) {
                pressReset(); // after firing the item (before the zone)
                rrDue.push({ at: tick + 90, key: key("b") });
                rrBusyUntil = tick + 95;
                rrQueue.shift();
                rrSub = null;
              } else skip("the fire press used nothing");
            }
          } else if (tick >= rrBusyUntil && view.phase !== "retrying") {
            const head = rrQueue[0]!;
            const pre = head === "a" || head === "b" || head === "g";
            if (pre && (!waiting || dist < 8)) skip("the zone came first");
            else if (head === "a") {
              pressReset();
              rrDue.push({ at: tick + 90, key: key("a") });
              rrBusyUntil = tick + 95;
              rrQueue.shift();
            } else if (head === "b") {
              if (charges(step.give) !== meta.charges) skip("item not mounted fresh before the zone");
              else if (buttonOfItem(step.give) === "front") {
                // a real Front shot would tow the car into the parked dummies / posts: the shot is only simulated (a charge spent)
                car.loadout[meta.slot]!.charges = Math.max(0, meta.charges - 1);
                if (car.loadout[meta.slot]!.charges === 0) car.loadout[meta.slot] = null;
                pressReset();
                rrDue.push({ at: tick + 90, key: key("b") });
                rrBusyUntil = tick + 95;
                rrQueue.shift();
              } else rrSub = { kind: "b", t0: tick, stage: 0 };
            } else if (head === "g") {
              pressReset();
              rrSub = { kind: "g", t0: tick, stage: 1 };
            } else if (head === "d") {
              if (prevCardEnded) {
                pressReset(); // the first tick after the card
                rrDue.push({ at: tick + 90, key: key("d") });
                rrBusyUntil = tick + 95;
                rrQueue.shift();
              }
            } else if (active && activeTicks > 10) {
              const m = car.loadout[meta.slot];
              if (head === "e" && m) m.charges = 1; // a part-used multi-charge item
              if (head === "f") car.loadout[meta.slot] = null; // fully spent (before the 1 s refill)
              pressReset();
              rrDue.push({ at: tick + 90, key: key(head) });
              rrBusyUntil = tick + 95;
              rrQueue.shift();
            }
          }
        }
        if (mode === "wreck" && step?.give && step.objective && buttonOfItem(step.give) !== null) {
          const used = active && charges(step.give) < itemMeta(step.give).charges;
          if (WRECK_STEPS.includes(step.id) && used && !wrecked.has(step.id)) {
            wrecked.add(step.id);
            d.setHealth(0);
            log.events.push(`wreck:${step.id}@${session.currentTick}`);
          }
        }
      }
      if (mode === "playground" && view.playground && log.pg.ticks < PLAYGROUND_RUN_S / DT) {
        const pg = log.pg;
        const t = pg.ticks++;
        const tick = session.currentTick;
        // what is mounted, which box items were picked up, which were fired (at a dummy in front)
        const slots = ["roof", "front", "rear"] as const;
        for (const sl of slots) {
          const m = car.loadout[sl];
          const prev = pgPrev[sl];
          if (m) {
            pg.mounted.add(m.id);
            if (!prev || prev.id !== m.id) pg.picks.push(m.id);
          }
          if (prev && (!m || m.id !== prev.id || m.charges < prev.charges) && pgAimedAt > tick - 12)
            pg.fired.add(prev.id);
          pgPrev[sl] = m ? { id: m.id, charges: m.charges } : null;
        }
        if (view.phase === "frozen" || view.notice !== null)
          pg.violations.push(`${view.phase}/${view.notice?.kind}@${tick}`);
        if (t > 300) {
          const rk = session.racers[1]!.position;
          pg.rookieMaxM = Math.max(pg.rookieMaxM, Math.hypot(rk.x - car.position.x, rk.z - car.position.z));
        }
        const heading = (tx: number, tz: number): number => {
          let e = Math.atan2(tx - car.position.x, tz - car.position.z) - car.heading;
          while (e > Math.PI) e -= 2 * Math.PI;
          while (e < -Math.PI) e += 2 * Math.PI;
          return e;
        };
        // target: a dummy in front when armed, else the nearest box ahead, else the figure of 8
        let tx = 0;
        let tz = 0;
        let have = false;
        let aimed = false;
        const armed = car.loadout.roof !== null || car.loadout.front !== null || car.loadout.rear !== null;
        if (armed)
          for (const sp of dummies) {
            const dd = Math.hypot(sp.position.x - car.position.x, sp.position.z - car.position.z);
            if (dd < 75 && dd > 8 && Math.abs(heading(sp.position.x, sp.position.z)) < 1.0) {
              tx = sp.position.x;
              tz = sp.position.z;
              have = true;
              aimed = dd > 14 && dd < 50 && Math.abs(heading(tx, tz)) < 0.2;
              break;
            }
          }
        if (!have) {
          let best = 1e9;
          for (const b of session.pickupBoxList) {
            if (!b.active) continue;
            const dd = Math.hypot(b.position.x - car.position.x, b.position.z - car.position.z);
            if (dd < best && dd < 70 && Math.abs(heading(b.position.x, b.position.z)) < 1.2) {
              best = dd;
              tx = b.position.x;
              tz = b.position.z;
              have = true;
            }
          }
        }
        if (!have) {
          const th = t * DT * 0.4 + 0.6;
          const w = track.spotAt(zoneOf("playground") + 20 + 140 + 110 * Math.sin(2 * th), 62 * Math.sin(th)).position;
          tx = w.x;
          tz = w.z;
        }
        const err = heading(tx, tz);
        input = {
          steer: Math.max(-1, Math.min(1, err * 1.5)),
          throttle: car.speedKmh < 45 ? 1 : 0,
          brake: car.speedKmh > 55 ? 0.6 : 0,
        };
        if (aimed) pgAimedAt = tick;
        if (aimed && t % 20 < 3) {
          input.useItem = true;
          input.useFront = true;
          input.useSecondary = true;
        }
        // a Reset half way: back at the playground zone on the road
        if (t === 1800) {
          input.reset = true;
          pgResetAt = tick + 90;
        }
        if (pgResetAt > 0 && tick >= pgResetAt) {
          pgResetAt = 0;
          const n = track.nearest(car.position);
          const s = lapDistance(n.progress, L);
          const z0 = zoneOf("playground");
          pg.resetCheck =
            Math.abs(s - z0) < 40 && Math.abs(n.lateral) < 5 && !car.offRoad
              ? "ok"
              : `s ${s.toFixed(0)} vs ${z0.toFixed(0)}, lateral ${n.lateral.toFixed(1)}, offRoad ${car.offRoad}`;
        }
      }
      d.setInput({ ...NEUTRAL_INPUT, ...input });
      const tick0 = session.currentTick;
      d.advance(DT);
      if (session.currentTick === tick0) log.frozenSteps++;

      const ov = view.objective;
      if (ov && view.step?.objective && (view.phase === "active" || view.phase === "easingIn")) {
        const sid = view.step.id;
        const text = objectiveText(view.step, ov, view.playground);
        const e = (log.strip[sid] ??= {
          first: ov.fraction,
          max: ov.fraction,
          good: false,
          warn: false,
          done: "",
          firstText: text,
          lastText: text,
        });
        e.max = Math.max(e.max, ov.fraction);
        e.good ||= ov.tone === "good";
        e.warn ||= ov.tone === "warn";
        e.lastText = text;
      }
      if (view.notice?.kind === "done" && view.notice.step?.objective) {
        const e = log.strip[view.notice.stepId];
        if (e && e.done === "") e.done = doneObjectiveText(view.notice.step, view.playground);
      }
      if (view.completed.length > seenCompleted) {
        for (let k = seenCompleted; k < view.completed.length; k++)
          log.completed.push(`${view.completed[k]}@${session.currentTick}`);
        seenCompleted = view.completed.length;
      }
      const n = view.notice;
      if (n && n.kind !== "done") {
        const key = `${n.kind}:${n.stepId}`;
        if (key !== lastNoticeKey || n.age < DT * 2) {
          if (key !== lastNoticeKey) log.notices.push(`${key}@${session.currentTick}`);
          lastNoticeKey = key;
        }
      } else if (!n) lastNoticeKey = "";
      if (opt.stopAtStep && view.stepIndex > TUTORIAL_STEPS.findIndex((s) => s.id === opt.stopAtStep)) break;
    }
    for (const c of crashTicks)
      for (const w of windows)
        // (a refill moves nothing: a bump into a parked car just after one is the student's driving; a card or a retry stays to blame)
        if (c >= w.from && c <= w.to && !(w.what.startsWith("refill") && bumpTicks.has(c)))
          log.crashes.push(`crash@${c} ${c - w.from} ticks after ${w.what}@${w.from}`);
    log.finished = view.finished;
    log.ticks = session.currentTick;
    const p = car.position;
    log.end = `${Math.round(p.x * 100)},${Math.round(p.z * 100)},${Math.round(car.speedKmh * 10)},${Math.round(car.health * 100)}`;
    return log;
  } finally {
    session.dispose();
  }
}

/** Runs the tutorial scenarios whose names match `filter`. */
export async function runTutorialScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  if (!getMap(TUTORIAL_MAP_ID)) return results;
  const run = async (name: string, fn: (r: Rec) => Promise<void>): Promise<void> => {
    if (!want(name)) return;
    const rec = new Rec();
    let error: string | undefined;
    try {
      await fn(rec);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    results.push({ name, ok: !error && rec.checks.every((c) => c.ok), checks: rec.checks, error });
  };
  const ids = (l: RunLog): string[] => l.completed.map((c) => c.split("@")[0]!);
  /** In every scenario: the tutorial itself never costs the player health (a card dismissed, a retry teleport, a refill). */
  const noCrash = (r: Rec, log: RunLog): void =>
    r.ok(
      "no crash damage within 1 s of a dismissed card, a retry teleport or a refill",
      log.crashes.length === 0,
      log.crashes.slice(0, 4).join(" | ") || "none",
      "none",
    );

  /** The parked cars are pooled: 2 racers + 10 parked cars, and at every card the parked cars ahead stand on their spots. */
  const poolCheck = (r: Rec, log: RunLog, minCards = 1): void => {
    r.ok("a tutorial session has 2 racers + 10 parked cars", log.pool.cars === 12, String(log.pool.cars), "12");
    r.ok(
      "the spots ahead of the player had their cars at every card",
      log.pool.cards >= minCards && log.pool.problems.length === 0,
      `${log.pool.cards} cards: ${log.pool.problems.slice(0, 3).join(" | ") || "ok"}`,
    );
  };

  let full: RunLog | null = null;
  await run("tutorial:studentFinishes", async (r) => {
    const log = (full = await play(ctx));
    if (verbose)
      console.log(
        `tutorial student: ${log.completed.join(" ")} | ${log.notices.join(" ")} | ${log.ticks} ticks, ${log.frozenSteps} frozen steps`,
      );
    r.ok("the tutorial reaches finished", log.finished, String(log.finished));
    r.ok("within a sane sim time", log.ticks * DT < LIMIT_S, `${(log.ticks * DT).toFixed(0)} s`, `< ${LIMIT_S} s`);
    const done = new Set(ids(log));
    for (const id of ["throttle", "steer", "brake", "drift", "seeker", "hornet", "skyhammer", "skyDefence", "finish"])
      r.ok(`step "${id}" completed`, done.has(id), String(done.has(id)));
    // the student is good enough to complete every step (objectives met, none passed anyway)
    const missing = TUTORIAL_STEPS.filter((s) => !done.has(s.id)).map((s) => s.id);
    r.ok("every step completed (none passed anyway)", missing.length === 0, missing.join(",") || "none", "none");
    r.ok("no retries or pass-anyway notices", log.notices.length === 0, log.notices.join(" ") || "none", "none");
    r.ok("the student froze at the cards", log.frozenSteps > 20, String(log.frozenSteps));
    poolCheck(r, log, 20);
    noCrash(r, log);
    // the objective strip: every objective ends on its finished value with a tick, and the live measures move
    const LIVE = new Set([
      "speedAtLeast",
      "stayOnRoad",
      "speedBelowAt",
      "slowDown",
      "reach",
      "driftSeconds",
      "harpoonTow",
      "anchorSwing",
      "boostSeconds",
    ]);
    for (const st of TUTORIAL_STEPS) {
      if (!st.objective || st.id === "finish" || !done.has(st.id)) continue;
      const e = log.strip[st.id];
      if (!e) {
        r.ok(`strip ${st.id}: seen`, false, "never shown");
        continue;
      }
      r.ok(
        `strip ${st.id}: finished text without an unfinished count`,
        e.done !== "" && !/(^|\D)0\/\d/.test(e.done),
        e.done || "empty",
      );
      const spec = st.objective.spec;
      if (!LIVE.has(spec.type)) continue;
      const moved = spec.type === "speedBelowAt" ? e.good || e.max - e.first >= 0.2 : e.max - e.first >= 0.2;
      r.ok(
        `strip ${st.id}: the bar moves before completion`,
        moved,
        `${e.first.toFixed(2)} -> ${e.max.toFixed(2)}${e.good ? " good" : ""} | ${e.firstText} | ${e.lastText}`,
      );
    }
    if (verbose)
      for (const [id, e] of Object.entries(log.strip))
        console.log(
          `  strip ${id}: ${e.first.toFixed(2)} -> ${e.max.toFixed(2)} | ${e.firstText} | ${e.lastText} | ${e.done}`,
        );
  });
  await run("tutorial:flatOutBrake", async (r) => {
    const log = await play(ctx, { flatOut: true, stopAtStep: "brake" });
    r.ok("arrives at the brake card fast", log.brakeCardKmh >= 150, log.brakeCardKmh.toFixed(0), ">= 150");
    r.ok(
      "the brake step passes on the first attempt",
      ids(log).includes("brake") && (log.attempts["brake"] ?? 0) === 1,
      `${ids(log).includes("brake")} attempts ${log.attempts["brake"] ?? 0}`,
    );
    r.ok("no retry notice", !log.notices.some((n) => n.includes(":brake@")), log.notices.join(" ") || "none");
  });
  await run("tutorial:noBrakeRetries", async (r) => {
    const log = await play(ctx, { noBrake: true, stopAtStep: "brake" });
    const brakeNotices = log.notices.filter((n) => n.includes(":brake@"));
    r.ok(
      "one retry, then passes anyway",
      brakeNotices.length === 2 && brakeNotices[0]!.startsWith("retry:") && brakeNotices[1]!.startsWith("passAnyway:"),
      brakeNotices.join(" "),
    );
    r.ok("the step is not in completed", !ids(log).includes("brake"), ids(log).join(","));
    r.ok(
      "the earlier steps were completed",
      ids(log).includes("throttle") && ids(log).includes("steer"),
      ids(log).join(","),
    );
  });
  await run("tutorial:deterministic", async (r) => {
    const a = full ?? (await play(ctx));
    const b = await play(ctx);
    r.equal("identical completion ticks", b.completed.join(" "), a.completed.join(" "));
    r.equal("identical notices", b.notices.join(" "), a.notices.join(" "));
    r.equal("identical final car state", b.end, a.end);
    r.equal("identical tick count", b.ticks, a.ticks);
  });
  await run("tutorial:lazyStudent", async (r) => {
    // v24: a student who confirms the v23 cards and then does nothing (never aims, never fires, never drifts). An aim step
    // is a restart that costs no failure the first time the car passes its deadline unused, then counts: after its allowed
    // attempts every step passes anyway (never completed), the Rookie steps after UNUSED_FAIL_S of no use.
    // (Smoke is in the list too: its card has no Continue, so even this student presses the item button there)
    const lazy = ["chainShot", "chainPair", "harpoon", "breakFree", "anchor", "smoke"];
    const stuck = lazy.filter((id) => id !== "smoke");
    const log = await play(ctx, { lazy, stopAtStep: "smokeLookBack" });
    if (verbose) console.log(`tutorial lazy: ${log.completed.join(" ")} | ${log.notices.join(" ")}`);
    const done = new Set(ids(log));
    for (const id of stuck) r.ok(`step "${id}" is not completed`, !done.has(id), String(done.has(id)), "false");
    r.ok(
      "smoke: completed at its only-card press",
      done.has("smoke") && !log.notices.some((x) => x.includes(":smoke@")),
    );
    for (const id of stuck) {
      const n = log.notices.filter((x) => x.includes(`:${id}@`));
      r.ok(
        `${id}: restarted, then passes anyway`,
        n.length >= 1 && n[n.length - 1]!.startsWith("passAnyway:"),
        n.join(" ") || "none",
      );
    }
    r.ok("the run got past the smoke hint", ids(log).includes("smokeLookBack"), ids(log).join(","));
    noCrash(r, log);
  });
  await run("tutorial:newItemsRun", async (r) => {
    // the "New items" card: the short run (Chain shot, the Skyhammer, the front chapter, the Rookie, Smoke), nothing else, then finished
    const log = await play(ctx, { tutorialRun: "newItems" });
    if (verbose) console.log(`tutorial new items run: ${log.completed.join(" ")} | ${log.notices.join(" ")}`);
    r.ok("the tutorial reaches finished", log.finished, String(log.finished));
    const want = tutorialStepsFor("newItems", 0).map((s) => s.id);
    r.equal("completed exactly the new-items steps", ids(log).join(","), want.join(","));
    r.ok("it starts at the chain shot", ids(log)[0] === "chainShot", ids(log)[0] ?? "");
    r.ok(
      "no older step ran (no hazards, no gatling, no survival)",
      !ids(log).some((id) => !want.includes(id)),
      ids(log).join(","),
    );
    r.ok("no retries or pass-anyway notices", log.notices.length === 0, log.notices.join(" ") || "none", "none");
    noCrash(r, log);
  });
  await run("tutorial:newItemsRunSeen2", async (r) => {
    // a player who saw version 2 gets the Skyhammer and World hazards steps (plus the run's playground and finish)
    const log = await play(ctx, { tutorialRun: "newItems", tutorialSince: 2 });
    if (verbose) console.log(`tutorial new items run (seen 2): ${log.completed.join(" ")} | ${log.notices.join(" ")}`);
    r.ok("the tutorial reaches finished", log.finished, String(log.finished));
    r.equal(
      "completed exactly the Skyhammer and World hazards steps and the framing",
      ids(log).join(","),
      "skyhammer,skyDefence,crossing,puddle,jump,rockfall,playground,finish",
    );
    r.ok(
      "the Skyhammer step hit the Rookie (no pass-anyway)",
      log.notices.length === 0,
      log.notices.join(" ") || "none",
      "none",
    );
    poolCheck(r, log);
    noCrash(r, log);
  });
  // ---- v24 fool-proofing: each student must still finish every objective step, with no pass-anyway notice
  const fool = async (
    r: Rec,
    mode: Mode,
    extra: (log: RunLog) => void = () => undefined,
    opt: Options = {},
  ): Promise<RunLog> => {
    const log = await play(ctx, { ...opt, mode });
    if (verbose)
      console.log(`tutorial ${mode}: ${log.completed.join(" ")} | ${log.notices.join(" ")} | ${log.events.join(" ")}`);
    r.ok("the tutorial reaches finished", log.finished, String(log.finished));
    const done = new Set(ids(log));
    const missing = TUTORIAL_STEPS.filter((s) => !done.has(s.id)).map((s) => s.id);
    r.ok("every step completed", missing.length === 0, missing.join(",") || "none", "none");
    const pass = log.notices.filter((n) => n.startsWith("passAnyway:"));
    r.ok("no pass-anyway notice", pass.length === 0, pass.join(" ") || "none", "none");
    r.ok("the item invariant was checked", log.invariantChecks > 15, String(log.invariantChecks), "> 15");
    r.ok(
      "every card of a give step found the item mounted with full charges",
      log.invariant.length === 0,
      log.invariant.join(" | ") || "none",
      "none",
    );
    noCrash(r, log);
    extra(log);
    return log;
  };
  await run("tutorial:buttonMasher", async (r) => {
    await fool(r, "masher");
  });
  await run("tutorial:resetter", async (r) => {
    // Reset between steps, right after each card and right after each use, on every chapter (the Rookie steps too). After
    // each one, 1 s later: on the road, near the centre, along it, at or behind the step's zone. The run must still complete.
    await fool(r, "resetter", (log) => {
      const count = (k: string): number => log.events.filter((e) => e.startsWith(`${k}:`)).length;
      r.ok("resets between steps (at least 20)", count("resetPre") >= 20, String(count("resetPre")), ">= 20");
      r.ok("resets right after a card (at least 20)", count("resetCard") >= 20, String(count("resetCard")), ">= 20");
      r.ok("resets right after a use (at least 12)", count("resetAfter") >= 12, String(count("resetAfter")), ">= 12");
      const chapters = new Set(
        log.events
          .filter((e) => e.startsWith("reset"))
          .map((e) => TUTORIAL_STEPS.find((st) => st.id === e.split(":")[1]!.split("@")[0])?.chapter),
      );
      r.ok(
        "resets in every chapter",
        [1, 2, 3, 4, 5, 6].every((c) => chapters.has(c as 1)),
        [...chapters].join(","),
      );
      r.ok(
        "resets at the Rookie steps (oil, spikes, mine, barrier, flares, smoke, rearGuard)",
        ["oil", "spikes", "mine", "barrier", "flares", "smoke", "rearGuard"].every((id) =>
          log.events.some((e) => e.startsWith("reset") && e.split(":")[1]!.startsWith(`${id}@`)),
        ),
        log.events.join(" "),
      );
      r.ok(
        "every reset was checked",
        log.resetChecks >= count("resetPre") + count("resetCard") - 2,
        String(log.resetChecks),
      );
      r.ok(
        "after every reset: on the road, near the centre, along it, not past the step's zone",
        log.resetProblems.length === 0,
        log.resetProblems.slice(0, 5).join(" | ") || "none",
        "none",
      );
      for (const e of log.events.filter((x) => x.startsWith("resetAfter:"))) {
        const id = e.split(":")[1]!.split("@")[0]!;
        const at = Number(e.split("@")[1]);
        const doneAt = Number(log.completed.find((c) => c.startsWith(`${id}@`))?.split("@")[1] ?? Infinity);
        // the reset restarted the step (attempt 2), unless the item's effect finished it the very same moment
        r.ok(
          `${id}: restarted by the reset (or finished within 5 ticks of it)`,
          (log.attempts[id] ?? 0) >= 2 || doneAt - at <= 5,
          `attempts ${log.attempts[id] ?? 0}, reset @${at}, done @${doneAt}`,
        );
      }
    });
  });
  await run("tutorial:continueOnly", async (r) => {
    await fool(r, "continueOnly");
  });
  await run("tutorial:badAim", async (r) => {
    // the first shot of every aim step goes into the grass; the item then comes back (a refill 1 s later, the same attempt, no
    // teleport) and the second shot hits; or, when the student drove too far off, the deadline restarts the step. Either way the
    // step completes with its item back.
    await fool(r, "badAim", (log) => {
      for (const id of ["darts", "chainShot", "chainPair", "harpoon", "anchor", "lookBack"])
        r.ok(`${id}: completed after the wasted shot`, ids(log).includes(id), ids(log).join(","));
      const back = ["darts", "chainShot", "chainPair", "harpoon", "anchor", "lookBack"].filter((id) =>
        log.refilled.includes(id),
      );
      r.ok("the item came back in at least 4 of the 6 aim steps", back.length >= 4, back.join(",") || "none", ">= 4");
      if (verbose)
        console.log(`tutorial badAim: refilled ${log.refilled.join(",")}, attempts ${JSON.stringify(log.attempts)}`);
    });
  });
  await run("tutorial:rearGuardSwerve", async (r) => {
    await fool(r, "swerve", (log) => {
      const hits = log.guardHits;
      r.ok("the shield was hit at least once", hits.length >= 1, hits.join(",") || "none", ">= 1");
      r.ok("rearGuard completed as done", ids(log).includes("rearGuard"), ids(log).join(","));
      if (verbose) console.log(`tutorial swerve: rear hits ${hits.join(",")}, attempts ${log.attempts["rearGuard"]}`);
    });
  });
  await run("tutorial:wreckMidStep", async (r) => {
    await fool(r, "wreck", (log) => {
      r.ok(
        "wrecked in every one of the steps",
        log.events.filter((e) => e.startsWith("wreck:")).length === WRECK_STEPS.length,
        log.events.join(" "),
      );
      // a step whose objective the item finishes before the wreck is over (a missile already in flight, a drop the Rookie
      // drives into) is simply done; the others restart after the respawn
      let restarted = 0;
      for (const id of WRECK_STEPS) {
        const at = Number(log.events.find((e) => e.startsWith(`wreck:${id}@`))?.split("@")[1]);
        const doneAt = Number(log.completed.find((c) => c.startsWith(`${id}@`))?.split("@")[1] ?? Infinity);
        const again = (log.attempts[id] ?? 0) >= 2;
        if (again) restarted++;
        r.ok(
          `${id}: restarted after the wreck, or done before the respawn`,
          again || doneAt - at < 150,
          `attempts ${log.attempts[id] ?? 0}, wreck @${at}, done @${doneAt}`,
        );
      }
      r.ok("at least three of them restarted", restarted >= 3, String(restarted), ">= 3");
    });
  });
  await run("tutorial:continueNoDamage", async (r) => {
    // arrives at every aim card at 120+ km/h and Continues: the speed is cut (not a crash), the health is unchanged 1 s later
    const log = await play(ctx, { mode: "fast", stopAtStep: "anchor" });
    if (verbose) console.log(`tutorial continueNoDamage: ${JSON.stringify(log.caps)} | ${log.events.join(" ")}`);
    const want = ["darts", "lookBack", "chainShot", "chainPair", "harpoon", "anchor"];
    r.ok(
      "every aim card was reached",
      want.every((id) => log.caps.some((c) => c.id === id)),
      log.caps.map((c) => c.id).join(","),
    );
    r.ok(
      "at least four cards were reached at 105 km/h or more",
      log.caps.filter((c) => c.before >= 105).length >= 4,
      log.caps.map((c) => `${c.id} ${c.before.toFixed(0)}`).join(", "),
      ">= 4",
    );
    for (const c of log.caps) {
      // a card reached below the cap speed has nothing to cut
      if (c.before >= 100)
        r.ok(`${c.id}: the speed was cut on Continue`, c.after >= 0 && c.after <= 92, c.after.toFixed(0), "<= 92");
      r.ok(`${c.id}: health unchanged 1 s later`, c.hp1 >= c.hp0 - 1e-6, `${c.hp0.toFixed(1)} -> ${c.hp1.toFixed(1)}`);
    }
    noCrash(r, log);
  });
  await run("tutorial:breakFreeSlow", async (r) => {
    // the player drives straight for 6 s after the card: the Rookie's harpoon reels in and ends (not the player's doing) more
    // than once in that time. None of that is a failure: the Rookie harpoons again, and the first drift after it completes
    // the step on its first attempt.
    const log = await play(ctx, { stopAtStep: "anchor", breakFreeDelayS: 6 });
    if (verbose)
      console.log(`tutorial breakFreeSlow: ${log.notices.join(" ")} | attempts ${JSON.stringify(log.attempts)}`);
    r.ok(
      "breakFree completed",
      log.completed.some((c) => c.startsWith("breakFree@")),
      log.completed.join(","),
    );
    r.ok("breakFree: on the first attempt", log.attempts["breakFree"] === 1, String(log.attempts["breakFree"]), "1");
    r.ok(
      "breakFree: no retry or pass-anyway notice",
      !log.notices.some((n) => n.includes(":breakFree@")),
      log.notices.join(" "),
    );
    r.ok(
      "breakFree: it ran for at least the 6 s wait",
      (log.longest["breakFree"] ?? 0) >= 6,
      String(log.longest["breakFree"]),
    );
  });
  const HAZARD_STEPS = ["crossing", "puddle", "jump", "rockfall"];
  await run("tutorial:hazardsCareful", async (r) => {
    // v31: a student who waits for the train and slows for the puddle completes the four hazard steps on the first attempt, no notice
    const log = await play(ctx, { stopAtStep: "playground" });
    if (verbose)
      console.log(`tutorial hazardsCareful: ${log.notices.join(" ")} | attempts ${JSON.stringify(log.attempts)}`);
    for (const id of HAZARD_STEPS) {
      r.ok(`${id}: completed`, ids(log).includes(id), ids(log).join(","));
      r.ok(`${id}: first attempt`, (log.attempts[id] ?? 0) <= 1, String(log.attempts[id] ?? 0), "<= 1");
    }
    r.ok(
      "no retry or pass-anyway notice on a hazard step",
      !log.notices.some((n) => HAZARD_STEPS.some((id) => n.includes(`:${id}@`))),
      log.notices.join(" ") || "none",
      "none",
    );
    noCrash(r, log);
  });
  await run("tutorial:hazardsHeedless", async (r) => {
    // v31: a student who never waits for the train, never slows for the puddle, brakes in front of the gap and drives into the
    // rocks is wrecked or fails the objective: each hazard step restarts at its checkpoint, and after its allowed attempts passes
    // anyway. The tutorial still finishes, and the hazard steps are the only ones with notices.
    const log = await play(ctx, { mode: "heedless" });
    if (verbose)
      console.log(`tutorial hazardsHeedless: ${log.notices.join(" ")} | attempts ${JSON.stringify(log.attempts)}`);
    r.ok("the tutorial reaches finished", log.finished, String(log.finished));
    const other = log.notices.filter((n) => !HAZARD_STEPS.some((id) => n.includes(`:${id}@`)));
    r.ok("no notice outside the hazard steps", other.length === 0, other.join(" ") || "none", "none");
    r.ok(
      "at least one hazard step was restarted",
      HAZARD_STEPS.some((id) => (log.attempts[id] ?? 0) >= 2),
      JSON.stringify(log.attempts),
    );
    r.ok("the run got past the last hazard step", ids(log).includes("playground"), ids(log).join(","));
  });
  await run("tutorial:resetRefill", async (r) => {
    // v24 round 3: at every moment of every `give` step (before the zone with the box item not yet picked up, before the zone
    // after firing it, twice in a row, right after the card, part used, fully spent) a Reset must leave the step's item mounted
    // fresh 1.5 s later; the step must still be completable. (The card's ease-out is not reachable headless: a unit case.)
    await fool(
      r,
      "resetRefill",
      (log) => {
        const bad = log.refillChecks.filter((c) => !c.ok);
        if (verbose)
          console.log(
            `tutorial resetRefill: ${log.refillChecks.length} checks, ${bad.length} failed, ${log.refillSkips.length} skipped\n  FAILED: ${bad.map((c) => `${c.key} (${c.what})`).join(" | ")}\n  SKIPPED: ${log.refillSkips.join(" | ")}`,
          );
        const count = (m: string): number =>
          log.refillChecks.filter((c) => c.key.split("->")[0]!.endsWith(`/${m}`)).length;
        for (const [m, min] of [
          ["a", 15],
          ["b", 12],
          ["g", 15],
          ["d", 15],
          ["e", 3],
          ["f", 10],
        ] as const)
          r.ok(`moment ${m} was exercised on at least ${min} steps`, count(m) >= min, String(count(m)), `>= ${min}`);
        r.ok(
          "after every Reset the step's item is mounted fresh 1.5 s later",
          bad.length === 0,
          bad
            .slice(0, 12)
            .map((c) => `${c.key}: ${c.what}`)
            .join(" | ") || "none",
          "none",
        );
      },
      { limitS: RESET_REFILL_LIMIT_S },
    );
  });
  await run("tutorial:playground", async (r) => {
    // playground mode: a figure of 8 over the area for 60 s, picking up boxes and firing at the parked cars
    await fool(
      r,
      "playground",
      (log) => {
        const pg = log.pg;
        if (verbose)
          console.log(
            `tutorial playground: picks ${pg.picks.join(",")} | fired ${[...pg.fired].join(",")} | hits ${pg.hits} | reset ${pg.resetCheck} | rookie max ${pg.rookieMaxM.toFixed(0)} m | violations ${pg.violations.join(" ")}`,
          );
        r.ok("60 s of playground mode were driven", pg.ticks >= (PLAYGROUND_RUN_S / DT) * 0.99, String(pg.ticks));
        r.ok(
          "at least 8 different items were mounted",
          pg.mounted.size >= 8,
          `${pg.mounted.size}: ${[...pg.mounted].join(",")}`,
          ">= 8",
        );
        const rep = pg.picks.findIndex((id, i) => i > 0 && id === pg.picks[i - 1]);
        r.ok("never the same item twice in a row from consecutive boxes", rep < 0, pg.picks.join(","));
        r.ok(
          "at least 5 different items were fired at the dummies",
          pg.fired.size >= 5,
          [...pg.fired].join(","),
          ">= 5",
        );
        r.ok("at least one hit on a dummy", pg.hits >= 1, String(pg.hits), ">= 1");
        // v26: a Skyhammer from a box launches (its charge is used: a press with no target keeps it); the Rookie is its target
        r.ok("the Skyhammer was launched from a playground box", pg.fired.has("skyhammer"), [...pg.fired].join(","));
        r.equal("Reset puts the car at the playground zone on the road", pg.resetCheck, "ok");
        r.ok(
          "no card and no notice in playground mode",
          pg.violations.length === 0,
          pg.violations.slice(0, 4).join(" ") || "none",
          "none",
        );
        r.ok("the Rookie stays within 80 m", pg.rookieMaxM <= 80, `${pg.rookieMaxM.toFixed(0)} m`, "<= 80 m");
      },
      { limitS: LIMIT_S + PLAYGROUND_RUN_S },
    );
  });
  await run("tutorial:neverPresses", async (r) => {
    // confirms every card, never uses any item, never drifts: it must still reach the end (pass-anyway notices are expected)
    const log = await play(ctx, { mode: "neverPress", limitS: NEVER_PRESSES_LIMIT_S });
    if (verbose)
      console.log(
        `tutorial neverPresses: ${log.completed.length} done | ${log.notices.join(" ")} | ${(log.ticks * DT).toFixed(0)} s`,
      );
    if (verbose)
      console.log(
        `tutorial neverPresses time per step: ${Object.entries(log.longest)
          .map(([k, v]) => `${k}=${v.toFixed(0)}`)
          .join(" ")}`,
      );
    r.ok("the tutorial reaches finished", log.finished, String(log.finished));
    // v26: the Skyhammer step is never used here: it passes anyway (the v24 rule), the defender card is only confirmed
    r.ok(
      "the Skyhammer step passes anyway",
      log.notices.some((n) => n.startsWith("passAnyway:skyhammer@")),
      log.notices.filter((n) => n.includes("skyhammer")).join(" ") || "none",
    );
    r.ok("the defender card is completed", ids(log).includes("skyDefence"), ids(log).join(","));
    r.ok(
      "within the sim time limit",
      log.ticks * DT < NEVER_PRESSES_LIMIT_S,
      `${(log.ticks * DT).toFixed(0)} s`,
      `< ${NEVER_PRESSES_LIMIT_S} s`,
    );
    const worst = Object.entries(log.longest).sort((a, b) => b[1] - a[1])[0] ?? ["none", 0];
    r.ok(
      "no step runs longer than 60 s (outside its cards and the drive to it)",
      worst[1] <= 60,
      `${worst[0]} ${worst[1].toFixed(1)} s`,
      "<= 60 s",
    );
    r.ok(
      "it does not spin on a restart loop",
      Object.values(log.attempts).every((a) => a <= 6),
      JSON.stringify(log.attempts),
    );
    noCrash(r, log);
  });
  return results;
}
