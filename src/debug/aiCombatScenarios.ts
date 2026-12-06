// AI combat scenarios: a bot with a missile and a car in (or out of) its lock cone, and a lone bot on the oval with
// pickup boxes and a boost pad. Headless and deterministic (fixed ticks, seeded bot, no clock). Used by the ai: suite.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { racingLine } from "../ai/RacingLine";
import type { BotDifficulty } from "../ai/types";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { missileLockTarget } from "../weapons/missileLock";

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
  /** Ticks (s) from the first lock to the first missile in flight; -1 = never fired. */
  lockToFireS: number;
  /** Whether a lock ever existed (the setup is valid only if so for "ahead"/"wrecked", never for "behind"/"beside"). */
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
      const spot = track.spotAt((((arc % L) + L) % L), lateral, 0);
      d.teleportCar(i, spot.position.x, spot.position.z, spot.heading, 0);
    };
    const res: FireResult = {
      mode,
      difficulty,
      patienceS: bot.skill.itemPatienceS,
      reactionS: bot.skill.reactionMs / 1000,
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
      const missiles = session.liveMissiles();
      if (fireTick < 0 && missiles.length > 0) {
        fireTick = t;
        res.missileTargeted = missiles[0]!.targetCar !== null;
        res.firedAtWrecked = missiles[0]!.targetCar?.wrecked ?? false;
      }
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
