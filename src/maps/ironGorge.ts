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
// leg of the valley road) and, just past the third crossing, enters a tunnel into the hill north of the road (RAIL_PORTAL). It is world-event data (trains,
// docs/PLAN-v31-maps.md section 1) and scenery.
import { buildRoad, roadLength, roadPoseAt } from "./roadDsl";
import type { BankSection, RoadSegment, RoadSpec, WidthSection } from "./roadDsl";
import type {
  ItemRow,
  MapDefinition,
  PhaseChange,
  RampSpec,
  SetPieceMaterial,
  SetPieceSpec,
  TerrainCut,
  TrackPlacement,
} from "./types";

const NAMED: [string, RoadSegment][] = [
  // east leg (heading 90): the town straight, then the valley road along the river
  ["town", { straight: 300 }],
  ["e1", { turn: -25, radius: 150 }],
  ["e2", { straight: 40 }],
  ["e3", { turn: 25, radius: 150 }],
  ["cross1", { straight: 294.119 }], // level crossing 1
  ["e5", { turn: 35, radius: 150 }],
  ["e6", { straight: 290 }],
  ["e7", { turn: -35, radius: 150 }],
  ["e8", { straight: 160 }],
  ["seCorner", { turn: -90, radius: 90 }],
  // north leg (heading 0)
  ["cross2", { straight: 200 }], // level crossing 2
  ["n1", { turn: -30, radius: 150 }],
  ["n2", { straight: 40 }],
  ["n3", { turn: 30, radius: 150 }],
  ["n4", { straight: 32.275 }],
  ["n5", { turn: 25, radius: 150 }],
  ["n6", { straight: 220 }],
  ["n7", { turn: -25, radius: 150 }],
  ["n8", { straight: 100 }],
  ["neCorner", { turn: -90, radius: 130 }],
  // west leg (heading -90): crossing 3, the quarry ledge, the summit tunnel, the jump straight
  ["cross3", { straight: 390 }], // level crossing 3
  ["w1", { turn: -30, radius: 150 }],
  ["w2", { straight: 70 }],
  ["w3", { turn: 30, radius: 150 }],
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
  { from: segStart("sb1") - 12, to: segEnd("sb2") - 20, ramp: 16, halfWidth: 9.5 }, // the switchbacks
  { from: TUNNEL_FROM - 20, to: JUMP_LIP + JUMP_GAP + 90, ramp: 6, halfWidth: 7 }, // tunnel, run-up and the jump (a 12 m kicker)
  { from: segStart("swCorner") + 30, to: LENGTH + 280, ramp: 19, halfWidth: 10 }, // the SW corner exit and the town straight: grid room, the station platform beside it
];

/** The road as DSL data (exported for the unit: checks: width tapers). */
export const IRON_GORGE_ROAD_SPEC: RoadSpec = {
  x: -640,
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
    [SUMMIT + 360, 37.7],
    [SUMMIT + 560, 37],
    [segStart("nwCorner"), 35.6],
    [segStart("s1"), 36],
    [segStart("trestle"), 24],
    [segStart("s7"), 12],
    [segStart("swCorner"), 8.6],
    [LENGTH - 60, 8],
  ],
  banks,
  halfWidth: 7,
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
 *  corner, back across the road (crossing 2) into the loop, across the loop to the north edge (crossing 3) and into a
 *  tunnel through the hill beyond it (RAIL_PORTAL). Used by the world events (trains) and the scenery (track bed, rails). Each crossing is near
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
    beside(segStart("n8") + 50, -105),
    offset(CROSS3, -70, -80),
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

