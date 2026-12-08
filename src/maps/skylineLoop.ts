// Skyline Loop: a 2.9 km downtown night circuit shaped like a figure eight (docs/PLAN-v3-maps.md, WP6). A square street
// grid of 150 m blocks under towers, with an elevated expressway that loops over its own feeder street like a cloverleaf.
//
// Route (DSL arc length s from the foot of the on-ramp spiral; grid units of 150 m, before SHIFT; X = the crossover at
// the grid origin):
//   - the on-ramp spiral: a banked 270 degree left-hander (radius 55, 7 m half-width) round a small park, climbing
//     from street level to the expressway,
//   - the expressway east (9 m half-width, 11 m up): straight over the feeder street at X (the crossover) and two side
//     streets, then the elevated sweeper (90 degrees right, radius 160) south,
//   - a kicker at the top of the descent (downhill air box), the off-ramp down to street level,
//   - corner c1 (90 degrees right, radius 28: hard braking off the descent) onto the boulevard west (start line),
//   - the diagonal avenue: a 45 degree right and a 45 degree left (two 135 degree corners) across a block and a crossing,
//   - corner c2 north, then the zig-zag round one tower block (left, right, right, left at radius 18, 6 m streets),
//   - the feeder street north, under the expressway at X, back to the spiral.
// The expressway, sweeper, descent and boulevard are the fast half of the lap (the high-speed classes); the spiral, the
// squared corners and the zig-zag the slow half (the agile ones). Balance: clean-lap spread <= 5%.
import { buildRoad, roadLength } from "./roadDsl";
import type { RoadSegment, RoadSpec } from "./roadDsl";
import type { ItemRow, MapDefinition, RampSpec, TrackPlacement, WorldRect } from "./types";

const CELL = 150;
/** On-ramp spiral radius (the feeder street runs SPIRAL_R past the crossover into it; the spiral's exit is the
 *  expressway, which crosses the feeder at X). */
const SPIRAL_R = 55;
/** Elevated sweeper radius: from heading east at x = 4 CELL - SWEEP_R to heading south on the x = 4 CELL line. */
const SWEEP_R = 160;
/** Corner c1 at the foot of the descent (fast approach: wider than the grid corners). */
const R1 = 28;
/** Corner c2 (onto the feeder street) and the zig-zag corners. */
const R2 = 20;
const RZ = 18;
/** Diagonal avenue: arc radius of the two 45 degree bends, its straight length (the S climbs one block north) and the
 *  distance west it covers. */
const DIAG_R = 60;
const S45 = Math.SQRT1_2;
const DIAG = (CELL - 2 * DIAG_R * (1 - S45)) * Math.SQRT2;
const DIAG_WEST = 2 * DIAG_R * S45 + DIAG * S45;
/** x of the diagonal's first bend (on the boulevard, z = -4 CELL). */
const DIAG_X = 250;
/** Shift of the whole layout (and of the grid) that centres it on the terrain square. */
const SHIFT = { x: -250, z: 250 };

/** Segments by name (segStart looks them up). */
const NAMED: [string, RoadSegment][] = [
  ["spiral", { turn: -270, radius: SPIRAL_R }], // the on-ramp spiral (climbs to the expressway)
  ["express", { straight: 4 * CELL - SWEEP_R + SPIRAL_R }], // the expressway east, over the feeder at X
  ["sweep", { turn: 90, radius: SWEEP_R }], // the elevated sweeper
  ["descent", { straight: 4 * CELL - SWEEP_R - R1 }], // the off-ramp south (kicker at the top)
  ["c1", { turn: 90, radius: R1 }],
  ["boulevard", { straight: 4 * CELL - R1 - DIAG_X }], // the boulevard west (start line)
  ["diag1", { turn: 45, radius: DIAG_R }], // the diagonal avenue
  ["diagonal", { straight: DIAG }],
  ["diag2", { turn: -45, radius: DIAG_R }],
  ["west", { straight: DIAG_X - DIAG_WEST - R2 }],
  ["c2", { turn: 90, radius: R2 }],
  ["north1", { straight: CELL - R2 - RZ }], // the feeder street north (first block)
  ["z1", { turn: -90, radius: RZ }], // the zig-zag round a tower block
  ["zw", { straight: CELL - 2 * RZ }],
  ["z2", { turn: 90, radius: RZ }],
  ["zn", { straight: CELL - 2 * RZ }],
  ["z3", { turn: 90, radius: RZ }],
  ["ze", { straight: CELL - 2 * RZ }],
  ["z4", { turn: -90, radius: RZ }],
  ["north2", { straight: CELL - RZ + SPIRAL_R }], // the feeder street north, under the expressway at X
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
const segEnd = (name: string): number => {
  const i = NAMED.findIndex(([n]) => n === name);
  const g = SEGMENTS[i]!;
  return segStart(name) + ("straight" in g ? g.straight : Math.abs(g.turn) * DEG * g.radius);
};

/** Start line: on the boulevard, 190 m past corner c1 (the grid stays on the boulevard). */
const START_S = segStart("boulevard") + 190;
/** The crossover: where the expressway passes over the feeder street (SPIRAL_R into the expressway). */
const CROSS_S = segStart("express") + SPIRAL_R;
/** Expressway deck height above the street, metres. */
const DECK_Y = 11;
/** Kicker at the top of the descent: lip distance (DSL). */
const KICKER_S = segStart("descent") + 70;
/** The elevated range (a bridge: parapets, slab, pillars, no terrain underneath). The road is at street level at both
 *  ends, and they sit where the racing line is well clear of both road edges: a parapet's blunt end at the edge wrecks
 *  a bot that strays a metre (an easy bot hit one placed 30 m before the spiral at 183 km/h, where the line runs 1.6 m
 *  off the right edge), and an embankment without parapets drops bots off its side. From 95 m into the spiral (the
 *  line crossing the centre) to 240 m down the descent (the line 2.9 m off the left edge). */
const BRIDGE_FROM = 95;
const BRIDGE_TO = segStart("descent") + 240;

/** Lap distance (from the start line) of DSL arc length s. */
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });
const row = (s: number, count: number, spacing?: number): ItemRow => ({ distance: lap(s), count, spacing });

