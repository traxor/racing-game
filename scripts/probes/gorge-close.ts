// Prints the closure error and length of iron-gorge's road: node scripts/run-ts.mjs scripts/probes/gorge-close.ts
import { closureError, roadLength } from "../../src/maps/roadDsl";
import { IRON_GORGE_ROAD_SPEC } from "../../src/maps/ironGorge";
export default async function (): Promise<void> {
  console.log(JSON.stringify(closureError(IRON_GORGE_ROAD_SPEC)), roadLength(IRON_GORGE_ROAD_SPEC.segments));
}
