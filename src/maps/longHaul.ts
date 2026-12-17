// The Long Haul (plan v31 section 13): a ~15 km grand lap, a road trip in four regions (sectors of the HUD):
//   1. Coast: a small harbour town, then the sea road under the cliffs. The low coast road floods (course phase) and a
//      cliff-top branch runs inland over the headland.
//   2. Forest climb: Pinewood-style forest in switchbacks up the east side; the weather front rolls in from minute 2 (rain
//      `intensityAt`), puddles, a mountain railway level crossing.
//   3. Summit: the pass above the snow line: rockfall under the cliffs, an ice stretch, a rock tunnel through a mountain, and
//      the gorge, a mandatory jump.
//   4. Descent and valley: golden-hour switchbacks, vineyards, long fast sweepers and a dam whose spillway sprays across the road.
// The sun sinks over the race (`theme.sunSweep`) and the terrain blends from forest ground to snow by altitude (`terrain.altBlend`).
// Every position is relative to a named waypoint of `longHaulRoute.ts`, so retuning the route moves the features with it.
import { PINEWOOD_RIDGE } from "./pinewoodRidge";
import { lapAfter, LONG_HAUL_CONTROL_POINTS, LONG_HAUL_DSL_LENGTH, roadPointAt } from "./longHaulRoute";
import type {
  ArcRange,
  ControlPoint,
  CoursePhaseSpec,
  ForceZoneSpec,
  ItemRow,
  MapDefinition,
  RampSpec,
  RockfallZoneSpec,
  RouteBranchSpec,
  SceneryRule,
  SurfaceRange,
  TerrainMound,
  TrackPlacement,
  TunnelSpec,
  WorldEventSpec,
  WorldRect,
} from "./types";
import { TrackSpline } from "../track/TrackSpline";

const HALF_WIDTH = 7;
/** The lap length: the spline's, so the spawn sits 5 m before the start line exactly. */
export const LONG_HAUL_LENGTH = new TrackSpline(LONG_HAUL_CONTROL_POINTS, HALF_WIDTH).length;
export { LONG_HAUL_DSL_LENGTH };

const at = (distance: number, lateral = 0): TrackPlacement => ({ distance, lateral });
const span = (a: number, b: number): ArcRange => ({ from: a, to: b });

// ------------------------------------------------------------------------------------------------ anchors (lap distances)

/** Named lap distances: the probe prints them, the unit checks and the AI scenarios read them. */
export const LONG_HAUL_ANCHORS = {
  coastEnd: lapAfter("coastEnd"),
  forestEnd: lapAfter("passIn"),
  summitEnd: lapAfter("descent"),
  /** The tide's low road (Coast). */
  lowRoad: lapAfter("lowRoad"),
  /** Rail crossing on the leg after the first forest corner. */
  crossing: lapAfter("forestIn", 300),
  /** Rockfall under the pass cliffs. */
  rockfall: lapAfter("pass", 120),
  iceFrom: lapAfter("iceLeg", 120),
  iceTo: lapAfter("iceLeg", 420),
  tunnelFrom: lapAfter("tunnelLeg", 150),
  tunnelTo: lapAfter("tunnelLeg", 560),
  jumpLip: lapAfter("gorgeW", 330),
  dam: lapAfter("valley", 290),
};

/** Sector starts: the lap fractions where Forest, Summit and Valley begin (the HUD's four region sectors). */
export const LONG_HAUL_SECTOR_BOUNDS = [
  LONG_HAUL_ANCHORS.coastEnd,
  LONG_HAUL_ANCHORS.forestEnd,
  LONG_HAUL_ANCHORS.summitEnd,
];

// ------------------------------------------------------------------------------------------------ regions (scenery masks)

/** World rectangles [minX, minZ, maxX, maxZ] of the four regions: scenery rules name them (`SceneryRule.region`). They are
 *  disjoint and cover the plane, so a rule never reaches into the next region's biome. The forest is two rectangles (the
 *  switchbacks swing west of x = 1950); the valley's inland part is far from the road. */
