// Headless cost breakdown of a long map's load: spline, tiled heights, boundary, solid placement, the Track constructor
// (terrain colliders, road, walls), scenery placement, racing line. Also heap, triangle and Havok shape counts.
//   node scripts/run-ts.mjs scripts/probes/longProfile.ts [mapId]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { GRAPHICS_PRESETS } from "../../src/app/GraphicsConfig";
import { racingLine } from "../../src/ai/RacingLine";
import { initPhysics } from "../../src/core/Physics";
import { runSync } from "../../src/core/slicing";
import { getMap } from "../../src/maps";
import { placeScenery } from "../../src/scenery/Placement";
import { hashString } from "../../src/track/Terrain";
import { tiledHeightsGen, lodTriangles } from "../../src/track/TerrainTiles";
import { Track, prepareTrack } from "../../src/track/Track";
import { TrackSpline } from "../../src/track/TrackSpline";

const ms = (t: number): string => `${(performance.now() - t).toFixed(0)} ms`;
const mb = (): string => `${(process.memoryUsage().heapUsed / 1048576).toFixed(0)} MB`;

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const map = getMap(args[0] ?? "long-test")!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  console.log(`${map.id}: heap at start ${mb()}`);
  let t = performance.now();
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  console.log(`spline ${ms(t)} (${sp.count} frames, ${sp.length.toFixed(0)} m)`);
  if (map.terrain.tiles) {
    t = performance.now();
    const tiled = runSync(tiledHeightsGen(map.terrain, sp, map.bridges ?? [], hashString(map.id)));
    console.log(`tiled heights ${ms(t)}`);
    let near = 0;
    let verts = 0;
    const lodTris = map.terrain.tiles.lods.map(() => 0);
    for (const tile of tiled.all()) {
      verts += tile.n * tile.n;
      if (tile.near) {
        near++;
        map.terrain.tiles.lods.forEach((c, i) => (lodTris[i]! += lodTriangles(tile.n, Math.round(c / tile.cell))));
      }
    }
    console.log(`  ${tiled.all().length} tiles, ${near} near, ${verts} data vertices; near-tile triangles per LOD ${lodTris.join(" / ")}`);
  }
  t = performance.now();
  const prep = runSync(prepareTrack(map));
  console.log(`prepareTrack ${ms(t)} (heap ${mb()})`);
  t = performance.now();
  const lite = new Track(scene, map, { lite: true }, prep);
  console.log(`Track lite+colliders ${ms(t)} (heap ${mb()})`);
  t = performance.now();
  const line = racingLine(lite);
  console.log(`racingLine ${ms(t)} (${line.n} points)`);
  t = performance.now();
  const placed = placeScenery(lite, map, GRAPHICS_PRESETS.high, (x, z) => lite.terrain.terrainHeight(x, z));
  let n = 0;
  for (const l of placed.values()) n += l.length;
  console.log(`placeScenery ${ms(t)} (${n} instances, ${(n / (lite.length / 1000)).toFixed(0)} per km, heap ${mb()})`);
  const bodies = (scene.getPhysicsEngine() as unknown as { _physicsPlugin?: { world?: unknown } } | null) ? "n/a" : "n/a";
  void bodies;
  lite.dispose();
  const vis = new Track(scene, map, { colliders: false }, prep);
  let meshes = 0;
  let verts = 0;
  for (const m of scene.meshes) {
    meshes++;
    verts += m.getTotalVertices();
  }
  console.log(`visual Track: ${meshes} meshes, ${verts} vertices, heap ${mb()}`);
  vis.dispose();
}
