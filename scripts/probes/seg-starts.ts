import { roadPoseAt } from "../../src/maps/roadDsl";
import type { RoadSegment } from "../../src/maps/roadDsl";
const DEG = Math.PI / 180;
export default async function (ctx: { args: string[] }): Promise<void> {
  const raw = JSON.parse(ctx.args[0]!) as (number | [number, number])[];
  const segs: RoadSegment[] = raw.map((q) => (typeof q === "number" ? { straight: q } : { turn: q[0], radius: q[1] }));
  let s = 0;
  segs.forEach((g, i) => {
    const len = "straight" in g ? g.straight : Math.abs(g.turn) * DEG * g.radius;
    const p = roadPoseAt({ x: -517, z: -529, heading: 90, segments: segs }, s);
    console.log(`${String(i).padStart(2)} start ${s.toFixed(1).padStart(7)} len ${len.toFixed(1).padStart(6)}  (${p.x.toFixed(0)}, ${p.z.toFixed(0)})`);
    s += len;
  });
  console.log("total", s.toFixed(1));
}
