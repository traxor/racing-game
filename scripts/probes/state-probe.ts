// State probe: Car.getState/setState restore error and replay divergence.
//   node scripts/run-ts.mjs scripts/probes/state-probe.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { stateDivergence } from "../../src/vehicle/CarState";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }): Promise<void> {
  const engine = new NullEngine();
  const s = await RaceSession.create({ engine, map: getMap("test-oval")!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary });
  const d = s.debug;
  const car = s.player;
  d.reset();
  d.setAutopilot(true);
  for (let i = 0; i < 300; i++) d.advance(1 / 60);
  const a = car.getState();
  const speed = car.speedKmh;
  car.setState(a);
  const b = car.getState();
  console.log("restore err", stateDivergence(a, b), "speed", speed.toFixed(1), "->", car.speedKmh.toFixed(1));
  for (let trial = 0; trial < 3; trial++) {
    for (let i = 0; i < 120; i++) d.advance(1 / 60);
    const ref = car.getState();
    car.setState(a);
    for (let i = 0; i < 120; i++) d.advance(1 / 60);
    console.log("replay divergence (2 s)", stateDivergence(ref, car.getState()), "travelled", stateDivergence(a, ref).pos.toFixed(1));
    car.setState(a);
  }
  s.dispose();
}
