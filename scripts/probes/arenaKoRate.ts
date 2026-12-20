// How often do arena matches produce KOs? Runs N headless Scrapyard matches and prints per match and summed: KOs, time of the first KO,
// when the match ended, damage per minute by source (each weapon, crash / world / self) and how often bots are within weapon range of
// each other. Sim only, read-only.
//   node scripts/run-ts.mjs scripts/probes/arenaKoRate.ts [mode=koRace] [difficulty=medium] [bots=6] [seconds=60] [seeds=4] [lives=3]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { runKoMatch } from "../../src/debug/arenaKoMeasure";
import type { KoMatch } from "../../src/debug/arenaKoMeasure";
import type { BotDifficulty } from "../../src/ai/types";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const mode = (args[0] ?? "koRace") as "koRace" | "lastStanding";
  const difficulty = (args[1] ?? "medium") as BotDifficulty;
  const bots = Number(args[2] ?? 6);
  const seconds = Number(args[3] ?? 60);
  const seeds = Number(args[4] ?? 4);
  const lives = Number(args[5] ?? 3);
  const engine = new NullEngine();
  const all: KoMatch[] = [];
  for (let s = 0; s < seeds; s++) {
    const m = await runKoMatch(wasmBinary, engine, { mode, difficulty, bots, seconds, lives, seed: s, endReport: process.env.ARENA_END === "1", ...(process.env.ARENA_TRACE ? { traceFromS: Number(process.env.ARENA_TRACE) } : {}) });
    all.push(m);
    const dm = Object.entries(m.dealtPerMin).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(", ");
    console.log(
      `seed ${s}: KOs ${m.kos} zoneDeaths ${m.zoneDeaths} first ${m.firstKoS < 0 ? "-" : m.firstKoS.toFixed(1)}s end ${m.endS.toFixed(0)}s fired ${m.fired} | HP/min: ${dm || "none"}, other ${m.otherPerMin.toFixed(0)}, self ${m.selfPerMin.toFixed(0)} | near30 ${(m.near30 * 100).toFixed(0)}% 60 ${(m.near60 * 100).toFixed(0)}% 100 ${(m.near100 * 100).toFixed(0)}% armed ${(m.armedShare * 100).toFixed(0)}%`,
    );
  }
  const avg = (f: (m: KoMatch) => number): number => all.reduce((a, m) => a + f(m), 0) / all.length;
  const sumRec = (f: (m: KoMatch) => Record<string, number>): string => {
    const t: Record<string, number> = {};
    for (const m of all) for (const [k, v] of Object.entries(f(m))) t[k] = (t[k] ?? 0) + v / all.length;
    return Object.entries(t).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ");
  };
  console.log(`held (mounts per bot): ${sumRec((m) => m.held)}`);
  console.log(`fired per match: ${sumRec((m) => m.firedBy)}`);
  const firsts = all.filter((m) => m.firstKoS >= 0).map((m) => m.firstKoS);
  console.log(
    `SUMMARY ${mode} ${difficulty} ${bots} bots ${seconds}s x${seeds}: KOs/match ${avg((m) => m.kos).toFixed(2)} zoneDeaths/match ${avg((m) => m.zoneDeaths).toFixed(2)} ends ${all.map((m) => m.endS.toFixed(0)).join(",")} (matches with a KO ${firsts.length}/${all.length}, median first ${firsts.sort((a, b) => a - b)[Math.floor(firsts.length / 2)]?.toFixed(1) ?? "-"}s) avg end ${avg((m) => m.endS).toFixed(0)}s other HP/min ${avg((m) => m.otherPerMin).toFixed(0)} near30 ${(avg((m) => m.near30) * 100).toFixed(0)}% near60 ${(avg((m) => m.near60) * 100).toFixed(0)}% armed ${(avg((m) => m.armedShare) * 100).toFixed(0)}% fired ${avg((m) => m.fired).toFixed(0)}`,
  );
}
