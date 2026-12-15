// Container Port (plan v31 section 12): a small combat arena circuit, ~1.45 km, through a container terminal on an overcast
// morning. Stacked shipping containers in colour blocks form tight canyons (solid, AI-aware boxes: `CitySpec.containers`,
// src/track/containerYard.ts), gantry cranes and ships stand on the quay, and the route is a figure eight whose crossover is
// a raised deck over the yard street.
//
// Route (waypoints in `RAW`, driving order, 90 degree corners filleted at R 12; x east, z north, before SHIFT):
//   - the quay straight west along the water (start line), north up the west canyon C2 (crane lanes),
//   - a yard jog (S) east, then the long street east: up onto the container bridge over the yard street (the crossover X),
//     down again and left into the east canyon C1 (crane lanes) north,
//   - a westward zig-zag round the stack blocks at the top, then south down the yard street (under the bridge) and a
//     last jog onto the quay.
//
// Lane closures (a gantry crane drops a container into one lane of each canyon): `MapDefinition.phases`, `closeLane` with the
// `container` prop; lane A is the left half of the canyon, lane B the right half. Never both closed.
import { buildRoad, filletPolyline, roadLength, roadPoseAt } from "./roadDsl";
import type { RoadSegment, RoadSpec } from "./roadDsl";
import type {
  ArcRange,
  CityContainerBlock,
  ContainerCrane,
  ContainerShip,
  CoursePhaseSpec,
  ItemRow,
  MapDefinition,
  PhaseChange,
  SurfaceRange,
  TrackPlacement,
  WorldRect,
} from "./types";

/** Canyon corner radius and the road half-widths (metres): the yard streets, the canyons and the quay. */
const R = 32;
const HW_STREET = 9;
const HW_CANYON = 10;
const HW_QUAY = 11;
const HW_BRIDGE = 6;
/** Shift of the whole layout that centres it on the terrain square. */
const SHIFT = { x: 100, z: -10 };

/** Corner points in driving order (x, z), before SHIFT. Leg i runs from point i to point i + 1. */
const RAW: [number, number][] = [
  [170, 0], //   0  L: east end of the bridge street, north up C1
  [170, 100], //  1  L: west
  [105, 100], //  2  R: north
  [105, 175], //  3  L: west
  [0, 120], //    4  L: south, down the yard street (under the bridge)
  [0, -80], //    5  R: south-west
  [-60, -145], // 6  R: west onto the quay
  [-380, -145], // 7  R: north up C2
  [-380, 0], //   8  R: east, the long street over the bridge
];
const N = RAW.length;
const PTS: [number, number][] = RAW.map(([x, z]) => [x + SHIFT.x, z + SHIFT.z]);
const FILLET = filletPolyline(PTS, R);
const SEGMENTS: RoadSegment[] = FILLET.segments;
const LENGTH = roadLength(SEGMENTS);
const DEG = Math.PI / 180;

// corner arcs: turn segment k belongs to corner (k + 1) % N
const cornerStart: number[] = new Array<number>(N).fill(0);
const cornerEnd: number[] = new Array<number>(N).fill(0);
const tangent: number[] = new Array<number>(N).fill(0);
{
  let s = 0;
  let k = 0;
  for (const seg of SEGMENTS) {
    if ("straight" in seg) {
      s += seg.straight;
    } else {
      const c = (k + 1) % N;
      cornerStart[c] = s;
      s += Math.abs(seg.turn) * DEG * seg.radius;
      cornerEnd[c] = s;
      tangent[c] = seg.radius * Math.tan((Math.abs(seg.turn) * DEG) / 2);
      k++;
    }
  }
}
/** DSL arc length of the point `d` metres along leg `i` (from corner point i toward point i + 1), not wrapped: a range over the
 *  DSL origin (the middle of leg 0) keeps `from < to`. */
function legArcU(i: number, d: number): number {
  return cornerEnd[i]! + (d - tangent[i]!);
}
/** The same wrapped into [0, LENGTH). */
function legArc(i: number, d: number): number {
  return ((legArcU(i, d) % LENGTH) + LENGTH) % LENGTH;
}

