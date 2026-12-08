// Canal Quarter: a flat 2.34 km harbour district at golden hour (docs/PLAN-v3-maps.md, WP5). A square street grid of
// 130 m blocks cut by a canal system that runs from the harbour (east) through the district to the west edge.
//
// Route (clockwise; DSL arc length s from the south end of the west leg; grid units of 130 m, before SHIFT):
//   - the west leg north through the old town (5 m half-width alleys) over the canal on a plain hump bridge,
//   - the crooked old-town lane (an S of two 75 degree arcs) one block east, north again (alleys),
//   - right (90 degrees, radius 18) onto the north avenue (8 m), with an S-chicane through the market plaza halfway,
//   - right onto the quay boulevard (10 m) along the harbour: the drawbridge over the canal mouth (the harbour-side half
//     is a raised bascule leaf = a kicker with a deck gap and an air box, the other half a normal bridge), then the long
//     harbour sweeper (radius 180),
//   - west along the harbour front (south street, start line), into the fountain loop at the south-west corner: a
//     270 degree right-hand loop round a fountain in a small plaza, out to the north.
// The two squared corners, the chicane and the loop are the slow points; the fast quay, sweeper and harbour front keep
// the high-speed classes in reach of the agile ones (balance: clean-lap spread <= 5%).
import { buildRoad, roadLength } from "./roadDsl";
import type { RoadSegment, RoadSpec } from "./roadDsl";
import type { ItemRow, MapDefinition, RampSpec, TrackPlacement, WorldRect } from "./types";

const CELL = 130;
/** Squared corners. */
const R = 18;
/** The harbour corner (c2) at the end of the fast north avenue: wider, because cars arrive from 190 km/h and an R18
 *  corner there ran most bots wide at the exit. */
const R2 = 30;
/** Fountain loop: entry/exit bend radius and the loop radius round the fountain (the loop is a right-hand corner of
 *  radius LOOP_R at the south-west grid corner, driven the long way round). */
const LOOP_BEND = 20;
const LOOP_R = 30;
/** Plaza chicane: arc radius and angle (a left, a double right, a left: 9.6 m sideways, 109 m along). */
const CHICANE_R = 80;
const CHICANE_A = 20;
const CHICANE_FWD = 4 * CHICANE_R * Math.sin((CHICANE_A * Math.PI) / 180);
/** The old-town lane: an S of two `LANE_A` degree arcs (right, then left) that shifts the route one block east. */
const LANE_A = 60;
const LANE_R = CELL / (2 * (1 - Math.cos((LANE_A * Math.PI) / 180)));
const LANE_FWD = 2 * LANE_R * Math.sin((LANE_A * Math.PI) / 180);
/** West and north legs either side of the lane (from the loop exit at z = -2 CELL + LOOP_R to the corner at 2 CELL). */
const LEG = (4 * CELL - LOOP_R - R - LANE_FWD) / 2;
/** North avenue halves either side of the chicane (x = -2 CELL .. 2 CELL). */
const AVENUE = (4 * CELL - R - R2 - CHICANE_FWD) / 2;
/** Shift of the whole layout (and of the grid) that centres it on the terrain square. */
const SHIFT = { x: 60, z: -10 };

/** Segments by name (segStart looks them up). */
const NAMED: [string, RoadSegment][] = [
  ["west", { straight: LEG }], // west leg north (old-town alleys; canal bridge at z = -CELL)
  ["lane", { turn: LANE_A, radius: LANE_R }], // the crooked old-town lane
  ["lane2", { turn: -LANE_A, radius: LANE_R }],
  ["north", { straight: LEG }], // north through the old town
  ["c1", { turn: 90, radius: R }],
  ["avenue", { straight: AVENUE }], // north avenue east
  ["chicane", { turn: -CHICANE_A, radius: CHICANE_R }], // the market-plaza S-chicane
  ["chicane2", { turn: 2 * CHICANE_A, radius: CHICANE_R }],
  ["chicane3", { turn: -CHICANE_A, radius: CHICANE_R }],
  ["avenue2", { straight: AVENUE }],
  ["c2", { turn: 90, radius: R2 }],
  ["quay", { straight: 2 * CELL - R2 + (2 * CELL - 180) }], // the quay boulevard south (drawbridge over the canal mouth)
  ["sweeper", { turn: 90, radius: 180 }], // the harbour sweeper
  ["south", { straight: 5 * CELL - 180 - LOOP_R }], // the harbour front west (start line)
  ["loop", { turn: -90, radius: LOOP_BEND }], // the fountain loop
  ["loop2", { turn: 270, radius: LOOP_R }],
  ["loop3", { turn: -90, radius: LOOP_BEND }],
];
const SEGMENTS: RoadSegment[] = NAMED.map(([, g]) => g);

