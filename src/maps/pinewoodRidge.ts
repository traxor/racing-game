// Pinewood Ridge: a forest hill circuit (~3.1 km) shaped like a figure eight. The track climbs a
// wooded ridge (crest, banked right-hander), drops to a lakeside valley, runs a long out-and-back to a
// banked hairpin and comes back up to cross over itself on a bridge.
//
// Layout notes (DSL arc length s from the crossover, see roadDsl.ts): s 0 / LENGTH is the bridge deck
// (pass A, heading NE), s 1346 is the lower road passing underneath (pass B, 8.5 m lower).
import { buildRoad, roadLength } from "./roadDsl";
import type { RoadSegment, RoadSpec } from "./roadDsl";
import type { ItemRow, MapDefinition, TrackPlacement } from "./types";

const SEGMENTS: RoadSegment[] = [
  // east lobe (clockwise): out over the bridge, ridge, crest, back down to the crossing
  { straight: 150 },
  { turn: 40, radius: 200 },
  { straight: 171.22 },
  { turn: 110, radius: 90 },
  { straight: 130 },
  { turn: 60, radius: 140 },
  { straight: 80 },
  { turn: 60, radius: 150 },
  { straight: 198.83 },
  // west lobe (counter-clockwise): long straight, gentle S, hairpin, return
  { straight: 81.58 },
  { turn: -90, radius: 100 },
  { straight: 200 },
  { turn: -18, radius: 260 },
  { straight: 60 },
  { turn: 18, radius: 260 },
  { straight: 240 },
  { turn: -180, radius: 27 },
  { straight: 60 },
  { turn: 30, radius: 200 },
  { straight: 60 },
  { turn: -30, radius: 200 },
  { straight: 445.79 },
];

const LENGTH = roadLength(SEGMENTS);
/** Start line: 35 m into the long straight after the first left-hander of the west lobe. */
const START_S = 1620;

/** The road as DSL data (exported for the unit: checks: width tapers). */
export const PINEWOOD_ROAD_SPEC: RoadSpec = {
  x: 70,
  z: 155,
  heading: 45,
  segments: SEGMENTS,
  startAt: START_S,
  elevation: [
    [0, 13], // bridge deck
    [200, 17],
    [450, 23],
    [600, 21],
    [750, 25.5], // crest
    [900, 18],
    [1000, 17],
    [1200, 9],
    [1346, 4.5], // lower road under the bridge
    [1500, 1],
    [1650, -2.5],
    [1850, -8],
    [2000, -11],
    [2250, -11],
    [2330, -10],
    [2450, -4],
    [2650, 3],
    [2850, 8],
    [3000, 11.5],
  ],
  banks: [
    { from: 460, to: 634, ramp: 30, bank: 0.1 }, // right-hander on the ridge
    { from: 1428, to: 1585, ramp: 25, bank: -0.08 }, // first left sweep
    { from: 2249, to: 2327, ramp: 30, bank: -0.18 }, // the hairpin
  ],
  // Road widths (default 7 = MapDefinition.halfWidth). Tapers keep ramp >= WIDTH_TAPER x |delta| (roadDsl.ts).
  halfWidth: 7,
  widths: [
    { from: -90, to: 90, ramp: 9, halfWidth: 5.5 }, // bridge deck (the whole span): single file over the crossover
    { from: 700, to: 800, ramp: 9, halfWidth: 5.5 }, // blind crest (750) and the turn-in behind it
    { from: 1560, to: 1790, ramp: 12, halfWidth: 9 }, // start straight: grid room, fan-out into the lakeside S
    { from: 1860, to: 2060, ramp: 6, halfWidth: 8 }, // lakeside straight between the S bends, water on both sides
    { from: 2150, to: 2333, ramp: 24, halfWidth: 11 }, // hairpin braking zone and the hairpin: outside-line passes
  ],
};

/** Lap distance (from the start line) of DSL arc length s. */
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });
const row = (s: number, count: number, spacing?: number): ItemRow => ({ distance: lap(s), count, spacing });

const DECK = lap(0);

