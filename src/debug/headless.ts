// Headless entry (Node, via scripts/sim.mjs): NullEngine + Havok, no rendering, no DOM.
// Owned by the lead.
import "../babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { checkLifecycle } from "./lifecycle";
import { formatResults, runScenarios, scenarioGroups } from "./scenarios";
import type { ScenarioResult } from "./scenarios";
import { runOfflineScenario } from "../sandbox/OfflineTarget";
import {
  frameClockScenario,
  motionBlurPatchScenario,
  pausedCameraScenario,
  smoothnessScenarios,
  turnSmoothnessScenario,
} from "./smoothness";
import { scenarioLibrary } from "../sandbox/library";

export async function runHeadless(opts: {
  wasmBinary: ArrayBuffer;
  filter?: string;
  verbose?: boolean;
}): Promise<number> {
  const engine = new NullEngine();
  const started = Date.now();
  const results: ScenarioResult[] = [];
  // One session per map + racers group the matching scenarios run on.
  for (const group of scenarioGroups(opts.filter)) {
    const map = getMap(group.mapId);
    if (!map) throw new Error(`scenario map "${group.mapId}" is not registered`);
    const session = await RaceSession.create({
      engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: opts.wasmBinary,
      racers: group.racers ? [...group.racers] : undefined,
    });
    results.push(...runScenarios(session.debug, opts.filter, group));
    session.dispose();
  }
  // Render-side smoothness (FrameClock + render interpolation + chase camera) on the test oval.
  if (!opts.filter || "smoothness".includes(opts.filter.toLowerCase())) {
    results.push(frameClockScenario(), motionBlurPatchScenario());
    const session = await RaceSession.create({
      engine,
      map: getMap("test-oval")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: opts.wasmBinary,
    });
    results.push(...smoothnessScenarios(session), turnSmoothnessScenario(session), pausedCameraScenario(session));
    session.dispose();
  }
  // Saved scenario files (scenarios/offline/*.json): one fresh session each. An invalid file fails the run.
  for (const entry of scenarioLibrary()) {
    if (!entry.def) {
      if (!entry.file.includes("/offline/")) continue; // online files are validated by netsim
      results.push({ name: entry.file, ok: false, checks: [], error: entry.error });
      continue;
    }
    const def = entry.def;
    if (def.mode !== "offline") continue;
    if (opts.filter && !def.name.toLowerCase().includes(opts.filter.toLowerCase())) continue;
    results.push(await runOfflineScenario(def, { engine, wasmBinary: opts.wasmBinary }));
  }
  console.log(formatResults(results, opts.verbose));
  // Leak checks run after every session has been disposed (skipped when a scenario filter is given).
  let lifecycleOk = true;
  if (!opts.filter) {
    const life = await checkLifecycle(engine, opts.wasmBinary);
    lifecycleOk = life.ok;
    const shown = opts.verbose ? life.lines : life.lines.filter((l) => l.startsWith("FAIL"));
    for (const l of shown) console.log(l);
    console.log(
      `lifecycle: ${life.lines.length} checks, ${life.lines.filter((l) => l.startsWith("FAIL")).length} failed`,
    );
  }
  console.log(`(${((Date.now() - started) / 1000).toFixed(1)} s)`);
  return results.every((r) => r.ok) && results.length > 0 && lifecycleOk ? 0 : 1;
}
