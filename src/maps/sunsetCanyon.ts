// Sunset Canyon: a fast, flowing 3.5 km loop of long sweepers through a canyon at dusk. Gentle
// elevation (+-10 m), canyon walls rising beyond the barriers, dead trees, shrubs and many rocks.
import { buildRoad, roadLength } from "./roadDsl";
import type { BankSection, RoadSegment, RoadSpec } from "./roadDsl";
import type { ItemRow, MapDefinition, RampSpec, TrackPlacement } from "./types";

const SEGMENTS: RoadSegment[] = [
  { straight: 380 }, // 0: main straight (the start line is on it, the closing straight joins it)
  { turn: 45, radius: 240 },
  { straight: 40 },
  { turn: -30, radius: 300 },
  { straight: 40 },
  { turn: 60, radius: 200 },
  { straight: 60 },
  { turn: 50, radius: 170 },
  { turn: -25, radius: 220 },
  { turn: 70, radius: 180 },
  { straight: 526.47 }, // 10: back straight
  { turn: 40, radius: 250 },
  { turn: -20, radius: 350 },
  { turn: 50, radius: 200 },
  { straight: 137.52 }, // 14
  { turn: 35, radius: 220 },
  { turn: -30, radius: 260 },
  { turn: 60, radius: 150 },
  { straight: 100 }, // 18
  { turn: 55, radius: 170 },
  { straight: 150 }, // 20: closing straight
];

const LENGTH = roadLength(SEGMENTS);
const DEG = Math.PI / 180;

/** Arc length where segment `i` starts, and its length. */
function segment(i: number): { start: number; length: number } {
  let s = 0;
  for (let k = 0; k < i; k++) {
    const g = SEGMENTS[k]!;
    s += "straight" in g ? g.straight : Math.abs(g.turn) * DEG * g.radius;
  }
  const g = SEGMENTS[i]!;
  return { start: s, length: "straight" in g ? g.straight : Math.abs(g.turn) * DEG * g.radius };
}
/** Placement on straight segment `i` at fraction f of its length. */
const onSegment = (i: number, f: number, lateral = 0): TrackPlacement => {
  const g = segment(i);
  return { distance: g.start + g.length * f, lateral };
};

// banked sweepers: the tighter the corner, the more bank (up to ~4.5 degrees)
const banks: BankSection[] = [];
for (let i = 0; i < SEGMENTS.length; i++) {
  const g = SEGMENTS[i]!;
  if ("straight" in g || g.radius > 260) continue;
  const { start, length } = segment(i);
  banks.push({ from: start, to: start + length, ramp: 25, bank: Math.sign(g.turn) * Math.min(0.08, 12 / g.radius) });
}

/** The road as DSL data (exported for the unit: checks: width tapers). */
export const SUNSET_CANYON_ROAD_SPEC: RoadSpec = {
  x: -422,
  z: -270,
  heading: 0,
  segments: SEGMENTS,
  startAt: 60, // 60 m into the main straight
  elevation: [
    [0, 0],
    [250, 2],
    [500, 6],
    [700, 10],
    [900, 8],
    [1150, 3],
    [1400, -2],
    [1650, -7],
    [1900, -10],
    [2150, -6],
    [2400, -1],
    [2650, 3],
    [2900, 5],
    [3200, 3],
  ],
  banks,
  // Road widths (default 8 = MapDefinition.halfWidth). Tapers keep ramp >= WIDTH_TAPER x |delta| (roadDsl.ts).
  halfWidth: 8,
  widths: [
    { from: 392, to: 1000, ramp: 12, halfWidth: 10 }, // opening sweepers (segments 1-5): room for a wide line
    { from: 2078, to: 2537, ramp: 12, halfWidth: 10 }, // back-straight exit sweepers (segments 11-13)
    { from: 2580, to: 2700, ramp: 15, halfWidth: 5.5 }, // the gorge: walls close in on the short straight (14)
    { from: 3290, to: 3715, ramp: 12, halfWidth: 10 }, // wide exit of the last corner, closing straight and the first 200 m of the main straight
  ],
};

// lap distances are measured from the start line, 60 m into segment 0 (see startAt)
const LAP0 = 60;
const lapOf = <T extends { distance: number }>(p: T): T => ({
  ...p,
  distance: (((p.distance - LAP0) % LENGTH) + LENGTH) % LENGTH,
});

/** An item row at DSL arc length s. */
const row = (s: number, count: number, spacing?: number): ItemRow => ({
  distance: (((s - LAP0) % LENGTH) + LENGTH) % LENGTH,
  count,
  spacing,
});