export const LONG_HAUL_REGIONS: { coast: WorldRect[]; forest: WorldRect[]; summit: WorldRect[]; valley: WorldRect[] } =
  {
    coast: [[-9000, -9000, 1950, -1300]],
    forest: [
      [1950, -9000, 9000, 1180],
      [1000, -1300, 1950, 1180],
    ],
    summit: [[-9000, 1180, 9000, 9000]],
    valley: [[-9000, -1300, 1000, 1180]],
  };

// ------------------------------------------------------------------------------------------------ pickups

const LAP = LONG_HAUL_LENGTH;
/** [from, to] lap ranges where no item row, single box or pad goes (tunnel, ice, rail crossing, jump, start grid, switchback apexes). */
const KEEP_CLEAR: [number, number][] = [
  [0, 380],
  [LONG_HAUL_ANCHORS.tunnelFrom - 40, LONG_HAUL_ANCHORS.tunnelTo + 40],
  [LONG_HAUL_ANCHORS.iceFrom - 20, LONG_HAUL_ANCHORS.iceTo + 20],
  [LONG_HAUL_ANCHORS.crossing - 90, LONG_HAUL_ANCHORS.crossing + 90],
  [LONG_HAUL_ANCHORS.jumpLip - 300, LONG_HAUL_ANCHORS.jumpLip + 140],
  [LONG_HAUL_ANCHORS.dam - 150, LONG_HAUL_ANCHORS.dam + 160],
  [LONG_HAUL_ANCHORS.rockfall - 60, LONG_HAUL_ANCHORS.rockfall + 100],
];
/** Moves a lap distance out of any keep-clear range (forward past the end). */
function clearOf(d: number): number {
  for (let pass = 0; pass < 4; pass++) {
    const hit = KEEP_CLEAR.find(([a, b]) => d >= a && d <= b);
    if (!hit) return d;
    d = hit[1] + 12;
  }
  return d;
}

// Pickup density per km as long-test's (2.5 rows / km, 1.6 singles / km, 0.55 boost pads / km, 0.41 kits / km): rows every
// LAP / 38 m, the singles half a gap behind each fourth row, six repair kits.
const ROWS = 38;
const rowGap = LAP / ROWS;
const itemRows: ItemRow[] = [];
for (let i = 0; i < ROWS; i++)
  itemRows.push({
    distance: clearOf(380 + i * rowGap),
    count: 3 + (i % 3),
    spacing: i % 3 === 2 ? 2.6 : i % 3 === 1 ? 2.8 : undefined,
  });
const pickups: TrackPlacement[] = [];
for (let i = 0; i < 24; i++) pickups.push(at(clearOf(210 + rowGap * 0.5 + i * (LAP / 24)), i % 2 ? -2 : 2.5));
const boostPads: TrackPlacement[] = [];
for (let i = 0; i < 8; i++) boostPads.push(at(clearOf(900 + i * (LAP / 8))));
const repairKits: TrackPlacement[] = [];
for (let i = 0; i < 6; i++)
  repairKits.push(at(clearOf(1300 + i * (LAP / 6) + (i === 2 || i === 5 ? 45 : 0)), i % 2 ? 3 : -3));

// ------------------------------------------------------------------------------------------------ coast: the cliff-top branch

const BRANCH_FROM = lapAfter("bay", 250);
const BRANCH_TO = lapAfter("cliffs", 120);
/** [lap offset into the branch's range, metres left of the main road, road height] of the branch's interior points. */
const BRANCH_PLAN: [number, number, number][] = [
  [105, 17, 8.12], // level with the main road until the two surfaces are apart
  [260, 70, 13.5],
  [520, 150, 24],
  [820, 215, 36],
  [1150, 235, 44],
  [1480, 190, 38],
  [1760, 110, 24],
  [1980, 52, 17.1],
];
const cliffTop: RouteBranchSpec = {
  id: "A",
  from: BRANCH_FROM,
  to: BRANCH_TO,
  halfWidth: 7.5,
  junction: 40,
  points: BRANCH_PLAN.map(([m, left, y]): ControlPoint => {
    const p = roadPointAt(Math.min(BRANCH_TO - 80, BRANCH_FROM + m), left);
    return { x: Math.round(p.x), y, z: Math.round(p.z) };
  }),
};

