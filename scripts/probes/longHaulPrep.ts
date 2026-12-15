// Times prepareTrack of The Long Haul with features switched off one by one (what costs the load time).
//   node scripts/run-ts.mjs scripts/probes/longHaulPrep.ts
import { runSync } from "../../src/core/slicing";
import { LONG_HAUL } from "../../src/maps/longHaul";
import { prepareTrack } from "../../src/track/Track";
import type { MapDefinition } from "../../src/maps/types";

const time = (label: string, map: MapDefinition): void => {
  const t = performance.now();
  runSync(prepareTrack({ ...map, id: `${map.id}-${label}` }));
  console.log(`${label.padEnd(16)} ${(performance.now() - t).toFixed(0)} ms`);
};

export default async function (): Promise<void> {
  time("all", LONG_HAUL);
  time("no branch", {
    ...LONG_HAUL,
    branches: undefined,
    phases: undefined,
    itemRows: LONG_HAUL.itemRows!.filter((r) => !r.branch),
    repairKits: LONG_HAUL.repairKits!.filter((r) => !r.branch),
  });
  time("no tunnel", { ...LONG_HAUL, tunnels: undefined, boundary: { ...LONG_HAUL.boundary, ranges: undefined } });
  time("no wallWater", { ...LONG_HAUL, boundary: { ...LONG_HAUL.boundary, wallWater: false } });
  time("no scenery", { ...LONG_HAUL, scenery: [] });
}
