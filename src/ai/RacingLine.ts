// Racing line: a minimum-curvature elastic band over the track's waypoints, as precomputed data.
// Pure and deterministic (fixed iteration count, no RNG, no `nearest`): the same TrackLayout always gives the same
// line, and it is cached per layout. Conventions as everywhere: Babylon is left-handed, Y up, heading = atan2(dx, dz),
// lateral + = right of the driving direction, so the road normal at a point with tangent heading h is (cos h, -sin h).
import { inArcRange } from "../track/arcRanges";
import { TUNING } from "../config/tuning";
import { runSync } from "../core/slicing";
import type { Sliced } from "../core/slicing";
import type { TrackLayout } from "../track/TrackLayout";
import { VIEW_PIECE } from "../track/routeViews";
import { closureKey } from "../race/CoursePhases";
import { rampPlan, wpIndex } from "./Ramps";
import type { LineRamp } from "./Ramps";

export interface RacingLine {
  /** Lateral offset from the centreline per waypoint (m, + = right). */
  readonly offset: Float64Array;
  /** World position of the line at each waypoint (y = road height of the waypoint). */
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  /** Signed horizontal curvature of the line (1/m, + = turning right), over +-curvatureSpan waypoints. */
  readonly kappa: Float64Array;
  /** Cumulative horizontal arc length along the line at each waypoint (m); s[0] = 0. */
  readonly s: Float64Array;
  /** Lap length of the line (m). */
  readonly length: number;
  /** Number of waypoints. */
  readonly n: number;
  /** The track's jump ramps (ai/Ramps): the line passes beside each one (side != 0) or goes over it (side 0). */
  readonly ramps: readonly LineRamp[];
  /** 1 where the waypoint's road is the ploughed ice lane (`TrackLayout.surfaceAt`), else 0. */
  readonly ice: Uint8Array;
  /** True when any waypoint is ice (cheap check: dry maps skip every ice branch). */
  readonly hasIce: boolean;
  /** 1 where the waypoint's road is a `puddle` range (v31 WP5), else 0, and whether any is. */
  readonly puddle: Uint8Array;
  readonly hasPuddle: boolean;
  /** The road's wetness the bots plan for on a rain map (TrackLayout.rainWetness), else 0. */
  readonly wet: number;
}

const lines = new WeakMap<TrackLayout, RacingLine>();

/** Signed Menger curvature of three points in the horizontal plane (+ = turning right, i.e. clockwise seen from above). */
function menger(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  const abx = bx - ax;
  const abz = bz - az;
  const bcx = cx - bx;
  const bcz = cz - bz;
  const cross = abz * bcx - abx * bcz; // sin(h2 - h1) > 0: heading (atan2(dx, dz)) grows = turning right
  const denom = Math.hypot(abx, abz) * Math.hypot(bcx, bcz) * Math.hypot(cx - ax, cz - az);
  return denom > 1e-9 ? (2 * cross) / denom : 0;
}

/** Uncached computation (the unit suite compares it with the cached one for determinism). */
export function computeRacingLine(track: TrackLayout): RacingLine {
  return runSync(computeRacingLineGen(track));
}

/** The racing line of `track`, cached per layout; time-sliced when run by `runSliced` (a grand lap takes ~1 s). */
export function* racingLineGen(track: TrackLayout, shared?: Map<string, unknown>): Sliced<RacingLine> {
  let line = lines.get(track);
  if (line) return line;
  // another Track of the same map (menu backdrop -> race, a restart) already solved the same problem
  // a route view (track/routeViews.ts) shares its base track's map id: the route piece and the closed lanes are part of the problem, so they are part
  // of the key (without them every view got the main road's line in the browser, where `shared` exists: bots chose a lane and drove the other)
  const piece = ((track as unknown as Record<symbol, unknown>)[VIEW_PIECE] as number | undefined) ?? 0;
  const closed = track.laneClosures && track.laneClosures.length > 0 ? closureKey(track.laneClosures) : "";
  const key = `racingLine:${track.mapId}:${track.dummySpots.length}:${track.rainWetness ?? 0}:${piece}:${closed}`;
  line = shared?.get(key) as RacingLine | undefined;
  if (!line) {
    line = yield* computeRacingLineGen(track);
    shared?.set(key, line);
  }
  lines.set(track, line);
  return line;
}

/** The racing line of `track`, cached per layout. */
export function racingLine(track: TrackLayout): RacingLine {
  return runSync(racingLineGen(track));
}

