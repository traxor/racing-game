// Five Boroughs: Manhattan and DUMBO at 0.9 scale at dusk, traced from OpenStreetMap (© OpenStreetMap contributors, ODbL; the
// data is generated into ./fiveBoroughsData.ts by `node scripts/city-osm.mjs newyork build`, config scripts/cities/newyork.mjs).
// Real streets, real building footprints, the real East River; the famous buildings are hand-modelled landmarks
// (plan v31, map 9: docs/PLAN-v31-maps.md).
//
// Route (clockwise): Grand Army Plaza and Central Park South, south down 5th Avenue (St Patrick's, Rockefeller Center, the
// Library, the Empire State Building) to Madison Square, where the lap forks (5th Avenue and 8th Street to the Washington
// Square Arch, or the diagonal of Broadway, narrower, with steam stacks), down Broadway to Chambers Street, over the Brooklyn
// Bridge, the cobbles of DUMBO past Jane's Carousel, back over the Manhattan Bridge through its arch at Canal Street, up
// the elevated FDR Drive (a construction gap to jump) past the United Nations, west along the 42nd Street viaduct over 5th
// Avenue past the Chrysler Building and Grand Central, then Times Square, where the lap forks again (7th Avenue or
// Broadway), and north to Central Park South.
//
// Six strip cuts (config scripts/cities/newyork.mjs `cuts`) remove 2.6 km of blocks from the real lap, so that the lap is
// about 17 km at the 0.9 scale: a grand map. The bands run across the whole bounding box in the gaps between the landmark
// clusters; each is turned to the bearing where 5th Avenue and the FDR cross it at the smallest angle (the side step the
// route takes at a seam is the chicane of that cut).
import { buildRoad, filletPolyline, roadLength, roadPoseAt } from "./roadDsl";
import type { RoadSpec, WidthSection } from "./roadDsl";
import {
  NYC_BRANCHES,
  NYC_BRIDGES,
  NYC_FOOTPRINTS,
  NYC_FOOTPRINT_STYLES,
  NYC_HALF,
  NYC_HEIGHT_SCALE,
  NYC_LAND,
  NYC_LANDMARKS,
  NYC_ROUTE,
} from "./fiveBoroughsData";
import { BROOKLYN, MANHATTAN } from "../track/landmarksNewYork";
import type {
  ArcRange,
  BridgeSpec,
  CityFootprint,
  ControlPoint,
  ForceZoneSpec,
  WorldEventSpec,
  ItemRow,
  LandmarkSpec,
  MapDefinition,
  RampSpec,
  RoadLookRange,
  RouteBranchSpec,
  TrackPlacement,
} from "./types";

const N = NYC_ROUTE.length;
/** The city scale of the generated data (the height scale is the same number). */
const SCALE = NYC_HEIGHT_SCALE;

/** Index of the `occ`-th waypoint with this name (the lap passes 42nd Street and 5th Avenue's "f42" twice). */
function wp(name: string, occ = 0): number {
  let seen = 0;
  for (let i = 0; i < N; i++) if (NYC_ROUTE[i]![2] === name && seen++ === occ) return i;
  throw new Error(`fiveBoroughs: no waypoint ${name}`);
}

