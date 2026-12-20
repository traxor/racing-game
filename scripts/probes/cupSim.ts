// Simulated Grand Prix cups for tuning the bonuses (docs/PLAN-v39-grand-prix.md WP5):
//   node scripts/run-ts.mjs scripts/probes/cupSim.ts [cups=rookie,city,hazard] [player=hard] [bots=medium] [count=5] [seed=777] [items=1]
// The "player" is an AI bot of the given difficulty (a human is somewhere between medium and hard), the field is dealt like the App does
// (cupSetupFor + dealBots), every race is driven to the end by the sim and scored by the same pure functions. One line per race
// (position, points split into position / KO / damage / fastest lap) and per cup: the final table, the margin of the winner, how much
// of the total the bonuses are, and whether the table without bonuses would have another winner.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import type { BotDifficulty } from "../../src/ai/types";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import type { RaceResult } from "../../src/app/AppState";
import { getMap } from "../../src/maps";
import { applyRace, cupSetupFor, cupTable, isCupDone, newCupRun, raceScore } from "../../src/race/cup";
import { getCup } from "../../src/race/cups";
import { dealBots } from "../../src/race/botField";
import { RaceSession } from "../../src/race/RaceSession";
import type { RacerSpec } from "../../src/types";

const STEP = 0.25;

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cupList = "rookie,city,hazard", playerArg = "hard", botArg = "medium", countArg = "5", seedArg = "777", itemsArg = "1"] =
    args;
  const engine = new NullEngine();
  const f = (x: number, d = 1): string => x.toFixed(d);
  for (const cupId of cupList.split(",")) {
    const def = getCup(cupId);
    if (!def) throw new Error(`no cup ${cupId}`);
    const names = ["Ann", "Bo", "Cy", "Di", "Ed", "Flo", "Gus"].slice(0, Number(countArg));
    let run = newCupRun(def, {
      runId: "probe",
      fieldSeed: Number(seedArg),
      botNames: names,
      difficulty: botArg as BotDifficulty,
      carClass: "striker",
    });
    let noBonus = new Map<string, number>(run.rows.map((r) => [r.name, 0]));
    const totals = { position: 0, ko: 0, damage: 0, fastestLap: 0 };
    console.log(`== ${def.name} (${cupId}) player ${playerArg}, ${names.length} bots ${botArg}, seed ${seedArg}`);
    while (!isCupDone(run, def)) {
      const i = run.raceIndex;
      const setup = cupSetupFor(run, { mapId: "", laps: 1, mode: "singlePlayer" }, def);
      if (!setup?.bots) throw new Error("no setup");
      const racers: RacerSpec[] = [
        { name: "You", control: "ai", carClass: run.carClass, ai: { difficulty: playerArg as BotDifficulty } },
        ...dealBots(setup.bots, undefined, () => 1),
      ];
      const map = getMap(setup.mapId)!;
      const session = await RaceSession.create({
        engine,
        map,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        wasmBinary,
        dummies: false,
        laps: setup.laps,
        racers,
        waitForBots: true,
      });
      let result: RaceResult | null = null;
      let simS = 0;
      try {
        const d = session.debug;
        if (itemsArg === "0") for (let k = 0; k < session.racers.length; k++) {
          const b = session.botOf(k);
          if (b) b.combatOff = true;
        }
        const cap = setup.laps * 900 + 600;
        for (; simS < cap && d.raceResult() === null; simS += STEP) d.advance(STEP);
        result = d.raceResult();
      } finally {
        session.dispose();
      }
      if (!result) throw new Error(`race ${i + 1} (${setup.mapId}) did not end in ${simS} s`);
      const sc = raceScore(result.standings);
      const me = sc["You"]!;
      for (const s of result.standings) {
        const x = sc[s.name]!;
        totals.position += x.position;
        totals.ko += x.ko;
        totals.damage += x.damage;
        totals.fastestLap += x.fastestLap;
        noBonus.set(s.name, (noBonus.get(s.name) ?? 0) + x.position);
      }
      const bonusHolders = result.standings
        .filter((s) => sc[s.name]!.total > sc[s.name]!.position)
        .map((s) => `${s.name}+${sc[s.name]!.total - sc[s.name]!.position}`)
        .join(" ");
      console.log(
        `  race ${i + 1} ${setup.mapId.padEnd(22)} ${String(setup.laps)} lap  ${f(simS, 0).padStart(4)} s  you ${result.position}  ` +
          `pts ${me.total} (pos ${me.position} ko ${me.ko} dmg ${me.damage} fl ${me.fastestLap})  bonuses: ${bonusHolders || "-"}`,
      );
      const next = applyRace(run, result, i, def);
      if (next === run) throw new Error("race not scored");
      run = next;
    }
    const table = cupTable(run);
    const posLeader = [...noBonus.entries()].sort((a, b) => b[1] - a[1])[0]!;
    const sum = totals.position + totals.ko + totals.damage + totals.fastestLap;
    console.log(
      `  table: ${table.map((r) => `${r.name} ${r.points}`).join(", ")}  | margin ${table[0]!.points - table[1]!.points}  ` +
        `bonus share ${f(((totals.ko + totals.damage + totals.fastestLap) / sum) * 100)}%  ` +
        `(ko ${totals.ko} dmg ${totals.damage} fl ${totals.fastestLap})  winner without bonuses: ${posLeader[0]}${posLeader[0] === table[0]!.name ? "" : "  <-- CHANGED"}`,
    );
  }
}
