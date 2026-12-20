// Map registry. Add new maps here; ids are stable (used in URLs and saved settings).
import { FEATURE_PREVIEW, featureVisible } from "../app/featurePreview";
import { ARENA_TEST } from "./arenaTest";
import { SCRAPYARD } from "./scrapyardArena";
import { BRANCH_TEST } from "./branchTest";
import { CANAL_QUARTER, CANAL_QUARTER_ROAD_SPEC } from "./canalQuarter";
import { CITY_TEST } from "./cityTest";
import { CONTAINER_PORT, CONTAINER_PORT_ROAD_SPEC } from "./containerPort";
import { CITY_TEST_NIGHT } from "./cityTestNight";
import { IRON_GORGE, IRON_GORGE_ROAD_SPEC } from "./ironGorge";
import { EVENTS_TEST } from "./eventsTest";
import { NYC_LANDMARKS } from "./nycLandmarks";
import { JUMP_TEST } from "./jumpTest";
import { RAIN_TEST } from "./rainTest";
import { LONG_TEST } from "./longTest";
import { LONG_HAUL } from "./longHaul";
import { LONG_HAUL_ROAD_SPEC } from "./longHaulRoute";
import { MERIDIAN, MERIDIAN_ROAD_SPEC } from "./meridianInternational";
import { FIVE_BOROUGHS, NYC_ROAD_SPEC } from "./fiveBoroughs";
import { FROSTLINE_PASS, FROSTLINE_ROAD_SPEC } from "./frostlinePass";
import { SKYLINE_LOOP, SKYLINE_LOOP_ROAD_SPEC } from "./skylineLoop";
import { STOCKHOLM, STOCKHOLM_ROAD_SPEC } from "./stockholm";
import { PINEWOOD_RIDGE, PINEWOOD_ROAD_SPEC } from "./pinewoodRidge";
import { SUNSET_CANYON, SUNSET_CANYON_ROAD_SPEC } from "./sunsetCanyon";
import { THAMES_REACH, THAMES_ROAD_SPEC } from "./thamesReach";
import { TEST_OVAL } from "./testOval";
import { TRAINING_GROUNDS, TRAINING_GROUNDS_ROAD_SPEC } from "./trainingGrounds";
import type { RoadSpec } from "./roadDsl";
import type { MapDefinition } from "./types";

/** The menu maps, in the order the track rail lists them: sizes, settings and times of day mixed (no two neighbours
 *  alike), Pinewood Ridge (the default map) first. */
export const MAPS: readonly MapDefinition[] = [
  PINEWOOD_RIDGE,
  THAMES_REACH,
  CONTAINER_PORT,
  FROSTLINE_PASS,
  MERIDIAN,
  CANAL_QUARTER,
  LONG_HAUL,
  SUNSET_CANYON,
  SKYLINE_LOOP,
  IRON_GORGE,
  STOCKHOLM,
  FIVE_BOROUGHS,
];

/** Road DSL specs of the maps built with roadDsl, by map id (unit: checks run widthProblems on each). */
export const ROAD_SPECS: Readonly<Record<string, RoadSpec>> = {
  [PINEWOOD_RIDGE.id]: PINEWOOD_ROAD_SPEC,
  [SUNSET_CANYON.id]: SUNSET_CANYON_ROAD_SPEC,
  [CANAL_QUARTER.id]: CANAL_QUARTER_ROAD_SPEC,
  [SKYLINE_LOOP.id]: SKYLINE_LOOP_ROAD_SPEC,
  [FROSTLINE_PASS.id]: FROSTLINE_ROAD_SPEC,
  [STOCKHOLM.id]: STOCKHOLM_ROAD_SPEC,
  [TRAINING_GROUNDS.id]: TRAINING_GROUNDS_ROAD_SPEC,
  [THAMES_REACH.id]: THAMES_ROAD_SPEC,
  [CONTAINER_PORT.id]: CONTAINER_PORT_ROAD_SPEC,
  [IRON_GORGE.id]: IRON_GORGE_ROAD_SPEC,
  [LONG_HAUL.id]: LONG_HAUL_ROAD_SPEC,
  [MERIDIAN.id]: MERIDIAN_ROAD_SPEC,
  [FIVE_BOROUGHS.id]: NYC_ROAD_SPEC,
};

/** Battle arenas (v40): no laps. In ALL_MAPS (getMap finds them) but in neither menu list until the arena setup UI (WP4) lists them. */
export const ARENA_MAPS: readonly MapDefinition[] = [SCRAPYARD];

/** Development maps: loadable (`?map=<id>` with debug, tests, sandbox files) but only listed in the menus in debug mode. */
export const DEV_MAPS: readonly MapDefinition[] = [
  TEST_OVAL,
  CITY_TEST,
  CITY_TEST_NIGHT,
  NYC_LANDMARKS,
  JUMP_TEST,
  RAIN_TEST,
  LONG_TEST,
  EVENTS_TEST,
  BRANCH_TEST,
  ARENA_TEST,
];

/** Hidden maps: the tutorial's Training Grounds. In ALL_MAPS (getMap and the caches find it), in neither menu list. */
export const TUTORIAL_MAPS: readonly MapDefinition[] = [TRAINING_GROUNDS];

/** Every registered map, menu, dev and tutorial. Lookups by id search this; menus list MAPS (plus DEV_MAPS in debug) only. */
export const ALL_MAPS: readonly MapDefinition[] = [...MAPS, ...ARENA_MAPS, ...DEV_MAPS, ...TUTORIAL_MAPS];

/** The tutorial's map id (src/maps/trainingGrounds.ts). */
export const TUTORIAL_MAP_ID = TRAINING_GROUNDS.id;

export const DEFAULT_MAP_ID = PINEWOOD_RIDGE.id;

/** The maps a menu lists: the real tracks, plus the dev maps (after them) in debug mode. */
export function menuMaps(debug: boolean): readonly MapDefinition[] {
  const arena = featureVisible("arena", debug) ? ARENA_MAPS : [];
  return debug ? [...MAPS, ...arena, ...DEV_MAPS] : [...MAPS, ...arena];
}

/** True for a map id that `?map=` loads only in debug mode: the dev maps (test oval, city test maps) and, while `FEATURE_PREVIEW.arena` is on, the arena maps. */
export function isDevMap(id: string): boolean {
  return DEV_MAPS.some((m) => m.id === id) || (FEATURE_PREVIEW.arena && ARENA_MAPS.some((m) => m.id === id));
}

export function getMap(id: string): MapDefinition | undefined {
  return ALL_MAPS.find((m) => m.id === id);
}