/** Kinks under this (degrees) are OSM digitising noise along a straight street: moved onto the chord of their neighbours. */
const NOISE_KINK_DEG = 4;
function straightenNoise(pts: [number, number][], keep: ReadonlySet<number>): [number, number][] {
  const out = pts.map((p) => [p[0], p[1]] as [number, number]);
  const n = out.length;
  for (let i = 0; i < n; i++) {
    if (keep.has(i)) continue;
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

/** Douglas-Peucker on an open polyline: drops points within `tol` metres of the chord. */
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

/** Legs that are forced straight (a chord between two waypoints): the jump's run-up, gap and landing. */
const STRAIGHT_LEGS: Record<string, number> = { fdr4: 90 };

/** Simplified between the named waypoints (they stay exactly where the generator put them: landmarks are fitted to them). */
function simplifyRoute(tol: number): { pts: [number, number][]; named: Map<number, string> } {
  const out: [number, number][] = [];
  const named = new Map<number, string>();
  let from = 0;
  for (let i = 1; i <= N; i++) {
    const end = i === N;
    if (!end && !NYC_ROUTE[i]![2]) continue;
    const part = NYC_ROUTE.slice(from, Math.min(i + 1, N)).map(([x, z]) => [x, z] as [number, number]);
    const s = simplify(part, STRAIGHT_LEGS[NYC_ROUTE[from]![2]] ?? tol);
    out.push(...(from === 0 ? s : s.slice(1)));
    from = i;
  }
  for (const [i, p] of NYC_ROUTE.entries())
    if (p[2]) {
      const k = out.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.02);
      if (k >= 0) named.set(k, p[2]);
      void i;
    }
  return { pts: out, named };
}

/** Legs under this (metres) are the stubs a strip cut's side step leaves between two junction corners (or duplicate waypoints): the
 *  unnamed end is dropped, so the two corners become one and no fillet is squeezed to a few metres. */
const MIN_LEG_M = 30;
/** The DUMBO cobbles (south of z = -1800) are a tangle of short OSM legs round the sidings: a leg under 40 m goes there (the racing line keeps its curvature under the centre line's). */
const DUMBO_Z = -1800;
const MIN_LEG_DUMBO_M = 40;
function mergeShortLegs(
  pts: [number, number][],
  named: Map<number, string>,
): { pts: [number, number][]; named: Map<number, string> } {
  const items = pts.map((p, i) => ({ p, name: named.get(i) ?? "" }));
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < items.length && items.length > 8; i++) {
      const a = items[i]!;
      const b = items[(i + 1) % items.length]!;
      if (
        Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]) >=
        (a.p[1] < DUMBO_Z && b.p[1] < DUMBO_Z ? MIN_LEG_DUMBO_M : MIN_LEG_M)
      )
        continue;
      // drop an unnamed end; of two named ends the later duplicate of the same name; two different names stay
      let drop = -1;
      if (!b.name && i + 1 < items.length) drop = i + 1;
      else if (!a.name) drop = i;
      else if (a.name === b.name && i + 1 < items.length) drop = i + 1;
      if (drop < 0) continue;
      items.splice(drop, 1);
      again = true;
      break;
    }
  }
  const out = new Map<number, string>();
  items.forEach((it, i) => it.name && out.set(i, it.name));
  return { pts: items.map((it) => it.p), named: out };
}

/** A strip cut leaves a side step in the street line at its seam: two junction corners of 45 degrees or more in opposite
 *  directions, joined by a short leg. Driven as drawn it is a chicane of two 13-20 m fillets. The step is spread over up to `JOG_EASE_M` of
 *  road on either side instead (the two corners move out along their legs), a gentle S of ~25 degrees. The road then leaves the real street
 *  line by up to half the step for a few metres: the footprints it touches are dropped (`FOOTPRINTS`). */
const JOG_MIN_TURN_DEG = 45;
const JOG_MAX_LEG_M = 80;
const JOG_EASE_M = 55;
function easeJogs(
  pts: [number, number][],
  named: Map<number, string>,
): { pts: [number, number][]; named: Map<number, string> } {
  const out = pts.map((p) => [p[0], p[1]] as [number, number]);
  const n = out.length;
  const turn = (a: [number, number], b: [number, number], c: [number, number]): number => {
    const t = Math.atan2(c[0] - b[0], c[1] - b[1]) - Math.atan2(b[0] - a[0], b[1] - a[1]);
    return (((((t * 180) / Math.PI + 540) % 360) + 360) % 360) - 180;
  };
  for (let i = 1; i + 2 < n; i++) {
    if (named.has(i) || named.has(i + 1)) continue;
    const a = out[i - 1]!;
    const b = out[i]!;
    const c = out[i + 1]!;
    const d = out[i + 2]!;
    const t1 = turn(a, b, c);
    const t2 = turn(b, c, d);
    const mid = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (Math.abs(t1) < JOG_MIN_TURN_DEG || Math.abs(t2) < JOG_MIN_TURN_DEG || t1 * t2 > 0 || mid > JOG_MAX_LEG_M)
      continue;
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const l2 = Math.hypot(d[0] - c[0], d[1] - c[1]);
    const e = Math.min(JOG_EASE_M, 0.5 * l1, 0.5 * l2);
    out[i] = [b[0] - ((b[0] - a[0]) / l1) * e, b[1] - ((b[1] - a[1]) / l1) * e];
    out[i + 1] = [c[0] + ((d[0] - c[0]) / l2) * e, c[1] + ((d[1] - c[1]) / l2) * e];
    i++;
  }
  return { pts: out, named };
}

const SIMPLE = ((): { pts: [number, number][]; named: Map<number, string> } => {
  const raw = simplifyRoute(4);
  const m = mergeShortLegs(raw.pts, raw.named);
  return easeJogs(m.pts, m.named);
})();
const PTS = straightenNoise(SIMPLE.pts, new Set(SIMPLE.named.keys()));
const M = PTS.length;

