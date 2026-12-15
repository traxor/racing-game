// City test map (dev only, not in the menu): a flat ~1.6 km street circuit that exercises the WP4 city toolkit
// (docs/PLAN-v3-maps.md): buildings on a 120 m grid, blockades at the side streets, props, a park, a plaza, one canal
// crossed on a bridge, 90 degree corners (radius 16), a one-block jog and a long right-hand sweeper that carves the blocks.
//
// Route (clockwise, DSL arc length s from the south end of the west leg), in grid units of 120 m relative to the grid
// origin: north one block, right to the east, one block east, left to the north, two blocks north, right to the east,
// two blocks east, a 180 degree sweeper (radius 180) round to the south, then three blocks west along the south street
// back to the first corner. The whole loop is shifted so it is centred on the terrain square.
import { buildRoad, roadLength } from "./roadDsl";
import type { RoadSegment, RoadSpec } from "./roadDsl";
import type { MapDefinition, TrackPlacement } from "./types";

const CELL = 120;
const R = 16;
/** Shift of the whole loop (and of the grid) that centres it on the terrain square. */
const SHIFT = { x: -30, z: -60 };

const SEGMENTS: RoadSegment[] = [
  { straight: 88 }, // 0: north on the west leg (the canal bridge is here)
  { turn: 90, radius: R },
  { straight: 88 }, // east, the jog
  { turn: -90, radius: R },
  { straight: 208 }, // north, two blocks
  { turn: 90, radius: R },
  { straight: 224 }, // east, two blocks (the start straight)
  { turn: 180, radius: 180 }, // the sweeper
  { straight: 344 }, // west, three blocks
  { turn: 90, radius: R },
];

const LENGTH = roadLength(SEGMENTS);
/** Start line: 100 m into the east straight (DSL arc length). */
const START_S = 560;
/** DSL arc length where the west leg crosses the canal (z = -120 + shift). */
const CANAL_S = 44;

const SPEC: RoadSpec = {
  x: -240 + SHIFT.x,
  z: -104 + SHIFT.z,
  heading: 0,
  segments: SEGMENTS,
  startAt: START_S,
  // a 0.8 m hump over the canal bridge
  elevation: [
    [CANAL_S, 0.8],
    [CANAL_S + 70, 0],
    [700, 0],
    [1300, 0],
    [LENGTH - 70, 0],
  ],
};

/** Lap distance (from the start line) of DSL arc length s. */
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });

/** Lap distance (from the start line) of DSL arc length s: for the maps built on this layout (rain-test). */
export const CITY_TEST_LAP = lap;

const WORLD = (x: number, z: number): [number, number] => [x + SHIFT.x, z + SHIFT.z];

export const CITY_TEST: MapDefinition = {
  id: "city-test",
  name: "City Test",
  blurb: "Development map for the city toolkit: a street grid with a canal, a park and 90 degree corners.",
  difficulty: "medium",
  defaultLaps: 2,
  halfWidth: 5,
  controlPoints: buildRoad(SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(1300, 2.5), at(1400, -2.5), at(300, 2.5)],
  pickups: [at(600), at(300, -2)],
  itemRows: [{ distance: lap(1450), count: 3 }],
  boostPads: [at(1340)],
  repairKits: [{ distance: 1000, lateral: 2 }], // lap distance
  bridges: [{ from: lap(CANAL_S - 13), to: lap(CANAL_S + 13) }],
  barriers: false,
  boundary: { distance: 5 },
  city: {
    grid: { originX: SHIFT.x, originZ: SHIFT.z, angle: 0, cell: CELL },
    sidewalk: 4,
    districts: [
      { rect: [-480, -480, -130, 480], style: "oldtown", heightRange: [12, 24] },
      { rect: [-130, -480, 130, 480], style: "midrise", heightRange: [20, 45] },
      { rect: [130, -480, 480, -60], style: "warehouse", heightRange: [10, 16] },
      { rect: [130, -60, 480, 480], style: "towers", heightRange: [50, 110] },
    ],
    open: [
      { rect: [95, -100, 215, 90], kind: "park" },
      { rect: [-135, 90, -75, 150], kind: "plaza" },
    ],
  },
  theme: {
    sunDirection: [-0.55, -0.4, -0.73],
    sunColor: [1.0, 0.8, 0.58],
    sunIntensity: 2.0,
    skyZenith: [0.38, 0.56, 0.82],
    skyHorizon: [0.66, 0.78, 0.92],
    haze: [0.93, 0.8, 0.68],
    fogDensity: 0.0013,
    fillIntensity: 0.55,
    saturation: 1.1,
    contrast: 1.12,
    envFile: "/assets/env/kloofendal_48d_partly_cloudy_puresky_2k.hdr",
  },
  terrain: {
    size: 960,
    resolution: 481,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    waterLevel: -1.5,
    // one canal from the west edge, crossing the west leg under its bridge, into a harbour basin inside the loop
    channels: [
      { points: [WORLD(-450, -60), WORLD(-170, -60)], halfWidth: 10, depth: 3.5 },
      { points: [WORLD(-170, -60), WORLD(-30, -60)], halfWidth: 35, depth: 3.5 },
    ],
    surface: "city",
  },
  scenery: [],
};
