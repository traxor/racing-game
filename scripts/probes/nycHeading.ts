// Manual probe: road heading (deg) by lap distance on the Five Boroughs control spline.
//   node scripts/run-ts.mjs scripts/probes/nycHeading.ts <fromM> <toM> <stepM>
import { FIVE_BOROUGHS } from "../../src/maps/fiveBoroughs";
import { TrackSpline } from "../../src/track/TrackSpline";

export default function ({ args }: { args: string[] }): void {
  const [from = "19600", to = "19900", step = "20"] = args;
  const sp = new TrackSpline(FIVE_BOROUGHS.controlPoints, FIVE_BOROUGHS.halfWidth);
  let prev = NaN;
  for (let s = Number(from); s < Number(to); s += Number(step)) {
    const f = sp.frame(s);
    const h = (Math.atan2(f.tx, f.tz) * 180) / Math.PI;
    const turn = Number.isNaN(prev) ? 0 : ((h - prev + 540) % 360) - 180;
    prev = h;
    console.log("H", s, h.toFixed(0), "turn", turn.toFixed(0), "hw", f.hw.toFixed(1), "y", f.y.toFixed(1));
  }
}
