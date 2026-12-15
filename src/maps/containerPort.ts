// Container Port (plan v31 section 12): a small combat arena circuit, ~1.6 km, through a container terminal on an overcast
// morning. Stacked shipping containers in colour blocks form tight canyons (solid, AI-aware boxes: `CitySpec.containers`,
// src/track/containerYard.ts), gantry cranes and ships stand on the quay, and the route is a figure eight whose crossover is
// a raised deck over the yard street (it ends in a kicker).
//
// Route (corner points in `RAW`, driving order, 90 degree corners filleted at R 32; x east, z north, before SHIFT; leg i runs
// from point i to point i + 1):
//   leg 0  the quay straight, west along the water (the start line is 100 m into it),
//   leg 1  the west canyon C2, north (two lanes),
//   leg 2  the long street east, up onto the container bridge over the yard street (the crossover) and a kicker off its end,
//   leg 3  the east canyon C1, north (two lanes), then a stair of two tight corners (legs 4, 5),
//   leg 6/7 the yard street south (under the bridge), leg 8 a diagonal back onto the quay.
//
// The canyons are route branches (`MapDefinition.branches`): the main road is lane A, a second road lane B swings out to the
// right, runs beside it behind a wall of single containers, and swings back. A gantry crane (`crane` event, `closes`) shuttles ONE
// container between the two lane entrances every period: exactly one lane is blocked at any time (a phase marks its route closed for
// the bots, the container itself is the solid block), so the layout changes about once a lap and the lanes are never both shut.
import { TUNING } from "../config/tuning";
import { buildRoad, filletPolyline, roadLength } from "./roadDsl";
import type { RoadSegment, RoadSpec } from "./roadDsl";
import type {
  ArcRange,
  CityContainerBlock,
  ContainerCrane,
  ContainerShip,
  ControlPoint,
  CoursePhaseSpec,
  WorldEventSpec,
  ItemRow,
  MapDefinition,
  RouteBranchSpec,
  SurfaceRange,
  TrackPlacement,
  WorldRect,
} from "./types";

/** Canyon corner radius and the road half-widths (metres): the yard streets, the canyon lanes, the quay, the bridge deck. */
const R = 32;
const HW_STREET = 8;
const HW_LANE = 5.5;
const HW_QUAY = 11;
const HW_BRIDGE = 6;
/** Shift of the whole layout that centres it on the terrain square. */
const SHIFT = { x: 45, z: -62 };

/** Corner points in driving order (x, z), before SHIFT. Leg i runs from point i to point i + 1. */
const ZS = 100; // the long street (z)
const ZT = ZS + 245; // the top of the east canyon
const RAW: [number, number][] = [
  [-60, -145], //  0  R: west onto the quay
  [-260, -145], // 1  R: north up C2
  [-260, ZS], //   2  R: east, the long street over the bridge
  [170, ZS], //    3  L: north up C1
  [170, ZT], //    4  L: west
  [90, ZT], //     5  L: south
  [90, ZT - 75], // 6  R: west
  [0, ZT - 75], //  7  L: south, down the yard street (under the bridge)
  [0, -80], //     8  R: south-west, back onto the quay
];
const N = RAW.length;
const PTS: [number, number][] = RAW.map(([x, z]) => [x + SHIFT.x, z + SHIFT.z]);
const FILLET = filletPolyline(PTS, R);
const SEGMENTS: RoadSegment[] = FILLET.segments;
const LENGTH = roadLength(SEGMENTS);
const DEG = Math.PI / 180;

// corner arcs: turn segment k belongs to corner (k + 1) % N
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
      s += Math.abs(seg.turn) * DEG * seg.radius;
      cornerEnd[c] = s;
      tangent[c] = seg.radius * Math.tan((Math.abs(seg.turn) * DEG) / 2);
      k++;
    }
  }
}
/** DSL arc length of the point `d` metres along leg `i` (from corner point i toward point i + 1), not wrapped: a range over the
 *  DSL origin (the middle of leg 0, the quay) keeps `from < to`. */
function legArcU(i: number, d: number): number {
  return cornerEnd[i]! + (d - tangent[i]!);
}
/** The same wrapped into [0, LENGTH). */
function legArc(i: number, d: number): number {
  return ((legArcU(i, d) % LENGTH) + LENGTH) % LENGTH;
}

