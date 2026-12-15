// Container Port: where is the lone expert bot when it stalls, and what stands there (resting crane container)?
//   node scripts/run-ts.mjs scripts/probes/cpStuck.ts [seconds]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const secs = Number(args[0] ?? "26");
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("container-port")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: "striker", ai: { difficulty: "expert" } }],
  });
  s.debug.reset({ laps: 3 });
  let sn = s.debug.snapshot();
  for (let i = 0; i < Math.round(secs * 60); i++) sn = s.debug.advance(1 / 60);
  const p = sn.player as unknown as { position: { x: number; z: number }; speedKmh: number; heading?: number };
  console.log("t", sn.raceTime.toFixed(1), "v", p.speedKmh.toFixed(0), "off", sn.offCentre.toFixed(1));
  const wh = (s as unknown as { worldHazards: { obstacles: (t: number, fn: (...a: unknown[]) => void) => void } }).worldHazards;
  const tick = Math.round(sn.raceTime * 60);
  wh.obstacles(tick, (kind, id, x, y, z, yaw, hx, hz) => {
    const n = s.track.nearest({ x: x as number, y: y as number, z: z as number } as never);
    console.log("obstacle", kind, id, "at", (x as number).toFixed(1), (z as number).toFixed(1), "yaw", (yaw as number).toFixed(2), "half", hx, hz, "lap m", (n.progress * s.track.length).toFixed(0), "lateral", n.lateral.toFixed(1));
  });
  s.dispose();
}
