// AI combat scenarios: a bot with a missile and a car in (or out of) its lock cone, and a lone bot on the oval with
// pickup boxes and a boost pad. Headless and deterministic (fixed ticks, seeded bot, no clock). Used by the ai: suite.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { racingLine } from "../ai/RacingLine";
import { rampPlan } from "../ai/Ramps";
import type { BotDifficulty } from "../ai/types";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { ItemId, RacerSpec } from "../types";
import { CAR_CLASSES } from "../vehicle/CarClass";
import { itemMeta } from "../weapons/loadout";
import { missileLockTarget, rearLockTarget, type LockCar } from "../weapons/locks";

const DT = TUNING.sim.fixedDt;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

/** "dummy": the only car in the lock cone is a parked dummy (the idle racer is far behind): the bot holds fire. */
export type FireMode = "ahead" | "behind" | "beside" | "wrecked" | "dummy";

export interface FireResult {
  mode: FireMode;
  difficulty: BotDifficulty;
  /** The bot's resolved patience and reaction (s). */
  patienceS: number;
  reactionS: number;
  /** A missile of the bot flew (also without a lock before it). */
  fired: boolean;
  /** The last tick before the launch had a rear lock (a backward Seeker at a car behind is a lock too). */
  rearLocked: boolean;
  /** The target stood in the Seeker's range and cone, wrecked or not ("wrecked": proves the set-up, as a wreck is never locked). */
  inCone: boolean;
  /** Time (s) from the first lock to the first missile in flight; -1 = never fired, or no lock before it. */
  lockToFireS: number;
  /** Whether a lock ever existed (the setup is valid only if so for "ahead"/"dummy", never for "behind"/"beside"/"wrecked"). */
  locked: boolean;
  /** The missile that flew had a target. */
  missileTargeted: boolean;
  /** The target was hit (a direct hit counted by the car) within 3 s of the shot. */
  hit: boolean;
  /** The bot fired at a car that was wrecked at that moment. */
  firedAtWrecked: boolean;
  seconds: number;
}

/** Runs one firing scenario on the oval straight (see FireMode). */
export async function runFire(ctx: Ctx, difficulty: BotDifficulty, mode: FireMode): Promise<FireResult> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    // the target is an idle racer (an external racer that is never given an input): bots hold fire at parked dummies
    racers: [
      { name: "shooter", control: "ai", carClass: "striker", ai: { difficulty } },
      { name: "idle", control: "external", carClass: "striker" },
    ],
  });
  try {
    const d = session.debug;
    const track = session.track;
    const L = track.length;
    d.reset({ laps: 3 });
    const bot = session.botOf(0)!;
    const car = session.racers[0]!;
    const nd = session.cars.length - session.racers.length;
    const targetIdx = 1; // the idle racer
    const place = (i: number, arc: number, lateral: number): void => {
      const spot = track.spotAt(((arc % L) + L) % L, lateral, 0);
      d.teleportCar(i, spot.position.x, spot.position.z, spot.heading, 0);
    };
    const res: FireResult = {
      mode,
      difficulty,
      patienceS: bot.skill.itemPatienceS,
      reactionS: bot.skill.reactionMs / 1000,
      fired: false,
      rearLocked: false,
      inCone: false,
      lockToFireS: -1,
      locked: false,
      missileTargeted: false,
      hit: false,
      firedAtWrecked: false,
      seconds: 0,
    };
    let started = -1;
    let firstLock = -1;
    let fireTick = -1;
    let rearNow = false;
    const limit = mode === "behind" || mode === "beside" ? 10 : mode === "wrecked" ? 2.3 : mode === "dummy" ? 8 : 12;
    for (let t = 0; t < 60 * 120; t++) {
      const s = d.advance(DT);
      if (started < 0) {
        const near = track.nearest(car.position);
        if (t > 60 && s.player.speedKmh >= 60 && near.progress * L < 80) {
          started = t;
          const a = near.progress * L;
          // every dummy leaves the way (far behind); the idle racer (the target, if any) goes where the mode wants it
          for (let i = 0; i < nd; i++) place(session.racers.length + i, a - 100 - 60 * (i + 1), 3);
          if (mode === "ahead" || mode === "wrecked") place(targetIdx, a + 145, 0);
          if (mode === "behind") place(targetIdx, a - 40, 0);
          if (mode === "beside") place(targetIdx, a, 18);
          if (mode === "wrecked") d.setCarHealth(targetIdx, 0);
          if (mode === "dummy") {
            place(targetIdx, a - 200, 3);
            if (nd > 0) place(session.racers.length, a + 145, 0);
          }
          d.giveItemTo(0, "missile");
        }
        continue;
      }
      const lock = missileLockTarget(car, session.cars);
      if (lock && firstLock < 0) firstLock = t;
      if (lock) res.locked = true;
      const target = session.cars[targetIdx]!;
      if (target.wrecked && missileLockTarget<LockCar>(car, [{ position: target.position, forward: target.forward }]))
        res.inCone = true;
      const missiles = session.liveMissiles();
      if (fireTick < 0 && missiles.length > 0) {
        fireTick = t;
        res.fired = true;
        res.rearLocked = rearNow;
        res.missileTargeted = missiles[0]!.targetCar !== null;
        res.firedAtWrecked = missiles[0]!.targetCar?.wrecked ?? false;
      }
      rearNow = rearLockTarget(car, session.cars) !== null;
      if (mode === "wrecked" && t - started < 2.2 / DT) d.setCarHealth(targetIdx, 0);
      if (fireTick >= 0 && t - fireTick > 3 / DT) break;
      if (fireTick < 0 && t - started > limit / DT) break;
    }
    res.seconds = started >= 0 ? (fireTick >= 0 ? fireTick - started : limit / DT) * DT : -1;
    if (fireTick >= 0 && firstLock >= 0) res.lockToFireS = (fireTick - firstLock) * DT;
    res.hit = d.snapshot().racers[targetIdx]!.hitCount > 0;
    return res;
  } finally {
    session.dispose();
  }
}

