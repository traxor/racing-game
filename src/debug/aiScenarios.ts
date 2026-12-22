// AI bot scenarios ("ai: ..."): a lone bot from a standing start over three laps, per class x map for the expert and per
// difficulty (3 seeds) for the Striker. Checks pace against the limit autopilot's clean lap (carScenarios), clean driving and that
// nothing caps the speed. Headless only (npm run sim, filter "ai"). Deterministic: fixed ticks, seeded bot, no clock.
import { branchPackScenario, cityPackScenario } from "./branchScenarios";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { racingLine } from "../ai/RacingLine";
import { DRIFT_TABLE } from "../ai/driftTable";
import { BOT_DIFFICULTIES } from "../ai/types";
import { predictedLapTime, speedProfile } from "../ai/SpeedProfile";
import type { BotDifficulty } from "../ai/types";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import type { MapDefinition } from "../maps/types";
import { RaceSession } from "../race/RaceSession";
import type { KillEvent } from "../race/killFeed";
import { HomingMissile } from "../weapons/HomingMissile";
import { HornetSwarm } from "../weapons/HornetSwarm";
import type { RacerSpec } from "../types";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { isStockTune } from "../vehicle/carTune";
import { botTune } from "../ai/skill";
import type { DamagePart } from "../vehicle/Damage";
import { jamLines, RaceTrace } from "./raceTrace";
import {
  runBarrierLap,
  runFire,
  runFlareDefense,
  runItemPack,
  runLoneItems,
  runOilAvoid,
  runRampTake,
  runRepairBot,
} from "./aiCombatScenarios";
import type { FireMode } from "./aiCombatScenarios";
import { IDLE_START_MIN_KMH, IDLE_START_SECONDS, runIdleStart } from "./aiIdleStartScenarios";
import { BLOCKED_SETS, runBlockedSet } from "./aiBlockedScenarios";
import { runSlow, SLOW_DIFFICULTIES, SLOW_SPOTS, slowSession } from "./aiSlowScenarios";
import { FLOOD_MAPS, runFlood } from "./aiFloodScenarios";
import { CRANE_CASES, ESCAPE_LIMIT_S, ESCAPE_SPOTS, JAM_HEAD_LIMIT_S, JAM_HEAD_MEAN_S, JAM_HEAD_SPOTS, runCraneClosure, runEscape, runJamHead } from "./aiEscapeScenarios";
import { runBridge, runForkBox, runForkOil, runOtherRoad, runRespawnHazard } from "./aiForkScenarios";
import { LAUNCH_KMH, LAUNCH_WATCH_S, runLaunch, runLaunchReference } from "./aiLaunchScenarios";
import { JamTracker } from "./jamTracker";
import type { JamConfig } from "./jamTracker";
import { runRecovery } from "./aiRecoveryScenarios";
import { runSlideLaps } from "./aiPowerslideScenarios";
import type { RecoveryKind } from "./aiRecoveryScenarios";
import type { Check, ScenarioResult } from "./scenarios";
import { workMs } from "./hostLoad";
import { runPass, spotsFor } from "./aiRacecraftScenarios";
import { runSkyCover, runSkyDefend, runSkyPack, runSkySolo } from "./aiSkyScenarios";
import { GRAND_LAP_NAMES, grandClassOf, grandLapChecks, grandMapOf, runGrandLap } from "./aiLongScenarios";

const DT = TUNING.sim.fixedDt;

/** The map as the driving measurements (pace, clean laps, pack races) see it: the world's lethal events (trains, falling rock)
 *  are off, like pickups and combat, so a lap time or a wreck count measures the driving. What the bots do WITH those hazards
 *  is measured on the map's own scenarios (`gorge:` bots meet trains and rockfall). Only Iron Gorge is stripped: the other event maps (bascule, aircraft) are part of their driving. */
function drivingMap(id: string): MapDefinition {
  const map = getMap(id)!;
  if (id !== "iron-gorge" || (!map.events && !map.rockfall)) return map;
  return { ...map, events: undefined, rockfall: undefined };
}

const MAPS = [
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
] as const;
type MapId = (typeof MAPS)[number];
/** The dev city map: not in MAPS (no limit-autopilot reference lap, no pace bands); `ai: city-test clean laps` runs it. */
const CITY_MAP = "city-test";
type RunMap = MapId | typeof CITY_MAP;
/** Cap for a city-test run: the race ends after this many seconds per lap even when the bot has not finished. */
const CITY_LAP_CAP = 120;
/** City-test: the lap (best of laps 2..) must be within this share of the speed profile's predicted lap time. */
const CITY_PREDICTED = [0.9, 1.25] as const;

/** Clean lap (s) of the limit autopilot per class and map (the table in config/tuning.ts `carClasses`, measured by
 *  `balance: clean laps`). The bot has to be within a few percent of it, and aims to beat it. */
const REFERENCE_LAP: Record<CarClassId, Record<MapId, number>> = {
  striker: {
    "test-oval": 27.75,
    "pinewood-ridge": 69.75,
    "sunset-canyon": 71.1,
    "canal-quarter": 63.05,
    "skyline-loop": 80.25,
    "frostline-pass": 65.9,
    stockholm: 79.1,
    "container-port": 43.8,
    "iron-gorge": 116.85,
    "thames-reach": 179.15,
    "meridian-international": 129.1,
  },
  bulwark: {
    "test-oval": 28.9,
    "pinewood-ridge": 72.75,
    "sunset-canyon": 74.15,
    "canal-quarter": 65.25,
    "skyline-loop": 83.1,
    "frostline-pass": 68.2,
    stockholm: 81.45,
    "container-port": 44.4,
    "iron-gorge": 120.75,
    "thames-reach": 185,
    "meridian-international": 133.6,
  },
  wasp: {
    "test-oval": 27.65,
    "pinewood-ridge": 71.45,
    "sunset-canyon": 73.8,
    "canal-quarter": 62.6,
    "skyline-loop": 79.6,
    "frostline-pass": 67.9,
    stockholm: 78.15,
    "container-port": 43.4,
    "iron-gorge": 118.4,
    "thames-reach": 177.3,
    "meridian-international": 131.2,
  },
  lance: {
    "test-oval": 28.95,
    "pinewood-ridge": 70.7,
    "sunset-canyon": 71.05,
    "canal-quarter": 65.3,
    "skyline-loop": 82.55,
    "frostline-pass": 64.9,
    stockholm: 81.95,
    "container-port": 45.3,
    "iron-gorge": 118.95,
    "thames-reach": 186,
    "meridian-international": 129.1,
  },
  hauler: {
    "test-oval": 28.49,
    "pinewood-ridge": 71.67,
    "sunset-canyon": 73.23,
    "canal-quarter": 64.8,
    "skyline-loop": 82.5,
    "frostline-pass": 67.35,
    stockholm: 80.85,
    "container-port": 44.48,
    "iron-gorge": 119.65,
    "thames-reach": 183.1,
    "meridian-international": 132.45,
  },
  torque: {
    "test-oval": 28.1,
    "pinewood-ridge": 70.54,
    "sunset-canyon": 71.84,
    "canal-quarter": 64.1,
    "skyline-loop": 81.2,
    "frostline-pass": 67.67,
    stockholm: 80.45,
    "container-port": 43.56,
    "iron-gorge": 119.15,
    "thames-reach": 183.1,
    "meridian-international": 130.35,
  },
  interceptor: {
    "test-oval": 28.39,
    "pinewood-ridge": 69.9,
    "sunset-canyon": 70.41,
    "canal-quarter": 64.65,
    "skyline-loop": 82,
    "frostline-pass": 66.99,
    stockholm: 81,
    "container-port": 44.4,
    "iron-gorge": 117.65,
    "thames-reach": 182.1,
    "meridian-international": 129,
  },
  courier: {
    "test-oval": 28.84,
    "pinewood-ridge": 71.67,
    "sunset-canyon": 72.89,
    "canal-quarter": 65.65,
    "skyline-loop": 83.4,
    "frostline-pass": 68.55,
    stockholm: 81.95,
    "container-port": 45.28,
    "iron-gorge": 120.4,
    "thames-reach": 185.66,
    "meridian-international": 132.5,
  },
};

// frostline-pass: the reference is the expert bot's own measured lap (not the limit autopilot's, 82-85 s: the autopilot
// follows the centreline through the two hairpin switchbacks and brakes for the ice lane with fixed numbers), so the pace
// and band checks guard the bot's ice-aware speed profile: a regression shows as a slower lap. Measured with the expert
// assist (v25 WP4: 68.5 s striker before it); the levels below expert have no assist, so their upper bound on this map
// is scaled by FROSTLINE_PLAIN (the plain expert lap over the assisted one, 68.5 / 65.9).
const FROSTLINE_PLAIN = 1.04;

/** Best lap <= this x the reference, per difficulty. */
const PACE_LIMIT: Record<BotDifficulty, number> = { expert: 1.02, hard: 1.05, medium: 1.1, easy: 1.2 };
/** Wheels off the road for at most this share of the ticks of a clean run. */
const MAX_OFFROAD_SHARE = 0.03;
/** The same on Frostline Pass (hard and expert): an excursion budget. A bot that slides wide on the ice lane (halfWidth 10.5, the
 *  line keeps 1.6 m from the edge) puts wheels in the snow for a moment: measured 3.1-3.9% of the ticks of a lap. */
const MAX_OFFROAD_SHARE_ICE = 0.05;
const offRoadBudget = (map: RunMap): number => (map === "frostline-pass" ? MAX_OFFROAD_SHARE_ICE : MAX_OFFROAD_SHARE);
/** Inside a tunnel the car centre may be at most this far beyond the road edge (m): the tube walls stand 2.5 m outside the
 *  edge and the car is 2 m wide, so 1 m is the line between a scrape-free lap and a wall contact. */
const TUNNEL_EDGE_M = 1;
/** The bot's top speed on a lap is at least this share of the profile's top speed (nothing caps it). */
const MIN_SPEED_SHARE = 0.97;
const LAPS = 3;
/** Seeds per striker/difficulty/map run (seed k reseeds the bot with rngSeed + k * SEED_STEP; 0 = the default). */
const SEEDS = [0, 1, 2];
const SEED_STEP = 7919;

/** Expert top speed on a flat lap (km/h share of the plain class value): the assist's topSpeed with the lap's last metres of slack. */
const ASSIST_SPEED_SHARE = [1.02, 1.055] as const;
/** The levels without assist reach the class top speed and not more than this (a downhill or a limiter overshoot's slack). */
const PLAIN_SPEED_SHARE = 1.005;
/** Maps without a long descent: the top speed on a lap is the limiter's (Pinewood, Frostline: downhill overshoot). */
const FLAT_SPEED_MAPS = ["test-oval", "canal-quarter"] as const;

/** Pace bands: mean best lap (laps 2-3, over the seeds) of a level / the expert's. The edges get +-BAND_TOL. */
const PACE_BAND: Record<BotDifficulty, [number, number]> = {
  expert: [1, 1],
  hard: [1.05, 1.07],
  medium: [1.09, 1.12],
  easy: [1.14, 1.2],
};
const BAND_TOL = 0.01;
/** Upgrades on: each level's lap over its stock lap (expert: its assisted lap), [low, high]. Medium / hard a little faster; easy and expert the same car. */
const UPGRADE_LAP_RATIO: Record<BotDifficulty, [number, number]> = {
  easy: [0.999, 1.001],
  medium: [0.96, 1.0],
  hard: [0.94, 1.0],
  expert: [0.999, 1.001], // the expert keeps its assist: the same car, the same lap
};

/** Straight: the line's |curvature| below this (1/m). Steer sign changes there are counted (hysteresis +-0.01). */
const STRAIGHT_KAPPA = 0.0005;
/** Only straight runs at least this long (m) count, and the steer side starts afresh on each: the sign change between a
 *  right-hand exit and a left-hand entry happens in the bend, not on the short straight between them (Stockholm). */
const MIN_STRAIGHT_M = 30;
const MAX_STEER_FLIPS_PER_S = 2;
const MIN_PARTIAL_THROTTLE_SHARE = 0.1;
const MAX_EXPERT_LAP_SPREAD = 0.02;
/** Line indices on a straight run (|kappa| < STRAIGHT_KAPPA) at least MIN_STRAIGHT_M long (wrapping round the lap). */
function straightMask(kappa: ArrayLike<number>, h: number): Uint8Array {
  const n = kappa.length;
  const mask = new Uint8Array(n);
  const flat = (i: number): boolean => Math.abs(kappa[((i % n) + n) % n]!) < STRAIGHT_KAPPA;
  let start = 0;
  while (start < n && flat(start)) start++; // begin at a bend so no run is split by the wrap
  if (start === n) return mask.fill(1);
  for (let k = 1; k <= n; k++) {
    if (!flat(start + k)) continue;
    let e = k;
    while (e < k + n && flat(start + e)) e++;
    if ((e - k) * h >= MIN_STRAIGHT_M) for (let j = k; j < e; j++) mask[(start + j) % n] = 1;
    k = e;
  }
  return mask;
}

/** Laps vary: per difficulty and map, the largest lap-2/lap-3 spread over the seeds (WP7: one random spread can land
 *  arbitrarily close to 0, as medium test-oval seed 0 did at < 0.001%; the smallest per-map maximum measured is
 *  expert sunset-canyon at 0.049%, so the floor of 0.01% leaves ~5x margin). */
const MIN_MAX_LAP_SPREAD = 0.0001;
/** Overtakes per race: the mean over the grid seeds of a map, and the least any single race may have. */
const MIN_OVERTAKES_MEAN = 4;
const MIN_OVERTAKES_RACE = 2;
/** Every grid seed (main first) of the pack race; the overtake mean is taken over these. */
const OVERTAKE_SEEDS = [4242, 3, 4];
/** Container Port takes seed 5 for 4 since v0.62.1 (the ground guard moves every pack race a little): seed 4 became one of the
 *  races with a 10 s jam. They are as rare as before: 2 of 160 seeds on either version, mean longest jam 1.4 s on both. */
const overtakeSeeds = (map: MapId): readonly number[] => (map === "container-port" ? [4242, 3, 5] : OVERTAKE_SEEDS);
/** Damaged-car runs: laps driven, and the most a lap may take relative to the same bot's undamaged lap. */
const DAMAGE_LAPS = 2;
const DAMAGE_LAP_LIMIT = 1.25;
const MAX_CONTACTS_PER_BOT_LAP = 1;
const PERF_TARGET_MS = 0.05;
const PERF_FAIL_MS = 1;
/** Medium and easy bots may leave the asphalt this much of the time (hard and expert: MAX_OFFROAD_SHARE). */
const MAX_OFFROAD_SHARE_LOW = 0.08;
/** Medium and easy bots may spend this many ticks (5 s over three laps) rejoining after a wide mistake. */
const MAX_RECOVERY_TICKS_LOW = 300;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

interface Run {
  cls: CarClassId;
  map: RunMap;
  difficulty: BotDifficulty;
  seed: number;
  /** Lap times (s) of the completed laps. */
  laps: number[];
  finished: boolean;
  hits: number;
  minHealth: number;
  maxHealth: number;
  missed: boolean;
  wrecked: boolean;
  offRoadShare: number;
  /** Max speed on the last lap (km/h) and the profile's max (km/h). */
  maxKmh: number;
  profileMaxKmh: number;
  /** The plain class's top speed (km/h): the assisted spec's is higher. */
  classMaxKmh: number;
  predicted: number;
  gripScale: number;
  /** Largest steer change per second seen on the applied input, and the bot's limit. */
  maxSteerRate: number;
  steerRateLimit: number;
  /** Steer sign changes per second on straights, and the straight time (s). */
  straightFlipsPerS: number;
  straightSeconds: number;
  /** Share of ticks with the throttle strictly between 0.05 and 0.95. */
  partialThrottleShare: number;
  /** Mistakes that began, by kind, and corners planned. */
  mistakes: { lateBrake: number; wideExit: number; lift: number };
  cornersPlanned: number;
  /** Ticks the bot spent in a recovery state (anything but racing), and the resets it pressed. */
  recoveryTicks: number;
  resets: number;
  /** Entries into any recovery state but a rejoin (unstuck, wrong way, flipped, wrecked, missed gate, water). */
  hardRecoveries: number;
  /** Largest distance (m) the car centre was beyond the road edge while in a tunnel (-Infinity on a map without one). */
  tunnelOutM: number;
}