// ------------------------------------------------------------------------------------------------ surfaces

/** Puddle ranges on the straights of the forest climb (rain map: pools; `puddle` aquaplanes above ~110 km/h). */
const PUDDLES: [number, number][] = [
  [lapAfter("forestIn", 200), lapAfter("forestIn", 300)],
  [lapAfter("sw2", 180), lapAfter("sw2", 290)],
  [lapAfter("sw3", 160), lapAfter("sw3", 250)],
  [lapAfter("sw4", 190), lapAfter("sw4", 290)],
  [lapAfter("sw5", 150), lapAfter("sw5", 250)],
];
const surfaces: SurfaceRange[] = [
  ...PUDDLES.map(([a, b]): SurfaceRange => ({ ...span(a, b), kind: "puddle" })),
  { ...span(LONG_HAUL_ANCHORS.iceFrom, LONG_HAUL_ANCHORS.iceTo), kind: "ice" },
];

// ------------------------------------------------------------------------------------------------ jump and force zones

/** The gorge: a full-width kicker; the road has no deck for `JUMP_GAP` m past its lip (docs/PLAN-v31-maps.md section 2). */
export const GORGE_GAP = 30;
const ramps: RampSpec[] = [
  {
    distance: LONG_HAUL_ANCHORS.jumpLip,
    lateral: 0,
    width: 2 * HALF_WIDTH - 2,
    length: 10,
    height: 1.6,
    kind: "kicker",
  },
];

/** The dam's spillway: a sheet of water spraying across the road, on and off (a sideways push + a white mist). */
const forceZones: ForceZoneSpec[] = [
  {
    id: "spillway",
    distance: LONG_HAUL_ANCHORS.dam,
    lateral: 0,
    y: 1.6,
    shape: "box",
    size: [10, 11, 3.2],
    direction: [0, 1, 0.12],
    strength: 2800,
    duty: { period: 45, offset: 12, onFraction: 0.45, gust: true },
    look: "steam",
  },
];

// ------------------------------------------------------------------------------------------------ tunnel and phases

const tunnels: TunnelSpec[] = [{ from: LONG_HAUL_ANCHORS.tunnelFrom, to: LONG_HAUL_ANCHORS.tunnelTo, portal: "rock" }];

/** The tide (docs/PLAN-v31-maps.md section 13): at race time `T` the low coast road floods (standing water over the whole
 *  width), at `T2` the harbour front on the last stretch of the lap is under a hand of water with debris on its right lane. */
export const TIDE_AT_S = 75;
export const HIGH_TIDE_AT_S = 300;
const LOW_ROAD: [number, number] = [lapAfter("lowRoad", -420), lapAfter("lowRoad", 260)];
const HARBOUR_FRONT: [number, number] = [lapAfter("approach", 80), LAP - 60];
const phases: CoursePhaseSpec[] = [
  {
    id: "tide",
    trigger: { kind: "time", t: TIDE_AT_S },
    changes: [{ kind: "surface", from: LOW_ROAD[0], to: LOW_ROAD[1], surface: "puddle" }],
  },
  {
    id: "highTide",
    trigger: { kind: "time", t: HIGH_TIDE_AT_S },
    changes: [
      { kind: "surface", from: HARBOUR_FRONT[0], to: HARBOUR_FRONT[1], surface: "wet" },
      { kind: "closeLane", from: LAP - 260, to: LAP - 150, lateralFrom: 1.5, lateralTo: 6.5, prop: "debris" },
    ],
  },
];

