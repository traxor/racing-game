// AI Skyhammer scenarios (docs/PLAN-v26-skyhammer.md WP3, docs/AI.md "Skyhammer"): bots fire it in a pack, hold it for cover (hard and
// expert) or not (easy), answer one aimed at them with Flares, and never press it without a target. Headless and deterministic (fixed
// ticks, seeded bots). Used by the ai: suite (aiScenarios.ts).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import type { BotDifficulty } from "../ai/types";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { RacerSpec } from "../types";
import { CAR_CLASSES } from "../vehicle/CarClass";
import { SkyMissile } from "../weapons/SkyMissile";

const DT = TUNING.sim.fixedDt;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

/** One Skyhammer launch seen through `spawnWeapon`. */
export interface SkyLaunch {
  /** Seconds since the start of the run. */
  atS: number;
  owner: number;
  target: number;
  /** The target's race position and arc (m) at the launch. */
  targetPos: number;
  targetArc: number;
  /** The target's hit count before / after the missile ended. */
  hitsBefore: number;
  hitsAfter: number;
  ended: boolean;
}

function watchLaunches(session: RaceSession, out: SkyLaunch[], clock: () => number): void {
  const spawn = session.spawnWeapon.bind(session);
  const L = session.track.length;
  session.spawnWeapon = (w) => {
    if (w instanceof SkyMissile && w.targetCar) {
      const t = session.cars.indexOf(w.targetCar);
      out.push({
        atS: clock(),
        owner: session.cars.indexOf(w.ownerCar),
        target: t,
        targetPos: session.racePosition(w.targetCar),
        targetArc: session.track.nearest(w.targetCar.position).progress * L,
        hitsBefore: session.debug.snapshot().racers[t]!.hitCount,
        hitsAfter: -1,
        ended: false,
      });
    }
    spawn(w);
  };
}

function settle(session: RaceSession, launches: SkyLaunch[]): void {
  const live = session.liveWeapons.some((w) => w instanceof SkyMissile && !w.done);
  if (live) return;
  for (const l of launches)
    if (!l.ended) {
      l.ended = true;
      l.hitsAfter = session.debug.snapshot().racers[l.target]!.hitCount;
    }
}

// ------------------------------------------------------------------ (a) a pack

export interface SkyPackResult {
  launches: SkyLaunch[];
  /** The bot that got the item, and its race position then (the last). */
  holder: number;
  holderPos: number;
  seconds: number;
}

/**
 * 8 bots of `difficulty` from a standing grid on `mapId`; the bot at the back of the pack gets a Skyhammer once the field has
 * spread (`giveAtS`). Runs up to `seconds`, ends 6 s after the missile is gone.
 */
export async function runSkyPack(
  ctx: Ctx,
  mapId: string,
  difficulty: BotDifficulty,
  seconds = 40,
  giveAtS = 4,
  gridSeed = 0,
): Promise<SkyPackResult> {
  const racers: RacerSpec[] = [];
  for (let i = 0; i < 8; i++)
    racers.push({ name: `bot${i}`, control: "ai", carClass: CAR_CLASSES[i % CAR_CLASSES.length]!, ai: { difficulty } });
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers,
    gridSeed,
  });
  try {
    const d = session.debug;
    d.reset({ laps: 5 });
    const launches: SkyLaunch[] = [];
    let t = 0;
    watchLaunches(session, launches, () => t);
    let holder = -1;
    let holderPos = 0;
    let endedAt = -1;
    while (t < seconds) {
      d.advance(DT);
      t += DT;
      if (holder < 0 && t >= giveAtS) {
        let worst = -1;
        for (let i = 0; i < racers.length; i++) {
          const p = session.racePosition(session.racers[i]!);
          if (p > holderPos) {
            holderPos = p;
            worst = i;
          }
        }
        holder = worst;
        d.giveItemTo(holder, "skyhammer");
      }
      settle(session, launches);
      if (launches.length > 0 && launches[0]!.ended && endedAt < 0) endedAt = t;
      if (endedAt >= 0 && t > endedAt + 3) break;
    }
    return { launches, holder, holderPos, seconds: t };
  } finally {
    session.dispose();
  }
}

// ------------------------------------------------------------------ (b) cover

export interface SkyCoverResult {
  difficulty: BotDifficulty;
  /** Seconds to the launch; -1 = never within the run. */
  fireS: number;
  /** The leader's arc relative to the tunnel's start at the launch (m), and the tunnel's length. */
  leaderRelFromM: number;
  tunnelM: number;
  /** Combat.counts.skyHoldTicks of the bot, in seconds. */
  heldS: number;
  /** The leader was hit by the missile. */
  hit: boolean;
  /** The bot's own arc relative to the tunnel start at the launch. */
  botRelFromM: number;
}

/**
 * Frostline Pass: the leader (an external racer rolling at ~25 m/s, held on the road with a throttle input) enters the tunnel
 * soon after the run starts; the bot (second, holds a Skyhammer from the start) drives behind it. Easy fires at once, a
 * hard bot holds while the leader is under the mountain and fires after it is clear (or after the hold cap).
 */
