// Small pure rules behind `RaceSession.onWreckResolved` (v38). The wrecking damage event can come a tick before the car counts as
// wrecked (`CarHealth.checkWreck`): the session holds it (`wreckingHeld`), and the wreck's item comes from that held event.
/** The item that did it: the held wrecking event's, else this tick's. */
export function resolvedWreckItem<T>(held: { item?: T } | undefined, tickItem: T | undefined): T | undefined {
  return held?.item ?? tickItem;
}