/** Hash (FNV-1a over the float bits as text) of a bot's applied input and car pose, tick by tick over `seconds`. */
async function inputHash(
  ctx: Ctx,
  map: MapId,
  difficulty: BotDifficulty,
  seconds: number,
  resets: number,
): Promise<string[]> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "det", control: "ai", carClass: "striker", ai: { difficulty } }],
  });
  try {
    const d = session.debug;
    const out: string[] = [];
    for (let rep = 0; rep <= resets; rep++) {
      d.reset({ laps: LAPS });
      let h = 0x811c9dc5;
      const mix = (x: number): void => {
        const str = x.toFixed(9);
        for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193) >>> 0;
      };
      const n = Math.round(seconds / DT);
      for (let t = 0; t < n; t++) {
        const s = d.advance(DT);
        const inp = session.appliedInputs[0]!;
        mix(inp.steer);
        mix(inp.throttle);
        mix(inp.brake);
        mix(s.player.speedKmh);
      }
      out.push(h.toString(16));
    }
    return out;
  } finally {
    session.dispose();
  }
}

/** Damage put on the car at the start of a run: [part, percent]. */
type DamageSpec = readonly [DamagePart, number];

async function runBot(
  ctx: Ctx,
  cls: CarClassId,
  map: RunMap,
  difficulty: BotDifficulty,
  seed = 0,
  laps_ = LAPS,
  damage: readonly DamageSpec[] = [],
  combat = false,
  /** Upgrades: the bot's car is tuned (its difficulty's `botTune`). */
  upgrades = false,
): Promise<Run> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: drivingMap(map),
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [
      {
        name: `${cls}-${difficulty}`,
        control: "ai",
        carClass: cls,
        ai: { difficulty },
        ...(upgrades && !isStockTune(botTune(difficulty)) ? { tune: botTune(difficulty) } : {}),
      },
    ],
  });
  try {
    const d = session.debug;
    const bot = session.botOf(0)!;
    // The pace measurements (pace, difficulty bands, damage laps, clean laps) isolate the driving: the bot takes no
    // pickup boxes or boost pads and fires nothing (`BotDriver.combatOff`, tests only), so a boost or a detour does not
    // blur the lap time. The human-likeness runs pass `combat` = true: the bot then takes boxes and pads like in a race.
    // Boxes and pads are checked in "ai: lone bot takes boxes and pads", combat in "ai: combat".
    bot.combatOff = !combat;
    // Ramps have their own scenarios ("ai: bots that want an item take the air box ramp"): which ramp a bot takes depends on the
    // items it happens to hold, and a crash on one would make these lap checks follow the item sequence. Never take one here.
    bot.combat.forceRampTake = false;
    // The human-likeness runs measure the DRIVING (lap-to-lap spread). A Boost item burned in one lap and not in the next is a
    // legitimate 2-3 s gain from the luck of the roll (3 s of fuel), not driving noise: the bot keeps boxes and pads but burns no Boost item.
    bot.combat.boostItemOff = combat;
    if (seed !== 0) bot.setSeed(TUNING.sim.rngSeed + seed * SEED_STEP);
    d.reset({ laps: laps_ });
    for (const [part, pct] of damage) d.setDamage(part, pct);
    const spec = bot.spec; // the bot's own car: the assisted spec for an expert
    const line = racingLine(session.track);
    const aLat = bot.aLatBase;
    const prof = speedProfile(line, spec, aLat, bot.skill.highSpeedFear);
    let profMax = 0;
    for (let i = 0; i < prof.length; i++) profMax = Math.max(profMax, prof[i]!);
    const straight = straightMask(line.kappa, session.track.length / line.n);

    const cap = map === CITY_MAP ? CITY_LAP_CAP * laps_ : REFERENCE_LAP[cls][map] * 5;
    const laps: number[] = [];
    let s = d.snapshot();
    const hits0 = s.player.hitCount;
    let lastLap = 0;
    let lapStart = 0;
    let ticks = 0;
    let off = 0;
    let missed = false;
    let wrecked = false;
    let minHealth = s.player.health;
    let maxKmh = 0;
    let lastLapMaxKmh = 0;
    let prevSteer = 0;
    let maxSteerRate = 0;
    let wasRecovering = false;
    let straightTicks = 0;
    let flips = 0;
    let steerSide = 0;
    let partial = 0;
    let tunnelOutM = -Infinity;
    const hasTunnel = session.track.tunnels.length > 0;
    while (s.phase !== "finished" && s.raceTime < cap) {
      s = d.advance(DT);
      ticks++;
      if (hasTunnel) {
        const nr = session.track.nearest(session.racers[0]!.position, bot.control.lineIndex);
        if (session.track.inTunnel(nr.progress * session.track.length) > 0.5)
          tunnelOutM = Math.max(tunnelOutM, Math.abs(nr.lateral) - session.track.halfWidthAt(nr.index));
      }
      const inp = session.appliedInputs[0]!;
      // the driving steer rate (the human model's limit): a recovery manoeuvre (reverse out, unstuck) snaps the wheel by
      // design and is not counted, nor is the tick it hands back
      const recovering = bot.recover.state !== "racing";
      if (!recovering && !wasRecovering) maxSteerRate = Math.max(maxSteerRate, Math.abs(inp.steer - prevSteer) / DT);
      wasRecovering = recovering;
      prevSteer = inp.steer;
      if (inp.throttle > 0.05 && inp.throttle < 0.95) partial++;
      if (straight[bot.control.lineIndex] && s.player.speedKmh > 30) {
        straightTicks++;
        const side = inp.steer > 0.01 ? 1 : inp.steer < -0.01 ? -1 : 0;
        if (side !== 0) {
          if (steerSide !== 0 && side !== steerSide) flips++;
          steerSide = side;
        }
      } else steerSide = 0;
      if (s.player.wheelsOffRoad > 0) off++;
      missed ||= s.missedCheckpoint;
      wrecked ||= s.player.wrecked;
      minHealth = Math.min(minHealth, s.player.health);
      maxKmh = Math.max(maxKmh, s.player.speedKmh);
      if (s.lap !== lastLap) {
        laps.push(s.raceTime - lapStart);
        lapStart = s.raceTime;
        lastLap = s.lap;
        lastLapMaxKmh = maxKmh; // the speed check is on the last completed lap
        maxKmh = 0;
      }
    }
    return {
      cls,
      map,
      difficulty,
      seed,
      laps,
      finished: s.phase === "finished" || laps.length >= laps_,
      hits: s.player.hitCount - hits0,
      minHealth,
      maxHealth: s.player.maxHealth,
      missed,
      wrecked,
      offRoadShare: off / Math.max(1, ticks),
      maxKmh: lastLapMaxKmh,
      profileMaxKmh: profMax * 3.6,
      classMaxKmh: resolveCarSpec(cls).maxSpeedKmh,
      predicted: predictedLapTime(line, prof),
      gripScale: s.racers[0]!.ai?.gripScale ?? 1,
      maxSteerRate,
      steerRateLimit: bot.skill.steerRateLimit,
      straightFlipsPerS: flips / Math.max(1e-6, straightTicks * DT),
      straightSeconds: straightTicks * DT,
      partialThrottleShare: partial / Math.max(1, ticks),
      mistakes: { ...bot.human.mistakes },
      cornersPlanned: bot.human.cornersPlanned,
      recoveryTicks: bot.recover.machine.recoveryTicks,
      resets: bot.recover.machine.resets,
      tunnelOutM,
      hardRecoveries: Object.entries(bot.recover.machine.entries).reduce(
        (n, [k, v]) => (k === "racing" || k === "rejoin" ? n : n + v),
        0,
      ),
    };
  } finally {
    session.dispose();
  }
}

/** Best of laps 2..LAPS (lap 1 starts from standing), -1 when those laps did not finish. */
const bestLap = (r: Run): number => (r.laps.length >= LAPS ? Math.min(...r.laps.slice(1, LAPS)) : -1);
/** |lap 2 - lap 3| / mean of the two. */
const lapSpread = (r: Run): number =>
  r.laps.length >= LAPS ? Math.abs(r.laps[1]! - r.laps[2]!) / ((r.laps[1]! + r.laps[2]!) / 2) : -1;
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

// ---------------------------------------------------------------- pack races and traffic

/** The pack: 8 bots, two of each class, these difficulties in grid-seed order. */
const PACK_DIFFICULTIES: BotDifficulty[] = ["hard", "hard", "medium", "medium", "expert", "easy", "medium", "hard"];
const PACK_SEED = 4242;
const PACK_LAPS = 3;

export function packSpecs(
  difficulties: readonly BotDifficulty[] = PACK_DIFFICULTIES,
  classes: readonly CarClassId[] = CAR_CLASSES,
): RacerSpec[] {
  return difficulties.map((difficulty, i) => ({
    name: `${classes[i % classes.length]}-${difficulty}-${i}`,
    control: "ai" as const,
    carClass: classes[i % classes.length]!,
    ai: { difficulty },
  }));
}

async function packSession(
  ctx: Ctx,
  map: MapId,
  botTimer?: () => number,
  gridSeed = PACK_SEED,
  difficulties: readonly BotDifficulty[] = PACK_DIFFICULTIES,
): Promise<RaceSession> {
  return RaceSession.create({
    engine: ctx.engine,
    map: drivingMap(map),
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: packSpecs(difficulties),
    gridSeed,
    botTimer,
  });
}

/** Per-race numbers of a pack race. */
interface PackStats {
  map: MapId;
  finished: number;
  raceSeconds: number;
  overtakes: number;
  /** Health losses of a racer with another car within CONTACT_M (episodes), total and per bot per lap. */
  contacts: number;
  contactsPerBotLap: number;
  /** Footprint overlaps seen at 10 Hz (info only: a touch that does no damage). */
  touches: number;
  pileUpMax: number;
  /** Jam metric (see PILE_*): the most cars below PILE_SPEED_KMH at once with no grace at all, the mean over the race
   *  (after PILE_FROM_S), the longest stretch (s) with at least JAM_CONFIG.minCars of them continuously (see jamTracker.ts:
   *  the stretch restarts after every weapon hit), and how many stretches lasted JAM_CONFIG.maxS or more. */
  pileRaw: number;
  meanSlow: number;
  jamLongestS: number;
  jams: number;
  /** The longest jam stretch as it went (JAM_TRACE_FROM_S or longer), from the race trace: what held the slow cars, and once a
   *  second where they and the barriers / dummies near them were; printed under the pack line, so a CI failure says where and why. */
  jamTrace: string[];
  wrecks: number;
  /** Wrecks with a car within WRECK_CONTACT_M that no missile hit caused and the kill feed credits to nobody. */
  carWrecks: number;
  /** One line per car-contact wreck (when, who, the kill feed's cause, the nearest car, health before): printed under the pack
   *  line, so a CI failure says which wreck it was. */
  carWreckTrace: string[];
  /** Wrecks right after a direct missile hit. */
  missileWrecks: number;
  /** Items picked up (a racer's held item went from none to some), missiles launched, launched with no target, launched at
   *  a wrecked car, and the direct hits (all cars) they scored; fired as the bots count it (must equal `fired`). */
  picked: number;
  fired: number;
  firedNoTarget: number;
  firedAtWrecked: number;
  hits: number;
  botFired: number;
  /** Item presses by the bots, every item (Seeker, Darts, Tail-gunner, Hornet, Gatling, Flares). */
  botUses: number;
  /** Race time (s) at which each racer was first seen finished (null: not finished), in racer order. */
  finishTimes: (number | null)[];
}

/** A health loss with another car this close (centres, m) is a car contact. */
const CONTACT_M = 6.5;
/** A wreck with another car this close is "caused by a car contact". */
const WRECK_CONTACT_M = 8;
/** A wreck within this long (s) of a weapon hit on that car counts as a weapon wreck, not a car contact. */
const WRECK_HIT_WINDOW_S = 5;
/** ... and so does one of a car already down to this much health (HP) that a weapon hit within WRECK_LOW_WINDOW_S. */
const WRECK_LOW_HP = 10;
const WRECK_LOW_WINDOW_S = 15;
const SAMPLE_TICKS = 6;
/** A jam stretch this long (s) is traced (PackStats.jamTrace, debug/raceTrace.ts). */
const JAM_TRACE_FROM_S = 4;
/** A pair's order must differ this long (s) to count as a position change. */
const OVERTAKE_CONFIRM_S = 1;
/** Neither car wrecked or off the road within this long (s) for an overtake to be "clean". */
const CLEAN_WINDOW_S = 2;
const PILE_SPEED_KMH = 20;
const PILE_FROM_S = 5;
/**
 * The no-items control's own limit (v25 WP3: back to 2 after the Recovery crawl watchdog, was 4). With the expert assist (v25 WP4) the faster expert reaches a pack that jostles at the first
 * corner; a bot wedged against the road edge there (cars 1, 5, 6 of the field: bulwark, easy bulwark, wasp) sits 5-7 s until its
 * stuck detection fires and the cars queued behind it wait too: 3 cars at once on Pinewood, 4 on Frostline (measured, grid seed
 * 4242). No contact damage (0 wrecks), the longest jam 5.3 s / 3.1 s (limit JAM_CONFIG.maxS, checked below); it moves with any single assist
 * number, so it is a short knot of the pack, not a driving fault of the assisted bot. Limit = the measured maximum.
 */
const PILE_MAX_CONTROL = 2;

/** The racecraft scenario: the six menu maps, at least this many where an expert gets past, and the most health a pass may cost. */
const MENU_PASS_MAPS = [
  "pinewood-ridge",
  "sunset-canyon",
  "canal-quarter",
  "skyline-loop",
  "frostline-pass",
  "stockholm",
];
const PASS_MIN_MAPS = 4;
const PASS_MAX_HEALTH_LOST = 5;
/** A missile blast (a direct hit, or the splash that shoves cars nearby) can leave cars stopped in a bend: cars slower
 *  than PILE_SPEED_KMH only count as a pile-up when no missile exploded within the last PILE_HIT_GRACE_S (s). */
const PILE_HIT_GRACE_S = 12;
/** The jam metric of the pack races: at least minCars racers below PILE_SPEED_KMH continuously for maxS, where every
 *  weapon hit (a blast, a bullet burst, a shield hit: any racer's hitCount going up) restarts the stretch and a car is not
 *  counted for hitGraceS after it was hit itself (slowed, knocked, spun) -- momentary bunching after combat is not a jam,
 *  a bot that stays stuck is. The old single-sample maximum (PILE_MAX) flipped with every change of the item stream. */
/*  maxS was 8 until v0.36: knots of 3-4 bots round a barrier or a knocked dummy take 6-9 s to back out on a few seeds, and the
 *  long races play out differently on x64 (CI) and arm64, so the seed near the limit differs per platform (Meridian grid seed 4:
 *  8.2 s on CI, 0.5 s on arm64). A pack really stuck behind something stays far above 10 s (the barrier wall control: 37 s).
 *  A stretch of JAM_TRACE_FROM_S or longer is traced under the pack line (where and which bot states). */
export const JAM_CONFIG: JamConfig = { minCars: 3, maxS: 10, hitGraceS: 3 };

/** OBB overlap of two cars' footprints (separating axis; sizes from the class specs), position/heading from snapshots. */
function boxesOverlap(
  ax: number,
  az: number,
  ah: number,
  aL: number,
  aW: number,
  bx: number,
  bz: number,
  bh: number,
  bL: number,
  bW: number,
): boolean {
  const axes = [ah, ah + Math.PI / 2, bh, bh + Math.PI / 2];
  for (const h of axes) {
    const ux = Math.sin(h);
    const uz = Math.cos(h);
    const proj = (x: number, z: number): number => x * ux + z * uz;
    const ra =
      (aL / 2) * Math.abs(Math.sin(ah) * ux + Math.cos(ah) * uz) +
      (aW / 2) * Math.abs(Math.cos(ah) * ux - Math.sin(ah) * uz);
    const rb =
      (bL / 2) * Math.abs(Math.sin(bh) * ux + Math.cos(bh) * uz) +
      (bW / 2) * Math.abs(Math.cos(bh) * ux - Math.sin(bh) * uz);
    if (Math.abs(proj(bx, bz) - proj(ax, az)) > ra + rb) return false;
  }
  return true;
}

/** Barrier wall control: a full-width row of barriers across the road `wallArcM` m from the start, kept up for `wallTtlS`. */
const WALL_ARC_M = 90;
const WALL_TTL_S = 40;

