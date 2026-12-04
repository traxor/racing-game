// Acceptance scenarios for the vertical slice. Runs identically headless (npm run sim) and in the
// browser (await __game.runScenarios()). Owned by the lead: implementers must NOT edit this file
// to make a scenario pass. If a check looks wrong, report it instead.
import type { RaceResult } from "../app/AppState";
import { RECORDS_STORAGE_KEY, getRecord, memoryStore, submitResult } from "../app/Records";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { TrackSpline } from "../track/TrackSpline";
import type { DebugApi, DebugSnapshot } from "../types";

export interface Check {
  name: string;
  ok: boolean;
  value: string;
  expect: string;
}
export interface ScenarioResult {
  name: string;
  ok: boolean;
  checks: Check[];
  error?: string;
}

class Recorder {
  checks: Check[] = [];
  range(name: string, value: number, min: number, max: number): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(3),
      expect: `${min} .. ${max}`,
    });
  }
  equal<T>(name: string, value: T, expected: T): void {
    this.checks.push({ name, ok: value === expected, value: String(value), expect: String(expected) });
  }
}

type ScenarioFn = (d: DebugApi, r: Recorder) => void;
/** A bare function runs on the default map; the object form picks a map (`map?: string`). */
type Scenario = ScenarioFn | { map?: string; run: ScenarioFn };

export const DEFAULT_SCENARIO_MAP = "test-oval";
const mapOf = (s: Scenario): string => (typeof s === "function" ? undefined : s.map) ?? DEFAULT_SCENARIO_MAP;
const fnOf = (s: Scenario): ScenarioFn => (typeof s === "function" ? s : s.run);

const T = TUNING;
const R = T.track.turnRadius;
const DT = T.sim.fixedDt;

/** Advance in small steps, calling `each` after every step. */
function run(d: DebugApi, seconds: number, each?: (s: DebugSnapshot) => void, step = 0.1): DebugSnapshot {
  let s = d.snapshot();
  for (let t = 0; t < seconds - 1e-9; t += step) {
    s = d.advance(Math.min(step, seconds - t));
    each?.(s);
  }
  return s;
}

function angleDiff(a: number, b: number): number {
  let x = a - b;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x < -Math.PI) x += 2 * Math.PI;
  return x;
}

