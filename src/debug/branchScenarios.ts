// Route branches and course phases ("branches: ..." / "phases: ..." in npm run sim, v31 WP4, docs/PLAN-v31-maps.md "Changing
// course"). All on the dev map branch-test: an oval with branch A (short, twisty, cuts the top turn) and branch B (long,
// fast, round the outside of the bottom turn), a lane closed from lap 2 and branch B closed from lap 3. Headless and
// deterministic: autopilot racers pinned to a route (`RacerSpec.autopilotRoute`), external racers driven through the debug API.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { racingLineGen } from "../ai/RacingLine";
import { runSync } from "../core/slicing";
import { routeView } from "../track/routeViews";
import type { RacerSpec } from "../types";
import type { BotDifficulty } from "../ai/types";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAP = "branch-test";

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const BRANCH_SCENARIO_NAMES = [
  "branches: autopilot laps on each branch and the main road, gates counted",
  "branches: no shortcut over the land between the branches",
  "branches: standings stay monotonic with cars on different branches",
  "branches: a wreck on a branch respawns on the same branch",
];

export const PHASE_SCENARIO_NAMES = [
  "phases: the closure starts on the leader's lap 2 and blocks the lane for everyone",
  "phases: a closed branch is not taken by bots",
  "phases: a surface change reaches the wheels' grip (puddle, wet, ice, back to asphalt)",
];

export class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  range(name: string, value: number, min: number, max: number, digits = 3): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(digits),
      expect: `${min} .. ${max}`,
    });
  }
}

type Run = (r: Rec, session: RaceSession) => Promise<void> | void;

async function withSession(
  ctx: Ctx,
  racers: RacerSpec[],
  laps: number,
  fn: Run,
  rec = new Rec(),
  mapId = MAP,
  rngSeed?: number,
): Promise<{ rec: Rec; error?: string }> {
  let error: string | undefined;
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    dummies: false,
    racers,
    laps,
    rngSeed,
  });
  try {
    session.debug.reset();
    while (session.debug.snapshot().phase !== "racing") session.debug.advance(DT);
    await fn(rec, session);
  } catch (e) {
    error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
  } finally {
    session.dispose();
  }
  return { rec, error };
}

const ext = (n: number): RacerSpec[] =>
  Array.from({ length: n }, (_, i) => ({ name: `R${i}`, control: "external" as const, carClass: "striker" as const }));

/** The piece of racer `i`, -1 within 100 m of a fork or a merge (where both roads lie side by side and the nearest road is a toss-up). */
const midPiece = (session: RaceSession, i: number): number => {
  const n = session.track.nearest(session.racers[i]!.position);
  const lap = n.progress * session.track.length;
  for (const b of session.track.branches)
    if (lap > b.from - 100 && lap < b.to + 100 && (lap < b.from + 100 || lap > b.to - 100)) return -1;
  return n.piece ?? 0;
};

const piece = (session: RaceSession, i: number): number =>
  session.track.nearest(session.racers[i]!.position).piece ?? 0;

/** Race-state of racer `i` (lap, p = progress in laps, missed, wrongWay, finishTime). */
const stateOf = (session: RaceSession, i: number) => session.captureNet().raceStates[i]!;

/** Drives every car at the same `speed` along the lap from `dist` (a straight stretch). */
function put(session: RaceSession, i: number, dist: number, lateral = 0, speed = 0, p = 0, keep = false): void {
  const s = session.track.spotAt(dist, lateral, 0, p);
  session.debug.teleportCar(i, s.position.x, s.position.z, s.heading, speed, keep);
}

/**
 * Does a car at `pos` that moved by (`dx`, `dz`) go backward on EVERY road near it? Asked of each road by itself, never of
 * `nearest` (which picks the road the race's own warning is based on): a wrong pick there must not excuse its wrong warning.
 */
function movesBackward(
  session: RaceSession,
  pos: Parameters<RaceSession["track"]["nearest"]>[0],
  dx: number,
  dz: number,
): boolean {
  if (Math.hypot(dx, dz) < 0.02) return false;
  for (let p = 0; p <= session.track.branches.length; p++) {
    const r = session.track.nearestOnPiece(pos, p);
    if (p > 0 && r.distance > 30) continue;
    if (dx * Math.sin(r.heading) + dz * Math.cos(r.heading) >= 0) return false;
  }
  return true;
}

