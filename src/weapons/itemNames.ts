// Display names of the items (pure data, so the menu can name a weapon without importing the gameplay code).
// `src/debug/unitChecksDamage.ts` checks it against `ITEMS[id].name`.
import type { ItemId } from "../types";

export const ITEM_NAMES: Readonly<Record<ItemId, string>> = {
  missile: "Seeker",
  darts: "Darts",
  tailgunner: "Tail-gunner",
  hornet: "Hornet",
  flares: "Flares",
  gatling: "Gatling",
  ramplate: "Ram plate",
  rearguard: "Rear guard",
  oil: "Oil slick",
  spikes: "Spike strip",
  barrier: "Barrier",
  mine: "Proximity mine",
  boost: "Boost",
  smoke: "Smoke",
  chainshot: "Chain shot",
  grapple: "Grapple",
  skyhammer: "Skyhammer",
};