/** The two crossings of the figure eight: the bridge deck (east-going along z = ZS) and the yard street below (x = 0). */
const LEG_BRIDGE = 2;
const LEG_YARD = 7;
const DECK_AT = 260; // metres along the long street: x = 0
const X_DECK = legArc(LEG_BRIDGE, DECK_AT);
const X_STREET = legArc(LEG_YARD, ZT - 75 - ZS);
/** Start line: on the quay straight, 100 m into it. */
const START_S = legArc(0, 100);

const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });
const row = (s: number, count: number, spacing?: number, branch?: string): ItemRow => ({
  distance: lap(s),
  count,
  spacing,
  ...(branch ? { branch } : {}),
});
const span = (s0: number, s1: number): ArcRange => ({ from: lap(s0), to: lap(s1) });

// ------------------------------------------------------------------ the container bridge and its kicker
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

// ------------------------------------------------------------------ the canyons (route branches)
/** Lane separation (centre to centre) and the shape of a canyon, metres along its leg from the leg's start point. The fork is 36 m into the
 *  straight; the branch keeps the main road's heading for the junction run, swings out over `swing` m, runs beside it for `parallel` m behind
 *  the container wall, and swings back. */
const LANE_OFFSET = 17;
const CANYON = { from: 36, junction: 8, swing: 56, parallel: 30 };
const CANYON_TO = CANYON.from + 2 * (CANYON.junction + CANYON.swing) + CANYON.parallel;
/** Where the crane drops its container: just inside the parallel run, on the lane's centre line. */
const DROP_AT = CANYON.from + CANYON.junction + CANYON.swing + 4;
const CONTAINER_DIMS = { lengthM: 12.19, widthM: 4.8, heightM: 2.6 };
const smooth = (x: number): number => {
  const u = Math.min(1, Math.max(0, x));
  return u * u * (3 - 2 * u);
};
/** Unit direction of leg i. */
function legDir(i: number): { ux: number; uz: number } {
  const a = PTS[i]!;
  const b = PTS[(i + 1) % N]!;
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return { ux: (b[0] - a[0]) / l, uz: (b[1] - a[1]) / l };
}
/** World point `d` metres along leg i and `lat` metres to its right. */
function legPoint(i: number, d: number, lat: number): { x: number; z: number } {
  const a = PTS[i]!;
  const { ux, uz } = legDir(i);
  return { x: a[0] + ux * d + uz * lat, z: a[1] + uz * d - ux * lat };
}
const canyonBranch = (id: string, leg: number): RouteBranchSpec => {
  const C = CANYON;
  const points: ControlPoint[] = [];
  for (let d = C.from + C.junction + 6; d <= CANYON_TO - C.junction - 6; d += 6) {
    const lat = LANE_OFFSET * Math.min(smooth((d - (C.from + C.junction)) / C.swing), smooth((CANYON_TO - C.junction - d) / C.swing));
    const p = legPoint(leg, d, lat);
    points.push({ x: Math.round(p.x * 100) / 100, y: 0, z: Math.round(p.z * 100) / 100 });
  }
  return { id, from: lap(legArc(leg, C.from)), to: lap(legArc(leg, CANYON_TO)), halfWidth: HW_LANE, junction: C.junction, points };
};
const LEG_C2 = 1;
const LEG_C1 = 3;
const BRANCHES: RouteBranchSpec[] = [canyonBranch("C2", LEG_C2), canyonBranch("C1", LEG_C1)];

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
    // the quay
    { from: legArcU(0, 28), to: legArcU(0, 172), ramp: 20, halfWidth: HW_QUAY },
    // the canyons: the main road is lane A, narrower than the street
    { from: legArcU(LEG_C2, CANYON.from + CANYON.junction), to: legArcU(LEG_C2, CANYON_TO - CANYON.junction), ramp: 12, halfWidth: HW_LANE },
    { from: legArcU(LEG_C1, CANYON.from + CANYON.junction), to: legArcU(LEG_C1, CANYON_TO - CANYON.junction), ramp: 12, halfWidth: HW_LANE },
    // the bridge deck (single file feel, the whole span)
    { from: X_DECK - DECK_HALF - 10, to: X_DECK + DECK_HALF + 10, ramp: 18, halfWidth: HW_BRIDGE },
  ],
};

// ------------------------------------------------------------------ world events: crane lanes and straddle carriers
const CRANE_PERIOD_S = 42;
/** A gantry crane over each canyon moves one container between the two lane entrances (slot 0 = lane A, the main road, slot 1 = lane B, the
 *  branch). The box lies across the lane (12.19 m across, 4.8 m deep). `closes`: the phases that mark the blocked lane's route closed. */