export interface RepairBotResult {
  map: string;
  /** The repair kit was taken by the bot, and the HP it had when it passed the kit's distance. */
  taken: boolean;
  hpAfter: number;
  /** The racing line's lateral offset from the kit (m): how far off the line the kit lies (the detour asked). */
  detourM: number;
  /** Lateral distance (m) of the bot from the kit when it passed. */
  passM: number;
  seconds: number;
}

/**
 * A lone bot placed `startM` before the map's first repair kit on the racing line, at speed, with `hpFrac` of its HP and
 * `part` percent damage on every wheel: does it take the kit? Runs until it has passed the kit (or 30 s).
 */
export async function runRepairBot(
  ctx: Ctx,
  map: string,
  difficulty: BotDifficulty,
  hpFrac: number,
  part: number,
  startM = 300,
): Promise<RepairBotResult> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "hurt", control: "ai", carClass: "striker", ai: { difficulty } }],
  });
  try {
    const d = session.debug;
    const track = session.track;
    const L = track.length;
    const line = racingLine(track);
    d.reset({ laps: 3 });
    const kit = getMap(map)!.repairKits![0]!;
    const car = session.racers[0]!;
    const n = line.n;
    const startArc = (((kit.distance - startM) % L) + L) % L;
    const i0 = Math.round(startArc / (L / n)) % n;
    const spot = track.spotAt(startArc, line.offset[i0]!, 0);
    d.teleportCar(0, spot.position.x, spot.position.z, spot.heading, 25);
    // a full loadout: no item box is wanted, so the kit is the only thing the bot might leave its line for
    d.giveItemTo(0, "darts");
    d.giveItemTo(0, "ramplate");
    d.giveItemTo(0, "oil");
    d.setCarHealth(0, car.spec.damage.maxHealth * hpFrac);
    if (part > 0) for (const w of ["fl", "fr", "rl", "rr"] as const) d.setCarDamage(0, w, part);
    const near0 = track.nearest(track.repairKitSpots[0]!);
    const detourM = Math.abs(near0.lateral - line.offset[near0.index]!);
    let passM = NaN;
    let hint = -1;
    let prevAhead = startM;
    let t = 0;
    for (; t < 30 / DT; t++) {
      d.advance(DT);
      const near = track.nearest(car.position, hint < 0 ? undefined : hint);
      hint = near.index;
      let ahead = kit.distance - near.progress * L;
      ahead -= L * Math.round(ahead / L);
      if (prevAhead > 0 && ahead <= 0) {
        passM = Math.abs(near.lateral - kit.lateral);
        break;
      }
      prevAhead = ahead;
    }
    d.advance(0.3);
    const s = d.snapshot();
    return { map, taken: !s.repairKits[0]!.active, hpAfter: s.racers[0]!.health, detourM, passM, seconds: t * DT };
  } finally {
    session.dispose();
  }
}