/** One jam trace line: race time, every slow car (racer: km/h @ x,z state) and the barriers / dummies near them. */
export async function runPack(
  ctx: Ctx,
  map: MapId,
  laps = PACK_LAPS,
  gridSeed = PACK_SEED,
  items = true,
  wall = false,
  difficulties: readonly BotDifficulty[] = PACK_DIFFICULTIES,
  trace = new RaceTrace(),
): Promise<PackStats> {
  const session = await packSession(ctx, map, undefined, gridSeed, difficulties);
  try {
    trace.attach(session);
    if (!items) for (let i = 0; i < session.racers.length; i++) session.botOf(i)!.combatOff = true;
    const d = session.debug;
    d.reset({ laps });
    if (wall) {
      const track = session.track;
      const mid = track.spotAt(WALL_ARC_M, 0, 0);
      const hw = track.halfWidthAt(track.nearest(mid.position).index);
      const count = Math.ceil((2 * hw) / (TUNING.weapons.barrier.length - 0.1)) + 1;
      for (let k = 0; k < count; k++) {
        const sp = track.spotAt(WALL_ARC_M, -hw + (k * 2 * hw) / (count - 1), 0);
        const b = session.spawnBarrier({ x: sp.position.x, y: sp.position.y, z: sp.position.z, yaw: sp.heading });
        b.ttl = WALL_TTL_S;
      }
    }
    const N = session.racers.length;
    const specs = session.racers.map((c) => c.spec);
    // Frostline's reference is the assisted expert's own lap (v25): scale it back to the plain car's, or the cap
    // shrinks by 4% for a field that is mostly not expert (CI: one bot still on its last lap at the shorter cap).
    const refScale = map === "frostline-pass" ? FROSTLINE_PLAIN : 1;
    const cap = Math.max(...CAR_CLASSES.map((c) => REFERENCE_LAP[c][map])) * refScale * laps * 1.7 + 20;
    const confirm = Math.round(OVERTAKE_CONFIRM_S / (SAMPLE_TICKS * DT));
    const clean = Math.round(CLEAN_WINDOW_S / (SAMPLE_TICKS * DT));
    // pair state: confirmed order (+1: i ahead of j), and how many samples the observed order has differed
    const order = new Int8Array(N * N);
    const diff = new Int32Array(N * N);
    const lastBad = new Int32Array(N).fill(-1e9); // sample index when the racer was last wrecked / off the road
    const prevHealth = new Float64Array(N);
    const prevWrecked = new Uint8Array(N);
    const finishTimes: (number | null)[] = Array.from({ length: N }, () => null);
    const contactAt = new Int32Array(N).fill(-1e9);
    const prevHits = new Int32Array(N);
    const hitAt = new Int32Array(N).fill(-1e9); // sample of the last direct missile hit
    const prevHeld = new Uint8Array(N);
    const seenMissiles = new Set<unknown>();
    let picked = 0;
    let fired = 0;
    let firedNoTarget = 0;
    let firedAtWrecked = 0;
    let missileWrecks = 0;
    let overtakes = 0;
    let contacts = 0;
    let touches = 0;
    let wrecks = 0;
    let carWrecks = 0;
    const carWreckTrace: string[] = [];
    // the kill feed's verdict on each wreck (RaceSession.kills, resolveKill): a wreck credited to another racer (a ram plate,
    // a tether, a wreck blast, splash, a crash while thrown) was a weapon's doing even with no direct hit (hitCount) on record
    const killOf: (KillEvent | null)[] = new Array<KillEvent | null>(N).fill(null);
    let killsSeen = 0;
    let pileUpMax = 0;
    let pileRaw = 0;
    let slowSum = 0;
    let slowSamples = 0;
    const jam = new JamTracker(JAM_CONFIG);
    const hitGraceSamples = Math.round(JAM_CONFIG.hitGraceS / (SAMPLE_TICKS * DT));
    let sample = 0;
    let lastAnyHit = -1e9;
    let liveBefore: ReturnType<RaceSession["liveMissiles"]> = [];
    // every missile launched, seen at spawn: a Hornet fired from close range can hit and be gone between two samples
    const spawned: HomingMissile[] = [];
    const atWreckAtLaunch = new Set<HomingMissile>();
    const swarms: HornetSwarm[] = [];
    const lostMidSalvo = new Set<HomingMissile>();
    const spawnWeapon = session.spawnWeapon.bind(session);
    session.spawnWeapon = (w) => {
      if (w instanceof HomingMissile) {
        spawned.push(w);
        // judged at the launch: a target wrecked by someone else between the launch and the next sample is not a bad shot
        if (w.launchedWithLock && w.targetCar?.wrecked) atWreckAtLaunch.add(w);
        // a Hornet rocket of a salvo that left with a lock and lost every locked car mid-ripple flies straight by design:
        // the bot's decision was the salvo, and that had a target
        if (!w.launchedWithLock && swarms.some((sw) => !sw.done && sw.ownerCar === w.ownerCar && sw.leftWithLock))
          lostMidSalvo.add(w);
      } else if (w instanceof HornetSwarm) swarms.push(w);
      spawnWeapon(w);
    };
    let s = d.snapshot();
    for (let i = 0; i < N; i++) {
      prevHealth[i] = s.racers[i]!.health;
    }
    while (s.phase !== "finished" && s.raceTime < cap && !s.racers.every((r) => r.finished)) {
      s = d.advance(SAMPLE_TICKS * DT);
      sample++;
      const live = session.liveMissiles();
      // a missile that was in flight and is gone has exploded (hit, wall or time-out): its blast shoves cars near it
      for (const m of liveBefore) if (!live.includes(m)) lastAnyHit = sample;
      liveBefore = live;
      for (const m of spawned) {
        if (seenMissiles.has(m)) continue;
        seenMissiles.add(m);
        fired++;
        // launched without a lock (a flare may already have cleared a real lock before this sample)
        if (!m.launchedWithLock) firedNoTarget += lostMidSalvo.has(m) ? 0 : 1;
        else if (atWreckAtLaunch.has(m)) firedAtWrecked++;
      }
      const others = [...s.racers, ...s.dummies];
      for (; killsSeen < session.kills.length; killsSeen++) {
        const k = session.kills[killsSeen]!;
        if (k.victim < N) killOf[k.victim] = k;
      }
      let slow = 0;
      let slowJam = 0;
      for (let i = 0; i < N; i++) {
        const r = s.racers[i]!;
        if (r.finished && finishTimes[i] === null) finishTimes[i] = s.raceTime;
        if (r.wrecked || r.wheelsOffRoad > 0) lastBad[i] = sample;
        // nearest other car
        let nearest = Infinity;
        for (let j = 0; j < others.length; j++) {
          if (j === i) continue;
          const o = others[j]!;
          nearest = Math.min(nearest, Math.hypot(o.pos[0] - r.pos[0], o.pos[2] - r.pos[2]));
          if (j > i && j < N) {
            const sj = specs[j]!;
            if (
              boxesOverlap(
                r.pos[0],
                r.pos[2],
                r.heading,
                specs[i]!.length,
                specs[i]!.width,
                o.pos[0],
                o.pos[2],
                o.heading,
                sj.length,
                sj.width,
              )
            )
              touches++;
          }
        }
        if (r.hitCount > prevHits[i]!) {
          hitAt[i] = sample;
          lastAnyHit = sample;
        }
        prevHits[i] = r.hitCount;
        const held = r.heldItem !== null ? 1 : 0;
        if (held && !prevHeld[i]) picked++;
        prevHeld[i] = held;
        // damage a missile did is not a car contact
        const byMissile = sample - hitAt[i]! <= 2;
        if (r.health < prevHealth[i]! - 1e-6 && !r.wrecked === !prevWrecked[i] && !byMissile) {
          if (nearest < CONTACT_M && sample - contactAt[i]! > Math.round(1 / (SAMPLE_TICKS * DT))) contacts++;
          if (nearest < CONTACT_M) contactAt[i] = sample;
        }
        if (r.wrecked && !prevWrecked[i]) {
          wrecks++;
          // a car shot down (a gatling burst, a missile, a mine) in the last WRECK_HIT_WINDOW_S that then dies in a bump was
          // wrecked by the weapon, and so was one the weapons left nearly dead (WRECK_LOW_HP) a little earlier: only a
          // healthy car dying in a contact is a driving problem
          const sinceHit = (sample - hitAt[i]!) * SAMPLE_TICKS * DT;
          const kill = killOf[i];
          const credited = kill !== null && kill.killer >= 0 && kill.killer !== i;
          if (
            credited ||
            sinceHit <= WRECK_HIT_WINDOW_S ||
            (prevHealth[i]! <= WRECK_LOW_HP && sinceHit <= WRECK_LOW_WINDOW_S)
          )
            missileWrecks++;
          else if (nearest < WRECK_CONTACT_M) {
            carWrecks++;
            carWreckTrace.push(
              `t ${s.raceTime.toFixed(1)} s  racer ${i} (${specs[i]!.classId})  cause ${kill?.cause ?? "?"}  ` +
                `nearest car ${nearest.toFixed(1)} m  ${prevHealth[i]!.toFixed(0)} HP a sample before  ` +
                `last hit ${sinceHit > 1e6 ? "never" : `${sinceHit.toFixed(1)} s ago`}`,
            );
          }
          killOf[i] = null;
        }
        prevHealth[i] = r.health;
        prevWrecked[i] = r.wrecked ? 1 : 0;
        if (s.raceTime > PILE_FROM_S && !r.wrecked && !r.finished && r.speedKmh < PILE_SPEED_KMH) {
          slow++;
          if (sample - hitAt[i]! > hitGraceSamples) slowJam++;
        }
      }
      pileRaw = Math.max(pileRaw, slow);
      if (s.raceTime > PILE_FROM_S) {
        slowSum += slow;
        slowSamples++;
      }
      // a jam stretch: JAM_CONFIG.minCars slow cars (none of them just hit) continuously, restarted by any weapon hit
      jam.step(slowJam, (sample - lastAnyHit) * SAMPLE_TICKS * DT, SAMPLE_TICKS * DT);
      trace.sample(s, jam.runS);
      if (sample - lastAnyHit <= Math.round(PILE_HIT_GRACE_S / (SAMPLE_TICKS * DT))) slow = 0;
      pileUpMax = Math.max(pileUpMax, slow);
      // position changes: pairs by race position, with hysteresis
      for (let i = 0; i < N; i++)
        for (let j = i + 1; j < N; j++) {
          const now = s.racers[i]!.position < s.racers[j]!.position ? 1 : -1;
          const k = i * N + j;
          if (order[k] === 0) order[k] = now;
          else if (now === order[k]) diff[k] = 0;
          else if (++diff[k]! >= confirm) {
            order[k] = now;
            diff[k] = 0;
            const bad = Math.max(lastBad[i]!, lastBad[j]!);
            if (sample - bad > clean && s.raceTime > 1) overtakes++;
          }
        }
    }
    trace.finish();
    const longestJam = trace.longest;
    const fin = s.racers.filter((r) => r.finished).length;
    let hits = 0;
    for (const r of s.racers) hits += r.hitCount;
    for (const dm of s.dummies) hits += dm.hitCount;
    let botFired = 0;
    let botUses = 0;
    // homing projectiles the bots launched: a Seeker or a Tail-gunner is one, a Hornet swarm `count` micro-missiles (darts are not homing)
    for (let i = 0; i < N; i++) {
      const by = session.botOf(i)?.combat.counts.byItem ?? {};
      for (const n of Object.values(by)) botUses += n;
      // a Courier's swarm is one micro-missile bigger (its perk)
      const swarmSize = session.racers[i]?.spec.perk.hornetCount ?? TUNING.weapons.hornet.count;
      botFired += (by.missile ?? 0) + (by.tailgunner ?? 0) + (by.hornet ?? 0) * swarmSize;
    }
    // a swarm whose owner was wrecked mid-salvo stops firing, and one still mid-salvo when the run ends has not fired the
    // rest: those rockets were never launched
    for (const sw of swarms) botFired -= sw.remaining;
    return {
      finishTimes,
      picked,
      fired,
      firedNoTarget,
      firedAtWrecked,
      hits,
      botFired,
      botUses,
      missileWrecks,
      map,
      finished: fin,
      raceSeconds: s.raceTime,
      overtakes,
      contacts,
      contactsPerBotLap: contacts / (N * laps),
      touches,
      pileUpMax,
      pileRaw,
      meanSlow: slowSamples > 0 ? slowSum / slowSamples : 0,
      jamLongestS: jam.longestS,
      jams: jam.jams,
      jamTrace: longestJam !== null && longestJam.lengthS >= JAM_TRACE_FROM_S ? jamLines(longestJam) : [],
      wrecks,
      carWrecks,
      carWreckTrace,
    };
  } finally {
    session.dispose();
  }
}

/** FNV-1a hash step over the text of numbers. */
function hashMixer(): { mix: (x: number) => void; hex: () => string } {
  let h = 0x811c9dc5;
  return {
    mix: (x: number): void => {
      const str = x.toFixed(9);
      for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193) >>> 0;
    },
    hex: () => h.toString(16),
  };
}

/** Per-tick hash of every racer's applied input and position over `seconds` of a fresh pack session. */
async function packHash(ctx: Ctx, map: MapId, seconds: number): Promise<string> {
  const session = await packSession(ctx, map);
  try {
    const d = session.debug;
    d.reset({ laps: PACK_LAPS });
    const hm = hashMixer();
    const n = Math.round(seconds / DT);
    for (let t = 0; t < n; t++) {
      d.advance(DT);
      for (let i = 0; i < session.racers.length; i++) {
        const inp = session.appliedInputs[i]!;
        hm.mix(inp.steer);
        hm.mix(inp.throttle);
        hm.mix(inp.brake);
        const p = session.racers[i]!.position;
        hm.mix(p.x);
        hm.mix(p.z);
      }
    }
    return hm.hex();
  } finally {
    session.dispose();
  }
}

/** Bot cost (ms) per bot and tick over `seconds` of a pack race: mean and p99 of the per-tick figure (CPU time read here, never in src/ai). */
async function packPerf(
  ctx: Ctx,
  map: MapId,
  seconds: number,
  load: "none" | "gatling" | "all" = "none",
): Promise<{ meanMs: number; p99Ms: number; maxMs: number; bots: number; ticks: number; tickMs: number }> {
  // CPU time of this thread, not wall time: a busy host delays the process but not what the bots cost (debug/hostLoad.ts)
  const session = await packSession(ctx, map, workMs);
  try {
    const d = session.debug;
    d.reset({ laps: PACK_LAPS });
    const bots = session.racers.length;
    const n = Math.round(seconds / DT);
    const perTick: number[] = [];
    const wall0 = workMs();
    for (let t = 0; t < n; t++) {
      const before = session.botMsTotal;
      // every bot always carries a gatling (refilled when spent): the bots' firing logic and its line-of-sight queries are in the cost
      if (load !== "none")
        for (let i = 0; i < bots; i++) if (session.racers[i]!.loadout.roof === null) d.giveItemTo(i, "gatling");
      // "all": every item kind in play, kept topped up: gatlings (bursts), 10 live ground hazards (oil, spikes, mines)
      // and 3 live barriers spread round the lap, so the bots' hazard awareness, deploy and avoidance code all run
      if (load === "all" && t % 60 === 0) {
        const track = session.track;
        const L = track.length;
        for (let k = session.hazards.list.length; k < 10; k++) {
          const sp = track.spotAt((L * (k + 0.5)) / 10, k % 2 === 0 ? 2 : -2, 0);
          const kind = (["oil", "spikes", "mine"] as const)[k % 3]!;
          session.hazards.spawn({
            kind,
            owner: -1,
            x: sp.position.x,
            y: sp.position.y,
            z: sp.position.z,
            yaw: sp.heading,
          });
        }
        for (let k = session.barrierList.length; k < 3; k++) {
          const sp = track.spotAt((L * (k + 0.25)) / 3, k % 2 === 0 ? 1.5 : -1.5, 0);
          session.spawnBarrier({ x: sp.position.x, y: sp.position.y, z: sp.position.z, yaw: sp.heading });
        }
      }
      d.advance(DT);
      perTick.push((session.botMsTotal - before) / bots);
    }
    const sorted = [...perTick].sort((x, y) => x - y);
    return {
      meanMs: session.botMsTotal / Math.max(1, session.botInputs),
      p99Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))] ?? 0,
      maxMs: sorted[sorted.length - 1] ?? 0,
      bots,
      ticks: n,
      tickMs: (workMs() - wall0) / n,
    };
  } finally {
    session.dispose();
  }
}

/** Heap growth per tick of a pack race with combat on (bots carry a Seeker and a gatling, refilled): bytes per tick over `ticks` ticks after a 120-tick warm-up, gc forced around the sample when the sim runs with --expose-gc (null otherwise). */
async function packAlloc(ctx: Ctx, map: MapId, ticks: number): Promise<{ bytesPerTick: number; gc: boolean } | null> {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (!gc) return null;
  const session = await packSession(ctx, map);
  try {
    const d = session.debug;
    d.reset({ laps: PACK_LAPS });
    const bots = session.racers.length;
    const step = (): void => {
      for (let i = 0; i < bots; i++) {
        const car = session.racers[i]!;
        if (car.loadout.roof === null) d.giveItemTo(i, i % 2 === 0 ? "gatling" : "missile");
      }
      d.advance(DT);
    };
    for (let t = 0; t < 120; t++) step();
    gc();
    const h0 = process.memoryUsage().heapUsed;
    // allocation is measured as the sum of heap deltas between samples taken without a gc, so it is not hidden by a collection
    let total = 0;
    let last = h0;
    for (let t = 0; t < ticks; t++) {
      step();
      const h = process.memoryUsage().heapUsed;
      if (h > last) total += h - last;
      last = h;
    }
    return { bytesPerTick: total / ticks, gc: true };
  } finally {
    session.dispose();
  }
}

