// Frostline Pass: an alpine valley in falling snow (~3.3 km, docs/PLAN-v8-snow.md). The lap runs east along the north
// shore, drops onto a frozen lake and crosses it on a ploughed ice lane (sweeper, straight, an S between marker poles),
// climbs two switchbacks up the valley side, goes through a tunnel in the mountain's shoulder and comes back down a
// fast forest descent to the lodge straight.
//
// Layout notes (DSL arc length s from the DSL origin at the west end of the start straight): the ice lane is s 625-1145
// (the lake outline crosses the road there), the tunnel s 2362-2740 (through the mound at (-466, -75)).
import { buildRoad, roadLength } from "./roadDsl";
import type { RoadSegment, RoadSpec } from "./roadDsl";
import type { ItemRow, MapDefinition, TrackPlacement } from "./types";

const SEGMENTS: RoadSegment[] = [
  { straight: 300 }, // lodge straight (start/finish), heading east
  { turn: 130, radius: 130 }, // down to the lake
  { straight: 70 }, // boat ramp onto the ice
  { turn: -35, radius: 260 }, // ice sweeper (left)
  { straight: 200 }, // ice straight
  { turn: 55, radius: 85 }, // ice S: right ...
  { turn: -20, radius: 85 }, // ... left
  { straight: 80 }, // shore exit
  { turn: 50, radius: 150 }, // bend west along the south shore
  { straight: 283.32 }, // the climb
  { turn: -180, radius: 30 }, // switchback 1 (left)
  { straight: 130 },
  { turn: 180, radius: 30 }, // switchback 2 (right)
  { straight: 90 }, // rock cutting
  { turn: 90, radius: 200 }, // cutting bend (right), heading north
  { straight: 50 }, // south portal
  { turn: 20, radius: 900 }, // tunnel curve (right)
  { straight: 40 }, // north portal
  { straight: 210.02 }, // forest descent
  { turn: 70, radius: 210 }, // descent right-hander
  { straight: 60 }, // back onto the lodge straight
];

const LENGTH = roadLength(SEGMENTS);
/** Start line: 120 m into the lodge straight (room for an 8-car grid behind it). */
const START_S = 120;

/** Ice lane and tunnel, DSL arc length. */
const ICE_FROM = 625;
const ICE_TO = 1145;
const TUNNEL_FROM = 2362;
const TUNNEL_TO = 2740;
/** Road height on the ice: the ice sheet's top is the water level (0); the lane sits 6 cm above it. */
const ICE_Y = 0.06;

export const FROSTLINE_ROAD_SPEC: RoadSpec = {
  x: -16,
  z: 465,
  heading: 90,
  segments: SEGMENTS,
  startAt: START_S,
  elevation: [
    [0, 8],
    [150, 8],
    [300, 7],
    [420, 4.5],
    [520, 1.6],
    [590, 0.3],
    [ICE_FROM, ICE_Y], // flat over the whole lake (repeated keys keep the spline flat)
    [700, ICE_Y],
    [800, ICE_Y],
    [900, ICE_Y],
    [1000, ICE_Y],
    [1100, ICE_Y],
    [ICE_TO, ICE_Y],
    [1180, 0.4],
    [1260, 2.2],
    [1346, 5],
    [1500, 10.5],
    [1629, 16],
    [1724, 20], // switchback 1
    [1854, 26], // switchback 2
    [1948, 30],
    [2038, 32],
    [2200, 35],
    [2352, 36], // south portal
    [2420, 35.6],
    [2560, 33],
    [2716, 30],
    [2780, 29], // north portal
    [2966, 20],
    [3100, 13],
    [3223, 9],
  ],
  banks: [
    { from: 300, to: 595, ramp: 30, bank: 0.05 }, // down to the lake
    { from: 1629, to: 1724, ramp: 20, bank: -0.12 }, // switchback 1
    { from: 1854, to: 1948, ramp: 20, bank: 0.12 }, // switchback 2
    { from: 2966, to: 3223, ramp: 30, bank: 0.07 }, // descent right-hander
  ],
  halfWidth: 7.5,
  widths: [
    { from: 20, to: 280, ramp: 9, halfWidth: 9 }, // lodge straight: grid room
    { from: 640, to: 1130, ramp: 18, halfWidth: 10.5 }, // ice lane: room to slide
    { from: 1620, to: 1955, ramp: 6, halfWidth: 8.5 }, // switchbacks
    { from: 2340, to: 2760, ramp: 3, halfWidth: 7 }, // tunnel
  ],
};

