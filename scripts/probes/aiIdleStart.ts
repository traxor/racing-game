// Idle car on the grid + 3 hard bots: node scripts/run-ts.mjs scripts/probes/aiIdleStart.ts [map] [seedFrom] [seedTo] [trace-seed]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { racingLine } from "../../src/ai/RacingLine";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  (globalThis as any).DBG = !!process.env.DBG;
  (globalThis as any).DBG2 = !!process.env.DBG2;
  const [map = "test-oval", a = "0", b = "63", trace = ""] = args;
  const engine = new NullEngine();
  for (let seed = Number(a); seed <= Number(b); seed++) {
    const s = await RaceSession.create({
      engine, map: getMap(map)!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, dummies: false, gridSeed: seed,
      racers: [
        { name: "Host", control: "external" },
        ...[0, 1, 2].map((i) => ({ name: `b${i}`, control: "ai" as const, ...(process.env.CLS ? { carClass: (["bulwark", "wasp", "lance"] as const)[i] } : {}), ai: { difficulty: "hard" as const } })),
      ],
    });
    const d = s.debug;
    if (seed === Number(a) && process.env.SP) { const ln = racingLine(s.track); console.log('spacing', ln.length / ln.n, ln.n); }
    if (process.env.NOCD) d.reset({ laps: 2 });
    else {
      s.restartRace({ countdown: true }); // like the server: the bots think through the 3-2-1 hold
      while (d.snapshot().phase === "countdown") d.advance(1 / 60);
    }
    let sn = d.snapshot();
    const t0 = sn.raceTime;
    for (let i = 0; i < 4; i++) (globalThis as any)['h' + i] = 0;
    const slow: string[] = [];
    const tr = trace !== "" && Number(trace) === seed;
    for (let t = 0; sn.raceTime - t0 < 8; t++) {
      sn = d.advance(1 / 60);
      if (process.env.HIT) sn.racers.forEach((r, i) => { if (r.health < 100 && !(globalThis as any)['h' + i]) { (globalThis as any)['h' + i] = 1; console.log(`  HIT racer ${i} t${(sn.raceTime - t0).toFixed(2)} ` + sn.racers.map((q, k) => { const nn = s.track.nearest(s.racers[k]!.position); return `${k}:s${(nn.progress * s.track.length).toFixed(1)}d${nn.lateral.toFixed(1)}v${q.speedKmh.toFixed(0)}${q.ai?.state?.[0] ?? ''}`; }).join(' ')); } });
      if (tr && t % Number(process.env.EV ?? 30) === 0 && process.env.TAC)
        console.log("  tac " + [1, 2, 3].map((i) => { const x = s.botOf(i)!.tactic as any; return `${i}: T${x.T.toFixed(2)} Tc${x.Tc.toFixed(2)} cap${x.capActive} gap${x.capGap0.toFixed(1)} lo${s.botOf(i)!.control.lineOffset.toFixed(2)} hw${s.track.halfWidthAt(s.botOf(i)!.control.lineIndex).toFixed(1)} fast${x.fast} mode${x.mode} em${x.emergency}`; }).join(" | "));
      if (tr && t % Number(process.env.EV ?? 30) === 0 && process.env.POS)
        console.log("  pos " + s.racers.map((r, i) => { const n = s.track.nearest(s.racers[i]!.position); return `${i}:s${(n.progress * s.track.length).toFixed(1)} d${n.lateral.toFixed(1)} h${r.heading.toFixed(2)}`; }).join(" | "));
      if (tr && t % Number(process.env.EV ?? 30) === 0)
        console.log(`t${(sn.raceTime).toFixed(1)} ` + sn.racers.slice(1).map((r, i) => {
          const bt = s.botOf(i + 1)!;
          return `b${i} ${r.speedKmh.toFixed(0)}kmh ${r.ai?.state} rec:${bt.recover.state} off${r.ai?.targetOffset.toFixed(1)} st${s.appliedInputs[i + 1]!.steer.toFixed(2)} th${s.appliedInputs[i + 1]!.throttle.toFixed(2)} hp${r.health.toFixed(0)} ideal${bt.control.steer.toFixed(2)}`;
        }).join(" | "));
    }
    sn.racers.slice(1).forEach((r, i) => { if (r.speedKmh < 40) slow.push(`b${i}:${r.speedKmh.toFixed(1)}`); });
    const hp = sn.racers.map((r) => r.health.toFixed(0)).join(",");
    console.log(`seed ${seed} t=${sn.raceTime.toFixed(1)} ${slow.length ? "SLOW " + slow.join(" ") : "ok"} hp ${hp}`);
    s.dispose();
  }
}
