// Predicted (speed profile) cumulative time per sector per class, to compare with apSectors.ts:
//   node scripts/run-ts.mjs scripts/probes/profile-sectors.ts <map> [sectorM]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../../src/config/tuning";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { racingLine } from "../../src/ai/RacingLine";
import { speedProfile } from "../../src/ai/SpeedProfile";
import { Track } from "../../src/track/Track";
import { CAR_CLASSES, resolveCarSpec } from "../../src/vehicle/CarClass";
import { LIMIT_CAP, LIMIT_FACTOR } from "../../src/debug/carScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [mapId = "iron-gorge", sec = "250"] = args;
  const engine = new NullEngine();
  const best = Math.max(...Object.values(TUNING.ai.classGrip));
  const factor = Math.min(LIMIT_FACTOR, LIMIT_CAP / best);
  const scene = new Scene(engine);
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, getMap(mapId)!, { lite: true });
  const line = racingLine(track);
  const n = line.n;
  const ds = track.length / n;
  const rows: Record<string, number[]> = {};
  for (const cls of CAR_CLASSES) {
    const spec = resolveCarSpec(cls);
    const aLat = Math.round((TUNING.ai.classGrip[cls] * factor) / 0.05) * 0.05;
    const prof = speedProfile(line, spec, aLat);
    const k = Math.ceil(track.length / Number(sec));
    const t: number[] = new Array(k).fill(0);
    let cum = 0;
    for (let i = 0; i < n; i++) {
      const dt = ds / (0.5 * (prof[i]! + prof[(i + 1) % n]!));
      cum += dt;
      t[Math.min(k - 1, Math.floor((i * ds) / Number(sec)))] = cum;
    }
    rows[cls] = t;
  }
  const k = rows.striker!.length;
  for (let b = 0; b < k; b++)
    console.log(`${String(b * Number(sec)).padStart(5)} m  ` + CAR_CLASSES.map((c) => `${c} ${rows[c]![b]!.toFixed(1)}`).join("  "));
}
