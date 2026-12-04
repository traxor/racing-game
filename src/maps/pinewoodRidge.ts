// Pinewood Ridge: a forest hill circuit (~3.1 km) shaped like a figure eight. The track climbs a
// wooded ridge (crest, banked right-hander), drops to a lakeside valley, runs a long out-and-back to a
// banked hairpin and comes back up to cross over itself on a bridge.
//
// Layout notes (DSL arc length s from the crossover, see roadDsl.ts): s 0 / LENGTH is the bridge deck
// (pass A, heading NE), s 1346 is the lower road passing underneath (pass B, 8.5 m lower).
import { buildRoad, roadLength } from "./roadDsl";
import type { RoadSegment, RoadSpec } from "./roadDsl";
import type { MapDefinition, TrackPlacement } from "./types";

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

const SPEC: RoadSpec = {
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
};

/** Lap distance (from the start line) of DSL arc length s. */
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });

const DECK = lap(0);

export const PINEWOOD_RIDGE: MapDefinition = {
  id: "pinewood-ridge",
  name: "Pinewood Ridge",
  blurb:
    "A forest hill circuit: blind crest, banked hairpin, a lakeside valley and a bridge you cross twice, once over and once under.",
  difficulty: "medium",
  defaultLaps: 3,
  halfWidth: 7,
  controlPoints: buildRoad(SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(1700, 4.5), at(2150, -4), at(380, 4)],
  pickups: [at(1690, -2), at(690, 0), at(2230, 2)],
  boostPads: [at(2120), at(330)],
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
  ],
};
