// Breakable ice scenarios ("ice: hole ..."): holes on Frostline Pass's ice lane, headless (npm run sim, filter "ice: hole").
// A parked car on a fresh hole sinks and respawns on the shore; a car at race speed skims a missile hole, a slow one drops
// in; a refrozen hole holds a car; a barrier sinks; the whole thing is deterministic. Numbers are logged with -v.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { racingLine } from "../ai/RacingLine";
import { holeRadius, isIce } from "../race/IceHoles";
import type { IceBlastKind } from "../race/IceHoles";
import { RaceSession } from "../race/RaceSession";
import type { Check, ScenarioResult } from "./scenarios";
import { bestOf, workMs } from "./hostLoad";

const DT = TUNING.sim.fixedDt;
const MAP_ID = "frostline-pass";

export const ICE_HOLE_SCENARIO_NAMES = [
  "ice: hole sinks a parked car",
  "ice: hole skim threshold",
  "ice: hole slow car drops in",
  "ice: hole direct hit clears",
  "ice: hole refrozen holds a car",
  "ice: hole barrier sinks",
  "ice: hole determinism",
  "perf: ice holes (12 holes, 8 cars on the ice lane)",
  "ai: bots go round an open ice hole",
  "ai: a bot with a mine drops it on the ice lane",
  "weapons:iceMissileOpensHole",
  "weapons:iceDartSmallHole",
  "weapons:iceHornetDecalOnly",
  "weapons:iceMineHole",
  "weapons:iceNoHoleOnShore",
  "weapons:iceNoHoleHighBlast",
];

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

class Rec {
  readonly checks: Check[] = [];
  range(name: string, value: number, min: number, max: number): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(3),
      expect: `${min} .. ${max}`,
    });
  }
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
}

type Run = (r: Rec, session: RaceSession, log: (m: string) => void) => void;

/** One hole of `kind` right now at (x, z) on the ice, credited to `owner`. */
function breakAt(session: RaceSession, x: number, z: number, kind: IceBlastKind = "missile", owner = -1): void {
  session.breakIce(new Vector3(x, session.track.heightAt(x, z) + 0.3, z), kind, owner);
}

