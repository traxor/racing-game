// Thames Reach: central London at 0.85 scale, traced from OpenStreetMap (© OpenStreetMap contributors, ODbL; the data is
// generated into ./thamesReachData.ts by `node scripts/city-osm.mjs london build`, config scripts/cities/london.mjs).
// Real streets, real building footprints, the real river; four strip cuts shorten the lap (docs/PLAN-v31-maps.md,
// "Scale: cut the city, don't shrink it"); the famous buildings are hand-modelled landmarks.
//
// Route (clockwise): the Victoria Embankment east from Westminster Bridge past Cleopatra's Needle and under Waterloo
// Bridge, the Blackfriars Underpass and the Upper Thames Street tunnel, Lower Thames Street past the Monument to the
// Tower, over Tower Bridge, west along Tooley Street under the brick viaducts with the Shard overhead, Southwark Street
// and Stamford Street past Tate Modern to Waterloo, Westminster Bridge Road past County Hall and the London Eye, over
// Westminster Bridge, round Parliament Square, up Whitehall to Trafalgar Square and back down Northumberland Avenue.
//
// A menu map (maps/index.ts MAPS) with rain (WP5), the Tower Bridge bascule and its half-raised jump (WP1 / WP2) and the
// A / B branches (WP4b); THAMES_BRANCHES is generated here.
import { buildRoad, filletPolyline, halfWidthAt, nearestArc, roadLength, roadPoseAt } from "./roadDsl";
import type { RoadSpec } from "./roadDsl";
import {
  THAMES_BRIDGES,
  THAMES_FOOTPRINTS,
  THAMES_FOOTPRINT_STYLES,
  THAMES_HALF,
  THAMES_HEIGHT_SCALE,
  THAMES_LAND,
  THAMES_LANDMARKS,
  THAMES_ROUTE,
  THAMES_TUNNELS,
} from "./thamesReachData";
import type {
  ArcRange,
  BridgeSpec,
  CityFootprint,
  CoursePhaseSpec,
  ItemRow,
  LandmarkSpec,
  MapDefinition,
  RampSpec,
  RouteBranchSpec,
  TrackPlacement,
  WorldEventSpec,
} from "./types";

const N = THAMES_ROUTE.length;
function wp(name: string): number {
  const i = THAMES_ROUTE.findIndex((p) => p[2] === name);
  if (i < 0) throw new Error(`thamesReach: no waypoint ${name}`);
  return i;
}

/** Kinks under this (degrees) are OSM digitising noise along a straight street: moved onto the chord of their neighbours. */
const NOISE_KINK_DEG = 4;
function straightenNoise(pts: [number, number][]): [number, number][] {
  const out = pts.map((p) => [p[0], p[1]] as [number, number]);
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const a = out[(i - 1 + n) % n]!,
      b = out[i]!,
      c = out[(i + 1) % n]!;
    const t = Math.atan2(c[0] - b[0], c[1] - b[1]) - Math.atan2(b[0] - a[0], b[1] - a[1]);
    const deg = Math.abs((((t * 180) / Math.PI + 540) % 360) - 180);
    if (deg >= NOISE_KINK_DEG) continue;
    const dx = c[0] - a[0],
      dz = c[1] - a[1];
    const u = ((b[0] - a[0]) * dx + (b[1] - a[1]) * dz) / (dx * dx + dz * dz);
    out[i] = [a[0] + u * dx, a[1] + u * dz];
  }
  return out;
}

/** Douglas-Peucker on an open polyline: drops points within `tol` metres of the chord (digitising jitter, 1-2 m jogs). */
function simplify(pts: [number, number][], tol: number): [number, number][] {
  if (pts.length < 3) return pts;
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len = Math.hypot(dx, dz) || 1;
  let worst = 0;
  let at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((pts[i]![0] - a[0]) * dz - (pts[i]![1] - a[1]) * dx) / len;
    if (d > worst) {
      worst = d;
      at = i;
    }
  }
  if (worst <= tol) return [a, b];
  const left = simplify(pts.slice(0, at + 1), tol);
  return [...left.slice(0, -1), ...simplify(pts.slice(at), tol)];
}