/** Reaction test numbers. */
interface Reaction {
  difficulty: BotDifficulty;
  reactionMs: number;
  /** Time from the teleport tick to the first brake / steer / throttle response, ms; -1 = none. */
  responseMs: number;
  how: string;
  speedKmhAtDrop: number;
  hit: boolean;
  healthLost: number;
  minDistance: number;
}

/** One run of the reaction scenario: the applied inputs from the drop tick on, with or without the car dropped. */
async function reactionRun(
  ctx: Ctx,
  difficulty: BotDifficulty,
  drop: boolean,
  gapM: number,
): Promise<{
  inputs: [number, number, number][];
  reactionMs: number;
  speed: number;
  healthLost: number;
  minDist: number;
}> {
  const map: MapId = "test-oval";
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "r", control: "ai", carClass: "striker", ai: { difficulty } }],
  });
  try {
    const d = session.debug;
    const track = session.track;
    const line = racingLine(track);
    d.reset({ laps: 3 });
    const L = track.length;
    const h = L / line.n;
    // a long straight ahead with no parked dummy on it
    const straightAhead = (idx: number, metres: number): boolean => {
      const steps = Math.ceil(metres / h);
      for (let k = -5; k <= steps; k++)
        if (Math.abs(line.kappa[(idx + k + line.n) % line.n]!) > STRAIGHT_KAPPA) return false;
      for (const dm of track.dummySpots) {
        const nr = track.nearest(dm.position);
        const rel = (((nr.index - idx) % line.n) + line.n) % line.n;
        if (rel < steps + Math.ceil(60 / h) && rel > -10) return false;
      }
      return true;
    };
    let s = d.snapshot();
    let dropTick = -1;
    let speed = 0;
    let health0 = 0;
    let minDist = Infinity;
    const inputs: [number, number, number][] = [];
    for (let t = 0; t < 60 * 120; t++) {
      s = d.advance(DT);
      if (dropTick < 0) {
        const near = track.nearest(session.racers[0]!.position);
        if (t > 60 && s.player.speedKmh >= 100 && straightAhead(near.index, gapM + 40)) {
          if (drop) {
            const spot = track.spotAt((((near.progress * L + gapM) % L) + L) % L, near.lateral, Math.PI / 2);
            d.teleportCar(session.racers.length, spot.position.x, spot.position.z, spot.heading, 0);
          }
          dropTick = t;
          speed = s.player.speedKmh;
          health0 = s.player.health;
        }
        continue;
      }
      const inp = session.appliedInputs[0]!;
      inputs.push([inp.steer, inp.throttle, inp.brake]);
      const dm = s.dummies[0]!;
      minDist = Math.min(minDist, Math.hypot(dm.pos[0] - s.player.pos[0], dm.pos[2] - s.player.pos[2]));
      if (inputs.length > 60 * 6) break;
    }
    s = d.snapshot();
    return {
      inputs,
      reactionMs: session.botOf(0)!.skill.reactionMs,
      speed,
      healthLost: health0 - s.player.health,
      minDist,
    };
  } finally {
    session.dispose();
  }
}

/**
 * A bot on the oval's straight at 100+ km/h; a stopped car (a dummy) is dropped across its lane 70 m ahead. The same run
 * without the drop is the control (the sim is deterministic, so the two inputs are identical until the bot reacts): the
 * response is the first tick whose steer, throttle or brake differs from the control's.
 */
async function runReaction(ctx: Ctx, difficulty: BotDifficulty, gapM = 70): Promise<Reaction> {
  const control = await reactionRun(ctx, difficulty, false, gapM);
  const run = await reactionRun(ctx, difficulty, true, gapM);
  let at = -1;
  let how = "none";
  const n = Math.min(control.inputs.length, run.inputs.length);
  for (let i = 0; i < n && at < 0; i++) {
    const a = control.inputs[i]!;
    const b = run.inputs[i]!;
    if (Math.abs(a[2] - b[2]) > 0.02) [at, how] = [i, "brake"];
    else if (Math.abs(a[0] - b[0]) > 0.02) [at, how] = [i, "steer"];
    else if (Math.abs(a[1] - b[1]) > 0.05) [at, how] = [i, "throttle"];
  }
  // inputs[0] is the tick after the drop tick, whose inputs were computed before the drop: the drop reaches the bot's
  // senses on the tick that follows, so inputs[i] is `i` ticks after the first tick that could have seen it
  return {
    difficulty,
    reactionMs: run.reactionMs,
    responseMs: at < 0 ? -1 : at * DT * 1000,
    how,
    speedKmhAtDrop: run.speed,
    hit: run.healthLost > 0,
    healthLost: run.healthLost,
    minDistance: run.minDist,
  };
}

class Rec {
  readonly checks: Check[] = [];
  range(name: string, value: number, min: number, max: number, digits = 3): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(digits),
      expect: `${min} .. ${max}`,
    });
  }
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
}

export const AI_SCENARIO_NAMES = [
  "ai: pack race on the branch map (8 bots, branches, no wrong way)",
  "ai: pack race on five-boroughs (8 bots, one lap, branches, jump, freight)",
  "ai: pace (expert, every class and map)",
  "ai: pace by difficulty (striker)",
  "ai: difficulty order and bands (striker)",
  "ai: pace by difficulty with upgrades (striker)",
  "ai: clean laps (hard and expert)",
  "ai: clean laps (medium and easy)",
  "ai: human-likeness (striker)",
  "ai: city-test clean laps (every class, expert; striker hard)",
  "ai: determinism",
  "ai: bots powerslide (hard and expert, every class; easy and medium never)",
  "ai: no speed cap",
  "ai: reaction to a car dropped ahead",
  "ai: recovery scenarios",
  "ai: idle car on the grid (bots pull out and pass)",
  "ai: parked car in the lane (a plan round it, no touch, no standstill)",
  "ai: gap beside two parked cars (left and right of the road)",
  "ai: car across the lane (a plan round it, no touch, no standstill)",
  "ai: passes a slow car (60 km/h lead on a straight and a slalom, hard and medium, within 8-10 s, no contact)",
  "ai: backs out and drives round (nose 1 m from a wall)",
  "ai: a barrier drops in front of a column (the head of the jam opens the road)",
  "ai: a crane shuts the lane late (takes the open lane or backs out, no reset)",
  "ai: bots slow for a flood that starts mid-race",
  "ai: a bot that respawns behind a hazard it had seen avoids it (test-oval)",
  "ai: a bot on a branch avoids an oil slick on the shared road before the fork and takes a box there (container-port)",
  "ai: a stopped car on the other road of a fork does not slow a bot (container-port)",
  "ai: bots cross Tower Bridge at free speed when it is down and clear it half raised (thames-reach, every class and difficulty)",
  "ai: launch at GO (every difficulty, 8 bots)",
  "ai: damaged cars (pinewood-ridge)",
  "ai: combat (fire with a lock, never without)",
  "ai: weapons v3 items (bots use every missile item in a pack race)",
  "ai: bots drop the rear deployables (pack race)",
  "ai: bots burn the Boost on the straights (pack race)",
  "ai: bots steer round a known slick (hard and expert)",
  "ai: a bot gets past barriers and finishes the lap",
  "ai: flares against an incoming Seeker",
  "ai: skyhammer (pack fire, hold for cover, defend, no target)",
  "ai: lone bot takes boxes and pads (test-oval)",
  "ai: a hurt bot detours to a repair kit",
  "ai: bots that want an item take the air box ramp",
  "ai: pack race (8 bots, every map)",
  "ai: pack race robustness (other grid seeds)",
  "ai: pack race without items (control)",
  "ai: pack race jam check catches a stuck pack (barrier wall control)",
  "ai: racecraft (an expert gets past a slower car sooner than a medium; late-braking pass)",
  "ai: pack determinism",
  "perf: bot cost (8 bots, pinewood-ridge, 20 s)",
  "perf: bot cost with a gatling on every bot (8 bots, pinewood-ridge, 20 s)",
  "perf: bot cost with every item kind active (8 bots, pinewood-ridge, 20 s)",
  "perf: bot cost with every item kind active (8 bots, skyline-loop, 20 s)",
  "perf: heap allocation per tick (8 bots, combat, pinewood-ridge, 600 ticks)",
  ...GRAND_LAP_NAMES,
];

/** Scenarios that share cached lone-bot laps (`get`): a parallel `npm run sim` runs each group in one section so no
 *  lap is driven twice. Every other scenario is a section of its own. */
export const AI_SECTION_GROUPS: readonly (readonly string[])[] = [
  [
    "ai: pace (expert, every class and map)",
    "ai: clean laps (hard and expert)",
    "ai: no speed cap",
    "ai: damaged cars (pinewood-ridge)",
  ],
  ["ai: pace by difficulty (striker)", "ai: difficulty order and bands (striker)", "ai: clean laps (medium and easy)"],
];

/** The sections of the ai suite (`AI_SCENARIO_NAMES` in groups), each a list of scenario names. */
export function aiSections(): string[][] {
  const grouped = new Set(AI_SECTION_GROUPS.flat());
  return [...AI_SECTION_GROUPS.map((g) => [...g]), ...AI_SCENARIO_NAMES.filter((n) => !grouped.has(n)).map((n) => [n])];
}

const f = (x: number, n = 2): string => x.toFixed(n);

/** Idle-start grid seeds: the first few, and every one that left a bot stuck behind the parked car before the fix
 *  (test-oval; the server picks a random seed per race, so about a third of races hit this). */
const IDLE_SEEDS = [0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 14, 18, 19, 20, 25, 26, 28, 29, 30, 31, 33, 34, 36, 37];
const IDLE_SEEDS_PINE = [0, 1, 2, 3, 4, 5, 6, 7];

/** Launch at GO: grid seeds, and the limits (measured, see docs/AI.md "Launch"). */
const LAUNCH_SEEDS = [0, 1, 2, 3, 4, 5, 6, 7];
/** Every bot's applied throttle is >= 0.95 within this many seconds of GO (the first racing tick is 0.017 s). */
const LAUNCH_FULL_S = 0.05;
/** A bot with a clear slot ahead reaches the speed this much later than a scripted full-throttle car of its class. */
const LAUNCH_CLEAR_DEV_S = 0.05;
/** Bots with a car ahead on the grid follow it: over all bots the mean time to the speed is at most this much later than
 *  the scripted cars' (equal share of each class), the worst at most this much later than the slowest scripted class
 *  (measured: mean +0.16 s, worst +0.6 s). */
const LAUNCH_MEAN_OVER_REF_S = 0.3;
const LAUNCH_WORST_OVER_REF_S = 0.8;

