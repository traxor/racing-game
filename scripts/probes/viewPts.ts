import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }): Promise<void> {
  const s = await RaceSession.create({ engine: new NullEngine(), map: getMap("thames-reach")!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, dummies: false, racers: [{ name: "a", control: "autopilot", carClass: "striker" }], laps: 1 });
  for (let d = 1440; d <= 1700; d += 20) {
    const m = s.track.spotAt(d, 0, 0, 0);
    const b = s.track.spotAt(d, 0, 0, 1);
    console.log(d, "main", m.position.x.toFixed(1), m.position.y.toFixed(2), m.position.z.toFixed(1), "| B", b.position.x.toFixed(1), b.position.y.toFixed(2), b.position.z.toFixed(1));
  }
  s.dispose();
}
