// Stockholm: central Stockholm at 0.55 scale, traced from OpenStreetMap (© OpenStreetMap contributors, ODbL; the data
// is generated into ./stockholmData.ts by scripts/stockholm-osm.mjs). Real coastlines, real building footprints, real
// street lines; the important buildings are hand-modelled landmarks (src/scenery/Landmarks.ts).
//
// Route (clockwise overall; the waypoints are real street centrelines, see STOCKHOLM_ROUTE):
//   - start on Hantverkargatan in front of Stadshuset (City Hall), west, then right up Serafimergränd and Kungsbro
//     strand along Klara sjö,
//   - right over Kungsbron (a hump over the canal and the rail yard) into Norrmalm, right down Vasagatan past Vasaplan
//     and Centralstationen, left along Klarabergsgatan past Klara kyrka,
//   - right down Drottninggatan, the long straight south to the water, over Riksbron and THROUGH Riksdagshuset
//     (Riksgatan, under the arch) and over Stallbron into Gamla Stan,
//   - left along Slottskajen under the Royal Palace's north front, right down Skeppsbron (the long curving quay), round
//     Slussplan, west along Munkbroleden and north up the west quay past Riddarhuset,
//   - over Vasabron back to Norrmalm at Rosenbad, west along Tegelbacken and over Stadshusbron to the start.
import { buildRoad, filletPolyline, halfWidthAt, nearestArc, roadLength, roadPoseAt } from "./roadDsl";
import type { RoadSpec } from "./roadDsl";
import {
  STOCKHOLM_FOOTPRINT_STYLES,
  STOCKHOLM_FOOTPRINTS,
  STOCKHOLM_HEIGHT_SCALE,
  STOCKHOLM_LAND,
  STOCKHOLM_LANDMARKS,
  STOCKHOLM_ROUTE,
} from "./stockholmData";
import type { ArcRange, BridgeSpec, CityFootprint, ItemRow, LandmarkSpec, MapDefinition, TrackPlacement } from "./types";

const N = STOCKHOLM_ROUTE.length;
/** Waypoint index by its place name (STOCKHOLM_ROUTE). */
function wp(name: string): number {
  const i = STOCKHOLM_ROUTE.findIndex((p) => p[2] === name);
  if (i < 0) throw new Error(`stockholm: no waypoint ${name}`);
  return i;
}

/** Corner fillet radius per waypoint (index = waypoint). Tight city corners at the junctions, wide sweeps along the
 *  quays. Waypoints not listed: 120 m (gentle kinks of the real street lines). A radius bigger than its legs allow is shrunk
 *  to fit (STOCKHOLM_FILLET_WARNINGS). Balance: the Lance needs long fast runs, so the quays and Munkbroleden sweep as wide as
 *  they fit, and five boost pads sit at the exits of the slow corners onto the long runs. */
const RADII: Record<number, number> = {
  [wp("Serafimergränd S")]: 28,
  [wp("Kungsbro strand")]: 60,
  [wp("Kungsbroplan")]: 50,
  [wp("Kungsbron (over Klara sjö)")]: 60,
  [wp("Kungsbron (over Klara sjö)") + 1]: 80,
  [wp("Vasagatan N")]: 28,
  [wp("Vasaplan")]: 250,
  [wp("Klarabergsgatan W")]: 28,
  [wp("Drottninggatan N")]: 28,
  [wp("Stallbron S (Mynttorget)")]: 28,
  [wp("Slottskajen NE")]: 28,
  [wp("Skeppsbron N")]: 60,
  [wp("Slussplan")]: 28,
  [wp("Slussplan") + 1]: 45,
  [wp("Munkbroleden")]: 300,
  [wp("Munkbron") - 3]: 30,
  [wp("Munkbron") - 2]: 80,
  [wp("Munkbron") - 1]: 100,
  [wp("Munkbron")]: 60,
  [wp("Riddarhustorget")]: 40,
  [wp("Riddarhuskajen")]: 40,
  [wp("Riddarhuskajen") + 1]: 30,
  [wp("Vasabron S")]: 30,
  [wp("Vasabron N (Rosenbad)")]: 60,
  [wp("Tegelbacken")]: 250,
  [wp("Stadshusbron E")]: 250,
  [wp("Hantverkargatan")]: 200,
};
for (let i = wp("Skeppsbron N") + 1; i < wp("Slussplan"); i++) RADII[i] = 400; // the Skeppsbron curve: one long fast sweeper along the quay
for (let i = wp("Munkbroleden") + 1; i < wp("Munkbron") - 3; i++) RADII[i] = 300; // Munkbroleden: fast along the water

/** Kinks under this (degrees) are OSM digitising noise along a straight street (Drottninggatan - Riksgatan zigzags by
 *  1-3 degrees): those points move onto the chord of their neighbours, so the street runs straight instead of making
 *  bots weave through tiny alternating fillets. */
