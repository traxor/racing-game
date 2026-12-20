// Grand Prix series ("cup: ..." in npm run sim, docs/PLAN-v39-grand-prix.md): two short races of the test oval run in sequence
// headless, scored into a CupRun by the same pure functions the App calls. Checks the table, the same field in both races,
// the next map and that scoring a race twice changes nothing.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import type { RaceResult } from "../app/AppState";
import { getMap } from "../maps";
import { applyRace, cupSetupFor, cupTable, isCupDone, newCupRun, nextCupMap } from "../race/cup";
import type { CupDef } from "../race/cup";
import { dealBots } from "../race/botField";
import { RaceSession } from "../race/RaceSession";
import type { RacerSpec } from "../types";
import type { Check, ScenarioResult } from "./scenarios";

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const CUP_SCENARIO_NAMES = ["cup: two races in sequence score one table with the same field"];

const STEP = 0.25;
/** A two race cup on the test oval (the real cups name menu maps; the lap here is short). */
const TEST_CUP: CupDef = { id: "rookie", name: "Test cup", mapIds: ["test-oval", "test-oval"], laps: [1, 1] };

/** One race of the cup: the player drives fast (external, autopilot target speed), the dealt bots race; the race ends with the player. */
async function raceOnce(ctx: Ctx, racers: RacerSpec[]): Promise<{ result: RaceResult; racers: RacerSpec[] }> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    dummies: false,
    laps: 1,
    racers,
  });
  try {
    const d = session.debug;
    d.setRacerAutopilot(0, true, 170);
    for (let t = 0; t < 300 && d.raceResult() === null; t += STEP) d.advance(STEP);
    const result = d.raceResult();
    if (!result) throw new Error("the race did not end");
    return { result, racers };
  } finally {
    session.dispose();
  }
}

export async function runCupScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const out: ScenarioResult[] = [];
  for (const name of CUP_SCENARIO_NAMES) {
    if (filter && !name.toLowerCase().includes(filter.toLowerCase())) continue;
    const checks: Check[] = [];
    const ok = (c: string, cond: boolean, value = String(cond), expect = "true"): void => {
      checks.push({ name: c, ok: cond, value, expect });
    };
    const eq = (c: string, value: unknown, expect: unknown): void => {
      const v = JSON.stringify(value);
      const e = JSON.stringify(expect);
      checks.push({ name: c, ok: v === e, value: v, expect: e });
    };
    let error: string | undefined;
    try {
      let run = newCupRun(TEST_CUP, {
        runId: "scenario",
        fieldSeed: 12345,
        botNames: ["Ann", "Bo"],
        difficulty: "easy",
        carClass: "striker",
      });
      const base = { mapId: "", laps: 1, mode: "singlePlayer" as const };
      const fields: string[] = [];
      let first: RaceResult | null = null;
      for (let i = 0; i < 2; i++) {
        const setup = cupSetupFor(run, base, TEST_CUP);
        ok(`race ${i + 1}: the cup names its map`, setup?.mapId === "test-oval" && setup.cup?.raceIndex === i);
        if (!setup?.bots) throw new Error("no cup setup");
        const racers: RacerSpec[] = [
          { name: "You", control: "external", carClass: "striker" },
          ...dealBots(setup.bots, undefined, () => 1),
        ];
        fields.push(JSON.stringify(racers.map((r) => [r.name, r.carClass, r.color])));
        const { result } = await raceOnce(ctx, racers);
        eq(`race ${i + 1}: the player won`, result.position, 1);
        const next = applyRace(run, result, i, TEST_CUP);
        ok(`race ${i + 1}: scored`, next !== run && next.raceIndex === i + 1);
        eq(`race ${i + 1}: scoring it again changes nothing`, applyRace(next, result, i, TEST_CUP) === next, true);
        run = next;
        first ??= result;
      }
      ok("both races had the same field (names, classes, paints)", fields[0] === fields[1]);
      ok("the cup is done after the second race", isCupDone(run, TEST_CUP) && nextCupMap(run, TEST_CUP) === null);
      const table = cupTable(run);
      eq("three rows", table.length, 3);
      eq("the player leads", table[0]!.name, "You");
      ok("two races of points: at least 2 x 12", table[0]!.points >= 24, String(table[0]!.points));
      eq(
        "two scores per row",
        table.map((r) => r.perRace.length),
        [2, 2, 2],
      );
      eq(
        "the row total is the sum of its races",
        table.every((r) => r.points === r.perRace.reduce((a, b) => a + b, 0)),
        true,
      );
      eq("wins", table[0]!.wins, 2);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    out.push({ name, ok: !error && checks.every((c) => c.ok), checks, error });
  }
  return out;
}
