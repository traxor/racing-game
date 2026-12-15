// Compares the road surface and the terrain along a lap range of iron-gorge: node scripts/run-ts.mjs scripts/probes/gorge-road-check.ts <from> <to> [step]
import { runSync } from "../../src/core/slicing";
import { getMap } from "../../src/maps";
import { jumpTerrainRanges } from "../../src/track/jumps";
import { hashString, terrainHeightsGen, terrainSampler } from "../../src/track/Terrain";
import { TrackSpline } from "../../src/track/TrackSpline";

export default async function (ctx: { args: string[] }): Promise<void> {
  const [from = "0", to = "100", step = "5"] = ctx.args;
  const map = getMap("iron-gorge")!;
  const spline = new TrackSpline(map.controlPoints, map.halfWidth);
  const bridges = [...(map.bridges ?? []), ...jumpTerrainRanges(map)];
  const heights = runSync(terrainHeightsGen(map.terrain, spline, bridges, hashString(map.id), map.tunnels));
  const sample = terrainSampler(map.terrain, heights);
  for (let s = Number(from); s <= Number(to); s += Number(step)) {
    const f = spline.frame(s);
    let line = `s ${s} y ${f.y.toFixed(2)} hw ${f.hw.toFixed(1)}:`;
    for (const l of [-14, -10, -6, -3, 0, 3, 6, 10, 14]) {
      const x = f.x + Math.cos(f.heading) * l;
      const z = f.z - Math.sin(f.heading) * l;
      line += ` ${(sample(x, z) - f.y).toFixed(1).padStart(5)}`;
    }
    console.log(line);
  }
}
