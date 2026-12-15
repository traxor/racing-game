// Manual probe: where and why a lone expert bot loses HP on Five Boroughs.
//   node scripts/run-ts.mjs scripts/probes/nycWreck.ts <class> <seconds>
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cls = "lance", secs = "160"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("five-boroughs")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: cls as never, ai: { difficulty: "expert" } }],
  });
  s.botOf(0)!.combatOff = true;
  const d = s.debug;
  d.reset({ laps: 1 });
  let last = 100;
  for (let i = 0; i < Number(secs) * 60; i++) {
    const sn = d.advance(1 / 60);
    const hp = sn.player.health;
    if (hp < last - 0.5) {
      const car = s.racers[0]!;
      console.log("HP", last.toFixed(0), "->", hp.toFixed(0), "t", sn.raceTime.toFixed(2), "m", (sn.progress * s.track.length).toFixed(0), "pos", car.position.x.toFixed(1), car.position.y.toFixed(1), car.position.z.toFixed(1), "v", sn.player.speedKmh.toFixed(0), "off", sn.offCentre.toFixed(1));
    }
    last = hp;
  }
  s.dispose();
}
