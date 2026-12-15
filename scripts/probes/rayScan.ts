// Ground height profile along a line: node scripts/run-ts.mjs scripts/probes/rayScan.ts x0 z0 x1 z1 [step] [map]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [x0, z0, x1, z1] = args.slice(0, 4).map(Number) as [number, number, number, number];
  const step = Number(args[4] ?? "1");
  const s = await RaceSession.create({ engine: new NullEngine(), map: getMap(args[5] ?? "thames-reach")!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, racers: packSpecs().slice(0, 1), gridSeed: 1 });
  const pe = s.scene.getPhysicsEngine() as unknown as { raycastToRef(a: Vector3, b: Vector3, r: PhysicsRaycastResult, q?: { collideWith?: number }): void };
  const len = Math.hypot(x1 - x0, z1 - z0);
  const ray = new PhysicsRaycastResult();
  const out: string[] = [];
  for (let d = 0; d <= len; d += step) {
    const x = x0 + ((x1 - x0) * d) / len;
    const z = z0 + ((z1 - z0) * d) / len;
    const from = new Vector3(x, 6, z);
    const to = new Vector3(x, -6, z);
    ray.reset(from, to);
    pe.raycastToRef(from, to, ray);
    out.push(`${x.toFixed(1)},${z.toFixed(1)}: ${ray.hasHit ? ray.hitPointWorld.y.toFixed(2) + " " + ((ray as unknown as { body?: { transformNode?: { name?: string } } }).body?.transformNode?.name ?? "?") : "-"}`);
  }
  console.log(out.join("\n"));
  s.dispose();
}
