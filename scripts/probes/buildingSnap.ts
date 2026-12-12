// Snapped building pairs per map, and the buildings near a point.
//   node scripts/run-ts.mjs scripts/probes/buildingSnap.ts stockholm [x z]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { boxCorners } from "../../src/track/City";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const map = getMap(args[0] ?? "stockholm")!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, map, { lite: true });
  const city = track.city!;
  console.log(`${map.id}: buildings ${city.buildings.length}, snap ${JSON.stringify(city.footprintStats?.snap)}`);
  if (args[1] !== undefined) {
    const px = Number(args[1]);
    const pz = Number(args[2]);
    for (const o of track.obstacles) {
      if (Math.hypot(o.x - px, o.z - pz) > 120) continue;
      console.log(
        `obstacle ${o.kind} (${o.x.toFixed(2)},${o.z.toFixed(2)}) r ${o.radius.toFixed(2)} hAlong ${o.halfAlong?.toFixed(2)} heading ${(((o.heading ?? 0) * 180) / Math.PI).toFixed(2)} h ${o.height}`,
      );
    }
    for (const b of city.buildings) {
      if (Math.hypot(b.x - px, b.z - pz) > 90) continue;
      const c = boxCorners(b)
        .map(([x, z]) => `(${x.toFixed(3)},${z.toFixed(3)})`)
        .join(" ");
      console.log(
        `b (${b.x.toFixed(2)},${b.z.toFixed(2)}) h ${((b.heading * 180) / Math.PI).toFixed(2)} hw ${b.halfWidth.toFixed(2)} hd ${b.halfDepth.toFixed(2)} ${c}`,
      );
    }
  }
  scene.dispose();
}