/** Corner fillet radius from the turn angle at each point: gentle kinks of the street line sweep wide, junction corners are
 *  tight (a radius bigger than its legs allow is shrunk to fit: NYC_FILLET_WARNINGS). */
function radiusAt(i: number): number {
  const a = PTS[(i - 1 + M) % M]!,
    b = PTS[i]!,
    c = PTS[(i + 1) % M]!;
  const t = Math.atan2(c[0] - b[0], c[1] - b[1]) - Math.atan2(b[0] - a[0], b[1] - a[1]);
  const deg = Math.abs((((t * 180) / Math.PI + 540) % 360) - 180);
  return deg < 12 ? 220 : deg < 30 ? 90 : deg < 60 ? 45 : 26;
}

const FILLET = filletPolyline(
  PTS,
  PTS.map((_, i) => radiusAt(i)),
);
const SEGMENTS = FILLET.segments;
const LENGTH = roadLength(SEGMENTS);

const BASE: RoadSpec = { x: FILLET.x, z: FILLET.z, heading: FILLET.heading, segments: SEGMENTS };

// ------------------------------------------------------------------ arc lookup (windowed: the lap crosses itself at 5th Avenue / 42nd Street)

const SAMPLE_STEP = 3;
const SAMPLES: { s: number; x: number; z: number }[] = [];
for (let s = 0; s < LENGTH; s += SAMPLE_STEP) {
  const p = roadPoseAt(BASE, s);
  SAMPLES.push({ s, x: p.x, z: p.z });
}
/** Arc length of the road point nearest (x, z); with `near`, only within `window` metres of that arc. */
function arcAt(x: number, z: number, near?: number, window = 600): number {
  let best = Infinity;
  let at = 0;
  for (const p of SAMPLES) {
    if (near !== undefined) {
      const d = Math.abs(p.s - near);
      if (Math.min(d, LENGTH - d) > window) continue;
    }
    const d = Math.hypot(p.x - x, p.z - z);
    if (d < best) {
      best = d;
      at = p.s;
    }
  }
  return at;
}

/** Cumulative route length to each waypoint (the generator's polyline), to guess a waypoint's arc before the window search. */
const CUM: number[] = [0];
for (let i = 1; i <= N; i++) {
  const a = NYC_ROUTE[i - 1]!;
  const b = NYC_ROUTE[i % N]!;
  CUM.push(CUM[i - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1]));
}
const POLY_TOTAL = CUM[N]!;
/** DSL arc length of waypoint `name` (occurrence `occ`). */
function wpArc(name: string, occ = 0): number {
  const i = wp(name, occ);
  const p = NYC_ROUTE[i]!;
  const leg0 = CUM[1]!;
  const guess = (((((CUM[i]! - leg0 / 2) / POLY_TOTAL) * LENGTH) % LENGTH) + LENGTH) % LENGTH;
  return arcAt(p[0], p[1], guess, 700);
}
/** DSL arc length `m` metres of road past waypoint `name` (negative: before it). */
function arcAfter(name: string, m: number, occ = 0): number {
  return (((wpArc(name, occ) + m) % LENGTH) + LENGTH) % LENGTH;
}

/** Start line: on Central Park South, 40 m past the first waypoint (the Plaza Hotel on the right, the park on the left). */
const START_S = arcAfter("start", 40);
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });
const span = (s0: number, s1: number): ArcRange => ({ from: lap(s0), to: lap(s1) });

// ------------------------------------------------------------------ elevation: the bridges, the elevated FDR and the 42nd Street viaduct

/** Deck height of the two bridges above the water (x the city scale: the models' own `deckY`). */
const BRIDGE_DECK_Y = BROOKLYN.deckY * SCALE;
/** Elevated FDR Drive deck height above the street. */
const FDR_DECK_Y = 9;

/** The bridge data ranges (named in the generated data) as DSL arcs, ascending. */
function bridgeArcs(name: string): [number, number] {
  const b = NYC_BRIDGES.find((q) => q[4] === name);
  if (!b) throw new Error(`fiveBoroughs: no bridge ${name}`);
  return [arcAt(b[0], b[1]), arcAt(b[2], b[3])];
}
const BB = ((): [number, number] => {
  const b = NYC_BRIDGES.find((q) => q[4] === "bridge")!;
  return [arcAt(b[0], b[1]), arcAt(b[2], b[3])];
})();
const MB = bridgeArcs("Manhattan Bridge");
const landmark = (kind: string): (typeof NYC_LANDMARKS)[number] => NYC_LANDMARKS.find((l) => l.kind === kind)!;
const BB_C = arcAt(landmark("brooklynBridge").x, landmark("brooklynBridge").z);
const MB_C = arcAt(landmark("manhattanBridge").x, landmark("manhattanBridge").z);
const BB_HALF = BROOKLYN.halfLength * SCALE;
const MB_HALF = MANHATTAN.halfLength * SCALE;

