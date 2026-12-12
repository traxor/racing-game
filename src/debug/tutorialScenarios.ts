// Tutorial scenarios ("tutorial: ..." in npm run sim): a headless session on the Training Grounds with `tutorial: true`
// (racers [local player, Rookie]), played by a scripted "student": the autopilot along the road, pressing each card's gate
// after a short delay, holding drift + steer in the sweeper, firing as the cards ask, steering to the repair kit. Headless
// freezes are immediate and deterministic: a frozen advance step runs no sim tick (only the director's input sample).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { TUTORIAL_MAP_ID, getMap } from "../maps";
import { autopilotInput } from "../race/Autopilot";
import { RaceSession } from "../race/RaceSession";
import { TUTORIAL_STEPS, tutorialStepsFor } from "../tutorial/script";
import type { TutorialRun } from "../tutorial/script";
import type { GateSpec } from "../tutorial/script";
import type { InputState } from "../types";
import { NEUTRAL_INPUT } from "../types";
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
  "tutorial:newStepsPassAnyway",
  "tutorial:newItemsRun",
];

const DT = TUNING.sim.fixedDt;
/** Sim-time limit of a full run (seconds): a 3.5 km lap with every freeze is far below it. */
const LIMIT_S = 800;

interface Options {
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
    const log: RunLog = { finished: false, completed: [], notices: [], ticks: 0, frozenSteps: 0, end: "" };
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

    for (let i = 0; i < (LIMIT_S / DT) * 1.5 && !view.finished; i++) {
      const step = view.step;
      if (step && step.id !== lastStep) {
        lastStep = step.id;
        gateHeldForever = null;
        confirmed = false;
        acceptedFor = 0;
      }
      if (view.phase !== "frozen") {
        acceptedFor = 0;
        confirmed = false;
      }
      let input: Partial<InputState>;
      if (view.phase === "frozen" && step?.gate) {
        // frozen: neutral until the card accepts, a short wait (the student reads), then the press (or confirm())
        input = {};
        if (view.accepting) acceptedFor += DT;
        if (acceptedFor > 0.3) {
          if (step.gate.kind === "confirm" || opt.lazy?.includes(step.id)) {
            if (!confirmed) {
              tut.confirm();
              confirmed = true;
            }
          } else {
            input = press(step.gate);
            hold = input;
            holdLeft = 0.45;
            if (step.gate.hold) gateHeldForever = input;
          }
        }
      } else {
        const chapter = step?.chapter ?? 1;
        const active = view.phase === "active" || view.phase === "easingIn";
        let target = SPEED_BY_CHAPTER[chapter] ?? 80;
        if (active && step?.id === "brake") target = 35; // the student slows down for the hairpin
        if (active && step?.id === "repair") target = 45;
        if (active && step?.id === "ramPlate") target = 100; // the plate only hurts at speed
        const ap = autopilotInput(car, track, target);
        input = { ...ap };
        if (opt.noBrake && step?.id === "brake") {
          input.throttle = 1;
          input.brake = 0;
        }
        // v23: the Front button is held while the harpoon tows / the anchor swings; the harpoon is broken by a drift
        const lazyNow = !!step && !!opt.lazy?.includes(step.id);
        if (active && !lazyNow && (step?.id === "harpoon" || step?.id === "anchor")) input.useFront = true;
        if (active && !lazyNow && step?.id === "breakFree") {
          input.drift = true;
          input.throttle = 1;
          input.brake = 0;
          // weave hard enough to slip (35 degrees), but come back to the road when it strays (the weave runs wide at times)
          const L = track.length;
          const c = track.spotAt((track.nearest(car.position).progress * L) % L, 0).position;
          const off = Math.hypot(c.x - car.position.x, c.z - car.position.z);
          if (off > 12 && session.currentTick - lastFlip > 90) {
            driftDir = -driftDir;
            lastFlip = session.currentTick;
          }
          input.steer = off > 25 ? ap.steer : driftDir;
        }
        if (active && step?.id === "drift") {
          input.drift = true;
          input.throttle = 1;
          input.brake = 0;
        }
        if (step?.id === "darts" && view.phase !== "retrying") {
          // darts are unguided: line the car up on the lane of the dummy 3 m right of the road centre
          const L = track.length;
          const along = track.nearest(car.position).progress * L;
          const p = track.spotAt((along + 28) % L, 3).position;
          const desired = Math.atan2(p.x - car.position.x, p.z - car.position.z);
          let err = desired - car.heading;
          while (err > Math.PI) err -= 2 * Math.PI;
          while (err < -Math.PI) err += 2 * Math.PI;
          input.steer = Math.max(-1, Math.min(1, err * 1.5));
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
          Object.assign(input, hold);
          holdLeft -= DT;
        }
        if (gateHeldForever && active) Object.assign(input, gateHeldForever);
        if (!active && view.phase !== "waiting") gateHeldForever = null;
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
  await run("tutorial:newStepsPassAnyway", async (r) => {
    // a student who does nothing at the v23 steps (confirms the cards, never fires, never drifts): every step passes anyway
    const lazy = ["chainShot", "chainPair", "harpoon", "breakFree", "anchor", "smoke"];
    const log = await play(ctx, { lazy, stopAtStep: "smokeLookBack" });
    if (verbose) console.log(`tutorial lazy: ${log.completed.join(" ")} | ${log.notices.join(" ")}`);
    const done = new Set(ids(log));
    for (const id of lazy) r.ok(`step "${id}" is not completed`, !done.has(id), String(done.has(id)), "false");
    for (const id of ["chainShot", "chainPair", "harpoon", "breakFree", "anchor"]) {
      const n = log.notices.filter((x) => x.includes(`:${id}@`));
      r.ok(
        `${id}: retried, then passes anyway`,
        n.length >= 2 && n[0]!.startsWith("retry:") && n[n.length - 1]!.startsWith("passAnyway:"),
        n.join(" ") || "none",
      );
    }
    const smoke = log.notices.filter((x) => x.includes(":smoke@"));
    r.ok(
      "smoke: passes anyway after the timeout",
      smoke.length === 1 && smoke[0]!.startsWith("passAnyway:"),
      smoke.join(" ") || "none",
    );
    r.ok("the run got past the smoke hint", ids(log).includes("smokeLookBack"), ids(log).join(","));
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
  });
  return results;
}
