// Prints The Long Haul's route: lap length, the lap distance of each named waypoint, radii, grades and the extent.
//   node scripts/run-ts.mjs scripts/probes/longHaulRoute.ts
import { LONG_HAUL, LONG_HAUL_ANCHORS, LONG_HAUL_LENGTH } from "../../src/maps/longHaul";
import { TrackSpline } from "../../src/track/TrackSpline";

export default async function (): Promise<void> {
  const sp = new TrackSpline(LONG_HAUL.controlPoints, LONG_HAUL.halfWidth);
  let ext = 0;
  let minR = Infinity;
  let minRAt = 0;
  let maxSlope = 0;
  let maxSlopeAt = 0;
  for (let k = 0; k < sp.count; k++) {
    ext = Math.max(ext, Math.abs(sp.px[k]!), Math.abs(sp.pz[k]!));
    const r = 1 / Math.max(Math.abs(sp.curvature[k]!), 1e-9);
    if (r < minR) {
      minR = r;
      minRAt = k * sp.ds;
    }
    const s = Math.abs(sp.py[sp.wrap(k + 1)]! - sp.py[k]!) / sp.ds;
    if (s > maxSlope) {
      maxSlope = s;
      maxSlopeAt = k * sp.ds;
    }
  }
  console.log(`length spline ${sp.length.toFixed(0)} m, LONG_HAUL_LENGTH ${LONG_HAUL_LENGTH.toFixed(0)} m, extent ${ext.toFixed(0)} m`);
  console.log(`min radius ${minR.toFixed(0)} m at ${minRAt.toFixed(0)}, max slope ${(maxSlope * 100).toFixed(1)}% at ${maxSlopeAt.toFixed(0)}`);
  for (const [name, d] of Object.entries(LONG_HAUL_ANCHORS)) {
    const f = sp.frame(Math.min(sp.length - 1, d));
    console.log(`${name.padEnd(14)} lap ${d.toFixed(0).padStart(6)}  x ${f.x.toFixed(0).padStart(6)} z ${f.z.toFixed(0).padStart(6)} y ${f.y.toFixed(0).padStart(4)}`);
  }
  // 500 m profile
  let line = "";
  for (let d = 0; d < sp.length; d += 500) line += `${(d / 1000).toFixed(1)}km:${sp.frame(d).y.toFixed(0)} `;
  console.log(line);
}
