// Battle arena scenarios ("arena: ..." in npm run sim, docs/PLAN-v40-battle-arena.md WP1) on the dev map `arena-test`. Headless and
// deterministic: external racers driven through the debug API; wrecks come from direct hits credited to a shooter, so the rules
// see exactly what the kill feed decides. The pure rules are in `unit: arena ...` (unitChecksArena.ts).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import type { GameMode, ArenaOptions } from "../arena/arenaSetup";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import type { IdleRetireLimits } from "../race/activity";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { RaceSession } from "../race/RaceSession";
import { rampExtent } from "../track/rampFlight";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const ARENA_SCENARIO_NAMES = [
  "arena: Last car standing: a wreck costs a life, the car respawns nowhere, and the killer scores a KO",
  "arena: Last car standing: the last car with a life wins; an own goal costs a life but scores no KO",
  "arena: Last car standing: out of lives, the player spectates the cars that still have one",
  "arena: Last car standing: the 6:00 cap ends it, the tie-break picks the winner",
  "arena: KO race: the clock ends it, a wreck respawns at a spawn point with protection",
  "arena: KO race: spawn protection stops a KO credit, and R costs no life",
  "arena: no course: no WRONG WAY, no missed gate, no laps, no progress",
  "arena: a race on a normal map ignores the arena mode",
  "arena: an idle human is retired out of Last car standing, and no gate stall retires anyone",
  "arena: R has a cooldown and does nothing for a racer that is out",
  "arena: scrapyard: every class launches clean off each ramp from a straight run",
  "arena: scrapyard: the crane wrecks a car parked under its drop",
  "arena: scrapyard: six bots fight for 40 s with no error, KOs happen, the wall holds",
];

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  eq<T>(name: string, value: T, expected: T): void {
    this.checks.push({ name, ok: value === expected, value: String(value), expect: String(expected) });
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

type Run = (r: Rec, session: RaceSession) => void;

export async function runArenaScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];

  const withSession = async (
    name: string,
    opts: {
      map?: string;
      racers: number;
      gameMode?: GameMode;
      arena?: Partial<ArenaOptions>;
      idleRetire?: IdleRetireLimits;
    },
    fn: Run,
  ): Promise<void> => {
    if (!want(name)) return;
    const rec = new Rec();
    let error: string | undefined;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap(opts.map ?? "arena-test")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      ...(opts.gameMode ? { gameMode: opts.gameMode } : {}),
      ...(opts.arena ? { arena: opts.arena } : {}),
      ...(opts.idleRetire ? { idleRetire: opts.idleRetire } : {}),
      racers: Array.from({ length: opts.racers }, (_, i) => ({
        name: `R${i}`,
        control: "external" as const,
        carClass: "striker" as const,
      })),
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
    results.push({
      name,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  };

  /** Wrecks `victim` with a hit credited to `killer` (-1: the world) and runs the ticks the kill takes to resolve. */
  const knockOut = (session: RaceSession, victim: number, killer: number): void => {
    const car = session.cars[victim]!;
    car.applyHit({ hp: 9999, fromAngleDeg: 180, kind: "missile", partGain: 0, source: killer, item: "missile" });
    for (let k = 0; k < 6; k++) session.debug.advance(DT);
  };
  /** Waits until the victim is respawned (max 6 s); true when it was. */
  const waitRespawn = (session: RaceSession, i: number): boolean => {
    const car = session.cars[i]!;
    for (let t = 0; t < 6; t += DT) {
      session.debug.advance(DT);
      if (!car.wrecked) return true;
    }
    return false;
  };
  /** Runs until the car's spawn protection is over. */
  const waitUnprotected = (session: RaceSession, i: number): void => {
    for (let t = 0; t < 4 && session.cars[i]!.isProtected; t += DT) session.debug.advance(DT);
  };
  const rules = (s: RaceSession) => s.arenaMatch!.rules;
  /** The result, once the finish delay has passed. */
  const result = (s: RaceSession) => {
    for (let t = 0; t < TUNING.race.finishDelaySeconds + 1; t += DT) s.debug.advance(DT);
    return s.debug.raceResult();
  };

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[0]!, { racers: 3, gameMode: "lastStanding" }, (r, s) => {
    r.eq("the session runs Last car standing", s.gameMode, "lastStanding");
    r.eq("3 lives to start", rules(s).racers[1]!.lives, TUNING.arena.defaultLives);
    knockOut(s, 1, 0);
    r.eq("the victim lost a life", rules(s).racers[1]!.lives, TUNING.arena.defaultLives - 1);
    r.eq("... and has a death", rules(s).racers[1]!.deaths, 1);
    r.eq("the killer scored a KO", rules(s).racers[0]!.kos, 1);
    r.ok("the victim respawned (still has a life)", waitRespawn(s, 1));
    r.range("... with spawn protection (s left)", s.cars[1]!.protectLeft, 0.1, TUNING.respawn.protectS + 0.1);
    // a car out of lives stays wrecked
    knockOut(s, 2, 0);
    waitRespawn(s, 2);
    waitUnprotected(s, 2);
    knockOut(s, 2, 0);
    waitRespawn(s, 2);
    waitUnprotected(s, 2);
    knockOut(s, 2, 0);
    r.ok("racer 2 is out after its third wreck", rules(s).isOut(2));
    for (let t = 0; t < 4; t += DT) s.debug.advance(DT);
    r.ok("the wreck stays (no respawn)", s.cars[2]!.wrecked);
    r.eq("alive count", rules(s).aliveCount(), 2);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[1]!, { racers: 3, gameMode: "lastStanding", arena: { lives: 1 } }, (r, s) => {
    knockOut(s, 2, -1); // the world
    r.ok("a world wreck costs the life", rules(s).isOut(2));
    r.eq(
      "... and gives nobody a KO",
      rules(s).racers.reduce((n, x) => n + x.kos, 0),
      0,
    );
    r.ok("the match runs on with two cars", s.debug.snapshot().phase === "racing");
    knockOut(s, 1, 1); // its own doing
    r.ok("a self wreck costs the life", rules(s).isOut(1));
    r.eq("... no KO for itself", rules(s).racers[1]!.kos, 0);
    for (let k = 0; k < 120; k++) s.debug.advance(DT);
    const snap = s.debug.snapshot();
    r.ok("the last car standing ends the match", snap.phase === "finished");
    const res = result(s);
    r.ok("the result has arena rows", !!res?.arena && res.arena.rows.length === 3);
    r.eq("the winner is racer 0", res?.arena?.rows[0]?.racer, 0);
    r.eq("standings: the player of racer 0 first", res?.standings[0]?.name, "R0");
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[2]!, { racers: 3, gameMode: "lastStanding", arena: { lives: 1 } }, (r, s) => {
    s.setSpectate("auto");
    knockOut(s, 0, 1);
    for (let k = 0; k < 20; k++) {
      s.debug.advance(DT);
      s.updateSpectate(DT);
    }
    r.ok("racer 0 is out", rules(s).isOut(0));
    r.ok("it spectates", s.spectating);
    r.eq("the candidates are the cars with a life", [...s.spectateCandidates()].sort().join(","), "1,2");
    knockOut(s, 1, 2);
    for (let t = 0; t < TUNING.hud.spectate.holdS + 1; t += 0.1) {
      s.debug.advance(0.1);
      s.updateSpectate(0.1);
    }
    r.ok("a car that is out is no longer watched", !s.spectateCandidates().includes(1));
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[3]!, { racers: 3, gameMode: "lastStanding" }, (r, s) => {
    knockOut(s, 2, 1); // racer 2 loses a life: 2 lives; racer 1 has 3 lives and 1 KO
    waitRespawn(s, 2);
    s.debug.setCarHealth(0, 40); // racer 0: 3 lives, less health than racer 1
    for (let t = 0; t < TUNING.arena.capS + 1; t += 1) s.debug.advance(1);
    const snap = s.debug.snapshot();
    r.ok("the cap ended the match", snap.phase === "finished");
    const res = result(s);
    r.ok("decided by the cap", res?.arena?.byCap === true);
    r.eq("most lives, then most health: racer 1 first", res?.arena?.rows[0]?.racer, 1);
    r.eq("... racer 0 second (3 lives, hurt)", res?.arena?.rows[1]?.racer, 0);
    r.eq("... racer 2 last (2 lives)", res?.arena?.rows[2]?.racer, 2);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[4]!, { racers: 3, gameMode: "koRace", arena: { durationS: 60 } }, (r, s) => {
    const spawns = getMap("arena-test")!.arena!.spawns;
    knockOut(s, 1, 0);
    r.eq("a KO race wreck is a death, not a life", rules(s).racers[1]!.deaths, 1);
    r.eq("... the killer scored", rules(s).racers[0]!.kos, 1);
    r.ok("it respawns", waitRespawn(s, 1));
    const c = s.cars[1]!;
    const nearest = Math.min(...spawns.map((p) => Math.hypot(p.x - c.position.x, p.z - c.position.z)));
    r.range("at an arena spawn point (m)", nearest, 0, 6);
    r.ok("with spawn protection", c.isProtected);
    knockOut(s, 1, 0); // protected: no wreck, no KO
    r.eq("a protected car is not wrecked: still 1 KO", rules(s).racers[0]!.kos, 1);
    for (let t = 0; t < 70; t += 1) s.debug.advance(1);
    r.ok("the clock ended the match", s.debug.snapshot().phase === "finished");
    r.eq("racer 0 won with 1 KO", result(s)?.arena?.rows[0]?.racer, 0);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[5]!, { racers: 2, gameMode: "lastStanding" }, (r, s) => {
    const d = s.debug;
    const car = s.cars[0]!;
    d.teleportCar(0, 0, -20, 0, 10);
    for (let t = 0; t < 0.3; t += DT) d.advance(DT);
    const hp0 = car.health;
    d.setRacerInput(0, { reset: true });
    d.advance(DT * 2);
    d.setRacerInput(0, null);
    d.advance(DT * 3);
    const spawns = getMap("arena-test")!.arena!.spawns;
    const nearest = Math.min(...spawns.map((p) => Math.hypot(p.x - car.position.x, p.z - car.position.z)));
    r.range("R puts the car on a spawn point (m)", nearest, 0, 6);
    r.eq("R costs no life", rules(s).racers[0]!.lives, TUNING.arena.defaultLives);
    r.eq("... and no death", rules(s).racers[0]!.deaths, 0);
    r.ok("... and no health", car.health >= hp0);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[6]!, { racers: 1, gameMode: "koRace" }, (r, s) => {
    const d = s.debug;
    // drive backwards along the ring for a while: a race would flag WRONG WAY
    d.teleportCar(0, 60, 0, Math.PI, 25); // on the oval's road, heading the wrong way round
    d.setRacerInput(0, { throttle: 1 });
    let wrong = false;
    let missed = false;
    for (let t = 0; t < 8; t += DT) {
      d.advance(DT);
      const sn = d.snapshot();
      wrong ||= sn.wrongWay;
      missed ||= sn.missedCheckpoint;
    }
    d.setRacerInput(0, null);
    r.ok("never WRONG WAY", !wrong);
    r.ok("never a missed gate", !missed);
    const rs = d.snapshot().racers[0]!;
    r.eq("no laps", rs.lap, 0);
    r.eq("no gates on the track", s.track.checkpoints.length, 0);
    r.ok("the race does not finish by laps", !rs.finished);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[7]!, { map: "test-oval", racers: 2, gameMode: "lastStanding" }, (r, s) => {
    r.eq("no arena on a normal map", s.arenaMatch, null);
    r.eq("the mode is a race", s.gameMode, "race");
    knockOut(s, 1, 0);
    r.ok("the wreck respawns on the road as before", waitRespawn(s, 1));
  });

  // --------------------------------------------------------------------------------------------------------------
  // The Scrapyard (WP2). The generic `ramps:` scenarios drive a straight road onto a ramp; an arena's ramps stand on an open floor, so
  // they are flown here from a straight run along each ramp's own axis.
  if (want(ARENA_SCENARIO_NAMES[10]!)) {
    const rec = new Rec();
    let error: string | undefined;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap("scrapyard")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      gameMode: "koRace",
      racers: CAR_CLASSES.map((c) => ({ name: c, control: "external" as const, carClass: c })),
    });
    try {
      const d = session.debug;
      d.reset();
      while (d.snapshot().phase !== "racing") d.advance(DT);
      const frames = session.track.rampFrames;
      rec.eq("three ramps", frames.length, 3);
      frames.forEach((fr, k) => {
        const [a0] = rampExtent(fr.spec);
        CAR_CLASSES.forEach((cls, ci) => {
          const car = session.cars[ci]!;
          const heading = Math.atan2(fr.tx, fr.tz);
          const back = 40 - a0; // 40 m of straight run before the run-up starts
          const hp = car.spec.damage.maxHealth;
          d.setCarHealth(ci, hp);
          d.setCarDamage(ci, "all", 0);
          d.teleportCar(ci, fr.x - fr.tx * back, fr.z - fr.tz * back, heading, TUNING.ramps.designSpeed, true);
          d.setRacerInput(ci, { throttle: 1 });
          let air = 0;
          let longest = 0;
          let minUp = 1;
          const [, a1] = rampExtent(fr.spec);
          for (let t = 0; t < 8; t += DT) {
            d.advance(DT);
            const airborne = car.wheelsGrounded === 0;
            air = airborne ? air + DT : 0;
            longest = Math.max(longest, air);
            minUp = Math.min(minUp, car.up.y);
            // the run ends 30 m past the ramp's far end (and after the landing): the wall is 80 m away
            const along = (car.position.x - fr.x) * fr.tx + (car.position.z - fr.z) * fr.tz;
            if (along > a1 + 30 && air === 0) break;
          }
          d.setRacerInput(ci, null);
          const tag = `${cls} on ramp ${k} (${fr.spec.kind})`;
          rec.ok(`${tag}: not wrecked`, !car.wrecked);
          rec.ok(`${tag}: no damage`, car.health >= hp - 0.01, `${car.health} of ${hp}`);
          rec.ok(`${tag}: never on its side`, minUp > 0.4, minUp.toFixed(2));
          if (fr.spec.kind === "kicker") rec.range(`${tag}: airborne (s)`, longest, 0.3, 3);
          // parked far out of the way for the next run
          d.teleportCar(ci, SPARK[ci]![0], SPARK[ci]![1], 0, 0, true);
        });
      });
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    } finally {
      session.dispose();
    }
    results.push({
      name: ARENA_SCENARIO_NAMES[10]!,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  }

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[11]!, { map: "scrapyard", racers: 1, gameMode: "koRace" }, (r, s) => {
    const d = s.debug;
    const ev = getMap("scrapyard")!.events![0]!;
    if (ev.kind !== "crane") throw new Error("no crane");
    const slot = ev.slots[0]!;
    const sp = s.track.spotAt(slot.distance, slot.lateral);
    const other = ev.slots[1]!;
    const sp2 = s.track.spotAt(other.distance, other.lateral);
    // park in the middle of the container's slot on either side; the drop lands on one of them every cycle
    d.setRacerInput(0, null);
    let wrecked = false;
    for (let side = 0; side < 2 && !wrecked; side++) {
      const at = side === 0 ? sp : sp2;
      d.teleportCar(0, at.position.x, at.position.z, at.heading, 0, true);
      for (let t = 0; t < 70 && !wrecked; t += DT) {
        d.advance(DT);
        if (s.cars[0]!.wrecked) wrecked = true;
        if (t % 1 < DT && s.cars[0]!.isProtected && !wrecked) d.advance(0);
      }
    }
    r.ok("a car left in a drop slot is wrecked by the container", wrecked);
    r.ok(
      "the wreck is credited to nobody (the world)",
      rules(s).racers[0]!.deaths >= 1 && rules(s).racers[0]!.kos === 0,
    );
  });

  // --------------------------------------------------------------------------------------------------------------
  if (want(ARENA_SCENARIO_NAMES[12]!)) {
    const rec = new Rec();
    let error: string | undefined;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap("scrapyard")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      gameMode: "koRace",
      racers: Array.from({ length: 6 }, (_, i) => ({
        name: `B${i}`,
        control: "ai" as const,
        carClass: CAR_CLASSES[i % CAR_CLASSES.length]!,
        ai: { difficulty: "medium" as const },
      })),
    });
    try {
      const d = session.debug;
      d.reset();
      let outside = 0;
      let nan = false;
      const b = getMap("scrapyard")!.arena!.bounds;
      for (let t = 0; t < 40; t += DT) {
        d.advance(DT);
        for (const c of session.cars) {
          const p = c.position;
          if (!Number.isFinite(p.x + p.y + p.z)) nan = true;
          if (p.x < b.minX - 3 || p.x > b.maxX + 3 || p.z < b.minZ - 3 || p.z > b.maxZ + 3) outside++;
        }
      }
      rec.ok("no NaN position", !nan);
      rec.eq("nobody leaves the walled floor", outside, 0);
      rec.ok("the match is still running (a KO race lasts its clock)", d.snapshot().phase === "racing");
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    } finally {
      session.dispose();
    }
    results.push({
      name: ARENA_SCENARIO_NAMES[12]!,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  }

  await withSession(
    ARENA_SCENARIO_NAMES[8]!,
    { racers: 3, gameMode: "lastStanding", idleRetire: { idleS: 3, noProgressS: 4, graceAfterGoS: 1 } },
    (r, s) => {
      const d = s.debug;
      // racers 1 and 2 keep driving, racer 0 never touches a key; no gates exist, so "stalled" must not retire anyone
      for (let t = 0; t < 4.5; t += DT) {
        d.setRacerInput(1, { throttle: 1 });
        d.setRacerInput(2, { throttle: 1 });
        d.advance(DT);
      }
      r.eq("the idle human is retired", s.idleRetiredFor(0), "idle");
      r.ok("... and is out of the match without a death", rules(s).isOut(0) && rules(s).racers[0]!.deaths === 0);
      r.ok(
        "a human that drives is not retired (no gate stall)",
        s.idleRetiredFor(1) === null && s.idleRetiredFor(2) === null,
      );
      r.eq("two racers still have a life", rules(s).aliveCount(), 2);
      d.setRacerInput(1, null);
      d.setRacerInput(2, null);
    },
  );
  await withSession(ARENA_SCENARIO_NAMES[9]!, { racers: 2, gameMode: "lastStanding" }, (r, s) => {
    const car = s.cars[0]!;
    const press = (): void => {
      s.debug.setRacerInput(0, { reset: true });
      s.debug.advance(DT);
      s.debug.setRacerInput(0, { reset: false });
      s.debug.advance(DT);
    };
    car.teleport({ position: new Vector3(0, 1, 0), heading: 0 }, 0);
    s.debug.advance(DT);
    const home = { x: car.position.x, z: car.position.z };
    press();
    const first = Math.hypot(car.position.x - home.x, car.position.z - home.z);
    r.ok("the first R moves the car to a spawn", first > 3, first.toFixed(1), "> 3");
    car.teleport({ position: new Vector3(0, 1, 0), heading: 0 }, 0);
    s.debug.advance(DT);
    press();
    r.ok("a second R inside the cooldown does nothing", Math.hypot(car.position.x, car.position.z) < 2);
    for (let t = 0; t < TUNING.arena.resetCooldownS; t += DT) s.debug.advance(DT);
    press();
    r.ok("after the cooldown R works again", Math.hypot(car.position.x, car.position.z) > 3);
    // out of lives: R does nothing
    for (let n = 0; n < TUNING.arena.defaultLives; n++) {
      knockOut(s, 0, 1);
      if (n < TUNING.arena.defaultLives - 1) {
        waitRespawn(s, 0);
        waitUnprotected(s, 0);
      }
    }
    r.ok("the racer is out", rules(s).isOut(0));
    const at = { x: car.position.x, z: car.position.z };
    for (let t = 0; t < TUNING.arena.resetCooldownS + 1; t += DT) s.debug.advance(DT);
    press();
    r.ok("R does nothing for a racer that is out", Math.hypot(car.position.x - at.x, car.position.z - at.z) < 0.5);
  });

  return results;
}

/** Where each class waits while another one is flown (the Scrapyard's far corners, off every ramp's path). */
const SPARK: [number, number][] = [
  [-70, 70],
  [-70, 60],
  [-70, 50],
  [-70, 40],
  [70, 70],
  [70, 60],
  [70, 50],
  [70, 40],
];
