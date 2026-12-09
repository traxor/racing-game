// Prints where world points lie on a map's track (arc, lateral, local half-width, terrain height, water depth).
//   node scripts/run-ts.mjs scripts/probes/whereOnTrack.ts <mapId> x,z [x,z ...]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const map = getMap(args[0]!)!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, map, { lite: true });
  for (const a of args.slice(1)) {
    const [x, z] = a.split(",").map(Number) as [number, number];
    const n = track.nearest(new Vector3(x, 0, z));
    const h = track.terrain.terrainHeight(x, z);
    const wl = map.terrain.waterLevel;
    console.log(
      `${a}: arc ${(n.progress * track.length).toFixed(1)}  lateral ${n.lateral.toFixed(1)}  hw ${track.halfWidthAt(n.index).toFixed(2)}  ground ${h.toFixed(2)}` +
        (wl !== undefined ? `  depth ${(wl - h).toFixed(2)}` : ""),
    );
  }
  if (process.env.GATES) for (const [i, c] of track.checkpoints.entries()) console.log(`gate ${i} at ${c.distance.toFixed(0)}`);
  scene.dispose();
}
