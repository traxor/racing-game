// What a finished cup pays (docs/PLAN-v39-grand-prix.md WP4): pure, paid once through `App.awardCash("cup:<runId>")`
// (idempotent by the key, so a reload or a repeat cannot pay twice). The race cash of each race is paid as usual; this is the extra.
import type { BotDifficulty } from "../ai/types";
import { TUNING } from "../config/tuning";
import type { EarningLine } from "./earnings";
import { difficultyMultiplier } from "./earnings";
import { ordinalWord } from "./cupText";

/** The cup's lines: completing it, and the final place (podium only), both x the bots' difficulty. */
export function cupEarnings(place: number, difficulty: BotDifficulty): EarningLine[] {
  const C = TUNING.cup.cash;
  const mult = difficultyMultiplier(difficulty);
  const lines: EarningLine[] = [{ id: "cupDone", label: "Cup completed", amount: Math.round(C.complete * mult) }];
  const pay = C.place[place - 1] ?? 0;
  if (pay > 0) lines.push({ id: "cupPlace", label: `Cup ${ordinalWord(place)} place`, amount: Math.round(pay * mult) });
  return lines;
}