/** The two crossings of the figure eight: the bridge deck (east-going along z = 0) and the yard street below (x = 0). */
const X_DECK = legArc(8, 380);
const X_STREET = legArc(4, 120);
/** Start line: on the quay straight, 100 m into it. */
const START_S = legArc(6, 100);

const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });
const row = (s: number, count: number, spacing?: number): ItemRow => ({ distance: lap(s), count, spacing });
const span = (s0: number, s1: number): ArcRange => ({ from: lap(s0), to: lap(s1) });

// ------------------------------------------------------------------ the container bridge
const DECK_Y = 4.6;
const RAMP_LEN = 60;
const DECK_HALF = 40;
const BRIDGE_FROM = X_DECK - DECK_HALF - RAMP_LEN + 5;
const BRIDGE_TO = X_DECK + DECK_HALF + RAMP_LEN - 5;

/** Elevation keyframes [s, y] ascending in [0, LENGTH): the deck, its two ramps and level anchors every 200 m elsewhere. */
function elevationKeys(): [number, number][] {
  const lo = X_DECK - DECK_HALF - RAMP_LEN;
  const hi = X_DECK + DECK_HALF + RAMP_LEN;
  const wrap = (s: number): number => ((s % LENGTH) + LENGTH) % LENGTH;
  const inBridge = (s: number): boolean => {
    const d = wrap(s - lo);
    return d <= hi - lo + 120 || d >= LENGTH - 120;
  };
  const keys: [number, number][] = [
    [wrap(lo), 0],
    [wrap(lo + 5), 0.2],
    [wrap(X_DECK - DECK_HALF), DECK_Y],
    [wrap(X_DECK + DECK_HALF), DECK_Y],
    [wrap(hi - 5), 0.2],
    [wrap(hi), 0],
  ];
  for (let s = 100; s < LENGTH; s += 200) if (!inBridge(s)) keys.push([s, 0]);
  return keys.sort((a, b) => a[0] - b[0]);
}

/** The road as DSL data (exported for the unit: checks: width tapers). */
export const CONTAINER_PORT_ROAD_SPEC: RoadSpec = {
  x: FILLET.x,
  z: FILLET.z,
  heading: FILLET.heading,
  segments: SEGMENTS,
  startAt: START_S,
  elevation: elevationKeys(),
  halfWidth: HW_STREET,
  widths: [
    // the canyons C1 (leg 0) and C2 (leg 10): wider, the lane closures need two lanes
    { from: legArcU(0, 20), to: legArcU(0, 90), ramp: 12, halfWidth: HW_CANYON },
    { from: legArcU(7, 20), to: legArcU(7, 110), ramp: 12, halfWidth: HW_CANYON },
    // the quay
    { from: legArc(6, 20), to: legArc(6, 190), ramp: 18, halfWidth: HW_QUAY },
    // the bridge deck (single file feel, the whole span)
    { from: X_DECK - DECK_HALF - 10, to: X_DECK + DECK_HALF + 10, ramp: 18, halfWidth: HW_BRIDGE },
  ],
};

// ------------------------------------------------------------------ crane lanes (course phases)
/** Where the crane drops its container: lap-distance range along each canyon (one container, 12.2 m long). */
const CONTAINER_LEN = 12.2;
const C1_DROP = legArc(0, 58);
const C2_DROP = legArc(7, 58);
/** Lateral span of lane A (left) / lane B (right) of a canyon, metres from the centre line (container 7.4 wide: three boxes). */
const LANE_A: [number, number] = [-HW_CANYON, -0.6];
const LANE_B: [number, number] = [0.6, HW_CANYON];