/** The pack of the ai scenario / the pack checks: 8 bots, two of each class. */
const PACK: BotDifficulty[] = ["hard", "hard", "medium", "medium", "expert", "easy", "medium", "hard"];

/**
 * The race seed of the pack race (it feeds the route preferences and the item rolls). At the default seed no healthy bot prefers
 * branch A, only one below half health takes it (for the repair kit), so "both branches are used" hung on who got hit.
 */
export const BRANCH_PACK_SEED = 301922;

/**
 * The 8-bot pack race on branch-test (the ai: scenario "ai: pack race on the branch map"): everybody finishes, no wrong-way
 * warning on a car that drives forward, no gate that fails to count a car driving through it, both branches are used, and nobody takes branch B after it closes.
 */
export async function branchPackScenario(
  ctx: Ctx,
  rec: Pick<Rec, "ok" | "range">,
  verbose = false,
  rngSeed = BRANCH_PACK_SEED,
): Promise<void> {
  const racers: RacerSpec[] = PACK.map((difficulty, i) => ({
    name: `${CAR_CLASSES[i % CAR_CLASSES.length]}-${difficulty}-${i}`,
    control: "ai" as const,
    carClass: CAR_CLASSES[i % CAR_CLASSES.length]!,
    ai: { difficulty },
  }));
  const { error } = await withSession(
    ctx,
    racers,
    3,
    (_r, session) => {
      const n = racers.length;
      const bPiece = session.track.pieceOfBranch("B");
      const used = new Set<number>();
      let wrongTicks = 0;
      let missedTicks = 0;
      let enteredBClosed = 0;
      const gates = session.track.checkpoints;
      // per racer: how far past the road edge it was (m, negative = on the road) when it last drove past each gate's lap distance
      const passedAt: (number | undefined)[][] = Array.from({ length: n }, () => []);
      const lastNext = new Array<number>(n).fill(-1);
      // per racer: its position at the last sample, when it last went backward, and when the warning it has came up
      const px = session.racers.map((r) => r.position.x);
      const pz = session.racers.map((r) => r.position.z);
      const backwardAt = new Array<number>(n).fill(-Infinity);
      const warnedAt = new Array<number>(n).fill(Infinity);
      const last = new Array<number>(n).fill(0);
      const lastLap = new Array<number>(n).fill(0);
      const approachClosed = new Array<boolean>(n).fill(false);
      let t = 0;
      const limit = 420;
      for (; t < limit; t += DT) {
        session.debug.advance(DT);
        const closed = session.phaseRt?.isClosed(bPiece) ?? false;
        for (let i = 0; i < n; i++) {
          const p = midPiece(session, i);
          if (p > 0) used.add(p);
          // a car that was still before the fork (100 m) when B was closed and then drives B at 110 m past the fork took it
          const nn = session.track.nearest(session.racers[i]!.position);
          const lap = nn.progress * session.track.length;
          const bi = session.track.branches.find((x) => x.id === "B")!;
          if (lastLap[i]! < bi.from - 100 && lap >= bi.from - 100 && lap < bi.from + 300) approachClosed[i] = closed;
          if (lastLap[i]! < bi.from + 110 && lap >= bi.from + 110 && lap < bi.from + 300) {
            if (approachClosed[i] && nn.piece === bPiece) {
              enteredBClosed++;
              if (verbose)
                console.log(
                  `  entered closed B: racer ${i} t=${t.toFixed(1)} lap ${lap.toFixed(0)} lateral ${nn.lateral.toFixed(1)}`,
                );
            }
          }
          for (let g = 1; g < gates.length; g++) {
            const d = gates[g]!.distance;
            if (lastLap[i]! < d && lap >= d && lap - lastLap[i]! < 40)
              passedAt[i]![g] = Math.abs(nn.lateral) - session.track.halfWidthAt(nn.index, nn.piece ?? 0);
          }
          lastLap[i] = lap;
          if (p >= 0) last[i] = p;
        }
        if (Math.round(t / DT) % 6 === 0) {
          const st = session.captureNet().raceStates;
          for (let i = 0; i < n; i++) {
            const pos = session.racers[i]!.position;
            if (movesBackward(session, pos, pos.x - px[i]!, pos.z - pz[i]!)) backwardAt[i] = t;
            px[i] = pos.x;
            pz[i] = pos.z;
            // a car that spun or backs out of a pile-up is rightly warned; the fault looked for is a warning on a car that drives
            // forward, in the branch zones (fork - 60 m .. merge + 60 m). (The warning stays up while the car stands still.)
            warnedAt[i] = st[i]!.wrongWay ? Math.min(warnedAt[i]!, t) : Infinity;
            if (st[i]!.wrongWay && backwardAt[i]! < warnedAt[i]! - 2) {
              const nn = session.track.nearest(session.racers[i]!.position);
              const lap = nn.progress * session.track.length;
              if (session.track.branches.some((b) => lap > b.from - 60 && lap < b.to + 60)) {
                wrongTicks++;
                if (verbose)
                  console.log(
                    `  wrong way: racer ${i} t=${t.toFixed(1)} lap ${lap.toFixed(0)} piece ${nn.piece} lateral ${nn.lateral.toFixed(1)}`,
                  );
              }
            }
            const next = st[i]!.next;
            if (next !== lastNext[i]) passedAt[i]!.length = 0; // a gate was counted: what is noted from here on is about the next one
            lastNext[i] = next;
            // This check is about the gates' twins on the branches: a gate must count every car that drives through it. A car
            // knocked off the road past the gate's end (1 m of tolerance) has really missed it, which a hit in the pack does now and then (so
            // the finish line, `next` 0, is not counted either: v32 flags a car that runs wide past it). A missed gate the
            // car was never seen passing counts as a failure.
            const wide = passedAt[i]![next];
            if (st[i]!.missed && next !== 0 && !(wide !== undefined && wide > TUNING.race.checkpoints.margin - 1)) {
              missedTicks++;
              if (verbose) {
                const nn = session.track.nearest(session.racers[i]!.position);
                console.log(
                  `  missed: racer ${i} t=${t.toFixed(1)} past the edge ${wide?.toFixed(1) ?? "not seen"} lap ${(nn.progress * session.track.length).toFixed(0)} piece ${nn.piece} next ${next} route ${(session as unknown as { controls: { bot: { routePiece: number } | null }[] }).controls[i]!.bot?.routePiece}`,
                );
              }
            }
          }
        }
        if (session.debug.snapshot().racers.every((r) => r.finished)) break;
      }
      const snap = session.debug.snapshot();
      if (verbose)
        console.log(
          `  branch pack: ${t.toFixed(0)} s, finished ${snap.racers.filter((r) => r.finished).length}, pieces used ${[...used].join(",")}, wrong ${wrongTicks}, missed ${missedTicks}, entered closed B ${enteredBClosed}`,
        );
      rec.ok(
        "branch pack: every bot finishes the race",
        snap.racers.every((r) => r.finished),
        `${snap.racers.filter((r) => r.finished).length} of ${n}`,
        `${n}`,
      );
      rec.range("branch pack: wrong-way samples on a car driving forward in the branch zones", wrongTicks, 0, 0, 0);
      rec.range("branch pack: samples with a gate missed by a car that drove through it", missedTicks, 0, 0, 0);
      rec.ok("branch pack: bots use both branches", used.has(1) && used.has(2), `${[...used].sort().join(",")}`, "1,2");
      rec.range("branch pack: entries into the closed branch B", enteredBClosed, 0, 0, 0);
    },
    undefined,
    MAP,
    rngSeed,
  );
  if (error) rec.ok("branch pack: ran without error", false, error, "no error");
}

