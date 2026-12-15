import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { autopilotInput } from "../../src/race/Autopilot";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }): Promise<void> {
  const s = await RaceSession.create({ engine: new NullEngine(), map: getMap("thames-reach")!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, dummies: false, racers: [{ name: "a", control: "autopilot", carClass: "striker", autopilotRoute: "main", autopilotSpeedKmh: 120 }], laps: 1 });
  s.debug.reset();
  for (let i = 0; i < 26 * 60; i++) {
    s.debug.advance(1 / 60);
    if (i > 22.6 * 60 && i % 6 === 0) {
      const c = s.racers[0]!;
      const n = s.track.nearest(c.position);
      const inp = autopilotInput(c, s.track, 120, undefined, 0);
      console.log((i / 60).toFixed(2), c.position.x.toFixed(1), c.position.z.toFixed(1), "idx", n.index, "lat", n.lateral.toFixed(1), "steer", inp.steer.toFixed(2), "hdg", c.heading.toFixed(2), "y", c.position.y.toFixed(2), "spd", c.speedKmh.toFixed(0), "hp", c.health.toFixed(1), "yaw", c.body.getAngularVelocity().y.toFixed(2));
    }
  }
  s.dispose();
}
