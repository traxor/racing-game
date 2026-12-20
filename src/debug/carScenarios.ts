// Car class scenarios ("cars: ..." per-class measurements and role checks, "balance: ..." lap matrix). Headless only
// (npm run sim, filter "cars" / "balance"): one RaceSession per class on the test oval for the measurements, one per
// class and map for the laps. Deterministic: fixed ticks, fixed seeds, no wall clock in any number.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import type { MapDefinition } from "../maps/types";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi, DebugSnapshot, RacerSpec } from "../types";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { STOCK_TUNE } from "../vehicle/carTune";
import type { CarTune } from "../vehicle/carTune";
import { itemMetaFor } from "../weapons/loadout";
import { longitudinalModel } from "../ai/SpeedProfile";
import {
  attacksPerLap,
  classAttackCost,
  dominatedPairs,
  expectedUnderFire,
  meanRollShares,
  rankLowToHigh,
  relativeSpread,
} from "./balanceMath";
import type { BalanceMetric, DamageSource } from "./balanceMath";
import { impactDamage } from "../vehicle/Damage";
import { rollWeight } from "../weapons/rollWeights";
import type { ItemId } from "../types";
import type { Check, ScenarioResult } from "./scenarios";

const T = TUNING;
/** The classes before v37: some role statements are about them (the new classes may beat them). */
// v37 eight-class restatement of the balance checks: by role instead of by name. PACE classes must win a lap somewhere,
// HEAVY classes trade pace for toughness (their top-half-under-fire and chip-damage rules below), and the Courier is the
// slowest class on purpose (it pays that back in HP).
export const PACE: readonly CarClassId[] = ["striker", "wasp", "lance", "torque", "interceptor"];
export const HEAVY: readonly CarClassId[] = ["bulwark", "hauler", "courier"];

const ORIGINAL_CLASSES: readonly CarClassId[] = ["striker", "bulwark", "wasp", "lance"];
const DT = T.sim.fixedDt;
const G = Math.abs(T.sim.gravity);
const R = T.track.turnRadius;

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

// ------------------------------------------------------------------ intended class numbers (role checks)
// Each class: [min, max] of the measured value. A tuning edit that breaks a class role leaves its range.
interface Expect {
  accel0100: [number, number]; // s
  skidpad: [number, number]; // steady-state lateral acceleration, m/s^2
  braking: [number, number]; // m, 100 -> 0 km/h
  boosted: [number, number]; // km/h peak over a boost pad run
  offRoad: [number, number]; // km/h top speed with all wheels off the road
  wall80: [number, number]; // HP lost hitting the boundary wall at 80 km/h
  knockUp: [number, number]; // m peak height gain after a direct missile hit (stationary car)
  rollDeg: [number, number]; // deg peak body tilt after a side hit by a Seeker (stationary car; 90 = on its side)
  topSpeed: [number, number]; // km/h, flat top speed (also within +-2 of maxSpeedKmh)
}
const EXPECT: Record<CarClassId, Expect> = {
  striker: {
    accel0100: [2.45, 2.8],
    skidpad: [21.9, 23.9],
    braking: [18.5, 20.7],
    boosted: [243, 255],
    offRoad: [105, 115],
    wall80: [11, 16.5], // crash damage v7: 13.4 (was ~40; TUNING.damage.crash)
    knockUp: [1.0, 2.15], // v22: 1.59 (was 0.76 at 13500 N*s / 0.4 up; the Seeker is now 16500 / 0.48 and the roll lifts a tail)
    rollDeg: [60, 125], // 90: a side hit lays a Striker on its side (v22 TUNING.missile.roll)
    topSpeed: [188, 192],
  },
  bulwark: {
    accel0100: [3.0, 3.35],
    skidpad: [21.0, 22.9],
    braking: [18, 20.4],
    boosted: [229, 241],
    offRoad: [113, 123], // v29: 118 (was 115)
    wall80: [23.5, 32], // 27.7
    knockUp: [0.67, 1.4], // 1.03 (was 0.49)
    rollDeg: [60, 125], // 92: it flips too on a dead side hit, but on far fewer angles than the others (knockRoll probe)
    topSpeed: [178, 182],
  },
  wasp: {
    accel0100: [2.15, 2.4],
    skidpad: [22.2, 24.1],
    braking: [17.3, 19.5],
    boosted: [231, 243],
    offRoad: [130, 140], // v29: 135 (was 125)
    wall80: [24, 33], // 28.5
    knockUp: [1.6, 3.35], // 2.48 (was 1.20)
    rollDeg: [120, 180], // 180: a Wasp goes over on its roof
    topSpeed: [178, 182],
  },
  lance: {
    accel0100: [2.65, 2.95],
    skidpad: [19.1, 21.1],
    braking: [17.7, 19.9],
    boosted: [259, 272],
    offRoad: [90, 100],
    wall80: [29, 39.5], // 34.3
    knockUp: [1.2, 2.55], // 1.89 (was 0.90)
    rollDeg: [60, 130], // 97
    topSpeed: [204, 208],
  },
  hauler: {
    accel0100: [2.92, 3.16],
    skidpad: [21.5, 23.4],
    braking: [18.1, 20.3],
    boosted: [231, 244],
    offRoad: [123, 133],
    wall80: [25.5, 33.5],
    knockUp: [0.6, 1.25],
    rollDeg: [60, 125],
    topSpeed: [182, 186],
  },
  torque: {
    accel0100: [2.05, 2.28],
    skidpad: [19.3, 21.3],
    braking: [22.1, 24.3],
    boosted: [241, 254],
    offRoad: [95, 105],
    wall80: [28.5, 36.5],
    knockUp: [0.9, 1.65],
    rollDeg: [30, 100],
    topSpeed: [190, 194],
  },
  interceptor: {
    accel0100: [2.78, 3.01],
    skidpad: [20.3, 22.3],
    braking: [21.0, 23.2],
    boosted: [251, 263],
    offRoad: [100, 110],
    wall80: [26, 34],
    knockUp: [0.8, 1.55],
    rollDeg: [30, 100],
    topSpeed: [197, 201],
  },
  courier: {
    accel0100: [2.98, 3.21],
    skidpad: [20.5, 22.5],
    braking: [16.9, 19.1],
    boosted: [233, 246],
    offRoad: [107, 117],
    wall80: [26, 34],
    knockUp: [0.62, 1.3],
    rollDeg: [70, 150],
    topSpeed: [184, 190],
  },
};

// ------------------------------------------------------------------ session + driving helpers

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

/** The map for a handling / balance run: a crane that closes a lane (Container Port) is taken out with its phases, because the plain autopilot
 *  cannot choose a lane and would measure how long it waits for the container, not how the class drives. The bots' laps with the cranes are `ai:`. */
function handlingMap(mapId: string): MapDefinition {
  const m = getMap(mapId)!;
  if (!m.events?.some((e) => e.kind === "crane")) return m;
  return { ...m, events: m.events.filter((e) => e.kind !== "crane"), phases: [] };
}

async function makeSession(ctx: Ctx, mapId: string, racers: RacerSpec[]): Promise<RaceSession> {
  return RaceSession.create({
    engine: ctx.engine,
    map: handlingMap(mapId),
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers,
  });
}

/** Per-tick stepping with a callback; returns the last snapshot. Stops early when `each` returns true. */
function ticks(d: DebugApi, seconds: number, each?: (s: DebugSnapshot, t: number) => boolean | void): DebugSnapshot {
  let s = d.snapshot();
  const n = Math.round(seconds / DT);
  for (let i = 1; i <= n; i++) {
    s = d.advance(DT);
    if (each?.(s, i * DT)) break;
  }
  return s;
}

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** Speed hold: throttle / brake towards `kmh`. */
function holdSpeed(speedKmh: number, kmh: number): { throttle: number; brake: number } {
  const err = kmh - speedKmh;
  return err >= 0
    ? { throttle: clamp(err / 8 + 0.15, 0, 1), brake: 0 }
    : { throttle: 0, brake: clamp(-err / 20, 0, 1) };
}

const wrapAngle = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

// ------------------------------------------------------------------ per-class measurements

export interface ClassStats {
  cls: CarClassId;
  restY: number;
  restBounce: number; // m, y range over the last second of the rest settle
  restUpY: number;
  restGrounded: number;
  accel0100: number; // s
  topSpeed: number; // km/h, mean over the last second of a flat run
  skidpad: number; // m/s^2, best steady-state lateral acceleration over a speed sweep
  skidpadKmh: number; // speed at which the best was reached
  driftAngle: number; // deg, peak body slip angle of a full-lock powerslide held 2.5 s from 100 km/h
  braking: number; // m
  boosted: number; // km/h
  offRoad: number; // km/h
  missile: { hpLoss: number; knockUp: number; dv: number; rearPart: number; rollDeg: number };
  wall80: { hpLoss: number; parts: number; speedKmh: number };
}

const OPEN_Z = -200; // open infield, driving +Z

