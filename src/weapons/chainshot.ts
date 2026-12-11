// Chain shot (v23, docs/PLAN-v23-tether-shadow.md 3.2): the pure maths of the span hit test and the wrap resolution.
// Two weights on a chain fly along the nose with `spanM` between them (perpendicular to the flight, kept horizontal for the
// test; the spin is only the look). Each tick the span's sweep from the previous to the current position is tested against
// every car's footprint (an oriented rectangle) inside a height window:
//   * one car in the span: it is WRAPPED (Car.applyWrap: steering locked near centre, lateral grip down, rear wheels hit, a
//     drifting car spins out);
//   * two cars in the span (side by side): both are wrapped lightly and TETHERED together (race/Tethers.ts, kind "chain");
//   * scenery or the end of the range: the chain drops on the road (ChainWeights.ts LyingChain) and wraps the first car over it.
// Items never spawn anything while a client predicts (GameContext.predicting): the server owns the chain.
// ONLINE (v23 WP5): the projectile rides in the snapshot's projectile list (kind "chainshot", owner `o`; a predicting client flies its own
// press at once and the server's takes it over: net/predictedFire.ts); the wrap is the car's `hp.wrap*` (the own car's in `me`, so the
// predicted steering clamp and grip loss run in step; every other car's as the additive `NetCar.wr` = [seconds left, steering clamp, grip],
// which near cars simulate and replicas draw as the chain round the wheels, effects/ChainWrapFx.ts); the chains lying on the road are the
// snapshot's `chains` list (net/chainNet.ts, drawn by weapons/LyingChainViews.ts; a wrap by one is the server's: one replay); the clank is
// the `chainWrap` event (car, at); the pair's rope is an ordinary "chain" tether in the tether list.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import { segmentHitsRect } from "../race/GroundHazards";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";

/** Footprint of a car for the span test: centre, heading and half extents. */
export interface CarFootprint {
  x: number;
  z: number;
  yaw: number;
  halfW: number;
  halfL: number;
}

/** Spacing (m) of the sample spans along the sweep: well under a car's width, so the sweep cannot tunnel a footprint. */
const SWEEP_STEP_M = 0.5;

/**
 * Does the span swept from centre (ax, az) to (bx, bz) touch the footprint? The span lies across the flight direction
 * (flat, `halfSpan` each side of the centre); the sweep is sampled every SWEEP_STEP_M, each sample a segment-vs-rectangle
 * test. Pure and allocation-free.
 */
export function spanHitsFootprint(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  halfSpan: number,
  f: CarFootprint,
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  // across the flight: (dz, -dx) / len; a still chain (len 0) is tested across +z
  const px = len > 1e-9 ? dz / len : 1;
  const pz = len > 1e-9 ? -dx / len : 0;
  const n = Math.max(1, Math.ceil(len / SWEEP_STEP_M));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const cx = ax + dx * t;
    const cz = az + dz * t;
    if (
      segmentHitsRect(
        cx - px * halfSpan,
        cz - pz * halfSpan,
        cx + px * halfSpan,
        cz + pz * halfSpan,
        f.x,
        f.z,
        f.yaw,
        f.halfL,
        f.halfW,
      )
    )
      return true;
  }
  return false;
}

const FOOT: CarFootprint = { x: 0, z: 0, yaw: 0, halfW: 0, halfL: 0 };

/**
 * Appends to `out` (cleared first) every car except `owner` that the span swept from `from` to `to` (world, only x / z / y
 * used, `y` = the chain's height at the end) touches: not wrecked, within `heightWindowM` of the chain's height. Sorted by
 * distance from `to`, nearest first (the pair that gets tethered is the first two). Returns the count.
 */
export function collectSpanHits(
  cars: readonly Car[],
  owner: Car,
  from: Readonly<Vector3>,
  to: Readonly<Vector3>,
  out: Car[],
): number {
  const C = TUNING.weapons.chainshot;
  out.length = 0;
  for (const car of cars) {
    if (car === owner || car.wrecked) continue;
    if (Math.abs(car.position.y - to.y) > C.heightWindowM) continue;
    const f = FOOT;
    f.x = car.position.x;
    f.z = car.position.z;
    f.yaw = Math.atan2(car.forward.x, car.forward.z);
    f.halfW = car.spec.width / 2;
    f.halfL = car.spec.length / 2;
    if (!spanHitsFootprint(from.x, from.z, to.x, to.z, C.spanM / 2, f)) continue;
    out.push(car);
  }
  if (out.length > 1) {
    const d2 = (c: Car): number => (c.position.x - to.x) ** 2 + (c.position.z - to.z) ** 2;
    out.sort((a, b) => d2(a) - d2(b));
  }
  return out.length;
}

