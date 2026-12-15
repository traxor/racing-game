// Road poses and rail points around the NE corner: node scripts/run-ts.mjs scripts/probes/gorge-ne.ts
import { getMap } from "../../src/maps";
import { RAIL_LINE } from "../../src/maps/ironGorge";

export default async function (): Promise<void> {
  const m = getMap("iron-gorge")!;
  for (let k = 120; k < 150; k += 2) console.log(`road cp ${k} ${m.controlPoints[k]!.x.toFixed(0)},${m.controlPoints[k]!.z.toFixed(0)}`);
  for (let i = 180; i < 226; i += 3) console.log(`rail ${i} ${RAIL_LINE[i]![0].toFixed(0)},${RAIL_LINE[i]![1].toFixed(0)}`);
}
