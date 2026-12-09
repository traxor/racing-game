// Stockholm (registered map): layout timings and the obstacles nearest to the road.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { orientedBoxDistance } from "../../src/track/City";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }) {
  const map = getMap("stockholm")!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  let t0 = performance.now();
  const track = new Track(scene, map, { lite: true });
  console.log(`Track lite ${(performance.now() - t0).toFixed(0)} ms, length ${track.length.toFixed(0)}`);
  const city = track.city!;
  console.log("footprintStats", JSON.stringify(city.footprintStats), "buildings", city.buildings.length, "landmark boxes", city.landmarkBoxes.length);
  // distance from the road centreline to each obstacle box edge minus half width
  const worst: { d: number; what: string }[] = [];
  for (let d = 0; d < track.length; d += 2) {
    const f = track.spline.frame(d);
    for (const o of track.obstacles) {
      if (o.kind !== "building") continue;
      const dist = orientedBoxDistance(f.x, f.z, o.x, o.z, o.radius, o.halfAlong ?? o.radius, o.heading ?? 0) - f.hw;
      if (dist < 3) worst.push({ d: dist, what: `${o.x.toFixed(0)},${o.z.toFixed(0)} hw=${o.radius.toFixed(1)} hd=${(o.halfAlong ?? 0).toFixed(1)} at lap ${d}` });
    }
  }
  worst.sort((a, b) => a.d - b.d);
  console.log(`obstacle edges within 3 m of the road edge: ${worst.length}`);
  for (const w of worst.slice(0, 8)) console.log("  ", w.d.toFixed(2), w.what);
}