/** Simplified between the named waypoints (they stay exactly where the generator put them: landmarks are fitted to them). */
function simplifyRoute(tol: number): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (let i = 1; i <= THAMES_ROUTE.length; i++) {
    const end = i === THAMES_ROUTE.length;
    if (!end && !THAMES_ROUTE[i]![2]) continue;
    const part = THAMES_ROUTE.slice(from, Math.min(i + 1, THAMES_ROUTE.length)).map(
      ([x, z]) => [x, z] as [number, number],
    );
    const s = simplify(part, tol);
    out.push(...(from === 0 ? s : s.slice(1)));
    from = i;
  }
  return out;
}

/** The least corner radius at the centreline, metres (unit: thames reach). Corners that would need less are smoothed away. */
export const THAMES_MIN_RADIUS = 26;
/** Waypoints whose position the landmarks and the start are fitted to: never moved by the corner repair. */
const PROTECTED = ["start", "towerBridge", "tbRoad", "tbApproach"];

/** Corners (route points, "x,z" as generated) whose fillet radius is set by hand: the bend after Tower Bridge is a 100 degree turn at the
 *  end of a 300 m straight, which the light classes could not take at the 26 m minimum without running wide (the bot rejoin). */
const RADIUS_OVERRIDES = new Map<string, number>([
  ["1034.28,-261.8", 46],
  ["1206.24,467.9", 80],
  ["1272.46,412.92", 60],
]);

/** Corner fillet radius from the turn angle at each point: gentle kinks of the street line sweep wide, junction corners are
 *  tight (a radius bigger than its legs allow is shrunk to fit: THAMES_FILLET_WARNINGS). */
function radiusAt(pts: readonly (readonly [number, number])[], i: number): number {
  const m = pts.length;
  const fixed = RADIUS_OVERRIDES.get(`${pts[i]![0]},${pts[i]![1]}`);
  if (fixed !== undefined) return fixed;
  const a = pts[(i - 1 + m) % m]!,
    b = pts[i]!,
    c = pts[(i + 1) % m]!;
  const t = Math.atan2(c[0] - b[0], c[1] - b[1]) - Math.atan2(b[0] - a[0], b[1] - a[1]);
  const deg = Math.abs((((t * 180) / Math.PI + 540) % 360) - 180);
  return deg < 12 ? 220 : deg < 30 ? 90 : deg < 60 ? 45 : 26;
}

/** Fillets the polyline; while a corner is squeezed under THAMES_MIN_RADIUS by short legs (OSM junction zigzags, the
 *  collapsed strip cuts) a point of it is dropped (the corner itself, else its neighbour on the shorter leg). */
