// Iron Gorge scenarios ("gorge:" in npm run sim, docs/PLAN-v31-maps.md section 11): the broken bridge (every class, healthy and
// with a half-dead engine, clears it), the lap-2 quarry blast, the rockfall on the ledge, the trains at the three level crossings and
// expert bots meeting them. Headless and deterministic; the map data checks are `unit: iron-gorge ...` (unitChecksIronGorge.ts).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RAIL_PORTAL_MOUTHS, RAIL_THROAT } from "../maps/ironGorge";
import { newCrossingState, crossingState } from "../race/worldEventMath";
import { RaceSession } from "../race/RaceSession";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAP = "iron-gorge";

export const GORGE_SCENARIO_NAMES: string[] = [
  ...CAR_CLASSES.flatMap((c) =>
    ["full health", "engine 50%"].map((k) => `gorge: ${c} ${k} clears the broken bridge from a standing start`),
  ),
  "gorge: a car that falls into the gorge is wrecked and respawns before the run-up",
  "gorge: the lap-2 quarry blast closes the cliff-side lane for the rest of the race",
  "gorge: a train wrecks a car on each of the three level crossings, a waiting car is untouched",
  "gorge: rockfall lands on the ledge road and a blast at the cliff triggers a fall",
  "gorge: expert bots meet trains on about half their laps and survive the crossings",
  "gorge: the same seed gives the same trains",
  "gorge: a car driven into a railway tunnel stops at the end of the lit mouth",
];

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  range(name: string, value: number, min: number, max: number): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(3),
      expect: `${min} .. ${max}`,
    });
  }
}

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

const wrap = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