/** The elevated route from the FDR's start to 42nd Street at 5th Avenue (the crossing over 5th Avenue), then down. */
const FDR_FROM = arcAfter("grand2", 330);
const FDR_RAMP_UP = 280;
const VIADUCT_CROSS = wpArc("f42", 1);
const VIADUCT_TO = VIADUCT_CROSS + 70 + 360;

/** Road height keyframes [s, y]: smoothstep ramps and 100 m plateau keys (the periodic spline must not wander between far-apart keys). */
function elevation(): [number, number][] {
  const keys: [number, number][] = [];
  const add = (s: number, y: number): void => {
    if (!keys.some((k) => Math.abs(k[0] - s) < 1)) keys.push([s, y]);
  };
  const ramp = (s0: number, s1: number, y0: number, y1: number): void => {
    const n = Math.max(2, Math.ceil((s1 - s0) / 50));
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      add(s0 + (s1 - s0) * u, y0 + (y1 - y0) * u * u * (3 - 2 * u));
    }
  };
  const plateau = (s0: number, s1: number, y: number): void => {
    const n = Math.max(1, Math.ceil((s1 - s0) / 100));
    for (let i = 0; i <= n; i++) add(s0 + ((s1 - s0) * i) / n, y);
  };
  // a bridge: up to the deck before the model's towers, along it, down after
  const bridge = (r: [number, number], c: number, half: number): void => {
    ramp(r[0], c - half, 0, BRIDGE_DECK_Y);
    plateau(c - half, c + half, BRIDGE_DECK_Y);
    ramp(c + half, r[1], BRIDGE_DECK_Y, 0);
  };
  bridge(BB, BB_C, BB_HALF);
  bridge(MB, MB_C, MB_HALF);
  // the FDR: up in FDR_RAMP_UP m, along (level over the jump), over 5th Avenue on the 42nd Street viaduct, down
  ramp(FDR_FROM, FDR_FROM + FDR_RAMP_UP, 0, FDR_DECK_Y);
  plateau(FDR_FROM + FDR_RAMP_UP, VIADUCT_CROSS + 70, FDR_DECK_Y);
  ramp(VIADUCT_CROSS + 70, VIADUCT_TO, FDR_DECK_Y, 0);
  // level keys (y = 0) every 100 m outside the raised ranges
  const raised: [number, number][] = [
    [BB[0] - 100, BB[1] + 100],
    [MB[0] - 100, MB[1] + 100],
    [FDR_FROM - 100, VIADUCT_TO + 100],
  ];
  for (let s = 0; s < LENGTH; s += 100) if (!raised.some(([lo, hi]) => s > lo && s < hi)) add(s, 0);
  keys.sort((x, y) => x[0] - y[0]);
  return keys;
}

// ------------------------------------------------------------------ road widths

/** Half-widths (default 8 m): the wide 5th Avenue and the bridges. */
const FIFTH_FROM = arcAfter("cpsEast", 40);
const FIFTH_TO = arcAfter("flatiron", -60);
const WIDTHS: WidthSection[] = [
  { from: FIFTH_FROM, to: FIFTH_TO, ramp: 30, halfWidth: 9.5 },
  // the Brooklyn Bridge model's tower arches are 9 m wide and the deck structure 23 m: the road is narrow over the model
  { from: BB_C - BB_HALF, to: BB_C + BB_HALF, ramp: 40, halfWidth: 4 },
  { from: MB[0] + 60, to: MB[1] - 60, ramp: 40, halfWidth: 9 },
].sort((a, b) => a.from - b.from);

export const NYC_ROAD_SPEC: RoadSpec = {
  x: FILLET.x,
  z: FILLET.z,
  heading: FILLET.heading,
  segments: SEGMENTS,
  startAt: START_S,
  elevation: elevation(),
  halfWidth: 8,
  widths: WIDTHS,
};

const BRIDGES: BridgeSpec[] = [
  { ...span(BB[0], BB[1]), flare: 1.5, lineMargin: 1 },
  { ...span(MB[0], MB[1]), flare: 1.5, lineMargin: 1 },
  { ...span(FDR_FROM + 20, VIADUCT_TO - 40), flare: 6.5 },
];
/** Named ranges (lap distances) for the checks and the world events. */
export const NYC_BRIDGE_ARCS = {
  brooklyn: span(BB[0], BB[1]),
  manhattan: span(MB[0], MB[1]),
  viaduct: span(FDR_FROM, VIADUCT_TO),
};