const craneEvent = (id: string, leg: number, branch: string, offsetS: number, start: 0 | 1): WorldEventSpec => ({
  id: `crane-${id}`,
  kind: "crane",
  slots: [
    { distance: lap(legArc(leg, DROP_AT)), lateral: 0, headingOffset: Math.PI / 2 },
    { distance: lap(legArc(leg, DROP_AT)), lateral: 0, headingOffset: Math.PI / 2, branch },
  ],
  container: CONTAINER_DIMS,
  start,
  closes: [`${id}-a-down`, `${id}-b-down`],
  schedule: { periodS: CRANE_PERIOD_S, offsetS, jitterS: 1.5 },
  warnS: 3.5,
  lethal: true,
  crossings: [lap(legArc(leg, DROP_AT))],
});
/** A straddle carrier crossing a street at walking pace: a tall rig on four legs carrying a container. It pushes, it does not wreck. */
const carrierEvent = (
  id: string,
  from: [number, number],
  to: [number, number],
  crossing: number,
  offsetS: number,
): WorldEventSpec => ({
  id,
  kind: "train",
  path: [
    { x: from[0] + SHIFT.x, z: from[1] + SHIFT.z },
    { x: to[0] + SHIFT.x, z: to[1] + SHIFT.z },
  ],
  speedMs: 11,
  consist: { style: "carrier" },
  schedule: { periodS: 40, offsetS, jitterS: 2 },
  warnS: 3.5,
  lethal: false,
  crossings: [lap(crossing)],
});
const CARRIER_YARD_D = 60; // metres down the yard street from its top corner
const CARRIER_STREET_D = 110; // metres along the long street
const CARRIER_YARD_Z = ZT - 75 - CARRIER_YARD_D;
const CARRIER_STREET_X = -260 + CARRIER_STREET_D;
const EVENTS: WorldEventSpec[] = [
  craneEvent("c2", LEG_C2, "C2", 30, 0),
  craneEvent("c1", LEG_C1, "C1", 9, 1),
  carrierEvent("carrier-yard", [-100, CARRIER_YARD_Z], [100, CARRIER_YARD_Z], legArc(LEG_YARD, CARRIER_YARD_D), 11),
  carrierEvent("carrier-street", [CARRIER_STREET_X, -30], [CARRIER_STREET_X, ZS + 98], legArc(LEG_BRIDGE, CARRIER_STREET_D), 31),
];

/** Course phases of the lane closures: fired while the crane's container lies on that lane's entrance, released when it is lifted. They close
 *  the lane's route for the bots (`plug: false`: no blockade, the container is the block). */
const lanePhase = (id: string, event: string, branch: string): CoursePhaseSpec => ({
  id,
  trigger: { kind: "event", id: event },
  changes: [{ kind: "branch", branch, closed: true, plug: false }],
});
const PHASES: CoursePhaseSpec[] = [
  lanePhase("c2-lane-a", "c2-a-down", "main"),
  lanePhase("c2-lane-b", "c2-b-down", "C2"),
  lanePhase("c1-lane-a", "c1-a-down", "main"),
  lanePhase("c1-lane-b", "c1-b-down", "C1"),
];

// ------------------------------------------------------------------ container yard (CitySpec.containers)
type RawRect = [number, number, number, number];
/** `r` without the strips in `holes` (axis aligned): the pieces left. */
function without(r: RawRect, holes: readonly RawRect[]): RawRect[] {
  let out: RawRect[] = [r];
  for (const h of holes) {
    const next: RawRect[] = [];
    for (const a of out) {
      if (h[2] <= a[0] || h[0] >= a[2] || h[3] <= a[1] || h[1] >= a[3]) {
        next.push(a);
        continue;
      }
      if (h[0] > a[0]) next.push([a[0], a[1], h[0], a[3]]);
      if (h[2] < a[2]) next.push([h[2], a[1], a[2], a[3]]);
      const x0 = Math.max(a[0], h[0]);
      const x1 = Math.min(a[2], h[2]);
      if (h[1] > a[1]) next.push([x0, a[1], x1, h[1]]);
      if (h[3] < a[3]) next.push([x0, h[3], x1, a[3]]);
    }
    out = next;
  }
  return out;
}
/** Aisles the straddle carriers drive along (no stacks there). */
const AISLES: RawRect[] = [
  [-96, CARRIER_YARD_Z - 6, 96, CARRIER_YARD_Z + 6],
  [CARRIER_STREET_X - 6, -26, CARRIER_STREET_X + 6, ZS + 94],
];
const RECT = (r: RawRect): WorldRect => [r[0] + SHIFT.x, r[1] + SHIFT.z, r[2] + SHIFT.x, r[3] + SHIFT.z];
const blocks = (
  r: RawRect,
  axis: "x" | "z",
  levels: [number, number],
  palette: CityContainerBlock["palette"],
  bay?: number,
): CityContainerBlock[] =>
  without(r, AISLES)
    .filter((p) => p[2] - p[0] >= 3 && p[3] - p[1] >= 3)
    .map((p) => ({ rect: RECT(p), axis, levels, palette, ...(bay ? { bay } : {}) }));
