// Resolves a difficulty into one bot's skill: the TUNING.ai.difficulty row with seeded +-skillJitter per field.
import { TUNING } from "../config/tuning";
import type { BotDifficulty, BotSkill } from "./types";

const FIELDS: readonly (keyof BotSkill)[] = [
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
