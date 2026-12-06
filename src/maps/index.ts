// Map registry. Add new maps here; ids are stable (used in URLs and saved settings).
import { CITY_TEST } from "./cityTest";
import { PINEWOOD_RIDGE } from "./pinewoodRidge";
import { SUNSET_CANYON } from "./sunsetCanyon";
import { TEST_OVAL } from "./testOval";
import type { MapDefinition } from "./types";

export const MAPS: readonly MapDefinition[] = [TEST_OVAL, PINEWOOD_RIDGE, SUNSET_CANYON];

/** Development maps: loadable (`?map=<id>`, tests, sandbox files) but not listed in the menus. */
export const DEV_MAPS: readonly MapDefinition[] = [CITY_TEST];

/** Every registered map, menu and dev. Lookups by id search this; menus list MAPS only. */
export const ALL_MAPS: readonly MapDefinition[] = [...MAPS, ...DEV_MAPS];

export const DEFAULT_MAP_ID = TEST_OVAL.id;

export function getMap(id: string): MapDefinition | undefined {
  return ALL_MAPS.find((m) => m.id === id);
}
