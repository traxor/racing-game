// The Long Haul's route (plan v31 section 13): a ~15 km counter-clockwise road trip from a harbour town up through forest
// and a mountain pass and back down a valley to the sea. Pure data and maths: the waypoints (x, z, fillet radius, road
// height) are rounded with `filletPolyline` into straights and arcs, the DSL elevation keys sit at the waypoints, and every
// map feature is placed relative to a named waypoint (`arcAfter`), so retuning the route moves the features with it.
//
// World frame (x east, z north), driven counter-clockwise: east along the south coast (the sea on the right), north up the
// east side (forest climb), west along the north side (the summit), south down the west side (descent and valley).
import { buildRoad, filletPolyline, nearestArc, roadLength, roadPoseAt } from "./roadDsl";
import type { RoadSpec } from "./roadDsl";

/** [name, x, z, fillet radius, road height]. Road heights are metres above the sea (the sea is at 0). */
type Waypoint = [string, number, number, number, number];

export const LONG_HAUL_WAYPOINTS: Waypoint[] = [
  // ---- Coast (the harbour town, then sea cliffs)
  ["harbourW", -2140, -1520, 90, 24],
  ["harbourE", -1230, -1710, 200, 16],
  ["bay", -590, -1800, 320, 9],
  ["lowRoad", 70, -1870, 420, 8],
  ["headland", 740, -1790, 260, 10],
  ["cliffs", 1290, -1950, 220, 16],
  ["coastEnd", 1780, -1710, 180, 28],
  // ---- Forest climb (switchbacks up the east side, rain from minute 2, a mountain railway crossing)
  ["forestIn", 2050, -1330, 130, 46],
  ["sw1", 1680, -935, 75, 76],
  ["sw2", 2120, -590, 75, 108],
  ["sw3", 1650, -195, 75, 142],
  ["sw4", 2110, 205, 75, 176],
  ["sw5", 1710, 615, 100, 208],
  ["forestOut", 2050, 1030, 130, 238],
  // ---- Summit (the pass: snow line, ice, a rock tunnel, rockfall under the cliffs, the gorge jump)
  ["passIn", 1710, 1440, 180, 262],
  ["pass", 1000, 1710, 220, 290],
  ["iceLeg", 320, 1620, 240, 292],
  ["tunnelLeg", -375, 1730, 280, 292],
  ["gorgeW", -1120, 1680, 300, 290],
  ["gorgeE", -1700, 1520, 240, 280],
  // ---- Descent and valley (switchbacks, vineyards, the dam, back to the harbour)
  ["descent", -1960, 1060, 140, 256],
  ["dsw1", -1620, 535, 100, 211],
  ["dsw2", -2040, 100, 100, 166],
  ["dsw3", -1640, -320, 100, 124],
  ["valley", -2000, -730, 160, 90],
  ["dam", -1710, -1120, 200, 56],
  ["approach", -1940, -1370, 150, 30],
];

/** Heading the road travels at each waypoint is whatever the fillet gives; the lap starts this far past `harbourW`. */
export const LONG_HAUL_START_OFFSET = 360;

const POINTS = LONG_HAUL_WAYPOINTS.map(([, x, z]) => [x, z] as [number, number]);
const FILLET = filletPolyline(
  POINTS,
  LONG_HAUL_WAYPOINTS.map((w) => w[3]),
);
const SEGMENTS = FILLET.segments;
/** The lap length of the DSL path, metres (the spline is a hair longer). */
export const LONG_HAUL_DSL_LENGTH = roadLength(SEGMENTS);

const BASE: RoadSpec = { x: FILLET.x, z: FILLET.z, heading: FILLET.heading, segments: SEGMENTS };
const arcAt = (x: number, z: number): number => nearestArc(BASE, x, z);
const L = LONG_HAUL_DSL_LENGTH;
const wrap = (s: number): number => ((s % L) + L) % L;
const wpIndex = (name: string): number => {
  const i = LONG_HAUL_WAYPOINTS.findIndex((w) => w[0] === name);
  if (i < 0) throw new Error(`longHaul: no waypoint ${name}`);
  return i;
};
/** DSL arc length of waypoint `name`'s nearest road point, plus `m` metres of road (negative: before it). */
export function arcAfter(name: string, m = 0): number {
  const w = LONG_HAUL_WAYPOINTS[wpIndex(name)]!;
  return wrap(arcAt(w[1], w[2]) + m);
}

/** Start line: `LONG_HAUL_START_OFFSET` m past the harbour corner, on its long straight (the grid stands behind it). */
export const LONG_HAUL_START_S = arcAfter("harbourW", LONG_HAUL_START_OFFSET);
/** Lap distance (metres from the start line) of a DSL arc length. */
export const lapOf = (s: number): number => (((s - LONG_HAUL_START_S) % L) + L) % L;
/** Lap distance of waypoint `name` plus `m` metres. */
export const lapAfter = (name: string, m = 0): number => lapOf(arcAfter(name, m));

/** Extra elevation keys that shape the road between waypoints: [waypoint, metres past it, road height]. Gentle shelves for the
 *  features that need a flat road (the ice leg, the tunnel, the gorge run-up) and the level crossing. */
const EXTRA_KEYS: [string, number, number][] = [];

function elevationKeys(): [number, number][] {
  const keys: [number, number][] = [];
  for (const [name, , , , y] of LONG_HAUL_WAYPOINTS) keys.push([arcAfter(name), y]);
  for (const [name, m, y] of EXTRA_KEYS) keys.push([arcAfter(name, m), y]);
  keys.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const k of keys) {
    const p = out[out.length - 1];
    if (p && k[0] - p[0] < 25)
      p[1] = (p[1] + k[1]) / 2; // keys closer than 25 m merge
    else out.push([k[0], k[1]]);
  }
  return out;
}

export const LONG_HAUL_ROAD_SPEC: RoadSpec = {
  x: FILLET.x,
  z: FILLET.z,
  heading: FILLET.heading,
  segments: SEGMENTS,
  startAt: LONG_HAUL_START_S,
  elevation: elevationKeys(),
  halfWidth: 7,
};

export const LONG_HAUL_CONTROL_POINTS = buildRoad(LONG_HAUL_ROAD_SPEC);
export const LONG_HAUL_FILLET_WARNINGS = FILLET.warnings;

/** World (x, z) of the road at lap distance `lap`, `left` metres to its left (negative: right). A DSL pose, so exact on straights. */
export function roadPointAt(lap: number, left = 0): { x: number; z: number; heading: number } {
  const p = roadPoseAt(LONG_HAUL_ROAD_SPEC, wrap(LONG_HAUL_START_S + lap));
  return { x: p.x - Math.cos(p.heading) * left, z: p.z + Math.sin(p.heading) * left, heading: p.heading };
}
