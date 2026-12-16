// Case `pack`: 8 AI bots, one race per (map, difficulty, grid seed); lost-time, longest stop, resets, unstuck entries, jam, pace.
import { MAPS } from "../../src/maps";
import { JamTracker } from "../../src/debug/jamTracker";
import type { BotDifficulty } from "../../src/ai/types";
import { DT, SAMPLE_TICKS, SAMPLE_DT, arcOf, botCounters, botRecoveryState, f, makeSession, packSpec, posOf, r1, r2, mean, type Ctx } from "./aiBlockedLib";

export const MENU_MAP_IDS: string[] = MAPS.map((m) => m.id);
export const PACK_CAP_S = 240;
const SLOW_KMH = 10;
const HIT_GRACE_S = 3;
const AFTER_WRECK_S = 3;
const START_SKIP_S = 2;
const JAM = { minCars: 3, maxS: 10, hitGraceS: 3 };
const PILE_KMH = 20;

export interface PackRun {
  map: string;
  difficulty: string;
  seed: number;
  laps: number;
  simSeconds: number;
  finishers: number;
  meanProgress: number; // fraction of the race distance covered, mean over the 8 bots (finished = 1)
  lostSeconds: number; // sum over bots of time below 10 km/h (excl. wrecked, 3 s after a wreck, 3 s after a weapon hit, first 2 s)
  perBotLost: number[];
  unstuckLog: { planned: number; s: number; again: number; reset: number; revM: number }[]; // one per unstuck: planned escape?, seconds, another unstuck within 6 s, a reset within 6 s
  esc: { planned: number; trail: number; giveUps: number };
  lostBy: Record<string, number>; // standing seconds by `recovery state|tactic`
  stopsOver3s: number; // continuous stops of >= 3 s (any bot)
  longestStopS: number;
  longestStop: { bot: number; atS: number; lapM: number; piece: number; recovery: string; tactic: string; dominantTactic: string } | null;
  resets: number;
  unstuckEntries: number;
  jamLongestS: number;
  jams: number;
  wrecks: number;
  wallClockS: number;
}

