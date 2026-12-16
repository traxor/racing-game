// Missile dodge A/B (docs/AI.md "Known limits"): the same Seeker shots at a bot with the dodge on (A) and off (B).
//   node scripts/run-ts.mjs scripts/probes/aiDodge.ts [--map <id>] [--diff hard,easy] [--shots N] [--dist 40,60,80] [--json <file>]
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { writeFileSync } from "node:fs";
import type { BotDifficulty } from "../../src/ai/types";
import type { RaceSession } from "../../src/race/RaceSession";
import { DT, ai, arcOf, f, lineOffsetFn, makeSession, placeRacer, posOf, r1, wrap, type Ctx } from "./aiBlockedLib";

export interface DodgeShot {
  arc: number;
  dist: number;
  hit: boolean;
  hpLost: number;
  maxLatM: number; // max |lateral - line offset| until the impact (or the whole window on a miss)
  dodged: boolean;
  speedLostKmh: number; // speed at fire minus the minimum over the window
}

const FLIGHT_S = 4;

export async function dodgeShots(ctx: Ctx, mapId: string, difficulty: BotDifficulty, dodgeOff: boolean, nShots: number, dists: number[], speedMs = 30): Promise<DodgeShot[]> {
  const s: RaceSession = await makeSession(ctx, mapId, { racers: [ai("target", difficulty), ai("shooter", difficulty)] });
  const L = s.track.length;
  const lineOff = await lineOffsetFn(s.track);
  const out: DodgeShot[] = [];
  const d = s.debug;
  for (let k = 0; k < nShots; k++) {
    d.reset({ laps: 3 });
    const tgt = s.botOf(0)!;
    const sh = s.botOf(1)!;
    tgt.combat.dodgeOff = dodgeOff;
    (sh as unknown as { combatOff: boolean }).combatOff = true;
    const a0 = (k + 0.5) * (L / nShots);
    const dist = dists[k % dists.length]!;
    placeRacer(s, 0, a0, lineOff(a0), speedMs);
    placeRacer(s, 1, a0 - dist, lineOff(a0 - dist), speedMs);
    // settle 2.5 s with the target's loadout cleared (no flares / shield / box pick-up), then re-place the shooter behind it
    for (let t = 0; t < Math.round(2.5 / DT); t++) {
      d.giveItemTo(0, null);
      d.advance(DT);
    }
    const a1 = arcOf(s.track, posOf(d.snapshot().racers[0]!)).arc;
    placeRacer(s, 1, a1 - dist, lineOff(a1 - dist), d.snapshot().racers[0]!.speedKmh / 3.6);
    d.advance(DT);
    d.giveItemTo(0, null);
    d.giveItemTo(1, "missile");
    d.pressUseItem(1, "primary");
    let sn = d.snapshot();
    const hp0 = sn.racers[0]!.health;
    const hits0 = sn.racers[0]!.hitCount;
    const v0 = sn.racers[0]!.speedKmh;
    const dodges0 = tgt.combat.counts.dodges;
    let minV = v0;
    let maxLat = 0;
    let hitTick = -1;
    for (let t = 0; t < Math.round(FLIGHT_S / DT); t++) {
      d.giveItemTo(0, null);
      sn = d.advance(DT);
      if (sn.racers[0]!.hitCount > hits0) hitTick = hitTick < 0 ? t : hitTick;
      if (hitTick >= 0) continue; // after the impact the car is thrown: only the approach counts
      const q = arcOf(s.track, posOf(sn.racers[0]!));
      maxLat = Math.max(maxLat, Math.abs(q.lateral - lineOff(q.arc)));
      minV = Math.min(minV, sn.racers[0]!.speedKmh);
    }
    out.push({
      arc: Math.round(wrap(a1, L)),
      dist,
      hit: sn.racers[0]!.hitCount > hits0,
      hpLost: r1(hp0 - sn.racers[0]!.health),
      maxLatM: r1(maxLat),
      dodged: tgt.combat.counts.dodges > dodges0,
      speedLostKmh: r1(v0 - minV),
    });
  }
  s.dispose();
  return out;
}

const mean = (a: number[]): number => (a.length ? a.reduce((p, c) => p + c, 0) / a.length : 0);

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const opt = (k: string): string | undefined => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const ctx: Ctx = { wasmBinary, engine: new NullEngine() };
  const maps = (opt("--map") ?? "pinewood-ridge,test-oval").split(",");
  const diffs = (opt("--diff") ?? "hard,easy").split(",") as BotDifficulty[];
  const n = Number(opt("--shots") ?? 24);
  const dists = (opt("--dist") ?? "40,60,80").split(",").map(Number);
  const all: Record<string, unknown> = {};
  for (const m of maps) {
    for (const df of diffs) {
      const A = await dodgeShots(ctx, m, df, false, n, dists);
      const B = await dodgeShots(ctx, m, df, true, n, dists);
      const hitsA = A.filter((x) => x.hit).length;
      const hitsB = B.filter((x) => x.hit).length;
      console.log(`${m} ${df}: A(dodge) hit ${hitsA}/${n}  B(off) hit ${hitsB}/${n}`);
      console.log(`   A: dodged ${A.filter((x) => x.dodged).length}  maxLat mean ${f(mean(A.map((x) => x.maxLatM)))}  speedLost mean ${f(mean(A.map((x) => x.speedLostKmh)))}  hp ${f(mean(A.map((x) => x.hpLost)))}`);
      console.log(`   B: dodged ${B.filter((x) => x.dodged).length}  maxLat mean ${f(mean(B.map((x) => x.maxLatM)))}  speedLost mean ${f(mean(B.map((x) => x.speedLostKmh)))}  hp ${f(mean(B.map((x) => x.hpLost)))}`);
      for (let i = 0; i < n; i++) console.log(`   #${i} arc ${A[i]!.arc} d${A[i]!.dist}  A ${A[i]!.hit ? "HIT " : "miss"} ${A[i]!.dodged ? "dodge" : "     "} lat ${A[i]!.maxLatM}  | B ${B[i]!.hit ? "HIT " : "miss"} lat ${B[i]!.maxLatM}`);
      all[`${m}/${df}`] = { A, B };
    }
  }
  const j = opt("--json");
  if (j) writeFileSync(j, JSON.stringify(all, null, 1));
}