/** The wall between the two lanes of a canyon: one column of single containers whose centre line is the lanes' middle (world coordinates:
 *  the canyon legs run north, so the right-hand lane B lies at +x). */
const wall = (leg: number, palette: CityContainerBlock["palette"]): CityContainerBlock[] => {
  const a = PTS[leg]!;
  const mid = a[0] + LANE_OFFSET / 2;
  const z0 = a[1] + CANYON.from + CANYON.junction + CANYON.swing + 1;
  const z1 = a[1] + CANYON_TO - CANYON.junction - CANYON.swing - 1;
  return [{ rect: [mid - 1.25, z0, mid + 1.3, z1], axis: "z", levels: [3, 4], palette, bay: 1 }];
};
const YARD: CityContainerBlock[] = [
  // west of the west canyon, and the inner yard east of it (the canyon's lanes and wall lie between)
  ...blocks([-345, -138, -260 - HW_LANE - 0.5, ZS + 12], "z", [2, 5], "blue"),
  ...blocks([-260 + LANE_OFFSET + HW_LANE + 0.5, -138, -8, ZS - 10], "x", [2, 5], "red"),
  // north of the long street, up to the stair
  ...blocks([-345, ZS + 12, -8, ZT - 75 + 10], "x", [2, 5], "teal"),
  // south-east of the yard street, and between it and the east canyon
  ...blocks([8, -138, 260, ZS - 10], "z", [2, 5], "orange"),
  ...blocks([8, ZS + 12, 170 - HW_LANE - 0.5, ZT - 75 - 4], "z", [2, 4], "green"),
  ...blocks([100, ZT - 75 - 4, 170 - HW_LANE - 0.5, ZT - 10], "z", [2, 5], "mixed"),
  // east of the east canyon, and round the top of the stair
  ...blocks([170 + LANE_OFFSET + HW_LANE + 0.5, ZS + 12, 270, ZT + 30], "z", [2, 5], "mixed"),
  ...blocks([-60, ZT - 75 + 12, 82, ZT + 40], "x", [1, 4], "orange"),
  ...blocks([90, ZT + 12, 190, ZT + 60], "x", [2, 5], "blue"),
  // the lane walls
  ...wall(LEG_C2, "grey"),
  ...wall(LEG_C1, "grey"),
];

// ------------------------------------------------------------------ harbour decor (cranes, ships, straddle carriers)
/** The quay apron lies between the quay road's south edge and the water. */
const QUAY_Z = -145 + SHIFT.z;
const APRON_Z = QUAY_Z - 21;
const CRANES: ContainerCrane[] = [
  ...[-190, -125, -60].map((x): ContainerCrane => ({ kind: "quay", x, z: APRON_Z, heading: Math.PI })),
];
const SHIPS: ContainerShip[] = [
  { x: -45, z: QUAY_Z - 57, heading: Math.PI / 2, length: 150, beam: 32, hull: [0.12, 0.2, 0.34] },
  { x: -185, z: QUAY_Z - 59, heading: -Math.PI / 2, length: 110, beam: 28, hull: [0.4, 0.1, 0.08] },
];
const CARRIERS = [-200, -160, -100, -75, -15].map((x, i) => ({
  x,
  z: APRON_Z - 1,
  heading: Math.PI / 2,
  loaded: i % 2 === 0,
}));

// ------------------------------------------------------------------ puddles (concrete yard)
const PUDDLES: SurfaceRange[] = [
  { ...span(legArc(0, 140), legArc(0, 176)), kind: "puddle" },
  { ...span(legArc(LEG_YARD, 190), legArc(LEG_YARD, 226)), kind: "puddle" },
];

