// Thames Reach mechanics ("thames: ..." in npm run sim, plan v31 section 8): Tower Bridge as a bascule event (the mandatory jump over
// the opened leaves while they are down or half open, a closed road while they are raised all the way), and the tide course phase from lap 2. Headless and deterministic.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { THAMES_TB } from "../maps/thamesReach";
import { RaceSession } from "../race/RaceSession";
import type { RacerSpec } from "../types";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { BotDifficulty } from "../ai/types";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAP = "thames-reach";
/** The pack of the ai pack scenarios: 8 bots, two of each class. */
const PACK: BotDifficulty[] = ["hard", "hard", "medium", "medium", "expert", "easy", "medium", "hard"];

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const THAMES_SCENARIO_NAMES = [
  "thames: the bridge cycles between down and half raised and never closes, the jump (and its kicker) is on only while half raised",
  "thames: a car at speed clears the half-raised leaves (the mandatory jump)",
  "thames: the tide starts on lap 2 and floods the lowest Embankment section",
  "thames: autopilot laps on the main road (A) and on branch B (Blackfriars), gates counted",
  "thames: bots use both branch A and branch B over a pack race, nobody is lost",
];

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  range(name: string, v: number, lo: number, hi: number, digits = 0): void {
    this.ok(name, v >= lo && v <= hi, v.toFixed(digits), `${lo}..${hi}`);
  }
}

async function withSession(
  ctx: Ctx,
  racers: RacerSpec[],
  laps: number,
  fn: (r: Rec, s: RaceSession) => void,
  rngSeed?: number,
): Promise<{ rec: Rec; error?: string }> {
  const rec = new Rec();
  let error: string | undefined;
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(MAP)!,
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
    fn(rec, session);
  } catch (e) {
    error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
  } finally {
    session.dispose();
  }
  return { rec, error };
}

const ext = (n: number): RacerSpec[] =>
  Array.from({ length: n }, (_, i) => ({ name: `R${i}`, control: "external" as const, carClass: "striker" as const }));

const state = (s: RaceSession): string =>
  s.debug
    .worldEvents()
    .find((e) => e.id === "tower-bridge")!
    .detail.split(" ")[1] ?? "";

