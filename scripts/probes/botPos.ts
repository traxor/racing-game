// Positions of one bot over time: node scripts/run-ts.mjs scripts/probes/botPos.ts <map> <class> <difficulty> <seconds> [everyS]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "meridian-international", cls = "striker", diff = "medium", secs = "130", every = "2"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: cls as never, ai: { difficulty: diff as never } }],
  });
  const d = s.debug;
  s.botOf(0)!.combatOff = true;
  d.reset({ laps: 3 });
  let snap = d.snapshot();
  let next = 0;
  while (snap.raceTime < Number(secs)) {
    snap = d.advance(1 / 60);
    if (snap.raceTime >= next) {
      const p = snap.player;
      console.log(`t ${snap.raceTime.toFixed(1)} lap ${snap.lap} prog ${(snap.progress * s.track.length).toFixed(0)} pos ${p.pos[0].toFixed(0)},${p.pos[2].toFixed(0)} v ${p.speedKmh.toFixed(0)}`);
      next += Number(every);
    }
  }
  s.dispose();
}