/** Distance along a polyline to its point `k`. */
const alongTo = (line: readonly [number, number][], k: number): number => {
  let l = 0;
  for (let i = 1; i <= k; i++) l += Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]);
  return l;
};
/** The index of the first RAIL_LINE point at least `m` metres (signed) along the line from point `k`. */
const railStep = (k: number, m: number): number => {
  const at = alongTo(RAIL_LINE, k) + m;
  let i = k;
  if (m >= 0) while (i < RAIL_LINE.length - 1 && alongTo(RAIL_LINE, i) < at) i++;
  else while (i > 0 && alongTo(RAIL_LINE, i) > at) i--;
  return i;
};
/** The RAIL_LINE point at crossing 3. */
const RAIL_X3 = ((): number => {
  const [cx, cz] = beside(CROSS3, 0);
  let k = 0;
  const d = (i: number): number => Math.hypot(RAIL_LINE[i]![0] - cx, RAIL_LINE[i]![1] - cz);
  for (let i = 1; i < RAIL_LINE.length; i++) if (d(i) < d(k)) k = i;
  return k;
})();
/**
 * Crossing 3 lies in the road's cut, ~14 m below the banks either side. Instead of plunging down one bank and climbing the
 * other, the line runs level at the crossing's height (RAIL_LEVEL): a cutting from the south (from RAIL_CUT_FROM), a tunnel under
 * the south bank (portals RAIL_SOUTH_IN and RAIL_SOUTH_OUT, the latter opening onto the road's cut), the crossing, and the
 * tunnel into the hill north of the road (RAIL_PORTAL) to the end of the line. Indices into both rail lines (parallel). The
 * rails, bed and tree clearance are drawn only between the portals.
 */
export const RAIL_CUT_FROM = railStep(RAIL_X3, -190);
export const RAIL_SOUTH_IN = railStep(RAIL_X3, -115);
export const RAIL_SOUTH_OUT = railStep(RAIL_X3, -30);
export const RAIL_PORTAL = railStep(RAIL_X3, 14);
/** The visible (open-air) parts of a rail line: to the south tunnel, and between the tunnels over the crossing. */
const railShown = (line: readonly [number, number][]): [number, number][][] => [
  line.slice(0, RAIL_SOUTH_IN + 1),
  line.slice(RAIL_SOUTH_OUT, RAIL_PORTAL + 1),
];
/** A point in a tunnel (its path holds RAIL_LEVEL instead of following the ground over the hill). */
const inRailTunnel = (i: number): boolean => (i > RAIL_SOUTH_IN && i < RAIL_SOUTH_OUT) || i > RAIL_PORTAL;
/** The midline between the two tracks from `m0` metres along RAIL_LINE past point `a` to `m1` metres past point `b` (signed),
 *  sampled every ~5 m. */
const railMid = (a: number, m0: number, b: number, m1: number): [number, number][] => {
  const cum = [0];
  for (let i = 1; i < RAIL_LINE.length; i++)
    cum.push(
      cum[i - 1]! + Math.hypot(RAIL_LINE[i]![0] - RAIL_LINE[i - 1]![0], RAIL_LINE[i]![1] - RAIL_LINE[i - 1]![1]),
    );
  const mid = (s: number): [number, number] => {
    let i = 1;
    while (i < RAIL_LINE.length - 1 && cum[i]! < s) i++;
    const t = Math.max(0, Math.min(1, (s - cum[i - 1]!) / (cum[i]! - cum[i - 1]! || 1)));
    const p = (L: readonly [number, number][], c: 0 | 1): number => L[i - 1]![c] + (L[i]![c] - L[i - 1]![c]) * t;
    return [(p(RAIL_LINE, 0) + p(RAIL_LINE_2, 0)) / 2, (p(RAIL_LINE, 1) + p(RAIL_LINE_2, 1)) / 2];
  };
  const s0 = cum[a]! + m0;
  const s1 = cum[b]! + m1;
  const n = Math.max(1, Math.ceil((s1 - s0) / 5));
  return Array.from({ length: n + 1 }, (_, j) => mid(s0 + ((s1 - s0) * j) / n));
};

/** The gorge: the middle of the jump's gap, world x / z. */
const GORGE = ((): { x: number; z: number } => {
  const p = pose(JUMP_LIP + JUMP_GAP / 2);
  return { x: p.x, z: p.z };
})();
const CLIFFS = beside(segStart("sb1"), 240);
/** A point 55 m past the end of the rail line, in its direction: the centre of the rock the line enters. */
const RAIL_END: [number, number] = ((): [number, number] => {
  const a = RAIL_LINE[RAIL_LINE.length - 6]!;
  const b = RAIL_LINE[RAIL_LINE.length - 1]!;
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [b[0] + ((b[0] - a[0]) / l) * 55, b[1] + ((b[1] - a[1]) / l) * 55];
})();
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
    const side =
      Math.hypot(l[0] - CLIFFS[0], l[1] - CLIFFS[1]) < Math.hypot(r[0] - CLIFFS[0], r[1] - CLIFFS[1]) ? 1 : -1;
    const [x, z] = beside(s, side * (spec.halfWidth! + edge));
    pts.push({ x, z, y: roadY(s) + rise });
  }
  return pts;
}
/** The rail's level through crossing 3 and its tunnels: the road surface there, less the terrain's 6 cm under the road. */
const RAIL_LEVEL = roadY(CROSS3) - 0.06;
/** The two cuttings the level line runs in (the south approach, and the road's cut between the tunnels): floor at the rail
 *  level, 1:1 sides. The floor's round end reaches CUT_IN metres into each portal. */
