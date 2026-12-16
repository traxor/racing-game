// Solo lap of one AI bot per class on a map: first-lap time, wrecks and the fastest speed through a jump's lip.
//   node scripts/run-ts.mjs scripts/probes/aiSoloLap.ts [--map a,b] [--diff expert] [--laps 1]
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { CAR_CLASSES } from "../../src/vehicle/CarClass";
import type { BotDifficulty } from "../../src/ai/types";
import { DT, ai, makeSession } from "./aiBlockedLib";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const opt = (k: string): string | undefined => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const maps = (opt("--map") ?? "thames-reach,container-port,five-boroughs,long-haul").split(",");
  const diff = (opt("--diff") ?? "expert") as BotDifficulty;
  const laps = Number(opt("--laps") ?? 1);
  const ctx = { wasmBinary, engine: new NullEngine() };
  for (const m of maps) {
    const row: string[] = [];
    for (const cls of CAR_CLASSES) {
      const s = await makeSession(ctx, m, { racers: [ai(`${cls}`, diff, cls)], gridSeed: 1 });
      const d = s.debug;
      d.reset({ laps });
      let sn = d.snapshot();
      const t0 = sn.tick;
      let wrecks = 0;
      let prevW = false;
      let fin: number | null = null;
      while ((sn.tick - t0) * DT < 400) {
        sn = d.advance(6 * DT);
        const r = sn.racers[0]!;
        if (r.wrecked && !prevW) wrecks++;
        prevW = r.wrecked;
        if (r.finished) {
          fin = (sn.tick - t0) * DT;
          break;
        }
      }
      row.push(`${cls} ${fin === null ? "DNF" : fin.toFixed(1)}s w${wrecks}`);
      s.dispose();
    }
    console.log(`${m.padEnd(16)} ${diff} ${laps} lap  ${row.join("  |  ")}`);
  }
}
