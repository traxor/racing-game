// Lap distances of iron-gorge's crossings and rails near a point: node scripts/run-ts.mjs scripts/probes/gorge-cross.ts [x z]
import { getMap } from "../../src/maps";
import { RAIL_LINE, RAIL_LINE_2 } from "../../src/maps/ironGorge";

export default async function ({ args }: { args: string[] }): Promise<void> {
  const m = getMap("iron-gorge")!;
  for (const e of m.events ?? []) console.log(e.id, e.crossings.map((c) => c.toFixed(0)).join(" "), "speed", e.speedMs, "period", e.schedule.periodS, "offset", e.schedule.offsetS);
  for (const [i, q] of RAIL_LINE.entries()) {
    let best = Infinity;
    let bi = 0;
    for (const [k, c] of m.controlPoints.entries()) {
      const d = Math.hypot(c.x - q[0], c.z - q[1]);
      if (d < best) {
        best = d;
        bi = k;
      }
    }
    if (best < 14) console.log(`rail1 pt ${i} (${q[0].toFixed(0)},${q[1].toFixed(0)}) road dist ${best.toFixed(1)} at control point ${bi}/${m.controlPoints.length}`);
  }
  if (args.length >= 2) {
    const [x, z] = [Number(args[0]), Number(args[1])];
    for (const [name, line] of [["rail1", RAIL_LINE], ["rail2", RAIL_LINE_2]] as const)
      for (const [i, q] of line.entries()) if (Math.hypot(q[0] - x, q[1] - z) < 60) console.log(name, i, q[0].toFixed(0), q[1].toFixed(0), Math.hypot(q[0] - x, q[1] - z).toFixed(0));
  }
}