const NOISE_KINK_DEG = 4;

function straightenNoise(pts: [number, number][]): [number, number][] {
  const out = pts.map((p) => [p[0], p[1]] as [number, number]);
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const a = out[(i - 1 + n) % n]!, b = out[i]!, c = out[(i + 1) % n]!;
    const t = Math.atan2(c[0] - b[0], c[1] - b[1]) - Math.atan2(b[0] - a[0], b[1] - a[1]);
    const deg = Math.abs((((t * 180) / Math.PI + 540) % 360) - 180);
    if (deg >= NOISE_KINK_DEG) continue;
    const dx = c[0] - a[0], dz = c[1] - a[1];
    const u = ((b[0] - a[0]) * dx + (b[1] - a[1]) * dz) / (dx * dx + dz * dz);
    out[i] = [a[0] + u * dx, a[1] + u * dz];
  }
  return out;
}

const FILLET = filletPolyline(
  straightenNoise(STOCKHOLM_ROUTE.map(([x, z]) => [x, z] as [number, number])),
  STOCKHOLM_ROUTE.map((_, i) => RADII[i] ?? 120),
);
const SEGMENTS = FILLET.segments;
const LENGTH = roadLength(SEGMENTS);

/** Base spec (no start line yet) for nearestArc. */
const BASE: RoadSpec = { x: FILLET.x, z: FILLET.z, heading: FILLET.heading, segments: SEGMENTS };
/** DSL arc length of the point on the road nearest world (x, z). */
const arcAt = (x: number, z: number): number => nearestArc(BASE, x, z);
/** DSL arc length at fraction t along the leg from waypoint i to waypoint i + 1. */
function arcOnLeg(i: number, t: number): number {
  const a = STOCKHOLM_ROUTE[i]!;
  const b = STOCKHOLM_ROUTE[(i + 1) % N]!;
  return arcAt(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
}
/** DSL arc length `m` metres of road past waypoint `name` (negative: before it). */
function arcAfter(name: string, m: number): number {
  const p = STOCKHOLM_ROUTE[wp(name)]!;
  return (((arcAt(p[0], p[1]) + m) % LENGTH) + LENGTH) % LENGTH;
}

/** Start line: 30 m west of Stadshusbron on Hantverkargatan, Stadshuset on the left (the grid stands on the bridge). */
const START_S = arcAfter("Stadshusbron W (Stadshuset)", 30);
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });
const row = (s: number, count: number, spacing?: number): ItemRow => ({ distance: lap(s), count, spacing });
const span = (s0: number, s1: number): ArcRange => ({ from: lap(s0), to: lap(s1) });

// ------------------------------------------------------------------ water crossings (bridges)

function inLand(x: number, z: number): boolean {
  for (const { ring } of STOCKHOLM_LAND) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i]!;
      const [xj, zj] = ring[j]!;
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}

/** Arc ranges where the route crosses water (sampled along the waypoint legs), padded onto the quays. */
function waterCrossings(pad: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < N; i++) {
    const a = STOCKHOLM_ROUTE[i]!;
    const b = STOCKHOLM_ROUTE[(i + 1) % N]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let run: number | null = null;
    const steps = Math.ceil(len);
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const wet = !inLand(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
      if (wet && run === null) run = t;
      if ((!wet || k === steps) && run !== null) {
        const s0 = arcOnLeg(i, run) - pad;
        const s1 = arcOnLeg(i, t) + pad;
        const prev = out[out.length - 1];
        if (prev && s0 <= prev[1] + 2) prev[1] = Math.max(prev[1], s1);
        else out.push([s0, s1]);
        run = null;
      }
    }
  }
  return out;
}
const CROSSINGS = waterCrossings(7);

// ------------------------------------------------------------------ road

/** Half-widths (default 7.5 m): wide Vasagatan, Skeppsbron and Tegelbacken, narrow Serafimergränd, Drottninggatan and the
 *  Riksgatan bridges through Riksdagshuset. */
const WIDTHS = [
  { from: arcAfter("Serafimergränd S", 45), to: arcAfter("Serafimergränd", 50), ramp: 9, halfWidth: 6 }, // the corner exit stays wide: room past a barrier dropped there
  { from: arcAfter("Vasagatan N", 25), to: arcAfter("Vasaplan", 60), ramp: 9, halfWidth: 9 },
  { from: arcAfter("Drottninggatan N", 25), to: arcAfter("Stallbron S (Mynttorget)", -5), ramp: 9, halfWidth: 6.5 },
  { from: arcAfter("Skeppsbron N", 20), to: arcAfter("Slussplan", 30), ramp: 9, halfWidth: 9 }, // wide through the Slussplan corner (the open square): no taper inside it
  { from: arcAfter("Riddarhustorget", 10), to: arcAfter("Riddarhuskajen", 50), ramp: 9, halfWidth: 6 },
  { from: arcAfter("Vasabron N (Rosenbad)", 25), to: arcAfter("Stadshusbron E", -20), ramp: 9, halfWidth: 9 },
].sort((a, b) => a.from - b.from);

