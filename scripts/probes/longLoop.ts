// Prints the long-test loop's length, extent, curvature radii and the straightest 500 m (a start line candidate).
//   node scripts/run-ts.mjs scripts/probes/longLoop.ts
import { LONG_TEST_LOOP } from "../../src/maps/longTest";
import { generateLoop } from "../../src/maps/longLoop";
import { TrackSpline } from "../../src/track/TrackSpline";

export default async function (): Promise<void> {
  const loop = generateLoop(LONG_TEST_LOOP);
  const sp = new TrackSpline(loop.points, 7);
  let ext = 0;
  for (let k = 0; k < sp.count; k++) ext = Math.max(ext, Math.abs(sp.px[k]!), Math.abs(sp.pz[k]!));
  let minR = Infinity;
  const hist: Record<string, number> = {};
  for (let k = 0; k < sp.count; k++) {
    const r = 1 / Math.max(Math.abs(sp.curvature[k]!), 1e-9);
    minR = Math.min(minR, r);
    const bin = r < 60 ? "<60" : r < 100 ? "<100" : r < 200 ? "<200" : r < 400 ? "<400" : ">=400";
    hist[bin] = (hist[bin] ?? 0) + 1;
  }
  const win = Math.round(250 / sp.ds);
  let best = 0;
  let bestK = 0;
  for (let k = 0; k < sp.count; k++) {
    let m = Infinity;
    for (let d = -win; d <= win; d++) m = Math.min(m, 1 / Math.max(Math.abs(sp.curvature[sp.wrap(k + d)]!), 1e-9));
    if (m > best) {
      best = m;
      bestK = k;
    }
  }
  let maxSlope = 0;
  for (let k = 0; k < sp.count; k++) maxSlope = Math.max(maxSlope, Math.abs(sp.py[sp.wrap(k + 1)]! - sp.py[k]!) / sp.ds);
  console.log(
    `loop ${loop.points.length} points, polyline ${loop.length.toFixed(0)} m, spline ${sp.length.toFixed(0)} m, frames ${sp.count}, extent ${ext.toFixed(0)} m`,
  );
  console.log(`min radius ${minR.toFixed(0)} m, histogram`, hist, `max slope ${(maxSlope * 100).toFixed(1)}%`);
  console.log(`straightest 500 m: starts at arc ${(bestK * sp.ds).toFixed(0)} (min radius ${best.toFixed(0)} m)`);
}