export async function runIceHoleScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  if (!ICE_HOLE_SCENARIO_NAMES.some(want)) return [];
  const map = getMap(MAP_ID);
  if (!map) return [];
  const results: ScenarioResult[] = [];
  const log = (msg: string): void => {
    if (verbose) console.log(msg);
  };
  const lane = map.surfaces!.find((s) => s.kind === "ice")!;
  /** A straight stretch of the lane (the ice straight): [lap distance of the hole, approach length]. */
  const HOLE_AT = lane.from + 340;

  const withSession = async (name: string, fn: Run, racers = 1): Promise<void> => {
    if (!want(name)) return;
    const r = new Rec();
    let error: string | undefined;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      racers: Array.from({ length: racers }, (_, i) => ({ name: `R${i}`, control: "external" as const })),
    });
    try {
      fn(r, session, log);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    } finally {
      session.dispose();
    }
    results.push({ name, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
  };

  /**
   * Drives the lone racer at `kmh` over a fresh missile hole: the blast goes off when the car is 0.9 s from the hole's centre
   * (the crack phase is over 0.5 s before it arrives, the hole is wide open); returns what happened.
   */
  const crossing = (
    session: RaceSession,
    kmh: number,
  ): { sunk: boolean; wrecked: boolean; drowned: boolean; minY: number; iceY: number; time: number } => {
    const d = session.debug;
    const track = session.track;
    const hole0 = track.spotAt(HOLE_AT, 0);
    const approach = Math.max(10, (kmh / 3.6) * 0.9);
    const start = track.spotAt(HOLE_AT - approach, 0);
    d.reset();
    d.teleport(start.position.x, start.position.z, start.heading, kmh / 3.6);
    d.setInput({ throttle: 1 });
    breakAt(session, hole0.position.x, hole0.position.z, "missile");
    let sunk = false;
    let wrecked = false;
    let drowned = false;
    let minY = Infinity;
    const car = session.racers[0]!;
    const iceY = track.heightAt(hole0.position.x, hole0.position.z);
    const fx = Math.sin(hole0.heading);
    const fz = Math.cos(hole0.heading);
    let t = 0;
    for (; t < 6; t += DT) {
      d.advance(DT);
      sunk ||= car.iceState === "sunk";
      wrecked ||= car.wrecked;
      drowned ||= car.wreckCause === "drowned";
      minY = Math.min(minY, car.position.y);
      const past = (car.position.x - hole0.position.x) * fx + (car.position.z - hole0.position.z) * fz;
      if (past > 22 && !car.wrecked) break;
    }
    d.setInput(null);
    return { sunk, wrecked, drowned, minY, iceY, time: t };
  };

  await withSession("ice: hole sinks a parked car", (r, session) => {
    const d = session.debug;
    const track = session.track;
    const car = session.racers[0]!;
    const spot = track.spotAt(HOLE_AT, 0);
    d.reset();
    d.teleport(spot.position.x, spot.position.z, spot.heading, 0);
    d.advance(0.3);
    r.ok("the car starts on the ice lane", isIce(track, car.position.x, car.position.z));
    breakAt(session, spot.position.x, spot.position.z, "missile", 0);
    const holes = session.iceHoles!;
    r.ok("a hole exists", holes.list.length === 1);
    r.range("full radius (m)", holes.list[0]!.r0, 3.5, 3.5);
    let tSunk = -1;
    let tWreck = -1;
    let t = 0;
    for (; t < 4; t += DT) {
      d.advance(DT);
      if (tSunk < 0 && car.iceState === "sunk") tSunk = t;
      if (tWreck < 0 && car.wrecked) {
        tWreck = t;
        break;
      }
    }
    log(`  parked car: sunk at ${tSunk.toFixed(2)} s, wrecked at ${tWreck.toFixed(2)} s after the blast`);
    r.range("the ice holds for the crack phase (sunk no earlier than, s)", tSunk, TUNING.ice.holes.crackS - 0.01, 2);
    r.range(
      "wrecked within ~1.6 s of the opening (s after the blast)",
      tWreck,
      TUNING.ice.holes.crackS,
      TUNING.ice.holes.crackS + 1.6 + 0.4,
    );
    r.ok("wreck cause is drowned", car.wreckCause === "drowned");
    r.ok(
      "kill credit: the owner's counter",
      (session.iceKills[0] ?? 0) === 0,
      String(session.iceKills[0] ?? 0),
      "0 (own hole: no self credit)",
    );
    for (let i = 0; i < Math.round((TUNING.damage.wreckSeconds + 0.5) / DT) && car.wrecked; i++) d.advance(DT);
    r.ok("respawned", !car.wrecked);
    // v28: a wreck comes back on the road where the car last was (here the lane, 8 m behind the hole), clear of the hole
    const hole = holes.list[0]!;
    r.ok(
      "respawns back on the lane, clear of the hole (v28 road anchor)",
      car.iceState === "none" &&
        Math.hypot(car.position.x - hole.x, car.position.z - hole.z) >= hole.r0 + TUNING.respawn.hazardClearM - 0.5,
    );
    r.range("respawned at full health", car.health, car.spec.damage.maxHealth, car.spec.damage.maxHealth);
  });

  await withSession("ice: hole skim threshold", (r, session) => {
    let minSkim = Infinity;
    const rows: string[] = [];
    for (const kmh of [20, 30, 40, 50, 60, 70, 80, 100, 120, 140]) {
      const o = crossing(session, kmh);
      rows.push(`${kmh}:${o.sunk ? "sunk" : "skim"}`);
      if (!o.sunk && !o.wrecked) minSkim = Math.min(minSkim, kmh);
    }
    log(`  skim threshold: ${rows.join(" ")}`);
    r.range("skim threshold, the slowest crossing that stays on top (km/h)", minSkim, 40, 110);
    const o = crossing(session, 120);
    r.ok("120 km/h skims a missile hole", !o.sunk && !o.wrecked);
    r.ok(
      "... and stays on the ice (above the surface)",
      o.minY > o.iceY - 0.3,
      o.minY.toFixed(2),
      `> ${(o.iceY - 0.3).toFixed(2)}`,
    );
    r.ok("... the ice came back (chassis collides with ice)", session.racers[0]!.iceState === "none");
  });

  await withSession("ice: hole slow car drops in", (r, session) => {
    const o = crossing(session, 30);
    log(`  30 km/h: sunk ${o.sunk} wrecked ${o.wrecked} after ${o.time.toFixed(2)} s`);
    r.ok("30 km/h car sinks", o.sunk);
    r.ok("and is wrecked (drowned)", o.wrecked && o.drowned);
  });

  await withSession("ice: hole direct hit clears", (r, session) => {
    // a car on the lane at race speed hit from behind by a missile burst: the hole opens crackS later, 13+ m behind it
    const d = session.debug;
    const track = session.track;
    const car = session.racers[0]!;
    const spot = track.spotAt(HOLE_AT, 0);
    d.reset();
    d.teleport(spot.position.x, spot.position.z, spot.heading, 100 / 3.6);
    d.setInput({ throttle: 1 });
    d.advance(0.1);
    // the burst at the rear of the car (a chasing missile)
    const bx = car.position.x - car.forward.x * 1.3;
    const bz = car.position.z - car.forward.z * 1.3;
    session.breakIce(new Vector3(bx, track.heightAt(bx, bz) + 0.5, bz), "missile", -1);
    const hole = session.iceHoles!.list[0]!;
    let openedAt = -1;
    let gap = -1;
    for (let t = 0; t < 1.5; t += DT) {
      d.advance(DT);
      const tick = session.currentTick;
      if (openedAt < 0 && holeRadius(hole, tick) > 0) {
        openedAt = t;
        gap = Math.hypot(car.position.x - hole.x, car.position.z - hole.z) - hole.r0;
      }
    }
    d.setInput(null);
    log(
      `  direct hit at 100 km/h: the hole opens after ${openedAt.toFixed(2)} s, the car is ${gap.toFixed(1)} m clear of its rim`,
    );
    r.ok("the car never sank", car.iceState === "none" && !car.wrecked);
    r.range("clearance of the rim when it opens (m)", gap, 0.5, 100);
  });

  await withSession("ice: hole refrozen holds a car", (r, session) => {
    const d = session.debug;
    const track = session.track;
    const car = session.racers[0]!;
    const spot = track.spotAt(HOLE_AT, 0);
    d.reset();
    breakAt(session, spot.position.x, spot.position.z, "missile");
    const hole = session.iceHoles!.list[0]!;
    r.range("freeze time (s)", hole.freezeS, TUNING.ice.holes.freezeMinS, TUNING.ice.holes.freezeMaxS);
    d.advance(TUNING.ice.holes.crackS + hole.freezeS + 0.3);
    r.ok("closed", holeRadius(hole, session.currentTick) === 0);
    d.teleport(spot.position.x, spot.position.z, spot.heading, 0);
    d.advance(2);
    r.ok("a parked car on the refrozen spot holds", car.iceState === "none" && !car.wrecked);
    r.range("... on top of the ice", car.position.y - track.heightAt(spot.position.x, spot.position.z), 0.2, 1.2);
  });

  await withSession("ice: hole barrier sinks", (r, session) => {
    const d = session.debug;
    const track = session.track;
    const spot = track.spotAt(HOLE_AT, 0);
    d.reset();
    const b = session.spawnBarrier({
      x: spot.position.x,
      y: track.heightAt(spot.position.x, spot.position.z),
      z: spot.position.z,
      yaw: spot.heading,
    });
    d.advance(0.5);
    r.ok(
      "the barrier stands on the ice",
      session.barrierList.length === 1 && b.position.y > track.heightAt(spot.position.x, spot.position.z),
    );
    breakAt(session, spot.position.x, spot.position.z, "missile");
    d.advance(TUNING.ice.holes.crackS + 2.5);
    r.ok("the barrier sank and was removed", session.barrierList.length === 0);
  });

  /** A lone AI bot of `difficulty` at 100 km/h on the ice lane; `setup(session, car)` runs once, then `step` each tick until it returns true or `maxS`. */
  const withBot = async (
    name: string,
    difficulty: "easy" | "medium" | "hard" | "expert",
    fn: (r: Rec, session: RaceSession) => void,
  ): Promise<void> => {
    if (!want(name)) return;
    const r = new Rec();
    let error: string | undefined;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      racers: [
        { name: "bot", control: "ai", carClass: "striker", ai: { difficulty } },
        { name: "chaser", control: "external", carClass: "striker" },
      ],
    });
    try {
      fn(r, session);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    } finally {
      session.dispose();
    }
    results.push({ name, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
  };

  // Tick cost with the maximum holes live and a full grid of cars driving over the ice: the hole code must not show up.
  await withSession(
    "perf: ice holes (12 holes, 8 cars on the ice lane)",
    (r, session) => {
      const d = session.debug;
      const track = session.track;
      d.reset();
      for (let i = 0; i < 8; i++) {
        const sp = track.spotAt(HOLE_AT - 120 + i * 9, i % 2 === 0 ? -2.5 : 2.5);
        d.teleportCar(i, sp.position.x, sp.position.z, sp.heading, 60 / 3.6);
      }
      // CPU time, best of 3 runs of a third of the ticks (the sim time stays 120 ticks: holes freeze over): a busy host
      // delays the process but not what a tick costs (debug/hostLoad.ts)
      const time = (ticks: number): number => {
        const t0 = workMs();
        for (let i = 0; i < ticks; i++) d.advance(DT);
        return (workMs() - t0) / ticks;
      };
      const timeBest = (ticks: number): number => bestOf(3, () => time(ticks / 3));
      time(30);
      const base = timeBest(120);
      for (let i = 0; i < 12; i++) {
        const sp = track.spotAt(HOLE_AT + 30 + i * 12, (i % 3) * 2 - 2);
        breakAt(session, sp.position.x, sp.position.z, "mine");
      }
      r.ok("12 holes are live", session.iceHoles!.list.length >= 12);
      const withHoles = timeBest(120);
      log(`  tick cost, 8 cars: ${base.toFixed(3)} ms without holes, ${withHoles.toFixed(3)} ms with 12 holes live`);
      r.range("tick cost with 12 holes live (ms, whole sim)", withHoles, 0, 16);
      r.range("extra cost of 12 holes per tick (ms)", withHoles - base, -5, 2);
    },
    8,
  );

  // Several bots (one per difficulty, separate runs) with a hole opened on their line 130 m ahead: none may sink, all get past.
  if (want("ai: bots go round an open ice hole")) {
    const r = new Rec();
    let error: string | undefined;
    const rows: string[] = [];
    for (const mode of ["straight", "S"] as const)
      for (const diff of ["easy", "medium", "hard", "expert"] as const) {
        const tag = `${mode} ${diff}`;
        const session = await RaceSession.create({
          engine: ctx.engine,
          map,
          graphics: HEADLESS_GRAPHICS,
          headless: true,
          wasmBinary: ctx.wasmBinary,
          racers: [{ name: "bot", control: "ai", carClass: "striker", ai: { difficulty: diff } }],
        });
        try {
          const d = session.debug;
          const track = session.track;
          const car = session.racers[0]!;
          d.reset();
          // "straight": the hole opens 130 m ahead of the bot at its own lateral place; "S": centred on the racing line in the ice S
          const holeLap = mode === "S" ? lane.from + 470 : HOLE_AT;
          const start = track.spotAt(holeLap - 260, 0);
          d.teleport(start.position.x, start.position.z, start.heading, 100 / 3.6);
          let blasted = false;
          let hole: { x: number; z: number } | null = null;
          let sunk = false;
          let passed = false;
          let minDist = Infinity;
          let minSpeed = Infinity;
          let tBlast = 0;
          let tPass = -1;
          const line = racingLine(track);
          for (let t = 0; t < 45 && !passed; t += DT) {
            d.advance(DT);
            if (!blasted && t > 1.5) {
              const near = track.nearest(car.position);
              let sp;
              if (mode === "S") {
                const idx = Math.round(((holeLap % track.length) / track.length) * line.n) % line.n;
                sp = track.spotAt(holeLap, line.offset[idx]!, 0);
              } else sp = track.spotAt((near.progress * track.length + 130) % track.length, near.lateral, 0);
              tBlast = t;
              breakAt(session, sp.position.x, sp.position.z, "missile");
              hole = { x: sp.position.x, z: sp.position.z };
              blasted = true;
            }
            if (!hole) continue;
            sunk ||= car.iceState === "sunk" || car.wrecked;
            minDist = Math.min(minDist, Math.hypot(car.position.x - hole.x, car.position.z - hole.z));
            minSpeed = Math.min(minSpeed, car.speedKmh);
            if (Math.round(t / DT) % 15 === 0) {
              const nr = track.nearest(car.position);
              const b = session.botOf(0)!;
              log(
                `    ${tag} t=${t.toFixed(2)} v=${car.speedKmh.toFixed(0)} d=${nr.lateral.toFixed(1)} dist=${Math.hypot(car.position.x - hole.x, car.position.z - hole.z).toFixed(1)} tactic=${b.tactic.name}`,
              );
            }
            const near = track.nearest(car.position);
            const ahead =
              ((near.progress * track.length -
                track.nearest(new Vector3(hole.x, car.position.y, hole.z)).progress * track.length +
                track.length * 1.5) %
                track.length) -
              track.length / 2;
            if (ahead > 15) {
              passed = true;
              tPass = t - tBlast;
            }
          }
          rows.push(
            `${tag}: ${sunk ? "SUNK" : "ok"} closest ${minDist.toFixed(1)} m min speed ${minSpeed.toFixed(0)} km/h passed ${passed} after ${tPass.toFixed(1)} s`,
          );
          r.ok(`${tag}: the hole exists`, blasted && session.iceHoles!.list.length === 1);
          if (diff !== "easy") r.ok(`${tag}: the bot did not sink`, !sunk);
          r.ok(
            `${tag}: the bot got past the hole within ${mode === "S" ? 14 : 8} s of its opening`,
            passed && tPass <= (mode === "S" ? 14 : 8),
            tPass.toFixed(1),
          );
          if (diff === "hard" || diff === "expert")
            r.ok(
              `${tag}: it passed outside the rim (centre distance, m)`,
              minDist >= (mode === "S" ? 3.6 : 5),
              minDist.toFixed(1),
            );
          if (mode === "straight") r.ok(`${tag}: it never dropped below 50 km/h`, minSpeed >= 50, minSpeed.toFixed(0));
        } catch (e) {
          error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
        } finally {
          session.dispose();
        }
      }
    log(`  ${rows.join("\n  ")}`);
    results.push({
      name: "ai: bots go round an open ice hole",
      ok: !error && r.checks.every((c) => c.ok),
      checks: r.checks,
      error,
    });
  }

  await withBot("ai: a bot with a mine drops it on the ice lane", "hard", (r, session) => {
    // a bot holding a mine, a chaser right behind, 150 m before the ice lane: the mine waits for the lane, then goes there
    const d = session.debug;
    const track = session.track;
    const car = session.racers[0]!;
    const start = track.spotAt(lane.from - 150, 0);
    d.reset();
    d.teleport(start.position.x, start.position.z, start.heading, 90 / 3.6);
    const chase = track.spotAt(lane.from - 150 - 22, 0);
    d.teleportCar(1, chase.position.x, chase.position.z, chase.heading, 90 / 3.6);
    d.giveItem("mine");
    let dropped = -1;
    let dropAt = 0;
    for (let t = 0; t < 20 && dropped < 0; t += DT) {
      d.advance(DT);
      d.teleportCar(
        1,
        ...(() => {
          // the chaser keeps 22 m behind the bot on its line (no input of its own)
          const near = track.nearest(car.position);
          const sp = track.spotAt((near.progress * track.length - 22 + track.length) % track.length, near.lateral, 0);
          return [sp.position.x, sp.position.z, sp.heading, car.speedKmh / 3.6] as [number, number, number, number];
        })(),
      );
      const m = session.hazards.list.find((h) => h.kind === "mine");
      if (m) {
        dropped = t;
        dropAt = track.nearest(car.position).progress * track.length;
      }
    }
    log(
      `  mine dropped after ${dropped.toFixed(2)} s at lap distance ${dropAt.toFixed(0)} (the ice lane starts at ${lane.from})`,
    );
    r.ok("the bot dropped the mine (a patient bot unloads it)", dropped >= 0);
    const m = session.hazards.list.find((h) => h.kind === "mine");
    r.ok("it lies on the ice lane", !!m && isIce(session.track, m.x, m.z));
    void car;
  });

  /** Racer 0 shoots `item` at racer 1 parked on the ice 60 m ahead; runs until the first hole entry appears. */
  const shoot = (r: Rec, session: RaceSession, item: "missile" | "darts" | "hornet"): void => {
    const d = session.debug;
    const track = session.track;
    const a = track.spotAt(HOLE_AT - 60, 0);
    const b = track.spotAt(HOLE_AT, 0);
    d.reset();
    d.teleportCar(0, a.position.x, a.position.z, a.heading, 0);
    d.teleportCar(1, b.position.x, b.position.z, b.heading, 0);
    d.advance(0.5);
    d.giveItemTo(0, item);
    d.pressUseItem(0, "primary");
    d.advance(3 * DT);
    let impact = -1;
    for (let t = 0; t < 4 && impact < 0; t += DT) {
      d.advance(DT);
      if (session.iceHoles!.list.length > 0) impact = t;
    }
    log(`  ${item}: first hole entry after ${impact.toFixed(2)} s, ${session.iceHoles!.list.length} entries`);
    r.ok(`${item}: the blast broke (or cracked) the ice`, impact >= 0);
  };

  await withSession(
    "weapons:iceMissileOpensHole",
    (r, session) => {
      shoot(r, session, "missile");
      const h = session.iceHoles!.list[0]!;
      r.ok("missile hole radius 3.5", h.r0 === TUNING.ice.holes.radius.missile);
      session.debug.advance(TUNING.ice.holes.crackS + 0.1);
      r.ok("the hole is open 0.4 s later", holeRadius(h, session.currentTick) > 3);
    },
    2,
  );

  await withSession(
    "weapons:iceDartSmallHole",
    (r, session) => {
      shoot(r, session, "darts");
      const h = session.iceHoles!.list[0]!;
      r.ok("dart hole radius 1.6", h.r0 === TUNING.ice.holes.radius.rocket);
    },
    2,
  );

  await withSession(
    "weapons:iceHornetDecalOnly",
    (r, session) => {
      shoot(r, session, "hornet");
      const list = session.iceHoles!.list;
      r.ok("hornets leave crack decals only, never a live hole", list.length > 0 && list.every((h) => h.r0 === 0));
      session.debug.advance(1);
      r.ok(
        "no open water anywhere on the lane",
        !list.some((h) => session.iceHoles!.inOpenHole(h.x, h.z, session.currentTick)),
      );
    },
    2,
  );

  await withSession("weapons:iceMineHole", (r, session) => {
    const d = session.debug;
    const spot = session.track.spotAt(HOLE_AT, 0);
    d.reset();
    d.teleportCar(0, spot.position.x, spot.position.z, spot.heading, 0);
    d.advance(0.3);
    d.giveItemTo(0, "mine");
    d.pressUseItem(0, "secondary");
    d.advance(0.3);
    const mine = session.hazards.list.find((h) => h.kind === "mine");
    r.ok("a mine lies on the ice", !!mine);
    if (!mine) return;
    breakAt(session, mine.x, mine.z, "mine", 0);
    r.ok(
      "breaking the ice under a mine removes it (sunk, disarmed)",
      !session.hazards.list.some((h) => h.kind === "mine"),
    );
    r.ok("mine hole radius 3", session.iceHoles!.list[0]!.r0 === TUNING.ice.holes.radius.mine);
  });

  await withSession("weapons:iceNoHoleOnShore", (r, session) => {
    const track = session.track;
    const spot = track.spotAt(HOLE_AT, 0);
    // plain (snowy) road before the ice lane starts
    let before = lane.from - 20;
    let shore = track.spotAt(before, 0);
    for (; isIce(track, shore.position.x, shore.position.z) && before > lane.from - 400; before -= 20)
      shore = track.spotAt(before, 0);
    r.ok("found a spot off the ice", !isIce(track, shore.position.x, shore.position.z), `lap distance ${before}`);
    breakAt(session, shore.position.x, shore.position.z, "missile");
    r.ok("a blast off the ice makes no hole", session.iceHoles!.list.length === 0);
    breakAt(session, spot.position.x, spot.position.z, "missile");
    r.ok("the same blast on the lane does", session.iceHoles!.list.length === 1);
  });

  await withSession("weapons:iceNoHoleHighBlast", (r, session) => {
    const track = session.track;
    const spot = track.spotAt(HOLE_AT, 0);
    const y = track.heightAt(spot.position.x, spot.position.z);
    session.breakIce(new Vector3(spot.position.x, y + 3, spot.position.z), "missile", -1);
    r.ok("a blast 3 m above the ice makes no hole", session.iceHoles!.list.length === 0);
    session.breakIce(
      new Vector3(spot.position.x, y + TUNING.ice.holes.surfaceReach - 0.1, spot.position.z),
      "missile",
      -1,
    );
    r.ok("a blast within reach does", session.iceHoles!.list.length === 1);
  });

  if (want("ice: hole determinism")) {
    const run = async (): Promise<string> => {
      const session = await RaceSession.create({
        engine: ctx.engine,
        map,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        wasmBinary: ctx.wasmBinary,
        racers: [{ name: "R0", control: "external" }],
      });
      try {
        const o = crossing(session, 50);
        const h = session.iceHoles!.list[0]!;
        const c = session.racers[0]!;
        return `${o.sunk}|${o.time.toFixed(3)}|${h.freezeS}|${c.position.x.toFixed(4)},${c.position.y.toFixed(4)},${c.position.z.toFixed(4)}`;
      } finally {
        session.dispose();
      }
    };
    const a = await run();
    const b = await run();
    log(`  determinism: ${a}`);
    results.push({
      name: "ice: hole determinism",
      ok: a === b,
      checks: [{ name: "two runs agree", ok: a === b, value: a === b ? "same" : `${a} vs ${b}`, expect: "same" }],
    });
  }
  return results;
}