const CUT_HALF = 6.5;
/** How far into each portal the inside is drawn (the fade into the dark); the cuttings reach this far in so no hillside shows. */
const THROAT = 8;
/** How far into each portal a cutting's floor reaches: the throat plus one terrain cell (5 m), so no vertex of the hillside
 *  stands inside the drawn throat (the terrain between two vertices is a straight slope). */
const CUT_IN = THROAT + 6;
const RAIL_CUTS: TerrainCut[] = [
  {
    points: railMid(RAIL_CUT_FROM, 0, RAIL_SOUTH_IN, CUT_IN - CUT_HALF),
    floor: RAIL_LEVEL,
    halfWidth: CUT_HALF,
    slope: 1,
  },
  {
    points: railMid(RAIL_SOUTH_OUT, CUT_HALF - CUT_IN, RAIL_PORTAL, CUT_IN - CUT_HALF),
    floor: RAIL_LEVEL,
    halfWidth: CUT_HALF,
    slope: 1,
  },
];

/** The three railway portals: a rail index and the direction into the tunnel along the line. */
const PORTALS: [number, 1 | -1][] = [
  [RAIL_SOUTH_IN, 1],
  [RAIL_SOUTH_OUT, -1],
  [RAIL_PORTAL, 1],
];
/** A portal's mouth: the midpoint between the tracks at its face and the heading into the tunnel. */
function railPortal(k: number, dir: 1 | -1): { x: number; z: number; heading: number } {
  const a = RAIL_LINE[k - 2 * dir]!;
  const b = RAIL_LINE[k]!;
  const b2 = RAIL_LINE_2[k]!;
  return { x: (b[0] + b2[0]) / 2, z: (b[1] + b2[1]) / 2, heading: Math.atan2(b[0] - a[0], b[1] - a[1]) };
}
/** The railway portals' mouths (the `gorge:` check that a car stops at the end of the lit throat) and that depth. */
export const RAIL_PORTAL_MOUTHS = PORTALS.map(([k, dir]) => railPortal(k, dir));
export { THROAT as RAIL_THROAT };

/** A train's path: the ground, except in the tunnels, where it holds RAIL_LEVEL under the hill. */
const railPath = (line: readonly [number, number][]): { x: number; z: number; y?: number }[] =>
  line.map(([x, z], i) => (inRailTunnel(i) ? { x, z, y: RAIL_LEVEL } : { x, z }));

/** The rockfall zones' road ranges (DSL arc length) on the quarry ledge. */
const ROCK1 = [segStart("w1") + 10, segStart("w1") + 80] as const;
const ROCK2 = [segStart("sbMid"), segEnd("sbMid")] as const;
const SUMMIT_AT = beside(SUMMIT + 90, 15);

// ---------------------------------------------------------------------------------------------------- set pieces
// Everything below is data for scenery/SetPieces.ts (drawn) and track/setPieces.ts (the solid ones are obstacles).

/** The part of a line within `r` metres of (x, z): the stretch of rail that crosses the road. */
const near = (line: readonly [number, number][], x: number, z: number, r: number): [number, number][] =>
  line.filter(([a, b]) => Math.hypot(a - x, b - z) < r);