export async function runSkyCover(ctx: Ctx, difficulty: BotDifficulty, seconds = 30): Promise<SkyCoverResult> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("frostline-pass")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [
      { name: "bot", control: "ai", carClass: "striker", ai: { difficulty } },
      { name: "leader", control: "external", carClass: "striker" },
    ],
  });
  try {
    const d = session.debug;
    const track = session.track;
    const L = track.length;
    d.reset({ laps: 3 });
    const tun = track.tunnels[0]!;
    const nd = session.cars.length - session.racers.length;
    const place = (i: number, arc: number, speed: number): void => {
      const spot = track.spotAt(((arc % L) + L) % L, 0, 0);
      d.teleportCar(i, spot.position.x, spot.position.z, spot.heading, speed);
    };
    for (let i = 0; i < nd; i++) place(session.racers.length + i, 10 + 20 * i, 0);
    place(1, tun.from - 40, 25);
    place(0, tun.from - 240, 25);
    d.advance(0.2);
    const launches: SkyLaunch[] = [];
    let t = 0;
    watchLaunches(session, launches, () => t);
    d.giveItemTo(0, "skyhammer");
    const bot = session.botOf(0)!;
    const leader = session.racers[1]!;
    let botRel = 0;
    const spawn = session.spawnWeapon.bind(session);
    session.spawnWeapon = (w) => {
      botRel = track.nearest(session.racers[0]!.position).progress * L - tun.from;
      spawn(w);
    };
    while (t < seconds) {
      // the leader rolls on at about 25 m/s (a gentle throttle holds it; it never brakes)
      d.setRacerInput(1, { throttle: leader.forwardSpeed < 25 ? 0.6 : 0.15 });
      d.advance(DT);
      t += DT;
      settle(session, launches);
      if (launches.length > 0 && launches[0]!.ended) break;
    }
    const l = launches[0];
    return {
      difficulty,
      fireS: l ? l.atS : -1,
      leaderRelFromM: l ? l.targetArc - tun.from : 0,
      tunnelM: tun.to - tun.from,
      heldS: bot.combat.counts.skyHoldTicks * DT,
      hit: l ? l.hitsAfter > l.hitsBefore : false,
      botRelFromM: botRel,
    };
  } finally {
    session.dispose();
  }
}

// ------------------------------------------------------------------ (c) defend

export interface SkyDefendResult {
  difficulty: BotDifficulty;
  item: "flares" | "smoke" | "none";
  /** Combat press counts of the defender. */
  flares: number;
  smoke: number;
  /** The missile came down on the defender (a direct hit counted). */
  hit: boolean;
  /** Seconds from the press to the first flare / smoke press; -1 = never. */
  reactionS: number;
  launched: boolean;
}

/**
 * The defender, a bot in the lead on the oval's straight, has `item` (or none); a shooter 90 m behind (an external racer coasting
 * at the same speed) fires a Skyhammer at it.
 */
export async function runSkyDefend(
  ctx: Ctx,
  difficulty: BotDifficulty,
  item: "flares" | "smoke" | "none",
): Promise<SkyDefendResult> {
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
    place(1, track.nearest(session.racers[0]!.position).progress * L - 90, 25);
    if (item !== "none") d.giveItemTo(0, item);
    d.giveItemTo(1, "skyhammer");
    d.pressUseItem(1, "primary");
    const launches: SkyLaunch[] = [];
    let t = 0;
    watchLaunches(session, launches, () => t);
    d.advance(DT);
    t += DT;
    let first = -1;
    while (t < 9) {
      d.setRacerInput(1, { throttle: 0.5 });
      d.advance(DT);
      t += DT;
      settle(session, launches);
      if (first < 0 && (bot.combat.counts.flares > 0 || bot.combat.counts.smoke > 0)) first = t;
    }
    const l = launches[0];
    return {
      difficulty,
      item,
      flares: bot.combat.counts.flares,
      smoke: bot.combat.counts.smoke,
      hit: l ? l.hitsAfter > l.hitsBefore : false,
      reactionS: first,
      launched: launches.length > 0,
    };
  } finally {
    session.dispose();
  }
}

// ------------------------------------------------------------------ (d) solo

export interface SkySoloResult {
  launches: number;
  /** The charge is still mounted at the end. */
  kept: boolean;
  /** How many times the bot's Primary press was counted for the item. */
  presses: number;
  seconds: number;
}

/** A lone bot holding a Skyhammer drives `seconds` of a race with nobody to shoot at: no press, no launch, the charge kept. */
export async function runSkySolo(ctx: Ctx, difficulty: BotDifficulty, seconds = 40): Promise<SkySoloResult> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "solo", control: "ai", carClass: "striker", ai: { difficulty } }],
  });
  try {
    const d = session.debug;
    d.reset({ laps: 3 });
    const launches: SkyLaunch[] = [];
    let t = 0;
    watchLaunches(session, launches, () => t);
    d.giveItemTo(0, "skyhammer");
    while (t < seconds) {
      d.advance(DT);
      t += DT;
    }
    const bot = session.botOf(0)!;
    return {
      launches: launches.length,
      kept: d.snapshot().racers[0]!.loadout.roof?.id === "skyhammer",
      presses: bot.combat.counts.byItem.skyhammer ?? 0,
      seconds: t,
    };
  } finally {
    session.dispose();
  }
}
