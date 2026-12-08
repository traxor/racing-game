// Frostline tunnel numbers: road path, uncarved ground cover over the tunnel.
//   node scripts/run-ts.mjs scripts/probes/tunnelGeom.ts
import { getMap } from "../../src/maps";
import { TrackSpline } from "../../src/track/TrackSpline";
import { moundHeight } from "../../src/track/Terrain";

export default async function (): Promise<void> {
  const map = getMap("frostline-pass")!;
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const t = map.tunnels![0]!;
  console.log("length", sp.length.toFixed(1), "tunnel", t.from.toFixed(1), t.to.toFixed(1), "ds", sp.ds, "count", sp.count);
  for (let s = t.from - 60; s <= t.to + 60; s += 20) {
    const f = sp.frame(s);
    const m = moundHeight(map.terrain.mounds ?? [], f.x, f.z);
    console.log(s.toFixed(0), f.x.toFixed(1), f.y.toFixed(1), f.z.toFixed(1), "hw", f.hw.toFixed(2), "mound", m.toFixed(1), "heading", ((f.heading * 180) / Math.PI).toFixed(0));
  }
}