/** Lap distance (from the start line) of DSL arc length s. */
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });
const row = (s: number, count: number, spacing?: number): ItemRow => ({ distance: lap(s), count, spacing });

export const FROSTLINE_PASS: MapDefinition = {
  id: "frostline-pass",
  name: "Frostline Pass",
  blurb:
    "An alpine valley in falling snow: a ploughed ice lane across a frozen lake, switchbacks and a tunnel through the mountain. Explosions break the ice.",
  difficulty: "medium",
  defaultLaps: 3,
  halfWidth: 7.5,
  controlPoints: buildRoad(FROSTLINE_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(200, 4), at(1400, -4), at(2850, 4)],
  pickups: [at(700, -4), at(2250, 2)],
  // no row in the first 400 m (lap-1 pack), none in the ice S or the tunnel
  itemRows: [
    row(900, 4, 3.2), // ice straight
    row(1400, 3), // the climb
    row(1790, 3), // between the switchbacks
    row(2150, 3), // before the cutting
    row(3060, 3), // descent right-hander
    row(3240, 4, 3.2), // run back onto the lodge straight
  ],
  boostPads: [at(960), at(2830, -3)],
  repairKits: [at(1300, -3), at(3150, -3)],
  ramps: [{ distance: lap(2880), lateral: 4, width: 4, length: 7, height: 1.0, kind: "kicker", airBox: true }],
  surfaces: [{ from: lap(ICE_FROM), to: lap(ICE_TO), kind: "ice" }],
  tunnels: [{ from: lap(TUNNEL_FROM), to: lap(TUNNEL_TO), portal: "rock" }],
  // the drop side of the descent
  barriers: [{ from: lap(2790), to: lap(3220) }],
  boundary: {
    distance: 45,
    // along the tunnel and its portal cuttings the wall is the boundary: nobody reaches the mountain above. 4 m: the tube
    // walls end 2.5 m from the road edge and the simplified boundary contour can wander about a metre inward, so this
    // keeps the invisible wall behind the visible one (3.5 m is the least that does)
    ranges: [{ from: lap(TUNNEL_FROM - 40), to: lap(TUNNEL_TO + 40), distance: 4 }],
  },
  // no gate on the ice: a car sunk in a hole respawns on the shore before the lake
  checkpoints: [lap(560), lap(1300), lap(1790), lap(2100), lap(2550), lap(3000)].sort((a, b) => a - b),
  theme: {
    sunDirection: [-0.523, -0.643, -0.56], // azimuth of the snow_field HDR's glow (43 deg), raised to 40 deg: soft shadows under the overcast
    sunColor: [0.95, 0.97, 1.0],
    sunIntensity: 1.1,
    skyZenith: [0.6, 0.65, 0.72],
    skyHorizon: [0.82, 0.84, 0.88],
    haze: [0.8, 0.83, 0.87],
    fogDensity: 0.0032,
    fillIntensity: 0.95,
    exposure: 1.05,
    contrast: 1.0,
    saturation: 0.85,
    heightFogDensity: 0.002, // snow haze in the valley
    heightFogFalloff: 0.03,
    inscatter: 0.15,
    envFile: "/assets/env/snow_field_2k.hdr",
    sun: { disc: 0.25, glare: 0.2 }, // overcast: the sun is a muted glow behind the cloud
    weather: { snow: { density: 1, wind: [1.6, -0.9], flakeSize: 0.032 } },
  },
  terrain: {
    size: 1400,
    resolution: 281,
    hillAmplitude: 14,
    hillWavelength: 240,
    flatMargin: 3,
    blendWidth: 26,
    baseHeight: 6,
    waterLevel: 0,
    mounds: [
      { x: -466, z: -75, height: 85, sigmaX: 120, sigmaZ: 200 }, // the mountain over the tunnel
      { x: -700, z: -420, height: 150, sigmaX: 180, sigmaZ: 220 }, // backdrop peaks (beyond the boundary)
      { x: 560, z: -520, height: 120, sigmaX: 160, sigmaZ: 200 },
      { x: -620, z: 520, height: 90, sigmaX: 200, sigmaZ: 140 },
    ],
    frozen: {
      lake: [
        [330, 257],
        [265, 234],
        [179, 155],
        [141, 29],
        [137, -71],
        [167, -137],
        [188, -149],
        [156, -209],
        [225, -267],
        [243, -256],
        [303, -209],
        [380, -112],
        [393, -13],
        [393, 69],
        [398, 127],
        [399, 200],
      ],
      thickness: 0.3,
      bedDepth: 4,
      shore: 20,
      berm: 0.4,
    },
    surface: "alpine",
  },
  scenery: [
    { kind: "conifer", density: 30, minRoadDistance: 6, maxRoadDistance: 170, scale: [0.9, 1.8] },
    { kind: "rock", density: 2, minRoadDistance: 4, maxRoadDistance: 120, scale: [0.6, 1.8], maxSlope: Math.PI / 3 },
    { kind: "deadTree", density: 2, minRoadDistance: 6, maxRoadDistance: 120, scale: [0.8, 1.3] },
    { kind: "bush", density: 4, minRoadDistance: 4, maxRoadDistance: 80, scale: [0.6, 1.1] },
    // Rules above are the solid set (their indices seed the placement): add new layers below only.
    // Alpine biome: dry tufts and scrub poking through the snow (no flowers or ferns), pebbles on the slopes, birches
    // in clumps low down, boulders and rock outcrops, then dense snowy conifers in depth.
    {
      kind: "grassTall",
      density: 150,
      minRoadDistance: 3.5,
      maxRoadDistance: 30,
      scale: [0.5, 0.9],
      cluster: { scale: 14, threshold: 0.62 },
    },
    {
      kind: "pebbles",
      density: 110,
      minRoadDistance: 3,
      maxRoadDistance: 90,
      scale: [0.1, 0.28],
      slopeRange: [0.25, 0.9],
      cluster: { scale: 9, threshold: 0.45 },
    },
    {
      kind: "birch",
      density: 8,
      minRoadDistance: 50,
      maxRoadDistance: 220,
      scale: [0.9, 1.4],
      heightRange: [0.3, 12],
      cluster: { scale: 30, threshold: 0.4 },
    },
    {
      kind: "boulder",
      density: 1.6,
      minRoadDistance: 50,
      maxRoadDistance: 180,
      scale: [1.8, 4.8],
      slopeRange: [0, 0.9],
      cluster: { scale: 40, threshold: 0.5 },
    },
    { kind: "conifer", solid: false, density: 40, minRoadDistance: 50, maxRoadDistance: 260, scale: [1.0, 2.2] },
    {
      kind: "scrub",
      density: 120,
      minRoadDistance: 4,
      maxRoadDistance: 70,
      scale: [0.6, 1.0],
      cluster: { scale: 18, threshold: 0.55 },
    },
    {
      kind: "conifer",
      solid: false,
      density: 25,
      minRoadDistance: 12,
      maxRoadDistance: 120,
      scale: [0.8, 1.55],
      cluster: { scale: 26, threshold: 0.45 },
    },
    {
      kind: "rock",
      solid: false,
      density: 2.4,
      minRoadDistance: 8,
      maxRoadDistance: 200,
      scale: [0.8, 2.6],
      slopeRange: [0.2, 1.0],
      cluster: { scale: 34, threshold: 0.5 },
    },
    {
      kind: "deadTree",
      solid: false,
      density: 1.4,
      minRoadDistance: 10,
      maxRoadDistance: 200,
      scale: [0.8, 1.3],
      cluster: { scale: 40, threshold: 0.55 },
    },
  ],
};
