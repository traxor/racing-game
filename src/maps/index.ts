// Map registry. Add new maps here; ids are stable (used in URLs and saved settings).
import { PINEWOOD_RIDGE } from "./pinewoodRidge";
import { SUNSET_CANYON } from "./sunsetCanyon";
import { TEST_OVAL } from "./testOval";
import type { MapDefinition } from "./types";

export const MAPS: readonly MapDefinition[] = [TEST_OVAL, PINEWOOD_RIDGE, SUNSET_CANYON];

export const DEFAULT_MAP_ID = TEST_OVAL.id;

export function getMap(id: string): MapDefinition | undefined {
  return MAPS.find((m) => m.id === id);
}
