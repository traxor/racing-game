// Scrapyard (docs/PLAN-v40-battle-arena.md WP2): the first battle arena. A 160 x 160 m paved yard inside a 6 m wall: stacked car
// bodies, shipping containers and concrete barriers for cover, an oil-drum field, a drive-over table in the middle, two kickers
// facing opposite ways and a crane that drops a container across the north-south lane. The ring road (14 m wide, radius 66) is
// what the track code needs (spawn, terrain, collider, nearest); the whole inside is paved, so the ring is only a fast outer lane.
// Everything inside the ring is placed in WORLD metres through `at(x, z)`, which turns a point into the road frame the placements use.
import { TEST_OVAL } from "./testOval";
import type {
  ArenaSpec,
  ControlPoint,
  ItemRow,
  MapDefinition,
  RampSpec,
  SetPieceSpec,
  TrackPlacement,
  WorldEventSpec,
} from "./types";

/** Ring centreline radius and half width, metres. */
export const SCRAPYARD_RING_R = 66;
const HALF_WIDTH = 7;
/** The playable floor: a square, metres from the centre. */
export const SCRAPYARD_HALF = 80;
const SPACING = 5;

const COUNT = Math.round((2 * Math.PI * SCRAPYARD_RING_R) / SPACING);
const controlPoints: ControlPoint[] = Array.from({ length: COUNT }, (_, i) => {
  const a = (i / COUNT) * Math.PI * 2;
  return { x: SCRAPYARD_RING_R * Math.sin(a), y: 0, z: SCRAPYARD_RING_R * Math.cos(a) };
});
/** Length of the ring polyline (the lap length is the smooth curve's, about 0.05% shorter). */
const RING_LENGTH = COUNT * 2 * SCRAPYARD_RING_R * Math.sin(Math.PI / COUNT);

/**
 * A world point as a road-frame placement. The ring runs clockwise seen from above (x = R sin a, z = R cos a, a growing), so the
 * road's right is the centre: lateral = R - radius, distance = the angle's share of the lap.
 */
export function scrapyardAt(x: number, z: number): TrackPlacement {
  let a = Math.atan2(x, z);
  if (a < 0) a += Math.PI * 2;
  return { distance: (a / (Math.PI * 2)) * RING_LENGTH, lateral: SCRAPYARD_RING_R - Math.hypot(x, z) };
}

/** The heading (sin = x, cos = z) a car at (x, z) needs to face the middle of the yard. */
const facingIn = (x: number, z: number): number => Math.atan2(-x, -z);

// 12 spawns on the ring road, 30 degrees apart (offset 15), facing in.
const SPAWNS: ArenaSpec["spawns"] = Array.from({ length: 12 }, (_, i) => {
  const a = ((i * 30 + 15) * Math.PI) / 180;
  const x = Math.round(SCRAPYARD_RING_R * Math.sin(a) * 10) / 10;
  const z = Math.round(SCRAPYARD_RING_R * Math.cos(a) * 10) / 10;
  return { x, z, heading: facingIn(x, z) };
});

export const SCRAPYARD_SPEC: ArenaSpec = {
  spawns: SPAWNS,
  bounds: { minX: -SCRAPYARD_HALF, maxX: SCRAPYARD_HALF, minZ: -SCRAPYARD_HALF, maxZ: SCRAPYARD_HALF },
  defaultLives: 3,
  defaultDurationS: 180,
};

// --------------------------------------------------------------------------------------------------------------------
// Cover. Solid boxes and cylinders (`solid`: static colliders the cars hit and the bots see). `COVER` lists the solid pieces
// the unit checks clear the items against; the wall is not cover.

const WALL_T = 2;
const W = SCRAPYARD_HALF + WALL_T / 2;
const WALL: SetPieceSpec[] = [
  { kind: "box", x: 0, z: W, w: 2 * SCRAPYARD_HALF + 2 * WALL_T, d: WALL_T, h: 6, mat: "concrete", solid: true },
  { kind: "box", x: 0, z: -W, w: 2 * SCRAPYARD_HALF + 2 * WALL_T, d: WALL_T, h: 6, mat: "concrete", solid: true },
  { kind: "box", x: W, z: 0, w: WALL_T, d: 2 * SCRAPYARD_HALF, h: 6, mat: "concrete", solid: true },
  { kind: "box", x: -W, z: 0, w: WALL_T, d: 2 * SCRAPYARD_HALF, h: 6, mat: "concrete", solid: true },
];

/** A 40 ft container, `heading` along its length. */
const container = (x: number, z: number, heading: number, mat: "steel" | "rust" = "steel"): SetPieceSpec => ({
  kind: "box",
  x,
  z,
  w: 2.5,
  d: 12,
  h: 2.6,
  heading,
  mat,
  solid: true,
});
/** Two crushed car bodies, one on the other (the second a little turned). */
const carStack = (x: number, z: number, heading: number): SetPieceSpec[] => [
  { kind: "box", x, z, w: 1.9, d: 4.4, h: 1.5, heading, mat: "rust", solid: true },
  { kind: "box", x, z, y: 1.5, w: 1.8, d: 4.2, h: 1.4, heading: heading + 0.35, mat: "steel", solid: true },
];
/** A concrete barrier block. */
const barrier = (x: number, z: number, heading: number): SetPieceSpec => ({
  kind: "box",
  x,
  z,
  w: 0.8,
  d: 4,
  h: 1.0,
  heading,
  mat: "concrete",
  solid: true,
});
const drum = (x: number, z: number): SetPieceSpec => ({
  kind: "cylinder",
  x,
  z,
  r: 0.45,
  h: 1.0,
  mat: "rust",
  solid: true,
  sides: 10,
});