function rest(d: DebugApi): Pick<ClassStats, "restY" | "restBounce" | "restUpY" | "restGrounded"> {
  d.reset();
  d.setInput(null);
  d.advance(2);
  let lo = Infinity;
  let hi = -Infinity;
  const s = ticks(d, 1, (x) => {
    lo = Math.min(lo, x.player.pos[1]);
    hi = Math.max(hi, x.player.pos[1]);
  });
  return { restY: s.player.pos[1], restBounce: hi - lo, restUpY: s.player.upY, restGrounded: s.player.wheelsGrounded };
}

function accel0100(d: DebugApi): number {
  d.reset();
  d.teleport(0, OPEN_Z, 0, 0);
  d.advance(0.5); // settle
  d.setInput({ throttle: 1 });
  let t100 = -1;
  let prev = d.snapshot().player.speedKmh;
  ticks(d, 8, (s, t) => {
    const v = s.player.speedKmh;
    if (v >= 100) {
      t100 = t - DT + (DT * (100 - prev)) / (v - prev);
      return true;
    }
    prev = v;
    return false;
  });
  d.setInput(null);
  return t100;
}

function topSpeed(d: DebugApi, maxKmh: number): number {
  d.reset();
  d.teleport(0, OPEN_Z, 0, (maxKmh * 0.97) / 3.6);
  d.setInput({ throttle: 1 });
  let sum = 0;
  let n = 0;
  ticks(d, 4, (s, t) => {
    if (t > 3) {
      sum += s.player.speedKmh;
      n++;
    }
  });
  d.setInput(null);
  return sum / n;
}

function skidpad(d: DebugApi): { accel: number; kmh: number } {
  let best = { accel: 0, kmh: 0 };
  for (const kmh of [40, 55, 70, 85, 100]) {
    d.reset();
    d.teleport(-30, -20, 0, kmh / 3.6);
    let prevHeading = 0;
    let sumV = 0;
    let turned = 0;
    let n = 0;
    ticks(d, 4.5, (s, t) => {
      const hold = holdSpeed(s.player.speedKmh, kmh);
      d.setInput({ ...hold, steer: 1 });
      if (t > 3) {
        sumV += s.player.speedKmh / 3.6;
        turned += wrapAngle(s.player.heading - prevHeading);
        n++;
      }
      prevHeading = s.player.heading;
    });
    d.setInput(null);
    const accel = Math.abs((sumV / n) * (turned / (n * DT)));
    if (accel > best.accel) best = { accel, kmh };
  }
  return best;
}

/** Peak |slip angle| (deg) of a powerslide: full throttle, full steer and the drift button from 100 km/h on the open infield. */
function driftAngle(d: DebugApi): number {
  d.reset();
  d.teleport(-30, -20, 0, 100 / 3.6);
  d.setInput({ throttle: 1, steer: 1, drift: true });
  let peak = 0;
  ticks(d, 2.5, (s) => {
    peak = Math.max(peak, Math.abs((s.player.slipAngle * 180) / Math.PI));
  });
  d.setInput(null);
  return peak;
}

function braking(d: DebugApi): number {
  d.reset();
  d.teleport(0, OPEN_Z, 0, 100 / 3.6);
  d.advance(0.2);
  const start = d.snapshot().player.pos;
  d.setInput({ brake: 1 });
  let stopped = d.snapshot();
  ticks(d, 8, (s) => {
    stopped = s;
    return s.player.speedKmh < 1;
  });
  d.setInput(null);
  return Math.hypot(stopped.player.pos[0] - start[0], stopped.player.pos[2] - start[2]);
}

function boosted(d: DebugApi, maxKmh: number): number {
  d.reset();
  const pad = d.snapshot().boostPads[0]!;
  const fx = Math.sin(pad.heading);
  const fz = Math.cos(pad.heading);
  d.teleport(pad.pos[0] - fx * 60, pad.pos[2] - fz * 60, pad.heading, (maxKmh * 0.95) / 3.6);
  d.setInput({ throttle: 1 });
  let peak = 0;
  ticks(d, 4, (s) => {
    peak = Math.max(peak, s.player.speedKmh);
  });
  d.setInput(null);
  return peak;
}

function offRoad(d: DebugApi): number {
  d.reset();
  d.teleport(R + T.track.halfWidth + 14, -140, 0, 0);
  d.setInput({ throttle: 1 });
  let peak = 0;
  ticks(d, 11, (s) => {
    peak = Math.max(peak, s.player.speedKmh);
  });
  d.setInput(null);
  return peak;
}

function missileHit(d: DebugApi): ClassStats["missile"] {
  d.reset();
  d.advance(2);
  const y0 = d.snapshot().player.pos[1];
  const h0 = d.snapshot().player.health;
  d.missileHit(0, 180);
  let peakY = y0;
  let peakV = 0;
  ticks(d, 2.5, (s) => {
    peakY = Math.max(peakY, s.player.pos[1]);
    peakV = Math.max(peakV, s.player.speedKmh / 3.6);
  });
  const s = d.snapshot();
  return {
    hpLoss: h0 - s.player.health,
    knockUp: peakY - y0,
    dv: peakV,
    rearPart: s.player.damage.rear ?? 0,
    rollDeg: missileRoll(d),
  };
}

/** Peak body tilt (deg from upright) in the 2.5 s after a Seeker hits the side of a stationary car (the v22 roll impulse). */
function missileRoll(d: DebugApi): number {
  d.reset();
  d.advance(2);
  d.missileHit(0, 90);
  let minUp = 1;
  ticks(d, 2.5, (s) => {
    minUp = Math.min(minUp, s.player.upY);
  });
  return (Math.acos(clamp(minUp, -1, 1)) * 180) / Math.PI;
}

/** The wall face is on the contour now (it was 0.8 m before it): keeps the run-up the class numbers were tuned with. */
const WALL_FACE_SHIFT = 0.8;

function wallHit(d: DebugApi, kmh: number): ClassStats["wall80"] {
  const D = getMap("test-oval")!.boundary.distance;
  const wallX = R + T.track.halfWidth + D;
  d.reset();
  d.teleport(wallX - 45 + WALL_FACE_SHIFT, -80, Math.PI / 2, kmh / 3.6);
  let minHp = d.snapshot().player.health;
  let atImpact = kmh;
  let prevV = kmh;
  const hp0 = minHp;
  ticks(d, 5, (s) => {
    d.setInput({ ...holdSpeed(s.player.speedKmh, kmh), steer: 0 });
    if (s.player.health < minHp) {
      if (minHp === hp0) atImpact = prevV;
      minHp = s.player.health;
    }
    prevV = s.player.speedKmh;
  });
  const s = d.snapshot();
  d.setInput(null);
  const parts = Object.values(s.player.damage).reduce((a, b) => a + b, 0);
  return { hpLoss: hp0 - minHp, parts, speedKmh: atImpact };
}

async function measureClass(ctx: Ctx, cls: CarClassId): Promise<ClassStats> {
  const session = await makeSession(ctx, "test-oval", [{ name: "P", control: "local", carClass: cls }]);
  try {
    const d = session.debug;
    const spec = resolveCarSpec(cls);
    const sk = skidpad(d);
    const stats: ClassStats = {
      cls,
      ...rest(d),
      accel0100: accel0100(d),
      topSpeed: topSpeed(d, spec.maxSpeedKmh),
      skidpad: sk.accel,
      skidpadKmh: sk.kmh,
      driftAngle: driftAngle(d),
      braking: braking(d),
      boosted: boosted(d, spec.maxSpeedKmh),
      offRoad: offRoad(d),
      missile: missileHit(d),
      wall80: wallHit(d, 80),
    };
    d.reset();
    return stats;
  } finally {
    session.dispose();
  }
}

// ------------------------------------------------------------------ upgrades (v37 WP6a): the same measurements on a tuned car

/** The stats a tune moves (no missile / wall: damage is not touched by a tune). `only` limits the work to what a part changes. */
export type TunedStats = Pick<
  ClassStats,
  | "restY"
  | "restBounce"
  | "restUpY"
  | "restGrounded"
  | "accel0100"
  | "topSpeed"
  | "skidpad"
  | "braking"
  | "boosted"
  | "offRoad"
>;
type TunedPart = "tyres" | "engine" | "nitro" | "suspension" | "all";

async function measureTuned(ctx: Ctx, cls: CarClassId, tune: CarTune, part: TunedPart): Promise<Partial<TunedStats>> {
  const session = await makeSession(ctx, "test-oval", [{ name: "P", control: "local", carClass: cls, tune }]);
  try {
    const d = session.debug;
    const spec = resolveCarSpec(cls, null, tune);
    const all = part === "all";
    const out: Partial<TunedStats> = {};
    if (all || part === "suspension") Object.assign(out, rest(d));
    if (all || part === "tyres") out.skidpad = skidpad(d).accel;
    if (all || part === "engine") {
      out.accel0100 = accel0100(d);
      out.topSpeed = topSpeed(d, spec.maxSpeedKmh);
    }
    if (all || part === "nitro") out.boosted = boosted(d, spec.maxSpeedKmh);
    if (all || part === "suspension") out.offRoad = offRoad(d);
    if (all) out.braking = braking(d);
    d.reset();
    return out;
  } finally {
    session.dispose();
  }
}