// ------------------------------------------------------------------------------------------------ terrain

/** The pass cliff: its top polyline lies this far left of the road and this far above it (m). */
const ROCKFALL_CLIFF_LEFT = 44;
const ROCKFALL_CLIFF_RISE = 34;
/** Road height at the pass waypoint (m), the cliff top's base. */
const PASS_Y = 290;

/** Big hills beside the route: the summit ranges, the coast's headland and the sea basin (a negative mound). */
const mounds: TerrainMound[] = [
  // the mountain the tunnel runs through
  { ...roadXZ("tunnelLeg", 350, 0), height: 95, sigmaX: 260, sigmaZ: 230 },
  // the summit ranges: peaks 250-400 m over the pass road, outside the boundary
  { x: 400, z: 2560, height: 380, sigmaX: 520, sigmaZ: 380 },
  { x: -900, z: 2480, height: 300, sigmaX: 470, sigmaZ: 340 },
  { x: 1500, z: 2300, height: 260, sigmaX: 380, sigmaZ: 300 },
  { x: -1300, z: 2200, height: 200, sigmaX: 300, sigmaZ: 260 },
  // the sea: a broad basin south of the coast road
  { x: -500, z: -3000, height: -64, sigmaX: 4200, sigmaZ: 560 },
  // the cliff-top headland over the low road
  { x: 700, z: -1560, height: 18, sigmaX: 520, sigmaZ: 160 },
  // the pass cliff over the rockfall stretch (left of the road)
  { ...roadXZ("pass", 120 + 50, ROCKFALL_CLIFF_LEFT + 8), height: ROCKFALL_CLIFF_RISE, sigmaX: 46, sigmaZ: 62 },
];
function roadXZ(waypoint: string, m: number, left: number): { x: number; z: number } {
  const p = roadPointAt(lapAfter(waypoint, m), left);
  return { x: Math.round(p.x), z: Math.round(p.z) };
}

// ------------------------------------------------------------------------------------------------ scenery

/** A region's rules: each gets the region's mask (`SceneryRule.region`). */
function biome(rules: SceneryRule[], region: WorldRect[]): SceneryRule[] {
  return rules.map((r) => ({ ...r, region }));
}

const { coast: COAST, forest: FOREST, summit: SUMMIT, valley: VALLEY } = LONG_HAUL_REGIONS;
/** The vine slopes: the valley floor between the last sweepers and the dam. */
const VINEYARDS: WorldRect[] = [[-2400, -1000, -1250, -100]];

