// Case `container`: Container Port crane lanes shut late in front of a lone hard bot, plus natural laps with several world seeds.
import type { RaceSession } from "../../src/race/RaceSession";
import {
  DT, ai, arcOf, botCounters, boxesOverlap, f, makeSession, packSpec, placeRacer, posOf, r1, r2, wrapHalf,
  type Ctx,
} from "./aiBlockedLib";

type WH = {
  events: { id: string; kind: string; index: number; crossings: { distance: number; slot: number; x: number; z: number }[]; crane: { wid: number; len: number } | null }[];
  obstacles(tick: number, fn: (kind: string, id: number, x: number, y: number, z: number, yaw: number, hx: number, hz: number) => void): void;
};

export interface ContainerRun {
  canyon: string; // C1 | C2
  lane: "A" | "B"; // the lane the forced cycle shuts (A = main road, B = the branch)
  dTargetM: number;
  start: string; // preFork: on the common road in the route commit window; inLane: on the lane's own road
  delayS: number; // seconds between the forced cycle and the bot's placement (at rest, released at once)
  startBeforeDropM: number;
  startBeforeForkM: number;
  forced: boolean;
  blockAtS: number | null; // seconds after the placement when the box blocks the target lane (clear height < 0.5 m)
  botDistToDropAtBlockM: number | null; // how far the bot was from the drop point then (the achieved D)
  botLaneAtDrop: number; // piece the bot was on when it passed the drop point (0 = A, branch piece = B)
  controlLaneAtDrop: number;
  shutLanePiece: number;
  botWasInShutLane: boolean;
  switchedLane: boolean;
  contacted: boolean; // overlap with the container box
  healthLost: number;
  minSpeedKmh: number; // after getting going
  standstillS: number; // time < 3 km/h after the bot got going
  longestStandstillS: number;
  tMergeFreeS: number | null; // control: seconds from the release to passing the merge
  tMergeS: number | null;
  mergeDelayS: number | null;
  reachedMerge: boolean;
  unstuck: number;
  resets: number;
}

const CAP_S = 45;
const LAND_S = 5.7;

/** The piece (0 = main, branch piece) whose centreline is closer to a point. */
function pieceOf(s: RaceSession, pos: { x: number; y: number; z: number }, branchPiece: number): number {
  const a = s.track.nearestOnPiece?.(pos as never, 0);
  const b = s.track.nearestOnPiece?.(pos as never, branchPiece);
  if (!a || !b) return s.track.nearest(pos as never).piece ?? 0;
  return b.distance < a.distance ? branchPiece : 0;
}