export interface LoneItemsResult {
  map: string;
  laps: number;
  seconds: number;
  /** Boxes taken (item gained) and pad passes (boost starts), over the run. */
  boxes: number;
  pads: number;
  /** Pad passes per lap (completed laps only), in lap order. */
  padsPerLap: number[];
  /** The offset (m) of the box / pad from the racing line, and the detour limits (info). */
  boxOffsetM: number[];
  padOffsetM: number[];
  /** Missiles the bot fired. */
  fired: number;
  finished: boolean;
}

/** A lone bot (no item to start) over `laps` laps: how many boxes it takes and how often it hits the pad. */
export async function runLoneItems(
  ctx: Ctx,
  map: string,
  difficulty: BotDifficulty,
  laps = 2,
): Promise<LoneItemsResult> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "lone", control: "ai", carClass: "striker", ai: { difficulty } }],
  });
  try {
    const d = session.debug;
    const track = session.track;
    const line = racingLine(track);
    d.reset({ laps });
    const L = track.length;
    const offsetOf = (p: { x: number; y: number; z: number }): number => {
      const near = track.nearest(p as never);
      return near.lateral - line.offset[near.index]!;
    };
    const boxOffsetM = track.pickupSpots.map(offsetOf);
    const padOffsetM = track.boostPadSpots.map((p) => offsetOf(p.position));
    let boxes = 0;
    let pads = 0;
    let prevHeld = false;
    let prevBoost = false;
    let lastLap = 0;
    let lapPads = 0;
    const padsPerLap: number[] = [];
    let s = d.snapshot();
    const cap = 40 * laps * 3.5;
    while (s.phase !== "finished" && s.raceTime < cap && !s.racers[0]!.finished) {
      s = d.advance(3 * DT);
      const r = s.racers[0]!;
      const held = r.heldItem !== null;
      if (held && !prevHeld) boxes++;
      prevHeld = held;
      if (r.boosting && !prevBoost) {
        pads++;
        lapPads++;
      }
      prevBoost = r.boosting;
      if (r.lap > lastLap) {
        padsPerLap.push(lapPads);
        lapPads = 0;
        lastLap = r.lap;
      }
    }
    void L;
    return {
      map,
      laps,
      seconds: s.raceTime,
      boxes,
      pads,
      padsPerLap,
      boxOffsetM,
      padOffsetM,
      fired: session.botOf(0)!.combat.counts.fired,
      finished: s.racers[0]!.finished,
    };
  } finally {
    session.dispose();
  }
}

export interface ItemPackResult {
  item: ItemId;
  /** Times the bots pressed the item's button (Combat.counts.byItem) over the run, and how many of those were aimed backward. */
  used: number;
  backward: number;
  /** Direct hits on any car at the end (info). */
  hits: number;
  /** Ticks the bots held Primary for a gatling (Combat.counts.gunTicks). */
  holdTicks: number;
  seconds: number;
}

/**
 * 8 bots on the test oval from a standing grid, every bot refilled with `item` whenever its roof (or rear) mount is
 * empty: how often do they use it within `seconds` of racing?
 */
export async function runItemPack(
  ctx: Ctx,
  item: ItemId,
  seconds = 60,
  difficulty: BotDifficulty = "hard",
): Promise<ItemPackResult> {
  const racers: RacerSpec[] = [];
  for (let i = 0; i < 8; i++)
    racers.push({ name: `bot${i}`, control: "ai", carClass: CAR_CLASSES[i % CAR_CLASSES.length]!, ai: { difficulty } });
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers,
    gridSeed: 0,
  });
  try {
    const d = session.debug;
    d.reset({ laps: 5 });
    const slot = itemMeta(item).slot;
    let s = d.snapshot();
    for (let t = 0; t < seconds; t++) {
      for (let i = 0; i < racers.length; i++) if (s.racers[i]!.loadout[slot] === null) d.giveItemTo(i, item);
      s = d.advance(1);
    }
    let used = 0;
    let backward = 0;
    for (let i = 0; i < racers.length; i++) {
      const c = session.botOf(i)!.combat.counts;
      used += c.byItem[item] ?? 0;
      backward += c.backward;
    }
    let hits = 0;
    for (const r of s.racers) hits += r.hitCount;
    let holdTicks = 0;
    for (let i = 0; i < racers.length; i++) holdTicks += session.botOf(i)!.combat.counts.gunTicks;
    return { item, used, backward, hits, holdTicks, seconds };
  } finally {
    session.dispose();
  }
}

