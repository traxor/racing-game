// Race earnings (v37 WP6b, docs/PLAN-v37-wp6-upgrades.md): what the own car is paid for a finished or abandoned race. Pure
// (no DOM, no Babylon). The numbers are in TUNING.cash. Every line already carries the difficulty and length multipliers, so
// the lines add up to the total and a line is never negative (App.awardCash drops negative lines).
import { TUNING } from "../config/tuning";
import type { BotDifficulty } from "../ai/types";

/** Game modes that pay (`RaceSetup.gameMode`, owned by the arena: absent = "race"). */
export type EarningsMode = "race" | "lastStanding" | "koRace";

export interface EarningLine {
  /** Stable id of the line kind ("finish", "position", "damage", "ko", "clean", or a feature's own). */
  id: string;
  /** Shown on the results Cash panel. */
  label: string;
  /** Whole cash, >= 0. */
  amount: number;
}

/** What `App.awardCash` returns: the lines paid, the sum and the wallet after paying. */
export interface CashReceipt {
  key: string;
  lines: EarningLine[];
  total: number;
  balance: number;
  /** Set (and nothing paid) in the tutorial and the sandbox. */
  refused?: "tutorial" | "sandbox";
}

export interface EarningsInput {
  /** Default "race". An arena round pays the placement, damage and KO lines (no finish line, no clean bonus). */
  gameMode?: EarningsMode;
  /** The own car crossed the line (race) / was still alive at the end (arena). */
  finished: boolean;
  /** 1-based place of the own car and the number of racers. */
  position: number;
  fieldSize: number;
  /** `myStats`: HP dealt, wrecks credited, HP taken. */
  dealt: number;
  wrecks: number;
  taken: number;
  /** `difficultyMultiplier(...)` and `lengthMultiplier(...)` (1 = none). */
  difficultyMult?: number;
  lengthMult?: number;
}

export interface Earnings {
  lines: EarningLine[];
  total: number;
}

const C = TUNING.cash;
const num = (x: number): number => (Number.isFinite(x) ? x : 0);

/** The bots' difficulty as a pay multiplier; no bots (null) = 1. A list (an online lobby's bots) takes the mean. */
export function difficultyMultiplier(d: BotDifficulty | readonly BotDifficulty[] | null | undefined): number {
  if (!d) return 1;
  if (typeof d === "string") return C.difficulty[d] ?? 1;
  if (d.length === 0) return 1;
  return d.reduce((a, x) => a + (C.difficulty[x] ?? 1), 0) / d.length;
}

/** The race length (the map's approximate lap seconds x laps) as a pay multiplier. */
export function lengthMultiplier(raceSeconds: number): number {
  const m = num(raceSeconds) / C.length.refS;
  return Math.min(C.length.max, Math.max(C.length.min, m));
}

/** Pay for finishing in `position` of `n`: 1st of a full grid `position.max`, last 0, a field of 1 pays 0. */
export function positionPay(position: number, n: number): number {
  if (!Number.isFinite(n) || !Number.isFinite(position) || n <= 1 || position < 1) return 0;
  const f = Math.min(1, Math.max(0, (n - position) / Math.max(1, n - 1)));
  return Math.round(C.position.max * Math.pow(f, C.position.exponent));
}

export function raceEarnings(input: EarningsInput): Earnings {
  const mult = num(input.difficultyMult ?? 1) * num(input.lengthMult ?? 1);
  const arena = input.gameMode !== undefined && input.gameMode !== "race";
  const lines: EarningLine[] = [];
  const add = (id: string, label: string, base: number): void => {
    const amount = Math.max(0, Math.round(num(base) * mult));
    if (amount > 0) lines.push({ id, label, amount });
  };
  if (!arena) add("finish", input.finished ? "Finish" : "Did not finish", input.finished ? C.finish : C.dnf);
  add("position", "Position", positionPay(input.position, input.fieldSize));
  add("damage", "Damage dealt", Math.min(C.damage.cap, Math.max(0, num(input.dealt)) * C.damage.perHp));
  add("ko", "Wrecks", Math.min(C.ko.maxCount, Math.max(0, Math.floor(num(input.wrecks)))) * C.ko.each);
  if (!arena && input.finished && input.taken < C.clean.takenUnder) add("clean", "Clean race", C.clean.bonus);
  return { lines, total: lines.reduce((a, l) => a + l.amount, 0) };
}
