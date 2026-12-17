// Unit suites: the tutorial's parked-car pool (tutorial/parkedPool.ts) and the motion mask's cull test (effects/CarMotionMask.ts).
import { maskCarVisible, mergeProxyParts, packMatrix, planarShadowToArray } from "../effects/CarMotionMask";
import { TRAINING_GROUNDS } from "../maps/trainingGrounds";
import { TrackSpline } from "../track/TrackSpline";
import { PARKED_BEHIND_M, PARKED_POOL_SIZE, ParkedPool, parkedShown } from "../tutorial/parkedPool";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DIST = TRAINING_GROUNDS.dummies.map((d) => d.distance);
const LAP = new TrackSpline(TRAINING_GROUNDS.controlPoints, TRAINING_GROUNDS.halfWidth).length;
const AHEAD_M = 350;

/** Every spot in [s - BEHIND, s + AHEAD] stands under exactly one pool car. */
function covered(pool: ParkedPool, s: number): string | null {
  const used = new Set<number>();
  for (let c = 0; c < pool.size; c++) {
    const sp = pool.spotOf[c]!;
    if (used.has(sp)) return `spot ${sp} under two cars at s=${s}`;
    used.add(sp);
  }
  for (let i = 0; i < DIST.length; i++)
    if (DIST[i]! >= s - PARKED_BEHIND_M && DIST[i]! <= s + AHEAD_M && !used.has(i))
      return `spot ${i} (${DIST[i]!.toFixed(0)} m) empty at s=${s}`;
  return null;
}

