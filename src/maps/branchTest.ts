// Branch test: the dev map of the v31 WP4 "changing course" systems (docs/PLAN-v31-maps.md). A flat stadium oval (straights
// along Z at x = +-150, turns of radius 150 round (0, +-300)) with two route branches and two course phases:
//   - branch A, the "short and twisty" route: a chicaned chord across the infield that cuts the top turn (the main road
//     between its fork and its merge is the long, fast turn);
//   - branch B, the "long and fast" route: a wide sweep round the outside of the bottom turn (the main road there is the
//     tight inner line);
//   - phase "lane": from lap 2 the right lane of the finish straight is closed (cones);
//   - phase "closeB": from lap 3 branch B is closed (everyone takes the inner line).
// Terrain is flat (two triangles), no scenery: the point of the map is the road network, the gates, the standings and the bots.
import type { ControlPoint, CoursePhaseSpec, MapDefinition, RouteBranchSpec } from "./types";

const R = 150;
const S = 600;
const LENGTH = 2 * S + 2 * Math.PI * R;
/** Arc length (from the bottom of the right straight, x = +R, z = -S/2) of the start line. */
const U0 = 240;
const CONTROL_SPACING = 12;

/** Centreline point at arc length u from the bottom of the right straight (the test oval's construction). */
function ovalPoint(u: number): { x: number; z: number } {
  u = ((u % LENGTH) + LENGTH) % LENGTH;
  const semi = Math.PI * R;
  const half = S / 2;
  if (u < S) return { x: R, z: -half + u };
  u -= S;
  if (u < semi) {
    const th = Math.PI / 2 - u / R;
    return { x: R * Math.sin(th), z: half + R * Math.cos(th) };
  }
  u -= semi;
  if (u < S) return { x: -R, z: half - u };
  u -= S;
  const th = -Math.PI / 2 - u / R;
  return { x: R * Math.sin(th), z: -half + R * Math.cos(th) };
}

/** Lap distance of oval arc length u. */
const lap = (u: number): number => (((u - U0) % LENGTH) + LENGTH) % LENGTH;

const controlPoints: ControlPoint[] = [];
const count = Math.round(LENGTH / CONTROL_SPACING);
for (let i = 0; i < count; i++) {
  const { x, z } = ovalPoint(U0 + (i * LENGTH) / count);
  controlPoints.push({ x, y: 0, z });
}

const SEMI = Math.PI * R;
/** Branch A: forks off the right straight at z = 210 (u = 510), merges on the back straight at z = 210. */
const A_FROM = lap(510);
const A_TO = lap(S + SEMI + 90);
/** Branch B: forks off the back straight at z = -210, merges on the right straight at z = -210 after the bottom turn. */
const B_FROM = lap(S + SEMI + S - 90);
const B_TO = lap(LENGTH + 90);

const pt = (x: number, z: number, halfWidth?: number): ControlPoint => ({ x, y: 0, z, halfWidth });

const branchA: RouteBranchSpec = {
  id: "A",
  from: A_FROM,
  to: A_TO,
  halfWidth: 7,
  points: [
    pt(138, 236),
    pt(100, 252),
    pt(60, 230),
    pt(20, 254),
    pt(-20, 230),
    pt(-60, 254),
    pt(-100, 230),
    pt(-138, 236),
  ],
};

/** Branch B: a sweep of radius `RB` round the outside of the bottom turn (the main road there is the radius-150 turn). */
const RB = 182;
const sweep: ControlPoint[] = [];
for (const deg of [180, 200, 225, 250, 270, 290, 315, 340, 360]) {
  const a = (deg * Math.PI) / 180;
  sweep.push(pt(Math.round(RB * Math.cos(a)), Math.round(-300 + RB * Math.sin(a))));
}
const branchB: RouteBranchSpec = {
  id: "B",
  from: B_FROM,
  to: B_TO,
  halfWidth: 12,
  junction: 14,
  points: [pt(-160, -255), ...sweep, pt(160, -255)],
};

const phases: CoursePhaseSpec[] = [
  {
    id: "lane",
    trigger: { kind: "lap", lap: 2 },
    changes: [{ kind: "closeLane", from: 120, to: 150, lateralFrom: 1.5, lateralTo: 8.5, prop: "cones" }],
  },
  {
    id: "closeB",
    trigger: { kind: "lap", lap: 3 },
    changes: [{ kind: "branch", branch: "B", closed: true }],
  },
  // an external event (the `phases:` scenario fires it): the main road from 100 to 400 m turns into a puddle range
  {
    id: "puddles",
    trigger: { kind: "event", id: "puddles" },
    changes: [{ kind: "surface", from: 100, to: 400, surface: "puddle" }],
  },
];

export const BRANCH_TEST: MapDefinition = {
  id: "branch-test",
  name: "Branch Test",
  blurb: "Dev map for route branches and course phases: a short twisty chord and a long fast sweep, a lane closed on lap 2, the sweep closed on lap 3.",
  difficulty: "easy",
  defaultLaps: 3,
  halfWidth: 9,
  controlPoints,
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [],
  pickups: [{ distance: 40, lateral: 0 }],
  itemRows: [
    { distance: 500, count: 3, spacing: 4 }, // main road, inside branch A's range
    { distance: 560, count: 3, spacing: 3, branch: "A" },
    { distance: 1500, count: 3, spacing: 4 }, // main road, inside branch B's range
    { distance: 1660, count: 3, spacing: 5, branch: "B" },
  ],
  boostPads: [{ distance: 1100, lateral: 0 }],
  repairKits: [
    { distance: 450, lateral: 3, branch: "A" },
    { distance: 1750, lateral: -4, branch: "B" },
    { distance: 800, lateral: 4 },
  ],
  barriers: false,
  boundary: { distance: 15 },
  checkpoints: [400, 1100, 1650, 2060],
  branches: [branchA, branchB],
  phases,
  theme: {
    sunDirection: [-0.55, -0.4, -0.73],
    sunColor: [1.0, 0.8, 0.58],
    sunIntensity: 2.0,
    skyZenith: [0.38, 0.56, 0.82],
    skyHorizon: [0.66, 0.78, 0.92],
    haze: [0.93, 0.8, 0.68],
    fogDensity: 0.0013,
    fillIntensity: 0.55,
    saturation: 1.1,
    contrast: 1.12,
    envFile: "/assets/env/kloofendal_48d_partly_cloudy_puresky_2k.hdr",
  },
  terrain: {
    size: 1200,
    resolution: 2,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    surface: "grassland",
  },
  scenery: [],
};

/** The branch-test lap length and the tuned numbers the checks read. */
export const BRANCH_TEST_LENGTH = LENGTH;
export const BRANCH_TEST_RANGES = { A: [A_FROM, A_TO], B: [B_FROM, B_TO] } as const;