const scenarios: Record<string, Scenario> = {
  // Car settles on its suspension and stays put.
  rest(d, r) {
    d.reset();
    const s0 = d.snapshot();
    const s = d.advance(3);
    r.range("player speed km/h", s.player.speedKmh, 0, 1);
    r.range("player upY", s.player.upY, 0.995, 1);
    r.equal("player wheels grounded", s.player.wheelsGrounded, 4);
    r.range("player y", s.player.pos[1], 0.25, 1.2);
    r.range("player x at spawn", s.player.pos[0], R - 0.2, R + 0.2);
    r.range("player z at spawn", s.player.pos[2], T.track.spawnZ - 0.2, T.track.spawnZ + 0.2);
    r.range("player heading", Math.abs(s.player.heading), 0, 0.02);
    r.equal("dummy count", s.dummies.length, 3);
    for (const dm of s.dummies) {
      r.range(`${dm.name} speed km/h`, dm.speedKmh, 0, 1);
      r.range(`${dm.name} upY`, dm.upY, 0.99, 1);
    }
    r.equal("pickup count", s.pickups.length, 1);
    r.equal("boost pad count", s.boostPads.length, 1);
    r.range("time advanced", s.time - s0.time, 3 - DT, 3 + DT);
    r.equal("tick advanced", s.tick - s0.tick, Math.round(3 / DT));
  },

  // Full throttle down the main straight: acceleration curve, top speed, tracks straight.
  accelerate(d, r) {
    d.reset();
    d.advance(0.5);
    d.setInput({ throttle: 1 });
    const s3 = run(d, 3);
    r.range("speed after 3 s km/h", s3.player.speedKmh, 75, 135);
    const s6 = run(d, 3);
    r.range("speed after 6 s km/h", s6.player.speedKmh, 140, T.car.maxSpeedKmh + 5);
    r.range("sideways drift m", Math.abs(s6.player.pos[0] - R), 0, 0.75);
    r.range("heading", Math.abs(s6.player.heading), 0, 0.03);
    r.range("upY", s6.player.upY, 0.99, 1);
    r.equal("not boosting", s6.player.boosting, false);
  },

  // Top speed is reached and held, not exceeded (infield, long run).
  topSpeed(d, r) {
    d.reset();
    d.teleport(0, -140, 0, (T.car.maxSpeedKmh / 3.6) * 0.9);
    d.setInput({ throttle: 1 });
    let peak = 0;
    const s = run(d, 4.5, (x) => (peak = Math.max(peak, x.player.speedKmh)));
    r.range("speed km/h", s.player.speedKmh, T.car.maxSpeedKmh - 10, T.car.maxSpeedKmh + 5);
    r.range("peak km/h", peak, T.car.maxSpeedKmh - 10, T.car.maxSpeedKmh + 5);
  },

  // Braking from speed, then holding brake reverses.
  brakeAndReverse(d, r) {
    d.reset();
    d.teleport(0, -140, 0, 40);
    d.setInput({ brake: 1 });
    const s1 = run(d, 1.5);
    r.range("speed after 1.5 s braking from 144 km/h", s1.player.speedKmh, 0, 80);
    r.range("upY", s1.player.upY, 0.97, 1);
    r.range("heading stays straight", Math.abs(s1.player.heading), 0, 0.05);
    const s2 = run(d, 5);
    r.range("reversing m/s", s2.player.forwardSpeed, -(T.car.reverseMaxSpeedKmh / 3.6) - 1, -3);
    d.setInput({});
    const s3 = run(d, 12);
    r.range("coasts to near stop km/h", s3.player.speedKmh, 0, 12);
  },

  // Steering sign, authority, symmetry, no rollover.
  steer(d, r) {
    const turn = (dir: number) => {
      d.reset();
      d.teleport(0, -100, 0, 20);
      d.setInput({ throttle: 0.6 });
      run(d, 0.5);
      d.setInput({ throttle: 0.6, steer: dir });
      let minUp = 1;
      let total = 0;
      let last = d.snapshot().player.heading;
      const s = run(d, 2, (x) => {
        minUp = Math.min(minUp, x.player.upY);
        total += angleDiff(x.player.heading, last);
        last = x.player.heading;
      });
      return { s, minUp, total };
    };
    const right = turn(1);
    const left = turn(-1);
    r.range("right turn heading change rad", right.total, 0.9, 4.5);
    r.range("left turn heading change rad", left.total, -4.5, -0.9);
    r.range("right turn moves +x", right.s.player.pos[0], 3, 60);
    r.range("left turn moves -x", left.s.player.pos[0], -60, -3);
    r.range("symmetry (|l|/|r|)", Math.abs(left.total) / Math.abs(right.total), 0.9, 1.1);
    r.range("min upY right", right.minUp, 0.93, 1);
    r.range("min upY left", left.minUp, 0.93, 1);
    r.range("still moving km/h", right.s.player.speedKmh, 35, 140);
  },

  // High-speed cornering does not flip or spin the car.
  highSpeedTurn(d, r) {
    d.reset();
    d.teleport(-30, -150, 0, 45);
    d.setInput({ throttle: 1, steer: 1 });
    let minUp = 1;
    let minWheels = 4;
    let maxSlip = 0;
    const s = run(d, 2.5, (x) => {
      minUp = Math.min(minUp, x.player.upY);
      minWheels = Math.min(minWheels, x.player.wheelsGrounded);
      maxSlip = Math.max(maxSlip, Math.abs(x.player.lateralSpeed));
    });
    r.range("min upY", minUp, 0.9, 1);
    r.range("min wheels grounded", minWheels, 3, 4);
    r.range("max lateral slip m/s (grip, not ice)", maxSlip, 0, 9);
    r.range("heading change rad", s.player.heading, 0.3, 2.6);
    r.range("speed km/h", s.player.speedKmh, 90, T.car.maxSpeedKmh + 5);
  },

  // Holding drift breaks rear grip: more slip and more rotation than a normal turn.
  drift(d, r) {
    const turn = (drift: boolean) => {
      d.reset();
      d.teleport(0, -120, 0, 28);
      d.setInput({ throttle: 1, steer: 1, drift });
      let maxSlip = 0;
      let drifted = false;
      let minUp = 1;
      const s = run(d, 1.8, (x) => {
        maxSlip = Math.max(maxSlip, Math.abs(x.player.lateralSpeed));
        drifted ||= x.player.drifting;
        minUp = Math.min(minUp, x.player.upY);
      });
      return { s, maxSlip, drifted, minUp };
    };
    const normal = turn(false);
    const slide = turn(true);
    r.equal("drifting flag while drifting", slide.drifted, true);
    r.equal("drifting flag without drift", normal.drifted, false);
    r.range("drift slip m/s", slide.maxSlip, 3.5, 22);
    r.range("drift slip / normal slip", slide.maxSlip / Math.max(normal.maxSlip, 0.01), 1.6, 1000);
    r.range("drift min upY", slide.minUp, 0.9, 1);
    r.range("drift keeps speed km/h", slide.s.player.speedKmh, 55, 140);
  },

  // Driving over the boost pad gives a timed boost beyond normal top speed.
  boostPad(d, r) {
    d.reset();
    const pad = d.snapshot().boostPads[0];
    const fx = Math.sin(pad.heading);
    const fz = Math.cos(pad.heading);
    r.range("pad x", pad.pos[0], -R - 0.1, -R + 0.1);
    r.range("pad z", pad.pos[2], T.layout.boostPadZ - 0.1, T.layout.boostPadZ + 0.1);
    d.teleport(pad.pos[0] - fx * 30, pad.pos[2] - fz * 30, pad.heading, 48);
    d.setInput({ throttle: 1 });
    r.equal("not boosting before pad", d.advance(0.2).player.boosting, false);
    let boostedFor = 0;
    let peak = 0;
    run(
      d,
      3,
      (x) => {
        if (x.player.boosting) boostedFor += 0.05;
        peak = Math.max(peak, x.player.speedKmh);
      },
      0.05,
    );
    r.range("boost duration s", boostedFor, T.boostPad.duration - 0.3, T.boostPad.duration + 0.8);
    r.range("peak speed km/h", peak, T.car.maxSpeedKmh + 15, T.car.boostMaxSpeedKmh + 5);
    // (Decay back to top speed needs more room than the straight has; the vehicle probe covers it.)
    const s = d.snapshot();
    r.equal("boost ended", s.player.boosting, false);
    r.range("still on the straight, upright", s.player.upY, 0.99, 1);
  },

  // Missing the pad gives no boost.
  boostPadMiss(d, r) {
    d.reset();
    const pad = d.snapshot().boostPads[0];
    d.teleport(pad.pos[0] + 6, pad.pos[2] + 30, pad.heading, 30);
    d.setInput({ throttle: 1 });
    let boosted = false;
    run(d, 2.5, (x) => (boosted ||= x.player.boosting));
    r.equal("boosted", boosted, false);
  },

  // Driving through the item box grants an item; the box disappears then respawns.
  itemBox(d, r) {
    d.reset();
    const box = d.snapshot().pickups[0];
    r.range("box x", box.pos[0], R - 0.1, R + 0.1);
    r.range("box z", box.pos[2], T.layout.pickupZ - 0.1, T.layout.pickupZ + 0.1);
    r.equal("box active", box.active, true);
    r.equal("no item at start", d.snapshot().player.heldItem, null);
    d.teleport(box.pos[0], box.pos[2] - 20, 0, 25);
    d.setInput({ throttle: 0.3 });
    const s = run(d, 1.5);
    r.equal("held item", s.player.heldItem, "missile");
    r.equal("box inactive after pickup", s.pickups[0].active, false);
    d.setInput({ brake: 1 });
    const s2 = run(d, T.pickup.respawnTime + 0.3);
    r.equal("box respawned", s2.pickups[0].active, true);
    r.equal("item kept", s2.player.heldItem, "missile");
    // A car already holding an item does not consume the box.
    d.teleport(box.pos[0], box.pos[2] - 20, 0, 25);
    d.setInput({ throttle: 0.3 });
    const s3 = run(d, 1.5);
    r.equal("box stays active when item already held", s3.pickups[0].active, true);
  },

  // Fire a missile at the dummy ahead: it homes, hits, shoves the dummy, and is cleaned up.
  missileHit(d, r) {
    d.reset();
    d.advance(0.5);
    const target = d.snapshot().dummies[0];
    // 70 m behind the dummy and 5 m to its left, so the missile has to steer to hit.
    d.teleport(target.pos[0] - 5, target.pos[2] - 70, 0, 20);
    d.giveItem("missile");
    d.advance(0.1);
    d.setInput({ useItem: true });
    const fired = d.advance(0.1);
    r.equal("weapons after firing", fired.weapons, 1);
    r.equal("item consumed", fired.player.heldItem, null);
    // Holding the button must not fire again (rising edge only), and there is nothing to fire.
    d.setInput({ useItem: true, brake: 1 });
    let hitAt = -1;
    let peakSpeed = 0;
    let maxY = 0;
    let maxWeapons = 0;
    const t0 = fired.time;
    const end = run(
      d,
      T.missile.lifetime + 1,
      (x) => {
        if (hitAt < 0 && x.dummies[0].hitCount > 0) hitAt = x.time - t0;
        peakSpeed = Math.max(peakSpeed, x.dummies[0].speedKmh);
        maxY = Math.max(maxY, x.dummies[0].pos[1]);
        maxWeapons = Math.max(maxWeapons, x.weapons);
      },
      0.05,
    );
    r.range("time to hit s", hitAt, 0.3, 2.5);
    r.equal("dummy hit count", end.dummies[0].hitCount, 1);
    r.range("dummy shoved, peak km/h", peakSpeed, 8, 120);
    r.range("dummy max height m (no moon launch)", maxY, 0, 5);
    r.equal("other dummies untouched", end.dummies[1].hitCount + end.dummies[2].hitCount, 0);
    r.equal("player not hit", end.player.hitCount, 0);
    r.equal("never more than one missile", maxWeapons, 1);
    r.equal("weapons cleaned up", end.weapons, 0);
    const settled = run(d, 6);
    r.range("dummy settles km/h", settled.dummies[0].speedKmh, 0, 3);
    r.range("dummy y after settling", settled.dummies[0].pos[1], 0.1, 1.6);
  },

  // No target in the cone: the missile flies straight and self-destructs. No item: nothing fires.
  missileNoTarget(d, r) {
    d.reset();
    // Infield, facing +Z: ~340 m of clear air and every dummy outside the lock cone/range.
    d.teleport(20, -140, 0, 10);
    d.setInput({ useItem: true });
    r.equal("no item, nothing fired", d.advance(0.2).weapons, 0);
    d.setInput({});
    d.advance(0.1);
    d.giveItem("missile");
    d.setInput({ useItem: true });
    r.equal("fired", d.advance(0.1).weapons, 1);
    d.setInput({ brake: 1 });
    const mid = run(d, T.missile.lifetime * 0.5);
    r.equal("still flying at half life", mid.weapons, 1);
    const end = run(d, T.missile.lifetime * 0.5 + 0.5);
    r.equal("expired", end.weapons, 0);
    r.equal("no hits", end.dummies.reduce((n, x) => n + x.hitCount, 0) + end.player.hitCount, 0);
  },

  // Hitting the barrier at an angle keeps the car on the track, upright and on the ground.
  wall(d, r) {
    d.reset();
    d.teleport(R, -80, 0.5, 28);
    d.setInput({ throttle: 1 });
    let maxOff = 0;
    let minUp = 1;
    let maxY = 0;
    const s = run(d, 3, (x) => {
      maxOff = Math.max(maxOff, x.offCentre);
      minUp = Math.min(minUp, x.player.upY);
      maxY = Math.max(maxY, x.player.pos[1]);
    });
    r.range("max distance from centreline m", maxOff, T.track.halfWidth - 2.5, T.track.halfWidth + 0.3);
    r.range("min upY", minUp, 0.75, 1);
    r.range("max y m", maxY, 0, 1.8);
    r.range("made progress along the track (z, from -80)", s.player.pos[2], -65, 120);
  },

  // Autopilot completes a clean lap: validates track geometry, waypoints, walls, lap counting.
  lap(d, r) {
    d.reset();
    r.equal("lap at start", d.snapshot().lap, 0);
    d.setAutopilot(true);
    let maxOff = 0;
    let minUp = 1;
    let lapTime = -1;
    let progressAtQuarter = -1;
    let t = 0;
    while (t < 90 && lapTime < 0) {
      const s = d.advance(0.5);
      t += 0.5;
      maxOff = Math.max(maxOff, s.offCentre);
      minUp = Math.min(minUp, s.player.upY);
      if (progressAtQuarter < 0 && t >= 8) progressAtQuarter = s.progress;
      if (s.lap >= 1) lapTime = t;
    }
    r.range("lap time s", lapTime, 18, 60);
    r.range("progress at 8 s (0..1, increasing)", progressAtQuarter, 0.08, 0.6);
    r.range("max distance from centreline m", maxOff, 0, T.track.halfWidth - 1);
    r.range("min upY", minUp, 0.9, 1);
    const s = d.snapshot();
    r.equal("laps", s.lap, 1);
    r.range("progress just after the line", s.progress, 0, 0.1);
  },

  // reset() really restores the initial state, and the sim is deterministic.
  determinism(d, r) {
    const once = () => {
      d.reset();
      d.setInput({ throttle: 1, steer: 0.3 });
      run(d, 2);
      d.setInput({ throttle: 0.5, steer: -0.6, drift: true });
      return run(d, 2);
    };
    const a = once();
    d.setAutopilot(true);
    d.giveItem("missile");
    run(d, 3);
    const b = once();
    r.range("x difference m", Math.abs(a.player.pos[0] - b.player.pos[0]), 0, 0.02);
    r.range("z difference m", Math.abs(a.player.pos[2] - b.player.pos[2]), 0, 0.02);
    r.range("heading difference", Math.abs(angleDiff(a.player.heading, b.player.heading)), 0, 0.005);
    r.equal("same tick", a.tick, b.tick);
    d.reset();
    const s = d.snapshot();
    r.equal("reset: time", s.time, 0);
    r.equal("reset: item", s.player.heldItem, null);
    r.equal("reset: weapons", s.weapons, 0);
    r.range("reset: speed km/h", s.player.speedKmh, 0, 0.01);
  },
};

