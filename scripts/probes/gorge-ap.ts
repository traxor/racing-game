// The limit autopilot's trace on iron-gorge: node scripts/run-ts.mjs scripts/probes/gorge-ap.ts [class] [fromS] [toS]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { resolveCarSpec } from "../../src/vehicle/CarClass";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cls = "striker", from = "3000", to = "4200"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("iron-gorge")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    racers: [{ name: cls, control: "autopilot", carClass: cls as never, autopilotSpeedKmh: resolveCarSpec(cls as never).maxSpeedKmh, autopilotLateralAccel: 13 }],
  });
  const d = s.debug;
  d.reset({ laps: 1 });
  console.log(`jump lip ${s.track.jumps[0]?.lip.toFixed(0)} landing to ${s.track.jumps[0]?.landingTo.toFixed(0)} length ${s.track.length.toFixed(0)}`);
  let next = 0;
  for (let i = 0; i < 200 * 60; i++) {
    const snap = d.advance(1 / 60);
    const p = snap.player;
    const n = s.track.nearest({ x: p.pos[0], y: p.pos[1], z: p.pos[2] } as never);
    const dist = n.progress * s.track.length;
    if (dist >= Number(from) && dist <= Number(to) && snap.raceTime >= next) {
      next = snap.raceTime + 0.1;
      console.log(`t ${snap.raceTime.toFixed(2)} d ${dist.toFixed(0)} lat ${n.lateral.toFixed(1)} v ${p.speedKmh.toFixed(0)} y ${p.pos[1].toFixed(2)} upY ${p.upY.toFixed(2)} wg ${p.wheelsGrounded} hp ${p.health.toFixed(0)} wr ${p.wrecked}`);
    }
    if (dist > 3840 && dist < 3880 && p.speedKmh < 60 && next > 0 && i % 60 === 0) {
      const near = s.track.obstacles.map((o) => ({ o, d: Math.hypot(o.x - p.pos[0], o.z - p.pos[2]) })).sort((a, b) => a.d - b.d).slice(0, 3);
      console.log(`  pos ${p.pos.map((q: number) => q.toFixed(1)).join(",")} ` + near.map((q) => `${q.o.kind}@${q.o.x.toFixed(0)},${q.o.z.toFixed(0)} r${q.o.radius} d${q.d.toFixed(1)}`).join(" | "));
    }
    if (snap.phase === "finished") break;
  }
  s.dispose();
}
