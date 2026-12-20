// The saved Grand Prix run (own localStorage key): written after each race, read by "Continue cup", cleared when the cup is done or abandoned.
import { sanitizeCupRun } from "../race/cup";
import type { CupRun } from "../race/cup";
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
