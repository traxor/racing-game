// Probe: RaceSession finish detection + test-oval map placements vs the Track spots.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import type { RaceResult } from "../../src/app/AppState";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }): Promise<void> {
  const map = getMap("test-oval")!;
  const s = await RaceSession.create({ engine: new NullEngine(), map, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, laps: 1 });
  let result: RaceResult | null = null;
  s.onFinished.add((r) => (result = r));
  const t = s.track;
  const same = (a: { position: { x: number; z: number }; heading: number }, b: typeof a): boolean =>
    Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z) < 1e-6 && Math.abs(a.heading - b.heading) < 1e-9;
  console.log("spawn", same(t.spawn, t.spotAt(map.spawn.distance, map.spawn.lateral)));
  console.log("dummies", t.dummySpots.every((d, i) => same(d, t.spotAt(map.dummies[i]!.distance, map.dummies[i]!.lateral))));
  console.log("boost", same(t.boostPadSpots[0]!, t.spotAt(map.boostPads[0]!.distance, 0)));
  const p = t.spotAt(map.pickups[0]!.distance, 0).position;
  console.log("pickup", Math.hypot(p.x - t.pickupSpots[0]!.x, p.z - t.pickupSpots[0]!.z) < 1e-6);
  s.debug.setAutopilot(true, 150);
  for (let i = 0; i < 120 && !result; i++) s.debug.advance(1);
  console.log("finished", JSON.stringify(result), "mapId", s.debug.snapshot().mapId);
  s.dispose();
}
