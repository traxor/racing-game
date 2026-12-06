// OfflineTarget: plays a scenario against a local RaceSession through its DebugApi. DOM-free (the browser sandbox and
// the headless runner both use it). `runOfflineScenario` is the headless driver (`npm run sim`).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import type { ScenarioResult } from "../debug/scenarios";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi, RacerSpec } from "../types";
import { applyCarCommand } from "./carCommands";
import { ScenarioRunner } from "./ScenarioRunner";
import type { CarClassId } from "../vehicle/CarClass";
import type { ScenarioDef, ScenarioRacer, ScenarioProbe, ScenarioTarget, TargetCommand } from "./scenario";

/** The RaceSession options a scenario needs: viewer -> local, autopilot -> autopilot (speedKmh), idle/script ->
 *  external (neutral until an "input" step). */
const cls = (r: ScenarioRacer): { carClass?: CarClassId } => (r.carClass ? { carClass: r.carClass } : {});

export function offlineSessionOptions(def: ScenarioDef): {
  racers: RacerSpec[];
  dummies: boolean;
  laps: number;
  gridSeed?: number;
} {
  const racers: RacerSpec[] = def.racers.map((r) => {
    switch (r.driver) {
      case "viewer":
        return { name: r.name, control: "local", ...cls(r) };
      case "autopilot":
        return r.speedKmh === undefined
          ? { name: r.name, control: "autopilot", ...cls(r) }
          : { name: r.name, control: "autopilot", autopilotSpeedKmh: r.speedKmh, ...cls(r) };
      case "ai":
        return { name: r.name, control: "ai", ai: { difficulty: r.difficulty ?? "medium" }, ...cls(r) };
      default:
        return { name: r.name, control: "external", ...cls(r) };
    }
  });
  // The session's own lap count only matters for its default; reset({ laps }) sets the race's (start()).
  return {
    racers,
    dummies: def.dummies ?? false,
    laps: def.laps ?? 1,
    ...(def.gridSeed === undefined ? {} : { gridSeed: def.gridSeed }),
  };
}

export class OfflineTarget implements ScenarioTarget {
  readonly mode = "offline" as const;

  constructor(
    private readonly debug: DebugApi,
    private readonly def: ScenarioDef,
  ) {}

  /** reset({ countdown, laps }) and clear held inputs; call before the first runner.update().
   *  The scenario `seed` is ignored: reset() always reseeds the session's rng with TUNING.sim.rngSeed. */
  start(): void {
    this.debug.reset({ countdown: this.def.countdown ?? false, laps: this.def.laps ?? 1 });
    this.def.racers.forEach((_, i) => this.debug.setRacerInput(i, null));
  }

  /** Nothing to do today: held inputs ("input" steps) are a per-racer override inside the session (DebugApi.setRacerInput),
   *  so they persist every tick without being re-pushed. Kept as the per-tick hook of the contract: the headless loop
   *  calls it before every tick; the browser owner may call it once per frame or not at all. */
  beforeTick(): void {}

  /** Race time: seconds since GO, negative (minus the countdown left) before it. */
  now(): number {
    const s = this.debug.snapshot();
    return s.phase === "countdown" ? -s.countdown : s.raceTime;
  }

  apply(cmd: TargetCommand): void {
    const err = applyCarCommand(this.debug, cmd);
    if (err) throw new Error(`step "${cmd.do}": ${err}`);
  }

  probe(): ScenarioProbe {
    return { ...this.debug.snapshot(), net: [], server: null };
  }
}

/** Runs one offline scenario to its end on a fresh session (NullEngine + Havok, fixed ticks, deterministic). */
export async function runOfflineScenario(
  def: ScenarioDef,
  opts: { engine: NullEngine; wasmBinary: ArrayBuffer },
): Promise<ScenarioResult> {
  const map = getMap(def.map);
  if (!map) return { name: def.name, ok: false, checks: [], error: `unknown map "${def.map}"` };
  const o = offlineSessionOptions(def);
  const session = await RaceSession.create({
    engine: opts.engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: opts.wasmBinary,
    racers: o.racers,
    dummies: o.dummies,
    laps: o.laps,
    gridSeed: o.gridSeed,
  });
  try {
    const target = new OfflineTarget(session.debug, def);
    target.start();
    const runner = new ScenarioRunner(def, target);
    // hard stop: duration plus the countdown, with margin (a finished race ends earlier)
    const maxTicks = Math.ceil((def.duration + 10) * 60) + 600;
    runner.update(); // steps at t = 0 run before the first tick
    for (let i = 0; i < maxTicks && !runner.done; i++) {
      target.beforeTick();
      session.stepTick();
      runner.update();
    }
    if (!runner.done) runner.stop();
    return runner.result();
  } catch (e) {
    return { name: def.name, ok: false, checks: [], error: e instanceof Error ? e.message : String(e) };
  } finally {
    session.dispose();
  }
}
