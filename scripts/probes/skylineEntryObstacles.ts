// Solid obstacles beside a lap-distance window of a map: node scripts/run-ts.mjs scripts/probes/skylineEntryObstacles.ts <d0> <d1> [map]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [d0 = "2200", d1 = "2250", map = "skyline-loop"] = args;
  const s = await RaceSession.create({ engine: new NullEngine(), map: getMap(map)!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, racers: packSpecs().slice(0, 1), gridSeed: 1 });
  const L = s.track.length;
  for (const o of s.track.obstacles) {
    const nr = s.track.nearest({ x: o.x, y: o.y, z: o.z } as never);
    const d = nr.progress * L;
    if (d >= Number(d0) && d <= Number(d1) && Math.abs(nr.lateral) < 30) console.log(JSON.stringify({ d: +d.toFixed(0), lat: +nr.lateral.toFixed(1), ...o }));
  }
  console.log("bridges", JSON.stringify(s.track.bridges), "length", L.toFixed(1));
  for (let d = Number(d0); d <= Number(d1); d += 5) {
    const sp = s.track.spotAt(d, 0, 0);
    const i = s.track.nearest(sp.position).index;
    console.log(d, "hw", s.track.halfWidthAt(i).toFixed(2), "y", sp.position.y.toFixed(2));
  }
  s.dispose();
}