async function oneRun(
  s: RaceSession,
  canyon: string,
  lane: "A" | "B",
  qM: number,
  inLane: boolean,
  delayS: number,
  force: boolean,
  idleS: number,
  atD: number[] = [],
): Promise<{ r: Partial<ContainerRun>; tMerge: number | null; pieceAtDrop: number; tAt: number[] }> {
  const wh = s.worldHazards as unknown as WH;
  const ev = wh.events.find((e) => e.id === `crane-${canyon.toLowerCase()}`)!;
  const br = s.track.branches!.find((b) => b.id === canyon)!;
  const drop = ev.crossings[0]!.distance;
  const L = s.track.length;
  const targetPiece = lane === "A" ? 0 : br.piece;
  const d = s.debug;
  d.reset({ laps: 6 });
  (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
  if (idleS > 0) d.advance(idleS);
  const startArc = drop - qM;
  // the cycle is forced first; the bot is put down `delayS` later (it drives off the grid meanwhile), at rest, in the commit window
  if (force) d.forceEvent(ev.id);
  if (delayS > 0) d.advance(delayS);
  if (inLane && targetPiece !== 0) {
    const sp = s.track.spotAt(startArc, 0, 0, targetPiece);
    d.teleportCar(0, sp.position.x, sp.position.z, sp.heading, 0);
  } else placeRacer(s, 0, startArc, 0, 0, 0);
  let sn = d.snapshot();
  const t0 = sn.tick;
  const c0 = botCounters(s, 0);
  const hp0 = sn.racers[0]!.health;
  let pieceAtDrop = -1;
  let blockAt: number | null = null;
  let botDistAtBlock: number | null = null;
  let contacted = false;
  let minV = Infinity;
  let going = false;
  let stand = 0;
  let cur = 0;
  let longest = 0;
  let tMerge: number | null = null;
  let inShut = false;
  const tAt: number[] = atD.map(() => NaN);
  const spec = s.racers[0]!.spec;
  for (let k = 0; k < Math.round(CAP_S / DT); k++) {
    sn = d.advance(DT);
    const t = (sn.tick - t0) * DT;
    const r = sn.racers[0]!;
    const pos = posOf(r);
    const a = arcOf(s.track, pos);
    const rel = wrapHalf(a.arc - drop, L);
    atD.forEach((dd, i) => {
      if (Number.isNaN(tAt[i]!) && -rel <= dd) tAt[i] = t;
    });
    if (rel > -60 && rel < 10 && pieceOf(s, pos, br.piece) === targetPiece) inShut = true;
    if (pieceAtDrop < 0 && rel >= 0) pieceAtDrop = pieceOf(s, pos, br.piece);
    if (r.speedKmh > 20) going = true;
    if (going) {
      minV = Math.min(minV, r.speedKmh);
      if (r.speedKmh < 3) {
        stand += DT;
        cur += DT;
        longest = Math.max(longest, cur);
      } else cur = 0;
    }
    wh.obstacles(sn.tick, (kind, _id, x, _y, z, yaw, hx, hz) => {
      if (kind !== "box" || Math.hypot(x - ev.crossings[0]!.x, z - ev.crossings[0]!.z) > 40) return;
      const bp = pieceOf(s, { x, y: 0, z }, br.piece);
      if (bp === targetPiece && blockAt === null) {
        blockAt = t;
        botDistAtBlock = -rel;
      }
      if (boxesOverlap(r.pos[0], r.pos[2], r.heading, spec.length, spec.width, x, z, yaw, hz * 2, hx * 2)) contacted = true;
    });
    if (tMerge === null && wrapHalf(a.arc - br.to, L) >= 0 && rel > 0) {
      tMerge = t;
      break;
    }
  }
  const c1 = botCounters(s, 0);
  return {
    pieceAtDrop,
    tMerge,
    tAt,
    r: {
      forced: force,
      startBeforeDropM: qM,
      startBeforeForkM: r1(br.from - startArc),
      blockAtS: blockAt === null ? null : r1(blockAt),
      botDistToDropAtBlockM: botDistAtBlock === null ? null : r1(botDistAtBlock),
      botLaneAtDrop: pieceAtDrop,
      shutLanePiece: targetPiece,
      botWasInShutLane: inShut,
      contacted: contacted || sn.racers[0]!.health < hp0 - 0.5,
      healthLost: r1(hp0 - sn.racers[0]!.health),
      minSpeedKmh: r1(minV),
      standstillS: r1(stand),
      longestStandstillS: r1(longest),
      unstuck: c1.unstuck - c0.unstuck,
      resets: c1.resets - c0.resets,
    },
  };
}

export async function containerForced(ctx: Ctx, log: (l: string) => void): Promise<{ runs: ContainerRun[]; notes: string[] }> {
  const s = await makeSession(ctx, "container-port", { racers: [ai("bot", "hard")] });
  const notes: string[] = [
    `Setup: the crane cycle is forced, the bot (hard, striker, combat off) is put down delayS seconds later AT REST and released at once, so the box lands about ${LAND_S} s after the force. "preFork": Q=150 m before the drop point on the common road (inside the route commit window, ~70 m before the fork), lane A (main road) shut: the bot picks its own lane (a respawn / queue release emulation). "inLane": Q=60 m before the drop point, past the fork, on lane A (main road; a bot teleported onto the branch road drives back to the main road because its route state defaults to the main road, so lane B cannot be tested in lane; a preFork lane-B test is also not possible: a bot put down inside the commit window takes the main road even when the box rests on it (the no-force control then waits ~35 s for the natural cycle), so only lane A, the lane such a bot takes, is shut). Lane A is shut by a cycle forced at t=0 (the box moves B -> A, before the natural cycle 0); lane B by one forced at t=40 s (A -> B, after natural cycle 0). delayS comes from a pilot (time for the bot to cover Q-D from rest) so the bot is about D m from the drop point when the box lands; the achieved distance is reported. Control = the same placement with no force.`,
  ];
  const runs: ContainerRun[] = [];
  const wh = s.worldHazards as unknown as WH;
  const plans: { start: "preFork" | "inLane"; q: number; lanes: ("A" | "B")[]; ds: number[] }[] = [
    { start: "preFork", q: 150, lanes: ["A"], ds: [150, 80, 40, 30] },
    { start: "inLane", q: 60, lanes: ["A"], ds: [40, 10] },
  ];
  for (const canyon of ["C2", "C1"]) {
    const ev = wh.events.find((e) => e.id === `crane-${canyon.toLowerCase()}`)!;
    const br = s.track.branches!.find((b) => b.id === canyon)!;
    const drop = ev.crossings[0]!.distance;
    notes.push(`${canyon}: fork at ${Math.round(br.from)} m, drop point ${Math.round(drop)} m (${Math.round(drop - br.from)} m after the fork), merge ${Math.round(br.to)} m, branch piece ${br.piece}`);
    for (const plan of plans) {
      for (const lane of plan.lanes) {
        const idleS = lane === "A" ? 0 : 40;
        const inLane = plan.start === "inLane";
        const pilot = await oneRun(s, canyon, lane, plan.q, inLane, 0, false, idleS, plan.ds);
        for (const [i, D] of plan.ds.entries()) {
          const tD = pilot.tAt[i]!;
          const delay = D >= plan.q || Number.isNaN(tD) ? LAND_S : Math.max(0, LAND_S - tD);
          const ctl = await oneRun(s, canyon, lane, plan.q, inLane, delay, false, idleS);
          const trial = await oneRun(s, canyon, lane, plan.q, inLane, delay, true, idleS);
          const md = trial.tMerge !== null && ctl.tMerge !== null ? trial.tMerge - ctl.tMerge : null;
          const run: ContainerRun = {
            canyon,
            lane,
            dTargetM: D,
            start: plan.start,
            delayS: r1(delay),
            ...(trial.r as ContainerRun),
            controlLaneAtDrop: ctl.pieceAtDrop,
            switchedLane: ctl.pieceAtDrop !== trial.pieceAtDrop,
            tMergeFreeS: ctl.tMerge === null ? null : r1(ctl.tMerge),
            tMergeS: trial.tMerge === null ? null : r1(trial.tMerge),
            mergeDelayS: md === null ? null : r1(md),
            reachedMerge: trial.tMerge !== null,
          };
          runs.push(run);
          log(
            `${canyon} ${plan.start.padEnd(7)} shut ${lane} D=${String(D).padStart(3)}m (delay ${f(run.delayS)}s): box blocks ${run.blockAtS ?? "-"}s after the placement, bot ${run.botDistToDropAtBlockM ?? "-"}m from drop | lane ctl ${run.controlLaneAtDrop} trial ${run.botLaneAtDrop} (shut ${run.shutLanePiece}) in-shut-lane ${run.botWasInShutLane ? "YES" : "no "} switched ${run.switchedLane ? "YES" : "no "} | contact ${run.contacted ? "YES" : "no "} hp-${f(run.healthLost, 0)} minV ${f(run.minSpeedKmh, 0)} stand ${run.standstillS}s/${run.longestStandstillS}s | merge ${run.tMergeS === null ? "NOT REACHED in 45" : run.tMergeS + "s"} vs free ${run.tMergeFreeS ?? "NOT REACHED"}s (+${run.mergeDelayS ?? "-"}s) unstuck ${run.unstuck} resets ${run.resets}`,
          );
        }
      }
    }
  }
  // a box that already lies on the bot's lane (t = 40 s: cycle 0 has put it on lane A), bot put down in the commit window, nothing forced
  for (const canyon of ["C2", "C1"]) {
    const free = await oneRun(s, canyon, "A", 150, false, 0, false, 0);
    const rest = await oneRun(s, canyon, "A", 150, false, 0, false, 40);
    const line = `${canyon} resting box on lane A (t=40 s), bot put down at 150 m in the commit window, no force: lane ${rest.pieceAtDrop} contact ${rest.r.contacted ? "YES" : "no"} stand ${rest.r.standstillS}s/${rest.r.longestStandstillS}s merge ${rest.tMerge === null ? "NOT REACHED in 45" : r1(rest.tMerge) + "s"} vs ${free.tMerge === null ? "-" : r1(free.tMerge)}s with lane A free (t=0) unstuck ${rest.r.unstuck} resets ${rest.r.resets}`;
    notes.push(line);
    log(line);
  }
  s.dispose();
  return { runs, notes };
}

export interface NaturalRow {
  worldSeed: number;
  difficulty: string;
  laps: number;
  lapsCompleted: number;
  lapsWithStop: number; // laps with a stop (< 5 km/h for 1 s+) within 60 m of a crane drop point
  stops: number;
  longestStopS: number;
  unstuck: number;
  resets: number;
  lapSeconds: number[];
}

/** Natural laps: the crane cycles on its own schedule (different world seeds shift the jitter). */
export async function containerNatural(ctx: Ctx, worldSeed: number, difficulty: "hard" | "easy", log: (l: string) => void): Promise<NaturalRow> {
  const { getMap } = await import("../../src/maps");
  const { RaceSession } = await import("../../src/race/RaceSession");
  const { HEADLESS_GRAPHICS } = await import("../../src/app/GraphicsConfig");
  const s = await RaceSession.create({ engine: ctx.engine, map: getMap("container-port")!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary: ctx.wasmBinary, racers: [ai("bot", difficulty)], dummies: false, worldSeed, gridSeed: 1 });
  const wh = s.worldHazards as unknown as WH;
  const drops = wh.events.filter((e) => e.kind === "crane").map((e) => e.crossings[0]!.distance);
  const L = s.track.length;
  const d = s.debug;
  d.reset({ laps: 6 });
  (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
  let sn = d.snapshot();
  const t0 = sn.tick;
  let cur = 0;
  let stops = 0;
  let longest = 0;
  const lapStop = new Set<number>();
  let lapNow = 0;
  while (true) {
    sn = d.advance(DT * 3);
    const r = sn.racers[0]!;
    lapNow = r.lap;
    const a = arcOf(s.track, posOf(r)).arc;
    const near = drops.some((x) => Math.abs(wrapHalf(a - x, L)) < 60);
    if (near && r.speedKmh < 5 && !r.wrecked && sn.raceTime > 3) {
      cur += DT * 3;
      if (cur >= 1 && !lapStop.has(lapNow * 1000 + stops)) {
        if (cur - DT * 3 < 1) {
          stops++;
          lapStop.add(lapNow);
        }
      }
      longest = Math.max(longest, cur);
    } else cur = 0;
    if (r.finished || (sn.tick - t0) * DT > 330) break;
  }
  const c = botCounters(s, 0);
  const times = d.racerTimes(0);
  const row: NaturalRow = {
    worldSeed,
    difficulty,
    laps: 6,
    lapsCompleted: times.lapTimes.length,
    lapsWithStop: lapStop.size,
    stops,
    longestStopS: r1(longest),
    unstuck: c.unstuck,
    resets: c.resets,
    lapSeconds: times.lapTimes.map(r1),
  };
  log(`natural world seed ${worldSeed} ${difficulty}: ${row.lapsCompleted}/6 laps, laps with a stop near a drop point ${row.lapsWithStop} (stops ${row.stops}, longest ${row.longestStopS}s), unstuck ${row.unstuck}, resets ${row.resets}, lap times ${row.lapSeconds.join(" ")}`);
  s.dispose();
  void packSpec;
  void r2;
  return row;
}