function setPieces(): SetPieceSpec[] {
  const out: SetPieceSpec[] = [];
  // the railway: a gravel bed, two steel rails and wooden ties per track, planked where it crosses the road
  // heights over the ground: gravel 0.1, tie tops 0.21 (sunk into the gravel), planks 0.28, rails 0.35; the ties are flat
  // but the rails follow the ground, so the rails clear the tie tops by enough for a side slope (no z-fighting)
  for (const line of [...railShown(RAIL_LINE), ...railShown(RAIL_LINE_2)]) {
    out.push({ kind: "strip", line, width: 4.4, lift: 0.1, mat: "gravel" });
    out.push({ kind: "ties", line, every: 2.4, len: 2.7, w: 0.3, h: 0.16, lift: 0.05, mat: "darkWood" });
    for (const side of [-0.72, 0.72])
      out.push({ kind: "strip", line: parallelLine(line, side), width: 0.14, lift: 0.35, mat: "steel" });
  }
  for (const c of [CROSS1, CROSS2, CROSS3]) {
    const [cx, cz] = beside(c, 0);
    for (const line of [RAIL_LINE, RAIL_LINE_2]) {
      const part = near(line, cx, cz, 15);
      if (part.length > 1) out.push({ kind: "strip", line: part, width: 4.6, lift: 0.28, mat: "wood" });
    }
  }
  /** Windows and a door on a building (a box `w` across x `d` along `heading`, centre x / z): thin framed panels just proud of the
   *  walls. `front`: the side the door is on, -1 or 1 along the box's local u (its `w` axis). */
  const facade = (
    x: number,
    z: number,
    heading: number,
    w: number,
    d: number,
    front: -1 | 1,
    frame: SetPieceMaterial,
  ): void => {
    const c = Math.cos(heading);
    const sn = Math.sin(heading);
    // a panel on a long side (normal along u: `side` -1 / 1) or an end (normal along v), `along` the wall from its middle
    const panel = (
      side: number,
      end: boolean,
      along: number,
      y: number,
      pw: number,
      ph: number,
      out_: number,
      mat: SetPieceMaterial,
    ): void => {
      const u = end ? along : side * (w / 2 + out_ / 2);
      const v = end ? side * (d / 2 + out_ / 2) : along;
      out.push({
        kind: "box",
        x: x + c * u + sn * v,
        z: z - sn * u + c * v,
        y,
        w: end ? pw : out_,
        h: ph,
        d: end ? out_ : pw,
        heading,
        mat,
      });
    };
    const window_ = (side: number, end: boolean, along: number): void => {
      panel(side, end, along, 1.45, 1.35, 1.45, 0.1, frame);
      panel(side, end, along, 1.55, 1.05, 1.2, 0.16, "glass");
      panel(side, end, along, 1.35, 1.55, 0.14, 0.24, frame); // the sill
    };
    // the front: a door a quarter along, windows after it every 2.1 m while they fit; the back: two windows; each end: one
    const span = d / 2 - 1.4;
    const door = -d / 4;
    panel(front, false, door, 0, 1.4, 2.5, 0.1, frame);
    panel(front, false, door, 0.05, 1.1, 2.3, 0.16, "darkWood"); // the door
    for (let v = door + 1.9; v <= span + 0.01; v += 2.1) window_(front, false, v);
    for (const v of [-span * 0.5, span * 0.5]) window_(-front, false, v);
    for (const e of [-1, 1]) window_(e, true, 0);
  };
  // the town along the start straight: houses (a box, a gable roof on it) on the north side, a few on the south, a water tower
  const houses: [number, number, number, number][] = [
    [45, -30, 9, 7],
    [80, -34, 8, 8],
    [118, -30, 10, 7],
    [155, -35, 8, 9],
    [195, -31, 9, 7],
    [232, -34, 8, 8],
    [70, 30, 8, 7],
    [140, 33, 9, 8],
    [212, 30, 8, 7],
  ];
  houses.forEach(([s, lat, w, d], i) => {
    const [x, z] = beside(s, lat);
    const heading = pose(s).heading;
    const wall = i % 3 === 0 ? "wood" : "plaster";
    out.push({ kind: "box", x, z, w, h: 4.2, d, heading, mat: wall, solid: true });
    facade(x, z, heading, w, d, lat < 0 ? 1 : -1, wall === "wood" ? "trim" : "darkWood"); // the door faces the road
    out.push({
      kind: "gable",
      x,
      z,
      y: 4.2,
      w: w + 0.8,
      d: d + 0.8,
      h: 2.4,
      heading,
      mat: i % 2 === 0 ? "roofRed" : "roofTin",
    });
  });
  {
    // the water tower: a standpipe (solid), four legs, a wooden tank and a tin cone roof
    const [x, z] = beside(125, -62);
    out.push({ kind: "cylinder", x, z, r: 0.9, h: 11, mat: "steel", solid: true });
    for (const [dx, dz] of [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ] as const)
      out.push({
        kind: "beam",
        from: [x + dx * 3.4, roadY(125) - 2, z + dz * 3.4],
        to: [x + dx * 2.2, roadY(125) + 11, z + dz * 2.2],
        w: 0.35,
        mat: "darkWood",
      });
    out.push({ kind: "cylinder", x, z, y: 11, r: 3.3, h: 4.4, mat: "wood", sides: 18 });
    out.push({ kind: "cylinder", x, z, y: 15.4, r: 3.7, rTop: 0.05, h: 2.3, mat: "roofTin", sides: 18 });
  }
  {
    // the station at the head of the line: a platform and a building beside the first stretch of track
    const a = RAIL_LINE[2]!;
    const b = RAIL_LINE[10]!;
    const heading = Math.atan2(b[0] - a[0], b[1] - a[1]);
    const mx = (a[0] + b[0]) / 2;
    const mz = (a[1] + b[1]) / 2;
    const left = (u: number): [number, number] => [mx - Math.cos(heading) * u, mz + Math.sin(heading) * u];
    const [px, pz] = left(-6);
    out.push({ kind: "box", x: px, z: pz, w: 4.5, h: 0.9, d: 56, heading, mat: "concrete" });
    const [bx, bz] = left(-14);
    out.push({ kind: "box", x: bx, z: bz, w: 7, h: 4.4, d: 18, heading, mat: "plaster", solid: true });
    facade(bx, bz, heading, 7, 18, -1, "darkWood"); // the door onto the platform (toward the track: -u)
    out.push({ kind: "gable", x: bx, z: bz, y: 4.4, w: 8, d: 19, h: 2.4, heading, mat: "roofRed" });
    const [cx2, cz2] = left(-5.5);
    out.push({ kind: "box", x: cx2, z: cz2, y: 0.9, w: 6.5, h: 0.3, d: 40, heading, mat: "roofTin" }); // the platform canopy
    for (const t of [-18, -6, 6, 18]) {
      const sx = cx2 + Math.sin(heading) * t;
      const sz = cz2 + Math.cos(heading) * t;
      out.push({ kind: "cylinder", x: sx, z: sz, y: 0.9, r: 0.15, h: 3.4, mat: "steel", sides: 8 });
    }
  }
  // the quarry on the cliff side of the hairpin straight: a crusher tower, a shed, a conveyor and stockpiles
  {
    const mid = segStart("sbMid") + 35;
    const sideSign =
      Math.hypot(beside(mid, 1)[0] - CLIFFS[0], beside(mid, 1)[1] - CLIFFS[1]) <
      Math.hypot(beside(mid, -1)[0] - CLIFFS[0], beside(mid, -1)[1] - CLIFFS[1])
        ? 1
        : -1;
    const heading = pose(mid).heading;
    const [tx, tz] = beside(mid, sideSign * 24);
    out.push({ kind: "box", x: tx, z: tz, w: 8, h: 10, d: 8, heading, mat: "rust", solid: true });
    out.push({ kind: "cylinder", x: tx, z: tz, y: 10, r: 3.8, rTop: 1.2, h: 3, mat: "steel", sides: 12 });
    const [sx, sz] = beside(mid - 22, sideSign * 24);
    out.push({ kind: "box", x: sx, z: sz, w: 10, h: 4.4, d: 7, heading, mat: "roofTin", solid: true });
    const [px, pz] = beside(mid + 22, sideSign * 26);
    out.push({ kind: "cylinder", x: px, z: pz, r: 7, rTop: 0.6, h: 4.2, mat: "stone", solid: true, sides: 12 });
    out.push({ kind: "beam", from: [tx, roadY(mid) + 9, tz], to: [px, roadY(mid) + 4.4, pz], w: 0.9, mat: "steel" });
  }
  // the trestle: a timber viaduct of the old mine railway beside the descent (bents every 14 m, deck beams and rails on top)
  {
    const from = segStart("s1") + 10;
    const to = segEnd("s6");
    const lat = -34;
    const n = Math.floor((to - from) / 14);
    let prev: [number, number, number] | null = null;
    for (let i = 0; i <= n; i++) {
      const s = from + i * 14;
      const [x, z] = beside(s, lat);
      const deck = roadY(s) + 9;
      const p = pose(s);
      const ux = Math.cos(p.heading); // across the trestle (toward the road's right)
      const uz = -Math.sin(p.heading);
      for (const k of [-1.7, 1.7])
        out.push({
          kind: "beam",
          from: [x + ux * k, deck - 14, z + uz * k],
          to: [x + ux * k, deck, z + uz * k],
          w: 0.8,
          mat: "darkWood",
          solid: true,
        });
      out.push({
        kind: "beam",
        from: [x - ux * 1.7, deck - 8, z - uz * 1.7],
        to: [x + ux * 1.7, deck - 1, z + uz * 1.7],
        w: 0.3,
        mat: "wood",
      });
      out.push({
        kind: "beam",
        from: [x + ux * 1.7, deck - 8, z + uz * 1.7],
        to: [x - ux * 1.7, deck - 1, z - uz * 1.7],
        w: 0.3,
        mat: "wood",
      });
      out.push({
        kind: "beam",
        from: [x - ux * 2.2, deck, z - uz * 2.2],
        to: [x + ux * 2.2, deck, z + uz * 2.2],
        w: 0.7,
        mat: "darkWood",
      });
      const top: [number, number, number] = [x, deck + 0.4, z];
      if (prev) {
        out.push({ kind: "beam", from: prev, to: top, w: 1.1, mat: "darkWood" });
        for (const k of [-0.72, 0.72])
          out.push({
            kind: "beam",
            from: [prev[0] + ux * k, prev[1] + 0.7, prev[2] + uz * k],
            to: [top[0] + ux * k, top[1] + 0.7, top[2] + uz * k],
            w: 0.16,
            mat: "steel",
          });
      }
      prev = top;
    }
  }
  // the broken bridge: rusty girders hanging from both lips of the gap, two piers standing in the gorge
  {
    const deck = roadY(JUMP_LIP);
    for (const l of [-6, -2, 2, 6]) {
      const [ax, az] = beside(JUMP_LIP + 0.3, l);
      const [bx, bz] = beside(JUMP_LIP + 6 + Math.abs(l) * 0.3, l);
      out.push({ kind: "beam", from: [ax, deck - 0.6, az], to: [bx, deck - 5, bz], w: 0.5, mat: "rust" });
      const [cx, cz] = beside(JUMP_LIP + JUMP_GAP - 0.3, l);
      const [dx, dz] = beside(JUMP_LIP + JUMP_GAP - 5 - Math.abs(l) * 0.2, l);
      out.push({ kind: "beam", from: [cx, deck - 0.6, cz], to: [dx, deck - 6.5, dz], w: 0.5, mat: "rust" });
    }
    for (const side of [-1, 1]) {
      const [x, z] = beside(JUMP_LIP + JUMP_GAP / 2, side * 11);
      out.push({
        kind: "box",
        x,
        z,
        y: 1,
        abs: true,
        w: 3.4,
        h: deck - 7,
        d: 5,
        heading: pose(JUMP_LIP).heading,
        mat: "concrete",
      });
    }
    const [sx, sz] = beside(JUMP_LIP + JUMP_GAP / 2 + 2, 1.5);
    out.push({
      kind: "box",
      x: sx,
      z: sz,
      y: 2.5,
      abs: true,
      w: 10,
      h: 0.9,
      d: 13,
      heading: pose(JUMP_LIP).heading + 0.5,
      mat: "concrete",
    }); // a fallen span in the river
  }
  // the three portals: stone-lined mouths whose side walls and roof run 24 m into the rock, with a headwall where the
  // slope covers the roof and an inside that fades into the dark over THROAT metres (the trains run into it). Heights are absolute (the rail level)
  const portal = (k: number, dir: 1 | -1): void => {
    const { x: cx, z: cz, heading } = railPortal(k, dir);
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    const DEPTH = CUT_IN + 10; // past the cutting's reach and its rise to the roof, so the roof covers it
    const at = (u: number, back: number): [number, number] => [cx + fz * u + fx * back, cz - fx * u + fz * back];
    const box = (
      u: number,
      back: number,
      y: number,
      w: number,
      h: number,
      d: number,
      mat: SetPieceMaterial,
      solid = false,
    ): void => {
      const [x, z] = at(u, back);
      out.push({ kind: "box", x, z, y: RAIL_LEVEL + y, abs: true, w, h, d, heading, mat, solid });
    };
    for (const u of [-6.4, 6.4]) box(u, DEPTH / 2, -1, 1.8, 7.6, DEPTH, "stone", true); // the side walls
    box(0, DEPTH / 2, 6.6, 14.6, 1.4, DEPTH, "stone"); // the roof
    box(0, 1.2, 8, 16, 2.2, 1.8, "stone"); // the headwall
    // the inside fades into the dark: liners over the walls, roof and floor, one step darker every 2 m, then black
    const SHADES: SetPieceMaterial[] = ["shade1", "shade2", "shade3", "shade4"];
    const STEP = THROAT / SHADES.length;
    SHADES.forEach((mat, j) => {
      const back = (j + 0.5) * STEP;
      for (const u of [-5.47, 5.47]) box(u, back, -0.1, 0.06, 6.7, STEP, mat); // the walls
      box(0, back, 6.54, 11, 0.06, STEP, mat); // the roof
      box(0, back, -0.05, 10.9, 0.2, STEP, mat); // the floor
    });
    // the dark, and a solid wall for the cars: one can roll into the lit throat, never into the dark (the trains are posed bodies
    // and pass through). 2 m deep so a car at full speed cannot step past it in one tick
    box(0, THROAT + 1, -1, 11, 7.6, 2, "soot", true);
    box(0, -0.3, 6.4, 15.2, 0.6, 0.8, "concrete"); // a band
  };
  for (const [k, dir] of PORTALS) portal(k, dir);

  return out;
}

