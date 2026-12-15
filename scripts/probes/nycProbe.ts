// Manual probe: the Five Boroughs map numbers (node scripts/run-ts.mjs scripts/probes/nycProbe.ts).
import { FIVE_BOROUGHS, NYC_BRIDGE_ARCS, NYC_FILLET_WARNINGS, NYC_JUMP, NYC_LENGTH, NYC_ROAD_SPEC } from "../../src/maps/fiveBoroughs";
import { roadPoseAt } from "../../src/maps/roadDsl";

console.log("lap", NYC_LENGTH.toFixed(0), "fillet warnings", NYC_FILLET_WARNINGS.length);
console.log("bridges", JSON.stringify(NYC_BRIDGE_ARCS));
console.log("jump", JSON.stringify(NYC_JUMP));
for (const b of FIVE_BOROUGHS.branches ?? []) console.log("branch", b.id, b.from.toFixed(0), b.to.toFixed(0), b.points.length);
console.log("rows", FIVE_BOROUGHS.itemRows?.length, "control points", FIVE_BOROUGHS.controlPoints.length);
const pts: { x: number; z: number; s: number }[] = [];
for (let s = 0; s < NYC_LENGTH; s += 6) {
  const p = roadPoseAt(NYC_ROAD_SPEC, s);
  pts.push({ x: p.x, z: p.z, s });
}
const seen = new Set<string>();
for (let i = 0; i < pts.length; i++)
  for (let j = i + 1; j < pts.length; j++) {
    const a = pts[i]!;
    const b = pts[j]!;
    if (Math.abs(a.s - b.s) < 400 || NYC_LENGTH - Math.abs(a.s - b.s) < 400) continue;
    if (Math.hypot(a.x - b.x, a.z - b.z) > 14) continue;
    const key = `${Math.round(a.s / 200)}-${Math.round(b.s / 200)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    console.log("close", a.s, b.s, a.x.toFixed(0), a.z.toFixed(0));
  }
console.log("BB lap", JSON.stringify(NYC_BRIDGE_ARCS.brooklyn));
console.log(
  "rows near the bridges",
  JSON.stringify((FIVE_BOROUGHS.itemRows ?? []).filter((r) => r.distance > 6000 && r.distance < 8200).map((r) => [Math.round(r.distance), r.count])),
);
for (const e of FIVE_BOROUGHS.events ?? []) console.log("event", e.id, JSON.stringify(e.crossings), e.kind === "train" ? JSON.stringify(e.path.map((q) => [Math.round(q.x), Math.round(q.z)])) : "");
