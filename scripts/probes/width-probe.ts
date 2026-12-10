// Prints, every 25 m of a map's lap, the road half-width, height, curvature radius and what lies beside the road
// (water within 40 m, the nearest other road stretch), to place width sections (docs/PLAN-v3-maps.md WP1).
//   node scripts/run-ts.mjs scripts/probes/width-probe.ts <mapId> [dslOffset]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const map = getMap(args[0] ?? "pinewood-ridge")!;
  const off = Number(args[1] ?? 0); // DSL arc length of lap distance 0 (startAt)
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, map, { lite: true });
  const sp = track.spline;
  const water = map.terrain.waterLevel;
  for (let d = 0; d < sp.length; d += 25) {
    const f = sp.frame(d);
    const k = sp.curvature[Math.round(d / sp.ds) % sp.count]!;
    let wet = "";
    if (water !== undefined) {
      for (const side of [-1, 1]) {
        for (let lat = f.hw + 2; lat < f.hw + 40; lat += 2) {
          const h = track.terrain.terrainHeight(f.x + f.rx * lat * side, f.z + f.rz * lat * side);
          if (h < water) {
            wet += `${side < 0 ? "L" : "R"}water@${lat.toFixed(0)} `;
            break;
          }
        }
      }
    }
    const dsl = (d + off) % sp.length;
    console.log(
      `lap ${d.toFixed(0).padStart(5)}  dsl ${dsl.toFixed(0).padStart(5)}  hw ${f.hw.toFixed(2)}  y ${f.y.toFixed(1).padStart(6)}  R ${k ? (1 / Math.abs(k)).toFixed(0) : "inf"}  ${wet}`,
    );
  }
  scene.dispose();
}