// ---------------------------------------------------------------------------------------------
// Hill maps (pinewood-ridge, sunset-canyon): grounded spawn, full autopilot lap, and on pinewood-ridge
// the bridge crossover. They compare the car with the map's own centreline (TrackSpline over the map's
// control points: pure maths, the same frames the Track is built from).
const splines = new Map<string, TrackSpline>();
function splineOf(mapId: string): TrackSpline {
  let sp = splines.get(mapId);
  if (!sp) {
    const m = getMap(mapId)!;
    sp = new TrackSpline(m.controlPoints, m.halfWidth);
    splines.set(mapId, sp);
  }
  return sp;
}

/** Centreline height at the player's current progress. */
function roadY(mapId: string, s: DebugSnapshot): number {
  const sp = splineOf(mapId);
  return sp.frame(s.progress * sp.length).y;
}

function spawnGrounded(mapId: string): ScenarioFn {
  return (d, r) => {
    const hw = getMap(mapId)!.halfWidth;
    d.reset();
    const s = d.advance(3);
    r.equal("map", s.mapId, mapId);
    r.equal("player wheels grounded", s.player.wheelsGrounded, 4);
    r.range("player upY", s.player.upY, 0.97, 1);
    r.range("player speed km/h", s.player.speedKmh, 0, 1);
    r.range("player on the road: offCentre m", s.offCentre, 0, hw);
    r.range("player height above the road surface m", s.player.pos[1] - roadY(mapId, s), 0.3, 1.1);
    r.equal("dummy count", s.dummies.length, 3);
    for (const dm of s.dummies) {
      r.equal(`${dm.name} wheels grounded`, dm.wheelsGrounded, 4);
      r.range(`${dm.name} upY`, dm.upY, 0.95, 1);
      r.range(`${dm.name} speed km/h`, dm.speedKmh, 0, 2);
    }
  };
}

