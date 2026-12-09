// Placement counts per kind (and timing) for a map at given grass/foliage densities.
//   node scripts/run-ts.mjs scripts/probes/foliage-counts.ts [mapId] [grassDensity] [foliageDensity]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { GRAPHICS_PRESETS } from "../../src/app/GraphicsConfig";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { placeScenery } from "../../src/scenery/Placement";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const map = getMap(args[0] ?? "pinewood-ridge")!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, map, { lite: true });
  const g = { ...GRAPHICS_PRESETS.high, grassDensity: Number(args[1] ?? 1), foliageDensity: Number(args[2] ?? 1) };
  const t0 = performance.now();
  const r = placeScenery(track, map, g, (x, z) => track.terrain.terrainHeight(x, z));
  console.log(`${map.id} placed in ${(performance.now() - t0).toFixed(0)} ms`);
  for (const [k, l] of r) console.log(`  ${k}: ${l.length}`);
}
