// Stuck-hint scenarios ("stuck: ..."): the HUD hint for a car that cannot recover (vehicle/stuckDetector.ts) and the
// manual reset. Headless only (npm run sim, filter "stuck").
//   - beached: a car dropped onto a fallen log on Sunset Canyon sits on it with every wheel in the air (high-centred).
//     The hint shows after TUNING.car.stuck.seconds, the game never moves the car by itself (30 s), and the reset
//     input (rising edge) puts it back on the last checkpoint and clears the hint.
//   - flipped in the open: the car is turned back after flipRecoverTime and never shows the hint.
//   - an upright car idling for 10 s never shows the hint.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { CAR_FLAG_STUCK } from "../net/protocol";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi } from "../types";
import type { CarState } from "../vehicle/CarState";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const SEC = TUNING.car.stuck.seconds;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

const NAMES = [
  "stuck: beached on a log shows the hint, is never reset by the game, manual reset clears it",
  "stuck: flipped in the open is turned back and never shows the hint",
  "stuck: an idle upright car never shows the hint",
  "stuck: a car sliding on its roof at 20 m/s downhill is scrubbed to a stop and turned back",
  "stuck: a car tumbling in the air is not turned back early",
];

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  range(name: string, value: number, min: number, max: number): void {
    this.checks.push({ name, ok: value >= min && value <= max, value: value.toFixed(3), expect: `${min} .. ${max}` });
  }
}

async function makeSession(ctx: Ctx, mapId: string): Promise<RaceSession> {
  return RaceSession.create({
    engine: ctx.engine,
    map: getMap(mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "a", control: "external", carClass: "striker" }],
    dummies: false,
  });
}

/** Racing phase, car 0 at the start. */
function begin(d: DebugApi): void {
  d.reset();
  while (d.snapshot().phase !== "racing") d.advance(DT);
}

const qmul = (a: CarState["rot"], b: CarState["rot"]): CarState["rot"] => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

function beached(session: RaceSession, r: Rec): void {
  const d = session.debug;
  const track = session.track;
  begin(d);
  // the thickest fallen log near the road
  let log = null as (typeof track.obstacles)[number] | null;
  for (const o of track.obstacles) {
    if (o.length === undefined || track.distanceToRoad(o.x, o.z) > 12) continue;
    if (!log || o.radius > log.radius) log = o;
  }
  if (!log) {
    r.ok("a fallen log near the road", false);
    return;
  }
  const heading = (log.heading ?? 0) + Math.PI / 2; // across the log
  d.teleportCar(0, log.x, log.z, heading, 0);
  const st = d.carState(0);
  st.pos = [log.x, track.heightAt(log.x, log.z) + log.radius * 1.8 + 0.45, log.z];
  d.setCarState(0, st);
  let first = -1;
  let t = 0;
  for (; t < 12; t += DT) {
    d.advance(DT);
    if (first < 0 && d.snapshot().racers[0]!.stuckHint) first = t + DT;
  }
  const at12 = d.snapshot().racers[0]!;
  r.range("the hint shows at about stuck.seconds", first, SEC - 0.05, SEC + 0.4);
  r.ok(
    "the car sits on the log with fewer than 3 wheels grounded",
    at12.wheelsGrounded < TUNING.car.stuck.minWheels,
    String(at12.wheelsGrounded),
    "< 3",
  );
  r.ok("hint still showing at 12 s", at12.stuckHint);
  r.ok(
    "the snapshot carries CAR_FLAG_STUCK (online clients show the hint from it)",
    (session.captureNet().cars[0]!.f & CAR_FLAG_STUCK) !== 0,
  );
  d.advance(18);
  const at30 = d.snapshot().racers[0]!;
  const moved = Math.hypot(at30.pos[0] - at12.pos[0], at30.pos[1] - at12.pos[1], at30.pos[2] - at12.pos[2]);
  r.range("the game does not move the car in 18 more seconds (m)", moved, 0, 0.05);
  r.ok("hint still showing at 30 s", at30.stuckHint);
  r.ok("not wrecked", !at30.wrecked);
  // manual reset: rising edge of the reset input
  d.setRacerInput(0, { reset: true });
  d.advance(DT * 2);
  d.setRacerInput(0, null);
  const after = d.advance(DT * 2).racers[0]!;
  r.ok("reset clears the hint", !after.stuckHint);
  r.ok("... and the flag", (session.captureNet().cars[0]!.f & CAR_FLAG_STUCK) === 0);
  const away = Math.hypot(after.pos[0] - at30.pos[0], after.pos[2] - at30.pos[2]);
  r.ok(
    "reset moves the car to a checkpoint",
    away > 2 && track.checkpoints.some((g) => Math.hypot(g.x - after.pos[0], g.z - after.pos[2]) < 1.5),
    away.toFixed(1),
    "> 2 m, at a gate",
  );
  d.advance(2);
  const settled = d.snapshot().racers[0]!;
  r.ok("and stands on its wheels", settled.upY > 0.9 && settled.wheelsGrounded === 4);
  d.advance(8);
  r.ok("no hint afterwards", !d.snapshot().racers[0]!.stuckHint);
}

