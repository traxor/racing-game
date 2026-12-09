// Traces one AI recovery scenario (src/debug/aiRecoveryScenarios.ts) tick by tick.
//   node scripts/run-ts.mjs scripts/probes/recoveryTrace.ts <kind> <mapId>
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { runRecovery } from "../../src/debug/aiRecoveryScenarios";
import type { RecoveryKind } from "../../src/debug/aiRecoveryScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const engine = new NullEngine();
  const r = await runRecovery({ engine, wasmBinary }, (args[0] ?? "tree") as RecoveryKind, args[1] ?? "pinewood-ridge", "striker", (l) => console.log(l));
  console.log(JSON.stringify(r));
}
