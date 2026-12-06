// Map registry. Add new maps here; ids are stable (used in URLs and saved settings).
import { PINEWOOD_RIDGE, PINEWOOD_ROAD_SPEC } from "./pinewoodRidge";
import { SUNSET_CANYON, SUNSET_CANYON_ROAD_SPEC } from "./sunsetCanyon";
import { TEST_OVAL } from "./testOval";
import type { RoadSpec } from "./roadDsl";
import type { MapDefinition } from "./types";

export const MAPS: readonly MapDefinition[] = [TEST_OVAL, PINEWOOD_RIDGE, SUNSET_CANYON];

/** Road DSL specs of the maps built with roadDsl, by map id (unit: checks run widthProblems on each). */
export const ROAD_SPECS: Readonly<Record<string, RoadSpec>> = {
  [PINEWOOD_RIDGE.id]: PINEWOOD_ROAD_SPEC,
  [SUNSET_CANYON.id]: SUNSET_CANYON_ROAD_SPEC,
};

export const DEFAULT_MAP_ID = TEST_OVAL.id;

export function getMap(id: string): MapDefinition | undefined {
  return MAPS.find((m) => m.id === id);
}