// ------------------------------------------------------------------ branches

/** Chaikin corner cutting on an open polyline (ends kept), then resampled to roughly `step` metres. */
function smoothBranch(pts: [number, number][], rounds: number, step: number): [number, number][] {
  let p = pts;
  for (let r = 0; r < rounds; r++) {
    const q: [number, number][] = [p[0]!];
    for (let i = 0; i + 1 < p.length; i++) {
      const a = p[i]!;
      const b = p[i + 1]!;
      q.push(
        [0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]],
        [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]],
      );
    }
    q.push(p[p.length - 1]!);
    p = q;
  }
  const out: [number, number][] = [p[0]!];
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    acc += Math.hypot(p[i]![0] - p[i - 1]![0], p[i]![1] - p[i - 1]![1]);
    if (acc >= step || i === p.length - 1) {
      out.push(p[i]!);
      acc = 0;
    }
  }
  return out;
}

/** `fork` / `merge`: the branch leaves and joins this far (m along the main road) before the waypoint, and its street
 *  points within `trim` metres of the [fork, merge] are left out (the junction curve takes their place). */
const BRANCH_STYLE: Record<
  string,
  { halfWidth: number; junction: number; fork?: number; merge?: number; trim?: [number, number] }
> = {
  // Broadway runs straight on past the east side of the Flatiron, where the lap bends west round it
  broadway: { halfWidth: 5.5, junction: 12, fork: 68, merge: 28, trim: [62, 52] },
  timesSq: { halfWidth: 8, junction: 12, trim: [12, 12] },
};
/** Branches whose real street line leaves and rejoins the main road at a steep angle: their lateral offset from the main road is
 *  eased in and out over EASE_FORK_M, so a car sees a gentle fork (the speed profile cannot brake for a branch it has not chosen). */
const EASE_FORK_M = 300;
const EASE_BOX_M = 120;
const EASED_BRANCHES = new Set(["timesSq"]);

/** The branch polyline as (main arc, lateral) pairs, re-laid along the main road with the lateral offset eased at both ends. */
function easeBranch(pts: [number, number][], fromArc: number, toArc: number): [number, number][] {
  const right = (h: number): [number, number] => [Math.cos(h), -Math.sin(h)];
  // real lateral offset by main arc, monotone in the arc
  const real: [number, number][] = [];
  for (const [x, z] of pts) {
    const a = arcAt(x, z, fromArc, 1200);
    if (a < fromArc || a > toArc) continue;
    if (real.length > 0 && a <= real[real.length - 1]![0]) continue;
    const pose = roadPoseAt(BASE, a);
    const [rx, rz] = right(pose.heading);
    real.push([a, (x - pose.x) * rx + (z - pose.z) * rz]);
  }
  const latAt = (a: number): number => {
    if (a <= real[0]![0]) return real[0]![1];
    for (let i = 1; i < real.length; i++) {
      if (a <= real[i]![0]) {
        const u = (a - real[i - 1]![0]) / (real[i]![0] - real[i - 1]![0]);
        return real[i - 1]![1] + (real[i]![1] - real[i - 1]![1]) * u;
      }
    }
    return real[real.length - 1]![1];
  };
  const ease = (u: number): number => {
    const c = Math.min(1, Math.max(0, u));
    return c * c * (3 - 2 * c);
  };
  const out: [number, number][] = [];
  for (let a = fromArc; a <= toArc + 1e-6; a += 20) {
    const w = Math.min(ease((a - fromArc) / EASE_FORK_M), ease((toArc - a) / EASE_FORK_M));
    const pose = roadPoseAt(BASE, a);
    const [rx, rz] = right(pose.heading);
    // the real offset, box filtered (the street line turns almost square to the avenue at the fork)
    let sum = 0;
    let n = 0;
    for (let d = -EASE_BOX_M; d <= EASE_BOX_M; d += 10, n++) sum += latAt(Math.min(toArc, Math.max(fromArc, a + d)));
    const lat = (sum / n) * w;
    out.push([pose.x + rx * lat, pose.z + rz * lat]);
  }
  return out;
}

