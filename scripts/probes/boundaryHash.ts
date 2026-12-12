// Hashes every map's boundary contours (to check that a Boundary.ts speed-up leaves them unchanged) and times them.
//   node scripts/run-ts.mjs scripts/probes/boundaryHash.ts
import "../../src/babylonSideEffects";
import { ALL_MAPS } from "../../src/maps";
import { prepareTrack } from "../../src/track/Track";
import { runSync } from "../../src/core/slicing";

export default async function () {
  for (const map of ALL_MAPS) {
    const t = performance.now();
    const prep = runSync(prepareTrack(map));
    let h = 0;
    let n = 0;
    for (const c of prep.boundary)
      for (const p of c) {
        h = (h * 31 + Math.round(p.x * 1000) + 7 * Math.round(p.z * 1000)) | 0;
        n++;
      }
    console.log(map.id.padEnd(18), String(n).padStart(6), "pts hash", h, (performance.now() - t).toFixed(0), "ms");
  }
}
