// Launch at GO: node scripts/run-ts.mjs scripts/probes/aiLaunch.ts [maps=test-oval,pinewood-ridge] [seeds=8] [difficulties=easy,medium,hard,expert]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { runLaunch, runLaunchReference } from "../../src/debug/aiLaunchScenarios";
import type { BotDifficulty } from "../../src/ai/types";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const maps = (args[0] ?? "test-oval,pinewood-ridge").split(",");
  const seeds = Number(args[1] ?? "8");
  const diffs = (args[2] ?? "easy,medium,hard,expert").split(",") as BotDifficulty[];
  const ctx = { engine: new NullEngine(), wasmBinary };
  for (const map of maps) {
    const ref: Record<string, number> = {};
    for (const c of ["striker", "bulwark", "wasp", "lance"] as const) ref[c] = await runLaunchReference(ctx, map, c);
    console.log(`${map} reference 30 km/h: ` + Object.entries(ref).map(([c, v]) => `${c} ${v.toFixed(3)}`).join("  "));
    for (const diff of diffs) {
      let fullSum = 0, fullWorst = 0, kmhSum = 0, kmhWorst = 0, n = 0, clearDev = 0, clearN = 0, clearWorstDev = -1e9, clearFullWorst = 0, lost = 0;
      let bad = 0;
      for (let seed = 0; seed < seeds; seed++) {
        const r = await runLaunch(ctx, map, diff, seed);
        for (const b of r.bots) {
          n++;
          fullSum += b.fullS; fullWorst = Math.max(fullWorst, b.fullS);
          kmhSum += b.kmhS; kmhWorst = Math.max(kmhWorst, b.kmhS);
          const dev = b.kmhS - ref[b.carClass]!;
          if (process.env.V && !b.clear && dev > 0.3) console.log(`    slow ${map} ${diff} seed ${seed} ${b.carClass} 30km/h ${b.kmhS.toFixed(2)} (ref ${ref[b.carClass]!.toFixed(2)})`);
          if (b.clear) { clearN++; clearDev += dev; clearWorstDev = Math.max(clearWorstDev, dev); clearFullWorst = Math.max(clearFullWorst, b.fullS); }
          lost = Math.max(lost, b.healthLost);
          if (!isFinite(b.kmhS)) bad++;
        }
      }
      console.log(
        `  ${map} ${diff.padEnd(6)} full-throttle mean ${(fullSum / n).toFixed(3)} worst ${fullWorst.toFixed(3)} | 30km/h mean ${(kmhSum / n).toFixed(3)} worst ${kmhWorst.toFixed(3)} | clear slots (${clearN}): dev mean ${(clearDev / Math.max(clearN, 1)).toFixed(3)} worst ${clearWorstDev.toFixed(3)} fullWorst ${clearFullWorst.toFixed(3)} | never30 ${bad} maxHP lost ${lost.toFixed(1)}`,
      );
    }
  }
}
