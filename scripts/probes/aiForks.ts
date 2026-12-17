// The v33 bot fixes as numbers (src/debug/aiForkScenarios.ts): a hazard seen before a respawn, objects on the shared road before a
// fork, a car on the other road of a fork, Tower Bridge's conditional jump.
//   node scripts/run-ts.mjs scripts/probes/aiForks.ts [respawn|oil|box|other|bridge ...]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { runBridge, runForkBox, runForkOil, runOtherRoad, runRespawnHazard } from "../../src/debug/aiForkScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const ctx = { wasmBinary, engine: new NullEngine() };
  const which = args.length ? args : ["respawn", "oil", "box", "other"];
  const f = (x: number, n = 2): string => x.toFixed(n);
  if (which.includes("respawn"))
    for (const diff of ["expert", "hard"] as const) {
      const r = await runRespawnHazard(ctx, diff);
      console.log(`respawn ${diff}: touched ${r.touched} clearance ${f(r.clearanceM, 1)} m`);
    }
  if (which.includes("oil"))
    for (const diff of ["expert", "hard"] as const) {
      const r = await runForkOil(ctx, diff);
      console.log(`fork oil ${diff}: chose branch ${r.chose} (piece ${r.piece}) touched ${r.touched} clearance ${f(r.clearanceM, 1)} m`);
    }
  if (which.includes("box"))
    for (const diff of ["expert", "hard"] as const)
      for (const branch of [true, false]) {
        const r = await runForkBox(ctx, diff, branch);
        console.log(`fork box ${diff} ${branch ? "branch" : "main  "}: piece ${r.piece} took ${r.took} nearest box ${f(r.nearM, 1)} m`);
      }
  if (which.includes("other"))
    for (const diff of ["expert", "hard"] as const) {
      const a = await runOtherRoad(ctx, diff, false);
      const b = await runOtherRoad(ctx, diff, true);
      const c = await runOtherRoad(ctx, diff, true, true);
      console.log(
        `other road ${diff}: free ${f(a.seconds, 3)} s min ${f(a.minKmh, 0)} km/h | car on the branch ${f(b.seconds, 3)} s min ${f(b.minKmh, 0)} km/h | car on the main road ${f(c.seconds, 3)} s min ${f(c.minKmh, 0)} km/h`,
      );
    }
  if (which.includes("bridge")) {
    const classes = ["striker", "bulwark", "wasp", "lance"] as const;
    const diffs = which.includes("all") ? (["easy", "medium", "hard", "expert"] as const) : (["expert"] as const);
    for (const cls of classes)
      for (const diff of diffs)
        for (const state of ["down", "half"] as const) {
          const r = await runBridge(ctx, cls, diff, state);
          console.log(
            `bridge ${cls} ${diff} ${state}: at lip ${r.atLip} speed ${f(r.lipSpeed * 3.6, 0)} km/h (floor ${f(r.floorSpeed * 3.6, 0)}) falls ${r.falls} crossed ${r.crossed} ${f(r.seconds, 1)} s`,
          );
        }
  }
}