/** Bridges hump a little over the water (0.6 m, long ones 1.2 m). Kungsbron gets no extra hump over the rail yard: a
 *  crest at 160 km/h before the Kungsbron E corner unloads the light cars into a snap. */
function elevation(): [number, number][] {
  const keys: [number, number][] = [];
  for (const [s0, s1] of CROSSINGS) {
    const mid = (s0 + s1) / 2;
    const long = s1 - s0 > 45;
    // gentle: the corners at the bridge ends sit on these ramps (a crest unloads a car mid-corner)
    keys.push([s0 - 35, 0], [mid, long ? 1.2 : 0.6], [s1 + 35, 0]);
  }
  keys.sort((a, b) => a[0] - b[0]);
  // merge keys closer than 15 m (keep the higher)
  const out: [number, number][] = [];
  for (const k of keys) {
    const p = out[out.length - 1];
    if (p && k[0] - p[0] < 15) p[1] = Math.max(p[1], k[1]);
    else out.push([k[0], k[1]]);
  }
  return out;
}

export const STOCKHOLM_ROAD_SPEC: RoadSpec = {
  x: FILLET.x,
  z: FILLET.z,
  heading: FILLET.heading,
  segments: SEGMENTS,
  startAt: START_S,
  elevation: elevation(),
  halfWidth: 7.5,
  widths: WIDTHS,
};

export { LANDMARKS as STOCKHOLM_LANDMARK_SPECS };

// lineMargin: the city corners run straight onto the bridges, so the racing line keeps a metre more from the parapets
const BRIDGES: BridgeSpec[] = CROSSINGS.map(([s0, s1]) => ({ ...span(s0, s1), flare: 1.5, lineMargin: 1 }));

// ------------------------------------------------------------------ city

const FOOTPRINTS: CityFootprint[] = [];
for (let i = 0; i < STOCKHOLM_FOOTPRINTS.length; i += 7) {
  const f = STOCKHOLM_FOOTPRINTS;
  FOOTPRINTS.push({
    x: f[i]!,
    z: f[i + 1]!,
    halfWidth: f[i + 2]!,
    halfDepth: f[i + 3]!,
    heading: f[i + 4]!,
    height: f[i + 5]!,
    style: STOCKHOLM_FOOTPRINT_STYLES[f[i + 6]!]!,
  });
}

/** Clearance from the road edge to a landmark's footprint, metres (the city sidewalk). */
const LANDMARK_CLEARANCE = 3;

/** The real footprints are fitted for real street widths; the game road is wider at 0.55 scale, so a face that comes
 *  closer to the road than LANDMARK_CLEARANCE is pulled back (its extent shrinks, the centre moves away), at most 35% per
 *  axis. Riksdagshuset keeps its fit: the road runs through its passage. */
function clearOfRoad(l: LandmarkSpec): LandmarkSpec {
  if (l.passage) return l;
  const samples: [number, number, number][] = [];
  for (let s = 0; s < LENGTH; s += 2) {
    const p = roadPoseAt(STOCKHOLM_ROAD_SPEC, s);
    if (Math.hypot(p.x - l.x, p.z - l.z) < Math.hypot(l.halfWidth, l.halfDepth) + 30)
      samples.push([p.x, p.z, halfWidthAt(STOCKHOLM_ROAD_SPEC.halfWidth!, STOCKHOLM_ROAD_SPEC.widths!, s, LENGTH)]);
  }
  const out = { ...l };
  const c = Math.cos(l.heading);
  const sn = Math.sin(l.heading);
  // faces: [u0, u1, v0, v1] in the local frame (u across = (cos h, -sin h), v along = (sin h, cos h))
  const f = [-l.halfWidth, l.halfWidth, -l.halfDepth, l.halfDepth];
  const minU = l.halfWidth * 1.3; // full width >= 65%
  const minV = l.halfDepth * 1.3;
  for (let iter = 0; iter < 80; iter++) {
    let moved = false;
    for (const [x, z, hw] of samples) {
      const du = (x - l.x) * c - (z - l.z) * sn;
      const dv = (x - l.x) * sn + (z - l.z) * c;
      const ou = Math.max(f[0]! - du, du - f[1]!, 0);
      const ov = Math.max(f[2]! - dv, dv - f[3]!, 0);
      if (Math.hypot(ou, ov) >= hw + LANDMARK_CLEARANCE) continue;
      // a road point beside the box across it pulls that u face, beside it along it a v face
      const k = ou >= ov ? (du < 0 ? 0 : 1) : dv < 0 ? 2 : 3;
      const next = [...f];
      next[k]! += k % 2 === 0 ? 0.5 : -0.5;
      if (next[1]! - next[0]! < minU || next[3]! - next[2]! < minV) continue;
      f.splice(0, 4, ...next);
      moved = true;
    }
    if (!moved) break;
  }
  const cu = (f[0]! + f[1]!) / 2;
  const cv = (f[2]! + f[3]!) / 2;
  out.x = Math.round((l.x + cu * c + cv * sn) * 100) / 100;
  out.z = Math.round((l.z - cu * sn + cv * c) * 100) / 100;
  out.halfWidth = Math.round(((f[1]! - f[0]!) / 2) * 100) / 100;
  out.halfDepth = Math.round(((f[3]! - f[2]!) / 2) * 100) / 100;
  return out;
}