/** Autopilot drives one full lap: no flips, stays on the road, progress never goes backwards. */
function autopilotLap(mapId: string, minTime: number, maxTime: number): ScenarioFn {
  return (d, r) => {
    const hw = getMap(mapId)!.halfWidth;
    d.reset();
    d.setAutopilot(true);
    let maxOff = 0;
    let minUp = 1;
    let backwards = 0; // worst backwards step of nearest().progress, in lap fractions
    let last = d.snapshot().progress;
    let cum = 0; // cumulative forward progress, laps
    let lapTime = -1;
    let t = 0;
    while (t < maxTime + 20 && lapTime < 0) {
      const s = d.advance(0.1);
      t += 0.1;
      maxOff = Math.max(maxOff, s.offCentre);
      minUp = Math.min(minUp, s.player.upY);
      let dp = s.progress - last;
      if (dp < -0.5) dp += 1;
      else if (dp > 0.5) dp -= 1;
      backwards = Math.min(backwards, dp);
      cum += dp;
      last = s.progress;
      if (s.lap >= 1) lapTime = t;
    }
    r.range("lap time s", lapTime, minTime, maxTime);
    r.range("max distance from centreline m (<= halfWidth + 1)", maxOff, 0, hw + 1);
    r.range("min upY (never flips)", minUp, 0.5, 1);
    r.range("worst backwards progress step (fraction of a lap)", backwards, -0.0005, 0);
    r.range("cumulative progress over the lap (laps)", cum, 0.9, 1.1);
    r.equal("laps", d.snapshot().lap, 1);
  };
}