const LENGTH = roadLength(SEGMENTS);
const DEG = Math.PI / 180;

/** Arc length where segment `name` starts. */
function segStart(name: string): number {
  const i = NAMED.findIndex(([n]) => n === name);
  let s = 0;
  for (let k = 0; k < i; k++) {
    const g = SEGMENTS[k]!;
    s += "straight" in g ? g.straight : Math.abs(g.turn) * DEG * g.radius;
  }
  return s;
}

/** Start line: 150 m into the harbour front (DSL arc length). */
const START_S = segStart("south") + 150;
/** DSL arc length where the west leg crosses the canal (z = -CELL) and the quay the canal mouth (z = 0). */
const CANAL1_S = CELL - LOOP_R;
const CANAL2_S = segStart("quay") + (2 * CELL - R2);
/** Canal half-width (water) and the drawbridge: lip on the near bank, deck gap over the water to the far bank. */
const CANAL_HW = 7;
const LIP_S = CANAL2_S - CANAL_HW - 2;
const GAP = 2 * (CANAL_HW + 2);
/** Fountain (loop centre), unshifted: the south-west corner (-3 CELL, -2 CELL) pushed out by the entry bend. */
const FOUNTAIN = { x: -3 * CELL - LOOP_BEND, z: -2 * CELL - LOOP_BEND };

/** Lap distance (from the start line) of DSL arc length s. */
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });
const row = (s: number, count: number, spacing?: number): ItemRow => ({ distance: lap(s), count, spacing });

/** The road as DSL data (exported for the unit: checks: width tapers). */
export const CANAL_QUARTER_ROAD_SPEC: RoadSpec = {
  x: -3 * CELL + SHIFT.x,
  z: -2 * CELL + LOOP_R + SHIFT.z,
  heading: 0,
  segments: SEGMENTS,
  startAt: START_S,
  // flat, with a 0.6 m hump over the old-town canal bridge (the drawbridge stays level: its landing must be flat)
  elevation: [
    [CANAL1_S - 60, 0],
    [CANAL1_S, 0.6],
    [CANAL1_S + 60, 0],
    [700, 0],
    [1200, 0],
    [1600, 0],
    [2100, 0],
  ],
  halfWidth: 8,
  widths: [
    // old-town alleys (the S lane and the north leg); the west leg and its canal bridge stay avenue-wide, because a
    // bridge parapet's blunt end at the edge of a 5 m alley wrecks every car that strays a metre off the line
    { from: CANAL1_S + 13 + 20, to: segStart("c1"), ramp: 18, halfWidth: 5 },
    { from: segStart("quay"), to: segStart("south"), ramp: 12, halfWidth: 10 }, // quay boulevard and harbour sweeper
  ],
};

const WORLD = (x: number, z: number): [number, number] => [x + SHIFT.x, z + SHIFT.z];
const RECT = (x0: number, z0: number, x1: number, z1: number): WorldRect => [
  x0 + SHIFT.x,
  z0 + SHIFT.z,
  x1 + SHIFT.x,
  z1 + SHIFT.z,
];

/** Harbour water: east of the quay and outside the sweeper (centre (2 CELL - 180, -2 CELL + 180), unshifted). */
function harbour(): { points: [number, number][]; halfWidth: number; depth: number }[] {
  const cx = 2 * CELL - 180;
  const cz = -2 * CELL + 180;
  const arc: [number, number][] = [];
  for (let a = 0; a <= 90; a += 10) arc.push(WORLD(cx + 266 * Math.cos(a * DEG), cz - 266 * Math.sin(a * DEG)));
  return [
    { points: [WORLD(380, -600), WORLD(380, 600)], halfWidth: 92, depth: 4 },
    { points: arc, halfWidth: 60, depth: 4 },
  ];
}