const LANDMARKS: LandmarkSpec[] = STOCKHOLM_LANDMARKS.map((l) => clearOfRoad({ ...l, heightScale: STOCKHOLM_HEIGHT_SCALE }));

export const STOCKHOLM: MapDefinition = {
  id: "stockholm",
  name: "Stockholm",
  blurb:
    "From Stadshuset to Vasaplan, down Drottninggatan, through the Riksdag and round Gamla Stan's quays under the Royal Palace, then back over Vasabron. Real streets at 0.55 scale.",
  credit: "Map data © OpenStreetMap contributors",
  difficulty: "medium",
  defaultLaps: 3,
  halfWidth: 7.5,
  controlPoints: buildRoad(STOCKHOLM_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(arcAfter("Munkbroleden", 100), 4.5), at(arcAfter("Skeppsbron N", 150), 5), at(arcAfter("Tegelbacken", 20), 4.5)],
  pickups: [at(arcAfter("Slussplan", 15), 0)],
  // seven rows, ~300-400 m apart
  itemRows: [
    row(arcAfter("Kungsbro strand", 30), 3, 3),
    row(arcAfter("Vasagatan N", 70), 4),
    row(arcAfter("Drottninggatan N", 130), 3, 3),
    row(arcAfter("Slottskajen", 25), 4),
    row(arcAfter("Skeppsbron N", 260), 5),
    row(arcAfter("Munkbroleden", 70), 4),
    row(arcAfter("Vasabron N (Rosenbad)", 30), 4),
  ],
  boostPads: [at(arcAfter("Vasagatan N", 30)), at(arcAfter("Drottninggatan N", 40)), at(arcAfter("Skeppsbron N", 45)), at(arcAfter("Munkbroleden", 20)), at(arcAfter("Tegelbacken", 10))],
  repairKits: [at(arcAfter("Klarabergsgatan W", 30), 3), at(arcAfter("Munkbroleden", 160), -3)],
  barriers: [],
  bridges: BRIDGES,
  boundary: { distance: 5, wallWater: true },
  city: {
    grid: { originX: 0, originZ: 0, angle: 0, cell: 130 },
    sidewalk: 3,
    districts: [],
    footprints: FOOTPRINTS,
    landmarks: LANDMARKS,
    palette: "stockholm",
    reach: 110,
    streetStubs: false,
  },
  theme: {
    // a clear Nordic summer afternoon: high sun from the south-west, cool clean air
    sunDirection: [-0.55, -0.4, -0.73],
    sunColor: [1.0, 0.86, 0.66],
    sunIntensity: 2.2,
    skyZenith: [0.34, 0.52, 0.82],
    skyHorizon: [0.7, 0.8, 0.92],
    haze: [0.8, 0.84, 0.9],
    fogDensity: 0.0011,
    fillIntensity: 0.6,
    saturation: 1.08,
    contrast: 1.1,
    envIntensityScale: 1.2,
    envFile: "/assets/env/kloofendal_48d_partly_cloudy_puresky_2k.hdr",
  },
  terrain: {
    size: 1000,
    resolution: 501,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    waterLevel: -1.6,
    land: { polygons: STOCKHOLM_LAND.map((l) => l.ring), bedDepth: 4 },
    surface: "city",
  },
  scenery: [],
};

/** Lap distance of each named waypoint (docs, probes). */
export const STOCKHOLM_PLACES: Record<string, number> = Object.fromEntries(
  STOCKHOLM_ROUTE.filter((p) => p[2]).map((p) => [p[2], lap(arcAt(p[0], p[1]))]),
);
/** Fillet warnings (radii shrunk to fit their legs). Expected for the quay sweepers and the old-town corners, which ask for
 *  "as wide as fits" on purpose: the wide sweeps give the fast classes room to use their top speed (balance: clean laps). */
export const STOCKHOLM_FILLET_WARNINGS: readonly string[] = FILLET.warnings;
