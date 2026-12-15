// Where the Tower Bridge event leaves are against the landmark: node scripts/run-ts.mjs scripts/probes/tbPose.ts
import { THAMES_REACH, THAMES_ROAD_SPEC } from "../../src/maps/thamesReach";
import { roadPoseAt } from "../../src/maps/roadDsl";

export default async function (): Promise<void> {
  const ev = THAMES_REACH.events![0]!;
  const lm = THAMES_REACH.city!.landmarks!.find((l) => l.kind === "towerBridge")!;
  console.log("landmark", lm.x, lm.z, "heading", lm.heading, "halfWidth", lm.halfWidth, "halfDepth", lm.halfDepth, "passage", (lm as { passage?: number }).passage, "scale", lm.heightScale);
  console.log("event arc", JSON.stringify(ev.arc), "leafM", (ev as { leafM?: number }).leafM, "widthM", (ev as { widthM?: number }).widthM);
  const e = ev.arc as { from: number; to: number };
  for (const d of [e.from - 20, e.from, (e.from + e.to) / 2, e.to, e.to + 20]) {
    const q = roadPoseAt(THAMES_ROAD_SPEC, d);
    const dx = q.x - lm.x;
    const dz = q.z - lm.z;
    const c = Math.cos(lm.heading);
    const s = Math.sin(lm.heading);
    console.log(d.toFixed(0), q.x.toFixed(1), q.z.toFixed(1), "model u", (dx * c - dz * s).toFixed(1), "v", (dx * s + dz * c).toFixed(1));
  }
}
