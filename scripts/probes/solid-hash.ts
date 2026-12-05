// Hashes solidPlacement output (colliders + instance transforms) for every map: guards the sim against
// scenery rule changes.   node scripts/run-ts.mjs scripts/probes/solid-hash.ts
import { NullEngine, Scene } from "@babylonjs/core";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { solidPlacement } from "../../src/scenery/Placement";
import { Track } from "../../src/track/Track";

function fnv(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16);
}

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }) {
  for (const id of ["test-oval", "pinewood-ridge", "sunset-canyon"]) {
    const map = getMap(id)!;
    const scene = new Scene(new NullEngine());
    await initPhysics(scene, wasmBinary);
    const track = new Track(scene, map, { lite: true });
    const sp = solidPlacement(track, map, (x, z) => track.terrain.terrainHeight(x, z));
    const f = (n: number): string => n.toFixed(4);
    const obs = sp.obstacles.map((o) => `${o.kind},${f(o.x)},${f(o.y)},${f(o.z)},${f(o.radius)},${f(o.height)},${o.halfAlong ?? ""},${o.length ?? ""},${o.heading ?? ""}`).join("|");
    const inst = sp.instances.map((i) => `${f(i.x)},${f(i.y)},${f(i.z)},${f(i.yaw)},${f(i.scale)}`).join("|");
    console.log(`${id}: n=${sp.obstacles.length} obstacles=${fnv(obs)} instances=${fnv(inst)} trackObstacles=${fnv(track.obstacles.map((o) => `${o.kind},${f(o.x)},${f(o.z)},${f(o.radius)}`).join("|"))}`);
    scene.dispose();
  }
}
