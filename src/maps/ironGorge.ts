// Iron Gorge (plan v31, docs/PLAN-v31-maps.md section 11): a mountain gorge with a working railway, ~4.6 km, late afternoon.
//
// Route (counter-clockwise; DSL arc length s from the DSL origin at the start of the town straight, the start line is
// START_S into it):
//   - the mining town (station platform, water tower) and the valley road east along the river,
//   - level crossing 1 on the first valley straight, level crossing 2 on the north-bound straight, level crossing 3 at the
//     start of the north edge,
//   - the quarry ledge: a climb under the cliffs with two switchbacks (rockfall zones; from lap 2 the quarry blast closes
//     the cliff-side lane),
//   - the summit: a short rock tunnel through the mountain, then the mandatory jump where the old road bridge collapsed into
//     the gorge (river ~32 m below),
//   - the descent beside the wooden trestle (the old mine railway), back to town.
//
// The railway line (RAIL_LINE, world x / z) starts at the town station, crosses the valley road three times (one crossing per
// leg of the valley road) and ends in a rock tunnel in the cliffs north of the ledge. It is world-event data (trains,
// docs/PLAN-v31-maps.md section 1) and scenery.
import { buildRoad, roadLength, roadPoseAt } from "./roadDsl";
import type { BankSection, RoadSegment, RoadSpec, WidthSection } from "./roadDsl";
import type { ItemRow, MapDefinition, RampSpec, TrackPlacement } from "./types";

const NAMED: [string, RoadSegment][] = [
  // east leg (heading 90): the town straight, then the valley road along the river
  ["town", { straight: 300 }],
  ["e1", { turn: -25, radius: 80 }],
  ["e2", { straight: 40 }],
  ["e3", { turn: 25, radius: 80 }],
  ["cross1", { straight: 310 }], // level crossing 1
  ["e5", { turn: 35, radius: 90 }],
  ["e6", { straight: 290 }],
  ["e7", { turn: -35, radius: 90 }],
  ["e8", { straight: 160 }],
  ["seCorner", { turn: -90, radius: 90 }],
  // north leg (heading 0)
  ["cross2", { straight: 200 }], // level crossing 2
  ["n1", { turn: -30, radius: 85 }],
  ["n2", { straight: 40 }],
  ["n3", { turn: 30, radius: 85 }],
  ["n4", { straight: 164.1 }],
  ["n5", { turn: 25, radius: 95 }],
  ["n6", { straight: 220 }],
  ["n7", { turn: -25, radius: 95 }],
  ["n8", { straight: 100 }],
  ["neCorner", { turn: -90, radius: 85 }],
  // west leg (heading -90): crossing 3, the quarry ledge, the summit tunnel, the jump straight
  ["cross3", { straight: 390 }], // level crossing 3
  ["w1", { turn: -30, radius: 90 }],
  ["w2", { straight: 70 }],
  ["w3", { turn: 30, radius: 90 }],
  ["w4", { straight: 130 }],
  ["sb1", { turn: -160, radius: 40 }], // quarry switchback 1 (left)
  ["sbMid", { straight: 70 }],
  ["sb2", { turn: 160, radius: 40 }], // switchback 2 (right)
  ["summit", { straight: 651.92 }], // the tunnel, then the jump straight
  ["nwCorner", { turn: -90, radius: 100 }],
  // south leg (heading -180): the descent beside the trestle
  ["s1", { straight: 160 }],
  ["s2", { turn: 25, radius: 120 }],
  ["s3", { turn: -25, radius: 120 }],
  ["trestle", { straight: 50 }],
  ["s5", { turn: -35, radius: 80 }],
  ["s6", { turn: 35, radius: 80 }],
  ["s7", { straight: 40 }],
  ["swCorner", { turn: -90, radius: 90 }], // back into the town
];
const SEGMENTS: RoadSegment[] = NAMED.map(([, g]) => g);

const LENGTH = roadLength(SEGMENTS);
const DEG = Math.PI / 180;
/** Start line: 100 m into the town straight (room for the grid behind it). */
const START_S = 100;

const segLen = (g: RoadSegment): number => ("straight" in g ? g.straight : Math.abs(g.turn) * DEG * g.radius);
/** DSL arc length where segment `name` starts / ends. */
function segStart(name: string): number {
  let s = 0;
  for (const [n, g] of NAMED) {
    if (n === name) return s;
    s += segLen(g);
  }
  throw new Error(`ironGorge: no segment ${name}`);
}
const segEnd = (name: string): number => segStart(name) + segLen(NAMED.find(([n]) => n === name)![1]);

