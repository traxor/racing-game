// Headless entry (Node, via scripts/sim.mjs): NullEngine + Havok, no rendering, no DOM.
// Owned by the lead.
import "../babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Game } from "../core/Game";
import { formatResults, runScenarios } from "./scenarios";

export async function runHeadless(opts: {
  wasmBinary: ArrayBuffer;
  filter?: string;
  verbose?: boolean;
}): Promise<number> {
  const engine = new NullEngine();
  const game = await Game.create({ engine, headless: true, wasmBinary: opts.wasmBinary });
  const started = Date.now();
  const results = runScenarios(game.debug, opts.filter);
  console.log(formatResults(results, opts.verbose));
  console.log(`(${((Date.now() - started) / 1000).toFixed(1)} s)`);
  return results.every((r) => r.ok) && results.length > 0 ? 0 : 1;
}
