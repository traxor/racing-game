// Per-tick trace of chosen bots in a pack race (no items): node scripts/run-ts.mjs scripts/probes/aiPileTrace.ts <map> <seed> <barrierStep> <t0> <t1> <cars,..> [everyTicks]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { TUNING } from "../../src/config/tuning";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "stockholm", seed = "4242", step = "5", t0 = "130", t1 = "140", carsArg = "0,3,7", every = "6"] = args;
  (TUNING.track.build as { barrierStep: number }).barrierStep = Number(step);
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: packSpecs(),
    gridSeed: Number(seed),
  });
  for (let i = 0; i < s.racers.length; i++) s.botOf(i)!.combatOff = true;
  const d = s.debug;
  d.reset({ laps: 3 });
  const cars = carsArg.split(",").map(Number);
  let sn = d.snapshot();
  const dt = 1 / 60;
  while (sn.raceTime < Number(t1)) {
    sn = d.advance(Number(every) * dt);
    if (sn.raceTime < Number(t0)) continue;
    const parts: string[] = [];
    for (const i of cars) {
      const r = sn.racers[i]!;
      const b = s.botOf(i)! as any;
      const nr = s.track.nearest(new Vector3(r.pos[0], r.pos[1], r.pos[2]));
      const arc = (nr.index * s.track.length) / s.track.waypoints.length;
      const T = b.tactic as any;
      const m = b.control;
      let nb = process.env.OFF ? ` lineOff ${m.lineOffset.toFixed(2)} humanOff ${b.human.mods.offsetM.toFixed(2)} T ${T.T.toFixed(2)} hw ${s.track.halfWidthAt(nr.index).toFixed(1)}` : "";
      if (process.env.NB && T.rm > 0) {
        for (let q = 0; q < T.rm; q++) nb += ` {id${T.rId[q]}${T.rSoft[q] ? "S" : ""} ext${T.rEA[q].toFixed(1)}/${T.rEL[q].toFixed(1)} rs${T.rs[q].toFixed(0)} rd${T.rd[q].toFixed(1)} va${(T.rvA[q] * 3.6).toFixed(0)}${T.rBehind[q] ? "B" : ""}}`;
        nb = `\n     worst id${T.dbgI} hardSep ${T.hardSep.toFixed(2)} first ${T.firstSep.toFixed(2)} dev0 ${T.dev0.toFixed(1)} nb:${nb}`;
      }
      parts.push(
        `#${i} s${arc.toFixed(0)} l${nr.lateral.toFixed(1)} v${r.speedKmh.toFixed(0)} ${r.ai?.state} vProf${(m.vStar * 3.6).toFixed(0)} cap${
          T.capActive ? "C" : "-"
        }${T.tooClose ? "T" : "-"}${T.emergency ? "E" : "-"}${Number.isFinite(T.pullCap) ? "P" + (T.pullCap * 3.6).toFixed(0) : "-"}${(b.tactic as any).Tc?.toFixed(1)}/${(b.tactic as any).T?.toFixed(1)} thr${m.out.throttle.toFixed(2)} br${m.out.brake.toFixed(2)} dem${m.brakeDemand.toFixed(2)} [${r.ai?.combat}]${nb}`,
      );
    }
    console.log(`t${sn.raceTime.toFixed(2)} ` + parts.join(" | "));
  }
  s.dispose();
}
