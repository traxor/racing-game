// Manual probe: where the Five Boroughs striker speed profile breaks its braking constraint.
//   node scripts/run-ts.mjs scripts/probes/nycProfile.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../../src/config/tuning";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { racingLine } from "../../src/ai/RacingLine";
import { GRIP_BAND, brakeAvailable, lineSteps, longitudinalModel, speedProfile } from "../../src/ai/SpeedProfile";
import { Track } from "../../src/track/Track";
import { resolveCarSpec } from "../../src/vehicle/CarClass";
import { LIMIT_CAP, LIMIT_FACTOR } from "../../src/debug/carScenarios";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, getMap("five-boroughs")!, { lite: true });
  const line = racingLine(track);
  const spec = resolveCarSpec("striker");
  const aLat = Math.round((TUNING.ai.classGrip.striker * Math.min(LIMIT_FACTOR, LIMIT_CAP / Math.max(...Object.values(TUNING.ai.classGrip)))) / GRIP_BAND) * GRIP_BAND;
  const prof = speedProfile(line, spec, aLat);
  const model = longitudinalModel(spec);
  const { ds, slope } = lineSteps(line);
  const n = line.n;
  const h = track.length / n;
  for (let d = 13500; d < 13760; d += 10) console.log("k", d, line.kappa[Math.round(d / h)]!.toFixed(5), "off", line.offset[Math.round(d / h)]!.toFixed(2));
  console.log("jumps", JSON.stringify(track.jumps.map((j) => [j.lip, j.landingTo])));
  for (let i = 0; i < n; i++) {
    const v = prof[i]!;
    const q = prof[(i + 1) % n]!;
    const b = brakeAvailable(model.brake(q, slope[i]!), q, line.kappa[(i + 1) % n]!, aLat);
    const viol = v * v - (q * q + 2 * b * ds[i]!);
    if (viol > 0.01) console.log("viol", viol.toFixed(1), "at", (i * h).toFixed(0), "v", v.toFixed(1), "q", q.toFixed(1));
  }
}
