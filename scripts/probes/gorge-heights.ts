// Prints terrain heights at world points. node scripts/run-ts.mjs scripts/probes/gorge-heights.ts "x,z" ...
import { runSync } from "../../src/core/slicing";
import { getMap } from "../../src/maps";
import { jumpTerrainRanges } from "../../src/track/jumps";
import { hashString, terrainHeightsGen, terrainSampler } from "../../src/track/Terrain";
import { TrackSpline } from "../../src/track/TrackSpline";

export default async function (ctx: { args: string[] }): Promise<void> {
  const map = getMap("iron-gorge")!;
  const spline = new TrackSpline(map.controlPoints, map.halfWidth);
  const bridges = [...(map.bridges ?? []), ...jumpTerrainRanges(map)];
  const heights = runSync(terrainHeightsGen(map.terrain, spline, bridges, hashString(map.id), map.tunnels));
  const sample = terrainSampler(map.terrain, heights);
  for (const a of ctx.args) {
    const [x, z] = a.split(",").map(Number) as [number, number];
    console.log(`(${x}, ${z}): ${sample(x, z).toFixed(1)}`);
  }
}