/** Lap distance (arc length from the start line) of the two decks of the crossover. */
function crossover(mapId: string): { upper: number; lower: number } {
  const sp = splineOf(mapId);
  let best = { d: Infinity, a: 0, b: 0 };
  for (let i = 0; i < sp.count; i += 2) {
    for (let j = i + 100; j < sp.count; j += 2) {
      const d = Math.hypot(sp.px[i]! - sp.px[j]!, sp.pz[i]! - sp.pz[j]!);
      if (d < best.d && Math.abs(sp.py[i]! - sp.py[j]!) > 3) best = { d, a: i, b: j };
    }
  }
  const [hi, lo] = sp.py[best.a]! > sp.py[best.b]! ? [best.a, best.b] : [best.b, best.a];
  return { upper: hi * sp.ds, lower: lo * sp.ds };
}

/** Teleports onto the road `before` metres ahead of lap distance `at` and autopilots `span` metres. */
function driveThrough(d: DebugApi, mapId: string, at: number, before: number, span: number, kmh: number) {
  const sp = splineOf(mapId);
  const f = sp.frame(at - before);
  d.reset();
  d.teleport(f.x, f.z, f.heading, kmh / 3.6);
  d.setAutopilot(true, kmh);
  const samples: { y: number; roadY: number; off: number; upY: number }[] = [];
  let travelled = 0;
  let prev = d.snapshot();
  for (let t = 0; t < 40 && travelled < span; t += 0.1) {
    const s = d.advance(0.1);
    travelled += Math.hypot(s.player.pos[0] - prev.player.pos[0], s.player.pos[2] - prev.player.pos[2]);
    prev = s;
    samples.push({ y: s.player.pos[1], roadY: roadY(mapId, s), off: s.offCentre, upY: s.player.upY });
  }
  return { samples, travelled };
}

