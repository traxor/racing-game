// Full headless race build time (the server's path, yieldMs 25) and the sim cost per tick with 8 bots, per map:
//   node scripts/run-ts.mjs scripts/probes/longPerf.ts [mapId...]    (default pinewood-ridge long-test)
// "max block" is the longest stretch between two event-loop turns while building (what ping handling would wait).
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { ALL_MAPS, getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";
import { TUNING } from "../../src/config/tuning";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const ids = args.length ? args : ["pinewood-ridge", "long-test"];
  const engine = new NullEngine();
  for (const id of ids) {
    const map = getMap(id) ?? ALL_MAPS.find((m) => m.id === id)!;
    // the longest time the event loop was blocked: a 5 ms timer's lateness
    let last = performance.now();
    let maxBlock = 0;
    const timer = setInterval(() => {
      const n = performance.now();
      maxBlock = Math.max(maxBlock, n - last - 5);
      last = n;
    }, 5);
    const heap0 = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    const session = await RaceSession.create({
      engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      racers: packSpecs(),
      yieldMs: 25,
    });
    const build = performance.now() - t0;
    clearInterval(timer);
    const heap = (process.memoryUsage().heapUsed - heap0) / 1048576;
    const d = session.debug;
    d.reset({ laps: 1 });
    for (let i = 0; i < 300; i++) d.advance(TUNING.sim.fixedDt); // settle
    const ticks = 1200;
    const t1 = performance.now();
    for (let i = 0; i < ticks; i++) d.advance(TUNING.sim.fixedDt);
    const per = (performance.now() - t1) / ticks;
    console.log(
      `${id.padEnd(15)} build ${build.toFixed(0)} ms (max block ${maxBlock.toFixed(0)} ms)  heap +${heap.toFixed(0)} MB  8 bots: ${per.toFixed(2)} ms/tick`,
    );
    session.dispose();
  }
}