/** Landmarks of the lap, DSL arc length. */
export const CROSS1 = segStart("cross1") + 155; // level crossing 1 (middle of its straight)
export const CROSS2 = segStart("cross2") + 100; // level crossing 2
export const CROSS3 = segStart("cross3") + 50; // level crossing 3
const LEDGE_FROM = segStart("w1");
const SUMMIT = segStart("summit");
export const TUNNEL_FROM = SUMMIT + 30;
export const TUNNEL_TO = SUMMIT + 150;
/** The lip of the mandatory jump, 300 m on from the tunnel's exit (run-up >= 200 m), and the gap. */
export const JUMP_LIP = SUMMIT + 450;
export const JUMP_GAP = 28;

/** Train speeds, m/s: the freight is long and slow, the passenger short and fast. */
const FREIGHT_SPEED = 25;
const PASSENGER_SPEED = 50;

/** Lap distance (from the start line) of DSL arc length s. */
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });
const row = (s: number, count: number, spacing?: number): ItemRow => ({ distance: lap(s), count, spacing });

// banked bends: the tighter, the more bank (up to ~4 degrees)
const banks: BankSection[] = [];
for (const [name, g] of NAMED) {
  if (!("turn" in g) || g.radius <= 60 || g.radius > 200) continue;
  banks.push({
    from: segStart(name),
    to: segEnd(name),
    ramp: 20,
    bank: Math.sign(g.turn) * Math.min(0.07, 12 / g.radius),
  });
}

const widths: WidthSection[] = [
  { from: segStart("sb1") - 12, to: segEnd("sb2") - 20, ramp: 9, halfWidth: 9.5 }, // the switchbacks
  { from: TUNNEL_FROM - 20, to: JUMP_LIP + JUMP_GAP + 90, ramp: 6, halfWidth: 7 }, // tunnel, run-up and the jump (a 12 m kicker)
  { from: segStart("swCorner") + 30, to: LENGTH + 280, ramp: 12, halfWidth: 10 }, // the SW corner exit and the town straight: grid room, the station platform beside it
];

/** The road as DSL data (exported for the unit: checks: width tapers). */
export const IRON_GORGE_ROAD_SPEC: RoadSpec = {
  x: -576,
  z: -389,
  heading: 90,
  segments: SEGMENTS,
  startAt: START_S,
  // the valley floor is flat beside the river; the ledge climbs 34 m, the tunnel is the crest; the jump deck is flat
  elevation: [
    [0, 8],
    [segStart("cross1"), 8.4],
    [segStart("cross2"), 9.2],
    [segStart("cross3"), 10],
    [LEDGE_FROM, 10.5],
    [LEDGE_FROM + 170, 16],
    [LEDGE_FROM + 300, 22],
    [LEDGE_FROM + 430, 30],
    [LEDGE_FROM + 520, 36],
    [SUMMIT, 41],
    [TUNNEL_FROM, 44],
    [SUMMIT + 90, 45],
    [TUNNEL_TO, 44],
    [SUMMIT + 300, 38.5],
    [SUMMIT + 360, 36.5],
    [SUMMIT + 560, 36.5],
    [segStart("nwCorner"), 36.5],
    [segStart("s1"), 36],
    [segStart("trestle"), 24],
    [segStart("s7"), 12],
    [segStart("swCorner"), 8.6],
    [LENGTH - 60, 8],
  ],
  banks,
  halfWidth: 8,
  widths,
};

const spec = IRON_GORGE_ROAD_SPEC;
/** World pose of DSL arc length s, and a point `lateral` metres to the right of it (+) or left (-). */
const pose = (s: number): { x: number; z: number; heading: number } => roadPoseAt(spec, s);
const beside = (s: number, lateral: number): [number, number] => {
  const p = pose(s);
  return [p.x + Math.cos(p.heading) * lateral, p.z - Math.sin(p.heading) * lateral];
};
/** A point `along` metres on from the road at s (the road's heading) and `lateral` to its right. */
const offset = (s: number, along: number, lateral: number): [number, number] => {
  const p = pose(s);
  return [
    p.x + Math.sin(p.heading) * along + Math.cos(p.heading) * lateral,
    p.z + Math.cos(p.heading) * along - Math.sin(p.heading) * lateral,
  ];
};