/**
 * The first car (not `owner`, not wrecked) that a chain at `p` flying along the direction (dx, dz) would catch if it held its
 * course: ahead within the range, inside the span's reach sideways, on its level. null = none. Pure, allocation-free (the bots' dodge).
 */
export function chainThreatened(
  cars: readonly Car[],
  owner: Car,
  p: Readonly<Vector3>,
  dx: number,
  dz: number,
): Car | null {
  const C = TUNING.weapons.chainshot;
  const l = Math.hypot(dx, dz) || 1;
  const ux = dx / l;
  const uz = dz / l;
  let best: Car | null = null;
  let bestAhead = Infinity;
  for (const car of cars) {
    if (car === owner || car.wrecked) continue;
    const rx = car.position.x - p.x;
    const rz = car.position.z - p.z;
    const ahead = rx * ux + rz * uz;
    if (ahead < -1 || ahead > C.rangeM) continue;
    const lat = Math.abs(-rx * uz + rz * ux);
    if (lat > C.spanM / 2 + car.spec.width / 2) continue;
    if (Math.abs(car.position.y - p.y) > C.heightWindowM) continue;
    if (ahead < bestAhead) {
      bestAhead = ahead;
      best = car;
    }
  }
  return best;
}

/** Tether rest length of a pair `centreDist` apart (centre to centre, the hooks sit on the facing flanks): clamped to the rope range. */
export function pairRestLength(centreDist: number): number {
  const P = TUNING.weapons.chainshot.pair;
  const hookGap = Math.max(0, centreDist - 2 * P.attachSideM);
  return Math.max(P.restMinM, Math.min(P.restMaxM, hookGap));
}

/**
 * The chain caught `hits` (nearest first; flying along (dirX, dirZ)): one car is wrapped; two or more are all wrapped lightly
 * and the first two are tied together. Returns how many cars were wrapped (a shield may block one). `at` = where the chain is.
 */
export function resolveChainHit(
  ctx: GameContext,
  owner: Car,
  hits: readonly Car[],
  dirX: number,
  dirZ: number,
  at: Vector3,
): number {
  const C = TUNING.weapons.chainshot;
  const src = ctx.cars.indexOf(owner);
  const pair = hits.length >= 2;
  const spec = pair ? C.pair.wrap : C.wrap;
  const hp = pair ? C.pair.hp : C.hp;
  let wrapped = 0;
  const ok: boolean[] = [];
  for (const car of hits) {
    const w = car.applyWrap(spec, hp, dirX, dirZ, src, "chainshot");
    ok.push(w);
    if (w) {
      wrapped++;
      ctx.chainWrapAt(car, at);
    }
  }
  if (pair && ok[0] && ok[1]) tetherPair(ctx, owner, hits[0]!, hits[1]!);
  return wrapped;
}

/** Ties two wrapped cars together with a short stiff rope (kind "chain"): a hook on each car's flank facing the other. */
function tetherPair(ctx: GameContext, owner: Car, a: Car, b: Car): number {
  const P = TUNING.weapons.chainshot.pair;
  const ia = ctx.cars.indexOf(a);
  const ib = ctx.cars.indexOf(b);
  if (ia < 0 || ib < 0) return -1;
  const dx = b.position.x - a.position.x;
  const dz = b.position.z - a.position.z;
  const sideA = dx * a.right.x + dz * a.right.z >= 0 ? 1 : -1; // b is on a's right: a hooks its right flank
  const sideB = -(dx * b.right.x + dz * b.right.z) >= 0 ? 1 : -1;
  const rest = pairRestLength(Math.hypot(dx, dz));
  return ctx.tethers.attachCars(ia, ib, {
    kind: "chain",
    owner: ctx.cars.indexOf(owner),
    localA: { x: sideA * P.attachSideM, y: P.attachHeightM, z: 0 },
    localB: { x: sideB * P.attachSideM, y: P.attachHeightM, z: 0 },
    restM: rest,
    minLenM: P.restMinM,
    maxLenM: P.restMaxM,
    stiffnessNpm: P.stiffnessNpm,
    dampingNs: P.dampingNs,
    maxForceN: P.maxForceN,
    breakN: P.breakN,
    slipN: P.slipN,
    breakSlipDeg: P.breakSlipDeg,
    ttlS: P.ttlS,
    los: false,
  });
}
