// Prints the world events of Meridian International: duration, crossing windows per cycle, wake zones.
// node scripts/run-ts.mjs scripts/probes/meridianEvents.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { crossingWindow, scheduleProblem } from "../../src/race/worldEventMath";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }): Promise<void> {
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("meridian-international")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "a", control: "external", carClass: "striker" }],
  });
  const wh = s.worldHazards!;
  for (const re of wh.events) {
    console.log(re.id, re.kind, "durS", re.durS.toFixed(1), "problem", scheduleProblem(re), "crossings", re.crossings.length);
    for (let ci = 0; ci < re.crossings.length; ci++) {
      const w = { a: 0, b: 0, n: -1 };
      const out: string[] = [];
      for (let t = 0; t < 400; ) {
        if (!crossingWindow(re, ci, wh.worldSeed, t, null, w)) break;
        out.push(`[${w.a.toFixed(1)}..${w.b.toFixed(1)}]`);
        t = w.b + 3;
      }
      console.log("  crossing", ci, "hazardous", re.crossings[ci]!.hazardous, out.join(" "));
    }
  }
  console.log("forces", s.forces.count);
  s.dispose();
}
