// Wreck hook scenario ("wreck hook:" in npm run sim). Headless and deterministic: `RaceSession.onWreckResolved` (roadmap 3.3, used by the
// battle arena) fires once per wreck with the right facts, and unsubscribes.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { ResolvedWreck } from "../race/RaceSession";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const WRECK_HOOK_SCENARIO_NAMES = [
  "wreck hook: fires once per wreck, after the kill is resolved, and unsubscribes",
];

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
}

export async function runWreckHookScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];

  const withSession = async (name: string, racers: number, fn: (r: Rec, s: RaceSession) => void): Promise<void> => {
    if (!want(name)) return;
    const rec = new Rec();
    let error: string | undefined;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap("test-oval")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      racers: Array.from({ length: racers }, (_, i) => ({
        name: `R${i}`,
        control: "external" as const,
        carClass: "striker" as const,
      })),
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
    results.push({
      name,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  };

  await withSession(WRECK_HOOK_SCENARIO_NAMES[0]!, 2, (r, session) => {
    const d = session.debug;
    const seen: ResolvedWreck[] = [];
    const off = session.onWreckResolved((e) => seen.push({ ...e }));
    const tick0 = d.snapshot().tick;
    d.setCarHealth(1, 0);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    r.ok("one wreck, one call", seen.length === 1, String(seen.length), "1");
    r.ok("the victim is racer 1", seen[0]?.victim === 1);
    r.ok("nobody is credited for a health drop", seen[0]?.killer === -1);
    r.ok("a cause is named", typeof seen[0]?.cause === "string" && seen[0]!.cause.length > 0);
    r.ok("the tick is this run's", (seen[0]?.tick ?? -1) >= tick0, String(seen[0]?.tick) + " vs " + tick0, ">= start");
    // the same car wrecked again after its respawn calls again
    for (let t = 0; t < TUNING.damage.wreckSeconds + 0.5; t += DT) d.advance(DT);
    d.setCarHealth(1, 0);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    r.ok("a second wreck calls again", seen.length === 2, String(seen.length), "2");
    off();
    d.setCarHealth(0, 0);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    r.ok("no call after unsubscribe", seen.length === 2, String(seen.length), "2");
  });

  return results;
}