const PINE = "pinewood-ridge";
const CANYON = "sunset-canyon";

Object.assign(scenarios, {
  pinewoodSpawn: { map: PINE, run: spawnGrounded(PINE) },
  pinewoodLap: { map: PINE, run: autopilotLap(PINE, 90, 260) },
  canyonSpawn: { map: CANYON, run: spawnGrounded(CANYON) },
  canyonLap: { map: CANYON, run: autopilotLap(CANYON, 70, 220) },

  // Driving over the bridge deck: the car stays on the deck (well above the road below).
  pinewoodBridgeDeck: {
    map: PINE,
    run(d: DebugApi, r: Recorder) {
      const x = crossover(PINE);
      const { samples, travelled } = driveThrough(d, PINE, x.upper, 90, 180, 70);
      r.range("distance driven m", travelled, 150, 400);
      const worst = Math.max(...samples.map((s) => Math.abs(s.y - s.roadY - 0.7)));
      r.range("max |y - deck surface - ride height| m", worst, 0, 1.2);
      r.range("min upY", Math.min(...samples.map((s) => s.upY)), 0.9, 1);
      r.range("max offCentre m", Math.max(...samples.map((s) => s.off)), 0, getMap(PINE)!.halfWidth);
      const sp = splineOf(PINE);
      const lowerY = sp.frame(x.lower).y;
      const deckY = sp.frame(x.upper).y;
      r.range("deck is well above the lower road m", deckY - lowerY, 6, 20);
      r.range("lowest car y stays well above the lower road m", Math.min(...samples.map((s) => s.y)) - lowerY, 4, 40);
    },
  },

  // Driving along the lower road under the deck: the car stays at the lower height.
  pinewoodUnderBridge: {
    map: PINE,
    run(d: DebugApi, r: Recorder) {
      const x = crossover(PINE);
      const sp = splineOf(PINE);
      const lowerY = sp.frame(x.lower).y;
      const deckY = sp.frame(x.upper).y;
      const { samples, travelled } = driveThrough(d, PINE, x.lower, 90, 180, 70);
      r.range("distance driven m", travelled, 150, 400);
      const worst = Math.max(...samples.map((s) => Math.abs(s.y - s.roadY - 0.7)));
      r.range("max |y - road surface - ride height| m", worst, 0, 1.2);
      r.range("highest car y stays well under the deck m", deckY - Math.max(...samples.map((s) => s.y)), 4, 40);
      r.range("min upY", Math.min(...samples.map((s) => s.upY)), 0.9, 1);
      r.range("lower road is below the deck m", deckY - lowerY, 6, 20);
    },
  },
});

// ---------------------------------------------------------------------------------------------
// Race flow: countdown, race timer, finish + scoreboard result, personal records (test oval).

