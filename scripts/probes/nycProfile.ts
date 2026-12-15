// Manual probe: the expert striker's speed profile along a stretch of Five Boroughs.
//   node scripts/run-ts.mjs scripts/probes/nycProfile.ts <fromM> <toM> [stepM]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { racingLine } from "../../src/ai/RacingLine";
import { speedProfile } from "../../src/ai/SpeedProfile";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [from = "19400", to = "19800", step = "10"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("five-boroughs")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: "striker", ai: { difficulty: "expert" } }],
  });
  const bot = s.botOf(0)!;
  const line = racingLine(s.track);
  const prof = speedProfile(line, bot.spec, bot.aLatBase, bot.skill.highSpeedFear);
  const ds = line.length / line.n;
  for (let m = Number(from); m < Number(to); m += Number(step)) {
    const i = Math.round(m / ds) % line.n;
    console.log(m, "v", (prof[i]! * 3.6).toFixed(0), "km/h");
  }
  s.dispose();
}
