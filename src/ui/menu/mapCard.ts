// Map card facts (v31 WP14): the size class, the approximate lap time and the hazard icons a map shows in the track rail,
// derived from the MapDefinition alone (no DOM). Drawn by raceSetupView with the icon markup of hazardIcons.ts; checked by
// the `unit: map cards` suite (src/debug/unitChecksMapCard.ts).
import { mapScale } from "../../maps/scale";
import type { MapDefinition, MapScale } from "../../maps/types";

/** Hazard kinds a card can show, in display order. */
export type MapHazard = "train" | "aircraft" | "rain" | "rockfall" | "jump" | "crane" | "bascule" | "branches";

export const MAP_HAZARD_ORDER: readonly MapHazard[] = [
  "train",
  "aircraft",
  "rain",
  "rockfall",
  "jump",
  "crane",
  "bascule",
  "branches",
];

export const MAP_HAZARD_LABEL: Readonly<Record<MapHazard, string>> = {
  train: "Level crossing: trains",
  aircraft: "Aircraft crossing the road",
  rain: "Rain and wet roads",
  rockfall: "Rockfall",
  jump: "Jump over a gap",
  crane: "Container crane",
  bascule: "Bascule bridge",
  branches: "Route choices",
};

export const MAP_SIZE_LABEL: Readonly<Record<MapScale, string>> = {
  sprint: "Sprint",
  circuit: "Circuit",
  grand: "Grand",
};

/** Sort key: Sprint, Circuit, Grand. */
export const MAP_SIZE_RANK: Readonly<Record<MapScale, number>> = { sprint: 0, circuit: 1, grand: 2 };

/** Mean lap speed used for the approximate lap time, m/s (the measured clean laps run 33 to 42 m/s over the maps). */
export const CARD_MEAN_SPEED_MS = 37;

/** Approximate clean lap, seconds, rounded to 5 s. */
export function approxLapSeconds(lengthM: number): number {
  return Math.max(5, Math.round(lengthM / CARD_MEAN_SPEED_MS / 5) * 5);
}

/** m:ss for a lap estimate. */
export function formatApproxLap(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export interface MapCardFacts {
  size: MapScale;
  sizeLabel: string;
  lapSeconds: number;
  lapText: string;
  hazards: MapHazard[];
}

/** The hazards of a map, from its data: world events, theme weather, rockfall zones, mandatory jumps (a kicker with a
 *  deck gap counts too), route branches. A conditional jump belongs to a bascule and shows as the bascule. */
export function mapHazards(map: MapDefinition): MapHazard[] {
  const has = new Set<MapHazard>();
  for (const e of map.events ?? []) has.add(e.kind);
  if (map.theme?.weather?.rain) has.add("rain");
  if ((map.rockfall?.length ?? 0) > 0) has.add("rockfall");
  if ((map.jumps ?? []).some((j) => !j.conditional) || (map.ramps ?? []).some((r) => (r.gap ?? 0) > 0)) has.add("jump");
  if ((map.branches?.length ?? 0) > 0) has.add("branches");
  return MAP_HAZARD_ORDER.filter((k) => has.has(k));
}

/** The card facts of a map; `lengthM` is the lap length (menuLogic `trackLength`). */
export function mapCardFacts(map: MapDefinition, lengthM: number): MapCardFacts {
  const size = mapScale(map);
  const lapSeconds = approxLapSeconds(lengthM);
  return {
    size,
    sizeLabel: MAP_SIZE_LABEL[size],
    lapSeconds,
    lapText: `~${formatApproxLap(lapSeconds)}`,
    hazards: mapHazards(map),
  };
}
