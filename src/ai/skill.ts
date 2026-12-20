// Resolves a difficulty into one bot's skill: the TUNING.ai.difficulty row with seeded +-skillJitter per field.
import { TUNING } from "../config/tuning";
import { IDENTITY_ASSIST, isIdentityAssist } from "../vehicle/CarClass";
import type { CarAssist } from "../vehicle/CarClass";
import { STOCK_TUNE } from "../vehicle/carTune";
import type { CarTune } from "../vehicle/carTune";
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
 * The tune a bot of each difficulty drives with upgrades on (offline setup toggle; online lobby setting in WP6e): easy stock, medium
 * 1111, hard 1111 (see docs/PLAN-v37-wp6-upgrades.md for how it was picked). Expert is stock too: its assist (5 % top speed, 6 %
 * engine, 3 % grip) is stronger than stage 3 everywhere, and assist and tune never stack, so the expert keeps the assist and is never
 * slower with upgrades on than off. A tune replaces the assist when there is one (resolveCarSpec).
 */
export const BOT_TUNES: Readonly<Record<BotDifficulty, CarTune>> = {
  easy: STOCK_TUNE,
  medium: { tyres: 1, engine: 1, nitro: 1, suspension: 1 },
  hard: { tyres: 1, engine: 1, nitro: 1, suspension: 1 },
  expert: STOCK_TUNE,
};

export const botTune = (difficulty: BotDifficulty): CarTune => BOT_TUNES[difficulty];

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
