// Container Port: where does the speed profile break its braking constraint?   node scripts/run-ts.mjs scripts/probes/cpBrake.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../../src/config/tuning";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { racingLine } from "../../src/ai/RacingLine";
import { brakeAvailable, lineSteps, longitudinalModel, speedProfile } from "../../src/ai/SpeedProfile";
import { LIMIT_CAP, LIMIT_FACTOR } from "../../src/debug/carScenarios";
import { CAR_CLASSES } from "../../src/vehicle/CarClass";
import { Track } from "../../src/track/Track";
import { resolveCarSpec } from "../../src/vehicle/CarClass";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }): Promise<void> {
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, getMap("container-port")!, { lite: true });
  const line = racingLine(track);
  const n = line.n;
  const spec = resolveCarSpec("striker");
  const best = Math.max(...CAR_CLASSES.map((c) => TUNING.ai.classGrip[c]));
  const factor = Math.min(LIMIT_FACTOR, LIMIT_CAP / best);
  const aLat = Math.round((TUNING.ai.classGrip.striker * factor) / 1) * 1;
  const { ds, slope } = lineSteps(line);
  const prof = speedProfile(line, spec, aLat);
  const model = longitudinalModel(spec);
  const h = track.length / n;
  let worst = -Infinity;
  let wi = 0;
  for (let i = 0; i < n; i++) {
    const v = prof[i]!;
    const q = prof[(i + 1) % n]!;
        const b = brakeAvailable(model.brake(q, slope[i]!), q, line.kappa[(i + 1) % n]!, aLat);
    const viol = v * v - (q * q + 2 * b * ds[i]!);
    if (viol > worst) {
      worst = viol;
      wi = i;
    }
  }
  for (let i = wi - 6; i <= wi + 3; i++) console.log(i, (i * h).toFixed(0), prof[i]!.toFixed(2), line.kappa[i]!.toFixed(4), slope[i]!.toFixed(3), ds[i]!.toFixed(2));
  console.log("puddle", line.hasPuddle, line.puddle[wi], "ice", line.hasIce, "wet", line.wet);
  console.log("n", n, "worst", worst.toFixed(3), "at", wi, "arc", (wi * h).toFixed(0), "v", prof[wi]!.toFixed(1), "next", prof[(wi + 1) % n]!.toFixed(1), "kappa", line.kappa[wi]!.toFixed(4), line.kappa[(wi + 1) % n]!.toFixed(4));
}
