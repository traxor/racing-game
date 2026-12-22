// Wreck respawn on the road and spawn protection scenarios ("respawn: ..." in npm run sim, docs/PLAN-v28-respawn.md WP1 + WP2).
// Headless and deterministic: fixed ticks, external racers driven through the debug API. The pure maths are in
// `unit: respawn ...` (unitChecksRespawn.ts); these drive a real car, wreck it and read where and how it comes back.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { holeLive } from "../race/IceHoles";
import type { GameContext } from "../types";
import { detonate } from "../weapons/blast";
import { RaceSession } from "../race/RaceSession";
import { flightZonesOf, inFlightZone } from "../track/roadAnchor";
import type { Car } from "../vehicle/Car";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const R = TUNING.respawn;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const RESPAWN_SCENARIO_NAMES = [
  "respawn: wreck mid-straight comes back just behind the wreck point, facing forward",
  "respawn: off the road 60 m before the wreck: back at the road spot it left",
  "respawn: a shortcut (ahead of the gate state) never respawns ahead of it",
  "respawn: Skyline expressway deck and the street under it",
  "respawn: drowned in an ice hole comes back clear of the hole",
  "respawn: right after a kicker, not in the flight zone",
  "respawn: another car on the spot is not overlapped",
  "respawn: spawn protection (missile: 0 HP, no tumble, immune event; after 2.1 s it costs HP; contacts still push)",
  "respawn: reset (R) goes to the gate with no protection, and clears a wreck respawn's protection",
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

const wrapDiff = (a: number, b: number): number => {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
};

/** Signed along-road distance a - b, wrapped into (-L/2, L/2]. */
const lapDiff = (a: number, b: number, L: number): number => {
  let d = a - b;
  while (d > L / 2) d -= L;
  while (d <= -L / 2) d += L;
  return d;
};

export async function runRespawnScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const log = (m: string): void => {
    if (verbose) console.log(m);
  };

  const withSession = async (name: string, mapId: string, racers: number, fn: Run): Promise<void> => {
    if (!want(name)) return;
    const rec = new Rec();
    let error: string | undefined;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap(mapId)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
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
    results.push({
      name,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  };

  /** Lap distance and lateral of a car (3D nearest). */
  const where = (session: RaceSession, car: Car): { dist: number; lateral: number; height: number } => {
    const n = session.track.nearest(car.position);
    return { dist: n.progress * session.track.length, lateral: n.lateral, height: n.height };
  };

  const put = (session: RaceSession, i: number, dist: number, lateral = 0, speed = 0, keep = false): void => {
    const s = session.track.spotAt(dist, lateral);
    session.debug.teleportCar(i, s.position.x, s.position.z, s.heading, speed, keep);
  };

  /** Kills racer `i` and runs until it is back (max 6 s); returns the seconds it took, or -1. */
  const wreckAndWait = (session: RaceSession, i: number): number => {
    const d = session.debug;
    const car = session.cars[i]!;
    d.setCarHealth(i, 0);
    let t = 0;
    let wrecked = false;
    for (; t < 6; t += DT) {
      d.advance(DT);
      if (car.wrecked) wrecked = true;
      if (wrecked && !car.wrecked) return t;
    }
    return -1;
  };

  /** A straight, flat, ramp-free stretch of the lap at or after `from` (lap distance of its middle). */
  const straightFrom = (session: RaceSession, from: number): number => {
    const track = session.track;
    const L = track.length;
    const zones = flightZonesOf(track);
    for (let d = from; d < L - 60; d += 10) {
      const a = track.spotAt(d - 30, 0);
      const b = track.spotAt(d + 30, 0);
      if (Math.abs(wrapDiff(a.heading, b.heading)) > 0.01) continue;
      if (Math.abs(a.position.y - b.position.y) > 0.8) continue;
      if (inFlightZone(zones, d, L, 80) || track.bridges.some((br) => d > br.from - 40 && d < br.to + 40)) continue;
      if (track.surfaceAt(d) !== "asphalt") continue;
      return d;
    }
    return from;
  };

  // --------------------------------------------------------------------------------------------------------------
  await withSession(RESPAWN_SCENARIO_NAMES[0]!, "pinewood-ridge", 1, (r, session) => {
    const d = session.debug;
    const track = session.track;
    const car = session.cars[0]!;
    r.ok("a fresh race has no anchor", car.anchor === null);
    const at = straightFrom(session, 300);
    put(session, 0, at, 1.5, 22);
    for (let t = 0; t < 0.6; t += DT) d.advance(DT);
    const w = where(session, car);
    r.ok("the car holds an anchor on the road", car.anchor !== null);
    r.range("... within 2 m of the car's lateral", Math.abs((car.anchor?.lateral ?? 99) - w.lateral), 0, 2);
    const wreckPoint = where(session, car);
    const took = wreckAndWait(session, 0);
    log(`  wreck -> respawn after ${took.toFixed(2)} s`);
    r.ok("the car respawned", took > 0 && !car.wrecked);
    r.range("... after the wreck time (s)", took, TUNING.damage.wreckSeconds - 0.1, TUNING.damage.wreckSeconds + 0.2);
    const now = where(session, car);
    const behind = lapDiff(wreckPoint.dist, now.dist, track.length);
    r.range("behind the wreck point (m)", behind, 0, 12 + 5); // the car coasted a little while it was wrecked
    r.range(
      "... on the road (lateral within the edge margin, m)",
      Math.abs(now.lateral),
      0,
      track.halfWidthAt(0) - R.edgeMarginM + 0.3,
    );
    const road = track.spotAt(now.dist, 0).heading;
    r.range("facing along the road (rad)", Math.abs(wrapDiff(car.heading, road)), 0, 0.12);
    r.range("standing still-ish (km/h)", car.speedKmh, 0, 6);
    r.ok("spawn protection is on", car.isProtected);
    r.range("... for protectS", car.protectLeft, R.protectS - 0.2, R.protectS);
    r.ok("full health", car.health === car.spec.damage.maxHealth);
    d.advance(R.protectS + 0.2);
    r.ok("protection ends after protectS", !car.isProtected);
    d.reset();
    r.ok("a race restart clears the anchor", car.anchor === null);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(RESPAWN_SCENARIO_NAMES[1]!, "pinewood-ridge", 1, (r, session) => {
    const d = session.debug;
    const track = session.track;
    const car = session.cars[0]!;
    const at = straightFrom(session, 300);
    put(session, 0, at, 0, 15);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    const left = where(session, car).dist;
    // 60 m on, well off the road (a side with no solid next to the spot)
    let placed = false;
    for (const side of [1, -1]) {
      const s = track.spotAt(left + 60, side * (track.halfWidthAt(0) + 14));
      if (track.distanceToRoad(s.position.x, s.position.z) < 8) continue;
      if (track.obstacles.some((o) => Math.hypot(o.x - s.position.x, o.z - s.position.z) < o.radius + 6)) continue;
      d.teleportCar(0, s.position.x, s.position.z, s.heading, 0, true);
      placed = true;
      break;
    }
    r.ok("an open grass spot 60 m on", placed);
    for (let t = 0; t < 1; t += DT) d.advance(DT);
    r.ok("the car is off the road", track.distanceToRoad(car.position.x, car.position.z) > 3);
    const a0 = car.anchor!;
    r.range(
      "the anchor stayed where it left the road (m from the road spot)",
      Math.abs(lapDiff(a0.dist, left, track.length)),
      0,
      6,
    );
    wreckAndWait(session, 0);
    const now = where(session, car);
    r.range(
      "respawned near where it left the road, not 60 m on (m behind that spot)",
      lapDiff(left, now.dist, track.length),
      0,
      16,
    );
    r.ok("on the road", track.distanceToRoad(car.position.x, car.position.z) < 0);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(RESPAWN_SCENARIO_NAMES[2]!, "pinewood-ridge", 1, (r, session) => {
    const d = session.debug;
    const track = session.track;
    const car = session.cars[0]!;
    const L = track.length;
    put(session, 0, 120, 0, 10);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    const next = d.snapshot().racers[0]!.nextCheckpoint;
    const gate = track.checkpoints[next]!;
    const before = where(session, car).dist;
    r.ok("setup: a gate lies ahead", gate.distance > before, `${gate.distance.toFixed(0)} > ${before.toFixed(0)}`);
    // across the infield: on the road again 250 m beyond the next gate, without passing it (a missed gate)
    put(session, 0, gate.distance + 250, 0, 10, true);
    for (let t = 0; t < 0.6; t += DT) d.advance(DT);
    r.ok("the gate state did not move (next gate unchanged)", d.snapshot().racers[0]!.nextCheckpoint === next);
    r.range(
      "the anchor did not follow the shortcut (m behind the gate)",
      gate.distance - car.anchor!.dist,
      0,
      gate.distance + 1,
    );
    wreckAndWait(session, 0);
    const now = where(session, car).dist;
    r.ok(
      "not respawned ahead of the next gate",
      lapDiff(now, gate.distance, L) < R.gateSlackM,
      now.toFixed(0),
      `< ${gate.distance.toFixed(0)} + ${R.gateSlackM}`,
    );
    r.ok("the next gate is still the same (it must be crossed)", d.snapshot().racers[0]!.nextCheckpoint === next);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(RESPAWN_SCENARIO_NAMES[3]!, "skyline-loop", 1, (r, session) => {
    const d = session.debug;
    const track = session.track;
    const car = session.cars[0]!;
    const L = track.length;
    // a point of the elevated road with another stretch of the road passing right under it
    let hi = -1;
    let lo = -1;
    for (let s = 0; s < L && hi < 0; s += 10) {
      const a = track.spotAt(s, 0).position;
      if (a.y < 8) continue;
      for (let q = 0; q < L; q += 10) {
        if (Math.abs(lapDiff(q, s, L)) < 150) continue;
        const b = track.spotAt(q, 0).position;
        if (a.y - b.y > 6 && Math.hypot(a.x - b.x, a.z - b.z) < 5) {
          hi = s;
          lo = q;
          break;
        }
      }
    }
    r.ok("the map has a deck over a street", hi >= 0 && lo >= 0, `${hi} over ${lo}`);
    if (hi < 0) return;
    for (const [name, dist] of [
      ["deck", hi],
      ["street", lo],
    ] as const) {
      put(session, 0, dist, 0, 8);
      for (let t = 0; t < 0.6; t += DT) d.advance(DT);
      const spot = track.spotAt(dist, 0).position;
      r.range(
        `${name}: the car stands on its level before the wreck (dy to the road, m)`,
        Math.abs(car.position.y - spot.y),
        0,
        2.5,
      );
      r.ok(`${name}: it holds an anchor`, car.anchor !== null);
      wreckAndWait(session, 0);
      const back = track.spotAt(where(session, car).dist, 0).position;
      r.range(`${name}: respawned on the same level (dy, m)`, Math.abs(car.position.y - back.y), 0, 2.5);
      r.range(
        `${name}: ... and still on that level, not the other (dy to its original, m)`,
        Math.abs(car.position.y - spot.y),
        0,
        3,
      );
      r.ok(`${name}: back on the road`, track.distanceToRoad(car.position.x, car.position.z) < 0);
    }
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(RESPAWN_SCENARIO_NAMES[4]!, "frostline-pass", 1, (r, session) => {
    const d = session.debug;
    const track = session.track;
    const car = session.cars[0]!;
    const lane = getMap("frostline-pass")!.surfaces!.find((s) => s.kind === "ice")!;
    const at = lane.from + 340;
    put(session, 0, at, 0, 0);
    for (let t = 0; t < 0.6; t += DT) d.advance(DT);
    r.ok("an anchor on the ice lane", car.anchor !== null);
    const p = car.position;
    session.breakIce(p.clone(), "missile", -1);
    let drowned = false;
    for (let t = 0; t < 6 && !drowned; t += DT) {
      d.advance(DT);
      drowned = car.wreckCause === "drowned" && car.wrecked;
    }
    r.ok("the parked car drowned", drowned);
    let back = -1;
    for (let t = 0; t < 4; t += DT) {
      d.advance(DT);
      if (!car.wrecked) {
        back = t;
        break;
      }
    }
    r.ok("it came back", back >= 0);
    const holes = session.iceHoles!;
    const tick = session.currentTick;
    const inHole = holes.list.some(
      (h) => holeLive(h, tick) && Math.hypot(car.position.x - h.x, car.position.z - h.z) < h.r0 + R.hazardClearM - 0.5,
    );
    r.ok("the respawn is clear of every live hole (rim margin included)", !inHole);
    r.ok(
      "the hole is still live (the test is not trivial)",
      holes.list.some((h) => holeLive(h, tick)),
    );
    for (let t = 0; t < 1.5; t += DT) d.advance(DT);
    r.ok("the car stays up (not sunk, not wrecked)", car.iceState === "none" && !car.wrecked);
    r.ok("on the road", track.distanceToRoad(car.position.x, car.position.z) < 0);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(RESPAWN_SCENARIO_NAMES[5]!, "pinewood-ridge", 1, (r, session) => {
    const d = session.debug;
    const track = session.track;
    const car = session.cars[0]!;
    const L = track.length;
    const zones = flightZonesOf(track);
    const [from, to] = zones[0]!;
    r.ok("the map has a kicker", zones.length > 0, `${from.toFixed(0)}..${to.toFixed(0)}`);
    put(session, 0, from - 30, 0, 10);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    const before = car.anchor!;
    r.ok("anchor taken before the run-up", lapDiff(from, before.dist, L) > 0);
    // 8 m into the landing zone, without anchoring on the way
    put(session, 0, from + (to - from) * 0.8, 0, 5, true);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    r.ok("no anchor inside the flight zone", Math.abs(lapDiff(car.anchor!.dist, before.dist, L)) < 0.5);
    wreckAndWait(session, 0);
    const now = where(session, car).dist;
    r.ok(
      "respawned outside the flight zone",
      !inFlightZone(zones, now, L),
      now.toFixed(0),
      `not in ${from.toFixed(0)}..${to.toFixed(0)}`,
    );
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(RESPAWN_SCENARIO_NAMES[6]!, "pinewood-ridge", 2, (r, session) => {
    const d = session.debug;
    const track = session.track;
    const car = session.cars[0]!;
    const other = session.cars[1]!;
    const at = straightFrom(session, 300);
    put(session, 0, at, 0, 0);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    // the other car sits exactly where the plain back-off would put the wreck, and cannot be shoved off it
    put(session, 1, at - R.backM, 0, 0, true);
    other.startProtect(30);
    for (let t = 0; t < 0.3; t += DT) d.advance(DT);
    wreckAndWait(session, 0);
    const gap = Math.hypot(car.position.x - other.position.x, car.position.z - other.position.z);
    r.range("distance to the parked car at the respawn (m)", gap, R.clearM - 0.5, 80);
    r.ok("on the road", track.distanceToRoad(car.position.x, car.position.z) < 0);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(RESPAWN_SCENARIO_NAMES[7]!, "pinewood-ridge", 2, (r, session) => {
    const d = session.debug;
    const car = session.cars[0]!;
    const rammer = session.cars[1]!;
    const maxHp = car.spec.damage.maxHealth;
    const at = straightFrom(session, 300);
    put(session, 0, at, 0, 0);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    wreckAndWait(session, 0);
    r.ok("protected after the wreck respawn", car.isProtected);
    session.captureNet(); // drain the events so far
    const p0 = car.position.clone();
    d.missileHit(0, 180);
    d.advance(DT);
    const ev = session.captureNet().events.filter((e) => e.type === "dmg" && e.car === 0);
    r.ok(
      "the hit is a dmg event with im, 0 HP",
      ev.length > 0 && ev.every((e) => e.type === "dmg" && e.im === 1 && e.hp === 0 && e.ab === 0),
    );
    r.ok(
      "the ledger counts no hit",
      d.snapshot().damage.every((s) => s.hits === 0 && s.dealt === 0),
    );
    let minUp = 1;
    for (let t = 0; t < 1; t += DT) {
      d.advance(DT);
      minUp = Math.min(minUp, car.up.y);
    }
    r.ok("no HP lost", car.health === maxHp, String(car.health), String(maxHp));
    r.ok(
      "no part damage",
      car.damage.every((x) => x === 0),
    );
    r.range("no tumble (min up.y)", minUp, 0.95, 1);
    r.range("no shove (m moved)", Math.hypot(car.position.x - p0.x, car.position.z - p0.z), 0, 0.6);
    r.ok("no knock, slide or wrap started", car.hp.knockLeft === 0 && car.hp.slideLeft === 0 && car.hp.wrapLeft === 0);
    // a blast beside it (the splash branch): IMMUNE, no shove
    r.ok("protected for the splash", car.isProtected);
    session.captureNet();
    const at3 = car.position.clone();
    at3.x += 2;
    car.body.setLinearVelocity(at3.scale(0));
    detonate(session as unknown as GameContext, rammer, at3, rammer.forward, null, {
      impulse: 20000,
      radius: 8,
      splashFactor: 1,
      upFraction: 0.3,
      splashHp: 0.5,
      fxScale: 1,
    });
    const v = car.body.getLinearVelocity();
    r.range("a splash does not shove a protected car (m/s)", Math.hypot(v.x, v.y, v.z), 0, 0.2);
    d.advance(DT);
    r.ok(
      "... and still shows IMMUNE",
      session.captureNet().events.some((e) => e.type === "dmg" && e.car === 0 && e.im === 1),
    );
    for (let t = 0; t < 0.2; t += DT) d.advance(DT);
    // a contact still pushes (the rammer is not protected; the crash costs the protected car nothing)
    const s = car.spot;
    void s;
    const here = where(session, car);
    put(session, 1, here.dist - 10, here.lateral, 25, true);
    const x0 = car.position.clone();
    for (let t = 0; t < 0.4; t += DT) d.advance(DT);
    r.ok("still protected during the contact", car.isProtected, car.protectLeft.toFixed(2));
    const pushed = Math.hypot(car.position.x - x0.x, car.position.z - x0.z);
    r.range("car-to-car contact still pushes it (m)", pushed, 0.5, 40);
    r.ok("... for no HP", car.health === maxHp);
    void rammer;
    // after the window the same hit costs HP
    while (car.isProtected) d.advance(DT);
    d.advance(0.1);
    const hp0 = car.health;
    d.missileHit(0, 180);
    d.advance(DT);
    r.ok("after the protection the same hit costs HP", car.health < hp0 - 5, `${hp0} -> ${car.health}`);
  });

  // --------------------------------------------------------------------------------------------------------------
  await withSession(RESPAWN_SCENARIO_NAMES[8]!, "pinewood-ridge", 1, (r, session) => {
    const d = session.debug;
    const track = session.track;
    const car = session.cars[0]!;
    const at = straightFrom(session, 300);
    const pressReset = (): void => {
      d.setRacerInput(0, { reset: true });
      d.advance(DT * 2);
      d.setRacerInput(0, null);
      d.advance(DT * 3);
    };
    put(session, 0, at, 0, 15);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    pressReset();
    const gate =
      track.checkpoints[d.snapshot().racers[0]!.nextCheckpoint === 0 ? 0 : d.snapshot().racers[0]!.nextCheckpoint - 1]!;
    r.range(
      "R puts the car at the last passed gate (m)",
      Math.hypot(car.position.x - gate.x, car.position.z - gate.z),
      0,
      2,
    );
    r.ok("no protection after a reset", !car.isProtected);
    // a wreck respawn, then R 1 s later: the gate again, and the protection is cleared
    put(session, 0, at, 0, 0);
    for (let t = 0; t < 0.5; t += DT) d.advance(DT);
    wreckAndWait(session, 0);
    r.ok("protected after the wreck respawn", car.isProtected);
    d.advance(1);
    r.ok("... and still 1 s later", car.isProtected);
    pressReset();
    r.range("R: back at the gate (m)", Math.hypot(car.position.x - gate.x, car.position.z - gate.z), 0, 2);
    r.ok("R clears the protection", !car.isProtected);
    const hp0 = car.health;
    d.missileHit(0, 180);
    d.advance(DT);
    r.ok("... so a hit costs HP at once", car.health < hp0 - 5);
  });

  return results;
}
