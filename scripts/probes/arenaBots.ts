// What do the arena bots do? Runs a Scrapyard match with N bots and prints, every few seconds, each bot's state and the rules' tally.
//   node scripts/run-ts.mjs scripts/probes/arenaBots.ts [bots=8] [seconds=60] [difficulty=medium] [mode=koRace] [every=5]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { TUNING } from "../../src/config/tuning";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { CAR_CLASSES } from "../../src/vehicle/CarClass";
import type { BotDifficulty } from "../../src/ai/types";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const n = Number(args[0] ?? 8);
  const seconds = Number(args[1] ?? 60);
  const difficulty = (args[2] ?? "medium") as BotDifficulty;
  const mode = (args[3] ?? "koRace") as "koRace" | "lastStanding";
  const every = Number(args[4] ?? 5);
  const watch = args[5] !== undefined ? Number(args[5]) : -1;
  const DT = TUNING.sim.fixedDt;
  const session = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("scrapyard")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    gameMode: mode,
    racers: Array.from({ length: n }, (_, i) => ({
      name: `B${i}`,
      control: "ai" as const,
      carClass: CAR_CLASSES[i % CAR_CLASSES.length]!,
      ai: { difficulty },
    })),
  });
  const d = session.debug;
  d.reset();
  let next = every;
  for (let t = 0; t < seconds; t += DT) {
    d.advance(DT);
    if (watch >= 0 && Math.abs(t * 2 - Math.round(t * 2)) < DT * 2 && t > 8) {
      const c = session.cars[watch]!;
      const b = session.botOf(watch)!;
      const g = b.arena!.goal;
      console.log(`w t=${t.toFixed(1)} ${b.arena!.state} pos(${c.position.x.toFixed(1)},${c.position.z.toFixed(1)}) h${c.heading.toFixed(2)} v${c.forwardSpeed.toFixed(1)} goal(${g.x.toFixed(0)},${g.z.toFixed(0)}) vStar${b.control.vStar.toFixed(1)} steer${b.control.steer.toFixed(2)} still${(b.arena as any).stillTicks} rec${b.arena!.counts.recoveries} drive:${b.arena!.drive}`);
    }
    if (t >= next) {
      next += every;
      const rules = session.arenaMatch!.rules;
      const rows = session.cars.map((c, i) => {
        const b = session.botOf(i)?.arena;
        const r = rules.racers[i]!;
        return `${i}:${(b?.state ?? "-").padEnd(7)} hp${String(Math.round((c.health / c.spec.damage.maxHealth) * 100)).padStart(3)} (${c.position.x.toFixed(0)},${c.position.z.toFixed(0)}) v${c.speedKmh.toFixed(0).padStart(3)} ko${r.kos} d${r.deaths} rec${b?.counts.recoveries ?? 0}`;
      });
      console.log(`t=${t.toFixed(0)}  ${rows.join(" | ")}`);
    }
    if (session.debug.snapshot().phase !== "racing" && t > 5) {
      console.log("match over at", t.toFixed(1));
      break;
    }
  }
  const rules = session.arenaMatch!.rules;
  session.cars.forEach((c, i) => {
    const b = session.botOf(i)!;
    const r = rules.racers[i]!;
    console.log(`bot ${i} ${c.spec.id}: ko${r.kos} d${r.deaths} fired ${b.combat.counts.fired} ${JSON.stringify(b.combat.counts.byItem)} states ${JSON.stringify(b.arena!.counts.byState)} recoveries ${b.arena!.counts.recoveries} holds ${b.arena!.counts.holds}`);
  });
  session.dispose();
}
