// Map registry. Add new maps here; ids are stable (used in URLs and saved settings).
import { CANAL_QUARTER, CANAL_QUARTER_ROAD_SPEC } from "./canalQuarter";
import { CITY_TEST } from "./cityTest";
import { CITY_TEST_NIGHT } from "./cityTestNight";
import { FROSTLINE_PASS, FROSTLINE_ROAD_SPEC } from "./frostlinePass";
import { SKYLINE_LOOP, SKYLINE_LOOP_ROAD_SPEC } from "./skylineLoop";
import { PINEWOOD_RIDGE, PINEWOOD_ROAD_SPEC } from "./pinewoodRidge";
import { SUNSET_CANYON, SUNSET_CANYON_ROAD_SPEC } from "./sunsetCanyon";
import { TEST_OVAL } from "./testOval";
import type { RoadSpec } from "./roadDsl";
import type { MapDefinition } from "./types";

export const MAPS: readonly MapDefinition[] = [PINEWOOD_RIDGE, SUNSET_CANYON, CANAL_QUARTER, SKYLINE_LOOP, FROSTLINE_PASS];

/** Road DSL specs of the maps built with roadDsl, by map id (unit: checks run widthProblems on each). */
export const ROAD_SPECS: Readonly<Record<string, RoadSpec>> = {
  [PINEWOOD_RIDGE.id]: PINEWOOD_ROAD_SPEC,
  [SUNSET_CANYON.id]: SUNSET_CANYON_ROAD_SPEC,
  [CANAL_QUARTER.id]: CANAL_QUARTER_ROAD_SPEC,
  [SKYLINE_LOOP.id]: SKYLINE_LOOP_ROAD_SPEC,
  [FROSTLINE_PASS.id]: FROSTLINE_ROAD_SPEC,
};

/** Development maps: loadable (`?map=<id>` with debug, tests, sandbox files) but only listed in the menus in debug mode. */
export const DEV_MAPS: readonly MapDefinition[] = [TEST_OVAL, CITY_TEST, CITY_TEST_NIGHT];

/** Every registered map, menu and dev. Lookups by id search this; menus list MAPS only. */
export const ALL_MAPS: readonly MapDefinition[] = [...MAPS, ...DEV_MAPS];

export const DEFAULT_MAP_ID = PINEWOOD_RIDGE.id;

/** The maps a menu lists: the five real tracks, plus the dev maps (after them) in debug mode. */
export function menuMaps(debug: boolean): readonly MapDefinition[] {
  return debug ? ALL_MAPS : MAPS;
}

/** True for a dev map id (test oval, city test maps): playable only in debug mode. */
export function isDevMap(id: string): boolean {
  return DEV_MAPS.some((m) => m.id === id);
}

export function getMap(id: string): MapDefinition | undefined {
  return ALL_MAPS.find((m) => m.id === id);
}
