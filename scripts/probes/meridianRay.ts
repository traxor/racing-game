// Havok raycast along a line against everything: node scripts/run-ts.mjs scripts/probes/meridianRay.ts <x0> <z0> <x1> <z1> <y>
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [x0 = "760", z0 = "-390", x1 = "650", z1 = "-390", y = "1"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("meridian-international")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "a", control: "external", carClass: "striker" }],
  });
  const eng = s.scene.getPhysicsEngine()!;
  const res = new PhysicsRaycastResult();
  eng.raycastToRef(new Vector3(Number(x0), Number(y), Number(z0)), new Vector3(Number(x1), Number(y), Number(z1)), res);
  console.log("body", (res.body as unknown as { transformNode?: { name?: string } } | undefined)?.transformNode?.name, "hit", res.hasHit, res.hitPointWorld.toString(), "normal", res.hitNormalWorld.toString());
  s.dispose();
}
