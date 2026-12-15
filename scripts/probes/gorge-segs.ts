// Lap distances where iron-gorge's road segments start: node scripts/run-ts.mjs scripts/probes/gorge-segs.ts
import { IRON_GORGE_ROAD_SPEC } from "../../src/maps/ironGorge";

export default async function (): Promise<void> {
  let s = 0;
  const start = IRON_GORGE_ROAD_SPEC.startAt ?? 0;
  const len = IRON_GORGE_ROAD_SPEC.segments.reduce((a, g) => a + ("straight" in g ? g.straight : Math.abs(g.turn) * (Math.PI / 180) * g.radius), 0);
  for (const g of IRON_GORGE_ROAD_SPEC.segments) {
    const l = "straight" in g ? g.straight : Math.abs(g.turn) * (Math.PI / 180) * g.radius;
    const lap = (((s - start) % len) + len) % len;
    console.log(lap.toFixed(0).padStart(5), "straight" in g ? `straight ${g.straight}` : `turn ${g.turn} R${g.radius}`);
    s += l;
  }
}
