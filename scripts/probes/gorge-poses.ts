// Prints world x / z / heading every 100 m of iron-gorge's DSL path: node scripts/run-ts.mjs scripts/probes/gorge-poses.ts [step]
import { roadLength, roadPoseAt } from "../../src/maps/roadDsl";
import { IRON_GORGE_ROAD_SPEC } from "../../src/maps/ironGorge";
export default async function (ctx: { args: string[] }): Promise<void> {
  const step = Number(ctx.args[0] ?? 100);
  const L = roadLength(IRON_GORGE_ROAD_SPEC.segments);
  for (let s = 0; s <= L; s += step) {
    const p = roadPoseAt(IRON_GORGE_ROAD_SPEC, s);
    console.log(`s ${s} x ${p.x.toFixed(0)} z ${p.z.toFixed(0)} h ${((p.heading * 180) / Math.PI).toFixed(0)}`);
  }
}
