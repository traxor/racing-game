// One tuner item for a look: node scripts/run-ts.mjs scripts/probes/tuneOne.ts <map> <class> <zoneStart|list> [random=12]
import { tunerContext, tuneZone, listZones } from "../../src/debug/driftTuner";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "skyline-loop", cls = "striker", z = "list", random = "12"] = args;
  const ctx = tunerContext(wasmBinary);
  if (z === "list") {
    for (const zone of await listZones(ctx, map)) console.log(JSON.stringify(zone));
    return;
  }
  const t = Date.now();
  const o = await tuneZone(ctx, map, cls as never, Number(z), { random: Number(random), rounds: 2, verbose: !!process.env.V, log: console.log });
  console.log(JSON.stringify(o, null, 1), `${((Date.now() - t) / 1000).toFixed(1)} s`);
}
