// Where a lone expert bot leaves the road on The Long Haul: prints the lap distance of every run of off-road ticks.
//   node scripts/run-ts.mjs scripts/probes/longHaulOff.ts <class> [map]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cls = "bulwark", mapId = "long-haul"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: cls as never, ai: { difficulty: "expert" } }],
  });
  const d = s.debug;
  const bot = s.botOf(0)!;
  bot.combatOff = true;
  d.reset({ laps: 1 });
  const track = s.track;
  let sn = d.snapshot();
  let runStart = -1;
  let t = 0;
  while (sn.phase !== "finished" && t < 600) {
    sn = d.advance(1 / 60);
    t += 1 / 60;
    const off = sn.player.wheelsOffRoad > 0;
    const nr = track.nearest(s.racers[0]!.position, bot.control.lineIndex);
    const dist = nr.progress * track.length;
    if (off && runStart < 0) runStart = dist;
    if (!off && runStart >= 0) {
      console.log(`off road from ${runStart.toFixed(0)} to ${dist.toFixed(0)} m (t ${t.toFixed(0)} s, speed ${(sn.player.speed * 3.6).toFixed(0)} km/h)`);
      runStart = -1;
    }
  }
  console.log(`lap ${sn.raceTime.toFixed(1)} s`);
  s.dispose();
}
