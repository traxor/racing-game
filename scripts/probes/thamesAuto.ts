// Two autopilots, one per route, on a branch map: node scripts/run-ts.mjs scripts/probes/thamesAuto.ts [map] [seconds]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(args[0] ?? "thames-reach")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    racers: [
      { name: "viaA", control: "autopilot", carClass: "striker", autopilotRoute: "main", autopilotSpeedKmh: 120 },
    ],
    laps: 1,
  });
  s.debug.reset();
  for (let i = 0; i < Number(args[1] ?? "120") * 60; i++) {
    const sn = s.debug.advance(1 / 60);
    if (i >= 1200 && i % 30 === 0 && i < 1900)
      console.log(
        `t ${sn.raceTime.toFixed(0)} ` +
          [0]
            .map((k) => {
              const c = s.racers[k]!;
              const n = s.track.nearest(c.position);
              return `${k}: ${c.position.x.toFixed(0)},${c.position.z.toFixed(0)} lap ${(n.progress * s.track.length).toFixed(0)} piece ${n.piece} v ${sn.racers[k]!.speedKmh.toFixed(0)}`;
            })
            .join(" | "),
      );
  }
  s.dispose();
}
