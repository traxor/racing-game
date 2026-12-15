// Manual probe: where the Five Boroughs racing line steps more than 3 m between waypoints, and its tightest curvature spots.
//   node scripts/run-ts.mjs scripts/probes/nycLineSpots.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { racingLine } from "../../src/ai/RacingLine";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, getMap("five-boroughs")!, { lite: true });
  const line = racingLine(track);
  const n = line.n;
  const h = track.length / n;
  for (let i = 0; i < n; i++) {
    const step = Math.abs(line.offset[i]! - line.offset[(i + 1) % n]!);
    if (step > 3) console.log("step", step.toFixed(2), "at", (i * h).toFixed(0), "x", line.x[i]!.toFixed(0), "z", line.z[i]!.toFixed(0));
    if (Math.abs(line.kappa[i]!) > 0.05) console.log("kappa", line.kappa[i]!.toFixed(4), "at", (i * h).toFixed(0), "x", line.x[i]!.toFixed(0), "z", line.z[i]!.toFixed(0));
  }
}