/** reset({ countdown, laps: 1 }), autopilot a lap until the result arrives. Returns the timings. */
function finishRace(d: DebugApi, countdown: boolean) {
  d.reset({ countdown, laps: 1 });
  d.setAutopilot(true);
  let finishedAt = -1;
  let raceTimeAtFinish = -1;
  let resultAt = -1;
  let t = 0;
  let s = d.snapshot();
  while (t < 120 && resultAt < 0) {
    s = d.advance(DT);
    t += DT;
    if (finishedAt < 0 && s.phase === "finished") {
      finishedAt = t;
      raceTimeAtFinish = s.raceTime;
      d.setAutopilot(false); // the cool-down autopilot must take over by itself
    }
    if (d.raceResult()) resultAt = t;
  }
  return { finishedAt, raceTimeAtFinish, resultAt, last: s, result: d.raceResult() };
}

Object.assign(scenarios, {
  // The race starts with a 3 s countdown that holds the car, then GO.
  raceCountdown(d: DebugApi, r: Recorder) {
    d.reset();
    r.equal("plain reset(): phase", d.snapshot().phase, "racing");
    d.reset({ countdown: true });
    let s = d.snapshot();
    r.equal("countdown reset: phase", s.phase, "countdown");
    r.range("countdown reset: countdown s", s.countdown, T.race.countdownSeconds - DT, T.race.countdownSeconds);
    d.giveItem("missile");
    d.setInput({ throttle: 1, useItem: true });
    let maxSpeed = 0;
    s = run(d, T.race.countdownSeconds - 0.1, (x) => (maxSpeed = Math.max(maxSpeed, x.player.speedKmh)), 0.1);
    r.range("max speed during countdown km/h", maxSpeed, 0, 1);
    r.equal("phase just before GO", s.phase, "countdown");
    r.range("countdown left just before GO s", s.countdown, 0.05, 0.15);
    r.range("raceTime during countdown", s.raceTime, 0, 0);
    r.equal("no missile fired during countdown", s.weapons, 0);
    r.equal("item kept during countdown", s.player.heldItem, "missile");
    s = d.advance(0.1 + DT);
    r.equal("phase after GO", s.phase, "racing");
    r.range("countdown after GO", s.countdown, 0, 0);
    s = run(d, 2);
    r.range("speed 2 s after GO km/h", s.player.speedKmh, 30, 400);
  },

  // raceTime counts sim time since GO only.
  raceTimer(d: DebugApi, r: Recorder) {
    d.reset({ countdown: true });
    let s = d.advance(1);
    r.range("raceTime 1 s into the countdown", s.raceTime, 0, 0);
    s = d.advance(T.race.countdownSeconds);
    r.range("raceTime 1 s after GO", s.raceTime, 1 - 2 * DT, 1 + 2 * DT);
    r.range("sim time = countdown + raceTime", s.time - s.raceTime, T.race.countdownSeconds - 2 * DT, T.race.countdownSeconds + 2 * DT);
    r.equal("no lap counted", s.lap, 0);
    r.equal("totalLaps = session laps", s.totalLaps, getMap(DEFAULT_SCENARIO_MAP)!.defaultLaps);
  },

  // One-lap race: finish, cool-down, result after the delay, scoreboard standings, determinism.
  raceFinish(d: DebugApi, r: Recorder) {
    const a = finishRace(d, true);
    r.range("player finished within s", a.finishedAt, T.race.countdownSeconds + 15, T.race.countdownSeconds + 70);
    r.range(
      "result delay after the finish s",
      a.resultAt - a.finishedAt,
      T.race.finishDelaySeconds - 2 * DT,
      T.race.finishDelaySeconds + 2 * DT,
    );
    r.range("raceTime frozen after the finish (delta s)", Math.abs(a.last.raceTime - a.raceTimeAtFinish), 0, 1e-9);
    r.range("cool-down keeps driving: speed km/h", a.last.player.speedKmh, 25, 300);
    r.range("cool-down stays on the road: offCentre m", a.last.offCentre, 0, getMap(DEFAULT_SCENARIO_MAP)!.halfWidth);
    const res = a.result;
    r.equal("result delivered", res !== null, true);
    if (!res) return;
    r.equal("result map", res.mapId, DEFAULT_SCENARIO_MAP);
    r.equal("result laps", res.laps, 1);
    r.equal("lap times count", res.lapTimes.length, 1);
    r.range("lap times sum - total s", Math.abs(res.lapTimes.reduce((x, y) => x + y, 0) - res.totalTime), 0, 1e-6);
    r.range("total time = raceTime at finish (delta s)", Math.abs(res.totalTime - a.raceTimeAtFinish), 0, DT + 1e-9);
    r.range("bestLap = min lap", Math.abs(res.bestLap - Math.min(...res.lapTimes)), 0, 1e-9);
    r.equal("position", res.position, 1);
    r.equal("standings count", res.standings.length, 4);
    r.equal("standings[0] is the player", res.standings[0]?.isPlayer, true);
    r.equal("player standing finished", res.standings[0]?.finished, true);
    r.equal("player gap", res.standings[0]?.gap, "");
    r.equal("player name", res.standings[0]?.name, "You");
    r.equal("positions 1..n in order", res.standings.map((x) => x.position).join(","), "1,2,3,4");
    r.equal("dummies DNF", res.standings.slice(1).every((x) => !x.finished && x.gap === "DNF" && x.totalTime === null), true);
    r.equal("dummy names unique and not 'You'", new Set(res.standings.map((x) => x.name)).size, 4);
    const b = finishRace(d, true);
    r.range("deterministic total time (delta s)", Math.abs((b.result?.totalTime ?? -1) - res.totalTime), 0, 1e-9);
    d.reset();
    r.equal("reset clears the result", d.raceResult(), null);
  },

  // Personal records (pure: in-memory store).
  raceRecords(_d: DebugApi, r: Recorder) {
    const store = memoryStore();
    const res = (totalTime: number, bestLap: number): RaceResult => ({
      mapId: "m",
      laps: 3,
      totalTime,
      bestLap,
      lapTimes: [bestLap, bestLap, totalTime - 2 * bestLap],
      position: 1,
      standings: [],
    });
    const first = submitResult(store, res(100, 30));
    r.equal("first: new record", first.isNewRecord, true);
    r.equal("first: previous best", first.previousBest, null);
    const worse = submitResult(store, res(110, 29));
    r.equal("worse total: not a record", worse.isNewRecord, false);
    r.equal("worse total, better lap: new best lap", worse.isNewBestLap, true);
    r.equal("worse: previous best", worse.previousBest, 100);
    const better = submitResult(store, res(95, 31));
    r.equal("better: new record", better.isNewRecord, true);
    r.equal("better: previous best lap", better.previousBestLap, 29);
    r.equal("stored", JSON.stringify(getRecord(store, "m", 3)), JSON.stringify({ bestTotal: 95, bestLap: 29 }));
    r.equal("other lap count separate", getRecord(store, "m", 1), null);
    store.setItem(RECORDS_STORAGE_KEY, "{not json");
    r.equal("corrupt storage -> no record", getRecord(store, "m", 3), null);
  },
});