/**
 * Projected, over-relaxed Gauss-Seidel on the offsets of a closed band of `kc.length` points `h` metres apart. The line is
 * the centreline offset by o(s) along its normal, so (to first order, parametrised by the centre's arc length, with no
 * bias towards the shorter inside line) its signed curvature is
 *   kappa_j = kc_j + o''_j + kc_j^2 o_j,   o''_j = (o_{j-1} - 2 o_j + o_{j+1}) / h^2.
 * Minimises sum_j [kappa_j^2 + lengthWeight * (1 - kc_j o_j)] (curvature plus path length: a lap-time surrogate, since
 * pure minimum curvature hugs the outside of a one-sided bend and loses more in distance than it gains in speed;
 * lengthWeight ~ (1/v0) / gamma for time ~ gamma kappa^2 + 1/v0 per metre) subject to |o_j| <= lim_j: a convex
 * box-constrained least squares, solved by exact coordinate minimisation per point. A fixed sweep count, so the result
 * is deterministic. Returns a new array.
 */
function* relaxOffsets(
  kc: Float64Array,
  lim: Float64Array,
  h: number,
  start: Float64Array,
  sweeps: number,
): Sliced<Float64Array<ArrayBuffer>> {
  const m = kc.length;
  const h2 = h * h;
  const o = new Float64Array(start);
  const residual = (j: number): number =>
    kc[j]! + (o[(j - 1 + m) % m]! - 2 * o[j]! + o[(j + 1) % m]!) / h2 + kc[j]! * kc[j]! * o[j]!;
  for (let it = 0; it < sweeps; it++) {
    for (let i = 0; i < m; i++) {
      const di = -2 / h2 + kc[i]! * kc[i]!;
      // half the gradient: the length term is lengthWeight * (-kc * o)
      const g =
        residual((i - 1 + m) % m) / h2 +
        residual(i) * di +
        residual((i + 1) % m) / h2 -
        0.5 * TUNING.ai.line.lengthWeight * kc[i]!;
      const hh = 2 / (h2 * h2) + di * di;
      const v = o[i]! - (TUNING.ai.line.relax * g) / hh;
      o[i] = v < -lim[i]! ? -lim[i]! : v > lim[i]! ? lim[i]! : v;
    }
    yield undefined; // a safe point per sweep (ms on a grand lap)
  }
  return o;
}

/** Where the exact-curvature refinement works: the centreline points and normals, the offset bounds, the spacing. */
interface Band {
  cx: Float64Array;
  cz: Float64Array;
  nx: Float64Array;
  nz: Float64Array;
  lo: Float64Array;
  hi: Float64Array;
  h: number;
}

/**
 * Sequential linearisation (Gauss-Newton) of the exact curvature. The first-order model of `relaxOffsets` is inaccurate
 * at offsets of several metres, so around the current line the exact signed curvature of three neighbouring points (a
 * Menger curvature with a finite-difference Jacobian of three entries per point) is linearised, the increment is
 * solved by projected Gauss-Seidel with the total offset kept in [lo, hi] (a pinned point has lo = hi) and each step
 * within +-maxStep, and applied; repeated until the largest change is under `tolerance` metres or `rounds`.
 * The cost is sum_j kappa_j^2 + beta * (path length / h). Deterministic: fixed counts and thresholds.
 */