const scenery: SceneryRule[] = [
  // ---- forest climb: the Pinewood rules at ~65% density (the solid set first)
  ...biome(
    [
      { kind: "conifer", density: 17, minRoadDistance: 6, maxRoadDistance: 170, scale: [0.9, 1.7] },
      { kind: "bush", density: 6, minRoadDistance: 4, maxRoadDistance: 90, scale: [0.7, 1.3] },
      {
        kind: "rock",
        density: 1.2,
        minRoadDistance: 4,
        maxRoadDistance: 120,
        scale: [0.6, 1.8],
        maxSlope: Math.PI / 3,
      },
      { kind: "grass", density: 30, minRoadDistance: 2.5, maxRoadDistance: 40, scale: [0.8, 1.3] },
      {
        kind: "grass",
        density: 3000,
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
        kind: "fern",
        density: 330,
        minRoadDistance: 5,
        maxRoadDistance: 75,
        scale: [0.8, 1.5],
        slopeRange: [0, 0.45],
        cluster: { scale: 18, threshold: 0.52 },
      },
      { kind: "conifer", solid: false, density: 26, minRoadDistance: 50, maxRoadDistance: 170, scale: [0.9, 1.9] },
      {
        kind: "boulder",
        density: 0.7,
        minRoadDistance: 50,
        maxRoadDistance: 170,
        scale: [1.8, 4.5],
        slopeRange: [0, 0.9],
        cluster: { scale: 40, threshold: 0.5 },
      },
    ],
    FOREST,
  ),
  // ---- coast: salt-bleached grass, scrub and rocks above the sea, a few wind-bent trees near the harbour
  ...biome(
    [
      {
        kind: "scrub",
        density: 70,
        minRoadDistance: 4,
        maxRoadDistance: 120,
        scale: [0.7, 1.4],
        maxSlope: Math.PI / 4,
      },
      {
        kind: "rock",
        density: 3.4,
        minRoadDistance: 5,
        maxRoadDistance: 120,
        scale: [0.7, 2.2],
        maxSlope: Math.PI / 3,
      },
      { kind: "bush", density: 7, minRoadDistance: 5, maxRoadDistance: 80, scale: [0.6, 1.2] },
      {
        kind: "broadleaf",
        density: 5,
        minRoadDistance: 8,
        maxRoadDistance: 130,
        scale: [0.8, 1.3],
        heightRange: [4, 70],
      },
      {
        kind: "grass",
        density: 2600,
        minRoadDistance: 1.5,
        maxRoadDistance: 22,
        scale: [0.9, 1.4],
        roadFalloff: [
          [0, 1],
          [12, 0.7],
          [22, 0.2],
        ],
        maxSlope: Math.PI / 4,
      },
      {
        kind: "flowers",
        density: 700,
        minRoadDistance: 3,
        maxRoadDistance: 60,
        scale: [0.8, 1.3],
        slopeRange: [0, 0.2],
        cluster: { scale: 22, threshold: 0.55 },
      },
      {
        kind: "boulder",
        density: 1.4,
        minRoadDistance: 40,
        maxRoadDistance: 170,
        scale: [1.8, 4.5],
        slopeRange: [0, 0.9],
      },
    ],
    COAST,
  ),
  // ---- summit: wind-bitten conifers up to the tree line, scree, boulders and dead wood
  ...biome(
    [
      {
        kind: "conifer",
        density: 4.5,
        minRoadDistance: 8,
        maxRoadDistance: 150,
        scale: [0.7, 1.4],
        heightRange: [0, 330],
      },
      {
        kind: "rock",
        density: 3.2,
        minRoadDistance: 4,
        maxRoadDistance: 130,
        scale: [0.8, 2.6],
        maxSlope: Math.PI / 2.6,
      },
      {
        kind: "boulder",
        density: 2.2,
        minRoadDistance: 12,
        maxRoadDistance: 170,
        scale: [2, 5.5],
        slopeRange: [0, 1.0],
      },
      { kind: "deadTree", density: 1.1, minRoadDistance: 8, maxRoadDistance: 130, scale: [0.8, 1.4] },
      {
        kind: "pebbles",
        density: 420,
        minRoadDistance: 3,
        maxRoadDistance: 90,
        scale: [0.1, 0.28],
        slopeRange: [0.1, 0.9],
        cluster: { scale: 9, threshold: 0.45 },
      },
      {
        kind: "grass",
        density: 700,
        minRoadDistance: 2,
        maxRoadDistance: 16,
        scale: [0.7, 1.1],
        roadFalloff: [
          [0, 1],
          [16, 0.2],
        ],
        maxSlope: Math.PI / 5,
      },
    ],
    SUMMIT,
  ),
  // ---- valley: meadows and broadleaf copses in warm light, birches by the dam, vine rows on the slopes
  ...biome(
    [
      { kind: "broadleaf", density: 7, minRoadDistance: 8, maxRoadDistance: 150, scale: [0.9, 1.5] },
      {
        kind: "conifer",
        density: 5,
        minRoadDistance: 10,
        maxRoadDistance: 150,
        scale: [0.9, 1.6],
        heightRange: [60, 400],
      },
      {
        kind: "birch",
        density: 4,
        minRoadDistance: 10,
        maxRoadDistance: 120,
        scale: [0.9, 1.4],
        cluster: { scale: 30, threshold: 0.45 },
      },
      { kind: "bush", density: 5, minRoadDistance: 5, maxRoadDistance: 90, scale: [0.7, 1.2] },
      {
        kind: "rock",
        density: 1.4,
        minRoadDistance: 5,
        maxRoadDistance: 110,
        scale: [0.6, 1.6],
        maxSlope: Math.PI / 3,
      },
      {
        kind: "grass",
        density: 3400,
        minRoadDistance: 1.5,
        maxRoadDistance: 24,
        scale: [0.92, 1.6],
        roadFalloff: [
          [0, 1],
          [12, 0.85],
          [24, 0.25],
        ],
        maxSlope: Math.PI / 4,
      },
      {
        kind: "grassTall",
        density: 900,
        minRoadDistance: 3.5,
        maxRoadDistance: 40,
        scale: [0.8, 1.4],
        cluster: { scale: 14, threshold: 0.45 },
        maxSlope: Math.PI / 5,
      },
      {
        kind: "flowers",
        density: 1100,
        minRoadDistance: 3,
        maxRoadDistance: 70,
        scale: [0.8, 1.3],
        slopeRange: [0, 0.2],
        cluster: { scale: 22, threshold: 0.5 },
      },
      // vineyards: bushes in straight rows on the gentle slopes either side of the road
      {
        kind: "bush",
        density: 5200,
        minRoadDistance: 16,
        maxRoadDistance: 150,
        scale: [0.5, 0.72],
        slopeRange: [0, 0.22],
        rows: { spacing: 6, width: 1.1, angle: 0.52 },
        solid: false,
        heightRange: [20, 130],
      },
    ],
    VALLEY,
  ).map((r) => (r.rows ? { ...r, region: VINEYARDS } : r)),
];

