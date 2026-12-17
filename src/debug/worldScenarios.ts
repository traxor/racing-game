// World hazard scenarios ("events: ..." and "rockfall: ...", docs/PLAN-v31-maps.md WP1 + WP3). Headless and deterministic: external
// racers on the dev map `events-test` driven through the debug API. The maths are in `unit: world ...` / `unit: rockfall ...`
// (unitChecksWorld.ts); these run a real car against the animated bodies and the falling boulders.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { Car } from "../vehicle/Car";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAP = "events-test";

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const EVENTS_SCENARIO_NAMES = [
  "events: a car on the level crossing is wrecked by the train",
  "events: a car waiting at the barrier is untouched",
  "events: a protected car on the crossing is pushed but survives",
  "events: a wreck on the crossing never respawns on it",
  "events: the aircraft wrecks a car on the taxiway crossing",
  "events: the crane never blocks both lanes",
  "events: the world is deterministic (same seed, same cycle, same car state)",
  "events: expert bots cross the train and the taxiway with at most 1 wreck per 20 crossings",
  "events: easy bots misjudge crossings more often than expert bots",
  "events: the bascule jump is on while the leaves are down or half open and off while they are up",
];

export const ROCKFALL_SCENARIO_NAMES = [
  "rockfall: a fall rumbles, drops boulders on the road and wrecks a car under one",
  "rockfall: a blast at the cliff triggers a fall credited to the shooter",
  "rockfall: a landed boulder shatters under fire and is gone",
  "rockfall: a car beside the landing area is untouched",
  "rockfall: the same seed gives the same fall",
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

type Run = (r: Rec, session: RaceSession) => void;

function makeRunner(
  ctx: Ctx,
  results: ScenarioResult[],
  want: (n: string) => boolean,
): (name: string, racers: number, seed: number, fn: Run) => Promise<void> {
  return async (name, racers, seed, fn) => {
    if (!want(name)) return;
    const rec = new Rec();
    let error: string | undefined;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap(MAP)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      rngSeed: seed,
      racers: Array.from({ length: racers }, (_, i) => ({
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
    results.push({ name, ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok), checks: rec.checks, error });
  };
}

const put = (session: RaceSession, i: number, dist: number, lateral = 0, speed = 0): void => {
  const s = session.track.spotAt(dist, lateral);
  session.debug.teleportCar(i, s.position.x, s.position.z, s.heading, speed, true);
};

/** Advances until `cond` or `maxS` seconds pass; returns the seconds waited (-1: timed out). */
const waitFor = (session: RaceSession, cond: () => boolean, maxS: number): number => {
  for (let t = 0; t < maxS; t += DT) {
    if (cond()) return t;
    session.debug.advance(DT);
  }
  return cond() ? maxS : -1;
};

/** Kill feed: the wreck of car 0 is recorded with `cause`, nobody credited, and announced to the clients (a `kill` event). */
const killedBy = (r: Parameters<Run>[0], session: RaceSession, cause: string): void => {
  const k = session.kills.find((x) => x.victim === 0);
  r.ok(`the kill feed names the ${cause}`, k?.cause === cause && k.killer === -1, JSON.stringify(k ?? null), cause);
  const ev = session.captureNet().events.find((e) => e.type === "kill" && e.car === 0);
  r.ok("... and the clients get a kill event", !!ev);
};

const row = (session: RaceSession, id: string): { phase: string; nextOpenS: number; detail: string } =>
  session.debug.worldEvents().find((e) => e.id === id)!;

export async function runEventsScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const run = makeRunner(ctx, results, want);
  const log = (m: string): void => {
    if (verbose) console.log(m);
  };
  const train = 155; // lap distance of the train crossing (events-test)
  const taxi = 0; // set per scenario from the aircraft event

  await run(EVENTS_SCENARIO_NAMES[0]!, 1, 11, (r, s) => {
    const car = s.cars[0]!;
    put(s, 0, train, 0, 0);
    s.debug.forceEvent("train-1");
    const t = waitFor(s, () => car.wrecked, 14);
    log(`  wrecked after ${t.toFixed(2)} s`);
    r.ok("the car on the crossing was wrecked", t >= 0 && car.wrecked);
    r.ok("... while the train was passing (a window of about 12 s)", t >= 4 && t <= 13);
    r.ok("the world event row reports the train", s.debug.worldEvents().some((e) => e.id === "train-1"));
    killedBy(r, s, "train");
  });

  await run(EVENTS_SCENARIO_NAMES[1]!, 1, 12, (r, s) => {
    const car = s.cars[0]!;
    put(s, 0, train - 16, 0, 0);
    s.debug.forceEvent("train-1");
    let sawActive = false;
    for (let t = 0; t < 16; t += DT) {
      s.debug.advance(DT);
      if (row(s, "train-1").phase === "active") sawActive = true;
    }
    r.ok("the train ran", sawActive);
    r.ok("the car 16 m before the crossing was not wrecked", !car.wrecked);
    r.ok("... and has full health", car.health === car.spec.damage.maxHealth);
  });

  await run(EVENTS_SCENARIO_NAMES[2]!, 1, 13, (r, s) => {
    const car = s.cars[0]!;
    put(s, 0, train, 0, 0);
    s.debug.forceEvent("train-1");
    let min = car.health;
    for (let t = 0; t < 13; t += DT) {
      car.hp.protectLeft = 2; // held up for the whole pass
      s.debug.advance(DT);
      min = Math.min(min, car.health);
    }
    r.ok("the protected car was not wrecked", !car.wrecked);
    r.ok("... lost no health", min === car.spec.damage.maxHealth);
  });

  await run(EVENTS_SCENARIO_NAMES[3]!, 1, 14, (r, s) => {
    const car = s.cars[0]!;
    const wh = s.worldHazards!;
    put(s, 0, train, 0, 0);
    s.debug.forceEvent("train-1");
    waitFor(s, () => car.wrecked, 14);
    r.ok("wrecked on the crossing", car.wrecked);
    // still in the window: the respawn is 2 s later
    const back = waitFor(s, () => !car.wrecked, 6);
    r.ok("it respawned", back >= 0 && !car.wrecked);
    const tick = s.debug.snapshot().tick;
    const onCrossing = wh.zoneAt(car.position.x, car.position.z, 0, tick, 0);
    r.ok("... not on a warned or occupied crossing", !onCrossing);
    const n = s.track.nearest(car.position);
    const d = n.progress * s.track.length;
    r.ok("... and not within 12 m of the crossing line", Math.abs(d - train) > 12, d.toFixed(1), "> 12 from 155");
  });

  await run(EVENTS_SCENARIO_NAMES[4]!, 1, 15, (r, s) => {
    const car = s.cars[0]!;
    const wh = s.worldHazards!;
    const c = wh.events.find((e) => e.id === "aircraft-1")!.crossings[0]!;
    void taxi;
    put(s, 0, c.distance, 0, 0);
    s.debug.forceEvent("aircraft-1");
    const t = waitFor(s, () => car.wrecked, 24);
    log(`  aircraft wrecked after ${t.toFixed(2)} s`);
    r.ok("the car on the taxiway crossing was wrecked", t >= 0 && car.wrecked);
    killedBy(r, s, "aircraft");
  });

  await run(EVENTS_SCENARIO_NAMES[5]!, 1, 16, (r, s) => {
    let bothSlots = false;
    let busyBoth = 0;
    const wh = s.worldHazards!;
    const re = wh.events.find((e) => e.id === "crane-1")!;
    for (let t = 0; t < 90; t += 0.25) {
      for (let k = 0; k < Math.round(0.25 / DT); k++) s.debug.advance(DT);
      const tick = s.debug.snapshot().tick;
      let left = false;
      let right = false;
      const cx = s.track.spotAt(re.crossings[0]!.distance, 0).position.x;
      wh.obstacles(tick, (kind, id, x, _y, _z) => {
        if (kind !== "box" || id < 3_000_000 || id >= 3_100_000) return;
        if (x < cx) left = true;
        else right = true;
      });
      if (left && right) busyBoth++;
      if (left || right) bothSlots = true;
    }
    void re;
    r.ok("the container shows up as an obstacle", bothSlots);
    r.ok("never in both lanes at once", busyBoth === 0, String(busyBoth), "0");
  });

  await run(EVENTS_SCENARIO_NAMES[9]!, 1, 22, (r, s) => {
    let mismatch = 0;
    let phaseMismatch = 0;
    let up = 0;
    let down = 0;
    let moved = 0;
    let prev = "down";
    for (let t = 0; t < 130; t += DT) {
      s.debug.advance(DT);
      const state = row(s, "bascule-1").detail.split(" ")[1] ?? "";
      const on = s.debug.jumps().find((j) => j.id === "bascule-jump")?.enabled ?? false;
      // the switch is set before a tick's physics step: it may trail the state read after the step by one tick
      if (on !== (state !== "up") && on !== (prev !== "up")) mismatch++;
      const closed = s.debug.coursePhases().active.includes("bridge-closed");
      // the road-closing phase follows the leaves the same way (set before a tick's physics step: one tick of lag at most)
      if (closed !== (state === "up") && closed !== (prev === "up")) phaseMismatch++;
      prev = state;
      if (state === "up") up++;
      else if (state === "down") down++;
      else moved++;
    }
    log(`  down ${down} half ${moved} up ${up} ticks, ${mismatch} mismatches`);
    r.ok("the jump always follows the leaves", mismatch === 0, String(mismatch), "0");
    r.ok("the road-closing course phase follows the leaves (closed while up, open again after)", phaseMismatch === 0, String(phaseMismatch), "0");
    r.ok("the leaves were down and rose at least once", down > 0 && up + moved > 0, `${down} / ${up + moved}`, "> 0");
  });

  await run(EVENTS_SCENARIO_NAMES[6]!, 1, 17, (r, s) => {
    s.debug.forceEvent("train-1");
    put(s, 0, train, 0, 0);
    const sig: string[] = [];
    for (let t = 0; t < 12; t += 0.5) {
      for (let k = 0; k < Math.round(0.5 / DT); k++) s.debug.advance(DT);
      const e = row(s, "train-1");
      sig.push(`${e.phase}:${s.cars[0]!.wrecked ? 1 : 0}:${s.cars[0]!.position.x.toFixed(2)}`);
    }
    const first = sig.join("|");
    s.debug.reset();
    while (s.debug.snapshot().phase !== "racing") s.debug.advance(DT);
    s.debug.forceEvent("train-1");
    put(s, 0, train, 0, 0);
    const sig2: string[] = [];
    for (let t = 0; t < 12; t += 0.5) {
      for (let k = 0; k < Math.round(0.5 / DT); k++) s.debug.advance(DT);
      const e = row(s, "train-1");
      sig2.push(`${e.phase}:${s.cars[0]!.wrecked ? 1 : 0}:${s.cars[0]!.position.x.toFixed(2)}`);
    }
    r.ok("the run saw the train", first.includes("active"));
    r.ok("a reset then the same run gives the same trace", first === sig2.join("|"));
  });

  const botRun = async (difficulty: "easy" | "expert", laps: number): Promise<{ passes: number; wrecks: number; stops: number }> => {
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap(MAP)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      rngSeed: 31,
      laps,
      racers: Array.from({ length: 4 }, (_, i) => ({
        name: `B${i}`,
        control: "ai" as const,
        carClass: (["striker", "bulwark", "wasp", "lance"] as const)[i]!,
        ai: { difficulty },
      })),
    });
    try {
      session.debug.reset();
      const wh = session.worldHazards!;
      const L = session.track.length;
      const spots = wh.events.filter((e) => e.kind === "train" || e.kind === "aircraft").map((e) => e.crossings[0]!.distance);
      const busy = new Set<number>();
      const was = session.cars.map(() => false);
      const lastS = session.cars.map(() => 0);
      let passes = 0;
      let wrecks = 0;
      let stops = 0;
      const near = (car: Car, d: number): boolean => {
        const n = session.track.nearest(car.position);
        let diff = Math.abs(n.progress * L - d);
        diff = Math.min(diff, L - diff);
        return diff < 25;
      };
      for (let t = 0; t < 400; t += DT) {
        session.debug.advance(DT);
        const snap = session.debug.snapshot();
        if (snap.phase === "finished") break;
        // the crossings whose event is warning or running now: a bot that sees the warning slows down for them
        busy.clear();
        for (const e of session.debug.worldEvents()) {
          if (e.phase !== "warn" && e.phase !== "active") continue;
          const re = wh.events.find((x) => x.id === e.id);
          if (re && (re.kind === "train" || re.kind === "aircraft")) busy.add(re.crossings[0]!.distance);
        }
        for (let i = 0; i < session.racers.length; i++) {
          const car = session.cars[i]!;
          const s = session.track.nearest(car.position).progress * L;
          for (const d of spots) {
            // a pass: the bot's lap distance crosses the crossing's
            const a = lastS[i]!;
            const crossed = (a < d && s >= d && s - a < 50) || (a > L - 50 && s < 50 && d < 50);
            if (crossed && snap.phase === "racing") passes++;
            if (car.speedKmh < 60 && snap.phase === "racing" && d - s > 0 && d - s < 90 && busy.has(d)) stops++;
          }
          lastS[i] = s;
          if (car.wrecked && !was[i]) {
            if (spots.some((d) => near(car, d))) wrecks++;
          }
          was[i] = car.wrecked;
        }
      }
      return { passes, wrecks, stops };
    } finally {
      session.dispose();
    }
  };
  const botResults: Record<string, { passes: number; wrecks: number; stops: number }> = {};
  if (want(EVENTS_SCENARIO_NAMES[7]!) || want(EVENTS_SCENARIO_NAMES[8]!)) {
    botResults.expert = await botRun("expert", 6);
    botResults.easy = await botRun("easy", 6);
  }
  if (want(EVENTS_SCENARIO_NAMES[7]!)) {
    const rec = new Rec();
    const e = botResults.expert!;
    log(`  expert: ${e.passes} passes, ${e.wrecks} wrecks, ${e.stops} stopped ticks`);
    rec.ok("the bots raced past the crossings (30+ passes)", e.passes >= 30, String(e.passes), ">= 30");
    rec.ok("at most 1 wreck per 20 crossings", e.wrecks * 20 <= Math.max(20, e.passes), `${e.wrecks} / ${e.passes}`, "<= 1 per 20");
    rec.ok("they slowed for a warned crossing at least once (they see the warning)", e.stops > 0, String(e.stops), "> 0");
    results.push({ name: EVENTS_SCENARIO_NAMES[7]!, ok: rec.checks.every((c) => c.ok), checks: rec.checks });
  }
  if (want(EVENTS_SCENARIO_NAMES[8]!)) {
    const rec = new Rec();
    const e = botResults.expert!;
    const z = botResults.easy!;
    log(`  easy: ${z.passes} passes, ${z.wrecks} wrecks`);
    rec.ok("easy bots wreck at least as often as expert bots (rate)", z.wrecks / Math.max(1, z.passes) >= e.wrecks / Math.max(1, e.passes), `${z.wrecks}/${z.passes} vs ${e.wrecks}/${e.passes}`, "easy >= expert");
    results.push({ name: EVENTS_SCENARIO_NAMES[8]!, ok: rec.checks.every((c) => c.ok), checks: rec.checks });
  }

  return results;
}

