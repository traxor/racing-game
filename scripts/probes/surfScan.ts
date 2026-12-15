// Surface kinds along the lap before / after a course phase: node scripts/run-ts.mjs scripts/probes/surfScan.ts [map] [phase]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const s = await RaceSession.create({ engine: new NullEngine(), map: getMap(args[0] ?? "thames-reach")!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, racers: packSpecs().slice(0, 1), gridSeed: 1 });
  const scan = (): string => {
    let out = "";
    let prev = "";
    for (let d = 0; d < s.track.length; d += 5) {
      const k = String(s.track.surfaceAt(d));
      if (k !== prev) {
        out += ` ${d}:${k}`;
        prev = k;
      }
    }
    return out;
  };
  console.log("before", scan());
  s.debug.firePhase(args[1] ?? "tide");
  console.log("after", scan());
  s.dispose();
}
