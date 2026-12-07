// Physics rays: node scripts/run-ts.mjs scripts/probes/skylineRay.ts <d> <lateral> <headingOffsetRad> [map]
// A fan of horizontal rays (0.6 m above the road, 8 m long) from a spot, in the road direction plus the heading offset
// and a spread of +-0.3 rad; prints what each hits (collider point).
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [d = "2225", lat = "-7.9", ho = "-0.09", map = "skyline-loop"] = args;
  const s = await RaceSession.create({ engine: new NullEngine(), map: getMap(map)!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, racers: packSpecs().slice(0, 1), gridSeed: 1 });
  const pe = s.scene.getPhysicsEngine()!;
  const a = s.track.spotAt(Number(d), Number(lat), 0);
  for (let k = -3; k <= 3; k++) {
    const h = a.heading + Number(ho) + k * 0.1;
    const pa = new Vector3(a.position.x, a.position.y + 0.6, a.position.z);
    const pb = new Vector3(a.position.x + 8 * Math.sin(h), pa.y, a.position.z + 8 * Math.cos(h));
    const r = pe.raycast(pa, pb);
    console.log("ray", k, r.hasHit ? `hit ${r.hitPointWorld.x.toFixed(2)},${r.hitPointWorld.y.toFixed(2)},${r.hitPointWorld.z.toFixed(2)} dist ${Vector3.Distance(pa, r.hitPointWorld).toFixed(2)} n ${r.hitNormalWorld.x.toFixed(2)},${r.hitNormalWorld.z.toFixed(2)}` : "none");
  }
  console.log("spot", a.position.x.toFixed(2), a.position.y.toFixed(2), a.position.z.toFixed(2), "heading", a.heading.toFixed(3));
  s.dispose();
}