export const CONTAINER_PORT: MapDefinition = {
  id: "container-port",
  name: "Container Port",
  blurb:
    "A tight arena circuit through a container terminal on a grey morning. Two container canyons with a lane each way, a gantry crane that swaps the blocked lane every lap, a crossover on a raised deck with a kicker, and straddle carriers on the move.",
  difficulty: "hard",
  defaultLaps: 6,
  scale: "sprint",
  halfWidth: HW_STREET,
  controlPoints: buildRoad(CONTAINER_PORT_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  // parked test targets (the pack races and the sandbox): on long straights, far from the corners, the lanes and the crossings
  dummies: [at(legArc(0, 150), 4), at(legArc(LEG_YARD, 100), -4), at(legArc(LEG_BRIDGE, 140), 3)],
  pickups: [at(legArc(8, 28)), at(legArc(8, 40))],
  itemRows: [
    row(legArc(0, 160), 4, 3.4), // quay
    row(legArc(LEG_C2, DROP_AT + 38), 3, 3), // C2, lane A past the drop
    row(legArc(LEG_C2, DROP_AT + 38), 3, 3, "C2"), // C2, lane B past the drop
    row(legArc(LEG_BRIDGE, 130), 3, 3), // the long street before the bridge
    row(legArc(LEG_BRIDGE, 375), 3, 3), // past the bridge
    row(legArc(LEG_C1, DROP_AT + 38), 3, 3), // C1, lane A past the drop
    row(legArc(LEG_C1, DROP_AT + 38), 3, 3, "C1"), // C1, lane B past the drop
    row(legArc(5, 37), 3, 3), // the top stair
    row(legArc(6, 45), 3, 3),
    row(legArc(LEG_YARD, 75), 4, 3.4), // the yard street north of the crossover
    row(legArc(LEG_YARD, 215), 3, 3), // and south of it
    row(legArc(8, 44), 3, 3), // the diagonal
  ],
  boostPads: [at(legArc(0, 60)), at(legArc(LEG_BRIDGE, 90)), at(legArc(LEG_YARD, 170))],
  // two repair kits, off the racing line: the long street and the top stair
  repairKits: [at(legArc(LEG_BRIDGE, 100), 5.5), at(legArc(6, 45), -6)].map((p) => ({ distance: p.distance, lateral: p.lateral })),
  // concrete barriers: the quay only (the yard streets are walled by the stacks)
  barriers: [
    { from: lap(legArc(8, 12)), to: LENGTH },
    { from: 0, to: lap(legArc(1, 0) - 8) },
  ],
  bridges: [{ ...span(BRIDGE_FROM, BRIDGE_TO), flare: 4 }],
  // the crossover is also a kicker: off the east end of the deck (the road falls away down the ramp), with an item box at the apex
  ramps: [{ distance: lap(X_DECK + DECK_HALF - 6), lateral: 0, width: 2 * HW_BRIDGE - 1, length: 8, height: 1.3, kind: "kicker", airBox: true }],
  surfaces: PUDDLES,
  branches: BRANCHES,
  phases: PHASES,
  events: EVENTS,
  boundary: { distance: 5 },
  city: {
    grid: { originX: SHIFT.x, originZ: SHIFT.z, angle: 0, cell: 200 },
    sidewalk: 2,
    districts: [],
    streetStubs: false,
    reach: 60,
    containers: { blocks: YARD, gap: 1.6, reach: 48, cranes: CRANES, ships: SHIPS, carriers: CARRIERS },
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
    size: 720,
    resolution: 361,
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
          [-380 + SHIFT.x, -246 + SHIFT.z],
          [380 + SHIFT.x, -246 + SHIFT.z],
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
  periodS: CRANE_PERIOD_S,
  laneOffset: LANE_OFFSET,
  c2Drop: lap(legArc(LEG_C2, DROP_AT)),
  c1Drop: lap(legArc(LEG_C1, DROP_AT)),
  container: CONTAINER_DIMS,
};
export const CONTAINER_PORT_X = { deck: lap(X_DECK), street: lap(X_STREET) };
export const CONTAINER_PORT_FILLET_WARNINGS = FILLET.warnings;
export const CONTAINER_PORT_SHIFT = SHIFT;
/** The kicker's lip lap distance. */
export const CONTAINER_PORT_KICKER = lap(X_DECK + DECK_HALF - 6);
void TUNING;
