import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { PhysicsShapeHeightField } from "@babylonjs/core/Physics/v2/physicsShape";
import { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { PhysicsEngine } from "@babylonjs/core/Physics/v2/physicsEngine";
import { initPhysics, stepPhysics } from "../../src/core/Physics";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }) {
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const N = 5; // samples
  const size = 40; // metres, -20..20
  // ideal value at sample (ix, iz) at x=-20+ix*10, z=-20+iz*10: 100*ix + iz  (distinguishes axes)
  const val = (ix: number, iz: number): number => 10 * ix + iz;
  const data = new Float32Array(N * N);
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) data[a * N + b] = val(a, b); // naive: data[ix*N+iz]
  const node = new TransformNode("hf", scene);
  const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, scene);
  body.shape = new PhysicsShapeHeightField(size, size, N, N, data, scene);
  stepPhysics(scene, 1 / 60);
  const pe = scene.getPhysicsEngine() as PhysicsEngine & { raycastToRef(f: Vector3, t: Vector3, r: PhysicsRaycastResult): void };
  const res = new PhysicsRaycastResult();
  for (let ix = 0; ix < N; ix++) {
    let line = "";
    for (let iz = 0; iz < N; iz++) {
      const x = -20 + ix * 10 + (ix === N - 1 ? -0.01 : 0.01);
      const z = -20 + iz * 10 + (iz === N - 1 ? -0.01 : 0.01);
      res.reset();
      pe.raycastToRef(new Vector3(x, 200, z), new Vector3(x, -200, z), res);
      line += (res.hasHit ? res.hitPointWorld.y.toFixed(1) : "miss").padStart(6);
    }
    console.log(`x=${-20 + ix * 10}: ` + line + `   (expected naive data[ix*N+iz] = ` + Array.from({ length: N }, (_, iz) => val(ix, iz)).join(",") + ")");
  }
}