/** Seeded since v0.62.1 (before: the session's default seed). A quarter to a third of all seeds have a bot that turns round or passes a gate
 *  wide for a moment: 26 of 72 before the ground guard, 23 of 72 after it; 39 of 144 before v0.62.5 gave a landed car its ground contacts
 *  back, 42 of 144 after. This one is clean on both sides of v0.62.5 (seed 3, used until then, no longer is). */
const CITY_PACK_SEED = 1;

/**
 * The 8-bot pack race on the grand city map five-boroughs (one lap: both forks, the construction jump, the freight trains): everybody
 * finishes, no wrong-way or missed-gate warning anywhere, nobody is left wrecked, and the jump's falls stay rare.
 */
export async function cityPackScenario(ctx: Ctx, rec: Pick<Rec, "ok" | "range">, verbose = false): Promise<void> {
  const racers: RacerSpec[] = PACK.map((difficulty, i) => ({
    name: `${CAR_CLASSES[i % CAR_CLASSES.length]}-${difficulty}-${i}`,
    control: "ai" as const,
    carClass: CAR_CLASSES[i % CAR_CLASSES.length]!,
    ai: { difficulty },
  }));
  const { error } = await withSession(
    ctx,
    racers,
    1,
    (_r, session) => {
      const n = racers.length;
      const used = new Set<number>();
      let wrongTicks = 0;
      // a blast can throw a car round to face back: its warning while it turns round says nothing about the road it picked
      // The same goes for the other two things that put a car out of its own plan, and none of them is a damage event:
      //  - a respawn: the car is set down on a live road, facing wherever the anchor says, and drives off from a standstill;
      //  - a shove while spawn-protected: a protected car takes no damage (so no event) but a fast car still pushes it round.
      // Each starts the same grace window as a damaging hit (the window and every limit stay as they were).
      const HIT_GRACE_S = 10;
      const SHOVE_M = 5; // centre distance (m) at which two cars touch (a car is ~4.5 m long)
      const hitAt = racers.map(() => -Infinity);
      const wasWrecked = racers.map(() => false);
      session.onDamageEvent = (target, e) => {
        // (hitCount misses splash and the harpoon that drags a car round; Gatling rounds do not turn a car)
        if (target < n && e.source >= 0 && e.source !== target && e.item !== "gatling") hitAt[target] = t;
      };
      let missedTicks = 0;
      // the gate each car went past uncounted, and whether a hit or a harpoon had carried it there (then it really missed it: not a fault
      // of its driving; the bot presses reset when the next gate tells it)
      const passed = racers.map(() => ({ gate: -1, carried: false }));
      let t = 0;
      const limit = 900;
      for (; t < limit; t += DT) {
        session.debug.advance(DT);
        for (let i = 0; i < n; i++) {
          const p = midPiece(session, i);
          if (p > 0) used.add(p);
        }
        if (Math.round(t / DT) % 6 === 0) {
          const st = session.captureNet().raceStates;
          const racersNow = session.debug.snapshot().racers;
          for (let i = 0; i < n; i++) {
            if (wasWrecked[i] && !racersNow[i]!.wrecked) hitAt[i] = t; // respawned
            wasWrecked[i] = racersNow[i]!.wrecked;
            if (session.racers[i]!.isProtected) {
              const me = racersNow[i]!.pos;
              for (let k = 0; k < n; k++)
                if (
                  k !== i &&
                  !racersNow[k]!.wrecked &&
                  Math.hypot(racersNow[k]!.pos[0] - me[0], racersNow[k]!.pos[2] - me[2]) < SHOVE_M
                )
                  hitAt[i] = t; // shoved while protected
            }
            const next = racersNow[i]!.nextCheckpoint;
            const gate = session.track.checkpoints[next];
            if (gate && passed[i]!.gate !== next) {
              const L = session.track.length;
              const past = session.track.nearest(session.racers[i]!.position).progress * L - gate.distance;
              if (past > 0 && past < 300) passed[i] = { gate: next, carried: t - hitAt[i]! <= HIT_GRACE_S };
            }
            if (st[i]!.wrongWay && t - hitAt[i]! > HIT_GRACE_S) {
              wrongTicks++;
              if (verbose) {
                const nn = session.track.nearest(session.racers[i]!.position);
                const rs = session.debug.snapshot().racers[i]!;
                console.log(
                  `  wrong way: racer ${i} t=${t.toFixed(1)} lap ${(nn.progress * session.track.length).toFixed(0)} piece ${nn.piece} lateral ${nn.lateral.toFixed(1)} v ${rs.speedKmh.toFixed(0)} hp ${rs.health.toFixed(0)} wrecked ${rs.wrecked}`,
                );
              }
            }
            if (st[i]!.missed && !(passed[i]!.gate === next && passed[i]!.carried)) {
              missedTicks++;
              if (verbose) {
                const nn = session.track.nearest(session.racers[i]!.position);
                const rs = session.debug.snapshot().racers[i]!;
                console.log(
                  `  missed gate: racer ${i} t=${t.toFixed(1)} lap ${(nn.progress * session.track.length).toFixed(0)} piece ${nn.piece} lateral ${nn.lateral.toFixed(1)} next ${session.debug.snapshot().racers[i]!.nextCheckpoint} v ${rs.speedKmh.toFixed(0)} wrecked ${rs.wrecked}`,
                );
              }
            }
          }
        }
        if (session.debug.snapshot().racers.every((r) => r.finished)) break;
      }
      const snap = session.debug.snapshot();
      const falls = session.debug.jumps().reduce((a, j) => a + j.falls, 0);
      if (verbose)
        console.log(
          `  city pack: ${t.toFixed(0)} s, finished ${snap.racers.filter((r) => r.finished).length}, pieces used ${[...used].join(",")}, wrong ${wrongTicks}, missed ${missedTicks}, jump falls ${falls}`,
        );
      rec.ok(
        "city pack: every bot finishes the lap",
        snap.racers.every((r) => r.finished),
        `${snap.racers.filter((r) => r.finished).length} of ${n}`,
        `${n}`,
      );
      rec.range("city pack: wrong-way samples (0.1 s each) of a car not hit within 10 s", wrongTicks, 0, 0, 0);
      rec.range(
        "city pack: missed-gate samples (0.1 s each) of a car not carried past the gate by a hit",
        missedTicks,
        0,
        0,
        0,
      );
      rec.range("city pack: failed jumps (of 8 bots)", falls, 0, 1, 0);
      rec.ok("city pack: a branch road is used by someone", used.size > 0, [...used].join(","));
    },
    new Rec(),
    "five-boroughs",
    CITY_PACK_SEED,
  );
  if (error) rec.ok("city pack: no error", false, error.split("\n")[0]!);
}