const BRANCHES: RouteBranchSpec[] = NYC_BRANCHES.map((b) => {
  const style = BRANCH_STYLE[b.id]!;
  let pts = smoothBranch(
    b.points.map(([x, z]) => [x, z] as [number, number]),
    2,
    10,
  );
  if (EASED_BRANCHES.has(b.id)) {
    const a0 = arcAt(NYC_ROUTE[wp(b.from)]![0], NYC_ROUTE[wp(b.from)]![1], wpArc(b.from));
    const a1 = arcAt(NYC_ROUTE[wp(b.to)]![0], NYC_ROUTE[wp(b.to)]![1], wpArc(b.to));
    pts = easeBranch(pts, a0, a1);
  }
  const fromWp = NYC_ROUTE[wp(b.from, b.from === "f42" ? 1 : 0)]!;
  const toWp = NYC_ROUTE[wp(b.to)]!;
  const fromArc = arcAt(fromWp[0], fromWp[1], wpArc(b.from)) - (style.fork ?? 0);
  const toArc = arcAt(toWp[0], toWp[1], wpArc(b.to)) - (style.merge ?? 0);
  const ends = [roadPoseAt(BASE, fromArc + style.junction), roadPoseAt(BASE, toArc - style.junction)];
  const interior: ControlPoint[] = pts
    .slice(1, -1)
    .filter(([x, z]) => ends.every((e, i) => Math.hypot(x - e.x, z - e.z) >= (style.trim?.[i] ?? 0)))
    .map(([x, z]) => ({ x, y: 0, z }));
  return {
    id: b.id,
    from: lap(fromArc),
    to: lap(toArc),
    points: interior,
    halfWidth: style.halfWidth,
    junction: style.junction,
  };
});
export const NYC_BRANCH_IDS = BRANCHES.map((b) => b.id);

// ------------------------------------------------------------------ mandatory jump: the construction gap on the FDR

/** Lip of the kicker: past the straight chord fdr4 -> fdrExit start, so the run-up (202 m) and the landing lie on the chord. */
const JUMP_LIP_S = arcAfter("fdr4", 262);
const JUMP_GAP = 32;
const JUMP_RUN_UP = 202;
const RAMPS: RampSpec[] = [
  { distance: lap(JUMP_LIP_S), lateral: 0, width: 2 * 8 - 2, length: 10, height: 1.6, kind: "kicker" },
];

// ------------------------------------------------------------------ pickups

/** Item rows about every 400 m along the lap (lap distances), off the bridge decks, the jump's run-up and the branch forks. */
function itemRows(): ItemRow[] {
  const out: ItemRow[] = [];
  const avoid: [number, number][] = [
    [lap(JUMP_LIP_S) - JUMP_RUN_UP - 40, lap(JUMP_LIP_S) + JUMP_GAP + 80],
    [lap(BB_C) - BB_HALF - 60, lap(BB_C) + BB_HALF + 60],
    [lap(MB_C) - MB_HALF - 60, lap(MB_C) + MB_HALF + 60],
  ];
  for (const b of BRANCHES) avoid.push([b.from - 40, b.from + 60], [b.to - 60, b.to + 40]);
  for (let d = 260, k = 0; d < LENGTH - 200; d += 400, k++) {
    let a = d;
    for (const [d0, d1] of avoid) if (a > d0 && a < d1) a = d1 + 30;
    if (out.length > 0 && a - out[out.length - 1]!.distance < 250) continue;
    out.push({ distance: a, count: 3 + (k % 3), spacing: 3 });
  }
  return out;
}

// ------------------------------------------------------------------ steam stacks (short upward force zones, along Broadway)

function steamStacks(): ForceZoneSpec[] {
  const out: ForceZoneSpec[] = [];
  const places: [string, number, number][] = [
    ["bw3", 120, 4],
    ["bw3", 380, -4],
    ["bwCanal", -120, 4],
    ["bwCanal", 160, -4],
    ["e42a", 90, 5],
    ["w42b", -140, -5],
  ];
  places.forEach(([name, m, lateral], k) =>
    out.push({
      id: `steam${k}`,
      distance: lap(arcAfter(name, m)),
      lateral,
      y: 2.5,
      shape: "box",
      size: [2.5, 2.5, 2.5],
      direction: [0, 0, 1],
      strength: 9000,
      duty: { period: 6, offset: k, onFraction: 0.4 },
      look: "steam",
    }),
  );
  return out;
}

// ------------------------------------------------------------------ road looks (the DUMBO cobbles)

const ROAD_LOOKS: RoadLookRange[] = [
  { ...span(wpArc("dWash2") + 20, wpArc("dWash") - 20), look: "cobbleRail" },
  { ...span(wpArc("dWash") - 20, wpArc("dAdams")), look: "cobble" },
  { ...span(wpArc("dAdams"), wpArc("dProspect") - 20), look: "cobble" },
];

// ------------------------------------------------------------------ harbour freight (two level crossings on the DUMBO cobbles)

/** Half length of a freight rail's drawn path, metres: the train comes out of the blocks beside the road (the swept line goes on
 *  straight both ways, one train length each side; the spots were picked so that line meets one stretch of the lap only). */