export async function packRace(ctx: Ctx, mapId: string, difficulty: BotDifficulty, seed: number, lapsCap = 3): Promise<PackRun> {
  const t0w = Date.now();
  const racers = packSpec(difficulty);
  const s = await makeSession(ctx, mapId, { racers, gridSeed: seed });
  const N = racers.length;
  const laps = Math.min(s.laps, lapsCap);
  const d = s.debug;
  d.reset({ laps });
  const track = s.track;
  const L = track.length;
  let sn = d.snapshot();
  const tick0 = sn.tick;
  const prevWrecked = new Uint8Array(N);
  const wreckEndedAt = new Float64Array(N).fill(-1e9);
  const hitAt = new Float64Array(N).fill(-1e9);
  const prevHits = new Int32Array(N);
  const run = new Float64Array(N); // current continuous stop (s, counted seconds)
  const runStart = new Float64Array(N);
  const runStartArc = new Float64Array(N);
  const runStartPiece = new Int32Array(N);
  const runStartRec: string[] = Array(N).fill("");
  const runStartTac: string[] = Array(N).fill("");
  const runTac: Record<string, number>[] = Array.from({ length: N }, () => ({}));
  const lost = new Float64Array(N);
  const lostBy: Record<string, number> = {};
  const ulog: PackRun["unstuckLog"] = [];
  const uOpen: (PackRun["unstuckLog"][number] | null)[] = Array(N).fill(null);
  const uLast: (PackRun["unstuckLog"][number] | null)[] = Array(N).fill(null);
  const uEndAt = new Float64Array(N).fill(-1e9);
  const uStart = new Float64Array(N);
  const uPos: { x: number; z: number }[] = Array.from({ length: N }, () => ({ x: 0, z: 0 }));
  const prevResets = new Int32Array(N);
  const finishedAt: (number | null)[] = Array(N).fill(null);
  let stops3 = 0;
  const stopCounted = new Uint8Array(N);
  let best: PackRun["longestStop"] = null;
  let bestS = 0;
  let wrecks = 0;
  const jam = new JamTracker(JAM);
  let lastAnyHit = -1e9;
  const endStop = (i: number, t: number): void => {
    run[i] = 0;
    stopCounted[i] = 0;
    runTac[i] = {};
    void t;
  };
  while (true) {
    sn = d.advance(SAMPLE_TICKS * DT);
    const t = (sn.tick - tick0) * DT;
    let slowJam = 0;
    for (let i = 0; i < N; i++) {
      const r = sn.racers[i]!;
      {
        const bb = s.botOf(i) as unknown as { recover?: { state?: string; sense?: { escapePlanned?: boolean }; machine?: { resets?: number } } } | null;
        const st = bb?.recover?.state ?? "";
        const rs = bb?.recover?.machine?.resets ?? 0;
        const pp = posOf(r);
        if (rs > prevResets[i]! && uLast[i] && t - uEndAt[i]! < 6) uLast[i]!.reset = 1;
        if (rs > prevResets[i]! && uOpen[i]) uOpen[i]!.reset = 1;
        prevResets[i] = rs;
        if (st === "unstuck" && !uOpen[i]) {
          if (uLast[i] && t - uEndAt[i]! < 6) uLast[i]!.again = 1;
          let near = 1e9;
          for (let j = 0; j < N; j++) if (j !== i) near = Math.min(near, Math.hypot(posOf(sn.racers[j]!).x - pp.x, posOf(sn.racers[j]!).z - pp.z));
          uOpen[i] = { planned: near >= 15 ? 1 : 0, s: 0, again: 0, reset: 0, revM: 0 };
          uStart[i] = t;
          uPos[i]!.x = pp.x;
          uPos[i]!.z = pp.z;
          ulog.push(uOpen[i]!);
        } else if (st !== "unstuck" && uOpen[i]) {
          uOpen[i]!.s = r1(t - uStart[i]!);
          uOpen[i]!.revM = r1(Math.hypot(pp.x - uPos[i]!.x, pp.z - uPos[i]!.z));
          uLast[i] = uOpen[i];
          uEndAt[i] = t;
          uOpen[i] = null;
        }
      }
      if (r.finished && finishedAt[i] === null) finishedAt[i] = t;
      if (r.hitCount > prevHits[i]!) {
        hitAt[i] = t;
        lastAnyHit = t;
      }
      prevHits[i] = r.hitCount;
      if (!r.wrecked && prevWrecked[i]) wreckEndedAt[i] = t;
      if (r.wrecked && !prevWrecked[i]) wrecks++;
      prevWrecked[i] = r.wrecked ? 1 : 0;
      if (r.finished) {
        endStop(i, t);
        continue;
      }
      const slow = r.speedKmh < SLOW_KMH;
      if (r.speedKmh < PILE_KMH && !r.wrecked && t - hitAt[i]! > HIT_GRACE_S) slowJam++;
      const excluded = r.wrecked || t - wreckEndedAt[i]! < AFTER_WRECK_S || t < START_SKIP_S;
      if (r.wrecked || !slow) {
        endStop(i, t);
        continue;
      }
      if (excluded) {
        endStop(i, t);
        continue;
      }
      const inGrace = t - hitAt[i]! < HIT_GRACE_S;
      if (run[i] === 0 && !inGrace) {
        runStart[i] = t;
        const a = arcOf(track, posOf(r));
        runStartArc[i] = a.arc;
        runStartPiece[i] = a.piece;
        runStartRec[i] = botRecoveryState(s, i);
        runStartTac[i] = r.ai?.state ?? "";
      }
      if (inGrace) continue; // paused, neither counted nor broken
      lost[i] += SAMPLE_DT;
      run[i] += SAMPLE_DT;
      const tac = r.ai?.state ?? "";
      const lk = `${botRecoveryState(s, i)}|${tac.split(" ")[0]}`;
      lostBy[lk] = (lostBy[lk] ?? 0) + SAMPLE_DT;
      runTac[i]![tac] = (runTac[i]![tac] ?? 0) + 1;
      if (run[i]! >= 3 && !stopCounted[i]) {
        stopCounted[i] = 1;
        stops3++;
      }
      if (run[i]! > bestS) {
        bestS = run[i]!;
        const dom = Object.entries(runTac[i]!).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
        best = {
          bot: i,
          atS: r1(runStart[i]!),
          lapM: Math.round(runStartArc[i]!),
          piece: runStartPiece[i]!,
          recovery: runStartRec[i]!,
          tactic: runStartTac[i]!,
          dominantTactic: dom,
        };
        // recovery state at the end of the stop is the more telling one: refresh it while the stop grows
        best.recovery = `${runStartRec[i]}->${botRecoveryState(s, i)}`;
      }
    }
    jam.step(slowJam, t - lastAnyHit, SAMPLE_DT);
    if (finishedAt.every((x) => x !== null) || t >= PACK_CAP_S) break;
  }
  const total = (sn.tick - tick0) * DT;
  let unstuck = 0;
  let resets = 0;
  for (let i = 0; i < N; i++) {
    const c = botCounters(s, i);
    unstuck += c.unstuck;
    resets += c.resets;
  }
  const prog = sn.racers.map((r, i) => {
    if (finishedAt[i] !== null) return 1;
    const a = arcOf(track, posOf(r));
    return Math.min(1, (r.lap + a.arc / L) / laps);
  });
  const out: PackRun = {
    map: mapId,
    difficulty,
    seed,
    laps,
    simSeconds: r1(total),
    finishers: finishedAt.filter((x) => x !== null).length,
    meanProgress: r2(mean(prog)),
    lostSeconds: r1(lost.reduce((p, c) => p + c, 0)),
    perBotLost: Array.from(lost, r1),
    lostBy,
    esc: sn.racers.reduce((o, _r, i) => { const b = s.botOf(i) as unknown as { recover?: { planned?: number; trailFallbacks?: number; machine?: { giveUps?: number } } } | null; o.planned += b?.recover?.planned ?? 0; o.trail += b?.recover?.trailFallbacks ?? 0; o.giveUps += b?.recover?.machine?.giveUps ?? 0; return o; }, { planned: 0, trail: 0, giveUps: 0 }),
    unstuckLog: ulog,
    stopsOver3s: stops3,
    longestStopS: r1(bestS),
    longestStop: best,
    resets,
    unstuckEntries: unstuck,
    jamLongestS: r1(jam.longestS),
    jams: jam.jams,
    wrecks,
    wallClockS: r1((Date.now() - t0w) / 1000),
  };
  s.dispose();
  return out;
}

export function packLine(p: PackRun): string {
  const ls = p.longestStop ? `${f(p.longestStopS)}s bot${p.longestStop.bot} @${p.longestStop.lapM}m t${p.longestStop.atS} ${p.longestStop.recovery}/${p.longestStop.dominantTactic}` : "-";
  return `${p.map.padEnd(18)} ${p.difficulty.padEnd(5)} seed ${p.seed} laps ${p.laps} t ${f(p.simSeconds, 0).padStart(3)}s fin ${p.finishers}/8 prog ${f(p.meanProgress, 2)} lost ${f(p.lostSeconds).padStart(5)}s stops>=3s ${p.stopsOver3s} longest ${ls} resets ${p.resets} unstuck ${p.unstuckEntries} jam ${f(p.jamLongestS)}s/${p.jams} wrecks ${p.wrecks} (${f(p.wallClockS, 0)}s wall)`;
}