/** The road as DSL data (exported for the unit: checks: width tapers). */
export const SKYLINE_LOOP_ROAD_SPEC: RoadSpec = {
  x: 0 + SHIFT.x,
  z: SPIRAL_R + SHIFT.z,
  heading: 0,
  segments: SEGMENTS,
  startAt: START_S,
  // street level everywhere except the expressway: the spiral climbs 7.6 m, the deck holds 11 m from just past the
  // crossover (10.2 m there: 9.2 m clearance under the slab) to the end of the sweeper, the off-ramp comes down in 240 m
  elevation: [
    // the spiral stays at street level for its first BRIDGE_FROM metres (the elevated range and its parapets start
    // where the racing line crosses the centre) and nearly so along the flared parapet starts (a deck already above the
    // ground there leaves a ditch between its edge and the flared parapet that a car running wide drops into and cannot
    // leave), then climbs ~5.5% to the expressway
    [0, 0],
    [50, 0],
    [BRIDGE_FROM, 0],
    [BRIDGE_FROM + 30, 0.2],
    [170, 2.6],
    [215, 5.0],
    [segEnd("spiral"), 7.6],
    [CROSS_S, 10.2],
    [CROSS_S + 60, DECK_Y],
    [segStart("sweep"), DECK_Y],
    [segEnd("sweep"), DECK_Y],
    // the off-ramp: a constant 2.5% grade through the kicker (evenly spaced collinear keys: the spline is exactly
    // straight between the middle two, so the kicker sits on a plane), then 8.6% down to the street, which it reaches at
    // the end of the elevated range
    [segStart("descent") + 10, 10.85],
    [segStart("descent") + 60, 9.6],
    [segStart("descent") + 110, 8.35],
    [segStart("descent") + 160, 7.1],
    [segStart("descent") + 200, 3.6],
    [BRIDGE_TO, 0.15],
    [segStart("descent") + 280, 0],
    [segStart("descent") + 330, 0],
    [segStart("boulevard"), 0],
    [segStart("diagonal") + 60, 0],
    [segStart("north1"), 0],
    [segStart("zn"), 0],
    [segStart("north2"), 0],
    [segStart("north2") + 120, 0],
  ],
  // the spiral (a left-hander), banked once it leaves the street: level where the elevated range and its flared parapets
  // start
  banks: [{ from: BRIDGE_FROM + 55, to: segEnd("spiral") - 20, ramp: 25, bank: -0.12 }],
  halfWidth: 7,
  widths: [
    // the on-ramp spiral keeps the default 7 m half-width (planned narrow, 5.5: in pack races bots overtaking into it ran
    // wide into the outer parapet and were rear-ended, and the flared parapet starts funnel a pack that ran wide back
    // onto the road; 6.5 still jammed three cars at once)
    // the expressway, the sweeper, the descent, c1 and the boulevard (grid room at the start); full width from the spiral's
    // exit on (it started 30 m later and an expert tracking out of the spiral at 160 km/h met the parapet)
    { from: segEnd("spiral") - 2, to: segEnd("boulevard"), ramp: 15, halfWidth: 9 },
    { from: segStart("z1"), to: segEnd("z4"), ramp: 6, halfWidth: 6 }, // the zig-zag streets
  ],
};

const RECT = (x0: number, z0: number, x1: number, z1: number): WorldRect => [
  x0 + SHIFT.x,
  z0 + SHIFT.z,
  x1 + SHIFT.x,
  z1 + SHIFT.z,
];

