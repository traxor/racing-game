// Finds where an expert bot slams into something on iron-gorge: node scripts/run-ts.mjs scripts/probes/gorge-crash.ts [class] [seconds]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cls = "striker", secs = "100", map = "iron-gorge"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: cls as never, ai: { difficulty: "expert" } }],
  });
  const d = s.debug;
  d.reset({ laps: 3 });
  let prev = 0;
  let prevPos: number[] = [];
  for (let i = 0; i < Number(secs) * 60; i++) {
    const sn = d.advance(1 / 60);
    const v = sn.player.speedKmh;
    if (prev - v > 40) {
      const p = sn.racers[0]!.pos;
      const n = s.track.nearest({ x: p[0], y: p[1], z: p[2] } as never);
      console.log(`t ${sn.raceTime.toFixed(2)} drop ${prev.toFixed(0)} -> ${v.toFixed(0)} at lap dist ${(n.progress * s.track.length).toFixed(0)} lateral ${n.lateral.toFixed(1)} pos ${p.map((q) => q.toFixed(1)).join(",")} prevPos ${prevPos.map((q) => q.toFixed(1)).join(",")} hp ${sn.player.health.toFixed(0)}`);
      const near = s.track.obstacles
        .map((o) => ({ o, d: Math.hypot(o.x - p[0], o.z - p[2]) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 3);
      for (const q of near) console.log(`  obstacle ${q.o.kind} at ${q.o.x.toFixed(1)},${q.o.z.toFixed(1)} r ${q.o.radius} dist ${q.d.toFixed(1)}`);
    }
    prev = v;
    prevPos = [...sn.racers[0]!.pos];
  }
  s.dispose();
}
