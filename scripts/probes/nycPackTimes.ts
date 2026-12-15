// Manual probe: when each pack bot (the city pack of branchScenarios) crosses the freight crossings, with the trains off.
//   node scripts/run-ts.mjs scripts/probes/nycPackTimes.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { CAR_CLASSES } from "../../src/vehicle/CarClass";

const PACK = ["hard", "hard", "medium", "medium", "expert", "easy", "medium", "hard"] as const;

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const map = getMap("five-boroughs")!;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: { ...map, events: [] },
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: PACK.map((difficulty, i) => ({
      name: `${CAR_CLASSES[i % CAR_CLASSES.length]}-${difficulty}-${i}`,
      control: "ai" as const,
      carClass: CAR_CLASSES[i % CAR_CLASSES.length]!,
      ai: { difficulty },
    })),
  });
  const d = s.debug;
  d.reset({ laps: 1 });
  const arcs = (map.events ?? []).map((e) => [e.id, e.crossings[0]!] as const);
  const seen = new Set<string>();
  let sn = d.snapshot();
  while (sn.raceTime < 700 && !sn.racers.every((r) => r.finished)) {
    sn = d.advance(1 / 30);
    sn.racers.forEach((r, i) => {
      const m = s.track.nearest(s.racers[i]!.position).progress * s.track.length;
      for (const [id, a] of arcs) {
        const key = `${id}/${i}`;
        if (!seen.has(key) && m >= a && m < a + 150) {
          seen.add(key);
          console.log("PASS", id, "bot", i, PACK[i], "t", sn.raceTime.toFixed(1));
        }
      }
      void r;
    });
  }
  console.log("end", sn.raceTime.toFixed(1));
  s.dispose();
}