// Everything stands inside radius 52 so the ring road (spawns) stays open.
const COVER: SetPieceSpec[] = [
  // containers: an L in the north-west and the south-east quarters, a single one on a slant in the other two
  container(-32, 26, 0),
  container(-26, 38.3, Math.PI / 2, "rust"),
  container(32, -26, 0, "rust"),
  container(26, -38.3, Math.PI / 2),
  container(34, 30, 0.6),
  container(-34, -30, -0.6, "rust"),
  // crushed cars: a corner of wrecks either side of the table
  ...carStack(-16, -12, 0.3),
  ...carStack(-12, -16, -0.4),
  ...carStack(16, 12, 0.3),
  ...carStack(12, 16, -0.4),
  ...carStack(-48, 14, 1.2),
  ...carStack(48, -14, 1.2),
  // barrier lines (a chicane north and south of the table)
  barrier(-9, 44, 0.5),
  barrier(-3, 46, 0),
  barrier(3, 46, 0),
  barrier(9, 44, -0.5),
  barrier(9, -44, 0.5),
  barrier(3, -46, 0),
  barrier(-3, -46, 0),
  barrier(-9, -44, -0.5),
  // an oil-drum field in the south-east
  ...[
    [20, -48],
    [21.5, -45.4],
    [18.5, -44.6],
    [20.6, -42.6],
    [17.4, -47.8],
    [22.8, -48.6],
    [19.2, -40.8],
    [22.4, -41.6],
  ].map(([x, z]) => drum(x!, z!)),
];

export const SCRAPYARD_COVER: readonly SetPieceSpec[] = COVER;

// --------------------------------------------------------------------------------------------------------------------
// Ramps: a table in the middle (drive up, over the top and down: a perch to watch the yard from) and two kickers that send a car the
// opposite ways along the north-south lane. Their direction is the ring's tangent at their place: clockwise seen from above.
// The table's lip (where its flat top starts) is at the road-frame point `lateral` = the ring radius = the middle of the yard, so the
// run-up ends and the top starts there: the table runs from 12 m before the middle to 22 m past it, along the ring's tangent at its
// distance (west to east: its approach is the open lane along z = 0).
const tableAt = scrapyardAt(0, 0);
const kickerEast = scrapyardAt(28, 10);
const kickerWest = scrapyardAt(-28, -10);
const RAMPS: RampSpec[] = [
  {
    distance: 0,
    lateral: tableAt.lateral,
    width: 12,
    length: 12,
    height: 1.6,
    kind: "table",
    top: 10,
  },
  { ...kickerEast, width: 8, length: 10, height: 1.4, kind: "kicker" },
  { ...kickerWest, width: 8, length: 10, height: 1.4, kind: "kicker" },
];

// Item boxes: two rows of three across the ring's radius, singles by the cover. Repair kits in the four corners' pockets.
const ROW_NE = scrapyardAt(21.2, 21.2); // 45 degrees, radius 30
const ROW_SW = scrapyardAt(-21.2, -21.2);
const ITEM_ROWS: ItemRow[] = [
  { distance: ROW_NE.distance, lateral: ROW_NE.lateral, count: 3, spacing: 5 },
  { distance: ROW_SW.distance, lateral: ROW_SW.lateral, count: 3, spacing: 5 },
];
const PICKUPS: TrackPlacement[] = [
  [-42, 28],
  [42, -28],
  [40, 42],
  [-40, -42],
  [-44, -8],
  [44, 8],
  [0, 56],
  [0, -56],
].map(([x, z]) => scrapyardAt(x!, z!));
const REPAIR_KITS: TrackPlacement[] = [
  [-68, 68],
  [68, 68],
  [68, -68],
  [-68, -68],
].map(([x, z]) => scrapyardAt(x!, z!));

// The crane drops its container across the north-south lane (x = 0), between the barrier lines and the table.
const CRANE_N = scrapyardAt(0, 30);
const CRANE_S = scrapyardAt(0, -30);
const EVENTS: WorldEventSpec[] = [
  {
    id: "crane-yard",
    kind: "crane",
    slots: [CRANE_N, CRANE_S],
    schedule: { periodS: 28, offsetS: 12, jitterS: 2 },
    warnS: 3,
    lethal: true,
    crossings: [CRANE_N.distance, CRANE_S.distance],
  },
];

export const SCRAPYARD: MapDefinition = {
  ...TEST_OVAL,
  id: "scrapyard",
  name: "Scrapyard",
  blurb:
    "A walled breaker's yard: stacked wrecks, containers and a swinging crane. No laps: last car standing, or the most KOs.",
  difficulty: "medium",
  defaultLaps: 1,
  halfWidth: HALF_WIDTH,
  controlPoints,
  spawn: { distance: RING_LENGTH - 5, lateral: 0 },
  arena: SCRAPYARD_SPEC,
  dummies: [],
  pickups: PICKUPS,
  itemRows: ITEM_ROWS,
  boostPads: [],
  repairKits: REPAIR_KITS,
  ramps: RAMPS,
  events: EVENTS,
  barriers: false,
  boundary: {
    distance: 3,
    areas: [{ minX: -SCRAPYARD_HALF, maxX: SCRAPYARD_HALF, minZ: -SCRAPYARD_HALF, maxZ: SCRAPYARD_HALF }],
  },
  terrain: {
    ...TEST_OVAL.terrain,
    size: 420,
    resolution: 2,
    paved: [{ minX: -SCRAPYARD_HALF, maxX: SCRAPYARD_HALF, minZ: -SCRAPYARD_HALF, maxZ: SCRAPYARD_HALF }],
  },
  scenery: [],
  setPieces: [...WALL, ...COVER],
};
