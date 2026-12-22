// The saved Grand Prix run (own localStorage key): written after each race, read by "Continue cup", cleared when the cup is done or abandoned.
import { cupDefOf, cupHasOpponents, playerPlace, sanitizeCupRun } from "../race/cup";
import type { CupRun } from "../race/cup";
import { cupEarnings } from "../race/cupCash";
import type { CashReceipt, EarningLine } from "../race/earnings";
import type { RaceResult } from "./AppState";
import { submitCup } from "./Records";
import type { KeyValueStore } from "./Records";

export const CUP_RUN_STORAGE_KEY = "racing-game.cup-run";

/** The saved run, or null (none, unreadable, or one the current cups no longer match: dropped). */
export function loadCupRun(store: KeyValueStore): CupRun | null {
  try {
    const raw = store.getItem(CUP_RUN_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeCupRun(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveCupRun(store: KeyValueStore, run: CupRun): void {
  try {
    store.setItem(CUP_RUN_STORAGE_KEY, JSON.stringify(run));
  } catch (e) {
    console.warn("[Cup] could not save the run", e);
  }
}

/** KeyValueStore has no remove: an empty value reads as "no run". */
export function clearCupRun(store: KeyValueStore): void {
  try {
    store.setItem(CUP_RUN_STORAGE_KEY, "");
  } catch {
    /* nothing to clear */
  }
}

/** A finished cup: drops the save, stores the record and pays the cup's own cash (neither without opponents). */
export function finishCup(
  store: KeyValueStore,
  run: CupRun,
  pay: (key: string, lines: readonly EarningLine[]) => CashReceipt,
): Pick<NonNullable<RaceResult["cup"]>, "cash" | "record"> {
  clearCupRun(store);
  const me = run.rows.find((r) => r.isPlayer);
  if (!cupHasOpponents(run)) return {};
  const place = playerPlace(run);
  const out: Pick<NonNullable<RaceResult["cup"]>, "cash" | "record"> = {};
  if (me && cupDefOf(run)) {
    const rec = submitCup(store, run, me.points, place);
    out.record = {
      isBest: rec.isBest,
      bestPoints: rec.record.bestPoints,
      previousBestPoints: rec.previousBestPoints,
    };
  }
  out.cash = pay(`cup:${run.runId}`, cupEarnings(place, run.difficulty));
  return out;
}

export const CUP_HINT_STORAGE_KEY = "racing-game.cup-hint";

/** Whether the first-time "how a cup scores" hint has been shown (a cup was started once). */
export function cupHintSeen(store: KeyValueStore): boolean {
  try {
    return store.getItem(CUP_HINT_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markCupHintSeen(store: KeyValueStore): void {
  try {
    store.setItem(CUP_HINT_STORAGE_KEY, "1");
  } catch {
    /* the hint shows once more */
  }
}