/** One clean lap per balance map with the limit autopilot on a tuned car (cornering limit = `lateralAccel`). */
async function tunedCleanLaps(
  ctx: Ctx,
  cls: CarClassId,
  tune: CarTune,
  lateralAccel: number,
): Promise<Record<BalanceMap, LapRun>> {
  const spec = resolveCarSpec(cls, null, tune);
  const out = {} as Record<BalanceMap, LapRun>;
  for (const mapId of BALANCE_MAPS) {
    const session = await makeSession(ctx, mapId, [
      {
        name: cls,
        control: "autopilot",
        carClass: cls,
        tune,
        autopilotSpeedKmh: spec.maxSpeedKmh,
        autopilotLateralAccel: lateralAccel,
      },
    ]);
    try {
      out[mapId] = lapRun(session.debug, mapId, "clean");
    } finally {
      session.dispose();
    }
  }
  return out;
}

const ALL_STAGE_3: CarTune = Object.freeze({ tyres: 3, engine: 3, nitro: 3, suspension: 3 });

// ------------------------------------------------------------------ T-bone: bulwark into wasp

export interface TBone {
  bulwarkLoss: number;
  waspLoss: number;
  bulwarkParts: number;
  waspParts: number;
}

async function tbone(ctx: Ctx): Promise<TBone> {
  const session = await makeSession(ctx, "test-oval", [
    { name: "B", control: "external", carClass: "bulwark" },
    { name: "W", control: "external", carClass: "wasp" },
  ]);
  try {
    const d = session.debug;
    d.reset();
    // wasp parked across the open infield, bulwark arriving from its left side at 100 km/h
    d.teleportCar(1, 0, -150, 0, 0);
    d.teleportCar(0, -35, -150, Math.PI / 2, 100 / 3.6);
    d.setRacerInput(0, { throttle: 0, brake: 0, steer: 0 });
    d.setRacerInput(1, { throttle: 0, brake: 0, steer: 0 });
    d.advance(3);
    const s = d.snapshot();
    const [b, w] = [s.racers[0]!, s.racers[1]!];
    const sum = (x: Record<string, number>): number => Object.values(x).reduce((a, c) => a + c, 0);
    return {
      bulwarkLoss: resolveCarSpec("bulwark").damage.maxHealth - b.health,
      waspLoss: resolveCarSpec("wasp").damage.maxHealth - w.health,
      bulwarkParts: sum(b.damage),
      waspParts: sum(w.damage),
    };
  } finally {
    session.dispose();
  }
}

// ------------------------------------------------------------------ balance laps

export const BALANCE_MAPS = [
  "test-oval",
  "pinewood-ridge",
  "sunset-canyon",
  "canal-quarter",
  "skyline-loop",
  "frostline-pass",
  "stockholm",
  "container-port",
  "iron-gorge",
  "thames-reach",
  "meridian-international",
  "five-boroughs",
] as const;
/** rain-test is not in the matrix (its city-test layout spreads the dry classes by 12%): it has its own wet-lap check. */
type BalanceMap = (typeof BALANCE_MAPS)[number] | "rain-test";
/** The mean dry lap (s) of the four classes on the rain-test layout with the limit autopilot (rain and puddles removed). */
const RAIN_DRY_LAP = 46.5;
/** Typical clean lap (s) of the limit autopilot per map (all four classes land within ~1 s of these): the under-fire
 *  hit times are fractions of it, the same race times for every class. */
const REFERENCE_LAP: Record<BalanceMap, number> = {
  "test-oval": 28,
  "pinewood-ridge": 71,
  "sunset-canyon": 72,
  "canal-quarter": 63,
  "skyline-loop": 81,
  "frostline-pass": 83,
  stockholm: 80,
  "container-port": 55.0,
  "iron-gorge": 116.85,
  "thames-reach": 182,
  "meridian-international": 131,
  "five-boroughs": 410,
  "rain-test": 60,
};
/** Maps left out of the cross-map class order (none: under fire is counted per minute, so long laps weigh like short ones). */
const RANK_EXCLUDE: readonly string[] = [];
/** Attacks come at a rate, not a count per lap: a 6 minute lap takes five times the fire of a 75 s one. 3 per minute is
 *  the mean rate of the old "3 hits per lap" over the oval and the first six menu maps (28-83 s laps). */
export const MODEL_HITS_PER_MIN = 3;
/** Seeker hits in the model on a map: MODEL_HITS_PER_MIN over its reference lap. */
export const modelHits = (refLapS: number): number => (MODEL_HITS_PER_MIN * refLapS) / 60;
/** Simulated (informational) fire lap: one direct missile hit (from behind, like a chasing missile) every this many
 *  seconds of race time, the same for every class; a wreck and its respawn count in the lap time. */
export const FIRE_EVERY_S = 60 / MODEL_HITS_PER_MIN;
/** A balance lap is abandoned (time -1) after this multiple of the map's reference lap. */
const LAP_CAP_FACTOR = 4;
/** The limit autopilot's cornering limit is this share of the class's measured skidpad lateral acceleration ... */
export const LIMIT_FACTOR = 0.92;
/** ... but the autopilot follows the line cleanly only up to about this (m/s^2): above ~15 the heavy class leaves the
 *  road and hits things on the hill maps. So one common factor, min(LIMIT_FACTOR, LIMIT_CAP / best skidpad of any class),
 *  scales every class's measured value: the ordering and ratios between classes stay as measured. */
export const LIMIT_CAP = 13.5;
/** The measured wrecks happen at these fractions of the reference lap (one lap each, the cost is the mean). */
const WRECK_AT = [0.2, 0.4, 0.6, 0.8];
/** Weapons v3 sources of damage in the model: how many of an item's projectiles land on a car it attacks (a dart volley: 3 darts,
 *  half land; a hornet swarm: 6 rockets, 60%; a gatling burst: 1.5 s at 20 rounds/s, half of them), the crash speed change (m/s)
 *  of a car running into a barrier (measured in weapons:barrierBlocks: 38 m/s in, about 19 m/s lost in one tick, 55 HP for the Striker) and of one ramming
 *  with the plate, and how many HP a point of part damage is worth (a wheel or the engine at 45 points handles badly, which costs
 *  lap time the way lost HP costs wrecks). */
export const DART_LANDS = 1.5;
export const HORNET_LAND_SHARE = 0.6;
export const GATLING_BURST_S = 1.5;
export const GATLING_HIT_RATE = 0.5;
export const BARRIER_DV = 19;
export const RAM_DV = 14;
export const PART_HP = 0.1;
/** The roster's damaging items (oil, flares and the rear guard hurt nobody directly). */
const DAMAGING_ITEMS: readonly ItemId[] = [
  "missile",
  "darts",
  "hornet",
  "gatling",
  "tailgunner",
  "mine",
  "spikes",
  "barrier",
  "ramplate",
];
/** Positions the roll shares are averaged over (an 8-car field). */
const MODEL_FIELD = 8;

/** The damage sources of the under-fire model, weighted by the roll shares (mean over the field's positions). */
export function damageSources(): DamageSource[] {
  const W = TUNING.weapons;
  const share = meanRollShares(DAMAGING_ITEMS, (id, p) => rollWeight(id as ItemId, p, MODEL_FIELD), MODEL_FIELD);
  const raw = (hp: number, gain: number): { hp: number; partPoints: number } => ({ hp, partPoints: hp * gain });
  const crash = T.damage.parts.hitGain;
  const out: Record<string, { hp: number; partPoints: number }> = {
    missile: raw(T.damage.missileDamage, T.damage.parts.missileGain),
    darts: raw(DART_LANDS * W.darts.hp, W.darts.partGain),
    hornet: raw(W.hornet.count * HORNET_LAND_SHARE * W.hornet.hp, W.hornet.partGain),
    gatling: raw(GATLING_BURST_S * W.gatling.roundsPerS * GATLING_HIT_RATE * W.gatling.hp, W.gatling.partGain),
    tailgunner: raw(W.tailgunner.hp, W.tailgunner.partGain),
    mine: raw(W.mine.hp, W.mine.partGain),
    spikes: { hp: 2 * W.spikes.hpPerWheel, partPoints: 2 * W.spikes.wheelDamage },
    barrier: raw(impactDamage(BARRIER_DV), crash),
    ramplate: raw(W.ram.damageShare * W.ram.damageMul * impactDamage(RAM_DV), crash),
  };
  return DAMAGING_ITEMS.map((id) => ({ id, share: share[id]!, ...out[id]! }));
}
const LAP_STEP = 3 * DT;

interface LapRun {
  time: number; // s, -1 = not finished
  wrecks: number;
  hits: number;
  minUp: number;
}