const RAIL_HALF_M = 45;
/** A freight train across the road at an arc of the lap (the old harbour sidings), `skewDeg` off square. */
function freightTrain(
  id: string,
  arc: number,
  skewDeg: number,
  schedule: { periodS: number; offsetS: number; jitterS: number },
): WorldEventSpec {
  const pose = roadPoseAt(BASE, arc);
  const h = pose.heading + Math.PI / 2 + (skewDeg * Math.PI) / 180;
  const dx = Math.sin(h);
  const dz = Math.cos(h);
  return {
    id,
    kind: "train",
    path: [
      { x: pose.x - dx * RAIL_HALF_M, z: pose.z - dz * RAIL_HALF_M },
      { x: pose.x + dx * RAIL_HALF_M, z: pose.z + dz * RAIL_HALF_M },
    ],
    speedMs: 28,
    consist: { locomotives: 1, wagons: 4, style: "freight" },
    schedule,
    warnS: 6,
    lethal: true,
    crossings: [lap(arc)],
  };
}

/** The trains' cycle starts (40 + 100 n s and 30 + 120 n s) leave the crossings free in the first lap while the balance autopilot (water 165-176 s,
 *  wash 175-186 s) and an 8-bot pack (water 168-206 s, wash 176-216 s) pass: the first cycles are at 40 / 140 and 30 / 150 s. */
const EVENTS: WorldEventSpec[] = [
  freightTrain("freight-water", wpArc("dWash2") + 168, 0, { periodS: 100, offsetS: 40, jitterS: 2 }),
  freightTrain("freight-wash", wpArc("dWash2") + 448, 0, { periodS: 120, offsetS: 30, jitterS: 2 }),
];

// ------------------------------------------------------------------ city

/** Road samples by 24 m grid cell (for the footprints the eased strip-cut seams run through). */
const ROAD_CELL = 24;
const ROAD_GRID = new Map<number, { x: number; z: number }[]>();
const cellKey = (cx: number, cz: number): number => cx * 100003 + cz;
for (const p of SAMPLES) {
  const k = cellKey(Math.floor(p.x / ROAD_CELL), Math.floor(p.z / ROAD_CELL));
  const list = ROAD_GRID.get(k);
  if (list) list.push(p);
  else ROAD_GRID.set(k, [p]);
}
/** A building whose box comes closer than this to the road centre line (the road is at most 9.5 m half width) is not built. */
const ROAD_CLEAR_M = 9.5;
function onRoad(x: number, z: number, hw: number, hd: number, heading: number): boolean {
  const reach = Math.hypot(hw, hd) + ROAD_CLEAR_M;
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  const r = Math.ceil(reach / ROAD_CELL);
  const cx = Math.floor(x / ROAD_CELL);
  const cz = Math.floor(z / ROAD_CELL);
  for (let i = -r; i <= r; i++)
    for (let j = -r; j <= r; j++)
      for (const p of ROAD_GRID.get(cellKey(cx + i, cz + j)) ?? []) {
        const dx = p.x - x;
        const dz = p.z - z;
        const u = dx * c - dz * s;
        const v = dx * s + dz * c;
        if (Math.hypot(Math.max(Math.abs(u) - hw, 0), Math.max(Math.abs(v) - hd, 0)) < ROAD_CLEAR_M) return true;
      }
  return false;
}

const FOOTPRINTS: CityFootprint[] = [];
for (let i = 0; i < NYC_FOOTPRINTS.length; i += 7) {
  const f = NYC_FOOTPRINTS;
  if (onRoad(f[i]!, f[i + 1]!, f[i + 2]!, f[i + 3]!, f[i + 4]!)) continue;
  FOOTPRINTS.push({
    x: f[i]!,
    z: f[i + 1]!,
    halfWidth: f[i + 2]!,
    halfDepth: f[i + 3]!,
    heading: f[i + 4]!,
    height: f[i + 5]!,
    style: NYC_FOOTPRINT_STYLES[f[i + 6]!]!,
  });
}

/** Lateral offset (m) of the Brooklyn Bridge model so that the road runs through the right-hand arch of each tower. */
const BB_SHIFT = -BROOKLYN.archCentre * SCALE;
const shifted = (l: (typeof NYC_LANDMARKS)[number], d: number): { x: number; z: number } => ({
  x: l.x + d * Math.cos(l.heading),
  z: l.z - d * Math.sin(l.heading),
});
const CPT_SHIFT_Z = 20;
const LANDMARKS: LandmarkSpec[] = NYC_LANDMARKS.map((l) => {
  const p =
    l.kind === "brooklynBridge" || l.kind === "brooklynDeck"
      ? shifted(l, BB_SHIFT)
      : l.kind === "centralParkTower"
        ? { x: l.x, z: l.z + CPT_SHIFT_Z } // the real site is on the lap's road (Central Park South): moved north, off the carriageway
        : { x: l.x, z: l.z };
  return {
    kind: l.kind,
    x: p.x,
    z: p.z,
    heading: l.heading,
    halfWidth: l.halfWidth,
    halfDepth: l.halfDepth,
    heightScale: SCALE,
    ...("passage" in l ? { passage: l.passage } : {}),
  };
});