// ------------------------------------------------------------------------------------------------ the map

// ------------------------------------------------------------------------------------------------ world events

/** The mountain railway: a freight train over the forest road at right angles, every 70 s (warning lights and bell 8 s ahead). */
const crossingPose = roadPointAt(LONG_HAUL_ANCHORS.crossing, 0);
const railDir = { x: Math.cos(crossingPose.heading), z: -Math.sin(crossingPose.heading) }; // across the road
const RAIL_HALF = 260;
const railway: WorldEventSpec = {
  id: "mountain-railway",
  kind: "train",
  path: [
    { x: Math.round(crossingPose.x - railDir.x * RAIL_HALF), z: Math.round(crossingPose.z - railDir.z * RAIL_HALF) },
    { x: Math.round(crossingPose.x + railDir.x * RAIL_HALF), z: Math.round(crossingPose.z + railDir.z * RAIL_HALF) },
  ],
  schedule: { periodS: 70, offsetS: 55, jitterS: 4 },
  warnS: 8,
  lethal: true,
  consist: { locomotives: 1, wagons: 10, style: "freight" },
  crossings: [LONG_HAUL_ANCHORS.crossing],
};

/** Rockfall under the pass cliffs: boulders drop on the road every 75 s, or when a blast hits the cliff. */
const rockfall: RockfallZoneSpec = {
  id: "pass-rockfall",
  cliff: [10, 50, 90].map((m) => {
    const p = roadPointAt(LONG_HAUL_ANCHORS.rockfall + m, ROCKFALL_CLIFF_LEFT);
    return { x: Math.round(p.x), z: Math.round(p.z), y: PASS_Y + ROCKFALL_CLIFF_RISE };
  }),
  road: span(LONG_HAUL_ANCHORS.rockfall, LONG_HAUL_ANCHORS.rockfall + 100),
  schedule: { periodS: 75, offsetS: 120, jitterS: 5 },
  triggerByBlast: true,
};