export async function runGorgeScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  if (!GORGE_SCENARIO_NAMES.some(want)) return results;
  const log = (m: string): void => {
    if (verbose) console.log(m);
  };

  const create = (
    racers: { cls: CarClassId; control?: "external" | "ai"; difficulty?: "easy" | "expert" }[],
    laps = 3,
    seed = 17,
  ): Promise<RaceSession> =>
    RaceSession.create({
      engine: ctx.engine,
      map: getMap(MAP)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      laps,
      rngSeed: seed,
      racers: racers.map((r, i) =>
        r.control === "ai"
          ? {
              name: `B${i}`,
              control: "ai" as const,
              carClass: r.cls,
              ai: { difficulty: r.difficulty ?? ("expert" as const) },
            }
          : { name: `R${i}`, control: "external" as const, carClass: r.cls },
      ),
    });
  const start = (s: RaceSession): void => {
    s.debug.reset();
    while (s.debug.snapshot().phase !== "racing") s.debug.advance(DT);
  };
  const put = (s: RaceSession, i: number, dist: number, lateral = 0, speed = 0): void => {
    const p = s.track.spotAt(dist, lateral);
    s.debug.teleportCar(i, p.position.x, p.position.z, p.heading, speed, true);
  };
  /** Park every car but `keep` half a lap away, out of the way of a hazard. */
  const park = (s: RaceSession, keep: number): void => {
    let j = 0;
    s.cars.forEach((_, k) => {
      if (k === keep) return;
      put(s, k, s.track.length / 2 + 150 + 25 * j++, 0, 0);
    });
  };
  const drive = (s: RaceSession, i: number, throttle = 1, lane = 0): void => {
    const cur = s.debug.snapshot().racers[i]!;
    const n = s.track.nearest({ x: cur.pos[0], y: cur.pos[1], z: cur.pos[2] } as never);
    const hErr = wrap(cur.heading - n.heading);
    s.debug.setRacerInput(i, { throttle, steer: Math.max(-1, Math.min(1, (lane - n.lateral) * 0.15 - hErr * 1.5)) });
  };
  const distOf = (s: RaceSession, i: number): number => {
    const p = s.debug.snapshot().racers[i]!.pos;
    return s.track.nearest({ x: p[0], y: p[1], z: p[2] } as never).progress * s.track.length;
  };
  const push = (name: string, r: Rec, error?: string): void => {
    results.push({ name, ok: !error && r.checks.length > 0 && r.checks.every((c) => c.ok), checks: r.checks, error });
  };
  const guard = async (name: string, fn: (r: Rec) => Promise<void> | void): Promise<void> => {
    if (!want(name)) return;
    const r = new Rec();
    let error: string | undefined;
    try {
      await fn(r);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    push(name, r, error);
  };

  // ---- the jump: every class x condition from a standing start 150 m before the lip -------------------------
  {
    const session = await create(CAR_CLASSES.map((cls) => ({ cls })));
    try {
      const plan = session.track.jumps[0]!;
      const d = session.debug;
      for (const [ci, cls] of CAR_CLASSES.entries()) {
        for (const cond of ["full health", "engine 50%"]) {
          const name = `gorge: ${cls} ${cond} clears the broken bridge from a standing start`;
          await guard(name, (r) => {
            start(session);
            park(session, ci);
            put(session, ci, plan.lip - 150, 0, 0);
            if (cond === "engine 50%") d.setCarDamage(ci, "engine", 50);
            let lip = 0;
            let landed = NaN;
            let air = 0;
            let wasAir = false;
            let wrecked = false;
            for (let i = 0; i < 30 / DT; i++) {
              drive(session, ci);
              const s = d.advance(DT).racers[ci]!;
              const a = distOf(session, ci) - plan.lip;
              if (lip === 0 && a >= 0) lip = s.forwardSpeed;
              if (s.wrecked) wrecked = true;
              const inAir = s.wheelsGrounded === 0;
              if (inAir) air += DT;
              if (wasAir && !inAir && Number.isNaN(landed) && air > 0.3) landed = a;
              wasAir = inAir;
              if (wrecked || a > plan.landingTo - plan.lip + 15) break;
            }
            log(
              `  ${cls} ${cond}: lip ${(lip * 3.6).toFixed(1)} km/h (vDesign ${(plan.vDesign * 3.6).toFixed(1)}), landed ${landed.toFixed(1)} m`,
            );
            r.ok("not wrecked (no fall)", !wrecked);
            r.range("lip speed / vReq", lip / plan.vReq, 1.0, 2.5);
            r.range("landed past the gap", landed, plan.gap, plan.landingTo - plan.lip);
          });
        }
      }

      await guard(GORGE_SCENARIO_NAMES[8]!, (r) => {
        start(session);
        park(session, 0);
        // a car dropped over the chasm (a car that left the road over the gap) falls, is wrecked and comes back before the run-up
        put(session, 0, plan.lip + plan.gap / 2, 0, 5);
        let wrecked = false;
        let back = NaN;
        for (let i = 0; i < 12 / DT; i++) {
          d.advance(DT);
          const s = d.snapshot().racers[0]!;
          if (s.wrecked) wrecked = true;
          if (wrecked && !s.wrecked) {
            back = distOf(session, 0) - plan.lip;
            break;
          }
        }
        log(`  fall: wrecked ${wrecked}, respawned ${back.toFixed(0)} m from the lip`);
        r.ok("the car fell and was wrecked", wrecked);
        r.range("it respawns before the lip (run-up side)", back, -400, -20);
      });
    } finally {
      session.dispose();
    }
  }

  // ---- the lap-2 quarry blast ---------------------------------------------------------------------------------
  await guard(GORGE_SCENARIO_NAMES[9]!, async (r) => {
    const map = getMap(MAP)!;
    const ch = map.phases![0]!.changes[0]! as { from: number; to: number };
    // an expert bot leads (the lap-2 trigger follows the leader); two external cars wait on the grid
    const session = await create([{ cls: "striker", control: "ai" }, { cls: "striker" }, { cls: "striker" }], 3);
    try {
      const d = session.debug;
      start(session);
      r.ok("no phase at the start", d.coursePhases().active.length === 0, d.coursePhases().active.join(","), "none");
      let t = 0;
      for (; t < 220 && !d.coursePhases().active.includes("quarryBlast"); t += DT) d.advance(DT);
      log(`  the quarry blast started after ${t.toFixed(0)} s`);
      r.ok(
        "the quarry blast starts when the leader begins lap 2",
        d.coursePhases().active.includes("quarryBlast"),
        d.coursePhases().active.join(","),
        "quarryBlast",
      );
      r.ok(
        "the closure is listed as its tapered steps",
        d.coursePhases().closures.length === map.phases![0]!.changes.length,
        String(d.coursePhases().closures.length),
        String(map.phases![0]!.changes.length),
      );
      // a car in the closed (cliff-side, +) lane is stopped by the rock; a car in the open lane gets through
      put(session, 0, session.track.length / 2 + 300, 0, 0);
      put(session, 1, ch.from - 90, 6.8, 20);
      put(session, 2, ch.from - 90, -5, 20);
      for (let i = 0; i < 6 / DT; i++) {
        drive(session, 1, 1, 6.8);
        drive(session, 2, 1, -5);
        d.advance(DT);
      }
      const d1 = distOf(session, 1);
      const d2 = distOf(session, 2);
      log(
        `  closed-lane car at ${d1.toFixed(0)}, open-lane car at ${d2.toFixed(0)} (closure from ${ch.from.toFixed(0)})`,
      );
      r.ok(
        "the closed-lane car did not pass the rock",
        d1 < ch.from + 15,
        d1.toFixed(0),
        `< ${(ch.from + 15).toFixed(0)}`,
      );
      r.ok(
        "the open-lane car passed the start of the closure",
        d2 > ch.from + 20,
        d2.toFixed(0),
        `> ${(ch.from + 20).toFixed(0)}`,
      );
    } finally {
      session.dispose();
    }
  });

  // ---- trains at the three crossings --------------------------------------------------------------------------
  await guard(GORGE_SCENARIO_NAMES[10]!, async (r) => {
    const map = getMap(MAP)!;
    const crossings = map.events!.find((e) => e.id === "freight-1")!.crossings;
    for (const [k, c] of crossings.entries()) {
      const session = await create([{ cls: "striker" }, { cls: "striker" }], 3, 31 + k);
      try {
        start(session);
        put(session, 0, c, 0, 0);
        put(session, 1, c - 40, 4, 0);
        const car = session.cars[0]!;
        const other = session.cars[1]!;
        session.debug.forceEvent("freight-1");
        // forcing starts the train at the line's start; wait for it to arrive
        let t = 0;
        for (; t < 160 && !car.wrecked; t += DT) session.debug.advance(DT);
        log(`  crossing ${k + 1}: wrecked after ${t.toFixed(1)} s`);
        r.ok(`crossing ${k + 1}: the car on it was wrecked`, car.wrecked);
        r.ok(`crossing ${k + 1}: the car waiting 40 m before it was untouched`, !other.wrecked);
      } finally {
        session.dispose();
      }
    }
  });

  // ---- rockfall ---------------------------------------------------------------------------------------------
  await guard(GORGE_SCENARIO_NAMES[11]!, async (r) => {
    const map = getMap(MAP)!;
    const session = await create([{ cls: "striker" }], 3, 23);
    try {
      start(session);
      const wh = session.worldHazards!;
      r.ok("the map has two rockfall zones", wh.zones.length === 2, String(wh.zones.length), "2");
      for (const z of map.rockfall!) {
        session.debug.forceEvent(z.id);
        const before = wh.rocks!.falls.length;
        r.ok(`${z.id}: a forced fall is planned`, before >= 1, String(before), ">= 1");
        const f = wh.rocks!.falls[wh.rocks!.falls.length - 1]!;
        // every boulder lands within the zone's road range
        let inside = 0;
        for (const b of f.boulders) {
          const n = session.track.nearest({ x: b.x1, y: 0, z: b.z1 } as never);
          const dd = n.progress * session.track.length;
          if (dd >= z.road.from - 8 && dd <= z.road.to + 8) inside++;
        }
        r.ok(
          `${z.id}: every boulder lands on its stretch of road`,
          inside === f.boulders.length,
          `${inside}/${f.boulders.length}`,
          "all",
        );
      }
      // a blast at the cliff starts a fall that is credited to the shooter (zone 0 is blast triggered; let the retrigger time pass)
      for (let i = 0; i < (TUNING.world.rockfall.retriggerS + 60) / DT; i++) session.debug.advance(DT);
      const z0 = wh.zones[0]!;
      const n0 = wh.rocks!.falls.length;
      const c = z0.spec.cliff[Math.floor(z0.spec.cliff.length / 2)]!;
      session.worldBlast(
        session.track
          .spotAt(0, 0)
          .position.clone()
          .set(c.x, c.y - 2, c.z),
        3.5,
        45,
        0,
      );
      r.ok(
        "a blast at the cliff starts a fall",
        wh.rocks!.falls.length > n0,
        `${n0} -> ${wh.rocks!.falls.length}`,
        "more falls",
      );
    } finally {
      session.dispose();
    }
  });

  // ---- bots meet trains -------------------------------------------------------------------------------------
  await guard(GORGE_SCENARIO_NAMES[12]!, async (r) => {
    const laps = 4;
    const session = await create(
      (["striker", "bulwark", "wasp", "lance"] as const).map((cls) => ({
        cls,
        control: "ai" as const,
        difficulty: "expert" as const,
      })),
      laps,
      31,
    );
    try {
      const d = session.debug;
      d.reset();
      // no pickups, no fire: the wrecks counted here come from the world (trains, rock, the gorge) and the driving
      for (let i = 0; i < session.racers.length; i++) {
        const bot = session.botOf(i)!;
        bot.combatOff = true;
        bot.combat.forceRampTake = false;
      }
      const wh = session.worldHazards!;
      const L = session.track.length;
      const trains = wh.events.filter((e) => e.kind === "train");
      const cs = newCrossingState();
      const spots = [...new Set(trains.flatMap((e) => e.crossings.map((c) => Math.round(c.distance))))];
      const flagged = new Set<string>();
      const was = session.cars.map(() => false);
      const lapOf = session.cars.map(() => 0);
      let wrecks = 0;
      let anyWrecks = 0;
      let passes = 0;
      const lastS = session.cars.map(() => 0);
      let tick = 0;
      for (let t = 0; t < laps * 190; t += DT) {
        d.advance(DT);
        tick++;
        const snap = d.snapshot();
        if (snap.phase === "finished") break;
        if (snap.phase !== "racing") continue;
        const sec = tick * DT;
        for (let i = 0; i < session.racers.length; i++) {
          const car = session.cars[i]!;
          const s = session.track.nearest(car.position).progress * L;
          const lap = snap.racers[i]!.lap;
          lapOf[i] = lap;
          for (const re of trains) {
            for (const [ci, c] of re.crossings.entries()) {
              const ahead = (((c.distance - s) % L) + L) % L;
              if (ahead < 110 || ahead > L - 10) {
                crossingState(re, ci, wh.worldSeed, sec, wh.forcedStart[re.index] ?? null, cs);
                if (cs.phase === "warn" || cs.phase === "active") flagged.add(`${i}:${lap}`);
              }
            }
          }
          for (const d0 of spots) {
            const a = lastS[i]!;
            if ((a < d0 && s >= d0 && s - a < 50) || (a > L - 50 && s < 50 && d0 < 50)) passes++;
          }
          lastS[i] = s;
          if (car.wrecked && !was[i]) {
            anyWrecks++;
            log(`  wreck: bot ${i} lap ${lap} at ${s.toFixed(0)} m, t ${sec.toFixed(1)} s`);
            const n = session.track.nearest(car.position).progress * L;
            if (spots.some((d0) => Math.min(Math.abs(n - d0), L - Math.abs(n - d0)) < 25)) wrecks++;
          }
          was[i] = car.wrecked;
        }
      }
      const botLaps = session.racers.length * (laps - 1);
      log(
        `  bot laps flagged: ${flagged.size} of ~${botLaps} (laps 0..${laps - 1} counted), crossing passes ${passes}, train wrecks ${wrecks}`,
      );
      r.ok("the bots drove the crossings (36+ passes)", passes >= 36, String(passes), ">= 36");
      const share = flagged.size / (session.racers.length * laps);
      r.range("share of bot laps that meet a warned or occupied crossing", share, 0.3, 0.8);
      // wrecks of any cause (a boulder, a train, a fall, a crash) per bot lap: the "ai: wrecks per lap" band of the map
      const perLap = anyWrecks / (session.racers.length * laps);
      log(
        `  wrecks of any cause: ${anyWrecks} over ${session.racers.length * laps} bot laps = ${perLap.toFixed(3)} per lap`,
      );
      r.range("wrecks of any cause per bot lap", perLap, 0, 0.25);
      r.ok(
        "at most 1 train wreck per 20 crossings",
        wrecks * 20 <= Math.max(20, passes),
        `${wrecks} / ${passes}`,
        "<= 1 per 20",
      );
    } finally {
      session.dispose();
    }
  });

  // ---- determinism --------------------------------------------------------------------------------------------
  await guard(GORGE_SCENARIO_NAMES[13]!, async (r) => {
    const trace = async (seed: number): Promise<string> => {
      const session = await create([{ cls: "striker" }], 3, seed);
      try {
        start(session);
        const out: string[] = [];
        for (let i = 0; i < 90 / DT; i++) {
          session.debug.advance(DT);
          if (i % 120 === 0)
            out.push(
              session.debug
                .worldEvents()
                .map((e) => `${e.id}:${e.phase}:${e.u.toFixed(2)}`)
                .join(","),
            );
        }
        return out.join("|");
      } finally {
        session.dispose();
      }
    };
    const a = await trace(5);
    const b = await trace(5);
    const c = await trace(6);
    r.ok("the same seed gives the same trains", a === b);
    r.ok("another seed changes the jitter", a !== c);
  });

  // the portals' side walls and the dark wall at the end of the throat are solid: a car can roll into the lit mouth, never into
  // the dark (or onto the rising ground and the trains inside the hill)
  await guard(GORGE_SCENARIO_NAMES[14]!, async (r) => {
    const session = await create([{ cls: "striker" }]);
    try {
      start(session);
      const d = session.debug;
      RAIL_PORTAL_MOUTHS.forEach((m, pi) => {
        const fx = Math.sin(m.heading);
        const fz = Math.cos(m.heading);
        d.teleportCar(0, m.x - fx * 30, m.z - fz * 30, m.heading, 25, true); // 90 km/h, 30 m out
        let deepest = -Infinity;
        for (let i = 0; i < 4 / DT; i++) {
          d.setRacerInput(0, { throttle: 1, steer: 0 });
          d.advance(DT);
          const p = d.snapshot().racers[0]!.pos;
          deepest = Math.max(deepest, (p[0] - m.x) * fx + (p[2] - m.z) * fz);
        }
        log(`portal ${pi}: deepest ${deepest.toFixed(2)} m`);
        r.range(
          `portal ${pi}: the car gets into the mouth but stops before the dark (m in)`,
          deepest,
          RAIL_THROAT - 5,
          RAIL_THROAT,
        );
      });
    } finally {
      session.dispose();
    }
  });

  return results;
}