function* refineExact(
  o: Float64Array<ArrayBuffer>,
  band: Band,
  beta: number,
  rounds: number,
  relax: number,
): Sliced<void> {
  const cfg = TUNING.ai.line;
  const { cx, cz, nx, nz, lo: blo, hi: bhi, h } = band;
  const n = o.length;
  const px = new Float64Array(n);
  const pz = new Float64Array(n);
  const r = new Float64Array(n);
  const ja = new Float64Array(n); // d kappa_j / d o_{j-1}
  const jb = new Float64Array(n); // ... / d o_j
  const jc = new Float64Array(n); // ... / d o_{j+1}
  const lg = new Float64Array(n); // d (path length) / d o_i
  const d = new Float64Array(n);
  const EPS = 1e-4;
  const kap = (j: number, dm: number, d0: number, dp: number): number => {
    const jm = (j - 1 + n) % n;
    const jp = (j + 1) % n;
    const am = o[jm]! + dm;
    const a0 = o[j]! + d0;
    const ap = o[jp]! + dp;
    return menger(
      cx[jm]! + am * nx[jm]!,
      cz[jm]! + am * nz[jm]!,
      cx[j]! + a0 * nx[j]!,
      cz[j]! + a0 * nz[j]!,
      cx[jp]! + ap * nx[jp]!,
      cz[jp]! + ap * nz[jp]!,
    );
  };
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < n; i++) {
      px[i] = cx[i]! + o[i]! * nx[i]!;
      pz[i] = cz[i]! + o[i]! * nz[i]!;
    }
    for (let j = 0; j < n; j++) {
      r[j] = kap(j, 0, 0, 0);
      ja[j] = (kap(j, EPS, 0, 0) - r[j]!) / EPS;
      jb[j] = (kap(j, 0, EPS, 0) - r[j]!) / EPS;
      jc[j] = (kap(j, 0, 0, EPS) - r[j]!) / EPS;
    }
    for (let i = 0; i < n; i++) {
      const im = (i - 1 + n) % n;
      const ip = (i + 1) % n;
      const ux = px[i]! - px[im]!;
      const uz = pz[i]! - pz[im]!;
      const vx = px[ip]! - px[i]!;
      const vz = pz[ip]! - pz[i]!;
      const ul = Math.hypot(ux, uz) || 1;
      const vl = Math.hypot(vx, vz) || 1;
      lg[i] = nx[i]! * (ux / ul - vx / vl) + nz[i]! * (uz / ul - vz / vl);
    }
    d.fill(0);
    for (let sweep = 0; sweep < cfg.outerSweeps; sweep++) {
      for (let i = 0; i < n; i++) {
        const im = (i - 1 + n) % n;
        const ip = (i + 1) % n;
        const rm = r[im]! + ja[im]! * d[(im - 1 + n) % n]! + jb[im]! * d[im]! + jc[im]! * d[i]!;
        const r0 = r[i]! + ja[i]! * d[im]! + jb[i]! * d[i]! + jc[i]! * d[ip]!;
        const rp = r[ip]! + ja[ip]! * d[i]! + jb[ip]! * d[ip]! + jc[ip]! * d[(ip + 1) % n]!;
        // half the gradient: the three residuals that contain d_i, plus the length term
        const g = rm * jc[im]! + r0 * jb[i]! + rp * ja[ip]! + (0.5 * beta * lg[i]!) / h;
        const hh = jc[im]! * jc[im]! + jb[i]! * jb[i]! + ja[ip]! * ja[ip]!;
        const v = d[i]! - (relax * g) / (hh + 1e-12);
        const lo = Math.max(blo[i]! - o[i]!, -cfg.maxStep);
        const hi = Math.min(bhi[i]! - o[i]!, cfg.maxStep);
        d[i] = v < lo ? lo : v > hi ? hi : v;
      }
    }
    let change = 0;
    for (let i = 0; i < n; i++) {
      change = Math.max(change, Math.abs(d[i]!));
      o[i] = o[i]! + d[i]!;
    }
    if (change < cfg.tolerance) break;
    yield undefined;
  }
}

/** A corner of the centreline: a run of waypoints with |kappa| above 1/250 m (gaps up to 3 bridged). */
export interface Corner {
  start: number;
  end: number;
  /** The middle of the stretch within 5% of the run's peak curvature. */
  peak: number;
  /** +1 = right turn (the inside is the right, + offsets), -1 = left. */
  side: 1 | -1;
  /** Total turning (radians, the sum of |kappa|: an S counts both of its bends). */
  turning: number;
  /** Net signed turning (radians, + = right): well below `turning` when the run reverses direction (an S-bend). */
  netTurning: number;
  /** The largest |kappa| in the run (1/m). */
  peakKappa: number;
}

