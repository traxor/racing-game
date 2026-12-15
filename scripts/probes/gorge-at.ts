// Lap distance and lateral of a world point on iron-gorge: node scripts/run-ts.mjs scripts/probes/gorge-at.ts <x> <z>
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("iron-gorge")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    racers: [{ name: "b", control: "ai", carClass: "striker" as never, ai: { difficulty: "expert" as never } }],
  });
  for (let k = 0; k + 1 < args.length; k += 2) {
    const n = s.track.nearest({ x: Number(args[k]), y: 0, z: Number(args[k + 1]) } as never);
    console.log(args[k], args[k + 1], "arc", (n.progress * s.track.length).toFixed(0), "lat", n.lateral.toFixed(1));
  }
}