export const SKYLINE_LOOP: MapDefinition = {
  id: "skyline-loop",
  name: "Skyline Loop",
  blurb:
    "Downtown after dark: squared corners between the towers, a diagonal avenue and a spiral on-ramp to an elevated expressway that loops over its own street. Jump the kicker at the top of the off-ramp for an item.",
  difficulty: "hard",
  defaultLaps: 3,
  halfWidth: 7,
  controlPoints: buildRoad(SKYLINE_LOOP_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  // test targets (sim scenarios and the sandbox only): on the expressway, the boulevard and the feeder street, clear of
  // every corner exit
  dummies: [at(segStart("express") + 300, 5), at(segStart("boulevard") + 110, 5), at(segStart("north2") + 70, -4)],
  pickups: [],
  // eight rows, one every ~300-450 m, plus the kicker air box; 3 boxes in the spiral and the zig-zag, 5 on the expressway
  itemRows: [
    row(segStart("spiral") + 130, 3, 2.6), // halfway up the spiral
    row(CROSS_S + 140, 5), // on the expressway, past the crossover
    row(segStart("sweep") + 140, 4), // the elevated sweeper
    row(segStart("descent") + 330, 4), // the foot of the descent, before c1
    row(segStart("boulevard") + 260, 4), // the boulevard, past the start
    row(segStart("north1") + 60, 3, 2.8), // the feeder street, first block
    row(segStart("zn") + 57, 3, 2.8), // the zig-zag, its north leg
    row(segStart("north2") + 100, 4), // the feeder street, before the crossover
  ],
  boostPads: [at(segStart("boulevard") + 40), at(segStart("north2") + 20)],
  // two repair kits: the start of the spiral approach and the elevated sweeper's far end
  repairKits: [{ distance: 280, lateral: -2.5 }, { distance: 1850, lateral: 3 }], // lap distances
  // the kicker at the top of the off-ramp: on the right half of the 18 m deck (2-7 m right of the centre line). Out of
  // the right-hand sweeper the racing line keeps left for c1 (also right-handed), so the line passes the kicker with
  // room; on the left half an expert at ~188 km/h drifting a metre off the line hopped it and landed past the grade
  // change (wheel damage). An air box over the downhill flight. A kicker, not the planned table: a table only hops, so
  // its "apex" box would sit 0.5 m above the table top, where every car driving over it collects it
  ramps: [
    {
      distance: lap(KICKER_S),
      lateral: 4.5,
      width: 5,
      length: 7,
      height: 1.2,
      kind: "kicker",
      airBox: true,
    } satisfies RampSpec,
  ],
  // city streets: no barriers; the elevated range has its bridge parapets
  barriers: false,
  // the elevated range; its parapets start 6.5 m outside the road edges, beyond the boundary (5 m), and close in over
  // 30 m (the spiral is still level with the street there): a car running wide onto the sidewalk at the spiral glances off instead of hitting a blunt end, and no gap is
  // left between a parapet's outer face and the boundary (with 4 m, bots that ran wide wedged in there every lap)
  bridges: [{ from: lap(BRIDGE_FROM), to: lap(BRIDGE_TO), flare: 6.5 }],
  boundary: { distance: 5 },
  city: {
    grid: { originX: SHIFT.x, originZ: SHIFT.z, angle: 0, cell: CELL },
    sidewalk: 4,
    // the big lobe's middle blocks are up to ~300 m from the road: build them (no dark hole downtown)
    reach: 200,
    districts: [
      // downtown: towers inside the big lobe and round the zig-zag, midrise round the spiral, warehouses east
      { rect: RECT(-40, -560, 560, -20), style: "towers", heightRange: [45, 115] },
      { rect: RECT(-260, -400, -40, -100), style: "towers", heightRange: [40, 90] },
      { rect: RECT(560, -800, 900, 400), style: "warehouse", heightRange: [10, 18] },
      { rect: RECT(-600, -800, 900, 600), style: "midrise", heightRange: [18, 40] },
    ],
    open: [
      // the little park inside the spiral
      { rect: RECT(-SPIRAL_R - 32, SPIRAL_R - 32, -SPIRAL_R + 32, SPIRAL_R + 32), kind: "park" },
    ],
  },
  theme: {
    // night (WP6b): the moon 38 degrees up (the HDR's reference pixel), cool; lamps, windows and neon carry the light
    sunDirection: [-0.416, -0.619, 0.667],
    sunColor: [0.62, 0.72, 1.0],
    sunIntensity: 0.1,
    skyZenith: [0.02, 0.025, 0.045],
    skyHorizon: [0.08, 0.07, 0.08],
    haze: [0.06, 0.055, 0.065],
    fogDensity: 0.003,
    fillIntensity: 0.05,
    saturation: 1.05,
    contrast: 1.08,
    envFile: "/assets/env/kloppenheim_07_puresky_2k.hdr",
    night: {
      moonIntensity: 0.1,
      ambient: 0.05,
      lampColor: [1.0, 0.62, 0.3],
      windowLitShare: 0.4,
    },
  },
  terrain: {
    size: 1000,
    resolution: 501,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    // under the expressway the street stays at street level (no pit under the low ends of the deck)
    bridgeFloor: -0.06,
    surface: "city",
  },
  scenery: [],
};

/** Lap distance where each named segment starts (docs, probes). */
export const SKYLINE_LOOP_SEGMENTS: Record<string, number> = Object.fromEntries(
  NAMED.map(([n]) => [n, lap(segStart(n))]),
);
