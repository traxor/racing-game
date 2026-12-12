// Road edge / obstacles along an arc range at a lateral offset: node scripts/run-ts.mjs scripts/probes/aiEdge.ts <map> <s0> <s1> <lateral>
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map, s0, s1, lat] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map!)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: packSpecs(),
    gridSeed: 1,
  });
  const tr = s.track;
  for (let a = Number(s0); a <= Number(s1); a += 5) {
    const sp = tr.spotAt(a, Number(lat));
    const idx = Math.round((a / tr.length) * tr.waypoints.length);
    const near = tr.obstacles
      .filter((o) => Math.hypot(o.x - sp.position.x, o.z - sp.position.z) < 12)
      .map((o) => JSON.stringify(o).slice(0, 80));
    console.log(`s${a} hw ${tr.halfWidthAt(idx).toFixed(1)} dRoad ${tr.distanceToRoad(sp.position.x, sp.position.z).toFixed(1)} ${near.join(" ")}`);
  }
  s.dispose();
}
