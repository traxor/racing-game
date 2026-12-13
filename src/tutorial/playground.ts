// Playground mode (docs/PLAN-v24-tutorial-foolproof.md, round 3): the item boxes give the player a fixed rotating sequence over
// all 17 items. Pure and deterministic.
import { ITEM_IDS } from "../types";
import type { ItemId } from "../types";

/** All 17 items, alternating the mounts (roof, rear, front, roof, rear, front, then roof / rear) so the three mounts fill up with
 *  different things. */
export const PLAYGROUND_ORDER: readonly ItemId[] = [
  "missile", // roof
  "oil", // rear
  "grapple", // front
  "darts",
  "smoke",
  "ramplate",
  "tailgunner",
  "spikes",
  "hornet",
  "flares",
  "gatling",
  "barrier",
  "chainshot",
  "rearguard",
  "mine",
  "boost",
  "skyhammer", // v26: the Rookie is the target
];

/**
 * The next item of the sequence from `counter` that is not already mounted (an identical one is only given when every item in
 * the cycle is mounted, which three mounts cannot do). Returns the item and the counter after it.
 */
export function nextPlaygroundItem(mounted: ReadonlySet<ItemId>, counter: number): { item: ItemId; counter: number } {
  const n = PLAYGROUND_ORDER.length;
  for (let k = 0; k < n; k++) {
    const i = (counter + k) % n;
    const item = PLAYGROUND_ORDER[i]!;
    if (!mounted.has(item)) return { item, counter: (i + 1) % n };
  }
  return { item: PLAYGROUND_ORDER[counter % n]!, counter: (counter + 1) % n };
}

/** The sequence covers every item exactly once (a unit check). */
export function playgroundCoversAll(): boolean {
  return PLAYGROUND_ORDER.length === ITEM_IDS.length && new Set(PLAYGROUND_ORDER).size === ITEM_IDS.length;
}