function flipped(session: RaceSession, r: Rec): void {
  const d = session.debug;
  begin(d);
  const s = session.track.spotAt(60, 0);
  d.teleportCar(0, s.position.x, s.position.z, s.heading, 0);
  const st = d.carState(0);
  st.rot = qmul(st.rot, [0, 0, 1, 0]); // upside down
  st.pos = [st.pos[0], st.pos[1] + 0.5, st.pos[2]];
  d.setCarState(0, st);
  let anyHint = false;
  let upright = -1;
  for (let t = 0; t < 10; t += DT) {
    const x = d.advance(DT).racers[0]!;
    if (x.stuckHint) anyHint = true;
    if (upright < 0 && x.upY > 0.9 && x.wheelsGrounded >= 3) upright = t + DT;
  }
  r.ok("turned back in place", upright > 0, upright.toFixed(2), "> 0");
  r.range("... within about flipRecoverTime + settling (s)", upright, 0.8, 3.5);
  r.ok("never showed the hint", !anyHint);
}

/** A road spot on a downhill stretch (heading along the fall), steepest of a sample along the lap. */
function downhillSpot(session: RaceSession): { x: number; z: number; heading: number; grade: number } {
  const track = session.track;
  let best = { x: 0, z: 0, heading: 0, grade: -1 };
  for (let s = 20; s < track.length - 40; s += 10) {
    const a = track.spotAt(s, 0);
    const b = track.spotAt(s + 20, 0);
    const grade = (a.position.y - b.position.y) / 20;
    if (grade > best.grade) best = { x: a.position.x, z: a.position.z, heading: a.heading, grade };
  }
  return best;
}

function roofSlide(session: RaceSession, r: Rec): void {
  const d = session.debug;
  begin(d);
  const sp = downhillSpot(session);
  r.ok("a downhill stretch to test on (grade >= 3%)", sp.grade >= 0.03, sp.grade.toFixed(3), ">= 0.03");
  d.teleportCar(0, sp.x, sp.z, sp.heading, 0);
  const st = d.carState(0);
  st.rot = qmul(st.rot, [0, 0, 1, 0]); // upside down
  st.pos = [st.pos[0], st.pos[1] + 0.3, st.pos[2]];
  const v = 20;
  st.linVel = [Math.sin(sp.heading) * v, -v * sp.grade, Math.cos(sp.heading) * v];
  st.angVel = [0, 0, 0];
  d.setCarState(0, st);
  const x0 = st.pos[0];
  const z0 = st.pos[2];
  let slideEnd = -1;
  let slideDist = 0;
  let upright = -1;
  let anyHint = false;
  for (let t = 0; t < 12; t += DT) {
    const x = d.advance(DT).racers[0]!;
    if (x.stuckHint) anyHint = true;
    const lv = d.carState(0).linVel;
    const sp2 = Math.hypot(lv[0], lv[2]);
    if (slideEnd < 0 && sp2 < 4 && x.upY < 0.35) {
      slideEnd = t + DT;
      slideDist = Math.hypot(x.pos[0] - x0, x.pos[2] - z0);
    }
    if (upright < 0 && x.upY > 0.9 && x.wheelsGrounded >= 3) upright = t + DT;
  }
  r.range("the roof slide slows below 4 m/s within (s)", slideEnd < 0 ? 99 : slideEnd, 0.5, 3.5);
  r.range("... after sliding at most (m)", slideDist, 0, 40);
  r.range("back on its wheels within (s)", upright < 0 ? 99 : upright, 1.2, 5.5);
  r.ok("never showed the hint", !anyHint);
}

function airTumble(session: RaceSession, r: Rec): void {
  const d = session.debug;
  begin(d);
  const s = session.track.spotAt(60, 0);
  d.teleportCar(0, s.position.x, s.position.z, s.heading, 0);
  const st = d.carState(0);
  st.rot = qmul(st.rot, [0, 0, 1, 0]); // upside down, high up, moving: it is still falling
  st.pos = [st.pos[0], st.pos[1] + 40, st.pos[2]];
  st.linVel = [0, 0, 0];
  st.vehicle.flippedTime = 0;
  d.setCarState(0, st);
  const y0 = st.pos[1];
  let minUp = 1;
  let t = 0;
  // free fall from 40 m takes well over 1.3 s: past flipRecoverTime. A recovery would teleport the car down to the road.
  for (; t < 1.3; t += DT) {
    const x = d.advance(DT).racers[0]!;
    minUp = Math.min(minUp, x.upY);
  }
  const y = d.snapshot().racers[0]!.pos[1];
  r.ok("still in the air after flipRecoverTime (not put back on the road)", y > y0 - 25 && y < y0, (y0 - y).toFixed(1), "< 25 m fallen");
  r.ok("the tumble itself is untouched (was upside down)", minUp < 0.9, minUp.toFixed(2));
}

function idle(session: RaceSession, r: Rec): void {
  const d = session.debug;
  begin(d);
  let anyHint = false;
  for (let t = 0; t < 10; t += DT) if (d.advance(DT).racers[0]!.stuckHint) anyHint = true;
  const x = d.snapshot().racers[0]!;
  r.ok("upright, grounded", x.upY > 0.9 && x.wheelsGrounded === 4);
  r.ok("no hint in 10 s", !anyHint);
}

export async function runStuckScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const jobs: [string, string, (s: RaceSession, r: Rec) => void][] = [
    [NAMES[0]!, "sunset-canyon", beached],
    [NAMES[1]!, "test-oval", flipped],
    [NAMES[2]!, "test-oval", idle],
    [NAMES[3]!, "pinewood-ridge", roofSlide],
    [NAMES[4]!, "test-oval", airTumble],
  ];
  for (const [name, mapId, fn] of jobs) {
    if (!want(name)) continue;
    const session = await makeSession(ctx, mapId);
    const r = new Rec();
    let error: string | undefined;
    try {
      fn(session, r);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    session.dispose();
    results.push({ name, ok: !error && r.checks.length > 0 && r.checks.every((c) => c.ok), checks: r.checks, error });
  }
  return results;
}
