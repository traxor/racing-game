// Pile-up probe: node scripts/run-ts.mjs scripts/probes/aiPile.ts <map> [seeds=4242,7,99] [steps=2,3,4,5,6,8]
// Mirrors "ai: pack race without items (control)" (no items, packSpecs) and reports the most cars below 20 km/h at once.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { TUNING } from "../../src/config/tuning";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "stockholm", seedsArg = "4242,7,99", stepsArg = "2,3,4,5,6,8"] = args;
  const seeds = seedsArg.split(",").map(Number);
  const steps = stepsArg.split(",").map(Number);
  for (const seed of seeds) {
    const row: string[] = [];
    for (const step of steps) {
      (TUNING.track.build as { barrierStep: number }).barrierStep = step;
      const s = await RaceSession.create({
        engine: new NullEngine(),
        map: getMap(map)!,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        wasmBinary,
        racers: packSpecs(),
        gridSeed: seed,
      });
      for (let i = 0; i < s.racers.length; i++) s.botOf(i)!.combatOff = true;
      const d = s.debug;
      d.reset({ laps: 3 });
      let sn = d.snapshot();
      let max = 0;
      let at = "";
      const cap = 700;
      while (sn.phase !== "finished" && sn.raceTime < cap && !sn.racers.every((r) => r.finished)) {
        sn = d.advance(6 / 60);
        if (sn.raceTime <= 5) continue;
        const slow = sn.racers.map((r, i) => ({ r, i })).filter(({ r }) => !r.wrecked && !r.finished && r.speedKmh < 20);
        if (slow.length > max) {
          max = slow.length;
          at =
            `t=${sn.raceTime.toFixed(1)} ` +
            slow
              .map(({ r, i }) => {
                const nr = s.track.nearest(new Vector3(r.pos[0], r.pos[1], r.pos[2]));
                const arc = (nr.index * s.track.length) / s.track.waypoints.length;
                return `#${i}(s${arc.toFixed(0)} l${nr.lateral.toFixed(1)} ${r.speedKmh.toFixed(0)}kmh ${r.ai?.state})`;
              })
              .join(" ");
        }
      }
      if (process.env.V) console.log("  end t", sn.raceTime.toFixed(0), sn.racers.filter((r) => r.finished).length);
      row.push(`${step}:${max}${max >= 3 ? "*" : ""}`);
      if (max >= 3) console.log(`  seed${seed} step${step} ${at}`);
      s.dispose();
    }
    console.log(`${map} seed ${seed}: ${row.join("  ")}`);
  }
}
