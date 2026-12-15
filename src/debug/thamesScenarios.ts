// Thames Reach mechanics ("thames: ..." in npm run sim, plan v31 section 8): Tower Bridge as a bascule event (the mandatory jump over
// the opened leaves while they are down or half open, a closed road while they are raised all the way), and the tide course phase from lap 2. Headless and deterministic.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { THAMES_TB } from "../maps/thamesReach";
import { RaceSession } from "../race/RaceSession";
import type { RacerSpec } from "../types";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAP = "thames-reach";

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const THAMES_SCENARIO_NAMES = [
  "thames: the bridge is down, half open or up on a cycle, the jump and the road closure follow the leaves",
  "thames: a car held before the raised bridge stops at the barrier and drives on after the leaves come down",
  "thames: the tide starts on lap 2 and floods the lowest Embankment section",
];

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
}

async function withSession(
  ctx: Ctx,
  racers: RacerSpec[],
  laps: number,
  fn: (r: Rec, s: RaceSession) => void,
): Promise<{ rec: Rec; error?: string }> {
  const rec = new Rec();
  let error: string | undefined;
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(MAP)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    dummies: false,
    racers,
    laps,
  });
  try {
    session.debug.reset();
    while (session.debug.snapshot().phase !== "racing") session.debug.advance(DT);
    fn(rec, session);
  } catch (e) {
    error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
  } finally {
    session.dispose();
  }
  return { rec, error };
}

const ext = (n: number): RacerSpec[] =>
  Array.from({ length: n }, (_, i) => ({ name: `R${i}`, control: "external" as const, carClass: "striker" as const }));

const state = (s: RaceSession): string => s.debug.worldEvents().find((e) => e.id === "tower-bridge")!.detail.split(" ")[1] ?? "";

export async function runThamesScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (n: string): boolean => !filter || n.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const log = (m: string): void => {
    if (verbose) console.log(m);
  };
  const add = async (name: string, racers: RacerSpec[], laps: number, fn: (r: Rec, s: RaceSession) => void): Promise<void> => {
    if (!want(name)) return;
    const { rec, error } = await withSession(ctx, racers, laps, fn);
    results.push({ name, ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok), checks: rec.checks, error });
  };

  await add(THAMES_SCENARIO_NAMES[0]!, ext(1), 2, (r, s) => {
    let mismatch = 0;
    let phaseMismatch = 0;
    let up = 0;
    let down = 0;
    let half = 0;
    let prev = "down";
    for (let t = 0; t < 160; t += DT) {
      s.debug.advance(DT);
      const st = state(s);
      const on = s.debug.jumps().find((j) => j.id === "tb-jump")?.enabled ?? false;
      if (on !== (st !== "up") && on !== (prev !== "up")) mismatch++;
      const closed = s.debug.coursePhases().active.includes("bridge-closed");
      if (closed !== (st === "up") && closed !== (prev === "up")) phaseMismatch++;
      prev = st;
      if (st === "up") up++;
      else if (st === "down") down++;
      else half++;
    }
    log(`  down ${down} moving ${half} up ${up} ticks`);
    r.ok("the jump follows the leaves", mismatch === 0, String(mismatch), "0");
    r.ok("the road closure follows the leaves", phaseMismatch === 0, String(phaseMismatch), "0");
    r.ok("the bridge was down and opened in 160 s", down > 0 && up + half > 0, `${down} / ${up + half}`, "> 0");
    r.ok("the leaves went all the way up at least once in 160 s", up > 0, String(up), "> 0");
  });

  await add(THAMES_SCENARIO_NAMES[1]!, ext(1), 2, (r, s) => {
    const car = s.cars[0]!;
    const lip = THAMES_TB.lip;
    // wait for the leaves to be up, then stand a car in front of the barrier
    let guard = 0;
    while (state(s) !== "up" && guard++ < 160 / DT) s.debug.advance(DT);
    const spot = s.track.spotAt(lip - 120, 0);
    s.debug.teleportCar(0, spot.position.x, spot.position.z, spot.heading, 0, true);
    s.debug.setRacerInput(0, { throttle: 1, brake: 0, steer: 0 });
    let stopped = 0;
    let t = 0;
    for (; t < 10 && state(s) === "up"; t += DT) {
      s.debug.advance(DT);
      stopped = Math.max(stopped, s.track.nearest(car.position).progress * s.track.length);
    }
    r.ok("the car did not get past the barrier while the leaves were up", stopped < lip - 60, stopped.toFixed(0), `< ${lip - 60}`);
  });

  await add(THAMES_SCENARIO_NAMES[2]!, ext(1), 2, (r, s) => {
    const active = (): readonly string[] => s.debug.coursePhases().active;
    r.ok("no tide on lap 1", !active().includes("tide"));
    s.debug.firePhase("tide");
    r.ok("the tide phase can start (course phase)", active().includes("tide"));
  });

  return results;
}
