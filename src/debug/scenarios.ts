// Acceptance scenarios for the vertical slice. Runs identically headless (npm run sim) and in the
// browser (await __game.runScenarios()). Owned by the lead: implementers must NOT edit this file
// to make a scenario pass. If a check looks wrong, report it instead.
import type { RaceResult } from "../app/AppState";
import { RECORDS_STORAGE_KEY, getRecord, memoryStore, submitResult } from "../app/Records";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { TrackSpline } from "../track/TrackSpline";
import { ITEM_IDS } from "../types";
import type { DebugApi, DebugSnapshot, RacerSpec } from "../types";
import { gridOrder } from "../race/grid";
import { stateDivergence } from "../vehicle/CarState";
import type { CarState } from "../vehicle/CarState";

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
/** A bare function runs on the default map with the default racers (one local racer); the object form picks a
 *  map and/or the session's racers (the runner makes one session per map + racers group). */
type Scenario = ScenarioFn | { map?: string; racers?: readonly RacerSpec[]; gridSeed?: number; run: ScenarioFn };

export const DEFAULT_SCENARIO_MAP = "test-oval";
/** The wall run-up the tests were tuned with: the wall used to be centred on the contour (face 0.8 m before it), now its
 *  face is on the contour (track/boundaryWall.ts), so a start 14 m before the contour became 13.2 m before the face. */
const WALL_RUN = 14 - 0.8;
const mapOf = (s: Scenario): string => (typeof s === "function" ? undefined : s.map) ?? DEFAULT_SCENARIO_MAP;
const racersOf = (s: Scenario): readonly RacerSpec[] | undefined => (typeof s === "function" ? undefined : s.racers);
const gridSeedOf = (s: Scenario): number | undefined => (typeof s === "function" ? undefined : s.gridSeed);
const fnOf = (s: Scenario): ScenarioFn => (typeof s === "function" ? s : s.run);

/** One session the scenarios share: a map and the racers it is created with (undefined = default racers). */
export interface ScenarioGroup {
  key: string;
  mapId: string;
  racers?: readonly RacerSpec[];
  /** RaceSessionOptions.gridSeed of the group's session. */
  gridSeed?: number;
}
const groupKey = (mapId: string, racers?: readonly RacerSpec[], gridSeed?: number): string =>
  `${mapId}|${racers ? JSON.stringify(racers) : ""}|${gridSeed ?? ""}`;

