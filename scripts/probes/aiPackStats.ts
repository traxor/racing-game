// Pack race statistics for aggression tuning (v25 WP3):
//   node scripts/run-ts.mjs scripts/probes/aiPackStats.ts <field> <map[,map...]> [seeds=4242,3,4] [items=1|0] [laps=3]
// field: expert | hard | medium | mixed (the sim's pack: hard hard medium medium expert easy medium hard) | e.g. "expert,hard,..." (8 names).
// One line per (map, seed): finished, race s, overtakes, contacts per bot per lap, jam, pile-up, wrecks (car contact),
// winner / last finish time and the field spread (last - winner, s).
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { runPack } from "../../src/debug/aiScenarios";
import type { BotDifficulty } from "../../src/ai/types";

const MIXED: BotDifficulty[] = ["hard", "hard", "medium", "medium", "expert", "easy", "medium", "hard"];

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [field = "mixed", maps = "pinewood-ridge", seedList = "4242,3,4", itemsArg = "1", lapsArg = "3"] = args;
  const diffs: BotDifficulty[] =
    field === "mixed" ? MIXED : field.includes(",") ? (field.split(",") as BotDifficulty[]) : (new Array(8).fill(field) as BotDifficulty[]);
  const engine = new NullEngine();
  const f = (x: number, d: number): string => x.toFixed(d);
  for (const map of maps.split(",")) {
    for (const seed of seedList.split(",").map(Number)) {
      const p = await runPack(
        { engine, wasmBinary },
        map as never,
        Number(lapsArg),
        seed,
        itemsArg !== "0",
        false,
        diffs,
      );
      const ft = p.finishTimes.filter((t): t is number => t !== null);
      const win = ft.length ? Math.min(...ft) : NaN;
      const last = ft.length ? Math.max(...ft) : NaN;
      console.log(
        `${field.slice(0, 8).padEnd(8)} ${map.padEnd(15)} seed ${String(seed).padEnd(4)} fin ${p.finished}/8 race ${f(p.raceSeconds, 1)} ` +
          `ot ${String(p.overtakes).padStart(2)} cont ${p.contacts} (${f(p.contactsPerBotLap, 2)}/bot/lap) touches ${p.touches} ` +
          `pile ${p.pileUpMax} jam ${f(p.jamLongestS, 1)}s wrecks ${p.wrecks} (car ${p.carWrecks}, msl ${p.missileWrecks}) ` +
          `win ${f(win, 1)} last ${f(last, 1)} spread ${f(last - win, 1)} sig ${p.finishTimes.map((t) => (t ?? 0).toFixed(3)).join(",")}`,
      );
    }
  }
}
