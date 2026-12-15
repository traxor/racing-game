// Rail line report for iron-gorge: length, cycle time per train, and the distance to the road (except at the crossings).
// node scripts/run-ts.mjs scripts/probes/gorge-rail.ts
import { getMap } from "../../src/maps";
import { RAIL_LINE } from "../../src/maps/ironGorge";

export default async function (): Promise<void> {
  const map = getMap("iron-gorge")!;
  let len = 0;
  for (let i = 1; i < RAIL_LINE.length; i++) len += Math.hypot(RAIL_LINE[i]![0] - RAIL_LINE[i - 1]![0], RAIL_LINE[i]![1] - RAIL_LINE[i - 1]![1]);
  console.log(`rail length ${len.toFixed(0)} m, points ${RAIL_LINE.length}`);
  for (const e of map.events ?? []) {
    if (e.kind !== "train") continue;
    console.log(`${e.id}: speed ${e.speedMs} cycle ~${(len / (e.speedMs ?? 28)).toFixed(0)} s + train, period ${e.schedule.periodS}`);
  }
  const cp = map.controlPoints;
  let dmin = 1e9;
  let at = "";
  for (let i = 0; i < RAIL_LINE.length; i++) {
    const [x, z] = RAIL_LINE[i]!;
    let d = 1e9;
    for (const c of cp) d = Math.min(d, Math.hypot(c.x - x, c.z - z));
    if (i % 6 === 0) at += ` ${d.toFixed(0)}`;
    if (d > 8) dmin = Math.min(dmin, d);
  }
  console.log(`distance rail->road every 6th point:${at}`);
  console.log(`min distance (>8 m): ${dmin.toFixed(0)}`);
}
