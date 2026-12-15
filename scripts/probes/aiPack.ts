// Pack race trace: node scripts/run-ts.mjs scripts/probes/aiPack.ts <map> [seconds] [everySeconds]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { CAR_CLASSES } from "../../src/vehicle/CarClass";
import type { BotDifficulty } from "../../src/ai/types";

const DIFFS: BotDifficulty[] = ["hard", "hard", "medium", "medium", "expert", "easy", "medium", "hard"];

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "test-oval", secs = "60", every = "2"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    gridSeed: Number(process.env.AI_PACK_SEED ?? 4242),
    racers: DIFFS.map((d, i) => ({ name: `r${i}`, control: "ai" as const, carClass: CAR_CLASSES[i % 4]!, ai: { difficulty: d } })),
  });
  const d = s.debug;
  if (process.env.ITEMS === "0") for (let i = 0; i < s.racers.length; i++) s.botOf(i)!.combatOff = true;
  d.reset({ laps: 3 });
  const n = Math.round(Number(secs) / Number(every));
  for (let k = 0; k < n; k++) {
    const sn = d.advance(Number(every));
    const line = sn.racers
      .map((r, i) => `${i}:${r.position}${r.finished ? "F" : ""} ${r.speedKmh.toFixed(0)}@${Math.round(r.pos[0])},${Math.round(r.pos[2])} ${(r.ai?.state ?? "").slice(0, 5)}${r.wrecked ? "W" : ""}${r.wheelsOffRoad > 0 ? "o" : ""} h${r.health.toFixed(0)}`)
      .join(" | ");
    console.log(`t ${sn.raceTime.toFixed(0)} ${line}`);
  }
  s.dispose();
}
