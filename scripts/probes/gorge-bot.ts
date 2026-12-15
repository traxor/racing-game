// Where does an AI bot lose health / wreck on iron-gorge: node scripts/run-ts.mjs scripts/probes/gorge-bot.ts [class] [difficulty] [seconds]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cls = "striker", diff = "expert", secs = "300"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: process.env.NOEV ? { ...getMap("iron-gorge")!, events: undefined, rockfall: undefined, setPieces: process.env.NOSP ? undefined : getMap("iron-gorge")!.setPieces } : getMap("iron-gorge")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    racers: [{ name: "b", control: "ai", carClass: cls as never, ai: { difficulty: diff as never } }],
  });
  const d = s.debug;
  d.reset({ laps: 3 });
  let hp = 100;
  let nextLog = 0;
  let lastState = "racing";
  for (let i = 0; i < Number(secs) * 60; i++) {
    const sn = d.advance(1 / 60);
    const p = sn.player;
    const n = s.track.nearest({ x: p.pos[0], y: p.pos[1], z: p.pos[2] } as never);
    const dist = n.progress * s.track.length;
    if (p.health < hp - 0.5 || (p.wrecked && sn.raceTime > nextLog)) {
      console.log(`t ${sn.raceTime.toFixed(1)} hp ${hp.toFixed(0)} -> ${p.health.toFixed(0)} d ${dist.toFixed(0)} lat ${n.lateral.toFixed(1)} v ${p.speedKmh.toFixed(0)} wg ${p.wheelsGrounded} y ${p.pos[1].toFixed(1)}`);
      nextLog = sn.raceTime + 2;
      const nb = s.track.obstacles.map((o) => ({ o, dd: Math.hypot(o.x - p.pos[0], o.z - p.pos[2]) })).sort((a, b) => a.dd - b.dd).slice(0, 3);
      console.log("    near " + nb.map((q) => `${q.o.kind}@${q.o.x.toFixed(0)},${q.o.z.toFixed(0)} r${q.o.radius.toFixed(1)} d${q.dd.toFixed(1)}`).join(" | "));
      console.log(`    phases ${JSON.stringify(d.coursePhases())} pos ${p.pos.map((q) => q.toFixed(1)).join(",")} heading ${p.heading.toFixed(2)}`);
    }
    if (sn.raceTime > Number(process.env.TFROM ?? 1e9) && sn.raceTime < Number(process.env.TTO ?? 0) && i % (process.env.EVERY ? Number(process.env.EVERY) : 6) === 0)
      console.log(`  t ${sn.raceTime.toFixed(1)} d ${dist.toFixed(0)} lat ${n.lateral.toFixed(1)} v ${p.speedKmh.toFixed(0)} hp ${p.health.toFixed(0)} wg ${p.wheelsGrounded} wr ${p.wrecked} y ${p.pos[1].toFixed(2)} ` + d.worldEvents().map((e) => `${e.id}:${e.phase} u${e.u.toFixed(1)} open${e.nextOpenS.toFixed(1)}`).join(" "));
    const st = s.botOf(0)!.recover.machine.state;
    if (st !== lastState) {
      console.log(`  state ${lastState} -> ${st} at t ${sn.raceTime.toFixed(1)} d ${dist.toFixed(0)} lat ${n.lateral.toFixed(1)} v ${p.speedKmh.toFixed(0)}`);
      lastState = st;
    }
    if (process.env.DUMP && sn.raceTime > Number(process.env.DUMP) && sn.raceTime < Number(process.env.DUMP) + 0.05) console.log(JSON.stringify(sn.racers[0]).slice(0, 1500));
    hp = p.health;
    if (sn.phase === "finished") {
      console.log(`finished ${sn.raceTime.toFixed(1)}`);
      break;
    }
  }
  s.dispose();
}
