// How often do bots launch a Skyhammer in a pack race, and is the leader hit? A 3-lap 8-bot race with the item boxes on.
//   node scripts/run-ts.mjs scripts/probes/aiSky.ts <map> [gridSeeds, comma separated] [laps]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { SkyMissile } from "../../src/weapons/SkyMissile";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "pinewood-ridge", seeds = "1,2,3", laps = "3"] = args;
  let launches = 0;
  let atLeader = 0;
  let hits = 0;
  let races = 0;
  for (const seed of seeds.split(",").map(Number)) {
    const s = await RaceSession.create({
      engine: new NullEngine(),
      map: getMap(map)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      racers: packSpecs(),
      gridSeed: seed,
    });
    const d = s.debug;
    d.reset({ laps: Number(laps) });
    const list: { owner: number; target: number; pos: number; hits0: number; done: boolean; hits1: number; t: number }[] = [];
    const spawn = s.spawnWeapon.bind(s);
    let sn = d.snapshot();
    s.spawnWeapon = (w) => {
      if (w instanceof SkyMissile && w.targetCar) {
        const t = s.cars.indexOf(w.targetCar);
        list.push({ owner: s.cars.indexOf(w.ownerCar), target: t, pos: s.racePosition(w.targetCar), hits0: sn.racers[t]!.hitCount, done: false, hits1: -1, t: sn.raceTime });
      }
      spawn(w);
    };
    while (sn.phase !== "finished" && sn.raceTime < 900 && !sn.racers.every((r) => r.finished)) {
      sn = d.advance(6 / 60);
      const live = s.liveWeapons.some((w) => w instanceof SkyMissile && !w.done);
      if (!live) for (const l of list) if (!l.done) { l.done = true; l.hits1 = sn.racers[l.target]!.hitCount; }
    }
    races++;
    for (const l of list) {
      launches++;
      if (l.pos === 1) atLeader++;
      if (l.hits1 > l.hits0) hits++;
    }
    console.log(`${map} seed ${seed}: ${list.length} launches ` + list.map((l) => `t${l.t.toFixed(0)} #${l.owner}->#${l.target}(P${l.pos})${l.hits1 > l.hits0 ? " HIT" : " miss"}`).join(" "));
    s.dispose();
  }
  console.log(`${map}: ${races} races, ${launches} launches (${(launches / races).toFixed(1)} per race), at the leader ${atLeader}, hit ${hits}`);
}