export const SCENARIO_NAMES = Object.keys(scenarios);

/** Runs all scenarios (or those whose name contains `filter`). Leaves the game reset. */
const matches = (name: string, filter?: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());

/** Distinct map ids of the scenarios matching `filter` (the headless runner makes one session per map). */
export function scenarioMapIds(filter?: string): string[] {
  const ids = new Set<string>();
  for (const [name, sc] of Object.entries(scenarios)) if (matches(name, filter)) ids.add(mapOf(sc));
  return [...ids];
}

/** Runs the scenarios for one map (default: the map of the session behind `d`). */
export function runScenarios(d: DebugApi, filter?: string, mapId?: string): ScenarioResult[] {
  const results: ScenarioResult[] = [];
  const map = mapId ?? d.snapshot().mapId;
  for (const [name, sc] of Object.entries(scenarios)) {
    if (!matches(name, filter) || mapOf(sc) !== map) continue;
    const fn = fnOf(sc);
    const rec = new Recorder();
    let error: string | undefined;
    try {
      fn(d, rec);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    results.push({ name, ok: !error && rec.checks.every((c) => c.ok), checks: rec.checks, error });
  }
  d.reset();
  return results;
}

export function formatResults(results: ScenarioResult[], verbose = false): string {
  const lines: string[] = [];
  for (const s of results) {
    lines.push(`${s.ok ? "PASS" : "FAIL"}  ${s.name}`);
    for (const c of s.checks) {
      if (verbose || !c.ok) lines.push(`    ${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.value}  (expect ${c.expect})`);
    }
    if (s.error) lines.push(`    ERROR ${s.error}`);
  }
  const passed = results.filter((s) => s.ok).length;
  lines.push(`${passed}/${results.length} scenarios passed`);
  return lines.join("\n");
}