/** The corners of `track`'s centreline with at least `minTurningDeg` degrees of turning, in lap order. */
export function findCorners(track: TrackLayout, minTurningDeg: number): Corner[] {
  const w = track.waypoints;
  const n = w.length;
  const k = TUNING.ai.line.curvatureSpan;
  const h = track.length / n;
  const kappa = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = w[(i - k + n) % n]!;
    const b = w[i]!;
    const c = w[(i + k) % n]!;
    kappa[i] = menger(a.x, a.z, b.x, b.z, c.x, c.z);
  }
  const hot = (i: number): boolean => Math.abs(kappa[((i % n) + n) % n]!) > 1 / 250;
  let first = 0;
  while (first < n && hot(first)) first++; // start scanning outside any run
  const out: Corner[] = [];
  let i = first;
  const stop = first + n;
  while (i < stop) {
    if (!hot(i)) {
      i++;
      continue;
    }
    const start = i;
    let last = i;
    let gap = 0;
    while (i < stop && gap <= 3) {
      if (hot(i)) {
        last = i;
        gap = 0;
      } else gap++;
      i++;
    }
    let turning = 0;
    let max = 0;
    let signed = 0;
    for (let j = start; j <= last; j++) {
      const kj = kappa[j % n]!;
      turning += Math.abs(kj) * h;
      signed += kj;
      max = Math.max(max, Math.abs(kj));
    }
    if (turning < (minTurningDeg * Math.PI) / 180) continue;
    const plateau: number[] = [];
    for (let j = start; j <= last; j++) if (Math.abs(kappa[j % n]!) >= 0.95 * max) plateau.push(j);
    const peak = plateau[Math.floor(plateau.length / 2)]!;
    out.push({
      start: start % n,
      end: last % n,
      peak: peak % n,
      side: signed > 0 ? 1 : -1,
      turning,
      netTurning: signed * h,
      peakKappa: max,
    });
  }
  return out;
}

