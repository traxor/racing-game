// Battle arena scenarios ("arena: ..." in npm run sim, docs/PLAN-v40-battle-arena.md WP1) on the dev map `arena-test`. Headless and
// deterministic: external racers driven through the debug API; wrecks come from direct hits credited to a shooter, so the rules
// see exactly what the kill feed decides. The pure rules are in `unit: arena ...` (unitChecksArena.ts).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { earningsForResult } from "../app/raceCash";
import { arenaHeadline } from "../ui/menu/arenaResultsModel";
import type { GameMode, ArenaOptions } from "../arena/arenaSetup";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import type { IdleRetireLimits } from "../race/activity";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { RaceSession } from "../race/RaceSession";
import { rampExtent } from "../track/rampFlight";
import { runKoMatch } from "./arenaKoMeasure";
import { CAR_CLASSES } from "../vehicle/CarClass";
import { skyhammerSolution } from "../weapons/Skyhammer";
import { SkyMissile } from "../weapons/SkyMissile";
import type { Car } from "../vehicle/Car";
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
  "arena: bots: a bot fetches an item box and mounts it",
  "arena: bots: an armed bot hunts a parked car and gets close",
  "arena: bots: a hurt bot flees and takes a repair kit",
  "arena: bots: a bot nosed into a container drives away",
  "arena: bots: an 8-bot pack: no error, no jam, the fight is on, the run repeats exactly",
  "arena: KO rate: a 1 minute KO race of six medium bots gets several KOs, the first inside 30 s (fixed seeds, pinned band)",
  "arena: zone: Last car standing: six medium bots end it well before the 6:00 cap (fixed seeds, pinned band)",
  "arena: zone: it costs nothing before it closes in, then a car left outside loses health and a wreck costs a life but credits nobody",
  "arena: Last car standing: End race ends the rules too and says the match was ended early",
  "arena: Last car standing: the last two wrecked on one tick draw and share 1st place",
  "arena: Last car standing: a lone racer out of lives ends the match",
  "arena: Last car standing: Restart after the results starts a fresh match",
  "arena: bots: giving up at the crane on the last patrol spot goes round to the first (no crash)",
  "arena: bots: a bot jammed at a corner gets away instead of driving into it again",
  "arena: Skyhammer: it goes for the score leader, and for the nearest car while nobody leads",
  "arena: Skyhammer: bots aim it by the score, not at the first racer",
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
      /** The last `bots` racers are autopilot (the rest are external: humans). */
      bots?: number;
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
        control: i >= opts.racers - (opts.bots ?? 0) ? ("autopilot" as const) : ("external" as const),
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
    r.ok("decided by the cap", res?.arena?.ending === "cap");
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

  // ------------------------------------------------------------------------------------------------------ bots (WP3)
  /** A scrapyard session of `n` bots (index 0) and externals; headless, fixed seed. */
  const botSession = async (
    name: string,
    racers: { control: "ai" | "external"; difficulty?: "easy" | "medium" | "hard" | "expert" }[],
    gameMode: GameMode,
    fn: (r: Rec, s: RaceSession) => void,
    arena?: Partial<ArenaOptions>,
    timer = false,
  ): Promise<void> => {
    if (!want(name)) return;
    const rec = new Rec();
    let error: string | undefined;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap("scrapyard")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      gameMode,
      ...(arena ? { arena } : {}),
      ...(timer ? { botTimer: () => performance.now() } : {}),
      racers: racers.map((c, i) => ({
        name: `B${i}`,
        control: c.control,
        carClass: CAR_CLASSES[i % CAR_CLASSES.length]!,
        ...(c.control === "ai" ? { ai: { difficulty: c.difficulty ?? ("medium" as const) } } : {}),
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
  const loadoutCount = (car: RaceSession["cars"][number]): number =>
    (car.loadout.roof ? 1 : 0) + (car.loadout.front ? 1 : 0) + (car.loadout.rear ? 1 : 0);

  await botSession(ARENA_SCENARIO_NAMES[13]!, [{ control: "ai" }, { control: "external" }], "koRace", (r, s) => {
    const bot = s.cars[0]!;
    s.debug.teleportCar(1, 70, 70, 0, 0, true); // the other racer parked in a corner
    let mounted = false;
    let fetched = false;
    for (let t = 0; t < 30 && !mounted; t += DT) {
      s.debug.advance(DT);
      if (s.botOf(0)!.arena!.state === "fetch") fetched = true;
      if (loadoutCount(bot) > 0) mounted = true;
    }
    r.ok("the bot went to fetch", fetched);
    r.ok("an item box was taken and mounted within 30 s", mounted);
  });

  await botSession(
    ARENA_SCENARIO_NAMES[14]!,
    [{ control: "ai", difficulty: "hard" }, { control: "external" }],
    "koRace",
    (r, s) => {
      const bot = s.cars[0]!;
      const prey = s.cars[1]!;
      s.debug.teleportCar(1, -40, 50, 0, 0, true);
      let hunted = false;
      let nearest = Infinity;
      for (let t = 0; t < 60; t += DT) {
        s.debug.advance(DT);
        if (s.botOf(0)!.arena!.state === "hunt") hunted = true;
        if (hunted && (prey.wrecked || prey.isProtected)) break; // wrecked and respawned: the hunt did its job
        nearest = Math.min(nearest, Math.hypot(bot.position.x - prey.position.x, bot.position.z - prey.position.z));
      }
      r.ok("the bot hunts", hunted);
      r.range("it closed in on the parked car (m)", nearest, 0, 14);
    },
  );

  await botSession(
    ARENA_SCENARIO_NAMES[15]!,
    [{ control: "ai", difficulty: "hard" }, { control: "external" }],
    "koRace",
    (r, s) => {
      const bot = s.cars[0]!;
      const foe = s.cars[1]!;
      // a kit corner (68, 68): the bot is near it, hurt to about a quarter, an enemy 30 m away
      s.debug.teleportCar(0, 50, 50, -Math.PI / 2, 0, true);
      s.debug.teleportCar(1, 30, 28, 0, 0, true);
      for (let t = 0; t < 4; t += DT) s.debug.advance(DT); // spawn protection (the first one) is over by now? the hit below ignores nothing
      for (let t = 0; t < 6 && bot.isProtected; t += DT) s.debug.advance(DT);
      bot.applyHit({
        hp: (bot.spec.damage.maxHealth * 0.75) / TUNING.arena.damageScale, // the arena scales every hit: this one costs 75% of the health
        fromAngleDeg: 180,
        kind: "missile",
        partGain: 0,
        source: 1,
        item: "missile",
      });
      const hurt = bot.health / bot.spec.damage.maxHealth;
      let fled = false;
      let healed = false;
      for (let t = 0; t < 40 && !healed; t += DT) {
        s.debug.advance(DT);
        if (foe.wrecked) break;
        const st = s.botOf(0)!.arena!.state;
        if (st === "flee" || (st === "fetch" && s.botOf(0)!.arena!.target.kit)) fled = true;
        if (bot.health / bot.spec.damage.maxHealth > 0.95) healed = true;
      }
      r.range("it was hurt to about a quarter", hurt, 0.15, 0.4);
      r.ok("it fled or went for a kit", fled);
      r.ok("it took a repair kit (health back)", healed);
    },
  );

  await botSession(ARENA_SCENARIO_NAMES[16]!, [{ control: "ai" }, { control: "external" }], "koRace", (r, s) => {
    const bot = s.cars[0]!;
    s.debug.teleportCar(1, 70, 70, 0, 0, true);
    // the container (-32, 26) lies along z from 20 to 32: the bot's nose against its south end
    s.debug.teleportCar(0, -32, 17.6, 0, 0, true);
    const x0 = bot.position.x;
    const z0 = bot.position.z;
    let far = 0;
    for (let t = 0; t < 15; t += DT) {
      s.debug.advance(DT);
      far = Math.max(far, Math.hypot(bot.position.x - x0, bot.position.z - z0));
    }
    r.range("it got at least 15 m away from the container within 15 s", far, 15, Infinity);
  });

  {
    const tally = (s: RaceSession, longest: { jam: number }): string => {
      const rows = rules(s).racers.map((x) => `${x.kos}/${x.deaths}`);
      return `${rows.join(",")} ${s.cars.map((c) => `${c.position.x.toFixed(1)},${c.position.z.toFixed(1)}`).join(";")} jam${longest.jam.toFixed(0)}`;
    };
    let first = "";
    const runPack = (r: Rec, s: RaceSession, check: boolean): string => {
      const b = getMap("scrapyard")!.arena!.bounds;
      let nan = false;
      let outside = 0;
      let jamTicks = 0;
      const longest = { jam: 0 };
      const hurt = new Set<number>();
      for (let t = 0; t < 90; t += DT) {
        s.debug.advance(DT);
        // a jam: three or more cars within 7 m of one another, every one nearly standing
        let jam = false;
        for (let i = 0; i < s.cars.length && !jam; i++) {
          const a = s.cars[i]!;
          if (a.wrecked || a.speedKmh > 5) continue;
          let near = 0;
          for (let j = 0; j < s.cars.length; j++) {
            const c = s.cars[j]!;
            if (
              j !== i &&
              !c.wrecked &&
              c.speedKmh <= 5 &&
              Math.hypot(a.position.x - c.position.x, a.position.z - c.position.z) < 7
            )
              near++;
          }
          if (near >= 2) jam = true;
        }
        jamTicks = jam ? jamTicks + 1 : 0;
        longest.jam = Math.max(longest.jam, jamTicks * DT);
        s.cars.forEach((c, i) => {
          if (c.health < c.spec.damage.maxHealth * 0.9) hurt.add(i);
        });
        for (const c of s.cars) {
          const p = c.position;
          if (!Number.isFinite(p.x + p.y + p.z)) nan = true;
          if (p.x < b.minX - 3 || p.x > b.maxX + 3 || p.z < b.minZ - 3 || p.z > b.maxZ + 3) outside++;
        }
      }
      if (check) {
        r.ok("no NaN position", !nan);
        r.eq("nobody leaves the walled floor", outside, 0);
        r.range("no jam of 3 cars standing close for long (s)", longest.jam, 0, 10);
        r.range("the bots' brains cost under 1 ms a tick each", s.botMsTotal / Math.max(1, s.botInputs), 0, 1);
        r.ok(
          "every bot made decisions in more than one state",
          s.cars.every((_, i) => {
            const c = s.botOf(i)!.arena!.counts.byState;
            return Object.values(c).filter((n) => n > 0).length >= 2;
          }),
        );
        r.range("at least 4 of the 8 bots were hurt (they fight)", hurt.size, 4, 8);
      }
      return tally(s, longest);
    };
    const pack = Array.from({ length: 8 }, (_, i) => ({
      control: "ai" as const,
      difficulty: (i % 2 === 0 ? "hard" : "medium") as "hard" | "medium",
    }));
    await botSession(
      ARENA_SCENARIO_NAMES[17]!,
      pack,
      "koRace",
      (r, s) => (first = runPack(r, s, true)),
      { durationS: 90 },
      true,
    );
    // the same pack again: the tally and the positions repeat exactly
    if (want(ARENA_SCENARIO_NAMES[17]!)) {
      const rec = results[results.length - 1]!;
      let again: string;
      const s2 = await RaceSession.create({
        engine: ctx.engine,
        map: getMap("scrapyard")!,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        wasmBinary: ctx.wasmBinary,
        dummies: false,
        gameMode: "koRace",
        arena: { durationS: 90 },
        racers: pack.map((c, i) => ({
          name: `B${i}`,
          control: "ai" as const,
          carClass: CAR_CLASSES[i % CAR_CLASSES.length]!,
          ai: { difficulty: c.difficulty },
        })),
      });
      try {
        s2.debug.reset();
        while (s2.debug.snapshot().phase !== "racing") s2.debug.advance(DT);
        again = runPack(new Rec(), s2, false);
      } finally {
        s2.dispose();
      }
      rec.checks.push({
        name: "a second run of the same pack gives the same tally and positions",
        ok: again === first,
        value: again.slice(0, 60),
        expect: first.slice(0, 60),
      });
      rec.ok = rec.ok && again === first;
    }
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

  // ------------------------------------------------------------------------------------------------------ KO rate (v0.60.1)
  // Four fixed seeds of a 1 minute KO race on the Scrapyard, six medium bots (probe: scripts/probes/arenaKoRate.ts). Measured
  // 6, 4, 6, 4 KOs, the first at 7.5 / 11.3 / 20.2 / 14.6 s (before the arena tuning: 0.9 KOs a match, the first near 40 s; v0.61.4,
  // whose bots got stuck more: 5, 5, 2, 3; v0.62.1, the ground guard: 23 in all, the same rate over 32 seeds: 4.6 against 4.4 a match).
  // The run is deterministic: the band is a guard against a tuning or AI change that makes matches quiet again, not a tolerance.
  if (want(ARENA_SCENARIO_NAMES[18]!)) {
    const rec = new Rec();
    let error: string | undefined;
    try {
      let total = 0;
      let slowestFirst = 0;
      let quietest = Infinity;
      for (let seed = 0; seed < 4; seed++) {
        const m = await runKoMatch(ctx.wasmBinary, ctx.engine, {
          mode: "koRace",
          difficulty: "medium",
          bots: 6,
          seconds: 60,
          lives: 3,
          seed,
        });
        total += m.kos;
        quietest = Math.min(quietest, m.kos);
        slowestFirst = Math.max(slowestFirst, m.firstKoS < 0 ? 999 : m.firstKoS);
      }
      rec.range("KOs over the four matches", total, 18, 24);
      rec.range("the quietest match still has KOs", quietest, 2, 99);
      rec.range("the slowest first KO (s)", slowestFirst, 0, 30);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    results.push({
      name: ARENA_SCENARIO_NAMES[18]!,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  }

  // ------------------------------------------------------------------------------------------------------ the zone (v0.61.0)
  // Four fixed seeds of Last car standing, six medium bots (probe: scripts/probes/arenaKoRate.ts lastStanding medium 6 360 4). Measured
  // ends 166 / 158 / 360 / 212 s, 16 KOs each, no wreck by the zone (before the zone: 4 of 8 seeds ran to the 360 s cap). Over 40
  // seeds 3 matches reach the cap (v0.61.4: 2), seed 2 is one of them: a chase of the last two cars, a life each.
  if (want(ARENA_SCENARIO_NAMES[19]!)) {
    const rec = new Rec();
    let error: string | undefined;
    try {
      let long = 0;
      let kos = 0;
      let zoneDeaths = 0;
      for (let seed = 0; seed < 4; seed++) {
        const m = await runKoMatch(ctx.wasmBinary, ctx.engine, {
          mode: "lastStanding",
          difficulty: "medium",
          bots: 6,
          seconds: 60,
          lives: 3,
          seed,
        });
        if (m.endS > 320) long++;
        kos += m.kos;
        zoneDeaths += m.zoneDeaths;
      }
      rec.range("matches longer than 320 s (the cap is 360 s)", long, 0, 1);
      rec.range("KOs over the four matches", kos, 60, 68);
      rec.range("wrecks the zone caused (bots go back in)", zoneDeaths, 0, 6);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    results.push({
      name: ARENA_SCENARIO_NAMES[19]!,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  }

  await withSession(ARENA_SCENARIO_NAMES[20]!, { map: "scrapyard", racers: 2, gameMode: "lastStanding" }, (r, s) => {
    const Z = TUNING.arena.zone;
    const rules = s.arenaMatch!.rules;
    const full = (): boolean => s.cars.slice(0, 2).every((c) => c.health >= c.spec.damage.maxHealth - 1e-6);
    const runTo = (t: number): void => {
      while (s.debug.snapshot().phase === "racing" && s.arenaMatch!.zone(s.debug.snapshot().raceTime) !== null) {
        if (s.debug.snapshot().raceTime >= t) break;
        s.debug.advance(DT);
      }
    };
    runTo(Z.startS - 1);
    r.ok("before the zone starts nobody has lost anything", full());
    runTo(Z.startS + 55);
    r.ok("while it is wider than the ring road nobody has lost anything", full());
    r.eq("... and the plate says it is closing", s.arenaZoneNow()?.phase, "closing");
    runTo(Z.startS + Z.shrinkS - 1);
    const lost =
      s.cars.slice(0, 2).some((c) => c.health < c.spec.damage.maxHealth || c.wrecked) ||
      rules.racers.some((x) => x.deaths > 0);
    r.ok("cars left on the ring road outside the shrunk zone are hurt or wrecked", lost);
    runTo(Z.startS + Z.shrinkS + 30);
    r.ok(
      "every idle car has lost a life to the zone by then",
      rules.racers.every((x) => x.deaths >= 1),
    );
    r.eq(
      "nobody is credited with those wrecks",
      rules.racers.reduce((n, x) => n + x.kos, 0),
      0,
    );
    r.ok("the cap has not ended the match yet", s.debug.snapshot().phase === "racing" || rules.aliveCount() <= 1);
  });

  // ------------------------------------------------------------------------------------------- how a match ends
  const oneLife = { gameMode: "lastStanding", arena: { lives: 1 } } as const;
  await withSession(ARENA_SCENARIO_NAMES[21]!, { racers: 4, bots: 3, ...oneLife }, (r, s) => {
    knockOut(s, 0, 1); // the only human is out: the bots fight on
    r.eq("three cars alive", rules(s).aliveCount(), 3);
    r.ok("End race is accepted", s.endRace());
    r.ok("the rules ended too", rules(s).endTick >= 0);
    const score = () => JSON.stringify(rules(s).racers);
    const before = score();
    knockOut(s, 2, 3); // during the finish delay
    r.eq("a wreck after the end changes no lives or KOs", score(), before);
    const res = result(s);
    r.eq("the result says ended early", res?.arena?.ending, "early");
    r.ok("not by the cap", !rules(s).decidedByCap());
    r.eq(
      "the headline",
      res?.arena ? arenaHeadline(res.arena, res.standings[0]!.name) : "",
      `Match ended early: ${res?.standings[0]?.name} was ahead`,
    );
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[22]!, { racers: 3, ...oneLife }, (r, s) => {
    knockOut(s, 2, 0);
    for (const i of [0, 1])
      s.cars[i]!.applyHit({ hp: 9999, fromAngleDeg: 180, kind: "missile", partGain: 0, source: 2, item: "missile" });
    for (let k = 0; k < 6; k++) s.debug.advance(DT);
    r.eq("both went out on one tick", rules(s).racers[0]!.outTick, rules(s).racers[1]!.outTick);
    r.eq("the live ranks share 1st", s.arenaMatch!.ranks(() => 0).join(","), "1,1,3");
    r.eq(
      "the scoreboard shares 1st",
      s
        .scoreboardRows()
        .map((x) => x.pos)
        .join(","),
      "1,1,3",
    );
    const res = result(s);
    r.eq("the result is a draw", res?.arena?.ending, "draw");
    r.eq("standings places", res?.standings.map((x) => x.position).join(","), "1,1,3");
    r.eq("the player's place (the cash pays by it)", res?.position, 1);
    r.eq("the drawn names", [...(res?.arena?.drawn ?? [])].sort().join(","), "R0,R1");
    // the other drawn racer is paid for the same place
    const pay = (name: string) =>
      earningsForResult(
        {
          ...res!,
          position: res!.standings.find((x) => x.name === name)!.position,
          standings: res!.standings.map((x) => ({ ...x, isPlayer: x.name === name })),
        },
        { gameMode: "lastStanding", matchSeconds: 180 },
      )!.lines.find((l) => l.id === "position")?.amount;
    r.ok("both drawn racers get the winner's placement pay", !!pay("R0") && pay("R0") === pay("R1"));
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[23]!, { racers: 1, ...oneLife }, (r, s) => {
    for (let k = 0; k < 60; k++) s.debug.advance(DT);
    r.eq("alive: the solo match runs", s.debug.snapshot().phase, "racing");
    knockOut(s, 0, -1);
    r.eq("out: it is over", s.debug.snapshot().phase, "finished");
    const res = result(s);
    r.eq("headline", res?.arena ? arenaHeadline(res.arena, res.standings[0]!.name) : "", "R0 ran out of lives");
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(ARENA_SCENARIO_NAMES[24]!, { racers: 2, ...oneLife }, (r, s) => {
    s.arenaMatch!.takeReset(1, 100_000, DT); // a late R: its cooldown must not reach into the next match
    knockOut(s, 1, 0);
    r.eq("the first match is over", result(s)?.arena?.ending, "last");
    s.restartInPlace(7);
    r.eq(
      "lives are back",
      rules(s)
        .racers.map((x) => x.lives)
        .join(","),
      "1,1",
    );
    r.eq(
      "KOs and deaths are 0",
      rules(s)
        .racers.map((x) => x.kos + x.deaths)
        .join(","),
      "0,0",
    );
    for (let t = 0; t < TUNING.race.countdownSeconds + 2; t += DT) s.debug.advance(DT);
    r.eq("the new match runs", s.debug.snapshot().phase, "racing");
    r.ok("R works at once", s.arenaMatch!.takeReset(1, 60, DT));
    knockOut(s, 0, 1);
    const res = result(s);
    r.eq("it ends by its own wreck", res?.arena?.ending, "last");
    r.eq("the other car won", res?.standings[0]?.name, "R1");
  });

  // ------------------------------------------------------------------------------------------------------ bots, jams
  const jamSession = async (name: string, fn: (r: Rec, s: RaceSession) => void): Promise<void> => {
    if (!want(name)) return;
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
      arena: { durationS: 300 },
      rngSeed: 4242,
      racers: [{ name: "B0", control: "ai", carClass: "striker", ai: { difficulty: "medium" } }],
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

  await jamSession(ARENA_SCENARIO_NAMES[25]!, (r, s) => {
    const d = s.debug;
    d.advance(DT); // the arena brain is made on the first tick
    const brain = s.botOf(0)!.arena!;
    const inside = brain as unknown as { roamAt: number; roamOrder: number[]; holdTicks: number; forceRoam: number };
    const spots = s.track.pickupSpots.length;
    d.teleportCar(0, 0, 44, Math.PI, 8); // heading at the crane's north drop slot
    r.ok("the crane is forced", d.forceEvent("crane-yard"));
    let held = false;
    for (let t = 0; t < 12 && !held; t += DT) {
      // the patrol stands on its last spot, and the wait at the crane is over
      inside.roamOrder = Array.from({ length: spots }, (_, i) => i);
      inside.roamAt = spots - 1;
      inside.holdTicks = 1e9;
      d.advance(DT);
      held = inside.forceRoam > 0;
    }
    r.ok("the bot gave up waiting at the crane", held);
    for (let t = 0; t < 3; t += DT) d.advance(DT);
    r.range("the patrol went round", inside.roamAt, 0, spots - 1);
    // an index past the order (rebuilt with another length) is brought back in
    inside.roamAt = 999;
    inside.forceRoam = Math.round(2 / DT);
    for (let t = 0; t < 1; t += DT) d.advance(DT);
    r.range("an index past the order is wrapped", inside.roamAt, 0, spots - 1);
  });

  await jamSession(ARENA_SCENARIO_NAMES[26]!, (r, s) => {
    const d = s.debug;
    const car = s.cars[0]!;
    // corners where bots were seen to loop: place the car there and watch that it leaves each one
    for (const [x, z, h] of JAMS) {
      d.teleportCar(0, x, z, h, 0);
      let t = 0;
      for (; t < 15 && Math.hypot(car.position.x - x, car.position.z - z) < 8; t += DT) d.advance(DT);
      r.range(`away from (${x}, ${z}) (s)`, t, 0, 8);
    }
  });

  // Racer 0 (the player in a real match) stands farthest away: with no course every race position is level, and the first index won.
  await withSession(ARENA_SCENARIO_NAMES[27]!, { racers: 4, gameMode: "koRace" }, (r, s) => {
    const d = s.debug;
    const spots: [number, number][] = [
      [0, 60],
      [0, 0],
      [0, 20],
      [0, -40],
    ];
    const line = (): void => spots.forEach(([x, z], i) => d.teleportCar(i, x, z, 0, 0));
    const aim = (i: number): number => {
      const sol = skyhammerSolution(s, s.cars[i]!);
      return sol.ok ? s.cars.indexOf(sol.target) : -1;
    };
    line();
    r.eq("before the first KO everyone is level", s.racers.map((c) => s.racePosition(c)).join(), "1,1,1,1"); // prettier-ignore
    r.eq("each one aims at the nearest car", [0, 1, 2, 3].map(aim).join(), "2,2,1,1");
    d.giveItemTo(1, "skyhammer");
    d.pressUseItem(1, "primary");
    d.advance(DT * 2);
    r.eq("a press flies there", s.cars.indexOf(launched(s)[0]!), 2);
    s.debug.advance(8);
    s.debug.reset();
    while (d.snapshot().phase !== "racing") d.advance(DT);
    knockOut(s, 0, 3); // racer 3 leads now, racer 0 trails
    r.ok("racer 0 is back", waitRespawn(s, 0));
    waitUnprotected(s, 0);
    line();
    r.eq("the KO decides the places", s.racers.map((c) => s.racePosition(c)).join(), "4,2,2,1"); // prettier-ignore
    r.eq(
      "everyone aims at the leader, the leader at the nearest of the next two",
      [0, 1, 2, 3].map(aim).join(),
      "3,3,3,1",
    );
  });

  await botSession(
    ARENA_SCENARIO_NAMES[28]!,
    Array.from({ length: 6 }, () => ({ control: "ai" as const })),
    "koRace",
    (r, s) => {
      const d = s.debug;
      const at = s.racers.map(() => 0);
      let misled = 0;
      let unfair = 0;
      let n = 0;
      const spawn = s.spawnWeapon.bind(s);
      s.spawnWeapon = (w) => {
        if (w instanceof SkyMissile && w.targetCar) {
          const target = s.racers.indexOf(w.targetCar);
          const open = s.racers.filter((c) => c !== w.ownerCar && !c.wrecked && !c.isProtected);
          n++;
          at[target]!++;
          if (s.racePosition(w.targetCar) > Math.min(...open.map((c) => s.racePosition(c)))) unfair++;
          if (s.botOf(s.racers.indexOf(w.ownerCar))!.combat.lastTarget !== target) misled++;
        }
        spawn(w);
      };
      for (let t = 0; t < 60; t += DT) {
        // one Skyhammer in the match at a time, handed round
        const who = Math.floor(t / 4) % s.racers.length;
        if (t % 4 < DT && !s.racers[who]!.wrecked) d.giveItemTo(who, "skyhammer");
        d.advance(DT);
      }
      r.range("launches", n, 8, 40);
      r.eq("every one at a racer nobody is ahead of", unfair, 0);
      r.range("launches at racer 0", at[0]!, 0, n / 2);
      r.range("racers aimed at", at.filter((k) => k > 0).length, 3, 6);
      r.range("launches where the bot had another car in mind", misled, 0, n / 4);
    },
    { durationS: 180 },
  );

  return results;
}

const launched = (s: RaceSession): Car[] =>
  s.liveWeapons.flatMap((w) => (w instanceof SkyMissile && w.targetCar ? [w.targetCar] : []));

/** Poses (x, z, heading) the measured matches jammed at. */
const JAMS: [number, number, number][] = [
  [-12, -12.6, -1.32],
  [-29, 34.6, 0.8],
  [24.2, -41.6, -0.72],
  [21, 11.9, -1.91],
];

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
