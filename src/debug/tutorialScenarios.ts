// Tutorial scenarios ("tutorial: ..." in npm run sim): a headless session on the Training Grounds with `tutorial: true`
// (racers [local player, Rookie]), played by a scripted "student": the autopilot along the road, pressing each card's gate
// after a short delay, holding drift + steer in the sweeper, firing as the cards ask, steering to the repair kit. Headless
// freezes are immediate and deterministic: a frozen advance step runs no sim tick (only the director's input sample).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { lapDistance } from "../tutorial/zones";
import { TUTORIAL_MAP_ID, getMap } from "../maps";
import { autopilotInput } from "../race/Autopilot";
import { RaceSession } from "../race/RaceSession";
import { TUTORIAL_STEPS, TUTORIAL_TUNING, buttonOfItem, tutorialStepsFor } from "../tutorial/script";
import type { TutorialRun } from "../tutorial/script";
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
  "tutorial:deterministic",
  "tutorial:lazyStudent",
  "tutorial:newItemsRun",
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
];

const DT = TUNING.sim.fixedDt;
/** Sim-time limit of a full run (seconds): a 3.5 km lap with every freeze is far below it. */
const LIMIT_S = 800;
/** A student who never presses waits out ~40 s at each of the ~20 item steps (3 attempts each): the whole run is about 1100 s. */
const NEVER_PRESSES_LIMIT_S = 1600;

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
  | "fast";

interface Options {
  mode?: Mode;
  /** Sim-time limit of the run, seconds (default LIMIT_S). */
  limitS?: number;
  /** The student never brakes for the hairpin. */
  noBrake?: boolean;
  /** Stop once the tutorial's current step index reaches this (default: run to the end). */
  stopAtStep?: string;
  /** Steps the student does nothing for: no press at the gate (confirm instead), no extra input (the v23 steps). */
  lazy?: readonly string[];
  /** Begin the tutorial at this chapter (the "New items" entry). */
  tutorialRun?: TutorialRun;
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

const SPEED_BY_CHAPTER: Record<number, number> = { 1: 80, 2: 80, 3: 65, 4: 60, 5: 90, 6: 70 };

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
    };
    // crash damage the player takes (any cause that is a crash event), by tick
    const crashTicks: number[] = [];
    session.onDamageEvent = (target, e) => {
      if (target === 0 && e.kind === "crash" && e.lost > 0) {
        crashTicks.push(session.currentTick);
        log.events.push(`crash:${view.step?.id ?? "-"}/${view.phase}@${session.currentTick}:${e.lost.toFixed(0)}hp`);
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

    for (let i = 0; i < ((opt.limitS ?? LIMIT_S) / DT) * 1.5 && !view.finished; i++) {
      const step = view.step;
      if (step && step.id !== lastStep) {
        lastStep = step.id;
        gateHeldForever = null;
        confirmed = false;
        acceptedFor = 0;
        activeTicks = 0;
        lastAttempt = 0;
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
      if (prevPhase !== "retrying" && view.phase === "retrying") {
        const t = session.currentTick;
        windows.push({ from: t, to: t + Math.round((TUTORIAL_TUNING.retryFadeS + 1) / DT), what: `retry ${step?.id}` });
      }
      if (view.phase === "frozen") lastFrozenSpeed = car.speedKmh;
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
        if (active && step?.id === "brake") target = 35; // the student slows down for the hairpin
        if (active && step?.id === "repair") target = 45;
        if (active && step?.id === "ramPlate") target = 100; // the plate only hurts at speed
        if (mode === "fast" && step?.aim && !active) target = 130; // arrive at the aim card fast
        const ap = autopilotInput(car, track, target);
        input = { ...ap };
        if (opt.noBrake && step?.id === "brake") {
          input.throttle = 1;
          input.brake = 0;
        }
        const play = active && !lazyNow && !noPlay;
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
        if (play && step?.id === "breakFree") {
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
        if (mode === "wreck" && step?.give && step.objective && buttonOfItem(step.give) !== null) {
          const used = active && charges(step.give) < itemMeta(step.give).charges;
          if (WRECK_STEPS.includes(step.id) && used && !wrecked.has(step.id)) {
            wrecked.add(step.id);
            d.setHealth(0);
            log.events.push(`wreck:${step.id}@${session.currentTick}`);
          }
        }
      }
      d.setInput({ ...NEUTRAL_INPUT, ...input });
      const tick0 = session.currentTick;
      d.advance(DT);
      if (session.currentTick === tick0) log.frozenSteps++;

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
        if (c >= w.from && c <= w.to) log.crashes.push(`crash@${c} ${c - w.from} ticks after ${w.what}@${w.from}`);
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
    for (const id of ["throttle", "steer", "brake", "drift", "seeker", "hornet", "finish"])
      r.ok(`step "${id}" completed`, done.has(id), String(done.has(id)));
    // the student is good enough to complete every step (objectives met, none passed anyway)
    const missing = TUTORIAL_STEPS.filter((s) => !done.has(s.id)).map((s) => s.id);
    r.ok("every step completed (none passed anyway)", missing.length === 0, missing.join(",") || "none", "none");
    r.ok("no retries or pass-anyway notices", log.notices.length === 0, log.notices.join(" ") || "none", "none");
    r.ok("the student froze at the cards", log.frozenSteps > 20, String(log.frozenSteps));
    noCrash(r, log);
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
    // the "New items" card: the short run (Chain shot, the front chapter, the Rookie, Smoke), nothing else, then finished
    const log = await play(ctx, { tutorialRun: "newItems" });
    if (verbose) console.log(`tutorial new items run: ${log.completed.join(" ")} | ${log.notices.join(" ")}`);
    r.ok("the tutorial reaches finished", log.finished, String(log.finished));
    const want = tutorialStepsFor("newItems").map((s) => s.id);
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
