// Slow cars of a no-items pack race, every 0.5 s while at least `minCars` are below 20 km/h:
//   node scripts/run-ts.mjs scripts/probes/aiKnot.ts <map> [seed=4242] [field=mixed|expert|hard] [minCars=2] [seconds=60]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";
import type { BotDifficulty } from "../../src/ai/types";
import { TUNING } from "../../src/config/tuning";

const MIXED: BotDifficulty[] = ["hard", "hard", "medium", "medium", "expert", "easy", "medium", "hard"];

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "pinewood-ridge", seed = "4242", field = "mixed", minArg = "2", secs = "60"] = args;
  if (process.env.PUSH0) for (const k of ["easy", "medium", "hard", "expert"] as const) TUNING.ai.difficulty[k].push = 0; // the pre-WP3 behaviour
  const diffs = field === "mixed" ? MIXED : (new Array(8).fill(field) as BotDifficulty[]);
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: packSpecs(diffs),
    gridSeed: Number(seed),
  });
  if (!process.env.ITEMS) for (let i = 0; i < s.racers.length; i++) s.botOf(i)!.combatOff = true;
  const d = s.debug;
  d.reset({ laps: 3 });
  const dummiesNote = 0;
  void dummiesNote;
  let sn = d.snapshot();
  while (sn.raceTime < Number(secs)) {
    sn = d.advance(0.5);
    const slow = sn.racers.map((r, i) => ({ r, i })).filter((x) => x.r.speedKmh < 20 && !x.r.wrecked && sn.raceTime > 5);
    if (slow.length < Number(minArg)) continue;
    const parts = slow.map(({ r, i }) => {
      const nr = s.track.nearest(new Vector3(r.pos[0], r.pos[1], r.pos[2]));
      const b = s.botOf(i)!;
      return `#${i}${r.name.split("-")[0]} s${((nr.index * s.track.length) / s.track.waypoints.length).toFixed(0)} l${nr.lateral.toFixed(1)} v${r.speedKmh.toFixed(0)} ${r.ai?.state}/${b.recover.state} h${r.health.toFixed(0)}`;
    });
    console.log(`t${sn.raceTime.toFixed(1)} ${parts.join(" | ")}`);
  }
  s.dispose();
}