export interface FlareDefenseResult {
  difficulty: BotDifficulty;
  /** Flare presses by the defender, flares left, and whether the Seeker hit it. */
  flares: number;
  chargesLeft: number;
  hit: boolean;
  /** Seconds from the shot to the first flare press; -1 = never. */
  reactionS: number;
}

/**
 * A bot with Flares drives along the oval's straight with a Seeker fired at it from 90 m behind (an external racer coasting
 * at the same speed): does it press Secondary?
 */
export async function runFlareDefense(ctx: Ctx, difficulty: BotDifficulty): Promise<FlareDefenseResult> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [
      { name: "defender", control: "ai", carClass: "striker", ai: { difficulty } },
      { name: "shooter", control: "external", carClass: "striker" },
    ],
  });
  try {
    const d = session.debug;
    const track = session.track;
    const L = track.length;
    d.reset({ laps: 3 });
    const bot = session.botOf(0)!;
    const nd = session.cars.length - session.racers.length;
    const place = (i: number, arc: number, speed: number): void => {
      const spot = track.spotAt(((arc % L) + L) % L, 0, 0);
      d.teleportCar(i, spot.position.x, spot.position.z, spot.heading, speed);
    };
    for (let i = 0; i < nd; i++) place(session.racers.length + i, 300 + 40 * i, 0);
    place(0, 120, 25);
    place(1, 30, 25);
    d.advance(1);
    place(1, track.nearest(session.racers[0]!.position).progress * L - 90, 25); // 90 m behind the defender
    d.giveItemTo(0, "flares");
    d.giveItemTo(1, "missile");
    d.pressUseItem(1, "primary");
    const t0 = d.snapshot().tick;
    let firstFlare = -1;
    for (let t = 0; t < 6 * 60; t++) {
      d.advance(DT);
      if (firstFlare < 0 && bot.combat.counts.flares > 0) firstFlare = d.snapshot().tick - t0;
    }
    const s = d.snapshot();
    return {
      difficulty,
      flares: bot.combat.counts.flares,
      chargesLeft: s.racers[0]!.loadout.rear?.charges ?? 0,
      hit: s.racers[0]!.hitCount > 0,
      reactionS: firstFlare < 0 ? -1 : firstFlare * DT,
    };
  } finally {
    session.dispose();
  }
}

export interface HazardAvoidResult {
  difficulty: BotDifficulty;
  /** The bot's wheels touched the slick at any point. */
  touched: boolean;
  /** Largest body slip angle (rad) over the pass. */
  maxSlip: number;
  /** Lateral distance (m) of the car's centre from the slick's centre when level with it. */
  clearanceM: number;
  /** Tactics counters at the end. */
  avoids: number;
  hazardDecisions: number;
  seconds: number;
  /** After the pass (9 s from the start of the run): wrecked, ticks with a wheel off the asphalt, and the speed (km/h) at the end. */
  wrecked: boolean;
  offRoadTicks: number;
  endSpeedKmh: number;
}

/**
 * A lone bot accelerating along the oval's straight with a slick (an enemy's, owner -1) lying on its racing line 110 m
 * ahead: does it steer round it, without spinning? `known` = false drops the slick unseen (control: it is driven through).
 */
