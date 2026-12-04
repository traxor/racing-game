// Sunset Canyon: a fast, flowing 3.5 km loop of long sweepers through a canyon at dusk. Gentle
// elevation (+-10 m), canyon walls rising beyond the barriers, dead trees, shrubs and many rocks.
import { buildRoad, roadLength } from "./roadDsl";
import type { BankSection, RoadSegment, RoadSpec } from "./roadDsl";
import type { MapDefinition, TrackPlacement } from "./types";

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

const SPEC: RoadSpec = {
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
};

// lap distances are measured from the start line, 60 m into segment 0 (see startAt)
const LAP0 = 60;
const lapOf = (p: TrackPlacement): TrackPlacement => ({
  ...p,
  distance: (((p.distance - LAP0) % LENGTH) + LENGTH) % LENGTH,
});

export const SUNSET_CANYON: MapDefinition = {
  id: "sunset-canyon",
  name: "Sunset Canyon",
  blurb: "Fast, flowing sweepers carved through a red-rock canyon at dusk. Keep it flat out and keep it clean.",
  difficulty: "easy",
  defaultLaps: 3,
  halfWidth: 8,
  controlPoints: buildRoad(SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [lapOf(onSegment(0, 0.5, 4.5)), lapOf(onSegment(10, 0.25, 4)), lapOf(onSegment(10, 0.75, -4))],
  pickups: [lapOf(onSegment(0, 0.6, 0)), lapOf(onSegment(10, 0.5, 2)), lapOf(onSegment(20, 0.5, -2))],
  boostPads: [lapOf(onSegment(0, 0.8)), lapOf(onSegment(10, 0.12))],
  barriers: false,
  // narrow: the canyon walls rise from 14 m off the road; you can run up their foot but not climb out
  boundary: { distance: 22 },
  theme: {
    sunDirection: [0.7791, -0.1972, -0.5949], // sun at the HDR's own elevation (11.4 deg), azimuth -52.6 deg
    sunColor: [1.0, 0.52, 0.28],
    sunIntensity: 2.0,
    skyZenith: [0.17, 0.2, 0.42],
    skyHorizon: [0.95, 0.52, 0.34],
    haze: [0.82, 0.5, 0.4],
    fogDensity: 0.0017,
    fillIntensity: 0.5,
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
  ],
};