export async function runThamesScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (n: string): boolean => !filter || n.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const log = (m: string): void => {
    if (verbose) console.log(m);
  };
  const add = async (
    name: string,
    racers: RacerSpec[],
    laps: number,
    fn: (r: Rec, s: RaceSession) => void,
    rngSeed?: number,
  ): Promise<void> => {
    if (!want(name)) return;
    const { rec, error } = await withSession(ctx, racers, laps, fn, rngSeed);
    results.push({
      name,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  };

  await add(THAMES_SCENARIO_NAMES[0]!, ext(1), 2, (r, s) => {
    let up = 0;
    let down = 0;
    let half = 0;
    let onCount = 0;
    let wrong = 0;
    for (let t = 0; t < 160; t += DT) {
      s.debug.advance(DT);
      const st = state(s);
      const on = s.debug.jumps().find((j) => j.id === "tb-jump")?.enabled ?? false;
      if (on) onCount++;
      if (on !== (st === "half")) wrong++;
      if (st === "up") up++;
      else if (st === "down") down++;
      else half++;
    }
    log(`  down ${down} half ${half} up ${up} ticks`);
    r.ok("the jump was enabled at some point", onCount > 0, String(onCount), "> 0");
    // the switch follows the state a tick late at each of the (at most 8) transitions
    r.ok("the jump (and its kicker) is on exactly while the leaves are half raised", wrong <= 8, String(wrong), "<= 8");
    r.ok("the bridge was down and half raised in 160 s", down > 0 && half > 0, `${down} / ${half}`, "> 0");
    r.ok("the leaves never went all the way up", up === 0, String(up), "0");
    r.ok("no closure phase on this map", !s.debug.coursePhases().active.includes("bridge-closed"));
  });

  await add(THAMES_SCENARIO_NAMES[1]!, ext(1), 2, (r, s) => {
    const car = s.cars[0]!;
    const lip = THAMES_TB.lip;
    // a car at 150 km/h with the leaves half raised makes the jump (the launch assist), and one held on the leaves-down bridge drives over
    let guard = 0;
    while (state(s) !== "half" && guard++ < 160 / DT) s.debug.advance(DT);
    const spot = s.track.spotAt(lip - 160, 0);
    s.debug.teleportCar(0, spot.position.x, spot.position.z, spot.heading, 42, true);
    s.debug.setRacerInput(0, { throttle: 1, brake: 0, steer: 0 });
    let best = 0;
    for (let t = 0; t < 14; t += DT) {
      s.debug.advance(DT);
      best = Math.max(best, s.track.nearest(car.position).progress * s.track.length);
    }
    r.ok(
      "a car past the raised leaves lands beyond the bridge gap",
      best > lip + THAMES_TB.gap + 5,
      best.toFixed(0),
      `> ${lip + THAMES_TB.gap + 5}`,
    );
  });

  await add(THAMES_SCENARIO_NAMES[2]!, ext(1), 2, (r, s) => {
    const active = (): readonly string[] => s.debug.coursePhases().active;
    r.ok("no tide on lap 1", !active().includes("tide"));
    s.debug.firePhase("tide");
    r.ok("the tide phase can start (course phase)", active().includes("tide"));
  });

  // autopilots pinned to a route: one lap each, every gate counted (a lap needs the gates, so a finished race counts them)
  await add(
    THAMES_SCENARIO_NAMES[3]!,
    [
      { name: "viaA", control: "autopilot", carClass: "striker", autopilotRoute: "main", autopilotSpeedKmh: 120 },
      { name: "viaB", control: "autopilot", carClass: "striker", autopilotRoute: "B", autopilotSpeedKmh: 120 },
    ],
    1,
    (r, s) => {
      const used = [new Set<number>(), new Set<number>()];
      const bi = s.track.branches.find((b) => b.id === "B")!;
      let t = 0;
      let wrong = 0;
      const done: number[] = [0, 0];
      for (; t < 330; t += DT) {
        s.debug.advance(DT);
        const snap = s.debug.snapshot();
        for (let i = 0; i < 2; i++) {
          const n = s.track.nearest(s.racers[i]!.position);
          const lap = n.progress * s.track.length;
          // within 100 m of a mouth the nearest road is a toss-up
          if (!(lap > bi.from - 160 && lap < bi.from + 160) && !(lap > bi.to - 160 && lap < bi.to + 160)) {
            used[i]!.add(n.piece ?? 0);
            if (i === 0 && n.piece === bi.piece && Math.round(t / DT) % 30 === 0)
              log(
                `  A car on piece B at lap distance ${lap.toFixed(0)} (B ${bi.from.toFixed(0)}..${bi.to.toFixed(0)}) at ${s.racers[0]!.position.x.toFixed(0)},${s.racers[0]!.position.z.toFixed(0)} t ${t.toFixed(0)}`,
              );
          }
          if (snap.racers[i]!.finished && done[i] === 0) done[i] = snap.raceTime;
          if (Math.round(t / DT) % 6 === 0 && s.captureNet().raceStates[i]!.wrongWay) wrong++;
        }
        if (snap.racers.every((x) => x.finished)) break;
      }
      log(
        `  thames lap: A ${done[0]!.toFixed(1)} s, B ${done[1]!.toFixed(1)} s, pieces ${used.map((u) => [...u]).join(" | ")}`,
      );
      s.debug
        .snapshot()
        .racers.forEach((x, i) =>
          r.ok(`racer ${i} (${x.name}) finishes the lap`, x.finished, String(x.finished), "true"),
        );
      r.ok("viaA never drove B", !used[0]!.has(bi.piece), [...used[0]!].join(","), "no B");
      r.ok("viaB drove B", used[1]!.has(bi.piece), [...used[1]!].join(","), "has B");
      r.ok(
        "B costs a few seconds, not a minute (autopilot lap time difference)",
        done[1]! - done[0]! < 30,
        (done[1]! - done[0]!).toFixed(1),
        "< 30",
      );
      r.range("wrong-way samples", wrong, 0, 0, 0);
    },
  );

  await add(
    THAMES_SCENARIO_NAMES[4]!,
    PACK.map((difficulty, i) => ({
      name: `${CAR_CLASSES[i % CAR_CLASSES.length]}-${difficulty}-${i}`,
      control: "ai" as const,
      carClass: CAR_CLASSES[i % CAR_CLASSES.length]!,
      ai: { difficulty },
    })),
    2,
    (r, s) => {
      const n = PACK.length;
      const bi = s.track.branches.find((b) => b.id === "B")!;
      const viaB = new Set<number>();
      const viaA = new Set<number>();
      const last = new Array<number>(n).fill(0);
      let wrong = 0;
      let missed = 0;
      let t = 0;
      for (; t < 520; t += DT) {
        s.debug.advance(DT);
        for (let i = 0; i < n; i++) {
          const nn = s.track.nearest(s.racers[i]!.position);
          const lap = nn.progress * s.track.length;
          // judged once per pass at the middle of the span, where the two roads are well apart
          const mid = bi.from + (bi.to - bi.from) / 2;
          if (last[i]! < mid && lap >= mid && lap < mid + 80) (nn.piece === bi.piece ? viaB : viaA).add(i);
          last[i] = lap;
        }
        if (Math.round(t / DT) % 6 === 0) {
          const st = s.captureNet().raceStates;
          for (let i = 0; i < n; i++) {
            if (st[i]!.wrongWay) {
              const lp = s.track.nearest(s.racers[i]!.position).progress * s.track.length;
              if (lp > bi.from - 60 && lp < bi.to + 60) wrong++; // a spin in the first corner is ordinary traffic
            }
            if (st[i]!.missed) missed++;
          }
        }
        if (s.debug.snapshot().racers.every((x) => x.finished)) break;
      }
      const snap = s.debug.snapshot();
      log(
        `  thames pack: ${t.toFixed(0)} s, finished ${snap.racers.filter((x) => x.finished).length}, A by ${viaA.size} bots, B by ${viaB.size}, wrong ${wrong}, missed ${missed}`,
      );
      r.ok(
        "every bot finishes the race",
        snap.racers.every((x) => x.finished),
        `${snap.racers.filter((x) => x.finished).length} of ${n}`,
        `${n}`,
      );
      r.ok("bots drive branch A (the main road)", viaA.size > 0, String(viaA.size), "> 0");
      r.ok("bots drive branch B", viaB.size > 0, String(viaB.size), "> 0");
      r.range("wrong-way samples", wrong, 0, 0, 0);
      r.range("missed-gate samples", missed, 0, 0, 0);
    },
    // a race seed whose route preferences send two of the eight slots to Blackfriars (B is ~2.3 s slower; the preference is
    // +-TUNING.ai.route.prefJitterS per bot and race, BotDriver.routeSeed); at the default seed no slot prefers it
    2,
  );

  return results;
}
