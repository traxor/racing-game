// One segment run: node scripts/run-ts.mjs scripts/probes/tuneSeg.ts <map> <class> <zoneStart> [difficulty=expert] [seed=0] [scale=1] ['{"gain":1.2,...}']
import { tunerContext, probeSegment } from "../../src/debug/driftTuner";
import { DEFAULT_PARAMS } from "../../src/ai/driftParams";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "skyline-loop", cls = "striker", z = "111", diff = "expert", seed = "0", scale = "1", ovr = "{}"] = args;
  const p = { ...DEFAULT_PARAMS, ...JSON.parse(ovr) };
  const r = await probeSegment(tunerContext(wasmBinary), map, cls as never, diff as never, Number(z), ovr === "none" ? null : p, Number(seed), Number(scale));
  console.log("base", JSON.stringify(r.base));
  console.log("run ", JSON.stringify(r.run));
}
