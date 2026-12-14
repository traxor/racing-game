// Item roll weights by race position (pure; the numbers are TUNING.weapons.roll). A car in `position` of `total`
// gets lerp(leaderWeight, lastWeight, (position - 1) / (total - 1)) for each item; the box rolls among them.
import { TUNING } from "../config/tuning";
import type { ItemId } from "../types";

/** Items the car in 1st place never rolls (the Skyhammer: it only ever hits the leader). Their row applies from 2nd place on. */
export const LEADER_NEVER_ROLLS: readonly ItemId[] = ["skyhammer"];

/** Weight of `id` for a car in 1-based `position` of `total` racers (1 car: the leader's weight). */
export function rollWeight(id: ItemId, position: number, total: number): number {
  if (LEADER_NEVER_ROLLS.includes(id) && (position <= 1 || total < 2)) return 0;
  const row = (TUNING.weapons.roll as Record<string, readonly number[]>)[id];
  if (!row) return 1;
  const t = total > 1 ? Math.min(1, Math.max(0, (position - 1) / (total - 1))) : 0;
  return row[0]! + (row[1]! - row[0]!) * t;
}

/** Items that help the car in front (shields, countermeasures, deployables, the rear-firing missile, the smoke screen). */
export const DEFENSIVE_ITEMS: readonly ItemId[] = [
  "rearguard",
  "flares",
  "oil",
  "spikes",
  "barrier",
  "mine",
  "tailgunner",
  "smoke",
];
/** Items that attack or push (homing/unguided rockets, the swarm, the gatling, the ram plate). */
export const OFFENSIVE_ITEMS: readonly ItemId[] = [
  "missile",
  "darts",
  "hornet",
  "gatling",
  "ramplate",
  "chainshot",
  "grapple",
  "skyhammer",
];

/** Items that are neither (the Boost: fuel to burn when the driver wants it). Not in either share. */
export const UTILITY_ITEMS: readonly ItemId[] = ["boost"];

/** The share of rolls (an empty loadout, `total` racers) that are defensive / offensive for a car in `position`. */
export function rollShares(position: number, total: number): { defensive: number; offensive: number } {
  let d = 0;
  let o = 0;
  for (const id of DEFENSIVE_ITEMS) d += rollWeight(id, position, total);
  for (const id of OFFENSIVE_ITEMS) o += rollWeight(id, position, total);
  return { defensive: d / (d + o), offensive: o / (d + o) };
}
