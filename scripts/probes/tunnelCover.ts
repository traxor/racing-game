// Frostline tunnel: builds the Track (full visuals on a NullEngine) and prints the cap thickness over the arch along the
// tunnel, the carve and the tube's mesh counts.
//   node scripts/run-ts.mjs scripts/probes/tunnelCover.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";
import { tunnelCoverStats } from "../../src/debug/unitChecksTunnel";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }): Promise<void> {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  await initPhysics(scene, wasmBinary);
  const map = getMap("frostline-pass")!;
  const t0 = performance.now();
  const track = new Track(scene, map, { lite: false });
  console.log("track built in", (performance.now() - t0).toFixed(0), "ms");
  console.log("heights length", track.terrain.heights.length, "res", track.terrain.resolution, "cell", track.terrain.cell);
  console.log(JSON.stringify(tunnelCoverStats(track, map)));
  console.log("meshes", scene.meshes.map((m) => `${m.name}:${m.getTotalVertices()}`).filter((s) => /tunnel/.test(s)).join(" "));
  track.dispose();
  scene.dispose();
}