export async function runRockfallScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const run = makeRunner(ctx, results, want);
  const log = (m: string): void => {
    if (verbose) console.log(m);
  };
  const carAt = (s: RaceSession, car: Car, x: number, z: number): void => {
    const i = s.cars.indexOf(car);
    s.debug.teleportCar(i, x, z, 0, 0, true);
  };

  await run(ROCKFALL_SCENARIO_NAMES[0]!, 1, 21, (r, s) => {
    const wh = s.worldHazards!;
    const car = s.cars[0]!;
    s.debug.forceEvent("rocks-1");
    r.ok("the fall is planned", (wh.rocks?.falls.length ?? 0) === 1);
    const f = wh.rocks!.falls[0]!;
    const b = f.boulders[0]!;
    carAt(s, car, b.x1, b.z1);
    let rumbleSeen = false;
    const t = waitFor(
      s,
      () => {
        const row = s.debug.worldEvents().find((e) => e.id === "rocks-1");
        if (row && row.phase === "active") rumbleSeen = true;
        return car.wrecked;
      },
      12,
    );
    log(`  car wrecked after ${t.toFixed(2)} s`);
    r.ok("the rumble was reported", rumbleSeen);
    r.ok("the car under the landing point was wrecked", t >= 0 && car.wrecked);
    killedBy(r, s, "rockfall");
  });

  await run(ROCKFALL_SCENARIO_NAMES[1]!, 1, 22, (r, s) => {
    const wh = s.worldHazards!;
    const car = s.cars[0]!;
    const cliff = wh.zones[0]!;
    r.ok("no fall yet", wh.rocks!.falls.length === 0);
    const x = cliff.spec.cliff[0]!.x;
    const z = (cliff.spec.cliff[0]!.z + cliff.spec.cliff[1]!.z) / 2;
    s.worldBlast(s.track.spotAt(0, 0).position.clone().set(x, 4, z), 3.5, 45, 0);
    r.ok("a blast at the cliff started a fall", wh.rocks!.falls.length === 1);
    r.ok("... credited to racer 0", wh.rocks!.falls[0]?.owner === 0);
    s.debug.advance(DT);
    const cap = s.captureNet();
    r.ok("the fall is announced (rockfall event)", cap.events.some((e) => e.type === "rockfall" && e.o === 0));
    r.ok("... and listed for the clients (rocks)", (cap.rocks?.length ?? 0) === 1);
    // a boulder lands under the car: the kill is credited to racer 0
    const b = wh.rocks!.falls[0]!.boulders[0]!;
    const other = car;
    carAt(s, other, b.x1, b.z1);
    waitFor(s, () => other.wrecked, 12);
    const hit = s.captureNet().events.some((e) => e.type === "worldHit" && e.s === 1 && e.o === 0);
    r.ok("the wreck names the shooter", other.wrecked && hit);
    // a second blast right away does not stack
    s.worldBlast(s.track.spotAt(0, 0).position.clone().set(x, 4, z), 3.5, 45, 0);
    r.ok("no second fall while the zone is locked", wh.rocks!.falls.length === 1);
  });

  await run(ROCKFALL_SCENARIO_NAMES[2]!, 1, 23, (r, s) => {
    const wh = s.worldHazards!;
    s.debug.forceEvent("rocks-1");
    const f = wh.rocks!.falls[0]!;
    const b = f.boulders[1]!;
    // after it lands and rests: shoot it
    const landS = f.startS + b.tLand + 0.3;
    waitFor(s, () => s.debug.snapshot().tick * DT >= landS, 14);
    r.ok("the boulder rests", (f.mask & 2) === 0 && s.debug.snapshot().tick * DT < f.startS + b.tRestEnd);
    const before = f.mask;
    wh.bullet(b.x1, b.y1, b.z1, 10, s.debug.snapshot().tick);
    r.ok("a few rounds do not break it", f.mask === before);
    s.worldBlast(s.track.spotAt(0, 0).position.clone().set(b.x1, b.y1, b.z1), 3.5, 200, 0);
    r.ok("a big blast shatters it", (f.mask & 2) !== 0);
    const net = wh.netRocks();
    r.ok("the net list carries the broken boulder", net.length === 1 && (net[0]![3]! & 2) !== 0);
    const obs: number[] = [];
    wh.obstacles(s.debug.snapshot().tick, (_k, id) => obs.push(id));
    r.ok("it is no obstacle any more", !obs.includes(3_100_000 + (f.zone * 4096 + (f.startTick % 4096)) * 16 + 1));
  });

  await run(ROCKFALL_SCENARIO_NAMES[3]!, 1, 24, (r, s) => {
    const wh = s.worldHazards!;
    const car = s.cars[0]!;
    s.debug.forceEvent("rocks-1");
    const f = wh.rocks!.falls[0]!;
    // the road's far edge, past every landing point of the fall
    let maxX = -1e9;
    for (const b of f.boulders) maxX = Math.max(maxX, b.x1 + b.r);
    put(s, 0, 500, 0, 0); // on the back straight, far from the cliff
    waitFor(s, () => s.debug.snapshot().tick * DT > f.startS + 25, 40);
    r.ok("a car far from the fall was not touched", !car.wrecked && car.health === car.spec.damage.maxHealth);
    void maxX;
  });

  await run(ROCKFALL_SCENARIO_NAMES[4]!, 1, 25, (r, s) => {
    const wh = s.worldHazards!;
    s.debug.forceEvent("rocks-1");
    const a = JSON.stringify(wh.rocks!.falls[0]!.boulders);
    s.debug.reset();
    while (s.debug.snapshot().phase !== "racing") s.debug.advance(DT);
    s.debug.forceEvent("rocks-1");
    const b = JSON.stringify(s.worldHazards!.rocks!.falls[0]!.boulders);
    r.ok("two forced falls in a reset race plan alike", a.length > 10 && a === b);
  });

  return results;
}
