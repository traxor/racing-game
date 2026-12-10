// Track create -> dispose -> create leaves nothing behind (meshes, materials, nodes, physics bodies/shapes).
//   node scripts/run-ts.mjs scripts/probes/track-lifecycle.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics, stepPhysics } from "../../src/core/Physics";
import { MAPS } from "../../src/maps";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }) {
  let fails = 0;
  const scene = new Scene(new NullEngine());
  const plugin = (await initPhysics(scene, wasmBinary)) as unknown as { _bodies: Map<unknown, unknown>; _shapes: Map<unknown, unknown> };
  const counts = () => ({
    meshes: scene.meshes.length,
    materials: scene.materials.length,
    nodes: scene.transformNodes.length,
    bodies: plugin._bodies.size,
    shapes: plugin._shapes.size,
    observers: scene.onBeforeRenderObservable.observers.length + scene.onDisposeObservable.observers.length,
  });
  const base = counts();
  console.log("baseline", JSON.stringify(base));
  for (const map of MAPS) {
    for (const lite of [true, false]) {
      const t1 = new Track(scene, map, { lite });
      stepPhysics(scene, 1 / 60);
      const during = counts();
      t1.dispose();
      const after1 = counts();
      const t2 = new Track(scene, map, { lite });
      const during2 = counts();
      t2.dispose();
      const after2 = counts();
      const same = JSON.stringify(during) === JSON.stringify(during2);
      const clean = JSON.stringify(after1) === JSON.stringify(base) && JSON.stringify(after2) === JSON.stringify(base);
      if (!same || !clean) fails++;
      console.log(`${same && clean ? "PASS" : "FAIL"}  ${map.id} lite=${lite}: during ${JSON.stringify(during)} | after dispose ${JSON.stringify(after1)}`);
    }
  }
  console.log(fails === 0 ? "all clean" : `${fails} FAILED`);
  process.exitCode = fails === 0 ? 0 : 1;
}