export async function runOilAvoid(
  ctx: Ctx,
  difficulty: BotDifficulty,
  kind: "oil" | "spikes" | "mine" = "oil",
): Promise<HazardAvoidResult> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "lone", control: "ai", carClass: "striker", ai: { difficulty } }],
  });
  try {
    const d = session.debug;
    const track = session.track;
    const line = racingLine(track);
    const L = track.length;
    d.reset({ laps: 3 });
    const car = session.racers[0]!;
    const bot = session.botOf(0)!;
    const nd = session.cars.length - session.racers.length;
    let started = -1;
    let hz: { x: number; z: number } | null = null;
    let touched = false;
    let maxSlip = 0;
    let clearance = Infinity;
    let best = Infinity;
    let offRoadTicks = 0;
    for (let t = 0; t < 60 * 60; t++) {
      d.advance(DT);
      if (started < 0) {
        const near = track.nearest(car.position);
        if (t > 60 && car.speedKmh >= 70 && near.progress * L < 100) {
          started = t;
          const a = near.progress * L + 110;
          for (let i = 0; i < nd; i++) {
            const sp = track.spotAt((((near.progress * L - 100 - 60 * (i + 1)) % L) + L) % L, 3, 0);
            d.teleportCar(session.racers.length + i, sp.position.x, sp.position.z, sp.heading, 0);
          }
          const idx = Math.round((a / L) * line.n) % line.n;
          const sp = track.spotAt(a % L, line.offset[idx]!, 0);
          session.hazards.spawn({
            kind,
            owner: -1,
            x: sp.position.x,
            y: sp.position.y,
            z: sp.position.z,
            yaw: sp.heading,
          });
          hz = { x: sp.position.x, z: sp.position.z };
        }
        continue;
      }
      if (car.oil.some((o) => o < 1)) touched = true;
      if (touched && car.wheelsOffRoad > 0) offRoadTicks++;
      maxSlip = Math.max(maxSlip, Math.abs(car.slipAngle));
      const dist = Math.hypot(car.position.x - hz!.x, car.position.z - hz!.z);
      if (dist < best) {
        best = dist;
        clearance = dist;
      }
      if (t - started > 9 / DT) break;
    }
    const s = d.snapshot();
    return {
      difficulty,
      touched,
      maxSlip,
      clearanceM: clearance,
      avoids: bot.tactic.counts.avoids,
      hazardDecisions: bot.tactic.counts.hazardDecisions,
      seconds: s.raceTime,
      wrecked: s.racers[0]!.wrecked,
      offRoadTicks,
      endSpeedKmh: s.racers[0]!.speedKmh,
    };
  } finally {
    session.dispose();
  }
}

export interface BarrierRecoverResult {
  finished: boolean;
  seconds: number;
  /** Closest approach (m) of the bot's centre to any barrier, and barriers still alive at the end. */
  closestM: number;
  hits: number;
  hp: number;
}

/**
 * A lone bot, one lap: a row of `count` barriers is dropped on its racing line 120 m after the start. It has to get by (round
 * them, or shove through and recover) and finish the lap.
 */
export async function runBarrierLap(ctx: Ctx, difficulty: BotDifficulty, count = 3): Promise<BarrierRecoverResult> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "lone", control: "ai", carClass: "striker", ai: { difficulty } }],
  });
  try {
    const d = session.debug;
    const track = session.track;
    const line = racingLine(track);
    const L = track.length;
    d.reset({ laps: 1 });
    const car = session.racers[0]!;
    const nd = session.cars.length - session.racers.length;
    for (let i = 0; i < nd; i++) {
      const sp = track.spotAt((((L - 100 - 60 * (i + 1)) % L) + L) % L, 3, 0);
      d.teleportCar(session.racers.length + i, sp.position.x, sp.position.z, sp.heading, 0);
    }
    // the row: barriers side by side across the line, at arc 120
    const a = 120;
    const idx = Math.round((a / L) * line.n) % line.n;
    const lateral0 = line.offset[idx]!;
    const barrierSpots: { x: number; z: number }[] = [];
    for (let k = 0; k < count; k++) {
      const sp = track.spotAt(a, lateral0 + (k - (count - 1) / 2) * 2.6, 0);
      barrierSpots.push({ x: sp.position.x, z: sp.position.z });
      session.spawnBarrier({ x: sp.position.x, y: sp.position.y, z: sp.position.z, yaw: sp.heading });
    }
    let closest = Infinity;
    let s = d.snapshot();
    const cap = 150;
    while (!s.racers[0]!.finished && s.raceTime < cap) {
      s = d.advance(3 * DT);
      for (const b of barrierSpots) closest = Math.min(closest, Math.hypot(car.position.x - b.x, car.position.z - b.z));
    }
    return {
      finished: s.racers[0]!.finished,
      seconds: s.raceTime,
      closestM: closest,
      hits: s.racers[0]!.hitCount,
      hp: s.racers[0]!.health,
    };
  } finally {
    session.dispose();
  }
}

