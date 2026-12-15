// Manual probe: for arcs on the DUMBO cobbles, how many separate road stretches a train's swept line meets
// (the crossing +-REACH m along the perpendicular rotated by `off` degrees). node scripts/run-ts.mjs scripts/probes/nycRail.ts
import { NYC_LENGTH, NYC_ROAD_SPEC, nycWpArc } from "../../src/maps/fiveBoroughs";
import { roadPoseAt } from "../../src/maps/roadDsl";

const REACH = 45 + 140;
const samples: { s: number; x: number; z: number }[] = [];
for (let s = 0; s < NYC_LENGTH; s += 4) {
  const p = roadPoseAt(NYC_ROAD_SPEC, s);
  samples.push({ s, x: p.x, z: p.z });
}
const a0 = nycWpArc("dWash2");
const a1 = nycWpArc("dProspect");
for (let a = a0; a < a1; a += 20) {
  const c = roadPoseAt(NYC_ROAD_SPEC, a);
  for (const off of [-60, -40, -20, 0, 20, 40, 60]) {
    const h = c.heading + Math.PI / 2 + (off * Math.PI) / 180;
    const dx = Math.sin(h);
    const dz = Math.cos(h);
    const hits: number[] = [];
    for (const q of samples) {
      const u = (q.x - c.x) * dx + (q.z - c.z) * dz;
      if (Math.abs(u) > REACH) continue;
      const lat = Math.abs(-(q.x - c.x) * dz + (q.z - c.z) * dx);
      if (lat < 9) hits.push(q.s);
    }
    // clusters: arcs more than 30 m apart
    let clusters = 0;
    let prev = -1e9;
    for (const s of hits) {
      if (s - prev > 30) clusters++;
      prev = s;
    }
    console.log("arc", a.toFixed(0), "off", off, "clusters", clusters);
  }
}
void NYC_LENGTH;
