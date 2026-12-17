// Why are the bots stuck? Runs the sim's pack race and prints every jam with what held each car (src/debug/raceTrace.ts).
//   node scripts/run-ts.mjs scripts/probes/aiRaceTrace.ts <map> [seeds=4242] [options]
//     --window 46-62     every car's row between these race times (s)
//     --cars 1,3         only these racers in the window
//     --every 0.5        seconds between frames (default 1)
//     --events           state changes, unstuck triggers, resets, hits, wrecks, barriers
//     --summary          only the jam list and the reasons over all seeds
//     --laps 3  --no-items
// The lap distance and lateral are road coordinates (+ = right), h = heading to the road, caps = the speed limits in force.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { runPack } from "../../src/debug/aiScenarios";
import { jamLines, RaceTrace, tallyLines } from "../../src/debug/raceTrace";
import type { MapId } from "../../src/maps/types";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const opt = (name: string): string | undefined => {
    const i = args.indexOf(`--${name}`);
    return i < 0 ? undefined : args[i + 1];
  };
  const has = (name: string): boolean => args.includes(`--${name}`);
  const map = args[0];
  if (map === undefined || map.startsWith("--")) throw new Error("usage: aiRaceTrace.ts <map> [seeds] [--window a-b] [--cars 1,2] [--every s] [--events] [--summary]");
  const seeds = (args[1] !== undefined && !args[1].startsWith("--") ? args[1] : "4242").split(",").map(Number);
  const win = opt("window")?.split("-").map(Number);
  const total = new Map<string, number>();
  let jamS = 0;
  for (const seed of seeds) {
    const trace = new RaceTrace({
      window: win && win.length === 2 ? { from: win[0]!, to: win[1]! } : undefined,
      cars: opt("cars")?.split(",").map(Number),
      everyS: Number(opt("every") ?? 1),
      events: has("events"),
    });
    const p = await runPack({ engine: new NullEngine(), wasmBinary }, map as MapId, Number(opt("laps") ?? 3), seed, !has("no-items"), false, undefined, trace);
    console.log(`\n${map} seed ${seed}: finished ${p.finished}/8, ${p.raceSeconds.toFixed(1)} s, jams of 3 s or more: ${trace.jams.map((j) => `${j.lengthS.toFixed(1)} s at t ${j.from.toFixed(1)}`).join(", ") || "none"}`);
    for (const j of trace.jams) {
      jamS += j.lengthS;
      for (const [k, v] of j.why) total.set(k, (total.get(k) ?? 0) + v);
      if (!has("summary")) console.log(jamLines(j, Infinity).map((l) => `  ${l}`).join("\n"));
    }
    if (!has("summary")) {
      for (const f of trace.frames) console.log(f.map((l, k) => (k === 0 ? l : `  ${l}`)).join("\n"));
      for (const e of trace.events) console.log(`  t ${e.t.toFixed(1).padStart(6)}  ${e.text}`);
    }
  }
  console.log(`\nall seeds: ${jamS.toFixed(1)} s of jams; car-seconds by reason:`);
  for (const l of tallyLines(total, 20)) console.log(`  ${l}`);
}