export interface RampTakeResult {
  map: string;
  carClass: string;
  difficulty: BotDifficulty;
  /** Forced decision (true: the bot takes every air box ramp it wants, false: never). */
  take: boolean;
  /** The bot decided to take the ramp (Combat counter) and gave it up again (not lined up in time). */
  takes: number;
  aborts: number;
  /** An item was gained while airborne between the lip and 60 m past it (the air box). */
  airBox: boolean;
  /** Seconds with no wheel grounded within 80 m after the lip. */
  airS: number;
  /** Speed (km/h) and lateral error from the ramp's centre line (m) at the lip (NaN when the car never got there). */
  lipKmh: number;
  lipLatErr: number;
  /** Health lost, wrecks, and the car was in a recovery state after the ramp. */
  hpLost: number;
  wrecked: boolean;
  recoveryTicks: number;
  /** Seconds from the start to 150 m past the lip (-1 = never got there). */
  seconds: number;
  /** Where each item was gained (m ahead of the lip, "air" when airborne). */
  itemAt: string[];
}

/**
 * A lone bot with an empty loadout placed `startM` before the lip of the first air box ramp of `map`, on the racing line at
 * 25 m/s (a clear road, no other car): with `take` it must line up, jump through the air box and land clean; without, it
 * must pass beside the ramp on the ground and leave the box alone.
 */
export async function runRampTake(
  ctx: Ctx,
  map: string,
  carClass: (typeof CAR_CLASSES)[number],
  difficulty: BotDifficulty,
  take: boolean,
  startM = 650,
): Promise<RampTakeResult> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "jumper", control: "ai", carClass, ai: { difficulty } }],
  });
  try {
    const d = session.debug;
    const track = session.track;
    const L = track.length;
    const line = racingLine(track);
    const ramp = rampPlan(track).ramps.find((r) => r.airBox >= 0)!;
    d.reset({ laps: 3 });
    const bot = session.botOf(0)!;
    bot.combat.forceRampTake = take;
    const car = session.racers[0]!;
    const n = line.n;
    const startArc = (((ramp.lip - startM) % L) + L) % L;
    const i0 = Math.round(startArc / (L / n)) % n;
    const spot = track.spotAt(startArc, line.offset[i0]!, 0);
    d.teleportCar(0, spot.position.x, spot.position.z, spot.heading, 25);
    const hp0 = car.health;
    const res: RampTakeResult = {
      map,
      carClass,
      difficulty,
      take,
      takes: 0,
      aborts: 0,
      airBox: false,
      airS: 0,
      lipKmh: NaN,
      lipLatErr: NaN,
      hpLost: 0,
      wrecked: false,
      recoveryTicks: 0,
      seconds: -1,
      itemAt: [],
    };
    let hint = -1;
    let prevAhead = startM;
    let hadItem = 0;
    let prevSig = "";
    for (let t = 0; t < 40 / DT; t++) {
      d.advance(DT);
      const near = track.nearest(car.position, hint < 0 ? undefined : hint);
      hint = near.index;
      let ahead = ramp.lip - near.progress * L;
      ahead -= L * Math.round(ahead / L);
      if (prevAhead > 0 && ahead <= 0 && Number.isNaN(res.lipKmh)) {
        res.lipKmh = car.speedKmh;
        res.lipLatErr = near.lateral - ramp.spec.lateral;
      }
      prevAhead = ahead;
      const l = car.loadout;
      const has = (l.roof ? 1 : 0) + (l.front ? 1 : 0) + (l.rear ? 1 : 0);
      const sig = `${l.roof?.id ?? ""}/${l.front?.id ?? ""}/${l.rear?.id ?? ""}`;
      // (a box that swaps an item already held counts too: the seeded roll of an earlier box may leave a mount full)
      if (has > hadItem || (has === hadItem && has > 0 && sig !== prevSig)) {
        res.itemAt.push(`${ahead.toFixed(1)}${car.wheelsGrounded === 0 ? " air" : ""}`);
        if (ahead <= 0 && ahead > -60 && car.wheelsGrounded === 0) res.airBox = true;
      }
      hadItem = has;
      prevSig = sig;
      if (ahead <= 0 && ahead > -80 && car.wheelsGrounded === 0) res.airS += DT;
      if (car.wrecked) res.wrecked = true;
      if (ahead < 0 && bot.recover.state !== "racing") res.recoveryTicks++;
      if (ahead < -150) {
        res.seconds = t * DT;
        break;
      }
    }
    res.takes = bot.combat.counts.rampTakes;
    res.aborts = bot.combat.counts.rampAborts;
    res.hpLost = hp0 - car.health;
    return res;
  } finally {
    session.dispose();
  }
}
