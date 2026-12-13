// A bot behind a slower one (src/debug/aiRacecraftScenarios.ts):
//   node scripts/run-ts.mjs scripts/probes/aiPass.ts <map[,map]> [runM=330] [passers=expert,medium] [lead=easy] [gapM=25] [spots=4]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { passSpots, pickPassSpots, runPass } from "../../src/debug/aiRacecraftScenarios";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import type { BotDifficulty } from "../../src/ai/types";
import { TUNING } from "../../src/config/tuning";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [maps = "pinewood-ridge", runArg = "330", diffs = "expert,medium", lead = "easy", gapArg = "25", nArg = "4"] = args;
  if (process.env.PUSH0) for (const k of ["easy", "medium", "hard", "expert"] as const) TUNING.ai.difficulty[k].push = 0;
  const engine = new NullEngine();
  for (const map of maps.split(",")) {
    const s = await RaceSession.create({
      engine,
      map: getMap(map)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      racers: [{ name: "a", control: "ai" }],
      dummies: false,
    });
    const pick = runArg === "auto" ? pickPassSpots(s.track, Number(nArg)) : { runM: Number(runArg), spots: passSpots(s.track, Number(runArg), Number(nArg)) };
    const spots = pick.spots;
    const runM = pick.runM;
    s.dispose();
    console.log(`${map}: run ${runM} ${spots.length} spots ${spots.map((x) => `${x.arc.toFixed(0)}->${x.cornerArc.toFixed(0)}(${x.side})`).join(" ")}`);
    for (let k = 0; k < spots.length; k++)
      for (const d of diffs.split(",")) {
        const r = await runPass({ engine, wasmBinary }, map, k, runM, d as BotDifficulty, /^\d+$/.test(lead) ? Number(lead) : (lead as BotDifficulty), Number(gapArg), 30, 1100, process.env.TRACE ? console.log : undefined);
        console.log(
          `  spot ${k} ${d.padEnd(7)} ${r ? `passed ${r.passed} dist ${r.distanceM.toFixed(0)} at corner ${r.passAtCornerM.toFixed(0)} lost ${r.healthLost.toFixed(1)} off ${(r.offRoadShare * 100).toFixed(1)}% late ${r.lateBrakes} ot ${r.overtakes}` : "no run"}`,
        );
      }
  }
}