export function* computeRacingLineGen(track: TrackLayout): Sliced<RacingLine> {
  const cfg = TUNING.ai.line;
  const wps = track.waypoints;
  const n = wps.length;
  const cx = new Float64Array(n);
  const cy = new Float64Array(n);
  const cz = new Float64Array(n);
  const nx = new Float64Array(n); // road normal (right of the driving direction)
  const nz = new Float64Array(n);
  const lim = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = wps[i]!;
    cx[i] = w.x;
    cy[i] = w.y;
    cz[i] = w.z;
    const a = wps[(i - 1 + n) % n]!;
    const b = wps[(i + 1) % n]!;
    const tx = b.x - a.x;
    const tz = b.z - a.z;
    const len = Math.hypot(tx, tz) || 1;
    nx[i] = tz / len; // right of forward (tx, tz) in this left-handed frame
    nz[i] = -tx / len;
    // a bridge with a lineMargin (a corner runs straight onto it): more room from its parapets
    let extra = 0;
    for (const r of track.bridges)
      if (r.lineMargin && inArcRange((i * track.length) / n, r, track.length)) extra = Math.max(extra, r.lineMargin);
    lim[i] = Math.max(0, track.halfWidthAt(i) - cfg.margin - extra);
  }

  // The line is the centreline offset by o(s) along its normal, so (to first order, parametrised by the centre's
  // arc length, no bias towards the shorter inside line) its signed curvature is
  //   kappa_j = kc_j + o''_j + kc_j^2 o_j,   o''_j = (o_{j-1} - 2 o_j + o_{j+1}) / h^2.
  // Minimise sum_j [kappa_j^2 + lengthWeight * (1 - kc_j o_j)] (curvature plus path length: a lap-time surrogate, since
  // pure minimum curvature hugs the outside of a one-sided bend and loses more in distance than it gains in speed;
  // lengthWeight ~ (1/v0) / gamma for time ~ gamma kappa^2 + 1/v0 per metre) subject to |o_j| <= lim_j: a convex box-constrained least squares, solved by exact
  // coordinate minimisation per point (projected Gauss-Seidel, over-relaxed, a fixed number of sweeps so the result is
  // deterministic).
  const kc = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    const a = (j - 1 + n) % n;
    const c = (j + 1) % n;
    kc[j] = menger(cx[a]!, cz[a]!, cx[j]!, cz[j]!, cx[c]!, cz[c]!);
  }
  // The biharmonic problem converges slowly with plain sweeps on a long lap, so it is solved coarse to fine: each
  // level runs on every 2^k-th point (kc sampled, lim the smaller of the points it covers), and its result is
  // interpolated as the start of the next finer one.
  let o: Float64Array<ArrayBuffer> = new Float64Array(0);
  for (let level = cfg.levels - 1; level >= 0; level--) {
    const m = Math.max(8, Math.round(n / 2 ** level));
    const idx = (k: number): number => (k * n) / m; // fractional waypoint index of coarse point k
    const kcL = new Float64Array(m);
    const limL = new Float64Array(m);
    for (let k = 0; k < m; k++) {
      const f = idx(k);
      const i0 = Math.floor(f) % n;
      const t = f - Math.floor(f);
      kcL[k] = kc[i0]! + (kc[(i0 + 1) % n]! - kc[i0]!) * t;
      let l = Infinity;
      const half = Math.max(1, Math.floor(n / m / 2));
      for (let d = -half; d <= half; d++) l = Math.min(l, lim[(((Math.round(f) + d) % n) + n) % n]!);
      limL[k] = l;
    }
    const start = new Float64Array(m);
    if (o.length > 0) {
      const mp = o.length;
      for (let k = 0; k < m; k++) {
        const f = (k * mp) / m;
        const i0 = Math.floor(f) % mp;
        const t = f - Math.floor(f);
        start[k] = o[i0]! + (o[(i0 + 1) % mp]! - o[i0]!) * t;
      }
    }
    o = yield* relaxOffsets(kcL, limL, track.length / m, start, level === 0 ? cfg.iterations : cfg.levelIterations);
  }

  // Pins, the classic racing line: in every corner of at least `apexMinTurning` degrees the line touches the inside
  // margin at the apex (`lateApex` metres past the curvature peak) and the outside margin `turnInMetres` before the
  // corner and after it (unless another corner is that close: S-bends are left to swing from apex to apex). The
  // smoothest line through the pins is then found, so the minimum-curvature result is out-in-out and not hugging.
  const lo = new Float64Array(n);
  const hi = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    lo[i] = -lim[i]!;
    hi[i] = lim[i]!;
  }
  const h = track.length / n;
  const kPin = 1 / cfg.pinRadius;
  const corners = findCorners(track, cfg.apexMinTurning).filter((c) => c.peakKappa >= kPin);
  const pinned: number[] = [];
  const at = (i: number): number => ((i % n) + n) % n;
  // Parked dummy cars are solid and sit on the road: cap the line to the side of each one that has more room. The cap is
  // the clearance (dummy half width, widest racer half width, a gap) over `dummyFlat` metres either side, then opens at
  // `dummyOpen` m of offset per metre, so the cap is a smooth lane change and not a wall (the solver would not smooth a wall).
  const dReach = Math.ceil((cfg.dummyFlat + 2 * (track.halfWidth + 2)) / cfg.dummyOpen / h);
  for (const d of track.dummySpots) {
    const nr = track.nearest(d.position);
    const side = nr.lateral >= 0 ? 1 : -1;
    for (let m = -dReach; m <= dReach; m++) {
      const i = at(nr.index + m);
      const open = cfg.dummyOpen * Math.max(0, Math.abs(m) * h - cfg.dummyFlat);
      if (side > 0) hi[i] = Math.max(lo[i]!, Math.min(hi[i]!, nr.lateral - cfg.dummyClearance + open));
      else lo[i] = Math.min(hi[i]!, Math.max(lo[i]!, nr.lateral + cfg.dummyClearance - open));
    }
  }
  // Jump ramps (ai/Ramps, docs/AI.md "Ramps"): a ramp the line passes is a wall at its side edge plus the clearance, in
  // full from alongMarginM before the run-up to alongMarginM past its end, then opening at `openRate` (like a dummy). A
  // ramp that leaves no room either side is driven over on its centre line, from the run-up to the end of the landing
  // zone (straight: the line does not turn in the air), and opens the same way outside.
  const R = TUNING.ai.ramps;
  const plan = rampPlan(track);
  for (const r of plan.ramps) {
    const a = r.from - R.alongMarginM;
    const b = (r.side === 0 ? Math.max(r.to, r.landTo) : r.to) + R.alongMarginM;
    const reachM = (2 * (track.halfWidth + 4)) / R.openRate;
    for (let d = a - reachM; d <= b + reachM + 1e-9; d += h) {
      const i = wpIndex(track, d);
      const open = R.openRate * Math.max(0, a - d, d - b);
      if (r.side > 0) lo[i] = Math.min(hi[i]!, Math.max(lo[i]!, r.right + R.clearanceM - open));
      else if (r.side < 0) hi[i] = Math.max(lo[i]!, Math.min(hi[i]!, r.left - R.clearanceM + open));
      else {
        const c = Math.max(-lim[i]!, Math.min(lim[i]!, r.spec.lateral));
        lo[i] = Math.min(hi[i]!, Math.max(lo[i]!, c - open));
        hi[i] = Math.max(lo[i]!, Math.min(hi[i]!, c + open));
      }
    }
  }
  // Closed lane spans of a course phase (a route view built for one, track/routeViews.ts): a wall at the span's edge on the
  // side with more room plus the clearance, in full along the span and opening like a dummy's cap beyond it.
  for (const c of track.laneClosures ?? []) {
    const reachM = (2 * (track.halfWidth + 4)) / cfg.dummyOpen;
    for (let d = c.from - reachM; d <= c.to + reachM + 1e-9; d += h) {
      const i = wpIndex(track, d);
      const open = cfg.dummyOpen * Math.max(0, c.from - d, d - c.to);
      const rightRoom = lim[i]! - c.lateralTo;
      const leftRoom = c.lateralFrom + lim[i]!;
      if (rightRoom >= leftRoom)
        lo[i] = Math.min(hi[i]!, Math.max(lo[i]!, c.lateralTo + TUNING.phases.lineClearM - open));
      else hi[i] = Math.max(lo[i]!, Math.min(hi[i]!, c.lateralFrom - TUNING.phases.lineClearM + open));
    }
  }
  const near = (i: number, c: Corner): boolean => {
    // is waypoint i within the corner, or `margin` waypoints of it?
    const m = Math.ceil((cfg.turnInMetres * 2) / h);
    const len = at(c.end - c.start);
    const rel = at(i - (c.start - m));
    return rel <= len + 2 * m;
  };
  for (const c of corners) {
    const a = at(c.peak + Math.round(cfg.lateApex / h));
    lo[a] = hi[a] = Math.max(lo[a]!, Math.min(hi[a]!, c.side * lim[a]!));
    pinned.push(a);
  }
  const reach = Math.round(cfg.turnInMetres / h);
  for (const c of corners) {
    for (const i of [at(c.start - reach), at(c.end + reach)]) {
      if (corners.some((o) => o !== c && near(i, o))) continue;
      lo[i] = hi[i] = Math.max(lo[i]!, Math.min(hi[i]!, -c.side * lim[i]!));
      pinned.push(i);
    }
  }
  pinned.sort((p, q) => p - q);
  // start the solve from smooth ramps between consecutive pins (cosine ease), elsewhere from the relaxation
  for (let q = 0; q < pinned.length; q++) {
    const pa = pinned[q]!;
    const pb = pinned[(q + 1) % pinned.length]!;
    if (pa === pb) continue;
    const len = at(pb - pa);
    for (let m = 0; m <= len; m++) {
      const t = m / len;
      o[at(pa + m)] = lo[pa]! + (lo[pb]! - lo[pa]!) * ((1 - Math.cos(Math.PI * t)) / 2);
    }
  }
  for (let i = 0; i < n; i++) o[i] = Math.max(lo[i]!, Math.min(hi[i]!, o[i]!));
  yield* refineExact(o, { cx, cz, nx, nz, lo, hi, h }, cfg.lengthWeight, cfg.outer, cfg.relax);

  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = cx[i]! + o[i]! * nx[i]!;
    z[i] = cz[i]! + o[i]! * nz[i]!;
    y[i] = cy[i]!;
  }
  const kappa = new Float64Array(n);
  const k = cfg.curvatureSpan;
  for (let i = 0; i < n; i++) {
    const a = (i - k + n) % n;
    const c = (i + k) % n;
    kappa[i] = menger(x[a]!, z[a]!, x[i]!, z[i]!, x[c]!, z[c]!);
  }
  const s = new Float64Array(n);
  for (let i = 1; i < n; i++) s[i] = s[i - 1]! + Math.hypot(x[i]! - x[i - 1]!, z[i]! - z[i - 1]!);
  const length = s[n - 1]! + Math.hypot(x[0]! - x[n - 1]!, z[0]! - z[n - 1]!);
  const ice = new Uint8Array(n);
  const puddle = new Uint8Array(n);
  let hasIce = false;
  let hasPuddle = false;
  for (let i = 0; i < n; i++) {
    const kind = track.surfaceAt((i * track.length) / n);
    if (kind === "ice") {
      ice[i] = 1;
      hasIce = true;
    } else if (kind === "puddle") {
      puddle[i] = 1;
      hasPuddle = true;
    }
  }
  return {
    offset: o,
    x,
    y,
    z,
    kappa,
    s,
    length,
    n,
    ramps: plan.ramps,
    ice,
    hasIce,
    puddle,
    hasPuddle,
    wet: track.rainWetness ?? 0,
  };
}

/** Index `metres` (along the line, wrapping) ahead of `index`; at least one waypoint ahead. */
export function lineIndexAhead(line: RacingLine, index: number, metres: number): number {
  const n = line.n;
  const spacing = line.length / n;
  return (((index + Math.max(1, Math.round(metres / spacing))) % n) + n) % n;
}
