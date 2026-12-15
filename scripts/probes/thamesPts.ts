// Prints the simplified lap polyline points near a world point: node scripts/run-ts.mjs scripts/probes/thamesPts.ts x z [radius]
import { THAMES_ROAD_SPEC } from "../../src/maps/thamesReach";
import { roadPoseAt, roadLength } from "../../src/maps/roadDsl";

export default async function ({ args }: { args: string[] }): Promise<void> {
  const [x0, z0, r = "120"] = args.map(Number) as [number, number, number?];
  const L = roadLength(THAMES_ROAD_SPEC.segments);
  let prevH = 0;
  for (let d = 0; d < L; d += 2) {
    const p = roadPoseAt(THAMES_ROAD_SPEC, d);
    if (Math.hypot(p.x - x0, p.z - z0) > Number(r)) continue;
    const dh = (((p.heading - prevH + Math.PI * 3) % (Math.PI * 2)) - Math.PI) * (180 / Math.PI);
    console.log(`d ${d.toFixed(0)} x ${p.x.toFixed(1)} z ${p.z.toFixed(1)} heading ${(p.heading * 57.2958).toFixed(1)} dHeading/2m ${dh.toFixed(2)}`);
    prevH = p.heading;
  }
}