function lapRun(d: DebugApi, mapId: BalanceMap, mode: "clean" | "fire" | "wreck", wreckFraction = 0.5): LapRun {
  const fire = mode === "fire";
  let wreckPending = mode === "wreck";
  const hitTimes: number[] = [];
  if (fire) for (let t = FIRE_EVERY_S; t < REFERENCE_LAP[mapId]; t += FIRE_EVERY_S) hitTimes.push(t);
  const cap = REFERENCE_LAP[mapId] * LAP_CAP_FACTOR;
  d.reset({ laps: 1 });
  let next = 0;
  let wrecks = 0;
  let wasWrecked = false;
  let minUp = 1;
  let time = -1;
  let s = d.snapshot();
  // The lap time is when the cumulative forward progress along the track (wrap-safe, backwards counts negative, a
  // wreck's respawn at the last gate counts as the distance lost) reaches one lap. Not the lap counter: a hit that
  // spins a car off the road can miss a gate, and an invalid lap would then cost a whole second lap.
  let last = s.progress;
  let cum = 0;
  while (s.raceTime < cap) {
    if (wreckPending && s.raceTime >= wreckFraction * REFERENCE_LAP[mapId]) {
      d.setHealth(0); // a deterministic wreck at a fixed race time
      wreckPending = false;
    }
    if (next < hitTimes.length && s.raceTime >= hitTimes[next]!) {
      d.missileHit(0, 180);
      next++;
    }
    s = d.advance(LAP_STEP);
    if (s.player.wrecked && !wasWrecked) wrecks++;
    wasWrecked = s.player.wrecked;
    minUp = Math.min(minUp, s.player.upY);
    let dp = s.progress - last;
    if (dp < -0.5) dp += 1;
    else if (dp > 0.5) dp -= 1;
    cum += dp;
    last = s.progress;
    if (cum >= 1) {
      time = s.raceTime;
      break;
    }
  }
  return { time, wrecks, hits: next, minUp };
}

export interface ClassLaps {
  clean: Record<BalanceMap, LapRun>;
  /** Informational: simulated 3-hit laps (chaotic, no assertions). */
  fire: Record<BalanceMap, LapRun>;
  /** Clean lap with one deterministic wreck: the extra seconds are this class's wreck cost on that map. */
  wreck: Record<BalanceMap, LapRun[]>;
}

async function balanceClass(ctx: Ctx, cls: CarClassId, lateralAccel: number): Promise<ClassLaps> {
  const spec = resolveCarSpec(cls);
  const out = { clean: {}, fire: {}, wreck: {} } as ClassLaps;
  for (const mapId of BALANCE_MAPS) {
    const session = await makeSession(ctx, mapId, [
      {
        name: cls,
        control: "autopilot",
        carClass: cls,
        autopilotSpeedKmh: spec.maxSpeedKmh,
        autopilotLateralAccel: lateralAccel,
      },
    ]);
    try {
      out.clean[mapId] = lapRun(session.debug, mapId, "clean");
      out.fire[mapId] = lapRun(session.debug, mapId, "fire");
      out.wreck[mapId] = WRECK_AT.map((fr) => lapRun(session.debug, mapId, "wreck", fr));
    } finally {
      session.dispose();
    }
  }
  return out;
}

export const BALANCE_METRICS: readonly BalanceMetric[] = [
  ...BALANCE_MAPS.map((m) => ({ key: `clean ${m}`, lowerIsBetter: true })),
  ...BALANCE_MAPS.map((m) => ({ key: `under fire ${m}`, lowerIsBetter: true })),
  { key: "effective HP", lowerIsBetter: false },
  { key: "off-road top speed", lowerIsBetter: false },
  { key: "0-100", lowerIsBetter: true },
];

// ------------------------------------------------------------------ the scenario set

const f = (x: number, n = 2): string => x.toFixed(n);

interface UnderFireModel {
  meanHit: number;
  maxHit: number;
  /** Weapons v3 mix: HP-equivalent of one landing attack on this class (armour and part resistance applied), and attacks per lap per map. */
  attackCost: number;
  attacks: Record<BalanceMap, number>;
  wreckCost: Record<BalanceMap, number>;
  expected: Record<BalanceMap, number>;
}

function formatTable(
  stats: Record<CarClassId, ClassStats>,
  laps: Record<CarClassId, ClassLaps> | null,
  model?: Record<CarClassId, UnderFireModel>,
): string[] {
  const lines: string[] = [];
  const cols = [...CAR_CLASSES];
  const row = (label: string, cell: (c: CarClassId) => string): void => {
    lines.push(`    ${label.padEnd(30)}${cols.map((c) => cell(c).padStart(11)).join("")}`);
  };
  lines.push(`    ${"".padEnd(30)}${cols.map((c) => c.padStart(11)).join("")}`);
  row("0-100 km/h (s)", (c) => f(stats[c].accel0100));
  row("flat top speed (km/h)", (c) => f(stats[c].topSpeed, 1));
  row("skidpad lateral (m/s^2)", (c) => f(stats[c].skidpad));
  row("skidpad lateral (g @ 14)", (c) => f(stats[c].skidpad / G));
  row("skidpad best speed (km/h)", (c) => String(stats[c].skidpadKmh));
  row("powerslide peak angle (deg)", (c) => f(stats[c].driftAngle, 1));
  row("100-0 braking (m)", (c) => f(stats[c].braking, 1));
  row("boosted peak (km/h)", (c) => f(stats[c].boosted, 1));
  row("off-road top speed (km/h)", (c) => f(stats[c].offRoad, 1));
  row("missile HP loss", (c) => f(stats[c].missile.hpLoss));
  row("missile knock-up (m)", (c) => f(stats[c].missile.knockUp));
  row("missile peak speed (m/s)", (c) => f(stats[c].missile.dv));
  row("missile roll (deg)", (c) => f(stats[c].missile.rollDeg, 0));
  row("wall 80 km/h HP loss", (c) => f(stats[c].wall80.hpLoss));
  row("wall 80 km/h parts sum", (c) => f(stats[c].wall80.parts, 1));
  row("effective HP", (c) => f(effectiveHp(c), 1));
  row("missiles to wreck", (c) => String(missilesToWreck(c)));
  if (laps) {
    for (const m of BALANCE_MAPS) row(`clean lap ${m}`, (c) => f(laps[c].clean[m].time));
    if (model) {
      row("HP lost per hit, mean (80-160 km/h)", (c) => f(model[c].meanHit));
      row("HP lost per hit, max", (c) => f(model[c].maxHit));
      row(`expected wrecks per minute (${MODEL_HITS_PER_MIN} hits)`, (c) =>
        f((MODEL_HITS_PER_MIN * model[c].meanHit) / resolveCarSpec(c).damage.maxHealth),
      );
      for (const m of BALANCE_MAPS) row(`wreck cost ${m} (s)`, (c) => f(model[c].wreckCost[m]));
      for (const m of BALANCE_MAPS) row(`under fire (model) ${m}`, (c) => f(model[c].expected[m]));
    }
    for (const m of BALANCE_MAPS)
      row(
        `simulated fire, a hit every ${f(FIRE_EVERY_S, 0)} s, ${m} (info)`,
        (c) => `${f(laps[c].fire[m].time)}${laps[c].fire[m].wrecks ? "*" : ""}`,
      );
    lines.push("    (simulated laps are informational and chaotic: * = wrecked at least once; no assertions)");
  }
  return lines;
}

const effectiveHp = (c: CarClassId): number => {
  const d = resolveCarSpec(c).damage;
  return d.maxHealth / d.armor;
};
const missilesToWreck = (c: CarClassId): number => {
  const d = resolveCarSpec(c).damage;
  return Math.ceil(d.maxHealth / (T.damage.missileDamage * d.armor) - 1e-9);
};

// ------------------------------------------------------------------ one hit survives (tumble damage cap)

/** HP lost by one direct missile hit on a full-health car driving straight at `kmh` (hit from `angleDeg`), and whether it wrecked. */
async function hitSurvival(ctx: Ctx, cls: CarClassId): Promise<{ label: string; loss: number; wrecked: boolean }[]> {
  const session = await makeSession(ctx, "test-oval", [{ name: "P", control: "local", carClass: cls }]);
  const out: { label: string; loss: number; wrecked: boolean }[] = [];
  try {
    const d = session.debug;
    for (const kmh of [80, 120, 160]) {
      for (const angle of [180, 135, 225, 90, 270]) {
        d.reset();
        d.teleport(0, -265, 0, kmh / 3.6);
        d.advance(0.3);
        const hp0 = d.snapshot().player.health;
        d.missileHit(0, angle);
        let wrecked = false;
        let minHp = hp0;
        ticks(d, 6, (s) => {
          // the driver straightens the car (a blast can swing it 60 degrees; driving on blind would run it into the boundary)
          d.setInput({
            ...holdSpeed(s.player.speedKmh, kmh),
            steer: Math.max(-1, Math.min(1, -s.player.heading * 1.5)),
          });
          wrecked ||= s.player.wrecked;
          minHp = Math.min(minHp, s.player.health);
        });
        d.setInput(null);
        out.push({ label: `${kmh} km/h from ${angle} deg`, loss: hp0 - minHp, wrecked });
      }
    }
    d.reset();
  } finally {
    session.dispose();
  }
  return out;
}

