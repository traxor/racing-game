// Iron Gorge map probe: closure, lap length, key poses, terrain cross-sections.
//   node scripts/run-ts.mjs scripts/probes/gorge-probe.ts
import { closureError, roadPoseAt } from "../../src/maps/roadDsl";
import { IRON_GORGE, IRON_GORGE_ROAD_SPEC as SPEC } from "../../src/maps/ironGorge";
import { Track } from "../../src/track/Track";

export default async function (ctx: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  console.log("closure", closureError(SPEC));
  const keys = [0, 667, 1445, 2400, 2700, 2900, 3170, 3470, 3484, 3700, 4000, 4300];
  for (const s of keys) {
    const p = roadPoseAt(SPEC, s);
    console.log(`s ${s}: x ${p.x.toFixed(0)} z ${p.z.toFixed(0)} heading ${((p.heading * 180) / Math.PI).toFixed(0)}`);
  }
  void IRON_GORGE;
  void Track;
  void ctx;
}
