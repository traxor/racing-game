// Manual probe: which landmark colliders come within 1 m of the Five Boroughs road (node scripts/run-ts.mjs scripts/probes/nycClear.ts).
import { FIVE_BOROUGHS, NYC_LENGTH, NYC_ROAD_SPEC } from "../../src/maps/fiveBoroughs";
import { roadPoseAt } from "../../src/maps/roadDsl";
import { landmarkBoxes } from "../../src/track/landmarks";

const seen = new Set<string>();
for (const spec of FIVE_BOROUGHS.city?.landmarks ?? []) {
  if (spec.kind.endsWith("Deck")) continue;
  for (const b of landmarkBoxes(spec)) {
    for (let s = 0; s < NYC_LENGTH; s += 4) {
      const p = roadPoseAt(NYC_ROAD_SPEC, s);
      const dx = p.x - b.x;
      const dz = p.z - b.z;
      const c = Math.cos(b.heading);
      const sn = Math.sin(b.heading);
      const u = dx * c - dz * sn;
      const v = dx * sn + dz * c;
      const gap = Math.hypot(Math.max(Math.abs(u) - b.halfWidth, 0), Math.max(Math.abs(v) - b.halfDepth, 0)) - 8;
      if (gap < 1 && !seen.has(spec.kind)) {
        seen.add(spec.kind);
        console.log(spec.kind, "gap", gap.toFixed(1), "at s", s, "box", b.x.toFixed(0), b.z.toFixed(0), b.halfWidth.toFixed(1), b.halfDepth.toFixed(1));
      }
    }
  }
}