function pool(r: UnitRecorder): void {
  const p = new ParkedPool(DIST);
  r.eq("27 spots, ten cars", [DIST.length, p.size], [27, PARKED_POOL_SIZE]);
  let bad: string | null = null;
  let worstStep = 0;
  let moves = 0;
  for (let s = 0; s <= LAP && !bad; s += 5) {
    const m = p.update(s, null);
    moves += m;
    worstStep = Math.max(worstStep, m);
    bad = covered(p, s);
  }
  r.ok(
    "every spot in [s - 260, s + 350] has a car, one car per spot, along the lap in 5 m steps",
    bad === null,
    bad ?? "ok",
  );
  r.ok("5 m of driving moves at most 3 cars (spots at one distance move together)", worstStep <= 3, String(worstStep));
  r.ok("a lap moves each spot at most once", moves <= DIST.length, `${moves} moves`);

  // going backward gives the same answer as arriving forward
  const fwd = new ParkedPool(DIST);
  const back = new ParkedPool(DIST);
  back.update(LAP, null);
  let same = true;
  for (let s = LAP; s >= 0; s -= 5) {
    back.update(s, null);
    fwd.update(0, null);
    const direct = new ParkedPool(DIST);
    direct.update(s, null);
    for (let c = 0; c < back.size; c++) if (back.spotOf[c] !== direct.spotOf[c]) same = false;
  }
  r.ok("driving back down the lap leaves the same cars on the same spots as a fresh pool at that distance", same);

  // the playground: the ten largest distances are all occupied once the player is there
  const top = DIST.map((d, i) => [d, i] as const)
    .sort((a, b) => b[0] - a[0])
    .slice(0, PARKED_POOL_SIZE)
    .map((e) => e[1])
    .sort((a, b) => a - b);
  const pg = new ParkedPool(DIST);
  let all = true;
  for (let s = Math.min(...top.map((i) => DIST[i]!)) - AHEAD_M + 25; s <= LAP; s += 5) {
    pg.update(s, null);
    const got = Array.from(pg.spotOf).sort((a, b) => a - b);
    if (got.join() !== top.join()) all = false;
  }
  r.ok("the playground: all ten parked cars stand there from 325 m before it to the line", all);

  // move callbacks name a car and its new spot; place() reports every car
  const q = new ParkedPool(DIST);
  const seen: number[][] = [];
  q.update(DIST[5]! + 10, (c, sp) => seen.push([c, sp]));
  r.ok(
    "update reports each moved car with its new spot",
    seen.length > 0 && seen.every(([c, sp]) => q.spotOf[c!] === sp),
    JSON.stringify(seen),
  );
  const placed: number[] = [];
  q.place(0, (c) => placed.push(c));
  r.eq("place reports every car", placed.sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

  const small = new ParkedPool([300, 100, 200], 10);
  r.eq(
    "fewer spots than the pool: one car per spot, in distance order",
    [small.size, Array.from(small.spotOf)],
    [3, [1, 2, 0]],
  );
  small.update(5000, null);
  r.eq("... and the window does not move", Array.from(small.spotOf), [1, 2, 0]);
}

function hysteresis(r: UnitRecorder): void {
  r.ok("shown below 300 m, hidden above 320 m", parkedShown(false, 299 * 299) && !parkedShown(true, 321 * 321));
  r.ok("between 300 and 320 m it keeps its state", parkedShown(true, 310 * 310) && !parkedShown(false, 310 * 310));
}

// planes of a camera at the origin looking down +z with a 90 degree view and far 1000: inward normals
const H = Math.SQRT1_2;
const PLANES = [H, 0, H, 0, -H, 0, H, 0, 0, H, H, 0, 0, -H, H, 0, 0, 0, 1, 0, 0, 0, -1, 1000];

function mask(r: UnitRecorder): void {
  const vis = (x: number, y: number, z: number, planes: ArrayLike<number> | null = PLANES): boolean =>
    maskCarVisible(x, y, z, 0, 0, 0, planes);
  r.ok("in front, close: drawn", vis(0, 0, 30));
  r.ok("150 m away is the limit (distance only, planes off)", vis(0, 0, 149, null) && !vis(0, 0, 151, null));
  r.ok("straight behind the camera: skipped", !vis(0, 0, -40));
  r.ok("its 8 m sphere still touching the view from outside: drawn", vis(-10, 0, 5) && vis(5, 0, -5));
  r.ok("well beside the view: skipped", !vis(-60, 0, 20) && !vis(60, 0, 20));
  r.ok("above and below the view: skipped", !vis(0, 80, 20) && !vis(0, -80, 20));
  r.ok("no planes: distance only", vis(0, 0, -40, null));
  r.ok(
    "a larger radius widens the test",
    maskCarVisible(-12, 0, 5, 0, 0, 0, PLANES, 150, 20) && !maskCarVisible(-12, 0, 5, 0, 0, 0, PLANES, 150, 4),
  );
}

function maskBatch(r: UnitRecorder): void {
  // two parts: a triangle shifted by (10, 0, 0) and a triangle left alone, row-vector matrices
  const shift = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1];
  const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const tri = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  const merged = mergeProxyParts([
    { positions: tri, indices: [0, 1, 2], matrix: shift },
    { positions: tri, indices: [0, 1, 2, 2], matrix: id }, // a stray index is dropped
  ]);
  r.eq("merge: vertices", merged.positions.length, 18);
  r.eq("merge: translated vertex", [merged.positions[3], merged.positions[4], merged.positions[5]], [11, 0, 0]);
  r.eq("merge: indices offset per part", Array.from(merged.indices), [0, 1, 2, 3, 4, 5]);
  const empty = mergeProxyParts([]);
  r.ok("merge: nothing in, nothing out", empty.positions.length === 0 && empty.indices.length === 0);

  // planar shadow: a point 2 m above the ground, sun leaning to +x, lands on y0 along the light
  const S = new Float32Array(16);
  planarShadowToArray(0.6, -0.8, 0, 1, S);
  const p = [3, 3, 5];
  const q = [0, 1, 2].map((c) => p[0]! * S[c]! + p[1]! * S[4 + c]! + p[2]! * S[8 + c]! + S[12 + c]!);
  r.ok("shadow: lands on the ground plane", Math.abs(q[1]! - 1) < 1e-6);
  r.ok("shadow: moves along the light", Math.abs(q[0]! - (3 + (0.6 / 0.8) * 2)) < 1e-6 && Math.abs(q[2]! - 5) < 1e-6);

  const buf = new Float32Array(48);
  packMatrix(buf, 2, shift);
  r.eq("pack: slot 2 holds the matrix", [buf[32], buf[44], buf[47], buf[0]], [1, 10, 1, 0]);
}

export function parkedPoolSuites(): UnitSuite[] {
  return [
    { name: "unit: tutorial parked pool", run: (r) => pool(r) },
    { name: "unit: parked car hide hysteresis", run: (r) => hysteresis(r) },
    { name: "unit: motion mask cull", run: (r) => mask(r) },
    { name: "unit: motion mask batch", run: (r) => maskBatch(r) },
  ];
}
