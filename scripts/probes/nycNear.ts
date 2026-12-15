// Manual probe: what stands near the Five Boroughs road at a lap distance.
//   node scripts/run-ts.mjs scripts/probes/nycNear.ts <lapM> [radiusM]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";
import { landmarkBoxes } from "../../src/track/landmarks";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, getMap("five-boroughs")!, { lite: true });
  const br = getMap("five-boroughs")!.branches?.[1];
  if (br) console.log("branch", br.from, br.to, JSON.stringify(br.points.slice(0, 8).map((q) => [Math.round(q.x), Math.round(q.z)])), br.halfWidth, br.junction);
  if (br) {
    const sp = track.spline;
    for (const q of br.points) {
      let best = 1e9;
      let bs = 0;
      for (let d = br.from - 100; d < br.to + 100; d += 3) {
        const g = sp.frame(d);
        const h = Math.hypot(g.x - q.x, g.z - q.z);
        if (h < best) {
          best = h;
          bs = d;
        }
      }
      const g = sp.frame(bs);
      console.log("pt", (bs - br.from).toFixed(0), "lat", ((q.x - g.x) * g.rx + (q.z - g.z) * g.rz).toFixed(1));
    }
  }
  const s = Number(args[0] ?? "19745");
  const r = Number(args[1] ?? "40");
  const f = track.spline.frame(s);
  console.log("frame", f.x.toFixed(1), f.z.toFixed(1), "tangent", f.tx.toFixed(2), f.tz.toFixed(2));
  for (const spec of getMap("five-boroughs")!.city?.landmarks ?? []) {
    for (const b of landmarkBoxes(spec)) {
      const d = Math.hypot(b.x - f.x, b.z - f.z);
      if (d < r + Math.max(b.halfWidth, b.halfDepth)) console.log("LM", spec.kind, d.toFixed(0), "box", b.x.toFixed(0), b.z.toFixed(0), b.halfWidth.toFixed(1), b.halfDepth.toFixed(1), "y", JSON.stringify(b).slice(0, 100));
    }
  }
  for (const o of track.obstacles) {
    const d = Math.hypot(o.x - f.x, o.z - f.z);
    if (d < r) {
      const lat = (o.x - f.x) * f.rx + (o.z - f.z) * f.rz;
      const along = (o.x - f.x) * f.tx + (o.z - f.z) * f.tz;
      console.log(o.kind, "along", along.toFixed(1), "lat", lat.toFixed(1), "r", o.radius.toFixed(1), JSON.stringify(o).slice(0, 120));
    }
  }
}
