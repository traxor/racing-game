// A lone bot takes the Tower Bridge at every phase of the bascule cycle:
//   node scripts/run-ts.mjs scripts/probes/bridgeSweep.ts <class> <difficulty> [map] [stepS]
// Per trial: the bascule angle when the bot crosses the lip, the HP lost, the lip speed, whether it finished the span.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cls = "striker", diff = "expert", map = "thames-reach", step = "2"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    racers: [{ name: "b", control: "ai", carClass: cls as never, ai: { difficulty: diff as never } }],
  });
  const d = s.debug;
  d.reset({ laps: 99 });
  const jp = s.track.jumps[0]!;
  const lip = jp.lip;
  const period = 50;
  const dt = 1 / 60;
  const run = 300;
  let worst = 0;
  for (let k = 0; k * Number(step) < period; k++) {
    // advance until the right phase of the 50 s cycle (the bot arrives ~9 s after the teleport)
    const want = (18 + k * Number(step) - 9 + 5 * period) % period;
    let sn = d.snapshot();
    while (((sn.raceTime % period) + period) % period < want - 0.01 || ((sn.raceTime % period) + period) % period > want + 0.2) sn = d.advance(dt);
    const spot = s.track.spotAt(lip - run, 0);
    s.debug.teleportCar(0, spot.position.x, spot.position.z, spot.heading, 38, true);
    const hp0 = s.cars[0]!.health;
    let crossed = "";
    let minHp = hp0;
    let maxProg = 0;
    for (let i = 0; i < 16 * 60; i++) {
      sn = d.advance(dt);
      const arc = s.track.nearest(s.cars[0]!.position).progress * s.track.length;
      maxProg = Math.max(maxProg, arc);
      if (!crossed && arc >= lip) {
        const ev = d.worldEvents().find((e) => e.kind === "bascule");
        crossed = `${ev?.detail ?? ""} v ${sn.player.speedKmh.toFixed(0)}`;
      }
      minHp = Math.min(minHp, s.cars[0]!.health);
    }
    const lost = hp0 - minHp;
    worst = Math.max(worst, lost);
    console.log(`trial ${k} phase ${((k * Number(step)) % period).toFixed(0)}: lip ${crossed.padEnd(22)} lost ${lost.toFixed(1)} ${s.cars[0]!.wrecked ? "WRECKED" : ""} reached ${maxProg.toFixed(0)}`);
  }
  console.log(`worst loss ${worst.toFixed(1)}`);
  s.dispose();
}