/** The quarry blast's closure of the cliff-side lane: a rubble pile over the full width of the closed lane, with a straight 100 m taper at
 *  each end (five slanted pieces, `innerEnd`), so a pack funnels off the cliff side along one edge instead of meeting a wall. */
function quarryClosure(): PhaseChange[] {
  const a = segStart("w1") + 20;
  const b = segStart("w4") + 40;
  const STEP = 20;
  const STEPS = 5;
  const EDGE = 7.3; // the inner edge where the taper starts (the lane's outer edge is at 7.5)
  const CORE = 1.5;
  const taper = STEPS * STEP;
  const edge = (i: number): number => EDGE - ((EDGE - CORE) * i) / STEPS;
  const close = (from: number, to: number, inner: number, innerEnd = inner): PhaseChange => ({
    kind: "closeLane",
    from: lap(from),
    to: lap(to),
    lateralFrom: inner,
    lateralTo: 7.5,
    innerEnd,
    prop: "debris",
  });
  const out: PhaseChange[] = [];
  for (let i = 0; i < STEPS; i++) out.push(close(a + i * STEP, a + (i + 1) * STEP, edge(i), edge(i + 1)));
  out.push(close(a + taper, b - taper, CORE));
  for (let i = 0; i < STEPS; i++)
    out.push(close(b - taper + i * STEP, b - taper + (i + 1) * STEP, edge(STEPS - i), edge(STEPS - i - 1)));
  return out;
}