function repairCorners(start: [number, number][]): {
  pts: [number, number][];
  fillet: ReturnType<typeof filletPolyline>;
} {
  const keep = new Set(PROTECTED.map((n) => wp(n)).map((i) => `${THAMES_ROUTE[i]![0]},${THAMES_ROUTE[i]![1]}`));
  const locked = (q: readonly [number, number]): boolean => keep.has(`${q[0]},${q[1]}`);
  const pts = start.map((q) => [q[0], q[1]] as [number, number]);
  for (let iter = 0; iter < 600; iter++) {
    const fillet = filletPolyline(
      pts,
      pts.map((_, i) => radiusAt(pts, i)),
    );
    let worst = -1;
    let worstR = Infinity;
    for (const w of fillet.warnings) {
      const m = /corner (\d+): radius ([\d.]+) shrunk to ([\d.]+)/.exec(w);
      if (!m) continue;
      const want = Number(m[2]);
      const got = Number(m[3]);
      if (want >= THAMES_MIN_RADIUS && got < THAMES_MIN_RADIUS && got < worstR) {
        worst = Number(m[1]);
        worstR = got;
      }
    }
    if (worst < 0) return { pts, fillet };
    const n = pts.length;
    const prevLeg = Math.hypot(
      pts[worst]![0] - pts[(worst - 1 + n) % n]![0],
      pts[worst]![1] - pts[(worst - 1 + n) % n]![1],
    );
    const nextLeg = Math.hypot(pts[worst]![0] - pts[(worst + 1) % n]![0], pts[worst]![1] - pts[(worst + 1) % n]![1]);
    const order = [
      worst,
      prevLeg < nextLeg ? (worst - 1 + n) % n : (worst + 1) % n,
      prevLeg < nextLeg ? (worst + 1) % n : (worst - 1 + n) % n,
    ];
    const victim = order.find((i) => !locked(pts[i]!));
    if (victim === undefined) return { pts, fillet };
    pts.splice(victim, 1);
  }
  throw new Error("thamesReach: corner repair did not converge");
}

/** Route points dropped by hand (a jink of the street line that only adds a lateral swing to the racing line). */
const DROPPED = new Set(["1229.26,465.31", "1244.64,454.34"]);
const REPAIRED = repairCorners(straightenNoise(simplifyRoute(4).filter((p) => !DROPPED.has(`${p[0]},${p[1]}`))));
const PTS = REPAIRED.pts;
const FILLET = REPAIRED.fillet;
const SEGMENTS = FILLET.segments;
const LENGTH = roadLength(SEGMENTS);

const BASE: RoadSpec = { x: FILLET.x, z: FILLET.z, heading: FILLET.heading, segments: SEGMENTS };
const arcAt = (x: number, z: number): number => nearestArc(BASE, x, z);
function arcOnLeg(i: number, t: number): number {
  const a = THAMES_ROUTE[i]!;
  const b = THAMES_ROUTE[(i + 1) % N]!;
  return arcAt(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
}
/** DSL arc length `m` metres of road past waypoint `name` (negative: before it). */
function arcAfter(name: string, m: number): number {
  const p = THAMES_ROUTE[wp(name)]!;
  return (((arcAt(p[0], p[1]) + m) % LENGTH) + LENGTH) % LENGTH;
}

/** Start line: on the Embankment, 40 m past the first waypoint (Westminster Bridge and the Elizabeth Tower behind). */
const START_S = arcAfter("start", 40);
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });
const row = (s: number, count: number, spacing?: number): ItemRow => ({ distance: lap(s), count, spacing });
const span = (s0: number, s1: number): ArcRange => ({ from: lap(s0), to: lap(s1) });

// ------------------------------------------------------------------ water crossings (bridges)

