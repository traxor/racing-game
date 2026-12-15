// Where does a lone bot lose HP: node scripts/run-ts.mjs scripts/probes/hpLoss.ts <class> <map> <difficulty> [laps] (SEED=k)
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { TUNING } from "../../src/config/tuning";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cls = "striker", map = "thames-reach", diff = "expert", laps = "3"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    racers: [{ name: "b", control: "ai", carClass: cls as never, ai: { difficulty: diff as never } }],
  });
  const d = s.debug;
  d.reset({ laps: Number(laps) });
  if (process.env.SEED) s.botOf(0)!.setSeed(TUNING.sim.rngSeed + Number(process.env.SEED) * 7919);
  s.onDamageEvent = (_t, e) => console.log(`  DMG kind ${e.kind} lost ${e.lost.toFixed(1)} src ${e.source}`);
  let prevHp = 1e9;
  let prevState = "";
  const L = s.track.length;
  for (let i = 0; i < 60 * 60 * 12; i++) {
    const sn = d.advance(1 / 60);
    const p = sn.player;
    const st = String((s.botOf(0)!.recover.machine as unknown as { state: string }).state);
    const ev = d.worldEvents().find((e) => e.kind === "bascule");
    if (st !== prevState) console.log(`RECOVERY ${prevState} -> ${st} t ${sn.raceTime.toFixed(1)} s=${(sn.progress * L).toFixed(0)} v ${p.speedKmh.toFixed(0)}`);
    prevState = st;
    if (p.health < prevHp - 0.01 && prevHp < 1e8)
      console.log(`HP ${prevHp.toFixed(1)} -> ${p.health.toFixed(1)} t ${sn.raceTime.toFixed(1)} lap ${sn.lap} s=${(sn.progress * L).toFixed(0)} v ${p.speedKmh.toFixed(0)} pos ${s.cars[0]!.position.x.toFixed(0)},${s.cars[0]!.position.z.toFixed(0)} ${ev ? ev.detail : ""}`);
    prevHp = p.health;
    if (process.env.TRACE) {
      const [lo, hi, ev2] = process.env.TRACE.split(",").map(Number) as [number, number, number];
      const sArc = sn.progress * L;
      if (sArc >= lo && sArc <= hi && i % (ev2 || 6) === 0) {
        const c = s.cars[0]!;
        const a = sn.racers[0]!.ai!;
        console.log(`tr t ${sn.raceTime.toFixed(2)} lap ${sn.lap} s=${sArc.toFixed(0)} v ${p.speedKmh.toFixed(0)} v* ${(a.targetSpeed * 3.6).toFixed(0)} y ${c.position.y.toFixed(2)} off ${sn.offCentre.toFixed(1)} up ${p.upY.toFixed(2)} hp ${p.health.toFixed(1)} pos ${c.position.x.toFixed(0)},${c.position.z.toFixed(0)} cap ${(((s.botOf(0) as any).tactics.itemSpeedCap) * 3.6).toFixed(0)} combat ${(((s.botOf(0) as any).combatMind.speedCap) * 3.6).toFixed(0)}`);
      }
    }
    if (sn.phase === "finished") break;
  }
  s.dispose();
}
