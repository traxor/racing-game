// Meshes whose bounds contain a point: node scripts/run-ts.mjs scripts/probes/meshAt.ts x z [r]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const x = Number(args[0]);
  const z = Number(args[1]);
  const r = Number(args[2] ?? "3");
  const s = await RaceSession.create({ engine: new NullEngine(), map: getMap("thames-reach")!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, racers: packSpecs().slice(0, 1), gridSeed: 1 });
  for (const nd of s.scene.getNodes()) {
    const p = (nd as unknown as { position?: { x: number; y: number; z: number } }).position;
    if (p && Math.hypot(p.x - x, p.z - z) < r + 2) console.log("node", nd.name, p.x.toFixed(1), p.y.toFixed(1), p.z.toFixed(1), "phys", !!(nd as unknown as { physicsBody?: unknown }).physicsBody);
  }
  for (const m of s.scene.meshes) {
    m.computeWorldMatrix(true);
    const b = m.getBoundingInfo().boundingBox;
    const lo = b.minimumWorld;
    const hi = b.maximumWorld;
    if (hi.x - lo.x > 400 || hi.z - lo.z > 400) continue;
    if (x + r < lo.x || x - r > hi.x || z + r < lo.z || z - r > hi.z) continue;
    console.log(m.name, lo.x.toFixed(1), lo.y.toFixed(1), lo.z.toFixed(1), "..", hi.x.toFixed(1), hi.y.toFixed(1), hi.z.toFixed(1), "phys", !!m.physicsBody);
  }
  s.dispose();
}