export const CANAL_QUARTER: MapDefinition = {
  id: "canal-quarter",
  name: "Canal Quarter",
  blurb:
    "Squared-off streets, cobbled alleys and a harbour sweeper at golden hour. Jump the raised drawbridge for an item, or keep it down and stay dry.",
  difficulty: "medium",
  defaultLaps: 3,
  halfWidth: 8,
  controlPoints: buildRoad(CANAL_QUARTER_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(segStart("avenue") + 60, -4.5), at(segStart("sweeper") + 120, -6), at(segStart("south") + 250, 4.5)],
  // the box inside the fountain loop (on the loop, past its far side)
  pickups: [at(segStart("loop2") + 0.55 * 270 * DEG * LOOP_R, 0)],
  // seven rows, one every ~230-430 m (mean 330), plus the loop box and the drawbridge air box; 3 boxes at 2.8 m in the alleys, 5 on the quay sweeper
  itemRows: [
    row(segStart("west") + 40, 3, 2.8), // west leg, out of the fountain loop, before the canal bridge
    row(segStart("north") + 40, 3, 2.8), // old-town north leg
    row(segStart("avenue") + 120, 4), // north avenue, before the plaza
    row(segStart("avenue2") + 100, 4), // north avenue, after the plaza
    row(segStart("quay") + 140, 4), // quay, before the drawbridge (the leaf side stays clear: rows sit across the road)
    row(segStart("sweeper") + 200, 5), // harbour sweeper
    row(segStart("south") + 350, 4), // harbour front, before the fountain loop
  ],
  boostPads: [at(segStart("west") + 15), at(segStart("south") + 60)],
  // two repair kits: the old-town west run after the fountain loop, and the north avenue stretch
  repairKits: [{ distance: 640, lateral: -3 }, { distance: 1500, lateral: 3 }], // lap distances
  // the drawbridge: the harbour-side half of the quay is a raised bascule leaf (a kicker 7 m wide from 2 m left of the centre line, 1.4 m lip) with no
  // deck over the canal behind it; the other half is a normal bridge. A half-road leaf (not the WP3 full-width rule):
  // the jump is optional, and a slow car on a full-width leaf would always end in the canal.
  ramps: [
    {
      distance: lap(LIP_S),
      lateral: -5.5,
      width: 7,
      length: 8,
      height: 1.4,
      kind: "kicker",
      airBox: true,
      gap: GAP,
    } satisfies RampSpec,
  ],
  // concrete barriers along the quay and the harbour sweeper (the drawbridge canal and the harbour). They start 60 m
  // into the quay, where the line is back near the centre: a blunt barrier end at the wide exit of corner c2 wrecks
  // cars. The old-town bridge has only its parapets (a barrier past them would end at the edge of the alley).
  barriers: [{ from: lap(segStart("quay") + 60), to: lap(segStart("south")) }],
  bridges: [
    { from: lap(CANAL1_S - 13), to: lap(CANAL1_S + 13) },
    { from: lap(LIP_S - 1), to: lap(LIP_S + GAP + 4) },
  ],
  boundary: { distance: 5 },
  city: {
    grid: { originX: SHIFT.x, originZ: SHIFT.z, angle: 0, cell: CELL },
    sidewalk: 4,
    districts: [
      { rect: RECT(-600, -600, -200, 600), style: "oldtown", heightRange: [11, 22] },
      { rect: RECT(150, -600, 600, 600), style: "warehouse", heightRange: [9, 16] },
      { rect: RECT(-200, -600, 150, -200), style: "warehouse", heightRange: [9, 15] },
      { rect: RECT(-200, -200, 150, 600), style: "midrise", heightRange: [18, 38] },
    ],
    open: [
      // the fountain plaza round the loop
      { rect: RECT(FOUNTAIN.x - 52, FOUNTAIN.z - 52, FOUNTAIN.x + 52, FOUNTAIN.z + 45), kind: "plaza" },
      { rect: RECT(-80, 2 * CELL - 22, 80, 2 * CELL + 40), kind: "plaza" }, // the market plaza (chicane)
    ],
    fountains: [{ x: FOUNTAIN.x + SHIFT.x, z: FOUNTAIN.z + SHIFT.z, radius: 10 }],
  },
  theme: {
    // low warm sun from the west, 15 deg off the east-west streets: long shadows down them (HDR elevation 11.4 deg)
    sunDirection: [0.947, -0.198, -0.254],
    sunColor: [1.0, 0.66, 0.38],
    sunIntensity: 3.0,
    skyZenith: [0.3, 0.42, 0.66],
    skyHorizon: [0.96, 0.68, 0.45],
    haze: [0.94, 0.7, 0.5],
    fogDensity: 0.0012,
    fillIntensity: 0.75,
    exposure: 1.3,
    contrast: 1.08,
    saturation: 1.1,
    envIntensityScale: 1.5,
    fogStart: 60,
    heightFogDensity: 0.001,
    heightFogFalloff: 0.04,
    inscatter: 0.7,
    envFile: "/assets/env/hilly_terrain_01_puresky_2k.hdr",
  },
  terrain: {
    size: 1000,
    resolution: 501,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    waterLevel: -1.5,
    channels: [
      // the canal: from the harbour west along z = 0 (under the drawbridge), south along x = -CELL, west along z = -CELL
      // (under the old-town bridge) to the edge
      {
        points: [WORLD(300, 0), WORLD(-CELL, 0), WORLD(-CELL, -CELL), WORLD(-600, -CELL)],
        halfWidth: CANAL_HW,
        depth: 3.5,
      },
      ...harbour(),
    ],
    surface: "city",
  },
  scenery: [],
};

/** Lap distance where each named segment starts (docs, probes). */
export const CANAL_QUARTER_SEGMENTS: Record<string, number> = Object.fromEntries(
  NAMED.map(([n]) => [n, lap(segStart(n))]),
);