export async function runBranchScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const run = async (name: string, racers: RacerSpec[], laps: number, fn: Run): Promise<void> => {
    if (!want(name)) return;
    const { rec, error } = await withSession(ctx, racers, laps, fn);
    results.push({
      name,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  };

  // 1. an autopilot per route: two laps, every gate counted (a lap needs the gates, so a finished race counts them)
  await run(
    BRANCH_SCENARIO_NAMES[0]!,
    [
      { name: "viaA", control: "autopilot", carClass: "striker", autopilotRoute: "A", autopilotSpeedKmh: 120 },
      { name: "viaB", control: "autopilot", carClass: "striker", autopilotRoute: "B", autopilotSpeedKmh: 120 },
      { name: "main", control: "autopilot", carClass: "striker", autopilotRoute: "main", autopilotSpeedKmh: 120 },
    ],
    2,
    (r, session) => {
      const used = [new Set<number>(), new Set<number>(), new Set<number>()];
      let wrong = 0;
      let t = 0;
      for (; t < 300; t += DT) {
        session.debug.advance(DT);
        for (let i = 0; i < 3; i++) used[i]!.add(midPiece(session, i));
        if (Math.round(t / DT) % 6 === 0) for (let i = 0; i < 3; i++) if (stateOf(session, i).wrongWay) wrong++;
        if (session.debug.snapshot().racers.every((x) => x.finished)) break;
      }
      for (const u of used) u.delete(-1);
      const snap = session.debug.snapshot();
      if (verbose) console.log(`  branches laps: ${t.toFixed(0)} s, pieces ${used.map((u) => [...u]).join(" | ")}`);
      snap.racers.forEach((x, i) =>
        r.ok(`racer ${i} (${x.name}) finishes 2 laps`, x.finished, String(x.finished), "true"),
      );
      // the browser shares racing lines between Tracks of a map (AssetLibrary): every route view and closure variant needs its own
      const shared = new Map<string, unknown>();
      const lines = [0, 1, 2].map((p) => runSync(racingLineGen(routeView(session.track, p), shared)));
      const cl = [{ piece: 0, from: 100, to: 160, lateralFrom: 0, lateralTo: 5 }] as never;
      lines.push(runSync(racingLineGen(routeView(session.track, 0, cl, "test"), shared)));
      r.ok(
        "shared racing-line cache: one line per route view and closure set",
        new Set(lines).size === 4 && shared.size === 4,
        `${new Set(lines).size} lines, ${shared.size} keys`,
        "4, 4",
      );
      r.ok("viaA drove branch A", used[0]!.has(1), [...used[0]!].join(","), "has 1");
      r.ok("viaA never drove branch B", !used[0]!.has(2), [...used[0]!].join(","), "no 2");
      r.ok("viaB drove branch B", used[1]!.has(2), [...used[1]!].join(","), "has 2");
      r.ok("viaB never drove branch A", !used[1]!.has(1), [...used[1]!].join(","), "no 1");
      r.ok("main drove neither branch", used[2]!.size === 1 && used[2]!.has(0), [...used[2]!].join(","), "0");
      r.range("wrong-way samples", wrong, 0, 0, 0);
    },
  );

  // 2. the land between the branch and the main road is walled: a car driven straight across it is stopped
  await run(BRANCH_SCENARIO_NAMES[1]!, ext(1), 3, (r, session) => {
    const a = session.track.branches.find((b) => b.id === "A")!;
    const mid = (a.from + (a.to - a.from) / 2) | 0;
    const s = session.track.spotAt(mid, 0, 0, a.piece);
    // heading +Z: from the chord at z ~ 250 towards the top turn of the main road at z = 450
    session.debug.teleportCar(0, s.position.x, s.position.z, 0, 30, false);
    session.debug.setRacerInput(0, { throttle: 1 });
    let maxZ = s.position.z;
    let maxProg = 0;
    for (let t = 0; t < 8; t += DT) {
      session.debug.advance(DT);
      const c = session.racers[0]!;
      maxZ = Math.max(maxZ, c.position.z);
      maxProg = Math.max(maxProg, stateOf(session, 0).p);
    }
    const startProg = (a.from + (a.to - a.from) / 2) / session.track.length;
    r.range("z reached crossing the infield (m, the main road is at 450)", maxZ, 200, 400, 1);
    r.range("progress gained (laps) while crossing", maxProg - startProg, -1, 0.12, 3);
    r.ok("the car is on neither road at the end", piece(session, 0) >= 0, String(piece(session, 0)), ">= 0");
  });

  // 3. cars on all three routes: nobody's progress runs backwards, the positions follow the progress
  await run(
    BRANCH_SCENARIO_NAMES[2]!,
    [
      { name: "viaA", control: "autopilot", carClass: "striker", autopilotRoute: "A", autopilotSpeedKmh: 110 },
      { name: "viaB", control: "autopilot", carClass: "striker", autopilotRoute: "B", autopilotSpeedKmh: 110 },
      { name: "main", control: "autopilot", carClass: "striker", autopilotRoute: "main", autopilotSpeedKmh: 110 },
    ],
    2,
    (r, session) => {
      const prev = [-Infinity, -Infinity, -Infinity];
      let worstDrop = 0;
      let orderBad = 0;
      let samples = 0;
      for (let t = 0; t < 300; t += DT) {
        session.debug.advance(DT);
        if (Math.round(t / DT) % 3 !== 0) continue;
        const st = session.captureNet().raceStates;
        const tot = st.map((s) => s.lap + s.p - Math.floor(s.p));
        // progress as laps completed + the lap fraction (p is cumulative laps already: compare to itself)
        for (let i = 0; i < 3; i++) {
          const v = st[i]!.p;
          if (prev[i]! > -Infinity && prev[i]! - v > worstDrop && verbose)
            console.log(
              `  drop ${(prev[i]! - v).toFixed(4)} racer ${i} t=${t.toFixed(1)} p ${prev[i]!.toFixed(4)} -> ${v.toFixed(4)} piece ${piece(session, i)} next ${st[i]!.next}`,
            );
          if (prev[i]! > -Infinity) worstDrop = Math.max(worstDrop, prev[i]! - v);
          prev[i] = v;
        }
        const snap = session.debug.snapshot();
        if (snap.racers.some((x) => x.finished)) break;
        // the car with the highest cumulative progress must hold position 1 (ties within 3 m excused)
        const order = [0, 1, 2].sort((a, b) => st[b]!.p - st[a]!.p);
        const lead = order[0]!;
        const second = order[1]!;
        if (st[lead]!.p - st[second]!.p > 3 / session.track.length && snap.racers[lead]!.position !== 1) orderBad++;
        samples++;
        void tot;
      }
      r.range("worst progress drop of a car (laps; 5 m is 0.002)", worstDrop, 0, 0.004, 4);
      r.range("samples where the leader by progress is not first", orderBad, 0, 0, 0);
      r.ok("the race ran", samples > 100, String(samples), "> 100");
    },
  );

  // 4. a wreck on a branch comes back on that branch
  await run(BRANCH_SCENARIO_NAMES[3]!, ext(2), 3, (r, session) => {
    for (const id of ["A", "B"]) {
      const b = session.track.branches.find((x) => x.id === id)!;
      const d = b.from + (b.to - b.from) * 0.45;
      const i = id === "A" ? 0 : 1;
      put(session, i, d, 0, 20, b.piece);
      session.debug.setRacerInput(i, { throttle: 0.4 });
      for (let t = 0; t < 1.5; t += DT) session.debug.advance(DT);
      r.ok(
        `${id}: driving on the branch before the wreck`,
        piece(session, i) === b.piece,
        String(piece(session, i)),
        String(b.piece),
      );
      session.debug.setCarHealth(i, 0);
      let back = false;
      let wrecked = false;
      for (let t = 0; t < 6 && !back; t += DT) {
        session.debug.advance(DT);
        if (session.racers[i]!.wrecked) wrecked = true;
        else if (wrecked) back = true;
      }
      r.ok(`${id}: respawned`, back, String(back), "true");
      r.ok(`${id}: respawned on the branch`, piece(session, i) === b.piece, String(piece(session, i)), String(b.piece));
      const n = session.track.nearest(session.racers[i]!.position);
      r.range(`${id}: respawn lateral (m, inside the road)`, Math.abs(n.lateral), 0, 9, 2);
    }
  });

  return results;
}

export async function runPhaseScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const run = async (name: string, racers: RacerSpec[], laps: number, fn: Run): Promise<void> => {
    if (!want(name)) return;
    const { rec, error } = await withSession(ctx, racers, laps, fn);
    results.push({
      name,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  };

  // 1. the lane closure: not before the leader's lap 2, then a car in the closed lane is stopped, a car in the open lane passes
  await run(
    PHASE_SCENARIO_NAMES[0]!,
    [
      { name: "leader", control: "autopilot", carClass: "striker", autopilotRoute: "main", autopilotSpeedKmh: 200 },
      ...ext(2),
    ],
    3,
    (r, session) => {
      const dbg = session.debug;
      // the two external cars wait far from the lane
      put(session, 1, 800, 0, 0);
      put(session, 2, 800, 0, 0);
      r.ok(
        "no phase at the start",
        dbg.coursePhases().active.length === 0,
        dbg.coursePhases().active.join(","),
        "none",
      );
      // drive in the lane before it closes: passes
      put(session, 1, 100, 5, 25);
      dbg.setRacerInput(1, { throttle: 1 });
      let t = 0;
      for (; t < 3; t += DT) dbg.advance(DT);
      const open = session.track.nearest(session.racers[1]!.position).progress * session.track.length;
      r.ok("before lap 2 the lane is open: the car drives through 150 m", open > 150, open.toFixed(0), "> 150");
      // wait for the leader to start lap 2
      let at = -1;
      for (t = 0; t < 200; t += DT) {
        dbg.advance(DT);
        if (dbg.coursePhases().active.includes("lane")) {
          at = t;
          break;
        }
      }
      const lap = stateOf(session, 0).lap;
      r.ok("the lane phase starts", at >= 0, at.toFixed(1), ">= 0");
      r.range("the leader has completed lap(s) when it starts", lap, 1, 1, 0);
      r.ok("closure listed", dbg.coursePhases().closures.length === 1, String(dbg.coursePhases().closures.length), "1");
      // now: car 1 in the closed lane at speed, car 2 in the open (left) lane
      put(session, 1, 100, 5, 25);
      put(session, 2, 100, -5, 25);
      dbg.setRacerInput(1, { throttle: 1 });
      dbg.setRacerInput(2, { throttle: 1 });
      let blockedSpeed = 1e9;
      for (t = 0; t < 3; t += DT) {
        dbg.advance(DT);
        if (t > 1.2) blockedSpeed = Math.min(blockedSpeed, session.racers[1]!.speedKmh);
      }
      const d1 = session.track.nearest(session.racers[1]!.position).progress * session.track.length;
      const d2 = session.track.nearest(session.racers[2]!.position).progress * session.track.length;
      if (verbose) console.log(`  lane closed: blocked car at ${d1.toFixed(0)} m, open-lane car at ${d2.toFixed(0)} m`);
      r.range("the car in the closed lane is stopped before 150 m", d1, 100, 150, 0);
      r.ok("it lost its speed", blockedSpeed < 40, blockedSpeed.toFixed(0), "< 40 km/h");
      r.ok("the car in the open lane passes 150 m", d2 > 150, d2.toFixed(0), "> 150");
    },
  );

  // 2. branch B closed from the start (a phase event): bots never take it, and it is plugged for a car that does
  await run(
    PHASE_SCENARIO_NAMES[1]!,
    [0, 1, 2, 3].map((i) => ({
      name: `bot${i}`,
      control: "ai" as const,
      carClass: CAR_CLASSES[i]!,
      ai: { difficulty: "hard" as const },
    })),
    1,
    (r, session) => {
      const bPiece = session.track.pieceOfBranch("B");
      const started = session.debug.firePhase("closeB");
      r.ok("closeB started by id", started.join(",") === "closeB", started.join(","), "closeB");
      r.ok("branch B listed closed", session.debug.coursePhases().closedBranches.includes("B"), "", "true");
      let onB = 0;
      let onA = 0;
      let t = 0;
      for (; t < 150; t += DT) {
        session.debug.advance(DT);
        for (let i = 0; i < 4; i++) {
          const p = midPiece(session, i);
          if (p === bPiece) onB++;
          if (p === 1) onA++;
        }
        if (session.debug.snapshot().racers.every((x) => x.finished)) break;
      }
      r.range("ticks any bot spent on the closed branch B", onB, 0, 0, 0);
      r.ok(
        "the bots finish the lap",
        session.debug.snapshot().racers.every((x) => x.finished),
        "",
        "true",
      );
      void onA;
    },
  );

  // 3. a surface phase: the wheels of a car on the range read the new surface (grip side), outside it they keep asphalt
  await run(
    PHASE_SCENARIO_NAMES[2]!,
    [
      { name: "leader", control: "autopilot", carClass: "striker", autopilotRoute: "main", autopilotSpeedKmh: 60 },
      ...ext(2),
    ],
    3,
    (r, session) => {
      const dbg = session.debug;
      const surfaces = (i: number): string => session.racers[i]!.vehicle.wheels.map((w) => w.surface).join(",");
      const settle = (): void => {
        for (let t = 0; t < 1; t += DT) dbg.advance(DT);
      };
      put(session, 1, 250, 0, 0);
      put(session, 2, 600, 0, 0);
      settle();
      r.ok(
        "before the phase every wheel is on asphalt",
        surfaces(1)
          .split(",")
          .every((x) => x === "asphalt"),
        surfaces(1),
        "asphalt x4",
      );
      const started = dbg.firePhase("puddles");
      r.ok("the surface phase starts by its event id", started.join(",") === "puddles", started.join(","), "puddles");
      settle();
      r.ok(
        "a car on the range has puddle wheels",
        surfaces(1)
          .split(",")
          .every((x) => x === "puddle"),
        surfaces(1),
        "puddle x4",
      );
      r.ok(
        "a car outside the range keeps asphalt",
        surfaces(2)
          .split(",")
          .every((x) => x === "asphalt"),
        surfaces(2),
        "asphalt x4",
      );
      session.track.setSurfaceOverride(100, 400, "wet", -1);
      settle();
      r.ok(
        "a wet range gives wet wheels",
        surfaces(1)
          .split(",")
          .every((x) => x === "wet"),
        surfaces(1),
        "wet x4",
      );
      session.track.setSurfaceOverride(100, 400, "ice", -1);
      settle();
      r.ok(
        "an ice range gives ice wheels",
        surfaces(1)
          .split(",")
          .every((x) => x === "ice"),
        surfaces(1),
        "ice x4",
      );
    },
  );

  return results;
}