export const LONG_HAUL: MapDefinition = {
  id: "long-haul",
  name: "The Long Haul",
  blurb:
    "A 15 km road trip, about 6:30 a lap: a harbour town and the sea road, a forest climb into the rain, the pass over the snow line with its ice, tunnel and gorge jump, and a golden valley with a dam to the finish.",
  difficulty: "hard",
  defaultLaps: 1,
  scale: "grand",
  halfWidth: HALF_WIDTH,
  controlPoints: LONG_HAUL_CONTROL_POINTS,
  spawn: { distance: LONG_HAUL_LENGTH - 5, lateral: 0 },
  dummies: [at(1500, 4), at(6000, -4), at(11000, 4)],
  pickups,
  itemRows: [
    ...itemRows,
    // the cliff-top branch: a row and a kit of its own (the branch is the longer, higher road)
    { distance: lapAfter("lowRoad", 120), count: 3, spacing: 3, branch: "A" },
    { distance: lapAfter("headland", 230), count: 4, spacing: 3, branch: "A" },
  ],
  ramps,
  jumps: [{ id: "gorge", kicker: 0, gap: GORGE_GAP }],
  forceZones,
  boostPads,
  events: [railway],
  rockfall: [rockfall],
  repairKits: [...repairKits, { distance: lapAfter("lowRoad", 380), lateral: -3, branch: "A" }],
  barriers: false,
  boundary: {
    distance: 45,
    wallWater: true,
    ranges: [{ from: LONG_HAUL_ANCHORS.tunnelFrom - 70, to: LONG_HAUL_ANCHORS.tunnelTo + 70, distance: 14 }],
  },
  branches: [cliffTop],
  phases,
  surfaces,
  tunnels,
  sectorBounds: LONG_HAUL_SECTOR_BOUNDS,
  theme: {
    sunDirection: PINEWOOD_RIDGE.theme.sunDirection,
    sunColor: [1.0, 0.9, 0.76],
    sunIntensity: 2.3,
    skyZenith: [0.26, 0.48, 0.84],
    skyHorizon: [0.72, 0.8, 0.88],
    haze: [0.72, 0.79, 0.84],
    fogDensity: 0.0014,
    fillIntensity: 0.62,
    exposure: 1.0,
    contrast: 1.12,
    saturation: 1.1,
    envIntensityScale: 1.05,
    heightFogDensity: 0.0009,
    heightFogFalloff: 0.012,
    inscatter: 0.4,
    envFile: "/assets/env/kloofendal_48d_partly_cloudy_puresky_2k.hdr",
    // the front rolls in at about minute 2 and thickens over the climb; it never clears within a lap
    weather: {
      rain: {
        intensity: 0.8,
        wind: [3, -1.5],
        puddles: true,
        puddleDensity: 0.35,
        intensityAt: [
          [0, 0],
          [95, 0],
          [140, 0.45],
          [210, 0.8],
          [330, 0.7],
          [400, 0.35],
        ],
      },
    },
    // the sun sinks ~20 degrees over a 6.5 min lap and goes golden; the rain front dims it
    sunSweep: { sinkDeg: 20, overS: 400, warm: [1.0, 0.72, 0.5], dim: 0.78, rainDim: 0.4 },
  },
  terrain: {
    size: 5760,
    resolution: 2,
    hillAmplitude: 22,
    hillWavelength: 300,
    flatMargin: 3,
    blendWidth: 26,
    baseHeight: 0,
    waterLevel: 0,
    surface: "forest",
    mounds,
    tiles: { tileSize: 480, lods: [6, 12, 24] },
    altBlend: { snowFrom: 215, snowTo: 285, valleyBelow: 150 },
  },
  scenery,
};

export const LONG_HAUL_TUNNEL: TunnelSpec = tunnels[0]!;
export const LONG_HAUL_BRANCH: RouteBranchSpec = cliffTop;
export const LONG_HAUL_PHASES: CoursePhaseSpec[] = phases;
