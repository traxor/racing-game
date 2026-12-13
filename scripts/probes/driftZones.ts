// Lists the drift zones of a map: node scripts/run-ts.mjs scripts/probes/driftZones.ts <map> [minTurnDeg]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { TUNING } from "../../src/config/tuning";
import { RaceSession } from "../../src/race/RaceSession";
import { driftPlan } from "../../src/ai/DriftPlan";
import { racingLine } from "../../src/ai/RacingLine";
import { cornersOf } from "../../src/ai/HumanModel";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "skyline-loop", minTurn] = args;
  if (minTurn) TUNING.ai.drift.minTurnDeg = Number(minTurn);
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: "striker", ai: { difficulty: "expert" } }],
  });
  const plan = driftPlan(s.track);
  const line = racingLine(s.track);
  const h = s.track.length / line.n;
  console.log(`${map}: length ${s.track.length.toFixed(0)} m, ${cornersOf(s.track).length} corners, ${plan.zones.length} zones`);
  for (const z of plan.zones)
    console.log(
      `  zone ${(z.start * h).toFixed(0).padStart(5)}..${(z.end * h).toFixed(0).padStart(5)} m  ${z.side > 0 ? "R" : "L"} turn ${((z.turning * 180) / Math.PI).toFixed(0).padStart(3)} deg  line radius ${z.radius.toFixed(0).padStart(3)} m  hw ${s.track.halfWidthAt(z.peak).toFixed(1)}`,
    );
  s.dispose();
}