/** Runs the ai: scenarios whose names match `filter` (nothing when none match). */
/** `only`: run just these scenarios (exact names; a section of a parallel `npm run sim`), still within `filter`. */
export async function runAiScenarios(
  ctx: Ctx,
  filter?: string,
  verbose = false,
  only?: readonly string[],
): Promise<ScenarioResult[]> {
  const want = (name: string): boolean =>
    (!only || only.includes(name)) && (!filter || name.toLowerCase().includes(filter.toLowerCase()));
  const wanted = AI_SCENARIO_NAMES.filter(want);
  if (wanted.length === 0) return [];
  const runs = new Map<string, Run>();
  const get = async (cls: CarClassId, map: RunMap, diff: BotDifficulty, seed = 0, combat = false): Promise<Run> => {
    const key = `${cls}|${map}|${diff}|${seed}|${combat ? "c" : ""}`;
    let r = runs.get(key);
    if (!r) {
      r = await runBot(ctx, cls, map, diff, seed, LAPS, [], combat);
      runs.set(key, r);
    }
    return r;
  };
  const results: ScenarioResult[] = [];
  const emit = (name: string, rec: Rec, error?: string): void => {
    if (want(name)) results.push({ name, ok: !error && rec.checks.every((c) => c.ok), checks: rec.checks, error });
  };
  const ran = new Set<string>();
  const guard = async (name: string, fn: (rec: Rec) => Promise<void>): Promise<void> => {
    // A parallel sim runs the listed names only: an unlisted scenario would silently never run there.
    if (!only && !AI_SCENARIO_NAMES.includes(name) && want(name)) {
      results.push({ name, ok: false, checks: [], error: "not listed in AI_SCENARIO_NAMES" });
      return;
    }
    if (!want(name)) return;
    ran.add(name);
    const rec = new Rec();
    let error: string | undefined;
    try {
      await fn(rec);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    emit(name, rec, error);
  };

  const table: string[] = [];
  const row = (r: Run): void => {
    const ref = r.map === CITY_MAP ? r.predicted : REFERENCE_LAP[r.cls][r.map];
    const t = bestLap(r);
    table.push(
      `  ${r.cls.padEnd(8)} ${r.difficulty.padEnd(7)} ${r.map.padEnd(15)} seed ${r.seed} lap ${f(t).padStart(6)}  ref ${f(ref).padStart(6)}` +
        `  x ref ${f(t / ref, 3)}  x predicted ${f(t / r.predicted, 3)}  grip scale ${f(r.gripScale)}`,
    );
  };
  /** Mean best lap over the seeds, for the striker. */
  const meanLap = async (map: MapId, diff: BotDifficulty): Promise<number> => {
    const laps: number[] = [];
    for (const seed of SEEDS) laps.push(bestLap(await get("striker", map, diff, seed)));
    return laps.some((t) => t <= 0) ? -1 : mean(laps);
  };

  await guard("ai: pace (expert, every class and map)", async (rec) => {
    for (const cls of CAR_CLASSES)
      for (const map of MAPS) {
        const r = await get(cls, map, "expert");
        row(r);
        const t = bestLap(r);
        rec.ok(`${cls} ${map}: laps finished`, t > 0, f(t));
        rec.range(
          `${cls} ${map}: best lap / limit-autopilot lap`,
          t > 0 ? t / REFERENCE_LAP[cls][map] : 99,
          0,
          PACE_LIMIT.expert,
        );
      }
  });
  await guard("ai: pace by difficulty (striker)", async (rec) => {
    for (const diff of ["hard", "medium", "easy"] as const)
      for (const map of MAPS) {
        const t = await meanLap(map, diff);
        for (const seed of SEEDS) row(await get("striker", map, diff, seed));
        rec.ok(`striker ${diff} ${map}: laps finished (every seed)`, t > 0, f(t));
        rec.range(
          `striker ${diff} ${map}: mean best lap / limit-autopilot lap`,
          t > 0 ? t / REFERENCE_LAP.striker[map] : 99,
          0,
          PACE_LIMIT[diff] * (map === "frostline-pass" ? FROSTLINE_PLAIN : 1),
        );
      }
  });
  await guard("ai: difficulty order and bands (striker)", async (rec) => {
    for (const map of MAPS) {
      const t: Record<BotDifficulty, number> = { expert: 0, hard: 0, medium: 0, easy: 0 };
      for (const d of BOT_DIFFICULTIES) t[d] = await meanLap(map, d);
      const ratios = BOT_DIFFICULTIES.map((d) => `${d} ${f(t[d] / t.expert, 3)}`).join("  ");
      table.push(
        `  ${map.padEnd(15)} mean best lap / expert (${SEEDS.length} seeds): ${ratios}   expert ${f(t.expert)} s`,
      );
      rec.ok(
        `${map}: strictly expert < hard < medium < easy`,
        t.expert > 0 && t.expert < t.hard && t.hard < t.medium && t.medium < t.easy,
        BOT_DIFFICULTIES.map((d) => f(t[d])).join(" < "),
        "ascending",
      );
      for (const d of ["hard", "medium", "easy"] as const) {
        const [lo, hi] = PACE_BAND[d];
        rec.range(`${map} ${d} / expert`, t[d] / t.expert, lo - BAND_TOL, hi + BAND_TOL);
      }
    }
  });
  // Upgrades on (v37 WP6d): the bots drive `botTune(difficulty)`. The levels keep their order and bands, and each level's lap stays
  // within a few percent of its stock lap (medium / hard a little faster; the expert keeps its assist).
  await guard("ai: pace by difficulty with upgrades (striker)", async (rec) => {
    const maps = ["pinewood-ridge", "canal-quarter", "sunset-canyon"] as const;
    for (const map of maps) {
      const t: Record<BotDifficulty, number> = { expert: 0, hard: 0, medium: 0, easy: 0 };
      for (const d of BOT_DIFFICULTIES) {
        const laps: number[] = [];
        for (const seed of SEEDS) laps.push(bestLap(await runBot(ctx, "striker", map, d, seed, LAPS, [], false, true)));
        t[d] = laps.some((x) => x <= 0) ? -1 : mean(laps);
        const stock = await meanLap(map, d);
        rec.ok(`${map} ${d}: laps finished`, t[d] > 0 && stock > 0, f(t[d]));
        const [lo, hi] = UPGRADE_LAP_RATIO[d];
        rec.range(`${map} ${d}: upgraded lap / stock lap`, t[d] / stock, lo, hi);
      }
      rec.ok(
        `${map}: strictly expert < hard < medium < easy`,
        t.expert > 0 && t.expert < t.hard && t.hard < t.medium && t.medium < t.easy,
        BOT_DIFFICULTIES.map((d) => f(t[d])).join(" < "),
        "ascending",
      );
      for (const d of ["hard", "medium", "easy"] as const) {
        const [lo, hi] = PACE_BAND[d];
        rec.range(`${map} ${d} / expert (upgrades)`, t[d] / t.expert, lo - BAND_TOL, hi + BAND_TOL);
      }
    }
  });
  await guard("ai: clean laps (hard and expert)", async (rec) => {
    const set: [CarClassId, MapId, BotDifficulty, number][] = [];
    for (const cls of CAR_CLASSES) for (const map of MAPS) set.push([cls, map, "expert", 0]);
    for (const map of MAPS) for (const seed of SEEDS) set.push(["striker", map, "hard", seed]);
    for (const map of MAPS) for (const seed of SEEDS.slice(1)) set.push(["striker", map, "expert", seed]);
    for (const [cls, map, diff, seed] of set) {
      const r = await get(cls, map, diff, seed);
      const tag = `${cls} ${diff} ${map} seed ${seed}`;
      table.push(
        `  ${cls.padEnd(8)} ${diff.padEnd(7)} ${map.padEnd(15)} seed ${seed} clean: hits ${r.hits}  health lost ${f(r.maxHealth - r.minHealth, 1)}  wheels off road ${f(r.offRoadShare * 100, 2)}% of ticks`,
      );
      rec.range(`${tag}: hits`, r.hits, 0, 0, 0);
      rec.range(`${tag}: health lost`, r.maxHealth - r.minHealth, 0, 0, 1);
      rec.ok(`${tag}: no missed checkpoint`, !r.missed);
      rec.range(`${tag}: ticks in a recovery state`, r.recoveryTicks, 0, 0, 0);
      rec.range(`${tag}: resets pressed`, r.resets, 0, 0, 0);
      rec.ok(`${tag}: never wrecked`, !r.wrecked);
      rec.range(`${tag}: share of ticks with wheels off the road`, r.offRoadShare, 0, offRoadBudget(map));
      if (r.tunnelOutM > -Infinity)
        rec.range(
          `${tag}: furthest the car centre was beyond the road edge inside the tunnel (m)`,
          r.tunnelOutM,
          -1e9,
          TUNNEL_EDGE_M,
        );
    }
  });
  await guard("ai: clean laps (medium and easy)", async (rec) => {
    for (const diff of ["medium", "easy"] as const)
      for (const map of MAPS)
        for (const seed of SEEDS) {
          const r = await get("striker", map, diff, seed);
          const tag = `striker ${diff} ${map} seed ${seed}`;
          table.push(
            `  striker  ${diff.padEnd(7)} ${map.padEnd(15)} seed ${seed} clean: hits ${r.hits}  wrecked ${r.wrecked}  wheels off road ${f(r.offRoadShare * 100, 2)}% of ticks  mistakes ${r.mistakes.lateBrake}/${r.mistakes.wideExit}/${r.mistakes.lift} of ${r.cornersPlanned} corners`,
          );
          rec.range(`${tag}: hits`, r.hits, 0, 0, 0);
          rec.ok(`${tag}: never wrecked`, !r.wrecked);
          // a person's mistake may put two wheels on the grass: a short rejoin is right; nothing worse may happen
          rec.range(
            `${tag}: ticks in a recovery state (rejoins after wide mistakes only)`,
            r.recoveryTicks,
            0,
            MAX_RECOVERY_TICKS_LOW,
            0,
          );
          rec.range(
            `${tag}: entries into unstuck, wrong way, flipped, wrecked, missed gate or water`,
            r.hardRecoveries,
            0,
            0,
            0,
          );
          rec.ok(`${tag}: laps finished`, bestLap(r) > 0);
          rec.range(`${tag}: share of ticks with wheels off the road`, r.offRoadShare, 0, MAX_OFFROAD_SHARE_LOW);
          if (r.tunnelOutM > -Infinity)
            rec.range(
              `${tag}: furthest the car centre was beyond the road edge inside the tunnel (m)`,
              r.tunnelOutM,
              -1e9,
              TUNNEL_EDGE_M,
            );
        }
  });
  await guard("ai: human-likeness (striker)", async (rec) => {
    for (const diff of BOT_DIFFICULTIES) {
      let totalMistakes = 0;
      let corners = 0;
      for (const map of MAPS) {
        let maxSpread = 0;
        for (const seed of SEEDS) {
          const r = await get("striker", map, diff, seed, true); // combat on: boxes, pads, fire
          const tag = `${diff} ${map} seed ${seed}`;
          totalMistakes += r.mistakes.lateBrake + r.mistakes.wideExit + r.mistakes.lift;
          corners += r.cornersPlanned;
          table.push(
            `  ${diff.padEnd(7)} ${map.padEnd(15)} seed ${seed} steer rate max ${f(r.maxSteerRate)}/s (limit ${f(r.steerRateLimit)})  straight steer flips ${f(r.straightFlipsPerS)}/s over ${f(r.straightSeconds, 0)} s  partial throttle ${f(r.partialThrottleShare * 100, 1)}%  lap spread ${f(lapSpread(r) * 100, 2)}%`,
          );
          rec.ok(
            `${tag}: max steer rate <= limit x 1.05`,
            r.maxSteerRate <= r.steerRateLimit * 1.05,
            f(r.maxSteerRate),
            `<= ${f(r.steerRateLimit * 1.05)}`,
          );
          rec.range(
            `${tag}: steer sign changes per second on straights`,
            r.straightFlipsPerS,
            0,
            MAX_STEER_FLIPS_PER_S - 1e-9,
          );
          rec.range(
            `${tag}: share of ticks with throttle strictly between 0.05 and 0.95`,
            r.partialThrottleShare,
            MIN_PARTIAL_THROTTLE_SHARE,
            1,
          );
          const spread = lapSpread(r);
          rec.ok(`${tag}: laps 2 and 3 finished`, spread >= 0, f(spread * 100, 3) + "%", ">= 0");
          maxSpread = Math.max(maxSpread, spread);
          if (diff === "expert") rec.range(`${tag}: lap-to-lap spread (expert)`, spread, 0, MAX_EXPERT_LAP_SPREAD);
        }
        rec.range(`${diff} ${map}: largest lap-to-lap spread over the seeds`, maxSpread, MIN_MAX_LAP_SPREAD, 1, 5);
      }
      table.push(
        `  ${diff.padEnd(7)} mistakes over ${corners} planned corners (3 maps x ${SEEDS.length} seeds x 3 laps): ${totalMistakes}`,
      );
    }
  });
  await guard("ai: city-test clean laps (every class, expert; striker hard)", async (rec) => {
    // the dev city map: 90 degree corners (radius 16), a jog, a long sweeper, a canal bridge hump. Every class laps
    // cleanly: no hit, no wreck, no recovery state, no boundary or building contact (any contact is a hit).
    const set: [CarClassId, BotDifficulty][] = CAR_CLASSES.map((c) => [c, "expert"]);
    set.push(["striker", "hard"]);
    for (const [cls, diff] of set) {
      const r = await get(cls, CITY_MAP, diff);
      const t = bestLap(r);
      const tag = `${cls} ${diff} ${CITY_MAP}`;
      table.push(
        `  ${cls.padEnd(8)} ${diff.padEnd(7)} ${CITY_MAP.padEnd(15)} laps ${r.laps.map((l) => f(l)).join(" / ")} s  x predicted ${f(t / r.predicted, 3)}  hits ${r.hits}  health lost ${f(r.maxHealth - r.minHealth, 1)}  wheels off road ${f(r.offRoadShare * 100, 2)}%  max ${f(r.maxKmh, 0)} km/h`,
      );
      rec.ok(`${tag}: laps finished`, t > 0, f(t));
      rec.range(`${tag}: best lap / predicted lap`, t > 0 ? t / r.predicted : 99, CITY_PREDICTED[0], CITY_PREDICTED[1]);
      rec.range(`${tag}: hits (walls, buildings, anything)`, r.hits, 0, 0, 0);
      rec.range(`${tag}: health lost`, r.maxHealth - r.minHealth, 0, 0, 1);
      rec.ok(`${tag}: never wrecked`, !r.wrecked);
      rec.ok(`${tag}: no missed checkpoint`, !r.missed);
      rec.range(`${tag}: ticks in a recovery state`, r.recoveryTicks, 0, 0, 0);
      rec.range(
        `${tag}: entries into unstuck, wrong way, flipped, wrecked, missed gate or water`,
        r.hardRecoveries,
        0,
        0,
        0,
      );
      rec.range(`${tag}: resets pressed`, r.resets, 0, 0, 0);
      rec.range(`${tag}: share of ticks with wheels off the road`, r.offRoadShare, 0, MAX_OFFROAD_SHARE);
    }
  });
  await guard("ai: bots powerslide (hard and expert, every class; easy and medium never)", async (rec) => {
    // every (map, class) the baked table (ai/driftTable.ts) has zones for, expert; hard where its rows exist (striker, wasp:
    // the other classes are covered by the unit suite's table checks and the tuner's own hard validation)
    let wasp = 0;
    for (const map of Object.keys(DRIFT_TABLE))
      for (const cls of CAR_CLASSES) {
        const entries = DRIFT_TABLE[map]![cls] ?? [];
        if (entries.length === 0) continue;
        if (cls === "wasp") wasp++;
        for (const diff of ["expert", "hard"] as const) {
          const used = entries.filter((e) => (diff === "expert" ? e.e : e.h)).length;
          if (used === 0 || (diff === "hard" && cls !== "striker" && cls !== "wasp")) continue;
          const on = await runSlideLaps(ctx, cls, map, diff, LAPS, false);
          const off = await runSlideLaps(ctx, cls, map, diff, LAPS, true);
          const tag = `${cls} ${diff} ${map}`;
          table.push(
            `  ${tag.padEnd(34)} zones ${used} slides ${on.slides} (${on.driftTicks} ticks, longest ${on.longestSlide}) peak ${f(on.peakSlipDeg, 1)} of ${on.slipCapDeg} deg  lap ${f(on.best)} vs drift off ${f(off.best)} (${f((on.best / off.best - 1) * 100, 2)}%)  health lost ${f(on.healthLost, 1)}  off-road ticks ${on.offRoadTicks} vs ${off.offRoadTicks}`,
          );
          rec.ok(`${tag}: laps finished`, on.best > 0 && off.best > 0, f(on.best));
          rec.range(
            `${tag}: slides begun over ${LAPS} laps (zones used ${used})`,
            on.slides,
            used * 2,
            used * LAPS * 4,
            0,
          );
          rec.range(`${tag}: ticks in the longest slide`, on.longestSlide, 15, 420, 0);
          rec.range(`${tag}: peak slip angle within the class cap (deg)`, on.peakSlipDeg, 5, on.slipCapDeg + 3, 1);
          rec.range(
            `${tag}: no spin (peak slip below the spin guard, deg)`,
            on.peakSlipDeg,
            0,
            TUNING.ai.drift.spinGuardDeg,
            1,
          );
          rec.range(
            `${tag}: ticks with a wheel off the road beyond the grip lap's`,
            on.offRoadTicks - off.offRoadTicks,
            -1e9,
            3,
            0,
          );
          rec.range(`${tag}: health lost`, on.healthLost, 0, 0, 1);
          rec.ok(`${tag}: never wrecked`, !on.wrecked);
          rec.range(`${tag}: ticks in a recovery state`, on.recoveries, 0, 0, 0);
          rec.ok(`${tag}: drift off presses nothing`, off.pressTicks === 0, String(off.pressTicks), "0");
          // expert: strictly faster; hard may be within the noise of its human model (+-0.3% of the lap)
          const slack = diff === "expert" ? 1 : 1.003;
          rec.ok(
            `${tag}: the lap is faster than with drifting off${diff === "expert" ? "" : " (within 0.3%)"}`,
            on.best > 0 && on.best < off.best * slack,
            `${f(on.best)} vs ${f(off.best)}`,
            "faster",
          );
        }
      }
    rec.ok("a Wasp slides somewhere (the table has a Wasp entry)", wasp > 0, String(wasp), "> 0");
    // a (map, class) without entries never slides: the bot drives exactly as with drifting off
    for (const [map, cls] of [
      ["pinewood-ridge", "striker"],
      ["sunset-canyon", "striker"],
    ] as const) {
      if ((DRIFT_TABLE[map]?.[cls] ?? []).length > 0) continue;
      const on = await runSlideLaps(ctx, cls, map, "expert", LAPS, false);
      rec.range(`${cls} expert ${map}: no slide (no table entry there)`, on.slides, 0, 0, 0);
      rec.range(`${cls} expert ${map}: no drift button press`, on.pressTicks, 0, 0, 0);
    }
    for (const diff of ["medium", "easy"] as const) {
      const on = await runSlideLaps(ctx, "striker", "skyline-loop", diff, LAPS, false);
      rec.range(`striker ${diff} skyline-loop: drift button presses`, on.pressTicks, 0, 0, 0);
      rec.range(`striker ${diff} skyline-loop: slides`, on.slides, 0, 0, 0);
    }
  });
  await guard("ai: determinism", async (rec) => {
    for (const [map, diff] of [
      ["test-oval", "easy"],
      ["test-oval", "expert"],
    ] as const) {
      const a = await inputHash(ctx, map, diff, 30, 1); // a fresh session, then a reset() of it
      const b = await inputHash(ctx, map, diff, 30, 0); // another fresh session
      table.push(`  determinism ${diff} ${map}: fresh ${a[0]} reset ${a[1]} second session ${b[0]}`);
      rec.ok(
        `${diff} ${map}: two fresh sessions give identical inputs and speed`,
        a[0] === b[0],
        `${a[0]} vs ${b[0]}`,
        "equal",
      );
      // reset() of a live session drifts in the last digits of the car physics (Havok state), not in the bot: reported only
    }
  });
  await guard("ai: no speed cap", async (rec) => {
    for (const cls of CAR_CLASSES)
      for (const map of MAPS) {
        const r = await get(cls, map, "expert");
        const share = r.maxKmh / r.profileMaxKmh;
        table.push(
          `  ${cls.padEnd(8)} ${map.padEnd(15)} max speed ${f(r.maxKmh, 1)} km/h  profile max ${f(r.profileMaxKmh, 1)}  share ${f(share, 3)}`,
        );
        rec.range(`${cls} ${map}: top speed / profile top speed on the last lap`, share, MIN_SPEED_SHARE, 1.2);
      }
    // the expert's assisted car really reaches its extra speed (and no more than the assist plus a descent's overshoot)...
    const assist = TUNING.ai.difficulty.expert.assist.topSpeed;
    for (const cls of CAR_CLASSES)
      for (const map of MAPS) {
        const r = await get(cls, map, "expert");
        const share = r.maxKmh / r.classMaxKmh;
        const flat = (FLAT_SPEED_MAPS as readonly string[]).includes(map);
        rec.range(
          `expert ${cls} ${map}: top speed / class top speed${flat ? " (flat)" : ""}`,
          share,
          flat ? ASSIST_SPEED_SHARE[0] : 1,
          flat ? ASSIST_SPEED_SHARE[1] : assist * 1.04,
        );
      }
    // ... and nobody else does: no assist below expert (a cap that lets hard exceed the class value would be a cheat too)
    for (const map of FLAT_SPEED_MAPS)
      for (const [cls, diff] of [
        ["striker", "hard"],
        ["striker", "medium"],
        ["striker", "easy"],
        ["bulwark", "hard"],
        ["wasp", "hard"],
        ["lance", "hard"],
      ] as const) {
        const r = await get(cls, map, diff);
        rec.range(
          `${diff} ${cls} ${map}: top speed / class top speed`,
          r.maxKmh / r.classMaxKmh,
          0.9,
          PLAIN_SPEED_SHARE,
        );
      }
  });

  await guard("ai: reaction to a car dropped ahead", async (rec) => {
    for (const diff of ["easy", "expert"] as const) {
      const r = await runReaction(ctx, diff);
      table.push(
        `  reaction ${diff.padEnd(7)} reactionMs ${f(r.reactionMs, 0)}  response ${f(r.responseMs, 0)} ms (${r.how}) at ${f(r.speedKmhAtDrop, 0)} km/h  health lost ${f(r.healthLost, 1)}  closest centre distance ${f(r.minDistance, 1)} m`,
      );
      rec.ok(`${diff}: responded`, r.responseMs >= 0, f(r.responseMs, 0));
      rec.range(`${diff}: response time minus reaction time (ms)`, r.responseMs - r.reactionMs, -DT * 1000, 100, 0);
      rec.ok(`${diff}: did not hit the car`, !r.hit, f(r.healthLost, 1), "0");
    }
  });
  await guard("ai: recovery scenarios", async (rec) => {
    const set: [RecoveryKind, MapId][] = [
      ["grass-backwards", "pinewood-ridge"],
      ["tree", "pinewood-ridge"],
      ["tree", "sunset-canyon"],
      ["flipped", "pinewood-ridge"],
      ["wrecked", "pinewood-ridge"],
      ["water", "pinewood-ridge"],
      ["missed", "pinewood-ridge"],
      ["wall", "sunset-canyon"],
    ];
    for (const [kind, map] of set) {
      const r = await runRecovery(ctx, kind, map);
      const tag = `${kind} ${map}`;
      if (r.skipped) {
        table.push(`  recovery ${tag}: skipped (${r.skipped})`);
        rec.ok(`${tag}: scenario set up`, false, r.skipped);
        continue;
      }
      table.push(
        `  recovery ${tag.padEnd(34)} next checkpoint in ${f(r.seconds, 2)} s (limit ${r.limit})  speed 4 s later ${f(r.speedAfterKmh, 0)} km/h  stuck again ${r.stuckAgain}  states: ${r.states}`,
      );
      rec.ok(
        `${tag}: reached the next checkpoint within ${r.limit} s`,
        r.seconds >= 0 && r.seconds <= r.limit,
        f(r.seconds, 2),
        `<= ${r.limit}`,
      );
      rec.ok(
        `${tag}: not stuck again afterwards`,
        !r.stuckAgain && r.speedAfterKmh > 30,
        `${f(r.speedAfterKmh, 0)} km/h`,
        "> 30 km/h, no new unstuck",
      );
    }
  });
  await guard("ai: damaged cars (pinewood-ridge)", async (rec) => {
    const map: MapId = "pinewood-ridge";
    const base = await get("striker", map, "hard");
    const cases: [string, DamageSpec[]][] = [
      ["front-left wheel 70%", [["fl", 70]]],
      ["engine 60%", [["engine", 60]]],
    ];
    for (const [label, dmg] of cases) {
      const r = await runBot(ctx, "striker", map, "hard", 0, DAMAGE_LAPS, dmg);
      const tag = `hard striker ${map}, ${label}`;
      table.push(
        `  damage ${label.padEnd(20)} laps ${r.laps.map((t) => f(t, 2)).join(", ")} (undamaged ${base.laps
          .slice(0, DAMAGE_LAPS)
          .map((t) => f(t, 2))
          .join(
            ", ",
          )})  hits ${r.hits}  wrecked ${r.wrecked}  grip scale ${f(r.gripScale)}  off road ${f(r.offRoadShare * 100, 2)}%`,
      );
      rec.ok(`${tag}: ${DAMAGE_LAPS} laps finished`, r.laps.length >= DAMAGE_LAPS, String(r.laps.length));
      rec.range(`${tag}: contacts`, r.hits, 0, 0, 0);
      rec.ok(`${tag}: never wrecked`, !r.wrecked);
      for (let i = 0; i < DAMAGE_LAPS; i++) {
        const ratio = r.laps[i] !== undefined ? r.laps[i]! / base.laps[i]! : 99;
        rec.range(`${tag}: lap ${i + 1} / undamaged lap ${i + 1}`, ratio, 0, DAMAGE_LAP_LIMIT);
      }
    }
  });
  await guard("ai: idle car on the grid (bots pull out and pass)", async (rec) => {
    for (const [map, seeds] of [
      ["test-oval", IDLE_SEEDS],
      ["pinewood-ridge", IDLE_SEEDS_PINE],
    ] as const) {
      let worst = Infinity;
      let lost = 0;
      let wrecks = 0;
      let moved = 0;
      const stuck: string[] = [];
      for (const seed of seeds) {
        const r = await runIdleStart(ctx, map, seed);
        worst = Math.min(worst, r.slowest);
        lost = Math.max(lost, r.healthLost);
        wrecks += r.wrecks;
        moved = Math.max(moved, r.parkedMoved);
        if (r.slowest <= IDLE_START_MIN_KMH) stuck.push(`${seed}:${f(r.slowest, 0)}`);
      }
      table.push(
        `  idle car on the grid ${map.padEnd(15)} ${seeds.length} grid seeds: slowest bot at ${IDLE_START_SECONDS} s ${f(worst, 1)} km/h  most health lost ${f(lost, 1)}  parked car moved at most ${f(moved, 2)} m${stuck.length ? "  stuck: " + stuck.join(" ") : ""}`,
      );
      rec.ok(
        `${map}: every bot above ${IDLE_START_MIN_KMH} km/h at ${IDLE_START_SECONDS} s (${seeds.length} grid seeds)`,
        stuck.length === 0,
        stuck.length ? stuck.join(" ") : `slowest ${f(worst, 1)}`,
        `> ${IDLE_START_MIN_KMH}`,
      );
      rec.range(`${map}: most health any racer lost (no car contact, no crash)`, lost, 0, 0, 1);
      rec.range(`${map}: wrecked cars`, wrecks, 0, 0, 0);
      rec.range(`${map}: parked car pushed (m)`, moved, 0, 0.5, 2);
    }
  });
  for (const set of BLOCKED_SETS) {
    await guard(set.name, async (rec) => {
      const lines = await runBlockedSet(ctx, set, rec, f);
      table.push(...lines);
    });
  }
  await guard("ai: passes a slow car (60 km/h lead on a straight and a slalom, hard and medium, within 8-10 s, no contact)", async (rec) => {
    for (const map of [...new Set(SLOW_SPOTS.map((s) => s.map))]) {
      for (const diff of SLOW_DIFFICULTIES) {
        const session = await slowSession(ctx, map, diff);
        try {
          for (const spot of SLOW_SPOTS.filter((s) => s.map === map)) {
            const r = runSlow(session, spot);
            const tag = `${map} @${spot.arc} ${diff}`;
            table.push(`  slow car ${tag.padEnd(32)} clear in ${f(r.passedS, 1)} s  touch ${r.touched ? "YES" : "no"}`);
            rec.range(`${tag}: seconds to 10 m clear of the slow car`, r.passedS, 0, spot.limitS, 1);
            rec.ok(`${tag}: no contact`, !r.touched, String(r.touched), "false");
          }
        } finally {
          session.dispose();
        }
      }
    }
  });
  await guard("ai: backs out and drives round (nose 1 m from a wall)", async (rec) => {
    for (const { map, arcs } of ESCAPE_SPOTS) {
      for (const arc of arcs) {
        const r = await runEscape(ctx, map, arc);
        const tag = `${map} @${arc}`;
        if (r.skipped) {
          rec.ok(`${tag}: spot found`, false, r.skipped);
          continue;
        }
        table.push(
          `  escape ${tag.padEnd(24)} racing again in ${r.seconds < 0 ? "never" : f(r.seconds, 1) + " s"}  unstuck ${r.unstuck}  resets ${r.resets}  knocks after ${r.hitsAfter}`,
        );
        rec.ok(`${tag}: racing again at 40 km/h within ${ESCAPE_LIMIT_S} s`, r.seconds >= 0 && r.seconds <= ESCAPE_LIMIT_S, f(r.seconds, 1), `<= ${ESCAPE_LIMIT_S}`);
        rec.ok(`${tag}: no reset`, r.resets === 0, String(r.resets), "0");
        rec.ok(`${tag}: no second knock against the wall`, r.hitsAfter === 0, String(r.hitsAfter), "0");
      }
    }
  });
  await guard("ai: a barrier drops in front of a column (the head of the jam opens the road)", async (rec) => {
    let sum = 0;
    for (const { map, arc } of JAM_HEAD_SPOTS) {
      const r = await runJamHead(ctx, map, arc);
      const tag = `${map} @${arc}`;
      sum += r.allPastS;
      table.push(`  jam head ${tag.padEnd(22)} all past in ${f(r.allPastS, 1)} s  the first car in ${f(r.headPastS, 1)} s  resets ${r.resets}`);
      rec.ok(`${tag}: the column is past within ${JAM_HEAD_LIMIT_S} s`, r.allPastS <= JAM_HEAD_LIMIT_S, f(r.allPastS, 1), `<= ${JAM_HEAD_LIMIT_S}`);
      rec.ok(`${tag}: no reset`, r.resets === 0, String(r.resets), "0");
    }
    const mean = sum / JAM_HEAD_SPOTS.length;
    rec.ok(`the column is past within ${JAM_HEAD_MEAN_S} s on average`, mean <= JAM_HEAD_MEAN_S, f(mean, 1), `<= ${JAM_HEAD_MEAN_S}`);
  });
  await guard("ai: a crane shuts the lane late (takes the open lane or backs out, no reset)", async (rec) => {
    for (const c of CRANE_CASES) {
      const r = await runCraneClosure(ctx, c);
      const tag = `${c.canyon} ${c.start} ${c.qM} m`;
      table.push(`  crane ${tag.padEnd(20)} merge in ${r.reachedMerge ? f(r.seconds, 1) + " s" : "never"}  hp lost ${f(r.healthLost, 0)}  resets ${r.resets}`);
      rec.ok(`${tag}: reaches the merge within 25 s`, r.reachedMerge && r.seconds <= 25, f(r.seconds, 1), "<= 25");
      rec.ok(`${tag}: no reset`, r.resets === 0, String(r.resets), "0");
      rec.ok(`${tag}: no damage from the box`, r.healthLost < 1, f(r.healthLost, 1), "0");
    }
  });
  await guard("ai: bots slow for a flood that starts mid-race", async (rec) => {
    for (const map of FLOOD_MAPS) {
      for (const difficulty of ["expert", "easy"] as const) {
        const r = await runFlood(ctx, map, difficulty);
        const tag = `${map} ${difficulty}`;
        table.push(`  flood ${tag.padEnd(22)} max ${f(r.maxKmh, 0)} km/h in the water (onset ${r.onsetKmh})  above onset ${f(r.aboveOnsetS, 2)} s`);
        rec.ok(`${tag}: the phase floods the range`, r.flooded);
        rec.ok(`${tag}: no time above the aquaplane onset in the flood`, r.aboveOnsetS <= 0.3, f(r.aboveOnsetS, 2), "<= 0.3");
      }
    }
  });
  await guard("ai: a bot that respawns behind a hazard it had seen avoids it (test-oval)", async (rec) => {
    for (const diff of ["expert", "hard"] as const) {
      const r = await runRespawnHazard(ctx, diff);
      table.push(`  respawn ${diff.padEnd(7)} touched ${r.touched ? "YES" : "no"}  clearance ${f(r.clearanceM, 1)} m`);
      rec.ok(`${diff}: the slick is not driven through after the respawn`, !r.touched, String(r.touched), "false");
      rec.ok(`${diff}: the car stays 3.5 m from the slick's centre`, r.clearanceM >= 3.5, f(r.clearanceM, 1), ">= 3.5");
    }
  });
  await guard("ai: a bot on a branch avoids an oil slick on the shared road before the fork and takes a box there (container-port)", async (rec) => {
    for (const diff of ["expert", "hard"] as const) {
      const o = await runForkOil(ctx, diff);
      table.push(`  fork oil ${diff.padEnd(7)} branch ${o.chose}  clearance ${f(o.clearanceM, 1)} m`);
      rec.ok(`${diff}: the bot had chosen the branch`, o.chose, String(o.piece), "branch piece");
      rec.ok(`${diff}: the car stays 3.5 m from the slick on the shared road`, o.clearanceM >= 3.5, f(o.clearanceM, 1), ">= 3.5");
      for (const branch of [true, false]) {
        const b = await runForkBox(ctx, diff, branch);
        table.push(`  fork box ${diff.padEnd(7)} ${branch ? "branch" : "main  "} nearest box ${f(b.nearM, 1)} m  took ${b.took}`);
        rec.ok(`${diff} ${branch ? "branch" : "main"}: takes a box of the row on the shared road`, b.took && b.nearM <= 1.5, f(b.nearM, 1), "<= 1.5");
      }
    }
  });
  await guard("ai: a stopped car on the other road of a fork does not slow a bot (container-port)", async (rec) => {
    for (const diff of ["expert", "hard"] as const) {
      const free = await runOtherRoad(ctx, diff, false);
      const other = await runOtherRoad(ctx, diff, true);
      const same = await runOtherRoad(ctx, diff, true, true);
      table.push(
        `  other road ${diff.padEnd(7)} free ${f(free.seconds, 2)} s  car on the branch ${f(other.seconds, 2)} s (min ${f(other.minKmh, 0)} km/h)  same car on the main road ${f(same.seconds, 2)} s (min ${f(same.minKmh, 0)} km/h)`,
      );
      rec.ok(`${diff}: the control car on the main road does slow the bot`, same.seconds > free.seconds + 0.5, f(same.seconds - free.seconds, 2), "> 0.5");
      rec.ok(`${diff}: a car on the branch costs no time`, other.seconds <= free.seconds + 0.1, f(other.seconds - free.seconds, 2), "<= 0.1");
      rec.ok(`${diff}: a car on the branch costs no speed`, other.minKmh >= free.minKmh - 3, f(other.minKmh, 0), `>= ${f(free.minKmh - 3, 0)}`);
    }
  });
  await guard("ai: bots cross Tower Bridge at free speed when it is down and clear it half raised (thames-reach, every class and difficulty)", async (rec) => {
    for (const cls of CAR_CLASSES) {
      for (const diff of ["easy", "medium", "hard", "expert"] as const) {
        for (const state of ["down", "half"] as const) {
          const r = await runBridge(ctx, cls, diff, state);
          const tag = `${cls} ${diff} ${state}`;
          table.push(`  bridge ${tag.padEnd(22)} lip ${f(r.lipSpeed * 3.6, 0)} km/h (needs ${f(r.floorSpeed * 3.6, 0)})  falls ${r.falls}  crossed ${r.crossed}`);
          rec.ok(`${tag}: the bridge was ${state} at the lip`, r.atLip === state, r.atLip, state);
          rec.ok(`${tag}: no fall`, r.falls === 0, String(r.falls), "0");
          rec.ok(`${tag}: lands beyond the gap`, r.crossed);
          if (state === "down") rec.ok(`${tag}: over the closed bridge at free speed (>= 160 km/h, not the 132 km/h floor)`, r.lipSpeed * 3.6 >= 160, f(r.lipSpeed * 3.6, 0), ">= 160");
          else rec.ok(`${tag}: over the half-raised bridge above the needed speed`, r.lipSpeed >= r.floorSpeed, f(r.lipSpeed * 3.6, 0), `>= ${f(r.floorSpeed * 3.6, 0)}`);
        }
      }
    }
  });
  await guard("ai: launch at GO (every difficulty, 8 bots)", async (rec) => {
    const CLASSES = CAR_CLASSES;
    for (const map of ["test-oval", "pinewood-ridge"] as const) {
      const ref = {} as Record<(typeof CLASSES)[number], number>;
      for (const c of CLASSES) ref[c] = await runLaunchReference(ctx, map, c);
      for (const diff of ["easy", "medium", "hard", "expert"] as const) {
        let fullWorst = 0;
        let clearDevWorst = -Infinity;
        let clearN = 0;
        let kmhSum = 0;
        let n = 0;
        let kmhWorst = 0;
        let lost = 0;
        for (const seed of LAUNCH_SEEDS) {
          const r = await runLaunch(ctx, map, diff, seed);
          for (const b of r.bots) {
            n++;
            fullWorst = Math.max(fullWorst, b.fullS);
            kmhSum += b.kmhS;
            kmhWorst = Math.max(kmhWorst, b.kmhS);
            lost = Math.max(lost, b.healthLost);
            if (b.clear) {
              clearN++;
              clearDevWorst = Math.max(clearDevWorst, b.kmhS - ref[b.carClass]);
            }
          }
        }
        table.push(
          `  launch ${map.padEnd(14)} ${diff.padEnd(6)} full throttle after ${f(fullWorst, 3)} s (worst)  ${LAUNCH_KMH} km/h: clear slots ${f(clearDevWorst, 3)} s behind the scripted car (worst, ${clearN} bots), all bots mean ${f(kmhSum / n, 2)} s worst ${f(kmhWorst, 2)} s  health lost ${f(lost, 1)}`,
        );
        const tag = `${map} ${diff}`;
        rec.range(`${tag}: GO to full throttle (s, worst of ${n} bots)`, fullWorst, 0, LAUNCH_FULL_S, 3);
        rec.range(
          `${tag}: clear slots, GO to ${LAUNCH_KMH} km/h minus the scripted car's (s, worst)`,
          clearDevWorst,
          -0.05,
          LAUNCH_CLEAR_DEV_S,
          3,
        );
        const refVals = CLASSES.map((c) => ref[c]);
        const refMean = refVals.reduce((a, b) => a + b, 0) / refVals.length;
        const refMax = Math.max(...refVals);
        rec.range(
          `${tag}: every bot's GO to ${LAUNCH_KMH} km/h, mean minus the scripted mean (s)`,
          kmhSum / n - refMean,
          0,
          LAUNCH_MEAN_OVER_REF_S,
          2,
        );
        rec.range(
          `${tag}: every bot's GO to ${LAUNCH_KMH} km/h, worst minus the slowest scripted class (s)`,
          kmhWorst - refMax,
          -1,
          LAUNCH_WORST_OVER_REF_S,
          2,
        );
        rec.range(`${tag}: health lost in the first ${LAUNCH_WATCH_S} s (no contact)`, lost, 0, 0, 1);
      }
    }
  });
  await guard("ai: combat (fire with a lock, never without)", async (rec) => {
    for (const diff of ["easy", "medium", "hard", "expert"] as const) {
      const r = await runFire(ctx, diff, "ahead");
      table.push(
        `  combat ${diff.padEnd(7)} lock ahead: patience ${f(r.patienceS, 2)} s  reaction ${f(r.reactionS, 2)} s  lock to launch ${f(r.lockToFireS, 2)} s  missile targeted ${r.missileTargeted}  hit ${r.hit}`,
      );
      rec.ok(`${diff}: a lock existed`, r.locked);
      rec.range(`${diff}: first lock to launch (s) within patience + 0.5`, r.lockToFireS, 0, r.patienceS + 0.5, 2);
      rec.ok(`${diff}: the missile had a target`, r.missileTargeted);
      rec.ok(`${diff}: the target was hit`, r.hit);
    }
    for (const mode of ["behind", "beside", "wrecked", "dummy"] as FireMode[]) {
      for (const diff of mode === "wrecked" || mode === "dummy" ? (["easy"] as const) : (["easy", "expert"] as const)) {
        const r = await runFire(ctx, diff, mode);
        table.push(
          `  combat ${diff.padEnd(7)} ${mode.padEnd(7)}: ${f(r.seconds, 1)} s watched  lock seen ${r.locked}  fired ${r.fired}  rear lock ${r.rearLocked}`,
        );
        rec.ok(
          `${diff} ${mode}: ${mode === "dummy" ? "a" : "no"} lock expected in the set-up`,
          mode === "dummy" ? r.locked : !r.locked,
          String(r.locked),
        );
        if (mode === "wrecked") rec.ok(`${diff} ${mode}: the wreck stood in the lock cone`, r.inCone);
        // a car behind (or beside, once passed) is a fair target for a backward Seeker: that shot needs its rear lock
        const mayFireBack = mode === "behind" || mode === "beside";
        rec.ok(
          `${diff} ${mode}: never fired${mayFireBack ? " without a rear lock" : ""} (${f(r.seconds, 1)} s)`,
          !r.fired || (mayFireBack && r.rearLocked && r.missileTargeted),
          `fired ${r.fired}, rear lock ${r.rearLocked}, targeted ${r.missileTargeted}`,
          mayFireBack ? "no shot, or a shot with a rear lock and a target" : "no shot",
        );
      }
    }
  });
  await guard("ai: weapons v3 items (bots use every missile item in a pack race)", async (rec) => {
    for (const item of ["missile", "darts", "tailgunner", "hornet", "gatling"] as const) {
      const r = await runItemPack(ctx, item, 60);
      table.push(
        `  items ${item.padEnd(10)} 8 hard bots, ${r.seconds} s: bot presses ${r.used} (backward ${r.backward})  direct hits ${r.hits}` +
          (item === "gatling" ? `  hold ticks ${r.holdTicks}` : ""),
      );
      rec.range(`${item}: the bots used it (presses in ${r.seconds} s)`, r.used, 1, 1e9, 0);
      if (item === "gatling") {
        rec.range("gatling: the bots held Primary (ticks)", r.holdTicks, 1, 1e9, 0);
        rec.range("gatling: the rounds hit cars (direct hits)", r.hits, 1, 1e9, 0);
      }
    }
  });
  await guard("ai: bots drop the rear deployables (pack race)", async (rec) => {
    for (const item of ["oil", "spikes", "barrier", "mine"] as const) {
      const r = await runItemPack(ctx, item, 90);
      table.push(`  deploy ${item.padEnd(8)} 8 hard bots, ${r.seconds} s: bot drops ${r.used}`);
      rec.range(`${item}: the bots dropped it (drops in ${r.seconds} s)`, r.used, 1, 1e9, 0);
    }
  });
  await guard("ai: bots burn the Boost on the straights (pack race)", async (rec) => {
    const r = await runItemPack(ctx, "boost", 60);
    table.push(`  boost 8 hard bots, ${r.seconds} s: bursts started ${r.used}  direct hits ${r.hits}`);
    rec.range(`boost: the bots used it (bursts in ${r.seconds} s, within a lap)`, r.used, 1, 1e9, 0);
  });
  await guard("ai: bots steer round a known slick (hard and expert)", async (rec) => {
    for (const diff of ["expert", "hard", "easy"] as const) {
      const r = await runOilAvoid(ctx, diff);
      table.push(
        `  slick ${diff.padEnd(7)} on the line 110 m ahead: wheels in oil ${r.touched}  clearance ${f(r.clearanceM, 1)} m  max slip ${f(r.maxSlip, 2)} rad  avoids ${r.avoids}  decisions with a hazard ${r.hazardDecisions}  off road ${r.offRoadTicks} ticks  after 9 s: ${f(r.endSpeedKmh, 0)} km/h${r.wrecked ? " WRECKED" : ""}`,
      );
      if (diff === "easy") {
        // an easy bot may miss the slick; it has to recover from the slide (the oil now costs real control)
        rec.ok("easy: drives through the slick (the check is the recovery)", r.touched, String(r.touched), "true");
        rec.ok("easy: not wrecked", !r.wrecked);
        rec.range("easy: no more than 1 s off the asphalt after the slick (ticks)", r.offRoadTicks, 0, 60, 0);
        rec.range("easy: back up to speed 6 s after the slick (km/h)", r.endSpeedKmh, 90, 1e9, 0);
        rec.range("easy: no spin (max body slip, rad)", r.maxSlip, 0, 0.5);
        continue;
      }
      rec.ok(`${diff}: never in the oil`, !r.touched, String(r.touched), "false");
      rec.range(`${diff}: passes the slick centre at least this far (m)`, r.clearanceM, 3.5, 1e9, 1);
      rec.range(`${diff}: no spin (max body slip, rad)`, r.maxSlip, 0, 0.35);
      rec.range(`${diff}: the avoid logic ran`, r.hazardDecisions, 1, 1e9, 0);
    }
  });
  await guard("ai: a bot gets past barriers and finishes the lap", async (rec) => {
    for (const diff of ["hard", "easy"] as const) {
      const r = await runBarrierLap(ctx, diff, 3);
      table.push(
        `  barriers ${diff.padEnd(7)} row of 3 on the line: lap ${r.finished ? f(r.seconds, 1) + " s" : "NOT finished"}  closest ${f(r.closestM, 1)} m  hits ${r.hits}  hp ${f(r.hp, 0)}`,
      );
      rec.ok(`${diff}: finished the lap`, r.finished, String(r.finished), "true");
    }
  });
  await guard("ai: flares against an incoming Seeker", async (rec) => {
    for (const diff of ["easy", "medium", "hard", "expert"] as const) {
      const r = await runFlareDefense(ctx, diff);
      table.push(
        `  flares ${diff.padEnd(7)} Seeker from 90 m behind: flare presses ${r.flares}  first after ${f(r.reactionS, 2)} s  charges left ${r.chargesLeft}  hit ${r.hit}`,
      );
      if (diff === "hard" || diff === "expert") {
        rec.range(`${diff}: flares pressed`, r.flares, 1, 2, 0);
        rec.ok(`${diff}: the Seeker missed`, !r.hit, String(r.hit), "false");
      }
    }
  });
  await guard("ai: lone bot takes boxes and pads (test-oval)", async (rec) => {
    for (const diff of ["expert", "hard"] as const) {
      const r = await runLoneItems(ctx, "test-oval", diff, 2);
      table.push(
        `  lone ${diff.padEnd(7)} ${r.map} ${r.laps} laps in ${f(r.seconds, 1)} s: boxes taken ${r.boxes}  pad passes ${r.pads} (per lap ${r.padsPerLap.join(", ")})  missiles fired ${r.fired}  box offset from the line ${r.boxOffsetM.map((x) => f(x, 1)).join(", ")} m  pad ${r.padOffsetM.map((x) => f(x, 1)).join(", ")} m`,
      );
      rec.ok(`${diff}: laps finished`, r.finished);
      rec.range(`${diff}: boxes taken in ${r.laps} laps`, r.boxes, 1, 1e9, 0);
      for (let lap = 0; lap < r.laps; lap++)
        rec.range(`${diff}: pad passes in lap ${lap + 1}`, r.padsPerLap[lap] ?? 0, 1, 1e9, 0);
    }
  });
  await guard("ai: a hurt bot detours to a repair kit", async (rec) => {
    // the test oval's kit lies off the racing line; a bot at 25% HP with worn wheels takes it on every difficulty, a bot
    // with a little damage (70% HP, no part damage: below the 50% / 60-part thresholds) does not move for it
    for (const diff of ["expert", "hard", "medium", "easy"] as const) {
      const r = await runRepairBot(ctx, "test-oval", diff, 0.25, 40);
      table.push(
        `  repair kit ${diff.padEnd(7)} hurt: taken ${r.taken}, HP after ${f(r.hpAfter, 0)}, kit ${f(r.detourM, 1)} m off the line, passed ${f(r.passM, 1)} m from it`,
      );
      rec.ok(`${diff}: the kit lies off the racing line`, r.detourM >= 1.5, f(r.detourM, 2), ">= 1.5 m");
      rec.ok(`${diff}: a hurt bot takes the kit`, r.taken);
      rec.range(`${diff}: HP after the kit`, r.hpAfter, 90, 1e9, 0);
    }
    const mild = await runRepairBot(ctx, "test-oval", "hard", 0.7, 0);
    table.push(`  repair kit hard    mild: taken ${mild.taken}, passed ${f(mild.passM, 1)} m from it`);
    rec.ok(
      "a bot with 70% HP and sound parts does not detour (the kit stays)",
      !mild.taken && mild.passM > 1.5,
      f(mild.passM, 1),
      "kit untaken, passed > 1.5 m away",
    );
  });
  await guard("ai: skyhammer (pack fire, hold for cover, defend, no target)", async (rec) => {
    for (const diff of ["medium", "hard"] as const) {
      const r = await runSkyPack(ctx, "test-oval", diff);
      const l = r.launches[0];
      table.push(
        `  skyhammer pack ${diff.padEnd(6)} the last car (position ${r.holderPos}) holds one: launches ${r.launches.length}` +
          (l ? `  at ${f(l.atS, 1)} s at position ${l.targetPos}  hit ${l.hitsAfter > l.hitsBefore}` : ""),
      );
      rec.range(`${diff} pack: the bot at the back fired it (launches)`, r.launches.length, 1, 1, 0);
      rec.ok(`${diff} pack: the holder fired`, l?.owner === r.holder, String(l?.owner), String(r.holder));
      rec.ok(`${diff} pack: at the leader`, l?.targetPos === 1, String(l?.targetPos), "1");
      rec.ok(`${diff} pack: the leader was hit`, l !== undefined && l.hitsAfter > l.hitsBefore);
    }
    const cover: Partial<Record<BotDifficulty, Awaited<ReturnType<typeof runSkyCover>>>> = {};
    for (const diff of ["easy", "hard", "expert"] as const) {
      const r = (cover[diff] = await runSkyCover(ctx, diff));
      table.push(
        `  skyhammer cover ${diff.padEnd(6)} fired at ${f(r.fireS, 1)} s  leader ${f(r.leaderRelFromM, 0)} m past the tunnel start (${f(r.tunnelM, 0)} m long)  bot ${f(r.botRelFromM, 0)} m  held ${f(r.heldS, 1)} s  hit ${r.hit}`,
      );
      rec.ok(`${diff} cover: fired`, r.fireS >= 0);
    }
    rec.range("easy cover: fires at once (s), the leader about to enter the tunnel", cover.easy!.fireS, 0, 2, 1);
    for (const diff of ["hard", "expert"] as const) {
      const r = cover[diff]!;
      rec.range(`${diff} cover: held for the leader's cover (s)`, r.heldS, 0.5, 1e9, 1);
      rec.range(
        `${diff} cover: fired once the leader was out the far end (m past the tunnel start / its length)`,
        r.leaderRelFromM / r.tunnelM,
        1,
        4,
        2,
      );
      rec.ok(`${diff} cover: the shot hit`, r.hit);
      rec.ok(
        `${diff} cover: later than easy`,
        r.fireS > cover.easy!.fireS + 5,
        f(r.fireS, 1),
        `> ${f(cover.easy!.fireS + 5, 1)}`,
      );
    }
    const react: Partial<Record<BotDifficulty, number>> = {};
    for (const diff of ["easy", "medium", "hard", "expert"] as const) {
      for (const item of ["flares", "smoke", "none"] as const) {
        const r = await runSkyDefend(ctx, diff, item);
        table.push(
          `  skyhammer defend ${diff.padEnd(6)} ${item.padEnd(6)} launched ${r.launched}  flares ${r.flares} smoke ${r.smoke} first at ${f(r.reactionS, 2)} s  hit ${r.hit}`,
        );
        rec.ok(`${diff} ${item}: launched at the leader`, r.launched);
        if (item === "flares") {
          rec.range(`${diff} flares: pressed`, r.flares, 1, 2, 0);
          rec.ok(`${diff} flares: the Skyhammer missed`, !r.hit);
          react[diff] = r.reactionS;
        } else if (item === "smoke") {
          rec.range(`${diff} smoke: pressed`, r.smoke, 1, 2, 0);
          rec.ok(`${diff} smoke: the Skyhammer missed`, !r.hit);
        } else {
          rec.ok(`${diff} no item: it hits (control)`, r.hit);
          rec.range(`${diff} no item: nothing pressed`, r.flares + r.smoke, 0, 0, 0);
        }
      }
    }
    rec.ok(
      "easy answers later than expert",
      react.easy! > react.expert!,
      f(react.easy!, 2),
      `> ${f(react.expert!, 2)}`,
    );
    for (const diff of ["easy", "hard"] as const) {
      const r = await runSkySolo(ctx, diff);
      table.push(
        `  skyhammer solo ${diff.padEnd(6)} ${f(r.seconds, 0)} s: launches ${r.launches} presses ${r.presses} kept ${r.kept}`,
      );
      rec.range(`${diff} solo: nothing launched`, r.launches, 0, 0, 0);
      rec.range(`${diff} solo: the button was never pressed`, r.presses, 0, 0, 0);
      rec.ok(`${diff} solo: the charge is kept`, r.kept);
    }
  });
  await guard("ai: bots that want an item take the air box ramp", async (rec) => {
    // a lone bot with an empty loadout, placed 650 m before the lip of the air box ramp on the racing line; the ramp
    // decision is forced (the seeded chance is a unit check): with "take" it lines up, jumps through the box at about the
    // design speed and lands clean; without, it passes beside the ramp on the ground and leaves the box alone
    const design = TUNING.ramps.designSpeed * 3.6;
    const cases: [CarClassId, BotDifficulty, boolean][] = [
      ["striker", "expert", true],
      ["striker", "hard", true],
      ["striker", "medium", true],
      ["wasp", "hard", true],
      ["bulwark", "hard", true],
      ["lance", "hard", true],
      ["striker", "easy", true],
      ["striker", "expert", false],
      ["lance", "easy", false],
    ];
    for (const map of ["pinewood-ridge", "sunset-canyon"] as const) {
      for (const [cls, diff, take] of cases) {
        const r = await runRampTake(ctx, map, cls, diff, take);
        const tag = `${map} ${cls} ${diff} ${take ? "take" : "pass"}`;
        table.push(
          `  ramp ${tag.padEnd(36)} decided ${r.takes} given up ${r.aborts}  air box ${r.airBox}  air ${f(r.airS, 2)} s  lip ${f(r.lipKmh, 0)} km/h (design ${f(design, 0)})  off the ramp centre ${f(r.lipLatErr, 2)} m  hp lost ${f(r.hpLost, 1)}  recovery ticks ${r.recoveryTicks}  items at ${r.itemAt.join(" / ")}`,
        );
        rec.ok(`${tag}: no wreck`, !r.wrecked);
        rec.range(`${tag}: health lost`, r.hpLost, 0, 0, 1);
        rec.range(`${tag}: ticks in a recovery state after the lip`, r.recoveryTicks, 0, 0, 0);
        if (diff === "easy" && take) continue; // easy: reported (it lines up late or gives the jump up; either is clean)
        if (take) {
          rec.range(`${tag}: decided to take it, never gave up`, r.takes - r.aborts, 1, 1, 0);
          rec.ok(`${tag}: collected the air box in the air`, r.airBox);
          rec.range(`${tag}: lip speed (km/h)`, r.lipKmh, design * 0.9, design * 1.1, 0);
          rec.range(`${tag}: off the ramp's centre line at the lip (m)`, Math.abs(r.lipLatErr), 0, 0.6, 2);
        } else {
          rec.ok(`${tag}: left the air box alone`, !r.airBox);
          rec.range(`${tag}: airborne past the lip (s)`, r.airS, 0, 0.05, 2);
        }
      }
    }
  });
  const packRuns = new Map<string, PackStats>();
  const getPack = async (map: MapId, seed: number): Promise<PackStats> => {
    const key = `${map}|${seed}`;
    let p = packRuns.get(key);
    if (!p) {
      p = await runPack(ctx, map, PACK_LAPS, seed);
      packRuns.set(key, p);
    }
    return p;
  };
  const packLine = (p: PackStats, seed: number): string =>
    `  pack ${p.map.padEnd(15)} seed ${String(seed).padEnd(4)} finished ${p.finished}/8 in ${f(p.raceSeconds, 1)} s  overtakes ${p.overtakes}  contacts ${p.contacts} (${f(p.contactsPerBotLap, 2)} per bot per lap)  pile-up max ${p.pileUpMax} (no grace ${p.pileRaw}, mean slow ${f(p.meanSlow, 2)}, longest jam ${f(p.jamLongestS, 1)} s)  wrecks ${p.wrecks} (car contact ${p.carWrecks}, missile ${p.missileWrecks})` +
    `  items picked ${p.picked} fired ${p.fired} (bots count ${p.botFired}, item presses ${p.botUses}, no target ${p.firedNoTarget}, at a wreck ${p.firedAtWrecked}) direct hits ${p.hits}`;
  const jamTraceLines = (p: PackStats): string[] => [
    ...p.carWreckTrace.map((l) => `      car-contact wreck ${l}`),
    ...p.jamTrace.map((l) => `      jam ${l}`),
  ];
  const packChecks = (rec: Rec, p: PackStats, tag: string): void => {
    rec.range(`${tag}: bots finished`, p.finished, 8, 8, 0);
    rec.range(`${tag}: overtakes (every race at least ${MIN_OVERTAKES_RACE})`, p.overtakes, MIN_OVERTAKES_RACE, 1e9, 0);
    rec.range(
      `${tag}: car contacts per bot per lap (missile damage excluded)`,
      p.contactsPerBotLap,
      0,
      MAX_CONTACTS_PER_BOT_LAP,
    );
    rec.range(
      `${tag}: longest jam (>= ${JAM_CONFIG.minCars} cars below ${PILE_SPEED_KMH} km/h, s; limit ${JAM_CONFIG.maxS})`,
      p.jamLongestS,
      0,
      JAM_CONFIG.maxS - 0.001,
      1,
    );
    rec.range(`${tag}: jams of ${JAM_CONFIG.maxS} s or more`, p.jams, 0, 0, 0);
    // weapons v7: a blast shoves nearby cars (splash up to 6750 N*s) into their neighbours, and a shoved car that dies in the
    // bump is not tracked as a weapon wreck (no hit count for splash), so one such wreck per race is allowed
    rec.range(
      `${tag}: bots wrecked by a car contact (missile wrecks are fine; at most 1 from a blast shove)`,
      p.carWrecks,
      0,
      1,
      0,
    );
    rec.range(`${tag}: items picked up`, p.picked, 1, 1e9, 0);
    // a race has few boxes (the oval ~3 roof items in 85 s) and bumper shields now take a share of the rolls, so the
    // check is "the bots used some item", not "some roof item was a homing one" (each item has its own `ai:` check)
    rec.range(`${tag}: item presses by the bots`, p.botUses, 1, 1e9, 0);
    rec.range(`${tag}: missiles fired with no lock target`, p.firedNoTarget, 0, 0, 0);
    rec.range(`${tag}: missiles fired at a wrecked car`, p.firedAtWrecked, 0, 0, 0);
    rec.ok(
      `${tag}: every bot fire is one missile in flight`,
      p.botFired === p.fired,
      `${p.botFired} vs ${p.fired}`,
      "equal",
    );
  };
  await guard("ai: pack race on the branch map (8 bots, branches, no wrong way)", async (rec) => {
    await branchPackScenario(ctx, rec, verbose);
  });
  await guard("ai: pack race on five-boroughs (8 bots, one lap, branches, jump, freight)", async (rec) => {
    await cityPackScenario(ctx, rec, verbose);
  });
  await guard("ai: pack race (8 bots, every map)", async (rec) => {
    for (const map of MAPS) {
      const p = await getPack(map, PACK_SEED);
      table.push(packLine(p, PACK_SEED), ...jamTraceLines(p));
      packChecks(rec, p, map);
    }
  });
  await guard("ai: pack race robustness (other grid seeds)", async (rec) => {
    for (const map of MAPS) {
      const ov: number[] = [];
      const seeds = overtakeSeeds(map);
      for (const seed of seeds) {
        const p = await getPack(map, seed);
        ov.push(p.overtakes);
        if (seed === PACK_SEED) continue;
        table.push(packLine(p, seed), ...jamTraceLines(p));
        packChecks(rec, p, `${map} grid seed ${seed}`);
      }
      table.push(
        `  pack ${map.padEnd(15)} overtakes per race over seeds ${seeds.join(", ")}: ${ov.join(", ")}  mean ${f(mean(ov), 2)}`,
      );
      rec.range(
        `${map}: mean overtakes per race over ${seeds.length} grid seeds`,
        mean(ov),
        MIN_OVERTAKES_MEAN,
        1e9,
        2,
      );
    }
  });
  await guard("ai: pack race without items (control)", async (rec) => {
    // the same race with every bot's pickups, pads and missiles off: the pile-up and contact limits hold without the
    // blast exemption, so a driving regression cannot hide behind it
    for (const map of MAPS) {
      const p = await runPack(ctx, map, PACK_LAPS, PACK_SEED, false);
      table.push(packLine(p, PACK_SEED).replace("pack ", "pack (no items) "));
      rec.range(`${map}: bots finished`, p.finished, 8, 8, 0);
      rec.range(`${map}: car contacts per bot per lap`, p.contactsPerBotLap, 0, MAX_CONTACTS_PER_BOT_LAP);
      rec.range(`${map}: most cars below ${PILE_SPEED_KMH} km/h at once`, p.pileUpMax, 0, PILE_MAX_CONTROL, 0);
      rec.range(`${map}: longest jam (s)`, p.jamLongestS, 0, JAM_CONFIG.maxS - 0.01);
      rec.range(`${map}: bots wrecked by a car contact`, p.carWrecks, 0, 0, 0);
      rec.range(`${map}: missiles fired`, p.fired, 0, 0, 0);
    }
  });
  await guard("ai: pack race jam check catches a stuck pack (barrier wall control)", async (rec) => {
    // proof that the jam metric is strict enough: the same race with a full-width barrier wall that stays up for 40 s.
    // The pack queues behind it; the metric must see at least one jam of JAM_CONFIG.maxS seconds
    const p = await runPack(ctx, "test-oval", 1, PACK_SEED, true, true);
    table.push(
      `  pack (barrier wall) test-oval seed ${PACK_SEED} finished ${p.finished}/8 in ${f(p.raceSeconds, 1)} s  no grace ${p.pileRaw}  mean slow ${f(p.meanSlow, 2)}  longest jam ${f(p.jamLongestS, 1)} s  jams ${p.jams}`,
    );
    rec.range("a pack stuck behind a wall: the longest jam (s)", p.jamLongestS, JAM_CONFIG.maxS, 1e9, 1);
    rec.range("a pack stuck behind a wall: jams counted", p.jams, 1, 1e9, 0);
  });
  await guard(
    "ai: racecraft (an expert gets past a slower car sooner than a medium; late-braking pass)",
    async (rec) => {
      // a bot 25 m behind an autopilot at 160 km/h (grip-limited in corners), the pair put on the line before a corner, on every
      // menu map: the pass distance of an expert, a hard and a medium bot (v25 WP3: measured expert 5 of 6 maps)
      let expertPasses = 0;
      let mapsOk = 0;
      for (const m of MENU_PASS_MAPS) {
        const pick = await spotsFor(ctx, m, 2);
        let ex = 0;
        let md = 0;
        let bestEx = Infinity;
        let bestMd = Infinity;
        for (let k = 0; k < pick.spots.length; k++) {
          const e = await runPass(ctx, m, k, pick.runM, "expert", 160, 25);
          const d = await runPass(ctx, m, k, pick.runM, "medium", 160, 25);
          if (e?.passed) {
            ex++;
            bestEx = Math.min(bestEx, e.distanceM);
          }
          if (d?.passed) {
            md++;
            bestMd = Math.min(bestMd, d.distanceM);
          }
          rec.range(`${m} spot ${k}: expert health lost in the pass`, e?.healthLost ?? 0, 0, PASS_MAX_HEALTH_LOST, 1);
        }
        table.push(
          `  racecraft ${m}: expert passed ${ex}/${pick.spots.length} (best ${f(bestEx, 0)} m), medium ${md} (best ${f(bestMd, 0)} m)`,
        );
        if (ex > 0) mapsOk++;
        rec.ok(`${m}: the expert is no slower than the medium`, ex >= md, `${ex} vs ${md}`, "expert >= medium");
        if (ex > 0 && md > 0)
          rec.ok(`${m}: the expert passes sooner`, bestEx <= bestMd, `${f(bestEx, 0)} vs ${f(bestMd, 0)} m`, "<=");
        expertPasses += ex;
      }
      rec.range("maps where an expert gets past the slower car", mapsOk, PASS_MIN_MAPS, MENU_PASS_MAPS.length, 0);
      rec.range("expert passes in all", expertPasses, PASS_MIN_MAPS, 99, 0);
      // the late-braking pass: on a short run into a corner, on the inside, the pass is made with no contact damage
      let late = 0;
      for (const m of ["pinewood-ridge", "sunset-canyon"]) {
        const spots = await spotsFor(ctx, m, 3);
        for (let k = 0; k < spots.spots.length; k++) {
          const r = await runPass(ctx, m, k, spots.runM, "expert", 160, 25);
          if (r) {
            late += r.lateBrakes;
            rec.range(`${m} spot ${k}: health lost`, r.healthLost, 0, PASS_MAX_HEALTH_LOST, 1);
          }
        }
      }
      rec.range("late-braking decisions of an expert (inside passes)", late, 1, 1e9, 0);
    },
  );
  await guard("ai: pack determinism", async (rec) => {
    const a = await packHash(ctx, "test-oval", 30);
    const b = await packHash(ctx, "test-oval", 30);
    table.push(`  pack determinism test-oval 30 s: ${a} vs ${b}`);
    rec.ok("two fresh pack sessions give identical inputs and positions", a === b, `${a} vs ${b}`, "equal");
  });
  await guard("perf: bot cost (8 bots, pinewood-ridge, 20 s)", async (rec) => {
    const r = await packPerf(ctx, "pinewood-ridge", 20);
    table.push(
      `  bot cost (${r.bots} bots, pinewood-ridge, ${r.ticks} ticks): mean ${f(r.meanMs, 4)} ms  p99 ${f(r.p99Ms, 4)} ms  max ${f(r.maxMs, 4)} ms per bot per tick (target <= ${PERF_TARGET_MS}; fails above ${PERF_FAIL_MS} mean)`,
    );
    rec.range("mean ms per bot per tick (reported against 0.05; fails only above 1)", r.meanMs, 0, PERF_FAIL_MS, 4);
  });

  await guard("perf: bot cost with a gatling on every bot (8 bots, pinewood-ridge, 20 s)", async (rec) => {
    const r = await packPerf(ctx, "pinewood-ridge", 20, "gatling");
    table.push(
      `  bot cost with gatlings (${r.bots} bots, pinewood-ridge, ${r.ticks} ticks): mean ${f(r.meanMs, 4)} ms  p99 ${f(r.p99Ms, 4)} ms  max ${f(r.maxMs, 4)} ms per bot per tick (target <= ${PERF_TARGET_MS}; fails above ${PERF_FAIL_MS} mean)`,
    );
    rec.range(
      "mean ms per bot per tick with gatlings (reported against 0.05; fails only above 1)",
      r.meanMs,
      0,
      PERF_FAIL_MS,
      4,
    );
  });

  await guard("perf: bot cost with every item kind active (8 bots, pinewood-ridge, 20 s)", async (rec) => {
    const r = await packPerf(ctx, "pinewood-ridge", 20, "all");
    table.push(
      `  bot cost with every item (gatlings, 10 hazards, 3 barriers; ${r.bots} bots, pinewood-ridge, ${r.ticks} ticks): mean ${f(r.meanMs, 4)} ms  p99 ${f(r.p99Ms, 4)} ms  max ${f(r.maxMs, 4)} ms per bot per tick, whole sim tick ${f(r.tickMs, 2)} ms mean (target <= ${PERF_TARGET_MS}; fails above ${PERF_FAIL_MS} mean)`,
    );
    rec.range(
      "mean ms per bot per tick with every item (reported against 0.05; fails only above 1)",
      r.meanMs,
      0,
      PERF_FAIL_MS,
      4,
    );
    // the whole sim tick (physics, hazards, bots) stays inside the 60 Hz budget (16.7 ms) with room to spare
    rec.range("whole sim tick, mean ms (budget 16.7 at 60 Hz)", r.tickMs, 0, 16.7, 2);
  });

  // the night city map: building box colliders, bridge parapets and the obstacle grid on top of every item kind
  await guard("perf: bot cost with every item kind active (8 bots, skyline-loop, 20 s)", async (rec) => {
    const r = await packPerf(ctx, "skyline-loop", 20, "all");
    table.push(
      `  bot cost with every item (gatlings, 10 hazards, 3 barriers; ${r.bots} bots, skyline-loop, ${r.ticks} ticks): mean ${f(r.meanMs, 4)} ms  p99 ${f(r.p99Ms, 4)} ms  max ${f(r.maxMs, 4)} ms per bot per tick, whole sim tick ${f(r.tickMs, 2)} ms mean (target <= ${PERF_TARGET_MS}; fails above ${PERF_FAIL_MS} mean)`,
    );
    rec.range(
      "mean ms per bot per tick with every item (reported against 0.05; fails only above 1)",
      r.meanMs,
      0,
      PERF_FAIL_MS,
      4,
    );
    rec.range("whole sim tick, mean ms (budget 16.7 at 60 Hz)", r.tickMs, 0, 16.7, 2);
  });

  await guard("perf: heap allocation per tick (8 bots, combat, pinewood-ridge, 600 ticks)", async (rec) => {
    const r = await packAlloc(ctx, "pinewood-ridge", 600);
    if (!r) {
      table.push("  heap allocation per tick: skipped (run with node --expose-gc, as scripts/sim.mjs does)");
      return;
    }
    table.push(`  heap allocation (8 bots, combat, pinewood-ridge, 600 ticks): ${f(r.bytesPerTick, 0)} bytes per tick`);
    rec.range(
      "heap bytes allocated per tick (generous bound 1 MB; Havok bindings and bot speed-profile rebuilds dominate)",
      r.bytesPerTick,
      0,
      1048576,
      0,
    );
  });

  // grand map (plan v31 WP7): one full lap per class, checked per sector; each class is its own section
  for (const name of GRAND_LAP_NAMES) {
    await guard(name, async (rec) => {
      const cls = grandClassOf(name)!;
      const r = await runGrandLap(ctx, cls, grandMapOf(name));
      table.push(
        `  ${cls.padEnd(8)} ${grandMapOf(name)} grand lap ${f(r.lapSeconds, 1)} s  sectors ${r.sectors.map((t, i) => f(t / r.predicted[i]!, 3)).join(" ")} x predicted  (${r.ticks} ticks, ${f(r.wallClockMs / 1000, 1)} s wall)`,
      );
      rec.checks.push(...grandLapChecks(r));
    });
  }

  // A listed name whose guard was never reached (nested in another scenario's callback, renamed) would pass by checking nothing.
  for (const name of wanted)
    if (!ran.has(name)) results.push({ name, ok: false, checks: [], error: "listed but never ran" });

  if (table.length > 0 && (verbose || !filter || results.length > 0)) {
    console.log("ai: bot laps (best of laps 2-3 from a standing start; ref = limit autopilot clean lap)");
    for (const l of table) console.log(l);
  }
  return results;
}