export const IRON_GORGE: MapDefinition = {
  id: "iron-gorge",
  name: "Iron Gorge",
  blurb:
    "A mountain gorge with a working railway: three level crossings, a quarry ledge under falling rock, a tunnel, and a jump over the broken bridge.",
  difficulty: "hard",
  defaultLaps: 3,
  scale: "circuit",
  halfWidth: 7,
  controlPoints: buildRoad(spec),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(250, 4), at(segStart("e6") + 150, -4), at(segStart("n6") + 100, 4)],
  pickups: [at(segStart("e6") + 220, 3), at(segStart("n6") + 160, -3)],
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
  repairKits: [at(segStart("e6") + 100, -3.5), at(segStart("s1") + 75, 3.5)],
  // the kicker of the mandatory jump over the collapsed bridge (the road has no deck for JUMP_GAP metres past its lip)
  ramps: [
    {
      distance: lap(JUMP_LIP),
      lateral: 0,
      width: 12,
      length: 11,
      height: 1.3,
      kind: "kicker",
    } satisfies RampSpec,
  ],
  jumps: [{ id: "bridge", kicker: 0, gap: JUMP_GAP }],
  // the town, station, trestle, bridge stubs and rails (scenery/SetPieces.ts); trees keep 9 m clear of the line
  setPieces: setPieces(),
  sceneryClear: [
    ...railShown(RAIL_LINE).map((line) => ({ line, halfWidth: 9 })),
    ...railShown(RAIL_LINE_2).map((line) => ({ line, halfWidth: 9 })),
  ],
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
      changes: quarryClosure(),
    },
  ],
  // trains on the one railway line (freight: long and slow on the first track, passenger: short and fast on the second), which crosses
  // the road at three level crossings; timetable periods are tuned so a car meets one at a crossing on about half its laps
  events: [
    {
      id: "freight-1",
      kind: "train",
      path: railPath(RAIL_LINE),
      speedMs: FREIGHT_SPEED,
      consist: { locomotives: 2, wagons: 12, style: "freight" },
      schedule: { periodS: 150, offsetS: 14, jitterS: 3 },
      warnS: 7,
      lethal: true,
      crossings: [lap(CROSS1), lap(CROSS2), lap(CROSS3)],
    },
    {
      id: "passenger-1",
      kind: "train",
      path: railPath(RAIL_LINE_2),
      speedMs: PASSENGER_SPEED,
      consist: { locomotives: 1, wagons: 4, style: "passenger" },
      schedule: { periodS: 80, offsetS: 40, jitterS: 3 },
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
      schedule: { periodS: 70, offsetS: 22, jitterS: 3 },
      triggerByBlast: true,
      count: 3,
      sizeM: [0.9, 1.5],
      restS: 9,
    },
    {
      id: "rocks-hairpin",
      cliff: cliffLine(ROCK2[0], ROCK2[1]),
      road: { from: lap(ROCK2[0]), to: lap(ROCK2[1]) },
      schedule: { periodS: 85, offsetS: 38, jitterS: 3 },
      triggerByBlast: true,
      count: 3,
      sizeM: [0.9, 1.5],
      restS: 9,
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
    cuts: RAIL_CUTS,
    mounds: [
      { x: CLIFFS[0], z: CLIFFS[1], height: 60, sigmaX: 220, sigmaZ: 150 }, // the cliffs over the quarry ledge
      { x: SUMMIT_AT[0], z: SUMMIT_AT[1], height: 50, sigmaX: 120, sigmaZ: 90 }, // the summit the tunnel goes through
      { x: GORGE.x, z: GORGE.z, height: -34, sigmaX: 20, sigmaZ: 90 }, // the gorge under the collapsed bridge
      { x: RAIL_END[0], z: RAIL_END[1], height: 46, sigmaX: 42, sigmaZ: 42 }, // the rock over the end of the railway tunnel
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
    // Rules above are the solid / original set (their indices seed the placement): add new layers below only.
    // Scrub and dry grass on the red-rock floor, thinning out away from the road.
    {
      kind: "scrub",
      density: 1800,
      minRoadDistance: 2.5,
      maxRoadDistance: 70,
      scale: [0.8, 1.5],
      slopeRange: [0, 0.4],
      cluster: { scale: 20, threshold: 0.35 },
      roadFalloff: [
        [0, 1],
        [25, 0.6],
        [70, 0.2],
      ],
    },
    {
      kind: "grass",
      density: 2400,
      minRoadDistance: 2,
      maxRoadDistance: 26,
      scale: [0.7, 1.1],
      slopeRange: [0, 0.3],
      cluster: { scale: 12, threshold: 0.4 },
      roadFalloff: [
        [0, 1],
        [12, 0.8],
        [26, 0.2],
      ],
    },
    {
      kind: "pebbles",
      density: 70,
      minRoadDistance: 2.5,
      maxRoadDistance: 90,
      scale: [0.1, 0.3],
      slopeRange: [0, 0.4],
      cluster: { scale: 10, threshold: 0.45 },
    },
    // Birches along the river (the low ground).
    {
      kind: "birch",
      density: 6,
      minRoadDistance: 10,
      maxRoadDistance: 130,
      scale: [0.9, 1.5],
      heightRange: [4.6, 13],
      slopeRange: [0, 0.3],
      cluster: { scale: 40, threshold: 0.5 },
      solid: false,
    },
    // Beyond the boundary (40 m): boulders and decorative conifers up the slopes. Never solid.
    {
      kind: "conifer",
      density: 14,
      minRoadDistance: 44,
      maxRoadDistance: 260,
      scale: [1.1, 2.1],
      slopeRange: [0, 0.9],
      solid: false,
    },
  ],
};
