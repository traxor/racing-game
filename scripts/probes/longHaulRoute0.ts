import { LONG_HAUL_WAYPOINTS, LONG_HAUL_DSL_LENGTH, LONG_HAUL_FILLET_WARNINGS, lapAfter, LONG_HAUL_CONTROL_POINTS } from "../../src/maps/longHaulRoute";
import { TrackSpline } from "../../src/track/TrackSpline";
export default async function (): Promise<void> {
  console.log("dsl length", LONG_HAUL_DSL_LENGTH.toFixed(0), "warnings", LONG_HAUL_FILLET_WARNINGS);
  for (const w of LONG_HAUL_WAYPOINTS) console.log(w[0].padEnd(10), lapAfter(w[0]).toFixed(0).padStart(6), "y", w[4]);
  const sp = new TrackSpline(LONG_HAUL_CONTROL_POINTS, 7);
  let maxSlope = 0, at = 0, minR = 1e9, rAt = 0;
  for (let k = 0; k < sp.count; k++) {
    const s = Math.abs(sp.py[sp.wrap(k + 1)]! - sp.py[k]!) / sp.ds;
    if (s > maxSlope) { maxSlope = s; at = k * sp.ds; }
    const r = 1 / Math.max(Math.abs(sp.curvature[k]!), 1e-9);
    if (r < minR) { minR = r; rAt = k * sp.ds; }
  }
  console.log("spline", sp.length.toFixed(0), "maxSlope", (maxSlope * 100).toFixed(1), at.toFixed(0), "minR", minR.toFixed(0), rAt.toFixed(0));
}
