// Kill cam scenarios ("kill cam:" in npm run sim, docs/PLAN-v38-kill-cam.md). Headless and deterministic. The pure maths are in
// `unit: replay ...` (unitChecksReplay.ts); these drive a real session: the wreck hook (roadmap 3.3) fires once per wreck with
// the right facts, and a headless session builds no recorder.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { ReplayRecorder } from "../replay/ReplayRecorder";
import type { ResolvedWreck } from "../race/RaceSession";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const KILL_CAM_SCENARIO_NAMES = [
  "kill cam: the wreck hook fires once per wreck, after the kill is resolved, and unsubscribes",
  "kill cam: a headless session builds no recorder",
  "perf: replay recorder cost (< 0.1 ms per frame, 8 cars + 8 projectiles) and no allocation",
];

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
}

export async function runKillCamScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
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

  await withSession(KILL_CAM_SCENARIO_NAMES[0]!, 2, (r, session) => {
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

  await withSession(KILL_CAM_SCENARIO_NAMES[1]!, 1, (r, session) => {
    r.ok("replayRecorder is null headless", session.replayRecorder === null);
  });

  await withSession(KILL_CAM_SCENARIO_NAMES[2]!, 8, (r, session) => {
    for (const car of session.cars) car.applyRenderPose(0.5);
    const rec = new ReplayRecorder();
    const projs = Array.from({ length: 8 }, (_, i) => ({ kind: "missile", position: { x: i, y: 1, z: 2 } }));
    const each = (cb: (p: (typeof projs)[number]) => void): void => {
      for (let i = 0; i < projs.length; i++) cb(projs[i]!);
    };
    const frame = 1 / 60;
    for (let i = 0; i < 2000; i++) rec.sample(frame, session.cars, 0, each); // warm up the JIT
    const n = 20000;
    const heap0 = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) rec.sample(frame, session.cars, 0, each);
    const ms = (performance.now() - t0) / n;
    const grown = process.memoryUsage().heapUsed - heap0;
    r.ok("the recorder wrote frames", rec.written > 10000, String(rec.written), "> 10000");
    r.ok("< 0.1 ms per rendered frame", ms < 0.1, ms.toFixed(4) + " ms", "< 0.1 ms");
    // 20000 frames: a per-frame allocation of even 64 bytes would grow the heap by over a megabyte
    r.ok(
      "no allocation per frame (heap growth over 20000 frames < 400 KB)",
      grown < 400_000,
      `${(grown / 1000).toFixed(0)} KB`,
      "< 400 KB",
    );
  });

  return results;
}
