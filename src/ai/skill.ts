// Resolves a difficulty into one bot's skill: the TUNING.ai.difficulty row with seeded +-skillJitter per field.
import { TUNING } from "../config/tuning";
import { IDENTITY_ASSIST, isIdentityAssist } from "../vehicle/CarClass";
import type { CarAssist } from "../vehicle/CarClass";
import { STOCK_TUNE } from "../vehicle/carTune";
import type { CarTune, TuneStage } from "../vehicle/carTune";
import type { BotDifficulty, BotSkill } from "./types";

type JitteredKey = Exclude<keyof BotSkill, "assist">;

/** The jittered skill fields (every numeric field of the table row that is not left as it is). */
const FIELDS: readonly JitteredKey[] = [
  "gripUsage",
  "reactionMs",
  "steerNoise",
  "mistakeRate",
  "brakeJitterM",
  "aggression",
  "itemPatienceS",
  "steerRateLimit",
  "pedalRateLimit",
  "steerLagMs",
  "pedalLagMs",
  "noiseTauS",
  "lineErrorM",
  "throttleNoise",
  "brakeBiasM",
  "highSpeedFear",
];

/** The performance bonus of a difficulty's cars (expert only; the others get the identity, which is the plain class). */
export function botAssist(difficulty: BotDifficulty): CarAssist {
  const a = TUNING.ai.difficulty[difficulty].assist;
  return isIdentityAssist(a) ? IDENTITY_ASSIST : a;
}

/**
 * The stage of every part of a bot's car with upgrades on (the race setup toggle): easy stock, medium 1, hard 2. Expert is 0 too: its
 * assist (5 % top speed, 6 % engine, 3 % grip) is stronger than stage 3 everywhere, and assist and tune never stack, so the expert
 * keeps the assist and is never slower with upgrades on than off.
 */
export const BOT_TUNE_STAGE: Record<BotDifficulty, TuneStage> = { easy: 0, medium: 1, hard: 2, expert: 0 };

/**
 * The tune a bot of this difficulty drives with upgrades on (offline setup toggle; online lobby setting in WP6e): all four parts at
 * `BOT_TUNE_STAGE`. Easy and expert get the stock instance (the expert's assist stays; the tune replaces an assist when there is one).
 */
export function botTune(difficulty: BotDifficulty): CarTune {
  const n = BOT_TUNE_STAGE[difficulty];
  return n === 0 ? STOCK_TUNE : { tyres: n, engine: n, nitro: n, suspension: n };
}

/** Every field is the table value times (1 + u * skillJitter), u uniform in [-1, 1]; gripUsage stays <= 1. */
export function resolveBotSkill(difficulty: BotDifficulty, rng: () => number): BotSkill {
  const row = TUNING.ai.difficulty[difficulty];
  const out = { ...row } as BotSkill;
  for (const k of FIELDS) {
    const u = rng() * 2 - 1;
    out[k] = row[k] * (1 + u * TUNING.ai.skillJitter);
  }
  out.gripUsage = Math.min(1, out.gripUsage);
  out.aggression = Math.min(1, out.aggression);
  out.highSpeedFear = Math.min(1, out.highSpeedFear);
  return out;
}
