// Manual probe: triangle and draw-call counts of every New York landmark model, full and low detail
// (node scripts/run-ts.mjs scripts/probes/nyLandmarks.ts).
import { LANDMARK_MATS, buildModel, modelOptions } from "../../src/scenery/LandmarkModels";
import { NEW_YORK_KINDS, NEW_YORK_NOMINAL, NEW_YORK_TIER } from "../../src/track/landmarksNewYork";

export default function main(): void {
  for (const k of NEW_YORK_KINDS) {
    const out: string[] = [];
    for (const detail of [true, false]) {
      const n = NEW_YORK_NOMINAL[k];
      const spec = { kind: k, x: 0, z: 0, heading: 0, halfWidth: n.hw, halfDepth: n.hd, heightScale: 1, passage: 8 };
      const m = buildModel(k, modelOptions(spec, detail));
      let tris = 0;
      let draws = 0;
      for (const mat of LANDMARK_MATS) {
        tris += m[mat].triangles;
        if (m[mat].triangles) draws++;
      }
      out.push(`${tris} tris / ${draws} draws`);
    }
    console.log(k.padEnd(19), NEW_YORK_TIER[k].padEnd(10), out.join("  |  "));
  }
}
