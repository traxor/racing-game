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

export const MAPS: readonly MapDefinition[] = [TEST_OVAL, PINEWOOD_RIDGE, SUNSET_CANYON, CANAL_QUARTER, SKYLINE_LOOP];

/** Road DSL specs of the maps built with roadDsl, by map id (unit: checks run widthProblems on each). */
export const ROAD_SPECS: Readonly<Record<string, RoadSpec>> = {
  [PINEWOOD_RIDGE.id]: PINEWOOD_ROAD_SPEC,
  [SUNSET_CANYON.id]: SUNSET_CANYON_ROAD_SPEC,
  [CANAL_QUARTER.id]: CANAL_QUARTER_ROAD_SPEC,
  [SKYLINE_LOOP.id]: SKYLINE_LOOP_ROAD_SPEC,
  [FROSTLINE_PASS.id]: FROSTLINE_ROAD_SPEC,
};

/** Development maps: loadable (`?map=<id>`, tests, sandbox files) but not listed in the menus. */
export const DEV_MAPS: readonly MapDefinition[] = [CITY_TEST, CITY_TEST_NIGHT, FROSTLINE_PASS]; // frostline-pass: moves to MAPS when docs/PLAN-v8-snow.md is done

/** Every registered map, menu and dev. Lookups by id search this; menus list MAPS only. */
export const ALL_MAPS: readonly MapDefinition[] = [...MAPS, ...DEV_MAPS];

export const DEFAULT_MAP_ID = TEST_OVAL.id;

export function getMap(id: string): MapDefinition | undefined {
  return ALL_MAPS.find((m) => m.id === id);
}