/** One phase per lap 2..MAX_LAP: closes one lane in each canyon and re-opens the last lap's. */
const MAX_LAP = 8;
function cranePhases(): CoursePhaseSpec[] {
  const out: CoursePhaseSpec[] = [];
  for (let lapNo = 2; lapNo <= MAX_LAP; lapNo++) {
    const c1Left = lapNo % 2 === 0;
    const c2Left = Math.floor(lapNo / 2) % 2 === 0;
    const close = (drop: number, lane: [number, number]): PhaseChange => ({
      kind: "closeLane",
      from: lap(drop),
      to: lap(drop) + CONTAINER_LEN,
      lateralFrom: lane[0],
      lateralTo: lane[1],
      prop: "container",
    });
    const changes: PhaseChange[] = [];
    if (lapNo > 2) changes.push({ kind: "openLane", ref: `crane${lapNo - 1}` });
    changes.push(close(C1_DROP, c1Left ? LANE_A : LANE_B), close(C2_DROP, c2Left ? LANE_A : LANE_B));
    out.push({ id: `crane${lapNo}`, trigger: { kind: "lap", lap: lapNo }, changes });
  }
  return out;
}

// ------------------------------------------------------------------ container yard (CitySpec.containers)
const RECT = (x0: number, z0: number, x1: number, z1: number): WorldRect => [
  x0 + SHIFT.x,
  z0 + SHIFT.z,
  x1 + SHIFT.x,
  z1 + SHIFT.z,
];
/** Colour blocks: each rect is filled with rows of stacked containers of one palette (only the part within `reach` of the
 *  road is built, and nothing south of the quay). */
const YARD: CityContainerBlock[] = [
  { rect: RECT(-340, -138, -100, -5), axis: "z", levels: [2, 5], palette: "blue" },
  { rect: RECT(-100, -138, -8, -5), axis: "x", levels: [1, 4], palette: "teal" },
  { rect: RECT(8, -138, 260, -5), axis: "z", levels: [2, 5], palette: "orange" },
  { rect: RECT(-340, 5, -8, 220), axis: "x", levels: [2, 5], palette: "red" },
  { rect: RECT(8, 5, 100, 220), axis: "z", levels: [2, 4], palette: "green" },
  { rect: RECT(100, 5, 260, 220), axis: "x", levels: [1, 5], palette: "mixed" },
];

// ------------------------------------------------------------------ harbour decor (cranes, ships, straddle carriers)
/** The quay apron lies between the quay road's south edge (world z -164) and the water (z -196). */
const APRON_Z = -176 + SHIFT.z + 10;
const canyonGantry = (s: number): ContainerCrane => {
  const p = roadPoseAt(CONTAINER_PORT_ROAD_SPEC, s + CONTAINER_LEN / 2);
  return { kind: "yard", x: p.x, z: p.z, heading: p.heading, halfSpan: HW_CANYON + 2.5 };
};
const CRANES: ContainerCrane[] = [
  ...[-235, -140, -45].map((x): ContainerCrane => ({ kind: "quay", x, z: APRON_Z, heading: Math.PI })),
  canyonGantry(C1_DROP),
  canyonGantry(C2_DROP),
];
const SHIPS: ContainerShip[] = [
  { x: -60, z: -212, heading: Math.PI / 2, length: 170, beam: 32, hull: [0.12, 0.2, 0.34] },
  { x: -215, z: -214, heading: -Math.PI / 2, length: 120, beam: 28, hull: [0.4, 0.1, 0.08] },
];
const CARRIERS = [-250, -190, -120, -85, -10].map((x, i) => ({
  x,
  z: APRON_Z - 1,
  heading: Math.PI / 2,
  loaded: i % 2 === 0,
}));

// ------------------------------------------------------------------ puddles (concrete yard)
const PUDDLES: SurfaceRange[] = [
  { ...span(legArc(6, 140), legArc(6, 175)), kind: "puddle" },
  { ...span(legArc(4, 150), legArc(4, 185)), kind: "puddle" },
];

