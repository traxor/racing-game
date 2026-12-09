// Tutorial zones (pure): the lap distance of the player and the named points of the map's `tutorialZones`.
import type { TutorialZone } from "../maps/types";
import { TUTORIAL_ZONE_IDS } from "./script";
import type { TutorialZoneId } from "./script";

/**
 * The player's cumulative lap distance (metres) from the race manager's progress in laps. It is slightly negative on
 * the grid (behind the line) and keeps counting past the finish, so there is no wrap to handle; a teleport back (retry,
 * reset) is a resync of the race state, after which the distance is simply smaller again.
 */
export function lapDistance(progressLaps: number, trackLength: number): number {
  return progressLaps * trackLength;
}

/** The car has passed a zone (a level test: a zone is behind the car once its distance is <= the car's). */
export function zoneReached(s: number, zoneDistance: number): boolean {
  return s >= zoneDistance;
}

/** Zone id -> lap distance; throws when a script zone is missing. */
export function zoneTable(zones: readonly TutorialZone[] | undefined): Map<TutorialZoneId, number> {
  const t = new Map<TutorialZoneId, number>();
  for (const id of TUTORIAL_ZONE_IDS) {
    const z = zones?.find((q) => q.id === id);
    if (!z) throw new Error(`tutorial map has no zone "${id}"`);
    t.set(id, z.distance);
  }
  return t;
}

/** Problems with a map's zone table: missing / duplicate ids, not ascending in the script's order. */
export function checkZones(zones: readonly TutorialZone[] | undefined): string[] {
  const out: string[] = [];
  if (!zones) return ["no tutorialZones"];
  let prev = -Infinity;
  for (const id of TUTORIAL_ZONE_IDS) {
    const hits = zones.filter((z) => z.id === id);
    if (hits.length === 0) out.push(`missing zone ${id}`);
    else if (hits.length > 1) out.push(`duplicate zone ${id}`);
    else {
      if (hits[0]!.distance < prev) out.push(`zone ${id} is before the previous one`);
      prev = hits[0]!.distance;
    }
  }
  return out;
}
