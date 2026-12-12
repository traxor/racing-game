// Missiles launched without a lock in a pack race with items: node scripts/run-ts.mjs scripts/probes/aiNoLock.ts <map> <gridSeed>
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { HomingMissile } from "../../src/weapons/HomingMissile";
import { TUNING } from "../../src/config/tuning";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "stockholm", seed = "4", step = "4"] = args;
  (TUNING.track.build as { barrierStep: number }).barrierStep = Number(step);
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: packSpecs(),
    gridSeed: Number(seed),
  });
  const d = s.debug;
  d.reset({ laps: 3 });
  let sn = d.snapshot();
  const spawn = s.spawnWeapon.bind(s);
  s.spawnWeapon = (w) => {
    if (w instanceof HomingMissile && !w.launchedWithLock) {
      const a = w as any;
      console.log(`t${sn.raceTime.toFixed(2)} no-lock missile kind ${a.kind ?? a.constructor.name} owner ${a.owner?.index ?? "?"} target ${a.targetCar ? "set" : "none"}`);
      for (let i = 0; i < s.racers.length; i++) {
        const b = s.botOf(i)!;
        console.log(`   #${i} ${b.carClass} state ${sn.racers[i]!.ai?.state} combat ${sn.racers[i]!.ai?.combat} v${sn.racers[i]!.speedKmh.toFixed(0)}`);
      }
    }
    spawn(w);
  };
  while (sn.phase !== "finished" && sn.raceTime < 600 && !sn.racers.every((r) => r.finished)) sn = d.advance(6 / 60);
  s.dispose();
}
