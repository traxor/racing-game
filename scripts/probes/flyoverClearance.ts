// Menu flyover vs city buildings: samples the Backdrop3D camera path (same formula as Backdrop3D.update) over a
// full lap and reports the closest approach to a building box (negative = inside).
//   node scripts/run-ts.mjs scripts/probes/flyoverClearance.ts [mapId=city-test]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { orientedBoxDistance } from "../../src/track/City";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const map = getMap(args[0] ?? "city-test")!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, map, { lite: true });
  const city = track.city!;
  let worst = Infinity;
  let at = "";
  for (let s = 0; s < track.length; s += 1) {
    for (const ph of [-1, 1]) {
      let lateral = (track.halfWidth + 3) * (1 + 0.25 * ph);
      const idx = track.nearest(track.spotAt(s, 0).position).index;
      lateral = Math.min(lateral, track.halfWidthAt(idx) + map.city!.sidewalk - 1.5);
      const p = track.spotAt(s, lateral).position;
      for (const b of city.buildings) {
        const d = orientedBoxDistance(p.x, p.z, b.x, b.z, b.halfWidth, b.halfDepth, b.heading);
        if (d < worst) {
          worst = d;
          at = `s=${s} lateral=${lateral.toFixed(1)} (${p.x.toFixed(1)}, ${p.z.toFixed(1)})`;
        }
      }
    }
  }
  console.log(`closest flyover camera approach to a building: ${worst.toFixed(2)} m at ${at}`);
  scene.dispose();
}
