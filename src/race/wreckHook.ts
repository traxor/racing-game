// Small pure rules behind `RaceSession.onWreckResolved` (v38). The wrecking damage event can come a tick before the car counts as
// wrecked (`CarHealth.checkWreck`): the session holds it (`wreckingHeld`), and the wreck's item and HP come from that held event.
import type { DamageEvent } from "../vehicle/Damage";

type HeldWreckEvent = Pick<DamageEvent, "item" | "lost">;

/** The item that did it: the held wrecking event's, else this tick's. */
export function resolvedWreckItem<T>(held: { item?: T } | undefined, tickItem: T | undefined): T | undefined {
  return held?.item ?? tickItem;
}

/** The HP the wrecking hit cost: 0 for a wreck with no held event (water, a fall, the world: nothing to read). */
export function resolvedWreckLost(held: HeldWreckEvent | undefined): number {
  return held ? held.lost : 0;
}