function inLand(x: number, z: number): boolean {
  for (const { ring } of THAMES_LAND) {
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

/** Arc ranges where the route crosses water (sampled along the legs), padded onto the quays. */
function waterCrossings(pad: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < N; i++) {
    const a = THAMES_ROUTE[i]!;
    const b = THAMES_ROUTE[(i + 1) % N]!;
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

/** Half-widths (default 7.5 m): the wide Embankment and Whitehall, the bridges, narrower side streets. */
const WIDTHS = [
  { from: 20, to: arcAfter("temple", 60), ramp: 18, halfWidth: 9.5 }, // Victoria Embankment (after the DSL arc 0 seam)
  { from: arcAfter("lts2", 0), to: arcAfter("tbApproach", 50), ramp: 9, halfWidth: 9 }, // Lower Thames Street, wide through the Tower Hill sweep
  { from: arcAfter("wmBridgeE", -20), to: arcAfter("psq1", -20), ramp: 9, halfWidth: 9 }, // Westminster Bridge
  { from: arcAfter("whitehall1", 0), to: arcAfter("whitehall3", 0), ramp: 9, halfWidth: 8.5 }, // Whitehall
].sort((a, b) => a.from - b.from);

/** Bridges hump a little over the water (0.6 m, long ones 1.2 m), as on Stockholm's. */
function elevation(): [number, number][] {
  const keys: [number, number][] = [];
  // Tower Bridge's deck stays level (as in life): the mandatory jump takes off on the flat, not up a hump
  const tbAt = arcAfter("towerBridge", 0);
  for (const [s0, s1] of CROSSINGS) {
    if (tbAt >= s0 && tbAt <= s1) continue;
    const mid = (s0 + s1) / 2;
    const long = s1 - s0 > 45;
    keys.push([s0 - 35, 0], [mid, long ? 1.2 : 0.6], [s1 + 35, 0]);
  }
  keys.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const k of keys) {
    const p = out[out.length - 1];
    if (p && k[0] - p[0] < 15) p[1] = Math.max(p[1], k[1]);
    else out.push([k[0], k[1]]);
  }
  return out;
}

export const THAMES_ROAD_SPEC: RoadSpec = {
  x: FILLET.x,
  z: FILLET.z,
  heading: FILLET.heading,
  segments: SEGMENTS,
  startAt: START_S,
  elevation: elevation(),
  halfWidth: 7.5,
  widths: WIDTHS,
};

const BRIDGES: BridgeSpec[] = CROSSINGS.map(([s0, s1]) => ({ ...span(s0, s1), flare: 1.5, lineMargin: 1 }));
/** The named bridge ranges of the data (Tower Bridge for the bascule event, Westminster Bridge), as lap arcs. */
export const THAMES_BRIDGE_ARCS = THAMES_BRIDGES.map(([x0, z0, x1, z1, name]) => ({
  name,
  from: lap(arcAt(x0, z0)),
  to: lap(arcAt(x1, z1)),
}));

// ------------------------------------------------------------------ Tower Bridge (bascule), branches, tide

/** Tower Bridge's bascule: the leaves cover a 26 m gap in the middle of the bridge, behind a kicker lip (a mandatory jump while the
 *  leaves are not raised all the way). Lap distances; the span is the middle of the named bridge's range. */
const TB_ARC = THAMES_BRIDGE_ARCS.find((b) => b.name === "Tower Bridge")!;
const TB_GAP = 26;
// the towers stand at the middle of the water crossing that holds the named bridge's far end (the OSM way ends on the south bank)
const TB_CROSS = BRIDGES.find((b) => b.from <= TB_ARC.to && b.to >= TB_ARC.to)!;
const TB_LIP = Math.round((TB_CROSS.from + TB_CROSS.to) / 2 - TB_GAP / 2);
const TB_RAMPS: RampSpec[] = [
  { distance: TB_LIP, lateral: 0, width: 13, length: 10, height: 1.6, kind: "kicker", whileJump: true },
];
const TB_EVENTS: WorldEventSpec[] = [
  {
    id: "tower-bridge",
    kind: "bascule",
    arc: { from: TB_LIP, to: TB_LIP + TB_GAP },
    leafM: 12,
    widthM: 15,
    opens: "half", // Tower Bridge never closes in a race: down <-> half raised (the mandatory jump)
    jump: "tb-jump",
    schedule: { periodS: 50, offsetS: 18, jitterS: 2 },
    warnS: 5,
    lethal: false,
    crossings: [TB_LIP + TB_GAP / 2],
  },
];

// Branch B (Blackfriars B, hand-authored: the one-way OSM streets made a 90 degree T off the Embankment and a path that looped past its
// own merge): a smooth fork off the Embankment before the Blackfriars underpass, up a Queen Victoria Street line, past the south side of St Paul's
// Churchyard (the cathedral on its inside), down a Cannon Street line and a long wide merge into Upper
// Thames Street after the tunnel. A (the main road) is the underpass and the tunnel: fast and covered; B is wide and flowing, with more item
// boxes and a repair kit.
const B_FORK = lap(arcAt(-330, 466.5));
const B_MERGE = lap(arcAt(610, 402));
/** Interior control points of B in driving order (x, z): up the Queen Victoria Street line, along the south side of St Paul's
 *  Churchyard (Ludgate Hill / Cannon Street, 15 m from the cathedral's south wall) and down a Cannon Street line. */
export const THAMES_B_POINTS: readonly (readonly [number, number])[] = [
  [-210, 484],
  [-150, 528],
  [-85, 577],
  [-20, 622],
  [40, 648],
  [110, 656],
  [185, 654],
  [255, 646],
  [320, 622],
  [380, 586],
  [440, 540],
  [500, 484],
];
/** Main lap distance of the point `f` (0..1) of the way along branch B (the mapped distance). */
const bAt = (f: number): number => B_FORK + f * (B_MERGE - B_FORK);
/** B's rewards: four item rows (the second the widest) and two repair kits, the first by the cathedral. */
const B_ROWS: ItemRow[] = [0.2, 0.42, 0.62, 0.84].map((f, i) => ({
  distance: bAt(f),
  count: i === 1 ? 5 : 4,
  spacing: 3.2,
  branch: "B",
}));
const BRANCHES: RouteBranchSpec[] = [
  {
    id: "B",
    from: B_FORK,
    to: B_MERGE,
    halfWidth: 10,
    junction: 60,
    points: THAMES_B_POINTS.map(([x, z]) => ({ x, y: -0.26, z })), // the Embankment road level: a branch above the main road leaves a step in its overlap
  },
];

/** Course phases: the bridge raised all the way closes the road before it (a barrier across the whole width), and the Thames tide from lap 2 floods the lowest Embankment section (puddles across both lanes). */
const PHASES: CoursePhaseSpec[] = [
  {
    id: "tide",
    trigger: { kind: "lap", lap: 2 },
    changes: [
      {
        kind: "surface",
        from: lap(arcAfter("temple", -330)) - 60,
        to: lap(arcAfter("temple", -250)) + 60,
        surface: "puddle",
      },
    ],
  },
];

// ------------------------------------------------------------------ tunnel, rain

/** The Blackfriars Underpass / Upper Thames Street tunnel (the first covered stretch of the route; the 40 m stub after
 *  Queen Victoria Street stays open). A concrete-portal tunnel: the builder's own cap
 *  covers the arch over the flat city ground (a terrain mound over the road made a heightfield lump the bots hit). */
const TUN = THAMES_TUNNELS[0]!;
const TUN_FROM = arcAt(TUN[0], TUN[1]);
const TUN_TO = arcAt(TUN[2], TUN[3]);

/** Standing water: the Embankment gutters, under the Tooley Street viaducts and the low end of Westminster Bridge. */
const PUDDLES: ArcRange[] = [
  span(arcAfter("temple", -330), arcAfter("temple", -250)),
  span(arcAfter("tooley2", 40), arcAfter("tooley2", 110)),
  span(arcAfter("wmBridgeE", 20), arcAfter("wmBridgeE", 80)),
];

// ------------------------------------------------------------------ pickups

/** Item rows about every 420 m along the lap (not on a bridge), 3-5 boxes wide. */
function itemRows(): ItemRow[] {
  const out: ItemRow[] = [];
  for (let s = 260, k = 0; s < LENGTH - 200; s += 420, k++) {
    let a = START_S + s;
    // nudge off the water crossings
    for (const [s0, s1] of CROSSINGS) if (a > s0 - 40 && a < s1 + 40) a = s1 + 60;
    out.push(row(a, 3 + (k % 3), 3));
  }
  return out;
}
const ROWS = itemRows();

// ------------------------------------------------------------------ city

const ALL_FOOTPRINTS: CityFootprint[] = [];
for (let i = 0; i < THAMES_FOOTPRINTS.length; i += 7) {
  const f = THAMES_FOOTPRINTS;
  ALL_FOOTPRINTS.push({
    x: f[i]!,
    z: f[i + 1]!,
    halfWidth: f[i + 2]!,
    halfDepth: f[i + 3]!,
    heading: f[i + 4]!,
    height: f[i + 5]!,
    style: THAMES_FOOTPRINT_STYLES[f[i + 6]!]!,
  });
}

/** Points every `step` metres along a Catmull-Rom curve through `pts` (the first and last point stand in for the missing neighbours). */
function catmullSamples(pts: readonly (readonly [number, number])[], step: number): [number, number][] {
  const out: [number, number][] = [];
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!,
      p1 = pts[i]!,
      p2 = pts[i + 1]!,
      p3 = pts[Math.min(n - 1, i + 2)]!;
    const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const k = Math.max(1, Math.ceil(len / step));
    for (let j = 0; j < k; j++) {
      const t = j / k;
      const t2 = t * t,
        t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number): number =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
}

/** The Tooley Street railway viaduct: 60 m brick stretches on the south side of the street (towards -z), each kept clear of the road
 *  by its depth and the street half width, and skipped where the street bends in under it. */
const VIADUCT_HW = 30;
const VIADUCT_HD = 5.5;
const VIADUCTS: LandmarkSpec[] = (() => {
  const out: LandmarkSpec[] = [];
  for (let m = -150; m <= 330; m += 2 * VIADUCT_HW + 2) {
    const d = lap(arcAfter("tooley2", m));
    const q = roadPoseAt(THAMES_ROAD_SPEC, d);
    const half = halfWidthAt(THAMES_ROAD_SPEC.halfWidth ?? 7.5, THAMES_ROAD_SPEC.widths ?? [], d, LENGTH);
    const s = Math.sin(q.heading) > 0 ? 1 : -1; // the road's right-hand side points to -z when sin(heading) > 0
    const off = half + 4 + VIADUCT_HD;
    const x = q.x + s * Math.cos(q.heading) * off;
    const z = q.z - s * Math.sin(q.heading) * off;
    const heading = q.heading + (s * Math.PI) / 2;
    // the street must stay clear of the stretch along its whole length (a bend would cut into the wall)
    let clear = true;
    for (let t = -VIADUCT_HW; t <= VIADUCT_HW && clear; t += 4) {
      const p = roadPoseAt(THAMES_ROAD_SPEC, (d + t + LENGTH) % LENGTH);
      const dx = p.x - x;
      const dz = p.z - z;
      const u = dx * Math.cos(heading) - dz * Math.sin(heading);
      const v = dx * Math.sin(heading) + dz * Math.cos(heading);
      if (Math.abs(u) < VIADUCT_HW + 8 && Math.abs(v) < VIADUCT_HD + half + 2) clear = false;
    }
    if (clear)
      out.push({
        kind: "brickViaduct",
        x,
        z,
        heading,
        halfWidth: VIADUCT_HW,
        halfDepth: VIADUCT_HD,
        heightScale: THAMES_HEIGHT_SCALE,
      });
  }
  return out;
})();

/** Buildings the (simplified, filleted) road would run through are dropped: the generator cleared them from the raw OSM route. */
const FOOTPRINTS: CityFootprint[] = (() => {
  const samples: [number, number, number][] = [];
  for (let d = 0; d < LENGTH; d += 3) {
    const q = roadPoseAt(THAMES_ROAD_SPEC, d);
    samples.push([q.x, q.z, halfWidthAt(THAMES_ROAD_SPEC.halfWidth ?? 7.5, THAMES_ROAD_SPEC.widths ?? [], d, LENGTH)]);
  }
  // branch B's road: a Catmull-Rom curve through its control points (the road's own spline is built with the track)
  for (const [x, z] of catmullSamples(THAMES_B_POINTS, 3)) samples.push([x, z, 11]);
  // the viaduct stretches stand where OSM buildings would otherwise overlap them
  for (const v of VIADUCTS)
    for (let t = -VIADUCT_HW; t <= VIADUCT_HW; t += 5) {
      samples.push([v.x + Math.cos(v.heading) * t, v.z - Math.sin(v.heading) * t, VIADUCT_HD + 1]);
    }
  return ALL_FOOTPRINTS.filter((f) => {
    const c = Math.cos(f.heading);
    const sn = Math.sin(f.heading);
    for (const [x, z, hw] of samples) {
      if (Math.abs(x - f.x) > 120 || Math.abs(z - f.z) > 120) continue;
      const dx = x - f.x;
      const dz = z - f.z;
      const u = dx * c - dz * sn;
      const v = dx * sn + dz * c;
      if (Math.hypot(Math.max(Math.abs(u) - f.halfWidth, 0), Math.max(Math.abs(v) - f.halfDepth, 0)) < hw + 2.5)
        return false;
    }
    return true;
  });
})();

/** Tower Bridge's model is centred on the middle of the bascule event's gap, so the moving leaves sit exactly in the towers' passage
 *  (the OSM range ends on the south bank, which put the model 8 m off the gap); the model has no road leaves of its own. */
const TB_CENTRE = roadPoseAt(THAMES_ROAD_SPEC, TB_LIP + TB_GAP / 2);
const LANDMARKS: LandmarkSpec[] = THAMES_LANDMARKS.filter((l) => !("skyline" in l)).map((l) => ({
  kind: l.kind,
  x: l.kind === "towerBridge" ? TB_CENTRE.x : l.x,
  z: l.kind === "towerBridge" ? TB_CENTRE.z : l.z,
  heading: l.heading,
  halfWidth: l.halfWidth,
  halfDepth: l.halfDepth,
  heightScale: THAMES_HEIGHT_SCALE,
  ...("passage" in l ? { passage: l.passage } : {}),
}));
/** The skyline silhouettes (placed at their real bearings from the route, beyond the playable area). */
export const THAMES_SKYLINE: LandmarkSpec[] = THAMES_LANDMARKS.filter((l) => "skyline" in l).map((l) => ({
  kind: l.kind,
  x: l.x,
  z: l.z,
  heading: l.heading,
  halfWidth: l.halfWidth,
  halfDepth: l.halfDepth,
  heightScale: THAMES_HEIGHT_SCALE,
}));

export const THAMES_REACH: MapDefinition = {
  id: "thames-reach",
  name: "Thames Reach",
  blurb:
    "Central London along the river: the Embankment from Westminster Bridge, the Blackfriars underpass, Tower Bridge, Tooley Street under the viaducts, then Whitehall and Trafalgar Square. Real streets at 0.85 scale.",
  credit: "Map data © OpenStreetMap contributors",
  difficulty: "hard",
  defaultLaps: 2,
  halfWidth: 7.5,
  controlPoints: buildRoad(THAMES_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(arcAfter("temple", 200), 4.5), at(arcAfter("tooley2", 60), 4.5), at(arcAfter("whitehall2", 30), 4.5)],
  pickups: [at(arcAfter("blackfriars", 150), 0), at(arcAfter("stamford2", 40), 0)],
  itemRows: [...ROWS, ...B_ROWS],
  boostPads: [
    at(arcAfter("start", 120)),
    at(arcAfter("lts2", 40)),
    at(arcAfter("tooley1", 40)),
    at(arcAfter("southwark1", 30)),
    at(arcAfter("wbr2", 30)),
    at(arcAfter("whitehall1", 60)),
    { distance: bAt(0.9), lateral: 0, branch: "B" },
  ],
  repairKits: [
    at(arcAfter("needle", 130), 3),
    at(arcAfter("tooley3", 200), -3),
    at(arcAfter("stamford4", 10), 3),
    at(arcAfter("whitehall2", 40), -3),
    { distance: bAt(0.55), lateral: -3, branch: "B" },
  ],
  barriers: false, // a branch builds its own barriers unless a map says false
  ramps: TB_RAMPS,
  jumps: [{ id: "tb-jump", kicker: 0, gap: TB_GAP, conditional: true }],
  events: TB_EVENTS,
  branches: BRANCHES,
  phases: PHASES,
  bridges: BRIDGES,
  tunnels: [{ ...span(TUN_FROM, TUN_TO), portal: "concrete" }],
  surfaces: PUDDLES.map((r) => ({ ...r, kind: "puddle" as const })),
  boundary: { distance: 5, wallWater: true, ranges: [{ ...span(TUN_FROM - 40, TUN_TO + 40), distance: 4 }] },
  city: {
    grid: { originX: 0, originZ: 0, angle: 0, cell: 130 },
    sidewalk: 2.2,
    // continuous facade walls: the OSM footprints first, then seeded lots in every block the corridor reaches (midrise stone in
    // Westminster and the Strand, brick warehouses along Tooley Street and Bermondsey, old brick east of the Monument)
    districts: [
      { rect: [-1900, -1900, 380, 1900], style: "midrise", heightRange: [16, 34] },
      { rect: [380, -1900, 1900, 1900], style: "warehouse", heightRange: [12, 24] },
    ],
    footprints: FOOTPRINTS,
    landmarks: [...LANDMARKS, ...VIADUCTS, ...THAMES_SKYLINE],
    palette: "london",
    reach: 190,
    lotsDry: true,
    // Victoria Embankment: the plane trees along the river side (the road runs east, the river is on its right)
    treeRows: [{ from: lap(START_S + 40), to: lap(arcAfter("temple", 40)), side: 1, spacing: 14 }],
    streetStubs: false,
  },
  theme: {
    // a grey wet afternoon: the low sun a pale patch behind cloud, cool flat light, brown river
    sunDirection: [-0.35, -0.45, -0.82],
    sunColor: [0.86, 0.88, 0.94],
    sunIntensity: 0.5,
    skyZenith: [0.45, 0.48, 0.52],
    skyHorizon: [0.7, 0.72, 0.75],
    haze: [0.66, 0.68, 0.71],
    fogDensity: 0.0042,
    atmoDensity: 0.0042,
    fillIntensity: 1.05,
    saturation: 0.78,
    contrast: 1.0,
    exposure: 0.88,
    envIntensityScale: 1.0,
    sun: { disc: 0.3, glare: 0.3 },
    // the low sun is a pale patch behind the cloud: a rainbow stands opposite it wherever the road runs away from the sun
    weather: { rain: { intensity: 0.7, wind: [2, -1], puddles: true, puddleDensity: 0.35, rainbow: 0.25 } },
  },
  terrain: {
    size: THAMES_HALF * 2,
    resolution: 513,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    waterLevel: -1.6,
    waterMirror: false,
    land: { polygons: THAMES_LAND.map((l) => l.ring), bedDepth: 4 },
    surface: "city",
  },
  scenery: [],
};

/** Fillet warnings (radii shrunk to fit their legs). */
export const THAMES_FILLET_WARNINGS: readonly string[] = FILLET.warnings;
export const THAMES_LENGTH = LENGTH;
/** The bascule's lip and gap (lap distances), for the checks. */
export const THAMES_TB = { lip: TB_LIP, gap: TB_GAP };
export { N as THAMES_ROUTE_POINTS };
/** Points of the simplified, corner-repaired lap polyline. */
export const THAMES_LAP_POINTS = PTS.length;
/** The simplified, corner-repaired lap polyline (the fillet corners' vertices). */
export const THAMES_LAP_POLYLINE: readonly (readonly [number, number])[] = PTS;