export const CAR_SCENARIO_NAMES = [
  "cars: one missile hit never wrecks",
  ...CAR_CLASSES.map((c) => `cars: ${c} stats`),
  "cars: missile hit across classes",
  "cars: bulwark T-bone wasp",
  "cars: class roles",
  "cars: v37 class roles",
  ...CAR_CLASSES.map((c) => `cars: ${c} upgrade stages`),
  "balance: clean laps",
  "balance: rain lap",
  "balance: under fire (expected cost)",
  "balance: no dominance",
  "balance: all stage 3",
];

/** Runs the cars:/balance: scenarios whose names match `filter` (nothing when none match). */
export async function runCarScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const wanted = CAR_SCENARIO_NAMES.filter(want);
  if (wanted.length === 0) return [];
  const needBalance = wanted.some((n) => n.startsWith("balance:"));
  const results: ScenarioResult[] = [];
  const emit = (name: string, rec: Rec, error?: string): void => {
    if (want(name)) results.push({ name, ok: !error && rec.checks.every((c) => c.ok), checks: rec.checks, error });
  };
  const guard = async (name: string, fn: (rec: Rec) => void | Promise<void>): Promise<void> => {
    const rec = new Rec();
    let error: string | undefined;
    try {
      await fn(rec);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    emit(name, rec, error);
  };

  const stats = {} as Record<CarClassId, ClassStats>;
  for (const c of CAR_CLASSES) stats[c] = await measureClass(ctx, c);
  const tb = await tbone(ctx);
  const survival = {} as Record<CarClassId, Awaited<ReturnType<typeof hitSurvival>>>;
  for (const c of CAR_CLASSES) survival[c] = await hitSurvival(ctx, c);

  for (const c of CAR_CLASSES) {
    await guard(`cars: ${c} stats`, (r) => {
      const s = stats[c];
      const spec = resolveCarSpec(c);
      const e = EXPECT[c];
      r.range("rest: ride height y (m)", s.restY, 0.25, 1.2);
      r.range("rest: y range over 1 s (no bouncing, m)", s.restBounce, 0, 0.004);
      r.range("rest: upY", s.restUpY, 0.995, 1);
      r.range("rest: wheels grounded", s.restGrounded, 4, 4);
      r.range("0-100 km/h (s)", s.accel0100, ...e.accel0100);
      r.range("flat top speed vs maxSpeedKmh (km/h)", s.topSpeed - spec.maxSpeedKmh, -2, 2);
      r.range("flat top speed role range (km/h)", s.topSpeed, ...e.topSpeed);
      r.range("skidpad lateral acceleration (m/s^2)", s.skidpad, ...e.skidpad);
      r.range("100-0 km/h braking distance (m)", s.braking, ...e.braking);
      // the AI's data and model (src/ai) against this fresh measurement
      r.range("ai: TUNING.ai.classGrip vs measured skidpad (ratio)", T.ai.classGrip[c] / s.skidpad, 0.97, 1.03);
      const model = longitudinalModel(spec);
      let t = 0;
      let v = 0;
      while (v < 100 / 3.6 && t < 30) {
        v += model.accel(v, 0) * 0.001;
        t += 0.001;
      }
      r.range("ai: longitudinal model 0-100 km/h vs measured (ratio)", t / s.accel0100, 0.9, 1.1);
      let dist = 0;
      v = 100 / 3.6;
      while (v > 1 / 3.6) {
        dist += v * 0.001;
        v -= model.brake(v, 0) * 0.001;
      }
      r.range("ai: longitudinal model 100-0 km/h braking distance vs measured (ratio)", dist / s.braking, 0.9, 1.1);
      r.range("boosted peak (km/h)", s.boosted, ...e.boosted);
      r.range("boosted peak above flat top speed (km/h)", s.boosted - spec.maxSpeedKmh, 12, 90);
      r.range("off-road top speed (km/h)", s.offRoad, ...e.offRoad);
      r.range(
        "missile HP loss = missileDamage x armor",
        s.missile.hpLoss - T.damage.missileDamage * spec.damage.armor,
        -0.01,
        0.01,
      );
      r.range("missile knock-up height (m)", s.missile.knockUp, ...e.knockUp);
      r.range("missile roll after a side hit (deg)", s.missile.rollDeg, ...e.rollDeg);
      r.range("wall hit: speed at impact (km/h)", s.wall80.speedKmh, 70, 90);
      r.range("wall hit 80 km/h: HP lost (hit + parts reach the pool)", s.wall80.hpLoss, ...e.wall80);
      r.range("wall hit 80 km/h: some part damage", s.wall80.parts, 1, 600);
    });
  }

  await guard("cars: one missile hit never wrecks", (r) => {
    for (const c of CAR_CLASSES) {
      const armor = resolveCarSpec(c).damage.armor;
      for (const h of survival[c]) {
        r.ok(`${c} ${h.label}: not wrecked`, !h.wrecked, String(h.wrecked), "false");
        // v22: the hit, plus at most the roof landing and one knock-crash window (crash budget x crashFactor), x armor:
        // the throw hurts, but a healthy car always survives one Seeker (~45..76 HP for a Striker)
        const K = T.damage.knock;
        const maxLoss = (T.damage.missileDamage + K.roofHp + T.damage.crash.maxHp * K.crashFactor) * armor;
        r.range(`${c} ${h.label}: HP lost`, h.loss, (T.damage.missileDamage - 0.01) * armor, maxLoss);
      }
    }
  });

  await guard("cars: missile hit across classes", (r) => {
    const m = (c: CarClassId): ClassStats["missile"] => stats[c].missile;
    r.range("lighter flies further: wasp >= striker (m)", m("wasp").knockUp - m("striker").knockUp, 0.01, 99);
    r.range("lighter flies further: striker >= bulwark (m)", m("striker").knockUp - m("bulwark").knockUp, 0.01, 99);
    r.range("heavy flies least: lance >= bulwark (m)", m("lance").knockUp - m("bulwark").knockUp, 0.01, 99);
    r.range("lighter rolls further: wasp >= striker (deg)", m("wasp").rollDeg - m("striker").rollDeg, 0.01, 999);
    r.range("heavy rolls least: bulwark <= lance (deg)", m("lance").rollDeg - m("bulwark").rollDeg, 0, 999);
    r.range("wasp launch speed > bulwark's (m/s)", m("wasp").dv - m("bulwark").dv, 0.3, 99);
    r.range("wasp armor: HP loss below striker's", m("striker").hpLoss - m("wasp").hpLoss, 3, 99);
    r.range("lance takes more than striker", m("lance").hpLoss - m("striker").hpLoss, 1, 99);
    r.range("missiles to wreck: bulwark >= 3", missilesToWreck("bulwark"), 3, 99);
    r.range("missiles to wreck: lance no more than striker", missilesToWreck("lance"), 1, missilesToWreck("striker"));
  });

  await guard("cars: bulwark T-bone wasp", (r) => {
    r.range("bulwark takes some damage (HP)", tb.bulwarkLoss, 0.5, 99);
    // crash damage v7: a 100 km/h T-bone is now a light hit, close to the damage threshold for the heavy car (2.3 HP vs
    // the wasp's 11), so the ratio is wider than it was (2.5 when both took big hits); the wasp still pays more
    r.range("wasp HP loss <= 6 x bulwark's", tb.waspLoss / Math.max(tb.bulwarkLoss, 1e-9), 0, 6);
    r.range("wasp loses more than the bulwark", tb.waspLoss - tb.bulwarkLoss, 0, 85);
    r.range("wasp takes a real hit (HP)", tb.waspLoss, 3, 85);
    r.range("bulwark part damage", tb.bulwarkParts, 0.1, 999);
    r.range("wasp part damage", tb.waspParts, 0.1, 999);
  });

  await guard("cars: class roles", (r) => {
    const by = (k: (s: ClassStats) => number): Record<string, number> =>
      Object.fromEntries(CAR_CLASSES.map((c) => [c, k(stats[c])]));
    const top = by((s) => s.topSpeed);
    const grip = by((s) => s.skidpad);
    const acc = by((s) => s.accel0100);
    const off = by((s) => s.offRoad);
    const boost = by((s) => s.boosted);
    const first = (v: Record<string, number>, hi: boolean): string =>
      rankLowToHigh(v)[hi ? CAR_CLASSES.length - 1 : 0]!;
    r.ok("lance: highest flat top speed", first(top, true) === "lance", first(top, true), "lance");
    r.ok("lance: highest boosted speed", first(boost, true) === "lance", first(boost, true), "lance");
    r.ok("wasp: best skidpad grip", first(grip, true) === "wasp", first(grip, true), "wasp");
    r.ok("torque: best 0-100 of all eight", first(acc, false) === "torque", first(acc, false), "torque");
    r.ok(
      "wasp: best 0-100 of the four original classes",
      ORIGINAL_CLASSES.every((c) => acc.wasp! <= acc[c]!),
      ORIGINAL_CLASSES.map((c) => `${c} ${acc[c]!.toFixed(2)}`).join(", "),
      "wasp lowest",
    );
    r.ok("wasp: best off-road top speed", first(off, true) === "wasp", first(off, true), "wasp");
    const wall = by((s) => s.wall80.hpLoss);
    r.ok(
      "bulwark: least HP lost in the wall hit among the new classes",
      wall.bulwark! < wall.wasp! && wall.bulwark! < wall.lance!,
      String(wall.bulwark),
      "below wasp and lance",
    );
    r.ok(
      "bulwark: skidpad at least 3% below striker's",
      grip.bulwark! <= grip.striker! * 0.97,
      `${grip.bulwark} vs ${grip.striker}`,
      "<= 0.97 x striker",
    );
    r.ok(
      "bulwark: most effective HP of the four original classes",
      ORIGINAL_CLASSES.every((c) => effectiveHp("bulwark") >= effectiveHp(c)),
      "",
      "bulwark max of the originals",
    );
    r.ok("lance: least off-road speed", first(off, false) === "lance", first(off, false), "lance");
    r.ok(
      "lance and wasp: the two lowest effective HP",
      effectiveHp("lance") < effectiveHp("striker") &&
        effectiveHp("wasp") < effectiveHp("striker") &&
        effectiveHp("lance") < effectiveHp("bulwark") &&
        effectiveHp("wasp") < effectiveHp("bulwark"),
      `${effectiveHp("lance").toFixed(1)} / ${effectiveHp("wasp").toFixed(1)}`,
      "below striker and bulwark",
    );
  });

  // v37 roles (docs/PLAN-v37-cars-and-customization.md)
  await guard("cars: v37 class roles", (r) => {
    const all = CAR_CLASSES;
    const rank = (k: (c: CarClassId) => number, hi: boolean): CarClassId[] =>
      [...all].sort((a, b) => (hi ? k(b) - k(a) : k(a) - k(b)));
    const str = (k: (c: CarClassId) => number): string => all.map((c) => `${c} ${k(c).toFixed(2)}`).join(", ");
    const st = (c: CarClassId): ClassStats => stats[c];
    // hauler: the best off-road of the heavy cars, tougher than the Striker, 0-100 about 3.0 s
    r.range("hauler: off-road top speed above bulwark's (km/h)", st("hauler").offRoad - st("bulwark").offRoad, 1, 99);
    r.range("hauler: off-road top speed below wasp's (km/h)", st("wasp").offRoad - st("hauler").offRoad, 1, 99);
    r.range("hauler: effective HP above striker's", effectiveHp("hauler") - effectiveHp("striker"), 1, 999);
    r.range("hauler: 0-100 km/h about 3.0 s", st("hauler").accel0100, 2.85, 3.15);
    // torque: the strongest launch, weak grip, the biggest powerslide
    r.ok(
      "torque: fastest 0-100 of all eight",
      rank((c) => st(c).accel0100, false)[0] === "torque",
      str((c) => st(c).accel0100),
      "torque lowest",
    );
    r.ok(
      "torque: skidpad among the two lowest",
      rank((c) => st(c).skidpad, false)
        .slice(0, 2)
        .includes("torque"),
      str((c) => st(c).skidpad),
      "torque in the two lowest",
    );
    r.ok(
      "torque: the largest powerslide angle",
      rank((c) => st(c).driftAngle, true)[0] === "torque",
      str((c) => st(c).driftAngle),
      "torque highest",
    );
    // interceptor: second-highest top speed, never the worst of a stat
    r.ok(
      "interceptor: second-highest flat top speed",
      rank((c) => st(c).topSpeed, true)[1] === "interceptor",
      str((c) => st(c).topSpeed),
      "interceptor second",
    );
    const worstOf: Array<[string, (c: CarClassId) => number, boolean]> = [
      ["0-100", (c) => st(c).accel0100, true],
      ["flat top speed", (c) => st(c).topSpeed, false],
      ["skidpad", (c) => st(c).skidpad, false],
      ["braking distance", (c) => st(c).braking, true],
      ["boosted peak", (c) => st(c).boosted, false],
      ["off-road top speed", (c) => st(c).offRoad, false],
      ["wall hit HP loss", (c) => st(c).wall80.hpLoss, true],
      ["effective HP", effectiveHp, false],
    ];
    for (const [name, k, higherIsWorse] of worstOf)
      r.ok(`interceptor: not the worst ${name}`, rank(k, higherIsWorse)[0] !== "interceptor", str(k), "not the worst");
    // courier: the biggest pool, slow, tall (rolls)
    r.ok(
      "courier: highest effective HP of all eight",
      rank(effectiveHp, true)[0] === "courier",
      str(effectiveHp),
      "courier highest",
    );
    r.ok(
      "courier: slowest or second-slowest 0-100",
      rank((c) => st(c).accel0100, true)
        .slice(0, 2)
        .includes("courier"),
      str((c) => st(c).accel0100),
      "courier in the two slowest",
    );
    r.range(
      "courier: rolls further than bulwark after a side hit (deg)",
      st("courier").missile.rollDeg - st("bulwark").missile.rollDeg,
      5,
      999,
    );
  });

  // v37 WP6a: each part at stage 3 moves what it says on every class and nothing it should not; all four together never make a
  // car worse at anything. Measured on the test oval like the class stats above.
  const tunedAll = {} as Record<CarClassId, Partial<TunedStats>>;
  const stage3Stats = async (c: CarClassId): Promise<void> => {
    tunedAll[c] ??= await measureTuned(ctx, c, ALL_STAGE_3, "all");
  };
  {
    const stage3 = (p: "tyres" | "engine" | "nitro" | "suspension"): CarTune => ({ ...STOCK_TUNE, [p]: 3 });
    for (const c of CAR_CLASSES) {
      if (!want(`cars: ${c} upgrade stages`)) continue;
      await stage3Stats(c);
      const tyres = await measureTuned(ctx, c, stage3("tyres"), "tyres");
      const engine = await measureTuned(ctx, c, stage3("engine"), "engine");
      const nitro = await measureTuned(ctx, c, stage3("nitro"), "nitro");
      const susp = await measureTuned(ctx, c, stage3("suspension"), "suspension");
      await guard(`cars: ${c} upgrade stages`, (r) => {
        const s = stats[c];
        const all = tunedAll[c] as TunedStats;
        const sp0 = resolveCarSpec(c);
        // tyres: more lateral grip, nothing else
        r.range(`${c} tyres 3: skidpad ratio to stock`, tyres.skidpad! / s.skidpad, 1.015, 1.06);
        // engine: quicker off the line and a higher top speed (the spec says +2.5 %)
        r.range(`${c} engine 3: 0-100 ratio to stock`, engine.accel0100! / s.accel0100, 0.9, 0.985);
        r.range(`${c} engine 3: top speed ratio to stock`, engine.topSpeed! / s.topSpeed, 1.015, 1.035);
        // nitro: the cap stays, the boost does not get weaker; the fuel is +33 % (through the perk)
        r.range(`${c} nitro 3: boosted peak ratio to stock`, nitro.boosted! / s.boosted, 0.995, 1.03);
        r.range(
          `${c} nitro 3: boost fuel ratio to stock`,
          itemMetaFor("boost", resolveCarSpec(c, null, stage3("nitro")).perk).maxCharges /
            itemMetaFor("boost", sp0.perk).maxCharges,
          1.3,
          1.36,
        );
        // suspension: still settles to rest, same ride height, off-road a little quicker
        r.range(`${c} suspension 3: rest y range over 1 s (m)`, susp.restBounce!, 0, 0.004);
        r.range(`${c} suspension 3: ride height change (m)`, Math.abs(susp.restY! - s.restY), 0, 0.03);
        r.range(`${c} suspension 3: upY at rest`, susp.restUpY!, 0.995, 1);
        r.range(`${c} suspension 3: wheels grounded`, susp.restGrounded!, 4, 4);
        r.range(`${c} suspension 3: off-road top speed ratio to stock`, susp.offRoad! / s.offRoad, 0.995, 1.05);
        // all four: never worse than stock anywhere, and sane
        r.range(`${c} all 3: 0-100 ratio to stock`, all.accel0100 / s.accel0100, 0.88, 0.99);
        r.range(`${c} all 3: top speed ratio to stock`, all.topSpeed / s.topSpeed, 1.015, 1.035);
        r.range(`${c} all 3: skidpad ratio to stock`, all.skidpad / s.skidpad, 1.0, 1.06);
        r.range(`${c} all 3: braking distance ratio to stock`, all.braking / s.braking, 0.85, 1.03);
        r.range(`${c} all 3: boosted peak ratio to stock`, all.boosted / s.boosted, 0.995, 1.06);
        r.range(`${c} all 3: rest y range over 1 s (m)`, all.restBounce, 0, 0.004);
      });
    }
  }

  if (!needBalance) {
    if (verbose) for (const l of formatTable(stats, null)) console.log(l);
    return results;
  }

  // The limit autopilot: top speed = the class's maxSpeedKmh, cornering limit = LIMIT_FACTOR x its measured skidpad
  // lateral acceleration (skidpad() above, on the open infield), so a class corners as fast as it can grip.
  const laps = {} as Record<CarClassId, ClassLaps>;
  const factor = Math.min(LIMIT_FACTOR, LIMIT_CAP / Math.max(...CAR_CLASSES.map((c) => stats[c].skidpad)));
  for (const c of CAR_CLASSES) laps[c] = await balanceClass(ctx, c, stats[c].skidpad * factor);

  const cleanOf = (m: BalanceMap): Record<string, number> =>
    Object.fromEntries(CAR_CLASSES.map((c) => [c, laps[c].clean[m].time]));
  // Wreck cost per map: the mean extra lap time of a wreck over all classes and wreck times. It is a property of the
  // map (gate spacing, how fast the respawn point can be left again): per class it is dominated by how far the car
  // happened to be from its last gate, which would be noise, not class balance.
  const meanWreckCost = {} as Record<BalanceMap, number>;
  for (const m of BALANCE_MAPS) {
    let sum = 0;
    for (const c of CAR_CLASSES) {
      for (const w of laps[c].wreck[m]) sum += w.time - laps[c].clean[m].time;
    }
    meanWreckCost[m] = sum / (CAR_CLASSES.length * WRECK_AT.length);
  }
  const model = {} as Record<CarClassId, UnderFireModel>;
  const sources = damageSources();
  const seekerSource = sources.find((x) => x.id === "missile")!;
  // attacks per lap on each map: the same rate per minute everywhere (modelHits), so a long lap takes more fire
  const attacksOn = {} as Record<BalanceMap, number>;
  for (const m of BALANCE_MAPS)
    attacksOn[m] = attacksPerLap(
      sources,
      seekerSource.hp + seekerSource.partPoints * PART_HP,
      modelHits(REFERENCE_LAP[m]),
      PART_HP,
    );
  for (const c of CAR_CLASSES) {
    const losses = survival[c].map((h) => h.loss);
    const meanHit = losses.reduce((a, b) => a + b, 0) / losses.length;
    const wreckCost = {} as Record<BalanceMap, number>;
    const expected = {} as Record<BalanceMap, number>;
    // the Seeker's HP term is the measured one (the hit matrix); every other source is computed from its tuning
    const dmg = resolveCarSpec(c).damage;
    const attackCost = classAttackCost(sources, dmg.armor, dmg.partResist, PART_HP, { missile: meanHit });
    for (const m of BALANCE_MAPS) {
      wreckCost[m] = meanWreckCost[m];
      expected[m] = expectedUnderFire(laps[c].clean[m].time, attacksOn[m], attackCost, dmg.maxHealth, wreckCost[m]);
    }
    model[c] = { meanHit, maxHit: Math.max(...losses), attackCost, attacks: attacksOn, wreckCost, expected };
  }
  const fireOf = (m: BalanceMap): Record<string, number> =>
    Object.fromEntries(CAR_CLASSES.map((c) => [c, model[c].expected[m]]));
  /** Mean over the maps of lap / fastest lap of that map: one number per class. */
  const meanRelative = (of: (m: BalanceMap) => Record<string, number>): Record<string, number> => {
    const out: Record<string, number> = Object.fromEntries(CAR_CLASSES.map((c) => [c, 0]));
    for (const m of BALANCE_MAPS) {
      if (RANK_EXCLUDE.includes(m)) continue;
      const t = of(m);
      const best = Math.min(...Object.values(t));
      for (const c of CAR_CLASSES) out[c]! += t[c]! / best / (BALANCE_MAPS.length - RANK_EXCLUDE.length);
    }
    return out;
  };
  const cleanMean = meanRelative(cleanOf);
  const cleanOrder = rankLowToHigh(cleanMean);
  const fireOrder = rankLowToHigh(meanRelative(fireOf));

  // v31 WP5: a lap of rain-test (steady rain, two puddles) per class with the limit autopilot: finished, upright, no wreck,
  // slower than dry by a clear but not crippling margin, and no class collapses relative to the others
  await guard("balance: rain lap", async (r) => {
    const wetLaps = {} as Record<CarClassId, LapRun>;
    for (const c of CAR_CLASSES) {
      const session = await makeSession(ctx, "rain-test", [
        {
          name: c,
          control: "autopilot",
          carClass: c,
          autopilotSpeedKmh: resolveCarSpec(c).maxSpeedKmh,
          autopilotLateralAccel: stats[c].skidpad * factor,
        },
      ]);
      try {
        wetLaps[c] = lapRun(session.debug, "rain-test", "clean");
      } finally {
        session.dispose();
      }
    }
    const times = CAR_CLASSES.map((c) => wetLaps[c].time);
    for (const c of CAR_CLASSES) {
      const L = wetLaps[c];
      r.range(`${c} rain-test: lap finished, never flipped (min upY)`, L.time > 0 ? L.minUp : -1, 0.5, 1);
      r.range(`${c} rain-test: no wreck on a clean lap`, L.wrecks, 0, 0);
      r.range(`${c} rain-test: wet lap / dry reference`, L.time / RAIN_DRY_LAP, 1.03, 1.3);
    }
    r.range("rain-test: wet lap spread (fraction, <= 12%)", relativeSpread(times), 0, 0.12);
    if (verbose)
      console.log(`  rain-test wet laps: ${CAR_CLASSES.map((c, i) => `${c} ${times[i]!.toFixed(2)}`).join(", ")}`);
  });

  await guard("balance: clean laps", (r) => {
    const ranks: Record<string, number[]> = Object.fromEntries(CAR_CLASSES.map((c) => [c, []]));
    for (const c of CAR_CLASSES) {
      for (const m of BALANCE_MAPS) {
        const L = laps[c].clean[m];
        r.range(`${c} ${m}: lap finished, never flipped (min upY)`, L.time > 0 ? L.minUp : -1, 0.5, 1);
        r.range(`${c} ${m}: no wreck on a clean lap`, L.wrecks, 0, 0);
      }
    }
    for (const m of BALANCE_MAPS) {
      const clean = cleanOf(m);
      r.range(`clean-lap spread on ${m} (fraction, <= 5%)`, relativeSpread(Object.values(clean)), 0, 0.05);
      rankLowToHigh(clean).forEach((c, i) => ranks[c]!.push(i));
    }
    for (const c of CAR_CLASSES) {
      const shown = ranks[c]!.map((i) => i + 1).join(",");
      // The HEAVY classes are exempt from the "fastest or second somewhere" rule: Striker beats Bulwark on 0-100, top
      // speed and grip, so a heavy class cannot be better than third on a limit-autopilot lap. They must still stay
      // inside the spread. The Courier is slowest on purpose, so it is the one class allowed to be last everywhere.
      if (PACE.includes(c))
        r.ok(
          `${c}: fastest or second on at least one map`,
          ranks[c]!.some((i) => i <= 1),
          shown,
          "a 1 or 2",
        );
      if (c !== "courier")
        r.ok(
          `${c}: not last on all maps`,
          !ranks[c]!.every((i) => i === CAR_CLASSES.length - 1),
          shown,
          "not last everywhere",
        );
    }
    // Courier and Bulwark sit within ~0.1% of each other on the mean relative lap, which flips between runs; the role is
    // "the Courier is (one of) the slowest": one of the last two, and no more than 0.25% quicker than the slowest class.
    const slowestMean = cleanMean[cleanOrder[cleanOrder.length - 1]!]!;
    r.ok(
      "courier: slowest clean on average (mean relative lap; last two, within 0.25% of the slowest)",
      cleanOrder.indexOf("courier") >= cleanOrder.length - 2 && cleanMean.courier! >= slowestMean - 0.0025,
      `${cleanOrder.join(" < ")} (courier ${f(cleanMean.courier!, 4)}, slowest ${f(slowestMean, 4)})`,
      "courier last or within 0.0025",
    );
    if (verbose) {
      console.log("  class stats and balance table:");
      for (const l of formatTable(stats, laps, model)) console.log(l);
      console.log(`  clean order (mean relative lap): ${cleanOrder.join(" < ")}`);
      console.log(`  under-fire order (model, mean relative time): ${fireOrder.join(" < ")}`);
      console.log(
        `  limit autopilot: target = maxSpeedKmh, lateralAccel = ${f(factor, 3)} x skidpad (min(${LIMIT_FACTOR}, ${LIMIT_CAP} / best skidpad)): ` +
          CAR_CLASSES.map((c) => `${c} ${f(stats[c].skidpad * factor)}`).join(", ") +
          ` m/s^2 (default ${T.autopilot.lateralAccel})`,
      );
    }
  });

  // Under fire is an expected-cost model (expectedUnderFire in balanceMath.ts), not a simulated lap: the hit matrix
  // gives HP lost per hit (mean of 80/120/160 km/h x 5 angles), effective HP gives the wrecks expected from
  // MODEL_HITS_PER_MIN hits per minute of the map's reference lap, and each wreck costs what a deterministic wreck costs that class on that map.
  await guard("balance: under fire (expected cost)", (r) => {
    for (const c of CAR_CLASSES) {
      for (const m of BALANCE_MAPS) {
        r.range(`${c} ${m}: wreck costs a measurable time (s)`, model[c].wreckCost[m], T.damage.wreckSeconds * 0.9, 60);
      }
    }
    for (const m of BALANCE_MAPS)
      r.range(`under-fire spread on ${m} (model, fraction, <= 6%)`, relativeSpread(Object.values(fireOf(m))), 0, 0.06);
    // The heavy classes as a group sit in the top half under fire, and none falls to the light end (wasp, lance).
    const heavyRanks = HEAVY.map((c) => fireOrder.indexOf(c));
    r.ok(
      "heavy classes in the top half under fire (model, mean relative time: mean rank <= 3, each in the first five)",
      heavyRanks.every((i) => i <= 4) && heavyRanks.reduce((a, b) => a + b, 0) / heavyRanks.length <= 3,
      fireOrder.join(" < "),
      "bulwark, hauler, courier: mean rank in the first four of eight, each in the first five",
    );
    r.ok(
      "lance in the bottom two of eight",
      fireOrder.indexOf("lance") >= CAR_CLASSES.length - 2,
      fireOrder.join(" < "),
      "lance seventh or eighth",
    );

    // weapons v3: the damage mix by roll share. One attack of each source costs a class HP-equivalents (armour on the HP,
    // partResist on the part damage), as a fraction of its pool.
    r.range(
      "the sources' shares sum to 1",
      sources.reduce((a, x) => a + x.share, 0),
      0.999,
      1.001,
    );
    const frac = (id: string, c: CarClassId): number => {
      const dm = resolveCarSpec(c).damage;
      const x = sources.find((y) => y.id === id)!;
      return (x.hp * dm.armor + x.partPoints * dm.partResist * PART_HP) / dm.maxHealth;
    };
    const chip = ["darts", "hornet", "gatling", "spikes"];
    const chipOf = (c: CarClassId): number => chip.reduce((a, id) => a + frac(id, c), 0);
    r.ok(
      "heavy classes shrug off chip damage (darts, hornet, gatling, spikes: their share of the pool at least 20% below striker's and below every pace class)",
      HEAVY.every((h) => chipOf(h) <= chipOf("striker") * 0.8 && PACE.every((c) => chipOf(h) < chipOf(c))),
      CAR_CLASSES.map((c) => `${c} ${f(chipOf(c) * 100, 1)}%`).join(", "),
      "each heavy class <= 0.8 x striker, below every pace class",
    );
    r.ok(
      "lance fears the gatling: a burst costs it more of its pool than striker or bulwark (parts count)",
      frac("gatling", "lance") > frac("gatling", "striker") && frac("gatling", "lance") > frac("gatling", "bulwark"),
      CAR_CLASSES.map((c) => `${c} ${f(frac("gatling", c) * 100, 1)}%`).join(", "),
      "lance > striker, bulwark",
    );
    r.ok(
      "the gatling burst is chip damage, not a wreck: below a Seeker hit for every class",
      CAR_CLASSES.every((c) => frac("gatling", c) < frac("missile", c)),
      CAR_CLASSES.map((c) => `${c} ${f(frac("gatling", c) * 100, 1)}% vs ${f(frac("missile", c) * 100, 1)}%`).join(
        ", ",
      ),
      "gatling < missile",
    );
    r.ok(
      "heavy classes take a smaller share of their pool per attack of the mix than every pace class",
      HEAVY.every((h) =>
        PACE.every(
          (c) =>
            model[h].attackCost / resolveCarSpec(h).damage.maxHealth <
            model[c].attackCost / resolveCarSpec(c).damage.maxHealth,
        ),
      ),
      CAR_CLASSES.map((c) => `${c} ${f((model[c].attackCost / resolveCarSpec(c).damage.maxHealth) * 100, 1)}%`).join(
        ", ",
      ),
      "every heavy class below every pace class",
    );
    if (verbose) {
      console.log(
        "  weapons v3 damage mix (share of landing attacks by roll weight, raw HP + part points per landing, % of each class's pool):",
      );
      for (const x of sources)
        console.log(
          `    ${x.id.padEnd(11)} share ${f(x.share * 100, 1).padStart(5)}%  hp ${f(x.hp, 1).padStart(5)}  parts ${f(x.partPoints, 1).padStart(6)}  ` +
            CAR_CLASSES.map((c) => `${c} ${f(frac(x.id, c) * 100, 1)}%`).join("  "),
        );
      console.log(
        `    attacks per lap (${MODEL_HITS_PER_MIN} Seeker hits' worth per minute): ` +
          BALANCE_MAPS.map((m) => `${m} ${f(attacksOn[m], 1)}`).join("  ") +
          "  cost per attack (HP-eq): " +
          CAR_CLASSES.map((c) => `${c} ${f(model[c].attackCost, 2)}`).join("  "),
      );
    }
  });

  await guard("balance: no dominance", (r) => {
    const vec: Record<string, Record<string, number>> = {};
    for (const c of CAR_CLASSES) {
      const v: Record<string, number> = {
        "effective HP": effectiveHp(c),
        "off-road top speed": stats[c].offRoad,
        "0-100": stats[c].accel0100,
      };
      for (const m of BALANCE_MAPS) {
        v[`clean ${m}`] = laps[c].clean[m].time;
        v[`under fire ${m}`] = model[c].expected[m];
      }
      vec[c] = v;
    }
    const pairs = dominatedPairs(vec, BALANCE_METRICS);
    r.ok(
      "no class is at least as good as another on every metric",
      pairs.length === 0,
      pairs.join("; ") || "none",
      "none",
    );
  });

  // v37 WP6a: the same clean-lap balance with every class at stage 3 of every part (the limit autopilot with the tuned
  // spec and the tuned skidpad). The spread stays inside 5 %, no class is better than another on every metric, and a
  // tuned car is never slower than its stock lap.
  if (want("balance: all stage 3")) {
    const tuned = {} as Record<CarClassId, Record<BalanceMap, LapRun>>;
    for (const c of CAR_CLASSES) await stage3Stats(c);
    for (const c of CAR_CLASSES)
      tuned[c] = await tunedCleanLaps(ctx, c, ALL_STAGE_3, (tunedAll[c] as TunedStats).skidpad * factor);
    await guard("balance: all stage 3", (r) => {
      if (verbose)
        for (const m of BALANCE_MAPS)
          console.log(
            `  stage 3 ${m}: ` +
              CAR_CLASSES.map(
                (c) => `${c} ${tuned[c][m].time.toFixed(2)} (stock ${laps[c].clean[m].time.toFixed(2)})`,
              ).join(", "),
          );
      for (const c of CAR_CLASSES)
        for (const m of BALANCE_MAPS) {
          const L = tuned[c][m];
          r.range(`${c} ${m} stage 3: lap finished, never flipped (min upY)`, L.time > 0 ? L.minUp : -1, 0.5, 1);
          r.range(`${c} ${m} stage 3: no wreck on a clean lap`, L.wrecks, 0, 0);
          r.range(`${c} ${m} stage 3: lap time ratio to stock`, L.time / laps[c].clean[m].time, 0.9, 1.0);
        }
      for (const m of BALANCE_MAPS)
        r.range(
          `clean-lap spread at stage 3 on ${m} (fraction, <= 5%)`,
          relativeSpread(CAR_CLASSES.map((c) => tuned[c][m].time)),
          0,
          0.05,
        );
      const vec: Record<string, Record<string, number>> = {};
      for (const c of CAR_CLASSES) {
        const v: Record<string, number> = {
          "effective HP": effectiveHp(c),
          "off-road top speed": (tunedAll[c] as TunedStats).offRoad,
          "0-100": (tunedAll[c] as TunedStats).accel0100,
        };
        for (const m of BALANCE_MAPS) v[`clean ${m}`] = tuned[c][m].time;
        vec[c] = v;
      }
      const metrics = BALANCE_METRICS.filter((x) => !x.key.startsWith("under fire"));
      const pairs = dominatedPairs(vec, metrics);
      r.ok(
        "stage 3: no class is at least as good as another on every metric",
        pairs.length === 0,
        pairs.join("; ") || "none",
        "none",
      );
    });
  }

  return results;
}