export const CONTAINER_PORT: MapDefinition = {
  id: "container-port",
  name: "Container Port",
  blurb:
    "A tight arena circuit through a container terminal on a grey morning. Container canyons, a crossover on a raised deck, and a gantry crane that closes one lane of a canyon every lap.",
  difficulty: "hard",
  defaultLaps: 6,
  scale: "sprint",
  halfWidth: HW_STREET,
  controlPoints: buildRoad(CONTAINER_PORT_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(legArc(6, 150), 4), at(legArc(4, 60), -4), at(legArc(1, 42), 3)],
  pickups: [at(legArc(5, 28)), at(legArc(5, 40))],
  itemRows: [
    row(legArc(6, 160), 4, 3.4), // quay
    row(legArc(7, 25), 4, 3.4), // C2, before the crane lane
    row(legArc(7, 95), 4, 3.4), // C2, after it
    row(legArc(8, 80), 3, 3), // the long street
    row(legArc(8, 380 + 85), 3, 3), // past the bridge
    row(legArc(0, 22), 4, 3.4), // C1, before the crane lane
    row(legArc(0, 92), 4, 3.4), // C1, after it
    row(legArc(2, 32), 3, 3), // the top zig-zag
    row(legArc(4, 40), 3, 3),
    row(legArc(4, 160), 3, 3), // the yard street south of the crossover
    row(legArc(5, 32), 3, 3),
  ],
  boostPads: [at(legArc(6, 60)), at(legArc(8, 130)), at(legArc(4, 80))],
  // two repair kits, off the racing line: the west jog and the top zig-zag
  repairKits: [at(legArc(8, 40), 4), at(legArc(3, 30), -4)].map((p) => ({ distance: p.distance, lateral: p.lateral })),
  // concrete barriers: the quay only (the yard streets are walled by the stacks)
  barriers: [
    { from: lap(legArc(6, 12)), to: LENGTH },
    { from: 0, to: lap(legArc(7, 0) - 8) },
  ],
  bridges: [{ ...span(BRIDGE_FROM, BRIDGE_TO), flare: 4 }],
  surfaces: PUDDLES,
  phases: cranePhases(),
  boundary: { distance: 5 },
  city: {
    grid: { originX: SHIFT.x, originZ: SHIFT.z, angle: 0, cell: 200 },
    sidewalk: 2,
    districts: [],
    streetStubs: false,
    reach: 60,
    containers: { blocks: YARD, gap: 1.6, cranes: CRANES, ships: SHIPS, carriers: CARRIERS },
  },
  theme: {
    // overcast morning: a soft grey sky from the snow-field HDR, cool light, a little haze
    sunDirection: [-0.4, -0.7, -0.59],
    sunColor: [0.88, 0.92, 1.0],
    sunIntensity: 0.9,
    skyZenith: [0.42, 0.46, 0.52],
    skyHorizon: [0.64, 0.67, 0.7],
    haze: [0.62, 0.65, 0.69],
    fogDensity: 0.0035,
    fillIntensity: 0.9,
    exposure: 1.05,
    contrast: 1.06,
    saturation: 0.9,
    envFile: "/assets/env/snow_field_2k.hdr",
    sun: { disc: 0.15, glare: 0.12 },
  },
  terrain: {
    size: 600,
    resolution: 301,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    waterLevel: -1.5,
    bridgeFloor: -0.06,
    // the harbour: south of the quay
    channels: [
      {
        points: [
          [-300 + SHIFT.x, -246 + SHIFT.z],
          [300 + SHIFT.x, -246 + SHIFT.z],
        ],
        halfWidth: 60,
        depth: 6,
      },
    ],
    surface: "city",
  },
  scenery: [],
};

/** Numbers the checks and the unit suites read. */
export const CONTAINER_PORT_LENGTH = LENGTH;
export const CONTAINER_PORT_CRANE = {
  c1Drop: lap(C1_DROP),
  c2Drop: lap(C2_DROP),
  containerLen: CONTAINER_LEN,
  laneA: LANE_A,
  laneB: LANE_B,
  maxLap: MAX_LAP,
};
export const CONTAINER_PORT_X = { deck: lap(X_DECK), street: lap(X_STREET) };
export const CONTAINER_PORT_FILLET_WARNINGS = FILLET.warnings;
export const CONTAINER_PORT_SHIFT = SHIFT;
