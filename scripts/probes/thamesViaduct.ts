// Where the Tooley Street viaduct stretches stand: node scripts/run-ts.mjs scripts/probes/thamesViaduct.ts
import { THAMES_REACH } from "../../src/maps/thamesReach";

export default async function (): Promise<void> {
  const list = THAMES_REACH.city?.landmarks ?? THAMES_REACH.landmarks ?? [];
  let n = 0;
  for (const l of list) {
    if (l.kind !== "brickViaduct") continue;
    n++;
    console.log(`viaduct ${n}: ${l.x.toFixed(0)}, ${l.z.toFixed(0)} heading ${l.heading.toFixed(2)}`);
  }
  console.log(`${n} stretches`);
}
