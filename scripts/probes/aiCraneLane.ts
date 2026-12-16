// v32 measurement: on Container Port, which lane does each bot take at each canyon, and was the crane's box on that lane when it got there?
//   node scripts/run-ts.mjs scripts/probes/aiCraneLane.ts [difficulty] [-v]
// 6 bots, grid seeds 1-3, 6 laps. A "pass" = a bot crossing a crane drop point. "into box" = the box lay on its lane (clear < 0.5 m) at any
// time while the bot was 0-45 m before the drop point on that lane.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { DT, SAMPLE_TICKS, arcOf, makeSession, packSpec, posOf, wrapHalf } from "./aiBlockedLib";
import type { BotDifficulty } from "../../src/ai/types";

type WH = {
  events: { id: string; kind: string; crossings: { distance: number; x: number; z: number }[] }[];
  obstacles(tick: number, fn: (kind: string, id: number, x: number, y: number, z: number, yaw: number, hx: number, hz: number) => void): void;
};

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const ctx = { wasmBinary, engine: new NullEngine() };
  const v = args.includes("-v");
  const diff = (args.find((a) => !a.startsWith("-")) ?? "hard") as BotDifficulty;
  let passes = 0;
  let into = 0;
  let stood = 0;
  const idle = args.includes("--idle");
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const racers = packSpec(diff, 6);
    if (idle) racers[0] = { ...racers[0]!, control: "external" } as never;
    const s = await makeSession(ctx, "container-port", { racers, gridSeed: seed, worldSeed: seed * 7919 });
    const d = s.debug;
    d.reset({ laps: 6 });
    const L = s.track.length;
    const wh = s.worldHazards as unknown as WH;
    const pieceOf = (pos: { x: number; y: number; z: number }, bp: number): number => {
      const a = s.track.nearestOnPiece?.(pos as never, 0);
      const b = s.track.nearestOnPiece?.(pos as never, bp);
      if (!a || !b) return 0;
      return b.distance < a.distance ? bp : 0;
    };
    const canyons = s.track.branches!.map((br) => {
      const ev = wh.events.find((e) => e.id === `crane-${br.id.toLowerCase()}`)!;
      return { br, drop: ev.crossings[0]!.distance, x: ev.crossings[0]!.x, z: ev.crossings[0]!.z };
    });
    const N = racers.length;
    // per bot per canyon: state of the approach
    const st = canyons.map(() => Array.from({ length: N }, () => ({ inZone: false, hit: false, slow: 0, seen: new Set<number>() })));
    let sn = d.snapshot();
    const t0 = sn.tick;
    while (true) {
      sn = d.advance(SAMPLE_TICKS * DT);
      const t = (sn.tick - t0) * DT;
      const boxLane: number[] = canyons.map(() => -1);
      wh.obstacles(sn.tick, (kind, _id, x, y, z) => {
        if (kind !== "box") return;
        canyons.forEach((c, k) => {
          if (Math.hypot(x - c.x, z - c.z) > 40) return;
          void y;
          boxLane[k] = pieceOf({ x, y: 0, z }, c.br.piece);
        });
      });
      for (let i = 0; i < N; i++) {
        const r = sn.racers[i]!;
        if (r.finished || (idle && i === 0)) continue;
        const pos = posOf(r);
        const a = arcOf(s.track, pos).arc;
        canyons.forEach((c, k) => {
          const rel = wrapHalf(a - c.drop, L);
          const q = st[k]![i]!;
          if (rel > -45 && rel < 0) {
            q.inZone = true;
            if (rel > -30) q.seen.add(boxLane[k]!);
            if (r.speedKmh < 10) q.slow += SAMPLE_TICKS * DT;
          } else if (q.inZone && rel >= 0 && rel < 30) {
            passes++;
            q.hit = q.seen.has(pieceOf(pos, c.br.piece));
            q.seen.clear();
            if (q.hit) into++;
            if (q.slow > 1) stood++;
            if (v || q.hit) console.log(`  seed ${seed} t ${t.toFixed(0)} bot ${i} ${c.br.id} lane ${pieceOf(pos, c.br.piece)} box on ${boxLane[k]} ${q.hit ? "INTO BOX" : ""} slow ${q.slow.toFixed(1)} s`);
            q.inZone = false;
            q.hit = false;
            q.slow = 0;
          } else if (rel <= -45 || rel >= 30) {
            q.inZone = false;
            q.slow = 0;
            q.seen.clear();
          }
        });
      }
      if (sn.racers.every((r) => r.finished) || t >= 400) break;
    }
    s.dispose();
  }
  console.log(`${diff}: passes ${passes}, drove at the box ${into}, stood 1 s+ before a drop point ${stood}`);
}