export const FIVE_BOROUGHS: MapDefinition = {
  id: "five-boroughs",
  name: "Five Boroughs",
  blurb:
    "New York at dusk: Fifth Avenue past the Empire State Building, a fork at the Flatiron, the Brooklyn Bridge, the cobbles of DUMBO, the Manhattan Bridge and the elevated FDR Drive with a construction gap to jump, then Times Square. Real streets at 0.9 scale.",
  credit: "Map data © OpenStreetMap contributors",
  difficulty: "hard",
  defaultLaps: 1,
  scale: "grand",
  halfWidth: 8,
  controlPoints: buildRoad(NYC_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(arcAfter("f50", 150), 4.5), at(arcAfter("dWash", 60), 4.5), at(arcAfter("fdr2", 200), 4.5)],
  pickups: [at(arcAfter("f34", 120)), at(arcAfter("bwCanal", 200)), at(arcAfter("ts52", 80))],
  itemRows: itemRows(),
  boostPads: [
    at(arcAfter("start", 120)),
    at(arcAfter("f42", 120)),
    at(arcAfter("bw3", 200)),
    at(arcAfter("fdr1", 100)),
    at(arcAfter("fdr4", 520)),
    at(arcAfter("ts47", 120)),
  ],
  repairKits: [
    at(arcAfter("f59", 300), 4),
    at(arcAfter("bwDuane", 40), -4),
    at(arcAfter("dProspect", 60), 4),
    at(arcAfter("fdr3", 215), -4),
    at(arcAfter("w42a", 60), 4),
  ],
  ramps: RAMPS,
  jumps: [{ id: "construction", kicker: 0, gap: JUMP_GAP, runUp: JUMP_RUN_UP }],
  forceZones: steamStacks(),
  events: EVENTS,
  barriers: false,
  bridges: BRIDGES,
  roadLooks: ROAD_LOOKS,
  branches: BRANCHES,
  boundary: { distance: 5, wallWater: true },
  city: {
    grid: { originX: 0, originZ: 0, angle: (29 * Math.PI) / 180, cell: 80 },
    sidewalk: 3,
    districts: [],
    footprints: FOOTPRINTS,
    landmarks: LANDMARKS,
    palette: "newyork",
    reach: 80,
    streetStubs: false,
  },
  theme: {
    // golden dusk down the avenues, windows and lamps already lit (the night look; the sky and sun do not change over the race)
    sunDirection: [0.947, -0.198, -0.254],
    sunColor: [1.0, 0.62, 0.34],
    sunIntensity: 1.6,
    skyZenith: [0.12, 0.17, 0.34],
    skyHorizon: [0.78, 0.45, 0.32],
    haze: [0.6, 0.38, 0.32],
    fogDensity: 0.0014,
    fillIntensity: 0.25,
    saturation: 1.08,
    contrast: 1.1,
    envFile: "/assets/env/kloppenheim_07_puresky_2k.hdr",
    night: {
      moonIntensity: 0.25,
      ambient: 0.12,
      lampColor: [1.0, 0.66, 0.36],
      windowLitShare: 0.55,
      blend: { start: 0.12, fromS: 30, toS: 760 }, // dusk at the start, full night by 2/3 of a 3-lap race (an expert lap is ~6 min)
    },
  },
  terrain: {
    size: NYC_HALF * 2,
    resolution: 761,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    waterLevel: -1.6,
    bridgeFloor: -0.06,
    land: { polygons: NYC_LAND.map((l) => l.ring), bedDepth: 4 },
    surface: "city",
  },
  scenery: [],
};

/** Fillet warnings (radii shrunk to fit their legs). */
export const NYC_FILLET_WARNINGS: readonly string[] = FILLET.warnings;
export const NYC_LENGTH = LENGTH;
export const NYC_START_S = START_S;
export const NYC_JUMP = { lip: lap(JUMP_LIP_S), gap: JUMP_GAP, runUp: JUMP_RUN_UP };
export { N as NYC_ROUTE_POINTS, lap as nycLap, wpArc as nycWpArc };
