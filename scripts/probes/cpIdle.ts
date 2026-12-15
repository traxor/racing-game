// Container Port with one parked external car (the netsim idle client): node scripts/run-ts.mjs scripts/probes/cpIdle.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }): Promise<void> {
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("container-port")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    gridSeed: 1,
    racers: [
      { name: "c", control: "external" as const, carClass: "striker" },
      ...[0, 1, 2].map((i) => ({ name: `b${i}`, control: "ai" as const, carClass: "striker" as const, ai: { difficulty: "hard" as const } })),
    ],
  });
  s.debug.reset({ laps: 2 });
  for (const o of s.track.obstacles) {
    const a = o as unknown as { x: number; z: number };
    if (Math.hypot(a.x - 240, a.z - 88) < 30) console.log("obs", JSON.stringify(o));
  }
  for (let k = 0; k < 12; k++) {
    const sn = s.debug.advance(4);
    console.log(
      sn.raceTime.toFixed(0),
      sn.racers.map((r) => `${r.speedKmh.toFixed(0)}@${r.pos[0].toFixed(0)},${r.pos[2].toFixed(0)} cp${r.nextCheckpoint} ${r.ai?.state ?? ""}`).join(" | "),
    );
  }
  s.dispose();
}
