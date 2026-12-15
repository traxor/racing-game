// Container Port netsim shape offline: one parked client + 3 hard bots, 75 s.   node scripts/run-ts.mjs scripts/probes/cpNet.ts [gridSeed] [seconds]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import type { RacerSpec } from "../../src/types";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const seed = Number(args[0] ?? "1");
  const secs = Number(args[1] ?? "75");
  const racers: RacerSpec[] = [
    { name: "Client", control: "external" },
    { name: "A", control: "ai", carClass: "striker", ai: { difficulty: "hard" } },
    { name: "B", control: "ai", carClass: "bulwark", ai: { difficulty: "hard" } },
    { name: "C", control: "ai", carClass: "wasp", ai: { difficulty: "hard" } },
  ] as RacerSpec[];
  const s = await RaceSession.create({ engine: new NullEngine(), map: getMap("container-port")!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, racers, gridSeed: seed });
  const d = s.debug;
  d.reset({ laps: 2 });
  { const b3 = s.botOf(3) as any; const orig = b3.input.bind(b3); b3.input = (c: any, t: any, tr: any, r: any) => { (globalThis as any).__tr = tr; return orig(c, t, tr, r); }; }
  let snap = d.snapshot();
  let next = 0;
  while (snap.raceTime < secs) {
    snap = d.advance(0.05);
    if (process.env.WP && snap.raceTime >= 38 && snap.raceTime < 40 && Math.abs((snap.raceTime * 2) % 1) < 0.11) { const r = snap.racers[3]!; console.log('WP', snap.raceTime.toFixed(1), r.pos.map((x: number) => x.toFixed(1)).join(','), 'v', r.speedKmh.toFixed(0), 'hp', r.health.toFixed(0), 'W', r.wrecked, 'up', r.upY.toFixed(2), JSON.stringify((s as any).hazards).slice(0, 900), 'barriers', JSON.stringify((s as any).barriers.map((b: any) => [b.position.x.toFixed(1), b.position.z.toFixed(1)]))); }
    if (process.env.BOD && snap.raceTime >= 38 && !(globalThis as any).__done) {
      (globalThis as any).__done = true;
      const sc = (s as any).scene;
      const r = snap.racers[3]!;
      for (const n of [...sc.transformNodes, ...sc.meshes]) {
        const pb = (n as any).physicsBody;
        if (!pb) continue;
        const p = n.getAbsolutePosition();
        if (Math.hypot(p.x - r.pos[0], p.z - r.pos[2]) < 9) console.log("pbody", n.name, p.x.toFixed(1), p.y.toFixed(1), p.z.toFixed(1));
      }
      { const b = s.botOf(3) as any; const w = (globalThis as any).__tr.world; const hz = []; for (let k = 0; k < w.hazardCount; k++) hz.push([w.hKind[k], w.hPiece[k], Math.round(w.hs[k]), Math.round(w.hd[k]), w.hvA[k].toFixed(1)]); console.log("BOT", "hz", JSON.stringify(hz), "near", JSON.stringify((() => { const n = s.track.nearest({ x: 289, y: 1, z: 149 } as any); return [Math.round(n.progress * s.track.length), n.lateral.toFixed(1), n.piece]; })())); }
    }
    if (process.env.EV && snap.raceTime >= 33 && snap.raceTime < 46 && Math.abs(snap.raceTime % 4) < 0.06) console.log("EV", snap.raceTime.toFixed(1), JSON.stringify(d.worldEvents()).slice(0, 900));
    if (snap.raceTime >= next) {
      next += 2;
      console.log(`t ${snap.raceTime.toFixed(0)} ` + snap.racers.slice(1).map((r, i) => `${i + 1}: lap ${r.lap} ${(r.progress * 100).toFixed(0)}% v${r.speedKmh.toFixed(0)} (${r.pos[0].toFixed(0)},${r.pos[2].toFixed(0)}) ${r.ai?.state ?? ""} h${r.health.toFixed(0)}${r.wrecked ? " W" : ""}`).join(" | "));
    }
  }
}
