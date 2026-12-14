// Probe: 8 AI bots on jump-test; prints each lip crossing (speed, lateral, height) and the falls.
//   node scripts/run-ts.mjs scripts/probes/jumpBots.ts [difficulty]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { TUNING } from "../../src/config/tuning";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import type { CarClassId } from "../../src/vehicle/CarClass";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const classes: CarClassId[] = ["striker", "bulwark", "wasp", "lance", "striker", "bulwark", "wasp", "lance"];
  const difficulty = (args[0] ?? "hard") as "easy" | "medium" | "hard" | "expert";
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("jump-test")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    laps: 3,
    racers: classes.map((c, i) => ({ name: `B${i}`, control: "ai" as const, carClass: c, ai: { difficulty } })),
  });
  const d = s.debug;
  const plan = s.track.jumps[0]!;
  d.reset({ laps: 3 });
  const seen: boolean[] = classes.map(() => false);
  let falls = 0;
  for (let t = 0; t < 420 / TUNING.sim.fixedDt; t++) {
    const sn = d.advance(TUNING.sim.fixedDt);
    sn.racers.forEach((r, i) => {
      const n = s.track.nearest({ x: r.pos[0], y: r.pos[1], z: r.pos[2] } as never);
      const a = n.progress * s.track.length - plan.lip;
      if (!seen[i] && a >= 0 && a < 5) {
        console.log(
          `t ${(t * TUNING.sim.fixedDt).toFixed(1)} bot ${i} ${classes[i]}: ${(r.forwardSpeed * 3.6).toFixed(0)} km/h lateral ${n.lateral.toFixed(1)} y ${r.pos[1].toFixed(1)}`,
        );
        seen[i] = true;
      }
      if (a < -50 && a > -400) seen[i] = false;
    });
    const f = d.jumps()[0]!.falls;
    if (f !== falls) {
      falls = f;
      console.log(`  falls ${f} at t ${(t * TUNING.sim.fixedDt).toFixed(1)}`);
    }
    if (sn.racers.every((x) => x.finished)) break;
  }
  s.dispose();
}