/** Catmull-Rom through the waypoints, resampled about every `step` metres (a smooth rail: a train follows a polyline). */
function smoothLine(pts: readonly [number, number][], step: number): [number, number][] {
  const out: [number, number][] = [];
  const g = (i: number): [number, number] => pts[Math.max(0, Math.min(pts.length - 1, i))]!;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = g(i - 1);
    const p1 = g(i);
    const p2 = g(i + 1);
    const p3 = g(i + 2);
    const n = Math.max(1, Math.round(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const c = (a: number, b: number, cc: number, d: number): number =>
        0.5 * (2 * b + (-a + cc) * t + (2 * a - 5 * b + 4 * cc - d) * t2 + (-a + 3 * b - 3 * cc + d) * t3);
      out.push([c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

/** The same line shifted `off` metres to the left of its direction of travel (the second track of the double track). */
function parallelLine(pts: readonly [number, number][], off: number): [number, number][] {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(pts.length - 1, i + 1)]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l = Math.hypot(dx, dz) || 1;
    // left of (dx, dz) in the x / z plane used by the road frame (right of heading h = (cos h, -sin h))
    return [p[0] - (dz / l) * off, p[1] + (dx / l) * off] as [number, number];
  });
}

/** The railway line, world (x, z) metres, in the trains' direction of travel: out of the town station (north of the town
 *  straight, inside the loop), across the valley road (crossing 1) to the south side, round the outside of the south-east
 *  corner, back across the road (crossing 2) into the loop, across the loop to the north edge (crossing 3) and into a rock
 *  tunnel in the cliffs. Used by the world events (trains) and the scenery (track bed, rails). Each crossing is near
 *  perpendicular to the road. */
export const RAIL_LINE: [number, number][] = smoothLine(
  [
    offset(CROSS1, -200, -105),
    offset(CROSS1, -110, -75),
    offset(CROSS1, -40, -45),
    offset(CROSS1, -12, -15),
    beside(CROSS1, 0),
    offset(CROSS1, 12, 15),
    offset(CROSS1, 40, 45),
    offset(CROSS1, 110, 80),
    beside(segStart("e8") + 80, 80),
    beside(segStart("seCorner") + 50, 90),
    beside(segEnd("seCorner") + 30, 85),
    offset(CROSS2, -60, 75),
    offset(CROSS2, -12, 45),
    offset(CROSS2, -4, 15),
    beside(CROSS2, 0),
    offset(CROSS2, 4, -15),
    offset(CROSS2, 12, -45),
    offset(CROSS2, 70, -95),
    beside(segStart("n6") + 60, -105),
    offset(CROSS3, -230, -110),
    offset(CROSS3, -110, -95),
    offset(CROSS3, -30, -45),
    offset(CROSS3, -8, -15),
    beside(CROSS3, 0),
    offset(CROSS3, 8, 15),
    offset(CROSS3, 30, 45),
    offset(CROSS3, 90, 110),
  ],
  12,
);
/** The second track of the passenger line, 6 m beside the first (the freight uses the first). */
export const RAIL_LINE_2: [number, number][] = parallelLine(RAIL_LINE, 6);

/** The gorge: the middle of the jump's gap, world x / z. */
const GORGE = ((): { x: number; z: number } => {
  const p = pose(JUMP_LIP + JUMP_GAP / 2);
  return { x: p.x, z: p.z };
})();
const CLIFFS = beside(segStart("sb1"), 240);
/** The road surface height at DSL arc length s (linear between the elevation keys: close enough for a cliff edge). */
const roadY = (at_: number): number => {
  const keys = spec.elevation ?? [];
  let y = keys[0]?.[1] ?? 0;
  for (let i = 0; i < keys.length - 1; i++) {
    const [s0, y0] = keys[i]!;
    const [s1, y1] = keys[i + 1]!;
    if (at_ >= s0 && at_ <= s1) y = y0 + ((y1 - y0) * (at_ - s0)) / (s1 - s0);
  }
  return y;
};
/** A cliff polyline over the road range [from, to] (DSL arc length) on the side of the quarry cliffs, `edge` m beyond the road edge and
 *  `rise` m above the road: the top edge the boulders of a rockfall zone start from. */
function cliffLine(from: number, to: number, edge = 12, rise = 16): { x: number; z: number; y: number }[] {
  const pts: { x: number; z: number; y: number }[] = [];
  const n = Math.max(2, Math.ceil((to - from) / 12));
  for (let i = 0; i <= n; i++) {
    const s = from + ((to - from) * i) / n;
    const l = beside(s, 1);
    const r = beside(s, -1);
    const side = Math.hypot(l[0] - CLIFFS[0], l[1] - CLIFFS[1]) < Math.hypot(r[0] - CLIFFS[0], r[1] - CLIFFS[1]) ? 1 : -1;
    const [x, z] = beside(s, side * (spec.halfWidth! + edge));
    pts.push({ x, z, y: roadY(s) + rise });
  }
  return pts;
}
/** The rockfall zones' road ranges (DSL arc length) on the quarry ledge. */
const ROCK1 = [segStart("w1") + 10, segStart("w1") + 80] as const;
const ROCK2 = [segStart("sbMid"), segEnd("sbMid")] as const;
const SUMMIT_AT = beside(SUMMIT + 90, 15);

export const IRON_GORGE: MapDefinition = {
  id: "iron-gorge",
  name: "Iron Gorge",
  blurb:
    "A mountain gorge with a working railway: three level crossings, a quarry ledge under falling rock, a tunnel, and a jump over the broken bridge.",
  difficulty: "hard",
  defaultLaps: 3,
  scale: "circuit",
  halfWidth: 8,
  controlPoints: buildRoad(spec),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(250, 4), at(1800, -4), at(4000, 4)],
  pickups: [at(2230, 3), at(3960, -3)],
  // one row every ~350-450 m: none in the first 300 m (the lap-1 pack), none on the tunnel, the run-up or the landing
  itemRows: [
    row(segStart("e3") + 20, 3), // valley bend, before crossing 1
    row(segStart("e6") + 70, 4), // between the river bends
    row(segStart("e8") + 60, 3, 3.4), // before the SE corner
    row(segStart("n4") + 30, 3), // north leg, past crossing 2
    row(segStart("n8") + 40, 4), // before the NE corner
    row(segStart("w2") + 30, 3), // the ledge
    row(segStart("sbMid") + 35, 3, 3), // between the switchbacks
    row(JUMP_LIP + 150, 4), // past the landing zone
    row(segStart("s1") + 30, 3), // top of the descent
    row(segStart("trestle") + 20, 3), // the trestle
    row(segStart("s7") + 10, 4), // the SW corner, into town
  ],
  boostPads: [at(segStart("cross1") + 230), at(segStart("s7"), -3)],
  repairKits: [at(segStart("e6") + 100, -3.5), at(segStart("s1") + 30, 3.5)],
  // the kicker of the mandatory jump over the collapsed bridge (the road has no deck for JUMP_GAP metres past its lip)
  ramps: [
    {
      distance: lap(JUMP_LIP),
      lateral: 0,
      width: 12,
      length: 10,
      height: 1.6,
      kind: "kicker",
    } satisfies RampSpec,
  ],
  jumps: [{ id: "bridge", kicker: 0, gap: JUMP_GAP }],
  // guard rails along the drop side of the ledge and the descent
  barriers: [
    { from: lap(LEDGE_FROM), to: lap(SUMMIT - 20) },
    { from: lap(JUMP_LIP + JUMP_GAP + 30), to: lap(segStart("swCorner")) },
  ],
  tunnels: [{ from: lap(TUNNEL_FROM), to: lap(TUNNEL_TO), portal: "rock" }],
  // from lap 2 the quarry blast has dropped rock on the cliff-side (right) lane of the ledge for the rest of the race
  phases: [
    {
      id: "quarryBlast",
      trigger: { kind: "lap", lap: 2 },
      changes: [
        {
          kind: "closeLane",
          from: lap(segStart("w1") + 20),
          to: lap(segStart("w4") + 40),
          lateralFrom: 1.5,
          lateralTo: 7.5,
          prop: "debris",
        },
      ],
    },
  ],
  // trains on the one railway line (freight: long and slow on the first track, passenger: short and fast on the second), which crosses
  // the road at three level crossings; timetable periods are tuned so a car meets one at a crossing on about half its laps
  events: [
    {
      id: "freight-1",
      kind: "train",
      path: RAIL_LINE.map(([x, z]) => ({ x, z })),
      speedMs: FREIGHT_SPEED,
      consist: { locomotives: 2, wagons: 12, style: "freight" },
      schedule: { periodS: 140, offsetS: 14, jitterS: 3 },
      warnS: 7,
      lethal: true,
      crossings: [lap(CROSS1), lap(CROSS2), lap(CROSS3)],
    },
    {
      id: "passenger-1",
      kind: "train",
      path: RAIL_LINE_2.map(([x, z]) => ({ x, z })),
      speedMs: PASSENGER_SPEED,
      consist: { locomotives: 1, wagons: 4, style: "passenger" },
      schedule: { periodS: 75, offsetS: 40, jitterS: 3 },
      warnS: 6,
      lethal: true,
      crossings: [lap(CROSS1), lap(CROSS2), lap(CROSS3)],
    },
  ],
  // the quarry ledge: boulders fall from the cliffs on a timetable, and a blast near the cliff face brings a fall down too
  rockfall: [
    {
      id: "rocks-ledge",
      cliff: cliffLine(ROCK1[0], ROCK1[1]),
      road: { from: lap(ROCK1[0]), to: lap(ROCK1[1]) },
      schedule: { periodS: 45, offsetS: 22, jitterS: 3 },
      triggerByBlast: true,
    },
    {
      id: "rocks-hairpin",
      cliff: cliffLine(ROCK2[0], ROCK2[1]),
      road: { from: lap(ROCK2[0]), to: lap(ROCK2[1]) },
      schedule: { periodS: 55, offsetS: 38, jitterS: 3 },
      triggerByBlast: true,
    },
  ],
  boundary: {
    distance: 40,
    ranges: [{ from: lap(TUNNEL_FROM - 40), to: lap(TUNNEL_TO + 40), distance: 4 }],
  },
  theme: {
    // late afternoon, low sun from the south-west into the gorge (HDR elevation 11.4 deg)
    sunDirection: [0.62, -0.24, -0.74],
    sunColor: [1.0, 0.72, 0.46],
    sunIntensity: 3.0,
    skyZenith: [0.3, 0.44, 0.7],
    skyHorizon: [0.93, 0.7, 0.5],
    haze: [0.86, 0.68, 0.52],
    fogDensity: 0.0016,
    fillIntensity: 0.8,
    exposure: 1.25,
    contrast: 1.1,
    saturation: 1.12,
    envIntensityScale: 1.5,
    fogStart: 50,
    heightFogDensity: 0.0014,
    heightFogFalloff: 0.035,
    inscatter: 0.7,
    envFile: "/assets/env/hilly_terrain_01_puresky_2k.hdr",
  },
  terrain: {
    size: 1700,
    resolution: 341,
    hillAmplitude: 7,
    hillWavelength: 230,
    flatMargin: 3,
    blendWidth: 22,
    baseHeight: 14,
    waterLevel: 4,
    mounds: [
      { x: CLIFFS[0], z: CLIFFS[1], height: 60, sigmaX: 220, sigmaZ: 150 }, // the cliffs over the quarry ledge
      { x: SUMMIT_AT[0], z: SUMMIT_AT[1], height: 50, sigmaX: 120, sigmaZ: 90 }, // the summit the tunnel goes through
      { x: GORGE.x, z: GORGE.z, height: -34, sigmaX: 20, sigmaZ: 90 }, // the gorge under the collapsed bridge
      { x: -300, z: 770, height: 70, sigmaX: 260, sigmaZ: 90 }, // backdrop ridges beyond the boundary
      { x: 740, z: 700, height: 60, sigmaX: 140, sigmaZ: 140 },
      { x: 20, z: -770, height: 40, sigmaX: 320, sigmaZ: 80 },
    ],
    channels: [
      // the river: out of the gorge through a ravine in the plateau, then along the valley road (inside the loop) to the town
      {
        points: [
          [GORGE.x, GORGE.z - 75],
          [GORGE.x - 14, GORGE.z - 170],
          [GORGE.x - 4, GORGE.z - 260],
          [GORGE.x + 14, GORGE.z - 350],
          [GORGE.x + 6, GORGE.z - 430],
        ],
        halfWidth: 10,
        depth: 30,
      },
      {
        points: [
          [GORGE.x + 6, GORGE.z - 430],
          beside(segStart("e5") + 40, -68),
          beside(segStart("e6") + 70, -70),
          beside(segStart("e7") + 40, -66),
          beside(segStart("e8") + 80, -64),
        ],
        halfWidth: 12,
        depth: 11,
      },
    ],
    surface: "canyon",
  },
  scenery: [
    { kind: "conifer", density: 22, minRoadDistance: 6, maxRoadDistance: 170, scale: [0.9, 1.7] },
    { kind: "bush", density: 5, minRoadDistance: 4, maxRoadDistance: 90, scale: [0.7, 1.3] },
    { kind: "rock", density: 5, minRoadDistance: 4, maxRoadDistance: 140, scale: [0.7, 3.0], maxSlope: Math.PI / 2.4 },
    { kind: "deadTree", density: 0.8, minRoadDistance: 8, maxRoadDistance: 120, scale: [0.8, 1.4] },
  ],
};