export const PINEWOOD_RIDGE: MapDefinition = {
  id: "pinewood-ridge",
  name: "Pinewood Ridge",
  blurb:
    "A forest hill circuit: blind crest, banked hairpin, a lakeside valley and a bridge you cross twice, once over and once under.",
  difficulty: "medium",
  defaultLaps: 3,
  halfWidth: 7,
  controlPoints: buildRoad(PINEWOOD_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(1700, 4.5), at(2150, -4), at(380, 4)],
  // singles: the original three, the inside of the hairpin (left-hander) and the narrow bridge deck (risky lines)
  pickups: [at(1690, -2), at(690, 0), at(2230, 2), at(2290, -5), at(30, 2.5)],
  // one row every ~300-500 m (docs/PLAN-v3-maps.md WP2); |lateral| <= 4.5 outside the straights and the hairpin
  itemRows: [
    row(1870, 4, 2.8), // gentle S after the start
    row(2370, 4, 2.8), // hairpin exit
    row(2760, 4), // long climb to the bridge (straight)
    row(180, 3), // first right-hander after the bridge
    row(480, 3), // entry of the banked ridge corner
    row(982, 3), // after the blind crest
    row(1422, 4, 2.8), // under the bridge, before the lakeside sweep
  ],
  boostPads: [at(2120), at(330)],
  // two repair kits, 1.5 km apart, off the racing line: after the first left-hander and on the run into the bridge
  repairKits: [
    { distance: 900, lateral: -3 },
    { distance: 2400, lateral: 3 },
  ], // lap distances
  // jump ramps (docs/PLAN-v3-maps.md WP3): a kicker on the left of the downhill straight before the crossover underpass
  // (lip at s 1215, landing well before the underpass at 1346; off the line, which stays right for the left sweep at
  // 1428) with an air box; a table on the right of the long west straight. No ramp in the first ~400 m: the lap-1 pack.
  ramps: [
    { distance: lap(1215), lateral: -4, width: 4, length: 7, height: 1.2, kind: "kicker", airBox: true },
    { distance: lap(2880), lateral: 3, width: 5, length: 8, height: 0.8, kind: "table", top: 8 },
  ],
  bridges: [{ from: DECK - 90, to: DECK + 90 }],
  barriers: false,
  boundary: { distance: 45 },
  theme: {
    sunDirection: [-0.5837, -0.7466, 0.3191], // sun at the HDR's own elevation (48.3 deg), azimuth 118.7 deg
    sunColor: [1.0, 0.88, 0.72],
    sunIntensity: 2.3,
    skyZenith: [0.26, 0.48, 0.84],
    skyHorizon: [0.72, 0.8, 0.88],
    haze: [0.72, 0.79, 0.84],
    fogDensity: 0.0016,
    fillIntensity: 0.6,
    // crisp and a little more saturated
    exposure: 1.0,
    contrast: 1.14,
    saturation: 1.15,
    envIntensityScale: 1.1,
    heightFogDensity: 0.0012, // valleys and the lake basin get hazy, ridges stay clear
    heightFogFalloff: 0.045,
    inscatter: 0.45,
    envFile: "/assets/env/kloofendal_48d_partly_cloudy_puresky_2k.hdr",
  },
  terrain: {
    size: 1500,
    resolution: 301,
    hillAmplitude: 18,
    hillWavelength: 260,
    flatMargin: 3,
    blendWidth: 26,
    baseHeight: -14,
    waterLevel: -15,
    surface: "forest",
  },
  scenery: [
    { kind: "conifer", density: 26, minRoadDistance: 6, maxRoadDistance: 170, scale: [0.9, 1.7] },
    { kind: "bush", density: 9, minRoadDistance: 4, maxRoadDistance: 90, scale: [0.7, 1.3] },
    { kind: "rock", density: 1.6, minRoadDistance: 4, maxRoadDistance: 120, scale: [0.6, 1.8], maxSlope: Math.PI / 3 },
    { kind: "grass", density: 45, minRoadDistance: 2.5, maxRoadDistance: 40, scale: [0.8, 1.3] },
    // Rules above are the solid / original set (their indices seed the placement): add new layers below only.
    // Densities are per hectare (100 m x 100 m). Dense meadow band along the road edge and the run-off.
    {
      kind: "grass",
      density: 4500,
      minRoadDistance: 1.5,
      maxRoadDistance: 18,
      scale: [0.92, 1.5],
      roadFalloff: [
        [0, 1],
        [10, 0.85],
        [18, 0.25],
      ],
      maxSlope: Math.PI / 4,
    },
    {
      kind: "grassTall",
      density: 1200,
      minRoadDistance: 3.5,
      maxRoadDistance: 34,
      scale: [0.8, 1.4],
      cluster: { scale: 14, threshold: 0.45 },
      roadFalloff: [
        [0, 0.6],
        [12, 1],
        [34, 0.25],
      ],
      maxSlope: Math.PI / 5,
    },
    // Flowers in meadows: flat low ground only.
    {
      kind: "flowers",
      density: 1000,
      minRoadDistance: 3,
      maxRoadDistance: 60,
      scale: [0.8, 1.3],
      heightRange: [-12, 7],
      slopeRange: [0, 0.12],
      cluster: { scale: 22, threshold: 0.55 },
    },
    // Ferns in clumps under the trees.
    {
      kind: "fern",
      density: 350,
      minRoadDistance: 5,
      maxRoadDistance: 75,
      scale: [0.8, 1.5],
      slopeRange: [0, 0.45],
      cluster: { scale: 18, threshold: 0.52 },
    },
    // Pebbles on slopes.
    {
      kind: "pebbles",
      density: 250,
      minRoadDistance: 3,
      maxRoadDistance: 90,
      scale: [0.1, 0.28],
      slopeRange: [0.2, 0.9],
      cluster: { scale: 9, threshold: 0.45 },
    },
    // Beyond the boundary (45 m): birches by the lake, boulders, a denser tree line, a few broadleaves. Never solid.
    {
      kind: "birch",
      density: 6,
      minRoadDistance: 50,
      maxRoadDistance: 220,
      scale: [0.9, 1.4],
      heightRange: [-14.4, -6],
      slopeRange: [0, 0.35],
      cluster: { scale: 30, threshold: 0.4 },
    },
    {
      kind: "boulder",
      density: 0.8,
      minRoadDistance: 50,
      maxRoadDistance: 170,
      scale: [1.8, 4.5],
      slopeRange: [0, 0.9],
      cluster: { scale: 40, threshold: 0.5 },
    },
    { kind: "conifer", solid: false, density: 40, minRoadDistance: 50, maxRoadDistance: 230, scale: [0.9, 1.9] },
    {
      kind: "broadleaf",
      solid: false,
      density: 6,
      minRoadDistance: 52,
      maxRoadDistance: 160,
      scale: [0.9, 1.4],
      heightRange: [-14, 10],
      cluster: { scale: 35, threshold: 0.5 },
    },
  ],
};