// Racer line-ups for the multi-racer scenarios
const EXT2: readonly RacerSpec[] = [
  { name: "A", control: "external" },
  { name: "B", control: "external" },
];
const AUTO2: readonly RacerSpec[] = [
  { name: "A", control: "autopilot", autopilotSpeedKmh: 120 },
  { name: "B", control: "autopilot", autopilotSpeedKmh: 110 },
];
const EXT8_BULWARK: readonly RacerSpec[] = Array.from({ length: 8 }, (_, i): RacerSpec => ({
  name: `G${i + 1}`,
  control: "external",
  carClass: "bulwark",
}));
const GRID_SEED = 20240607;
const dist2 = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);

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
    r.range("drift slip m/s", slide.maxSlip, 3.5, 28); // ~50 deg full-steer slide at ~28 m/s (sin 50 x 28 = 21.5 + entry)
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
    // the box rolls any item of the roster (weapons v3): it lands on its own mount
    const gained = (x: DebugSnapshot): string | null =>
      x.player.loadout.roof?.id ?? x.player.loadout.front?.id ?? x.player.loadout.rear?.id ?? null;
    const got = gained(s);
    r.equal("an item was gained", got !== null && (ITEM_IDS as readonly string[]).includes(got), true);
    r.equal("box inactive after pickup", s.pickups[0].active, false);
    d.setInput({ brake: 1 });
    const s2 = run(d, T.pickup.respawnTime + 0.3);
    r.equal("box respawned", s2.pickups[0].active, true);
    r.equal("item kept", gained(s2), got);
    // A car whose mounts are all taken (roof Seeker, front Ram plate, rear Flares) takes the box too: it swaps an item (weapons v7).
    d.giveItem("missile");
    d.giveItemTo(0, "ramplate");
    d.giveItemTo(0, "flares");
    d.teleport(box.pos[0], box.pos[2] - 20, 0, 25);
    d.setInput({ throttle: 0.3 });
    const s3 = run(d, 1.5);
    r.equal("box taken by a full loadout", s3.pickups[0].active, false);
  },

  // Fire a missile at the dummy ahead: it homes, hits, shoves the dummy, and is cleaned up.
  missileHit(d, r) {
    d.reset();
    d.advance(0.5);
    const target = d.snapshot().dummies[0];
    // 70 m behind the dummy and 5 m to its left, so the missile has to steer to hit.
    d.teleport(target.pos[0] - 5, target.pos[2] - 70, 0, 20);
    d.advance(0.1);
    d.giveItem("missile"); // (given at the press: a box passed meanwhile rolls from a table that changes with the roster)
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
    // the blast costs missileDamage; landing after being thrown may add a little impact damage
    r.range(
      "dummy health after the hit",
      end.dummies[0].health,
      T.damage.maxHealth - T.damage.missileDamage - 25,
      T.damage.maxHealth - T.damage.missileDamage + 1e-6,
    );
    r.equal("player health untouched", end.player.health, T.damage.maxHealth);
    r.equal("never more than one missile", maxWeapons, 1);
    r.equal("weapons cleaned up", end.weapons, 0);
    const settled = run(d, 6);
    r.range("dummy settles km/h", settled.dummies[0].speedKmh, 0, 3);
    r.range("dummy y after settling", settled.dummies[0].pos[1], 0.1, 1.6);
  },

  // Fired with Look back held, the missile launches backward at the car behind and ignores the one ahead; without it
  // the same setup hits the car ahead.
  missileBackward(d, r) {
    const setup = (): void => {
      d.reset();
      d.advance(0.5);
      const behind = d.snapshot().dummies[0];
      // the player 40 m before dummy 0, facing away from it (-Z); another parked car 35 m ahead of the player
      d.teleport(behind.pos[0], behind.pos[2] - 40, Math.PI, 0);
      d.teleportCar(2, behind.pos[0], behind.pos[2] - 75, Math.PI, 0);
      d.giveItem("missile");
      d.advance(0.2);
    };
    setup();
    d.setInput({ useItem: true, lookBack: true });
    const fired = d.advance(0.1);
    r.equal("fired one missile", fired.weapons, 1);
    r.equal("item consumed", fired.player.heldItem, null);
    d.setInput({ brake: 1 });
    const end = run(d, T.missile.lifetime + 1, undefined, 0.05);
    r.equal("the car behind was hit", end.dummies[0].hitCount, 1);
    r.range(
      "the car behind lost the missile damage",
      end.dummies[0].health,
      T.damage.maxHealth - T.damage.missileDamage - 25,
      T.damage.maxHealth - T.damage.missileDamage + 1e-6,
    );
    r.equal("the car ahead was ignored", end.dummies[1].hitCount, 0);
    r.equal("player not hit", end.player.hitCount, 0);
    r.equal("weapons cleaned up", end.weapons, 0);

    // control: without Look back the same missile goes for the car ahead
    setup();
    d.setInput({ useItem: true });
    d.advance(0.1);
    d.setInput({ brake: 1 });
    const fwd = run(d, T.missile.lifetime + 1, undefined, 0.05);
    r.equal("no Look back: the car ahead was hit", fwd.dummies[1].hitCount, 1);
    r.equal("no Look back: the car behind was ignored", fwd.dummies[0].hitCount, 0);
  },

  // A car with all three mounts full still takes a box: it swaps exactly one item for a different one (weapons v7).
  fullLoadoutSwapsAtBox(d, r) {
    d.reset();
    const box = d.snapshot().pickups[0];
    d.giveItem("missile");
    d.giveItemTo(0, "ramplate");
    d.giveItemTo(0, "flares"); // all three mounts taken
    d.teleport(box.pos[0], box.pos[2] - 20, 0, 25);
    d.setInput({ throttle: 0.3 });
    const s = run(d, 1.5);
    r.equal("box taken by a full loadout", s.pickups[0].active, false);
    const l = s.player.loadout;
    const before = { roof: "missile", front: "ramplate", rear: "flares" };
    const changed = (["roof", "front", "rear"] as const).filter((k) => l[k]?.id !== before[k]);
    r.equal("exactly one mount swapped", changed.length, 1);
    r.equal("all three mounts still full", l.roof !== null && l.front !== null && l.rear !== null, true);
    r.equal(
      "the new item is a different one",
      changed.length === 1 && l[changed[0]!]!.id !== before[changed[0]!],
      true,
    );
    // an empty car takes it as well (after a reset the box is up again)
    d.reset();
    d.giveItem(null);
    d.teleport(box.pos[0], box.pos[2] - 20, 0, 25);
    d.setInput({ throttle: 0.3 });
    const s2 = run(d, 1.5);
    r.equal("empty car: box taken", s2.pickups[0].active, false);
    r.equal(
      "empty car: an item on a mount",
      (s2.player.loadout.roof ?? s2.player.loadout.front ?? s2.player.loadout.rear) !== null,
      true,
    );
  },

  // Secondary fire with nothing on the rear mount does nothing (and never throws), also with a roof item mounted.
  secondaryNoItem(d, r) {
    d.reset();
    d.advance(0.3);
    d.setInput({ useSecondary: true });
    r.equal("empty loadout: nothing fired", d.advance(0.3).weapons, 0);
    d.setInput({});
    d.advance(0.1);
    d.giveItem("missile");
    d.setInput({ useSecondary: true });
    const s = d.advance(0.3);
    r.equal("roof item: secondary fires nothing", s.weapons, 0);
    r.equal("roof item kept", s.player.heldItem, "missile");
    d.pressUseItem(0, "secondary");
    const s2 = d.advance(0.2);
    r.equal("pulsed secondary press: still nothing", s2.weapons, 0);
    r.equal("roof item still kept", s2.player.loadout.roof?.id ?? null, "missile");
    d.setInput({ lookBack: true });
    r.equal("look back alone fires nothing", d.advance(0.2).weapons, 0);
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

  // No track walls: driving straight off the road into the grass ends at the invisible boundary.
  boundary(d, r) {
    const D = getMap(DEFAULT_SCENARIO_MAP)!.boundary.distance;
    d.reset();
    d.teleport(R, -80, Math.PI / 2, 25); // facing +X: the outside of the right straight
    d.setInput({ throttle: 1 });
    let maxOut = 0;
    let maxY = 0;
    const s = run(d, 8, (x) => {
      maxOut = Math.max(maxOut, x.offCentre - T.track.halfWidth);
      maxY = Math.max(maxY, x.player.pos[1]);
    });
    r.range("furthest distance from the road edge m (reaches the wall, never past it)", maxOut, D - 5, D + 3);
    r.range("max y m (does not climb the wall)", maxY, 0, 2.5);
    r.range("final upY", s.player.upY, 0.85, 1);
    r.equal("on the grass: offRoad", s.player.offRoad, true);
    const contours = d.track().boundary;
    r.range("boundary contours", contours.length, 1, 4);
    let worst = 0;
    for (const c of contours)
      for (const p of c) worst = Math.max(worst, Math.abs(d.track().distanceToRoad(p.x, p.z) - D));
    r.range("boundary points lie at the boundary distance (max error m)", worst, 0, 3);
    r.equal("no obstacles on the oval", d.track().obstacles.length, 0);
  },

  // Crashing into the invisible wall at speed costs health; a hard enough crash does not need to wreck.
  crashDamage(d, r) {
    d.reset();
    r.equal("full health after reset", d.snapshot().player.health, T.damage.maxHealth);
    d.teleport(R + (14 - WALL_RUN), -80, Math.PI / 2, 25); // the same run-up as when the wall face was 0.8 m before the contour
    d.setInput({ throttle: 1 });
    let minHealth = T.damage.maxHealth;
    const s = run(d, 6, (x) => (minHealth = Math.min(minHealth, x.player.health)), DT);
    // crash damage v7: a hit like this costs a fair chunk but nowhere near a wreck (TUNING.damage.crash)
    r.range("health after hitting the wall at ~100 km/h", minHealth, 55, 92);
    r.equal("survived (not wrecked)", s.player.wrecked, false);
    // the same wall at top speed, head-on: a hard crash costs at most crash.maxHp from full health ...
    const wallX = R + T.track.halfWidth + getMap(DEFAULT_SCENARIO_MAP)!.boundary.distance;
    const hardHit = (startHp: number): { wrecked: boolean; health: number } => {
      d.reset();
      d.teleport(wallX - WALL_RUN, -80, Math.PI / 2, 190 / 3.6);
      d.setHealth(startHp);
      let wrecked = false;
      let low = startHp;
      run(
        d,
        2,
        (x) => {
          wrecked ||= x.player.wrecked;
          low = Math.min(low, x.player.health);
        },
        DT,
      );
      return { wrecked, health: low };
    };
    const fromFull = hardHit(T.damage.maxHealth);
    r.equal("a head-on crash at 190 km/h from full health is not a wreck", fromFull.wrecked, false);
    r.range("... and costs at most crash.maxHp", T.damage.maxHealth - fromFull.health, 20, T.damage.crash.maxHp + 0.01);
    r.equal("... from 30 HP it wrecks", hardHit(30).wrecked, true);
    // ... while a medium hit at low health stops at the soft floor
    d.reset();
    d.teleport(wallX - WALL_RUN, -80, Math.PI / 2, 100 / 3.6);
    d.setHealth(25);
    let soft = 25;
    let softWreck = false;
    run(
      d,
      2,
      (x) => {
        softWreck ||= x.player.wrecked;
        soft = Math.min(soft, x.player.health);
      },
      DT,
    );
    r.equal("a 100 km/h hit at 25 HP is not a wreck", softWreck, false);
    r.range("... health stops at the soft floor", soft, T.damage.crash.softFloorHp - 0.01, 25);
    d.reset();
    d.setInput({ throttle: 1, steer: 0.3 });
    let lowest = T.damage.maxHealth;
    run(d, 4, (x) => (lowest = Math.min(lowest, x.player.health)), DT);
    r.range("normal hard driving costs nothing (health)", lowest, T.damage.maxHealth, T.damage.maxHealth);
  },

  // Health 0: wrecked (no control) for wreckSeconds, then back on the road just behind the wreck point (v28: the road anchor,
  // backM metres back; the last passed checkpoint only as the fallback), full health.
  wreckRespawn(d, r) {
    d.reset({ laps: 3 });
    d.setAutopilot(true);
    let s = d.snapshot();
    for (let t = 0; t < 30 && s.nextCheckpoint < 2; t += DT) s = d.advance(DT);
    r.equal("passed checkpoint 1", s.nextCheckpoint, 2);
    const gate = d.track().checkpoints[1]!;
    d.advance(1);
    const wreckAt = d.snapshot().player.pos;
    d.setHealth(0);
    s = d.advance(2 * DT);
    r.equal("wrecked", s.player.wrecked, true);
    s = d.advance(T.damage.wreckSeconds - 0.3);
    r.equal("still wrecked just before the respawn", s.player.wrecked, true);
    s = d.advance(0.5);
    r.equal("respawned", s.player.wrecked, false);
    r.range("full health", s.player.health, T.damage.maxHealth, T.damage.maxHealth);
    r.range(
      "just behind the wreck point (m)",
      Math.hypot(s.player.pos[0] - wreckAt[0], s.player.pos[2] - wreckAt[2]),
      T.respawn.backM - 3,
      T.respawn.backM + 3,
    );
    r.equal(
      "... and not behind the last passed gate",
      Math.hypot(s.player.pos[0] - gate.x, s.player.pos[2] - gate.z) <
        Math.hypot(wreckAt[0] - gate.x, wreckAt[2] - gate.z),
      true,
    );
    r.equal("lap state kept: next checkpoint", s.nextCheckpoint, 2);
    d.reset();
    s = d.snapshot();
    r.equal("reset: not wrecked", s.player.wrecked, false);
  },

  // Respawning on the last passed gate (R, wreck) or re-crossing it never flags a missed checkpoint.
  passedGateNoMiss(d, r) {
    const toGate2 = (): void => {
      d.reset({ laps: 3 });
      d.setAutopilot(true);
      for (let t = 0; t < 30 && d.snapshot().nextCheckpoint < 2; t += DT) d.advance(DT);
      d.advance(0.5);
      d.setAutopilot(false);
    };
    const missedWithin = (secs: number): boolean => {
      let m = false;
      for (let t = 0; t < secs; t += DT) if (d.advance(DT).missedCheckpoint) m = true;
      return m;
    };
    toGate2();
    d.setInput({ reset: true });
    d.advance(DT);
    d.setInput({ throttle: 1 });
    r.equal("R respawn, drive on: missed", missedWithin(3), false);
    toGate2();
    d.setHealth(0);
    d.setInput({ throttle: 1 });
    r.equal("wreck respawn, drive on: missed", missedWithin(6), false);
    toGate2();
    const g = d.track().checkpoints[1]!;
    d.teleport(g.x + Math.sin(g.heading) * 3, g.z + Math.cos(g.heading) * 3, g.heading, 0, true);
    d.setInput({ brake: 1 });
    d.advance(2.5);
    d.setInput({ throttle: 1 });
    r.equal("reverse back over the passed gate, forward again: missed", missedWithin(3), false);
    r.equal("next checkpoint unchanged", d.snapshot().nextCheckpoint, 2);
    d.setInput(null);
  },

  // The next gate counts from either side: a missed gate is passed by backing up through it (missed clears, one gate), the
  // forward re-crossing afterwards does nothing; the armed finish line counts one lap backward (never two); the unarmed start
  // line, a later gate and a whole lap in reverse count nothing.
  backwardPass(d, r) {
    const gates = d.track().checkpoints;
    const ahead = (gi: number, m: number): [number, number] => {
      const g = gates[gi]!;
      return [g.x + Math.sin(g.heading) * m, g.z + Math.cos(g.heading) * m];
    };
    const toNext = (n: number): void => {
      d.reset({ laps: 3 });
      d.setAutopilot(true);
      for (let t = 0; t < 40 && d.snapshot().nextCheckpoint !== n; t += DT) d.advance(DT);
      d.setAutopilot(false);
      d.setInput(null);
    };
    // missed gate 2 (gate 3 crossed forward), then back through gate 2
    toNext(1);
    const g3 = gates[2]!;
    const [bx, bz] = ahead(2, -4);
    d.teleport(bx, bz, g3.heading, 14, true);
    d.setInput({ throttle: 1 });
    let s = run(d, 1);
    r.equal("gate 2 forward: missed", s.missedCheckpoint, true);
    r.equal("next still 1", s.nextCheckpoint, 1);
    const [px, pz] = ahead(1, 3);
    d.teleport(px, pz, gates[1]!.heading, 0, true);
    d.setInput({ brake: 1 });
    s = run(d, 4);
    r.equal("backed up through gate 1: next is 2", s.nextCheckpoint, 2);
    r.equal("backed up through gate 1: missed cleared", s.missedCheckpoint, false);
    d.setInput({ throttle: 1 });
    s = run(d, 3);
    r.equal("forward again over gate 1: next stays 2", s.nextCheckpoint, 2);
    r.equal("forward again over gate 1: no missed flag", s.missedCheckpoint, false);
    // a later gate backward: nothing
    toNext(1);
    const [lx, lz] = ahead(3, 3);
    d.teleport(lx, lz, gates[3]!.heading, 0, true);
    d.setInput({ brake: 1 });
    s = run(d, 4);
    r.equal("later gate backward: next unchanged", s.nextCheckpoint, 1);
    r.equal("later gate backward: no missed flag", s.missedCheckpoint, false);
    // armed finish line backward: exactly one lap, forward again adds none
    toNext(gates.length - 1);
    d.setAutopilot(true);
    for (let t = 0; t < 40 && d.snapshot().nextCheckpoint !== 0; t += DT) d.advance(DT);
    d.setAutopilot(false);
    d.setInput(null);
    s = d.snapshot();
    r.equal("armed: next is the line", s.nextCheckpoint, 0);
    const lap0 = s.lap;
    const [fx, fz] = ahead(0, 3);
    d.teleport(fx, fz, gates[0]!.heading, 0, true);
    d.setInput({ brake: 1 });
    s = run(d, 4);
    r.equal("armed line backward: one lap", s.lap, lap0 + 1);
    r.equal("armed line backward: next is gate 1", s.nextCheckpoint, 1);
    d.setInput({ throttle: 1 });
    s = run(d, 3);
    r.equal("line forward again: still one lap", s.lap, lap0 + 1);
    // unarmed start line backward: nothing
    d.reset({ laps: 3 });
    const next0 = d.snapshot().nextCheckpoint;
    const [sx, sz] = ahead(0, 3);
    d.teleport(sx, sz, gates[0]!.heading, 0, true);
    d.setInput({ brake: 1 });
    s = run(d, 4);
    r.equal("unarmed start line backward: no lap", s.lap, 0);
    r.equal("unarmed start line backward: next unchanged", s.nextCheckpoint, next0);
    // a whole lap in reverse gains no lap
    d.reset({ laps: 3 });
    for (let k = gates.length - 1; k >= 0; k--) {
      const [qx, qz] = ahead(k, 4);
      d.teleport(qx, qz, gates[k]!.heading + Math.PI, 12, true);
      d.setInput({ throttle: 1 });
      s = run(d, 0.8);
    }
    r.equal("reverse lap: no lap", s.lap, 0);
    d.setInput(null);
  },

  // ---------------------------------------------------------------- several racers (multiplayer step 1)

  // External inputs pushed per tick drive racer 0 exactly like setInput; a tick without an input repeats the last.
  externalInputs: {
    racers: EXT2,
    run(d, r) {
      const pattern = (k: number) => ({ throttle: 1, steer: Math.sin(k / 30) * 0.6, drift: k % 90 > 60 });
      const N = 180;
      // warm-up: the very first run after a session is created differs by ~1e-5 m from every later run (a
      // first-step quirk of the physics engine, not of the input path), so compare two warm runs
      d.reset();
      d.setInput(pattern(0));
      d.advance(N * DT);
      d.setInput(null);
      d.reset();
      r.equal("two racers", d.snapshot().racers.length, 2);
      r.equal("tick after reset", d.snapshot().tick, 0);
      for (let k = 0; k < N; k++) d.pushInput(0, k, pattern(k)); // queued ahead of time, like network input
      const a = d.advance(N * DT);
      d.reset();
      for (let k = 0; k < N; k++) {
        d.setInput(pattern(k));
        d.advance(DT);
      }
      const b = d.snapshot();
      r.range("pushInput vs setInput: position difference m", dist2(a.racers[0]!.pos, b.racers[0]!.pos), 0, 1e-6);
      r.range("racer B without inputs stays put km/h", a.racers[1]!.speedKmh, 0, 1);
      d.setInput(null);
      // a single input at tick 0 keeps applying (repeat-last)
      d.reset();
      d.pushInput(0, 0, { throttle: 1 });
      const c = d.advance(2);
      d.reset();
      d.setInput({ throttle: 1 });
      const e = d.advance(2);
      d.setInput(null);
      r.range(
        "repeated last input == held input (speed diff km/h)",
        Math.abs(c.racers[0]!.speedKmh - e.racers[0]!.speedKmh),
        0,
        1e-6,
      );
      r.range("racer A accelerated km/h", c.racers[0]!.speedKmh, 50, 120);
      d.reset();
    },
  },

  // Racer B wrecks and respawns just behind its own wreck point (v28); racer A is unaffected.
  perRacerRespawn: {
    racers: EXT2,
    run(d, r) {
      d.reset({ laps: 3 });
      d.setRacerAutopilot(0, true, 120);
      d.setRacerAutopilot(1, true, 100);
      let s = d.snapshot();
      for (let t = 0; t < 40 && s.racers[1]!.nextCheckpoint < 2; t += DT) s = d.advance(DT);
      r.equal("racer B passed checkpoint 1", s.racers[1]!.nextCheckpoint, 2);
      const gate = d.track().checkpoints[1]!;
      d.advance(1);
      const wreckAt = d.snapshot().racers[1]!.pos;
      d.setCarHealth(1, 0);
      s = d.advance(2 * DT);
      r.equal("racer B wrecked", s.racers[1]!.wrecked, true);
      r.equal("racer A not wrecked", s.racers[0]!.wrecked, false);
      s = d.advance(T.damage.wreckSeconds + 0.3);
      r.equal("racer B respawned", s.racers[1]!.wrecked, false);
      r.range("racer B full health", s.racers[1]!.health, T.damage.maxHealth, T.damage.maxHealth);
      r.range(
        "racer B just behind its wreck point (m)",
        Math.hypot(s.racers[1]!.pos[0] - wreckAt[0], s.racers[1]!.pos[2] - wreckAt[2]),
        T.respawn.backM - 3,
        T.respawn.backM + 3,
      );
      r.equal(
        "racer B is not behind its last passed gate",
        Math.hypot(wreckAt[0] - gate.x, wreckAt[2] - gate.z) > 8,
        true,
      );
      r.equal("racer B lap state kept (next checkpoint)", s.racers[1]!.nextCheckpoint, 2);
      r.range("racer A health", s.racers[0]!.health, T.damage.maxHealth - 10, T.damage.maxHealth);
      r.range("racer A still driving km/h", s.racers[0]!.speedKmh, 40, 200);
      d.reset();
    },
  },

  // Racer B fires its item (its own rising edge) at racer A ahead.
  perRacerItems: {
    racers: EXT2,
    run(d, r) {
      d.reset();
      d.teleportCar(0, R, -60, 0, 0);
      d.teleportCar(1, R, -110, 0, 0);
      d.advance(0.5);
      d.giveItemTo(1, "missile");
      const k = d.snapshot().tick;
      d.pushInput(1, k, { useItem: true });
      d.pushInput(1, k + 1, { useItem: false });
      let s = d.advance(0.1);
      r.equal("racer B's item used", s.racers[1]!.heldItem, null);
      r.range("missile in flight", s.weapons, 1, 1);
      s = d.advance(2.5);
      r.equal("racer A hit", s.racers[0]!.hitCount, 1);
      const max = T.damage.maxHealth;
      r.range(
        "racer A health after the hit",
        s.racers[0]!.health,
        max - T.damage.missileDamage - 25,
        max - T.damage.missileDamage,
      );
      r.range("racer B untouched (health)", s.racers[1]!.health, max, max);
      r.equal("racer A's item untouched", s.racers[0]!.heldItem, null);
      d.reset();
    },
  },

  // With two human (external) racers the race only ends once both have finished.
  finishAllHumans: {
    racers: EXT2,
    run(d, r) {
      d.reset({ laps: 1 });
      d.setRacerAutopilot(0, true, 120);
      d.setRacerAutopilot(1, true, 90);
      let s = d.snapshot();
      let t = 0;
      while (t < 120 && !s.racers[0]!.finished) {
        s = d.advance(0.1);
        t += 0.1;
      }
      r.equal("racer A finished", s.racers[0]!.finished, true);
      r.equal("racer B still racing", s.racers[1]!.finished, false);
      r.equal("race still on while B drives", s.phase, "racing");
      s = d.advance(T.race.finishDelaySeconds + 1);
      r.equal("no result while B drives", d.raceResult(), null);
      while (t < 200 && !s.racers[1]!.finished) {
        s = d.advance(0.1);
        t += 0.1;
      }
      r.equal("racer B finished", s.racers[1]!.finished, true);
      r.equal("phase finished", s.phase, "finished");
      d.advance(T.race.finishDelaySeconds + 0.5);
      const res = d.raceResult();
      r.equal("result delivered", res !== null, true);
      if (res) {
        r.equal("winner", res.standings[0]!.name, "A");
        r.equal("second", res.standings[1]!.name, "B");
        r.equal("both finished", res.standings.filter((x) => x.finished).length, 2);
      }
      d.reset();
    },
  },

  // A finished car keeps its finishing place (a later finisher driving past it in the cool-down does not take it), and
  // cool-down laps do not count: laps stop at the lap count, and the lap times sum to the finish time. C stays parked
  // on the grid so the race stays open.
  finishOrderHolds: {
    racers: [...EXT2, { name: "C", control: "external" }],
    run(d, r) {
      d.reset({ laps: 1 });
      d.setRacerAutopilot(0, true, 130);
      d.setRacerAutopilot(1, true, 100);
      let s = d.snapshot();
      let t = 0;
      while (t < 120 && !s.racers[0]!.finished) {
        s = d.advance(0.1);
        t += 0.1;
      }
      r.equal("A finished", s.racers[0]!.finished, true);
      r.equal("A P1", s.racers[0]!.position, 1);
      // A stalls just past the line (as if spun by a hazard) until B finishes and drives past it
      const [ax, , az] = s.racers[0]!.pos;
      const ah = s.racers[0]!.heading;
      let held = 0;
      while (t < 200 && held < 4) {
        d.teleportCar(0, ax, az, ah, 0, true);
        s = d.advance(0.1);
        t += 0.1;
        if (s.racers[1]!.finished) held += 0.1;
      }
      r.equal("B finished", s.racers[1]!.finished, true);
      // 4 s after its finish B is well down the road past A, which is held still just past the line
      const [bx, , bz] = s.racers[1]!.pos;
      r.range("B drove past A (m)", Math.hypot(bx - ax, bz - az), 25, 1000);
      r.equal("A still P1", s.racers[0]!.position, 1);
      r.equal("B P2", s.racers[1]!.position, 2);
      r.equal("C P3", s.racers[2]!.position, 3);
      // cool-down: B drives on for more than a lap
      d.setRacerAutopilot(0, true, 130);
      s = d.advance(60);
      r.equal("A laps stop at the lap count", s.racers[0]!.lap, 1);
      r.equal("B laps stop at the lap count", s.racers[1]!.lap, 1);
      r.equal("A still P1 after the cool-down", s.racers[0]!.position, 1);
      for (const i of [0, 1]) {
        const laps = d.racerTimes(i);
        r.equal(`racer ${i} one lap time`, laps.lapTimes.length, 1);
        r.range(`racer ${i} lap times sum to the finish time`, laps.lapTimes[0]! - laps.finishTime!, -1e-9, 1e-9);
      }
      d.reset();
    },
  },

  // Car state round trip: restore every car to a saved state and replay. Measures how closely Havok replays
  // (multiplayer reconciliation re-simulates from server states).
  stateRoundTrip(d, r) {
    d.reset();
    d.setAutopilot(true);
    d.advance(4);
    const s0 = d.snapshot();
    const n = s0.racers.length + s0.dummies.length;
    const saved = Array.from({ length: n }, (_, i) => d.carState(i));
    const json = JSON.stringify(saved[0]);
    r.equal("state is plain data (JSON round trip)", JSON.stringify(JSON.parse(json)), json);
    r.equal("state carries the part damage (7 parts)", saved[0]!.hp.parts.length, 7);
    d.advance(2);
    const end1 = d.carState(0);
    saved.forEach((st, i) => d.setCarState(i, JSON.parse(JSON.stringify(st)) as CarState));
    const back = stateDivergence(d.carState(0), saved[0]!);
    r.range("restore: position error m", back.pos, 0, 1e-4);
    r.range("restore: velocity error m/s", back.vel, 0, 1e-4);
    d.advance(2);
    const end2 = d.carState(0);
    const div = stateDivergence(end1, end2);
    r.range("replay divergence after 2 s: position m", div.pos, 0, 0.25);
    r.range("replay divergence after 2 s: velocity m/s", div.vel, 0, 0.5);
    r.range("no impact damage from the restore (health)", end2.hp.health, end1.hp.health, end1.hp.health);
    d.setAutopilot(false);
    d.reset();
  },

  // Render interpolation is render-only: applying and restoring the render pose between ticks leaves the sim
  // bit-identical.
  renderPoseNoSimEffect(d, r) {
    const ticks = 240;
    const dt = 1 / 60;
    const drive = (cycle: boolean): CarState => {
      d.reset();
      d.setInput({ throttle: 1, steer: 0.3 });
      for (let i = 0; i < ticks; i++) {
        d.advance(dt);
        if (cycle) d.renderPoseCycle(0.37);
      }
      return d.carState(0);
    };
    drive(false); // warm-up: the very first run after load differs by ~1e-5 from later ones (Havok warm state)
    const plain = drive(false);
    const cycled = drive(true);
    const div = stateDivergence(plain, cycled);
    r.equal("position divergence", div.pos, 0);
    r.equal("velocity divergence", div.vel, 0);
    d.setInput(null);
    d.reset();
  },

  // Off-road: lower top speed, still drivable and stable.
  offRoad(d, r) {
    d.reset();
    d.teleport(R + T.track.halfWidth + 14, -120, 0, 0);
    d.setInput({ throttle: 1 });
    let maxKmh = 0;
    let offTicks = 0;
    let n = 0;
    let minUp = 1;
    const s = run(d, 12, (x) => {
      maxKmh = Math.max(maxKmh, x.player.speedKmh);
      minUp = Math.min(minUp, x.player.upY);
      n++;
      if (x.player.offRoad) offTicks++;
    });
    r.range("off-road top speed km/h", maxKmh, 70, T.car.offRoad.maxSpeedKmh + 8);
    r.range("fraction of samples off-road", offTicks / n, 0.95, 1);
    r.range("wheels off-road at the end", s.player.wheelsOffRoad, 4, 4);
    r.range("min upY", minUp, 0.9, 1);
  },

  // Reversing over the start line counts nothing and shows WRONG WAY; driving forward clears it.
  wrongWay(d, r) {
    d.reset();
    d.teleport(R, -120, Math.PI, 12); // 15 m past the start line, facing backwards
    const next0 = d.snapshot().nextCheckpoint;
    d.setInput({ throttle: 0.7 });
    const s = run(d, 4);
    r.range("drove back over the start line (z)", s.player.pos[2], -400, -140);
    r.equal("wrongWay", s.wrongWay, true);
    r.equal("lap", s.lap, 0);
    r.equal("next checkpoint unchanged", s.nextCheckpoint, next0);
    d.setInput(null);
    d.teleport(R, -160, 0, 20);
    d.setAutopilot(true);
    const s2 = run(d, 3);
    r.equal("wrongWay cleared driving forward", s2.wrongWay, false);
  },

  // Cutting across the infield skips gates: MISSED CHECKPOINT, no lap at the line; reset (R) goes back
  // to the last passed gate, and from there a clean lap counts.
  shortcut(d, r) {
    d.reset({ laps: 3 });
    d.setAutopilot(true);
    let s = d.snapshot();
    for (let t = 0; t < 30 && s.player.pos[2] < 120; t += DT) s = d.advance(DT);
    r.range("reached the top of the right straight (z)", s.player.pos[2], 120, 160);
    d.setAutopilot(false);
    d.teleport(s.player.pos[0], s.player.pos[2], -Math.PI / 2, 22, true); // turn into the infield, same spot
    d.setInput({ throttle: 0.8 });
    let minX = Infinity;
    for (let t = 0; t < 7 && minX > -50; t += DT) {
      s = d.advance(DT);
      minX = Math.min(minX, s.player.pos[0]);
    }
    r.range("crossed the infield (min x)", minX, -80, -45);
    d.setInput(null);
    d.setAutopilot(true);
    let sawMissed = false;
    let maxLap = 0;
    s = run(d, 25, (x) => {
      sawMissed ||= x.missedCheckpoint;
      maxLap = Math.max(maxLap, x.lap);
    });
    r.equal("missed checkpoint flagged", sawMissed, true);
    r.equal("no lap counted after the cut", maxLap, 0);
    r.range("drove past the start line (x)", s.player.pos[0], 40, 80);
    r.range("drove past the start line (z)", s.player.pos[2], -130, 100);
    // reset key -> last passed gate
    const gates = d.track().checkpoints;
    const last = gates[(s.nextCheckpoint - 1 + gates.length) % gates.length]!;
    d.setAutopilot(false);
    d.setInput({ reset: true });
    s = d.advance(2 * DT);
    d.setInput(null);
    r.range(
      "reset puts the car at the last passed gate (m)",
      Math.hypot(s.player.pos[0] - last.x, s.player.pos[2] - last.z),
      0,
      8,
    );
    d.setAutopilot(true);
    for (let t = 0; t < 90 && s.lap < 1; t += 0.1) s = d.advance(0.1);
    r.equal("clean lap after going back counts", s.lap, 1);
    r.equal("missed flag cleared", s.missedCheckpoint, false);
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
    r.range("no damage on a clean lap (health)", s.player.health, T.damage.maxHealth, T.damage.maxHealth);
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
/** Two autopilot racers start from the grid and both finish a 1-lap race. */
function twoRacersLap(maxTime: number): ScenarioFn {
  return (d, r) => {
    d.reset({ laps: 1 });
    let s = d.snapshot();
    r.equal("racers", s.racers.length, 2);
    r.range("grid gap between the racers m", dist2(s.racers[0]!.pos, s.racers[1]!.pos), 5, 20);
    s = d.advance(1);
    r.equal("both on four wheels after 1 s", s.racers[0]!.wheelsGrounded + s.racers[1]!.wheelsGrounded, 8);
    let t = 1;
    let minUp = 1;
    let res = d.raceResult();
    while (t < maxTime && !res) {
      s = d.advance(0.5);
      t += 0.5;
      minUp = Math.min(minUp, s.racers[0]!.upY, s.racers[1]!.upY);
      res = d.raceResult();
    }
    r.range("min upY (no flips)", minUp, 0.5, 1);
    r.equal("result delivered", res !== null, true);
    if (res) {
      const names = res.standings.filter((x) => x.finished).map((x) => x.name);
      r.equal("finished racers", names.join(","), "A,B");
    }
    r.equal("distinct positions", new Set(s.racers.map((x) => x.position)).size, 2);
    const max = T.damage.maxHealth;
    r.range("racer A health", s.racers[0]!.health, max - 10, max);
    r.range("racer B health", s.racers[1]!.health, max - 10, max);
    d.reset();
  };
}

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
    r.range(
      "no damage on a clean lap (health)",
      d.snapshot().player.health,
      T.damage.maxHealth - 1,
      T.damage.maxHealth,
    );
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

/** Facade spots on the city maps where the wall used to stop a car 1.7 to 2.4 m short of the building (the road-facing
 *  face is on the contour and slides to the facade: track/boundaryWall.ts). `face`: the facade point, `heading`: the
 *  direction from the road into the building (found with scripts/probes/wallSpots.ts). */
const FACADE_SPOTS: Record<string, { face: [number, number]; heading: number }[]> = {
  stockholm: [
    { face: [77.4, 111.41], heading: -2.052 },
    { face: [352.29, -338.2], heading: -1.079 },
  ],
  "canal-quarter": [{ face: [304.56, 165.5], heading: -1.568 }],
  "skyline-loop": [
    { face: [-271.87, 113.45], heading: -0.001 },
    { face: [-263.42, -71.71], heading: -1.562 },
  ],
};

/** Drive at ~60 km/h straight at a facade: the car's nose ends within 0.5 m of it, never inside it. */
function facadeStop(mapId: string): ScenarioFn {
  return (d, r) => {
    const HALF_LENGTH = 2.2; // the front of the car from its centre
    FACADE_SPOTS[mapId]!.forEach((spot, i) => {
      const nx = Math.sin(spot.heading);
      const nz = Math.cos(spot.heading);
      d.reset();
      d.teleport(spot.face[0] - nx * 14, spot.face[1] - nz * 14, spot.heading, 60 / 3.6);
      d.setInput({ throttle: 1 });
      let maxAlong = -Infinity;
      run(d, 3.5, (x) => {
        const p = x.player.pos;
        maxAlong = Math.max(maxAlong, (p[0] - spot.face[0]) * nx + (p[2] - spot.face[1]) * nz);
      });
      r.range(`spot ${i + 1}: nose to facade m (negative = inside the facade)`, -maxAlong - HALF_LENGTH, -0.05, 0.5);
    });
  };
}

const PINE = "pinewood-ridge";
const CANYON = "sunset-canyon";

/** Drive straight off the road (both sides, a few places): never further than boundary + 3 m from the road. */
function boundaryHill(mapId: string): ScenarioFn {
  return (d, r) => {
    const sp = splineOf(mapId);
    const m = getMap(mapId)!;
    const D = m.boundary.distance;
    let worst = 0;
    let minFinalUp = 1;
    for (const frac of [0.2, 0.45, 0.7, 0.9]) {
      for (const side of [-1, 1]) {
        const f = sp.frame(frac * sp.length);
        d.reset();
        d.teleport(f.x, f.z, f.heading + (side * Math.PI) / 2, 18);
        d.setInput({ throttle: 1 });
        const s = run(d, 7, (x) => {
          worst = Math.max(worst, d.track().distanceToRoad(x.player.pos[0], x.player.pos[2]));
        });
        minFinalUp = Math.min(minFinalUp, s.player.upY);
      }
    }
    r.range("furthest distance from the road edge m", worst, 0, D + 3);
    r.range("min final upY (flip recovery may run)", minFinalUp, -1, 1); // informational
    const t = d.track();
    r.range(
      "gates besides the start line (a handful)",
      t.checkpoints.length - 1,
      T.race.checkpoints.minGates,
      T.race.checkpoints.maxGates,
    );
    r.equal("gate 0 at the start line", t.checkpoints[0]?.distance, 0);
    let gap = 0;
    for (let i = 0; i < t.checkpoints.length; i++) {
      const a = t.checkpoints[i]!.distance;
      const b = i + 1 < t.checkpoints.length ? t.checkpoints[i + 1]!.distance : t.length;
      gap = Math.max(gap, b - a);
    }
    r.range("max gap between gates (fraction of the lap)", gap / t.length, 0.05, 0.4);
    r.range("solid obstacles", t.obstacles.length, 20, 5000);
    let minRoad = Infinity;
    let maxRoad = 0;
    for (const o of t.obstacles) {
      const dr = t.distanceToRoad(o.x, o.z);
      minRoad = Math.min(minRoad, dr - o.radius);
      maxRoad = Math.max(maxRoad, dr);
    }
    r.range("obstacles clear of the road (min gap m)", minRoad, 1, 1e9);
    r.range("obstacles inside the boundary (max m)", maxRoad, 0, D + 2);
  };
}

/** Drive at a trunk/rock from the road side: the car never passes through it. */
function solidTree(_mapId: string): ScenarioFn {
  return (d, r) => {
    d.reset();
    const t = d.track();
    const cands = t.obstacles
      .filter((o) => o.length === undefined && o.radius >= 0.25)
      .map((o) => ({ o, dr: t.distanceToRoad(o.x, o.z) }))
      .filter((c) => c.dr > 5 && c.dr < 20)
      .sort((a, b) => a.dr - b.dr);
    let picked: { o: (typeof cands)[number]["o"]; sx: number; sz: number; vx: number; vz: number } | null = null;
    for (const { o } of cands) {
      // nearest centreline point (2D) -> approach from there
      let best = Infinity;
      let cx = 0;
      let cz = 0;
      for (const w of t.waypoints) {
        const dd = (w.x - o.x) ** 2 + (w.z - o.z) ** 2;
        if (dd < best) {
          best = dd;
          cx = w.x;
          cz = w.z;
        }
      }
      const len = Math.sqrt(best);
      const vx = (o.x - cx) / len;
      const vz = (o.z - cz) / len;
      const run0 = Math.min(len, 22);
      const sx = o.x - vx * run0;
      const sz = o.z - vz * run0;
      // nothing else in the way
      const blocked = t.obstacles.some((q) => {
        if (q === o) return false;
        const ax = q.x - sx;
        const az = q.z - sz;
        const along = ax * vx + az * vz;
        const lat = Math.abs(ax * vz - az * vx);
        return along > -2 && along < run0 + 4 && lat < q.radius + 2.5;
      });
      if (!blocked) {
        picked = { o, sx, sz, vx, vz };
        break;
      }
    }
    r.equal("found a free-standing obstacle near the road", picked !== null, true);
    if (!picked) return;
    const { o, sx, sz, vx, vz } = picked;
    d.teleport(sx, sz, Math.atan2(vx, vz), 12);
    d.setInput({ throttle: 0.6 });
    let minDist = Infinity;
    let through = false;
    run(
      d,
      4,
      (x) => {
        const ax = x.player.pos[0] - o.x;
        const az = x.player.pos[2] - o.z;
        minDist = Math.min(minDist, Math.hypot(ax, az));
        if (ax * vx + az * vz > 0 && Math.abs(ax * vz - az * vx) < o.radius * 0.6) through = true;
      },
      DT,
    );
    r.equal(`did not pass through the ${o.kind}`, through, false);
    r.range("closest approach of the car centre to the obstacle centre m", minDist, o.radius + 0.7, 1e9);
    const s = d.snapshot();
    r.range("hitting it costs health (12 m/s impact)", s.player.health, 1, T.damage.maxHealth - 5);
    r.equal("not wrecked by a slow hit", s.player.wrecked, false);
  };
}

/** No wall at the shore: driving into the lake floods the car (wrecked), then it respawns on the road at
 *  the last passed checkpoint (or the start) with full health. */
function lakeWreck(mapId: string): ScenarioFn {
  return (d, r) => {
    const m = getMap(mapId)!;
    const level = m.terrain.waterLevel!;
    d.reset();
    const t = d.track();
    let best = { dr: Infinity, x: 0, z: 0 };
    const half = m.terrain.size / 2 - 20;
    for (let x = -half; x <= half; x += 8) {
      for (let z = -half; z <= half; z += 8) {
        if (t.heightAt(x, z) >= level - 1.5) continue; // properly deep water
        const dr = t.distanceToRoad(x, z);
        if (dr < best.dr) best = { dr, x, z };
      }
    }
    r.range("deep water found, distance from the road m", best.dr, 0, 400);
    let bi = 0;
    let bd = Infinity;
    t.waypoints.forEach((w, i) => {
      const dd = (w.x - best.x) ** 2 + (w.z - best.z) ** 2;
      if (dd < bd) {
        bd = dd;
        bi = i;
      }
    });
    const w = t.waypoints[bi]!;
    d.teleport(w.x, w.z, Math.atan2(best.x - w.x, best.z - w.z), 15);
    d.setInput({ throttle: 1 });
    let maxDepth = 0;
    let wreckedAt = -1;
    let respawnedAt = -1;
    let minHealth = T.damage.maxHealth;
    let s = d.snapshot();
    for (let time = 0; time < 40 && respawnedAt < 0; time += DT) {
      s = d.advance(DT);
      maxDepth = Math.max(maxDepth, s.player.waterDepth);
      minHealth = Math.min(minHealth, s.player.health);
      if (wreckedAt < 0 && s.player.wrecked) wreckedAt = time;
      if (wreckedAt >= 0 && !s.player.wrecked) respawnedAt = time;
    }
    d.setInput(null);
    r.range("drove into the water (max depth m)", maxDepth, T.damage.water.damageDepth, 50);
    r.range("health ran out", minHealth, 0, 0);
    r.range(
      "wreck -> respawn delay s",
      respawnedAt - wreckedAt,
      T.damage.wreckSeconds - 2 * DT,
      T.damage.wreckSeconds + 2 * DT,
    );
    r.range("full health after respawn", s.player.health, T.damage.maxHealth, T.damage.maxHealth);
    r.range("respawned on dry land (depth m)", s.player.waterDepth, 0, 0);
    // v28: back on the road where the car left it (the road anchor, TUNING.respawn.backM behind), not at the last gate
    const fromExit = Math.hypot(s.player.pos[0] - w.x, s.player.pos[2] - w.z);
    r.range("respawned near where it left the road (m)", fromExit, 0, T.respawn.backM + 12);
    r.range(
      "respawned on the road (m from the edge, < 0 = on it)",
      t.distanceToRoad(s.player.pos[0], s.player.pos[2]),
      -50,
      0,
    );
  };
}

// Three "ai" bots (different classes and difficulties) on the oval: every one laps, none wrecks, and a second run
// from reset gives (nearly) the same positions (bots draw only from their own seeded RNG).
const AI3: readonly RacerSpec[] = [
  { name: "A", control: "ai", carClass: "striker", ai: { difficulty: "expert" } },
  { name: "B", control: "ai", carClass: "wasp", ai: { difficulty: "medium" } },
  { name: "C", control: "ai", carClass: "lance", ai: { difficulty: "easy" } },
];

function aiRacersLap(d: DebugApi, r: Recorder): void {
  const lapRun = (): DebugSnapshot => {
    d.reset({ laps: 3 });
    let wrecks = 0;
    const s = run(d, 40, (x) => void (wrecks += x.racers.filter((c) => c.wrecked).length), 0.5);
    r.equal("no bot wrecked during the run", wrecks, 0);
    return s;
  };
  const s1 = lapRun();
  r.equal("racers", s1.racers.length, 3);
  for (const c of s1.racers) {
    r.equal(`${c.name} is an ai racer`, c.control, "ai");
    r.range(`${c.name} laps after 40 s`, c.lap, 1, 3);
    r.equal(`${c.name} not wrecked`, c.wrecked, false);
    r.equal(`${c.name} has a bot debug view`, c.ai !== undefined, true);
  }
  const s2 = lapRun();
  // reset() is not bit-exact over 40 s of racing (Havok contact state), like the `determinism` scenario: a few metres
  // would still be a different race, so the bound is tight relative to the lap.
  s1.racers.forEach((c, i) => {
    r.range(`${c.name} position difference between runs m`, dist2(c.pos, s2.racers[i]!.pos), 0, 1.5);
    r.equal(`${c.name} same lap count`, s2.racers[i]!.lap, c.lap);
  });
  d.reset();
}

Object.assign(scenarios, {
  aiRacersLap: { racers: AI3, run: aiRacersLap },
  twoRacersLap: { racers: AUTO2, run: twoRacersLap(120) },
  pinewoodTwoRacersLap: { map: PINE, racers: AUTO2, run: twoRacersLap(320) },
  pinewoodSpawn: { map: PINE, run: spawnGrounded(PINE) },
  pinewoodLap: { map: PINE, run: autopilotLap(PINE, 90, 260) },
  canyonSpawn: { map: CANYON, run: spawnGrounded(CANYON) },
  canyonLap: { map: CANYON, run: autopilotLap(CANYON, 70, 220) },
  wallsFacadeStockholm: { map: "stockholm", run: facadeStop("stockholm") },
  wallsFacadeCanal: { map: "canal-quarter", run: facadeStop("canal-quarter") },
  wallsFacadeSkyline: { map: "skyline-loop", run: facadeStop("skyline-loop") },
  pinewoodBoundary: { map: PINE, run: boundaryHill(PINE) },
  canyonBoundary: { map: CANYON, run: boundaryHill(CANYON) },
  pinewoodSolidTree: { map: PINE, run: solidTree(PINE) },
  canyonSolidRock: { map: CANYON, run: solidTree(CANYON) },
  pinewoodWater: { map: PINE, run: lakeWreck(PINE) },

  // Item rows (docs/PLAN-v3-maps.md WP2): every row box exists, and one pass through a row grants one item, also for
  // a car straddling two boxes (TUNING.pickup.rowLockout).
  pinewoodItemRow: {
    map: PINE,
    run(d: DebugApi, r: Recorder) {
      const m = getMap(PINE)!;
      const rows = m.itemRows ?? [];
      const singles = m.pickups.length;
      const air = (m.ramps ?? []).filter((x) => x.airBox).length;
      r.equal(
        "box count = singles + row boxes + ramp air boxes",
        d.snapshot().pickups.length,
        singles + rows.reduce((a, x) => a + x.count, 0) + air,
      );
      const row = rows[0]!;
      const gap = row.spacing ?? T.pickup.rowSpacing;
      const first = -((row.count - 1) / 2) * gap;
      const held = (x: DebugSnapshot): number =>
        [x.player.loadout.roof, x.player.loadout.front, x.player.loadout.rear].filter((v) => v !== null).length;
      // on a box, between two boxes (straddling), on the next box
      for (const lat of [first, first + gap / 2, first + gap]) {
        d.reset();
        const st = d.track().spotAt(row.distance - 25, lat);
        d.teleport(st.position.x, st.position.z, st.heading, 15);
        d.setInput({ throttle: 0.3 });
        const s = run(d, 3);
        const taken = s.pickups.slice(singles, singles + row.count).filter((p) => !p.active).length;
        r.equal(`lateral ${lat.toFixed(1)}: one box of the row taken`, taken, 1);
        r.equal(`lateral ${lat.toFixed(1)}: one item held`, held(s), 1);
      }
      d.setInput({});
      d.reset();
    },
  },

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
    r.range(
      "sim time = countdown + raceTime",
      s.time - s.raceTime,
      T.race.countdownSeconds - 2 * DT,
      T.race.countdownSeconds + 2 * DT,
    );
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
    r.equal(
      "dummies DNF",
      res.standings.slice(1).every((x) => !x.finished && x.gap === "DNF" && x.totalTime === null),
      true,
    );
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
    r.equal(
      "stored",
      JSON.stringify(getRecord(store, "m", 3)),
      JSON.stringify({ bestTotal: 95, bestLap: 29, bestClass: "striker" }),
    );
    r.equal("other lap count separate", getRecord(store, "m", 1), null);
    store.setItem(RECORDS_STORAGE_KEY, "{not json");
    r.equal("corrupt storage -> no record", getRecord(store, "m", 3), null);
  },
});

// ---------------------------------------------------------------------------------------------
// Per-part damage (src/vehicle/Damage.ts): attribution, handling effects, drivability.

const DMG = T.damage.parts;
const PARTS = ["fl", "fr", "rl", "rr", "front", "rear", "engine"] as const;

/** Throttle that holds `kmh` (simple P controller on the player's speed). */
function holdKmh(d: DebugApi, kmh: number, extra: Partial<Parameters<DebugApi["setInput"]>[0] & object> = {}): void {
  const v = d.snapshot().player.speedKmh;
  d.setInput({ throttle: Math.min(1, Math.max(0, 0.45 + (kmh - v) * 0.08)), ...extra });
}

/** Drives straight (steer 0) at `kmh` for `secs` with the given damage; returns the sideways drift (+ = right) and the heading change. */
function straightDrift(d: DebugApi, part: (typeof PARTS)[number] | null, pct: number, kmh: number, secs: number) {
  d.reset();
  if (part) d.setDamage(part, pct);
  d.teleport(0, -150, 0, kmh / 3.6);
  const x0 = d.snapshot().player.pos[0];
  let s = d.snapshot();
  for (let t = 0; t < secs - 1e-9; t += DT) {
    holdKmh(d, kmh);
    s = d.advance(DT);
  }
  d.setInput(null);
  return { drift: s.player.pos[0] - x0, heading: s.player.heading, kmh: s.player.speedKmh };
}

/** Time from 0 to `kmh` at full throttle (teleport at rest on the infield); Infinity if not reached. */
function timeTo(d: DebugApi, kmh: number, maxSecs: number): number {
  d.teleport(0, -190, 0, 0);
  d.setInput({ throttle: 1 });
  for (let t = 0; t < maxSecs; t += DT) {
    const s = d.advance(DT);
    if (s.player.speedKmh >= kmh) {
      d.setInput(null);
      return s.time;
    }
  }
  d.setInput(null);
  return Infinity;
}

/** Steer step at `kmh`: time to 90% of the steady yaw rate (rad/s) and the steady value. */
function steerStep(d: DebugApi, frontPct: number, kmh: number) {
  d.reset();
  d.setDamage("front", frontPct);
  d.teleport(0, -190, 0, kmh / 3.6);
  for (let t = 0; t < 0.5; t += DT) {
    holdKmh(d, kmh);
    d.advance(DT);
  }
  let last = d.snapshot().player.heading;
  const rates: number[] = [];
  for (let t = 0; t < 3; t += DT) {
    holdKmh(d, kmh, { steer: 0.6 });
    const s = d.advance(DT);
    rates.push(angleDiff(s.player.heading, last) / DT);
    last = s.player.heading;
  }
  d.setInput(null);
  const tail = rates.slice(-30);
  const steady = tail.reduce((a, b) => a + b, 0) / tail.length;
  const i90 = rates.findIndex((v) => v >= 0.9 * steady);
  return { steady, t90: (i90 + 1) * DT };
}

/** Constant steer circle at `kmh`: steady lateral acceleration, yaw rate and the worst sideslip. */
function circle(d: DebugApi, rearPct: number, kmh: number, steer: number) {
  d.reset();
  d.setDamage("rear", rearPct);
  d.teleport(0, -150, 0, kmh / 3.6);
  let last = d.snapshot().player.heading;
  const rates: number[] = [];
  const speeds: number[] = [];
  let maxSlip = 0;
  let minUp = 1;
  for (let t = 0; t < 4; t += DT) {
    holdKmh(d, kmh, { steer });
    const s = d.advance(DT);
    rates.push(angleDiff(s.player.heading, last) / DT);
    speeds.push(s.player.speedKmh / 3.6);
    last = s.player.heading;
    maxSlip = Math.max(maxSlip, Math.abs(s.player.lateralSpeed));
    minUp = Math.min(minUp, s.player.upY);
  }
  d.setInput(null);
  const n = rates.length;
  let latAcc = 0;
  let yaw = 0;
  for (let i = n - 60; i < n; i++) {
    latAcc += (speeds[i]! * rates[i]!) / 60;
    yaw += rates[i]! / 60;
  }
  return { latAcc, yaw, maxSlip, minUp };
}

const sumParts = (p: Record<string, number>, keys: readonly string[]): number =>
  keys.reduce((a, k) => a + (p[k] ?? 0), 0);

/** Autopilot drives one lap with every part at 90 (engine too): no wreck, no stalling. */
function damagedLap(maxTime: number): ScenarioFn {
  return (d, r) => {
    d.reset();
    d.setDamage("all", 90);
    d.setAutopilot(true, 100);
    let wrecked = false;
    let lapTime = -1;
    let minUp = 1;
    let t = 0;
    while (t < maxTime && lapTime < 0) {
      const s = d.advance(0.1);
      t += 0.1;
      wrecked ||= s.player.wrecked;
      minUp = Math.min(minUp, s.player.upY);
      if (s.lap >= 1) lapTime = t;
    }
    const s = d.snapshot();
    r.equal("never wrecked", wrecked, false);
    r.range("lap time s (completed within the limit)", lapTime, 1, maxTime);
    r.range("min upY (never flips)", minUp, 0.5, 1);
    r.range("top speed limit km/h", s.player.topSpeedKmh, 140, 160);
    r.range("engine damage still 90 (no extra damage)", s.player.damage.engine, 90, 99.9);
    d.setAutopilot(false);
  };
}

/** Deep water of `mapId` nearest to the road: the car is teleported at it, driving in. Returns the run. */
function driveIntoLake(d: DebugApi, mapId: string) {
  const m = getMap(mapId)!;
  const level = m.terrain.waterLevel!;
  d.reset();
  const t = d.track();
  let best = { dr: Infinity, x: 0, z: 0 };
  const half = m.terrain.size / 2 - 20;
  for (let x = -half; x <= half; x += 8) {
    for (let z = -half; z <= half; z += 8) {
      if (t.heightAt(x, z) >= level - 1.5) continue;
      const dr = t.distanceToRoad(x, z);
      if (dr < best.dr) best = { dr, x, z };
    }
  }
  let bi = 0;
  let bd = Infinity;
  t.waypoints.forEach((w, i) => {
    const dd = (w.x - best.x) ** 2 + (w.z - best.z) ** 2;
    if (dd < bd) {
      bd = dd;
      bi = i;
    }
  });
  const w = t.waypoints[bi]!;
  d.teleport(w.x, w.z, Math.atan2(best.x - w.x, best.z - w.z), 15);
  d.setInput({ throttle: 1 });
  let maxEngine = 0;
  let engineAtWreck = -1;
  let wrecked = false;
  let engineBeforeWet = 0;
  for (let time = 0; time < 12; time += DT) {
    const s = d.advance(DT);
    if (s.player.waterDepth <= T.damage.water.damageDepth)
      engineBeforeWet = Math.max(engineBeforeWet, s.player.damage.engine);
    maxEngine = Math.max(maxEngine, s.player.damage.engine);
    if (!wrecked && s.player.wrecked) {
      wrecked = true;
      engineAtWreck = s.player.damage.engine;
    }
    if (wrecked) break;
  }
  d.setInput(null);
  return { maxEngine, engineAtWreck, wrecked, engineBeforeWet };
}

const damageScenarios: Record<string, Scenario> = {
  // The player's front-left corner hits a parked dummy at ~70 km/h: damage lands on the struck zones only.
  damageFrontLeftCrash(d, r) {
    d.reset();
    d.advance(0.5);
    const target = d.snapshot().dummies[0]!;
    d.teleport(target.pos[0] + 1.5, target.pos[2] - 45, 0, 110 / 3.6); // crash damage v7: 70 km/h is now nearly free
    d.setInput({ throttle: 0.15 });
    let s = d.snapshot();
    let minHealth = T.damage.maxHealth;
    for (let t = 0; t < 4; t += DT) {
      s = d.advance(DT);
      minHealth = Math.min(minHealth, s.player.health);
    }
    d.setInput(null);
    const p = s.player.damage;
    const dm = s.dummies[0]!.damage;
    r.range("player fl", p.fl, 0.8, 100); // a light glancing hit since crash damage v7: the check is where it lands
    r.range("player front", p.front, 0.8, 100);
    r.range("player rr", p.rr, 0, 3);
    r.range("player rear", p.rear, 0, 3);
    r.range("player health lost (HP)", T.damage.maxHealth - minHealth, 1, 40);
    r.equal("not wrecked", s.player.wrecked, false);
    r.range("dummy struck side (rr + rear)", dm.rr + dm.rear, 2, 400);
    r.range("dummy untouched side (fl + front + fr)", dm.fl + dm.front + dm.fr, 0, 3);
  },

  // A damaged front-left wheel pulls the car left (fr mirrors it); rear wheels pull by drag alone, less; undamaged
  // cars hold the line.
  damagePullFrontLeft(d, r) {
    const base = straightDrift(d, null, 0, 100, 3);
    const fl = straightDrift(d, "fl", 100, 100, 3);
    const fr = straightDrift(d, "fr", 100, 100, 3);
    r.range("undamaged drift m", Math.abs(base.drift), 0, 0.5);
    r.range("fl=100 drift m (left = negative)", fl.drift, -8, -3);
    r.range("fr=100 drift m (right = positive)", fr.drift, 3, 8);
    r.range("fl/fr symmetry", Math.abs(fl.drift) / Math.abs(fr.drift), 0.8, 1.25);
    r.range("fl=100 still holds speed km/h", fl.kmh, 85, 115);
  },

  damageRearWheelPull(d, r) {
    const fl = straightDrift(d, "fl", 100, 100, 3);
    const rl = straightDrift(d, "rl", 100, 100, 3);
    const rr = straightDrift(d, "rr", 100, 100, 3);
    r.range("rl=100 drift m (left = negative)", rl.drift, -3, -0.3);
    r.range("rr=100 drift m (right = positive)", rr.drift, 0.3, 3);
    r.range("rl pull < fl pull (ratio)", Math.abs(rl.drift) / Math.abs(fl.drift), 0.02, 0.9);
  },

  // Engine damage: lower top speed, slower acceleration, lower boost peak; engine 100 wrecks.
  damageEngine(d, r) {
    const topAt = (engine: number): number => {
      d.reset();
      d.setDamage("engine", engine);
      d.teleport(0, -190, 0, 36);
      d.setInput({ throttle: 1 });
      let peak = 0;
      run(d, 7, (x) => (peak = Math.max(peak, x.player.speedKmh)), DT);
      d.setInput(null);
      return peak;
    };
    const base = topAt(0);
    const hurt = topAt(80);
    const expected = T.car.maxSpeedKmh * (1 - DMG.engineTopSpeedLoss * 0.8);
    r.range("baseline peak km/h", base, T.car.maxSpeedKmh - 10, T.car.maxSpeedKmh + 5);
    r.range("engine=80 top speed km/h", hurt, expected - 4, expected + 4);
    d.reset();
    d.setDamage("engine", 80);
    r.range("snapshot topSpeedKmh", d.snapshot().player.topSpeedKmh, expected - 1, expected + 1);
    d.reset();
    const t0 = timeTo(d, 100, 20);
    d.reset();
    d.setDamage("engine", 80);
    const t80 = timeTo(d, 100, 20);
    r.range("0-100 km/h baseline s", t0, 1, 15);
    r.range("0-100 km/h slowdown x (engine=80)", t80 / t0, 1.25, 3);
    // boost pad: peak stays below the undamaged boost speed
    const boostPeak = (engine: number): number => {
      d.reset();
      d.setDamage("engine", engine);
      const pad = d.snapshot().boostPads[0]!;
      d.teleport(pad.pos[0] - Math.sin(pad.heading) * 30, pad.pos[2] - Math.cos(pad.heading) * 30, pad.heading, 48);
      d.setInput({ throttle: 1 });
      let peak = 0;
      run(d, 3, (x) => (peak = Math.max(peak, x.player.speedKmh)), 0.05);
      d.setInput(null);
      return peak;
    };
    const b0 = boostPeak(0);
    const b80 = boostPeak(80);
    r.range("boost peak km/h (engine=80) stays below 250", b80, T.car.maxSpeedKmh, 249);
    r.range("boost peak lower than undamaged (km/h)", b0 - b80, 3, 100);
    // a destroyed engine wrecks the car on the next tick
    d.reset();
    d.setDamage("engine", 99);
    r.equal("engine 99: not wrecked", d.advance(3 * DT).player.wrecked, false);
    d.setDamage("engine", 100);
    r.equal("engine 100: wrecked", d.advance(3 * DT).player.wrecked, true);
    d.reset();
  },

  // Front damage: lazier turn-in (slower to reach the steady yaw rate), same steady turn.
  damageFrontSteer(d, r) {
    const base = steerStep(d, 0, 80);
    const hurt = steerStep(d, 100, 80);
    r.range("baseline time to 90% yaw s", base.t90, 0.05, 2);
    r.range("front=100 time to 90% / baseline", hurt.t90 / base.t90, 1.4, 6);
    r.range("front=100 steady yaw / baseline", hurt.steady / base.steady, 0.6, 1.05);
    d.reset();
  },

  // Rear damage: the rear lets go sooner (more sideslip at the same steer and speed), but the steady lateral
  // acceleration stays near the front's limit and the car does not spin out.
  damageRearGrip(d, r) {
    const base = circle(d, 0, 170, 1);
    const hurt = circle(d, 100, 170, 1);
    r.range("baseline lateral acceleration m/s2", base.latAcc, 8, 40);
    r.range("rear=100 sideslip / baseline", hurt.maxSlip / base.maxSlip, 1.4, 4);
    r.range("rear=100 worst sideslip m/s (a slide, not a spin)", hurt.maxSlip, 0, 8);
    r.range("rear=100 lateral acceleration / baseline (never a cliff)", hurt.latAcc / base.latAcc, 0.9, 1.02);
    r.range("rear=100 yaw rate / baseline (no spin-out)", hurt.yaw / base.yaw, 0.9, 1.05);
    r.range("rear=100 min upY", hurt.minUp, 0.9, 1);
    d.reset();
  },

  // The "stays fun" guard: a car with every part at 90 still finishes a lap on every map.
  damageDrivableTestOval: damagedLap(120),
  damageDrivablePinewood: { map: PINE, run: damagedLap(360) },
  damageDrivableCanyon: { map: CANYON, run: damagedLap(300) },

  // applyImpactAt spreads a hit over the parts as TUNING.damage.parts.hitTable says, continuously.
  damageAttributionTable(d, r) {
    const hp = 10;
    const probe = (angle: number): Record<string, number> => {
      d.reset();
      d.applyImpactAt(0, angle, hp);
      return { ...d.snapshot().player.damage };
    };
    const rows: [number, number][] = [
      [0, 0],
      [45, 1],
      [90, 2],
      [135, 3],
      [180, 4],
      [-90, 6],
    ];
    for (const [angle, row] of rows) {
      const got = probe(angle);
      const want = DMG.hitTable[row]!;
      let err = 0;
      PARTS.forEach((k, i) => (err = Math.max(err, Math.abs(got[k]! - want[i]! * hp * DMG.hitGain))));
      r.range(`angle ${angle}: max part error vs table`, err, 0, 1e-6);
    }
    let jump = 0;
    for (const edge of [45, 135, -135, 22.5]) {
      const a = probe(edge - 0.1);
      const b = probe(edge + 0.1);
      for (const k of PARTS) jump = Math.max(jump, Math.abs(a[k]! - b[k]!));
    }
    r.range("weights continuous across sector edges (max part jump over 0.2 deg)", jump, 0, 0.1);
    const h = probe(0);
    r.range("hit also costs the HP pool", T.damage.maxHealth - d.snapshot().player.health, hp - 1e-6, hp + 1e-6);
    r.range("front hit: engine takes damage", h.engine!, 1, 100);
    d.reset();
  },

  // A missile from behind hurts the dummy's rear, not its front.
  damageMissileFromBehind(d, r) {
    d.reset();
    d.advance(0.5);
    const target = d.snapshot().dummies[0]!;
    d.teleport(target.pos[0] - 5, target.pos[2] - 70, 0, 20);
    d.advance(0.1);
    d.giveItem("missile"); // (given at the press: a box passed meanwhile rolls from a table that changes with the roster)
    d.setInput({ useItem: true });
    d.advance(0.1);
    d.setInput({ brake: 1 });
    const end = run(d, T.missile.lifetime + 1, undefined, 0.05);
    const dm = end.dummies[0]!.damage;
    r.equal("dummy hit", end.dummies[0]!.hitCount, 1);
    r.range("dummy rear damage", dm.rear, 10, 100);
    r.range("dummy rear - front", dm.rear - dm.front, 5, 100);
    r.range("dummy engine untouched by a rear hit", dm.engine, 0, 3);
    r.range("player undamaged (all parts)", sumParts(end.player.damage, PARTS), 0, 0);
    d.setInput(null);
    d.reset();
  },

  // Deep water floods the engine; the car wrecks.
  pinewoodWaterEngine: {
    map: PINE,
    run(d, r) {
      const res = driveIntoLake(d, PINE);
      r.range("engine damage before the deep water", res.engineBeforeWet, 0, 0);
      r.range("engine damage rose in the lake", res.maxEngine, 30, 100);
      r.equal("wrecked", res.wrecked, true);
      d.reset();
    },
  },

  // A wreck respawn repairs every part (and a reset does too).
  damageRepairOnRespawn(d, r) {
    d.reset();
    d.setDamage("fl", 60);
    d.setDamage("rear", 40);
    d.setDamage("engine", 30);
    d.advance(0.2);
    d.setHealth(0);
    let s = d.advance(2 * DT);
    r.equal("wrecked", s.player.wrecked, true);
    r.range("parts kept while wrecked (sum)", sumParts(s.player.damage, PARTS), 130, 130 + 1e-6);
    s = d.advance(T.damage.wreckSeconds + 0.5);
    r.equal("respawned", s.player.wrecked, false);
    r.range("all parts repaired after the respawn (sum)", sumParts(s.player.damage, PARTS), 0, 0);
    r.range("top speed back to full km/h", s.player.topSpeedKmh, T.car.maxSpeedKmh - 1, T.car.maxSpeedKmh + 1);
    d.setDamage("all", 50);
    d.reset();
    r.range("reset repairs all parts (sum)", sumParts(d.snapshot().player.damage, PARTS), 0, 0);
    // an engine kill wrecks and respawns repaired as well
    d.setDamage("engine", 100);
    s = d.advance(3 * DT);
    r.equal("engine kill: wrecked", s.player.wrecked, true);
    s = d.advance(T.damage.wreckSeconds + 0.5);
    r.equal("engine kill: respawned", s.player.wrecked, false);
    r.range("engine kill: repaired (sum)", sumParts(s.player.damage, PARTS), 0, 0);
    d.reset();
  },

  // Part damage round-trips through carState / setCarState (the CarState contract).
  damageStateRoundTrip(d, r) {
    d.reset();
    d.setDamage("fl", 12);
    d.setDamage("rr", 34);
    d.setDamage("engine", 56);
    const saved = JSON.parse(JSON.stringify(d.carState(0))) as CarState;
    r.equal("parts in the state", JSON.stringify(saved.hp.parts), JSON.stringify([12, 0, 0, 34, 0, 0, 56]));
    d.setDamage("all", 0);
    d.setCarState(0, saved);
    const dm = d.snapshot().player.damage;
    r.equal(
      "restored parts",
      JSON.stringify([dm.fl, dm.fr, dm.rl, dm.rr, dm.front, dm.rear, dm.engine]),
      JSON.stringify(saved.hp.parts),
    );
    d.reset();
  },
};
Object.assign(scenarios, damageScenarios);

// Start grid: eight Bulwarks (the biggest class) parked on the two-wide grid sit still, untouched, for 2 s.
// (During the countdown, like in a real race. Pinewood's start straight slopes ~3% and curves: the parking hold is a
// velocity spring, so the back rows creep ~0.1 m in 2 s there; hence its looser drift limit.)
const gridAtRest =
  (maxDriftM = 0.05): ScenarioFn =>
  (d, r) => {
    d.reset({ countdown: true });
    const t = d.track();
    const start = d.snapshot().racers;
    const before = start.map((c) => [c.pos[0], c.pos[2]] as const);
    const spots = Array.from({ length: 8 }, (_, i) => t.gridSpot(i, 8).position);
    r.range(
      "spawn within 0.15 m of its grid slot (max m)",
      Math.max(...before.map((p, i) => Math.hypot(p[0] - spots[i]!.x, p[1] - spots[i]!.z))),
      0,
      0.15,
    );
    const s = d.advance(2);
    r.equal("eight racers", s.racers.length, 8);
    r.equal(
      "no car-car contacts (hitCount sum)",
      s.racers.reduce((a, c) => a + c.hitCount, 0),
      0,
    );
    r.equal(
      "no HP lost",
      s.racers.every((c, i) => c.health === start[i]!.health),
      true,
    );
    const moved = s.racers.map((c, i) => Math.hypot(c.pos[0] - before[i]![0], c.pos[2] - before[i]![1]));
    r.range("max horizontal drift in 2 s (m)", Math.max(...moved), 0, maxDriftM);
    r.equal(
      "none wrecked",
      s.racers.some((c) => c.wrecked),
      false,
    );
  };

// Start grid: with a gridSeed, racer i starts in slot gridOrder(8, seed)[i], also after reset().
const gridSeeded = (): ScenarioFn => (d, r) => {
  const order = gridOrder(8, GRID_SEED);
  r.equal(
    "the seed shuffles the grid",
    order.some((slot, i) => slot !== i),
    true,
  );
  for (const pass of ["initial", "after a drive and reset()"]) {
    d.reset();
    if (pass !== "initial") {
      d.advance(0.5);
      d.reset();
    }
    const t = d.track();
    const s = d.snapshot();
    const err = Math.max(
      ...s.racers.map((c, i) => {
        const p = t.gridSpot(order[i]!, 8).position;
        return Math.hypot(c.pos[0] - p.x, c.pos[2] - p.z);
      }),
    );
    r.range(`racers in the gridOrder slots, ${pass} (max error m)`, err, 0, 0.15);
  }
};

Object.assign(scenarios, {
  testOvalGridAtRest: { racers: EXT8_BULWARK, run: gridAtRest() },
  pinewoodGridAtRest: { map: PINE, racers: EXT8_BULWARK, run: gridAtRest(0.25) },
  canyonGridAtRest: { map: CANYON, racers: EXT8_BULWARK, run: gridAtRest() },
  testOvalGridSeeded: { racers: EXT8_BULWARK, gridSeed: GRID_SEED, run: gridSeeded() },
  pinewoodGridSeeded: { map: PINE, racers: EXT8_BULWARK, gridSeed: GRID_SEED, run: gridSeeded() },
});

/** Runs all scenarios (or those whose name contains `filter`). Leaves the game reset. */
const matches = (name: string, filter?: string): boolean =>
  !filter || name.toLowerCase().includes(filter.toLowerCase());

/** The sessions the scenarios matching `filter` need (the headless runner makes one session per group). */
export function scenarioGroups(filter?: string): ScenarioGroup[] {
  const groups = new Map<string, ScenarioGroup>();
  for (const [name, sc] of Object.entries(scenarios)) {
    if (!matches(name, filter)) continue;
    const mapId = mapOf(sc);
    const racers = racersOf(sc);
    const gridSeed = gridSeedOf(sc);
    const key = groupKey(mapId, racers, gridSeed);
    if (!groups.has(key)) groups.set(key, { key, mapId, racers, gridSeed });
  }
  return [...groups.values()];
}

/** Runs the scenarios of one group (default: the default-racers group of the map of the session behind `d`,
 *  i.e. what a normal browser race can run). */
export function runScenarios(d: DebugApi, filter?: string, group?: ScenarioGroup): ScenarioResult[] {
  const results: ScenarioResult[] = [];
  const key = group?.key ?? groupKey(d.snapshot().mapId, undefined);
  for (const [name, sc] of Object.entries(scenarios)) {
    if (!matches(name, filter) || groupKey(mapOf(sc), racersOf(sc), gridSeedOf(sc)) !== key) continue;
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
