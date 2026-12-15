// Solid obstacles within r metres of a world point: node scripts/run-ts.mjs scripts/probes/obstaclesNear.ts x z r [map]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [x = "0", z = "0", r = "20", map = "thames-reach"] = args;
  const s = await RaceSession.create({ engine: new NullEngine(), map: getMap(map)!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, racers: packSpecs().slice(0, 1), gridSeed: 1 });
  for (const o of s.track.obstacles) {
    if (Math.hypot(o.x - Number(x), o.z - Number(z)) > Number(r) + (o.radius ?? 0)) continue;
    const nr = s.track.nearest({ x: o.x, y: o.y, z: o.z } as never);
    console.log(JSON.stringify({ arc: +(nr.progress * s.track.length).toFixed(0), lat: +nr.lateral.toFixed(1), hw: +s.track.halfWidthAt(nr.index).toFixed(1), ...o }));
  }
  s.dispose();
}
