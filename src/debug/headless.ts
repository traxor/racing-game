// Headless entry (Node, via scripts/sim.mjs): NullEngine + Havok, no rendering, no DOM.
// Owned by the lead.
import "../babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { checkLifecycle } from "./lifecycle";
import { formatResults, runScenarios, scenarioMapIds } from "./scenarios";
import type { ScenarioResult } from "./scenarios";

export async function runHeadless(opts: {
  wasmBinary: ArrayBuffer;
  filter?: string;
  verbose?: boolean;
}): Promise<number> {
  const engine = new NullEngine();
  const started = Date.now();
  const results: ScenarioResult[] = [];
  // One session per map the matching scenarios run on.
  for (const mapId of scenarioMapIds(opts.filter)) {
    const map = getMap(mapId);
    if (!map) throw new Error(`scenario map "${mapId}" is not registered`);
    const session = await RaceSession.create({
      engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: opts.wasmBinary,
    });
    results.push(...runScenarios(session.debug, opts.filter, mapId));
    session.dispose();
  }
  console.log(formatResults(results, opts.verbose));
  // Leak checks run after every session has been disposed (skipped when a scenario filter is given).
  let lifecycleOk = true;
  if (!opts.filter) {
    const life = await checkLifecycle(engine, opts.wasmBinary);
    lifecycleOk = life.ok;
    const shown = opts.verbose ? life.lines : life.lines.filter((l) => l.startsWith("FAIL"));
    for (const l of shown) console.log(l);
    console.log(`lifecycle: ${life.lines.length} checks, ${life.lines.filter((l) => l.startsWith("FAIL")).length} failed`);
  }
  console.log(`(${((Date.now() - started) / 1000).toFixed(1)} s)`);
  return results.every((r) => r.ok) && results.length > 0 && lifecycleOk ? 0 : 1;
}
