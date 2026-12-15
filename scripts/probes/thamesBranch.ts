// Branch numbers of a map: length, span, ratio, tightest radius, and a plot JSON of the sampled centreline:
//   node scripts/run-ts.mjs scripts/probes/thamesBranch.ts [map] [out.json]
import fs from "node:fs";
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const s = await RaceSession.create({ engine: new NullEngine(), map: getMap(args[0] ?? "thames-reach")!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, racers: packSpecs().slice(0, 1), gridSeed: 1 });
  const lines: Record<string, [number, number][]> = {};
  for (const b of s.track.branchRoutes) {
    const pts: [number, number][] = [];
    let minR = Infinity;
    let minAt = 0;
    let prev: { x: number; z: number; heading: number } | null = null;
    for (let d = 0; d <= b.length; d += 4) {
      const f = b.spline.frame(d);
      pts.push([f.x, f.z]);
      if (prev) {
        let dh = f.heading - prev.heading;
        while (dh > Math.PI) dh -= 2 * Math.PI;
        while (dh < -Math.PI) dh += 2 * Math.PI;
        if (Math.abs(dh) > 1e-6) {
          const r = 4 / Math.abs(dh);
          if (r < minR) {
            minR = r;
            minAt = d;
          }
        }
      }
      prev = f;
    }
    lines[b.id] = pts;
    console.log(`branch ${b.id}: from ${b.from.toFixed(0)} to ${b.to.toFixed(0)} span ${b.span.toFixed(0)} length ${b.length.toFixed(0)} ratio ${(b.length / b.span).toFixed(2)} min radius ${minR.toFixed(0)} m at arc ${minAt}`);
  }
  if (args[1]) fs.writeFileSync(args[1], JSON.stringify({ lines }));
  s.dispose();
}
