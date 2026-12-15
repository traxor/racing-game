// Prints the jump plans of a map: node scripts/run-ts.mjs scripts/probes/jumpState.ts <map>
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(args[0] ?? "thames-reach")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    racers: [{ name: "b", control: "ai", carClass: "striker", ai: { difficulty: "expert" } }],
  });
  console.log(JSON.stringify(s.debug.jumps(), null, 1));
  console.log(JSON.stringify(s.track.jumps.map((j) => ({ ...j, frame: undefined })), null, 1));
  s.dispose();
}