export const SUNSET_CANYON: MapDefinition = {
  id: "sunset-canyon",
  name: "Sunset Canyon",
  blurb: "Fast, flowing sweepers carved through a red-rock canyon at dusk. Keep it flat out and keep it clean.",
  difficulty: "easy",
  defaultLaps: 3,
  halfWidth: 8,
  controlPoints: buildRoad(SUNSET_CANYON_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [lapOf(onSegment(0, 0.5, 4.5)), lapOf(onSegment(10, 0.25, 4)), lapOf(onSegment(10, 0.75, -4))],
  pickups: [lapOf(onSegment(0, 0.6, 0)), lapOf(onSegment(10, 0.5, 2)), lapOf(onSegment(20, 0.5, -2))],
  // one row every ~300-500 m (docs/PLAN-v3-maps.md WP2); |lateral| <= 4.5 outside the straights
  itemRows: [
    row(400, 3), // turn-in of the first sweeper
    row(800, 4, 2.8), // short straight between sweepers
    row(1200, 3), // mid sweeper
    row(1560, 4), // start of the back straight
    row(2000, 5), // end of the back straight
    row(2300, 3), // long fast kink
    row(2760, 4), // past the gorge (straight 14 is 5.5 m wide): the pack is through the pinch before the items
    row(3170, 4), // straight 18, before the last sweeper
  ],
  boostPads: [lapOf(onSegment(0, 0.8)), lapOf(onSegment(10, 0.12))],
  // two repair kits, off the line on the wide sweepers (absolute distances, clear of rows, pads and the kicker's zone)
  repairKits: [
    { distance: 1000, lateral: -3.5 },
    { distance: 2440, lateral: 5 },
  ],
  // a kicker over a dry wash on the right of the closing straight (WP3), about a third of the road wide: the racing
  // line and a clean lap pass beside it; it lands 60 m before the grid
  ramps: [
    lapOf<RampSpec>({
      distance: onSegment(20, 0.6).distance,
      lateral: 5.25,
      width: 7,
      length: 7,
      height: 1.2,
      kind: "kicker",
      airBox: true,
    }),
  ],
  barriers: false,
  // narrow: the canyon walls rise from 14 m off the road; you can run up their foot but not climb out
  boundary: { distance: 22 },
  theme: {
    sunDirection: [0.7791, -0.1972, -0.5949], // sun at the HDR's own elevation (11.4 deg), azimuth -52.6 deg
    sunColor: [1.0, 0.52, 0.28],
    sunIntensity: 3.2,
    skyZenith: [0.17, 0.2, 0.42],
    skyHorizon: [0.95, 0.52, 0.34],
    haze: [0.9, 0.56, 0.42],
    fogDensity: 0.0014,
    fillIntensity: 0.9,
    // golden hour that stays readable: brighter exposure and IBL, warm and saturated
    exposure: 1.35,
    contrast: 1.08,
    saturation: 1.12,
    envIntensityScale: 1.7,
    fogStart: 40,
    heightFogDensity: 0.0012,
    heightFogFalloff: 0.03,
    inscatter: 0.8,
    envFile: "/assets/env/qwantani_dusk_2_puresky_2k.hdr",
  },
  terrain: {
    size: 1500,
    resolution: 321,
    hillAmplitude: 10,
    hillWavelength: 220,
    flatMargin: 3,
    blendWidth: 18,
    wallRise: 55,
    wallRiseStart: 14,
    baseHeight: 0,
    surface: "canyon",
  },
  scenery: [
    { kind: "deadTree", density: 1.4, minRoadDistance: 8, maxRoadDistance: 120, scale: [0.8, 1.5] },
    { kind: "bush", density: 3.5, minRoadDistance: 5, maxRoadDistance: 100, scale: [0.6, 1.2] },
    { kind: "rock", density: 7, minRoadDistance: 4, maxRoadDistance: 140, scale: [0.7, 3.2], maxSlope: Math.PI / 2.4 },
    // Rules above are the solid / original set (their indices seed the placement): add new layers below only.
    // Scrub and dry grass on the canyon floor, thinning out away from the road.
    {
      kind: "scrub",
      density: 2000,
      minRoadDistance: 2.5,
      maxRoadDistance: 60,
      scale: [0.8, 1.5],
      heightRange: [-20, 14],
      slopeRange: [0, 0.35],
      cluster: { scale: 18, threshold: 0.35 },
      roadFalloff: [
        [0, 1],
        [20, 0.6],
        [60, 0.2],
      ],
    },
    {
      kind: "grass",
      density: 2500,
      minRoadDistance: 2,
      maxRoadDistance: 24,
      scale: [0.7, 1.1],
      slopeRange: [0, 0.3],
      cluster: { scale: 12, threshold: 0.4 },
      roadFalloff: [
        [0, 1],
        [12, 0.8],
        [24, 0.2],
      ],
    },
    // Pebbles on the flats and on the steep slopes (bare rock).
    {
      kind: "pebbles",
      density: 70,
      minRoadDistance: 2.5,
      maxRoadDistance: 90,
      scale: [0.1, 0.3],
      slopeRange: [0, 0.4],
      cluster: { scale: 10, threshold: 0.45 },
    },
    {
      kind: "pebbles",
      density: 60,
      minRoadDistance: 5,
      maxRoadDistance: 70,
      scale: [0.15, 0.5],
      slopeRange: [0.5, 1.3],
    },
    // Beyond the boundary (22 m): boulders and cacti. Never solid.
    {
      kind: "boulder",
      density: 4,
      minRoadDistance: 26,
      maxRoadDistance: 130,
      scale: [2, 5.5],
      slopeRange: [0, 1.25],
      cluster: { scale: 35, threshold: 0.45 },
    },
    {
      kind: "cactus",
      density: 3,
      minRoadDistance: 26,
      maxRoadDistance: 130,
      scale: [0.8, 1.4],
      heightRange: [-20, 70],
      slopeRange: [0, 0.3],
      cluster: { scale: 30, threshold: 0.5 },
    },
  ],
};
