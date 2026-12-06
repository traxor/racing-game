// Taper marks: where the road width changes by more than MIN_WIDTH_CHANGE, the road shader paints chevron hatching
// over the strip that appears / disappears (TrackShadingPlugin). Pure maths over the spline, no Babylon.
//
// A mark is described from its NARROW end: origin on the centreline, the unit tangent pointing to the wide end, the
// taper length, both half-widths and a curvature so the shader can follow a gently curved taper:
// the centreline at distance a along the tangent is offset by curvature * a^2 / 2 along right = (tz, -tx).
import type { TrackSpline } from "./TrackSpline";

/** Full road width change (metres) above which a taper gets markings. */
export const MIN_WIDTH_CHANGE = 2;
/** The road shader's array size (TrackShadingPlugin); extra marks are dropped (the smallest changes first). */
export const MAX_TAPER_MARKS = 16;

export interface TaperMark {
  x: number;
  y: number;
  z: number;
  /** Unit tangent (xz) from the narrow end towards the wide end. */
  tx: number;
  tz: number;
  length: number;
  hwNarrow: number;
  hwWide: number;
  /** Signed curvature along right = (tz, -tx), 1/m. */
  curvature: number;
}

type SplineLike = Pick<TrackSpline, "count" | "ds" | "px" | "py" | "pz" | "tx" | "tz" | "hw">;

/** Finds the width tapers of a spline (monotonic runs of hw whose half-width change exceeds MIN_WIDTH_CHANGE / 2). */
export function findTaperMarks(sp: SplineLike, minWidthChange = MIN_WIDTH_CHANGE): TaperMark[] {
  const K = sp.count;
  const EPS = 1e-4;
  const dir = (i: number): number => {
    const d = sp.hw[(i + 1) % K]! - sp.hw[i % K]!;
    return d > EPS ? 1 : d < -EPS ? -1 : 0;
  };
  // start the scan at a frame where the width is not changing, so no run straddles the scan start
  let i0 = -1;
  for (let i = 0; i < K; i++) {
    if (dir(i) === 0) {
      i0 = i;
      break;
    }
  }
  if (i0 < 0) return [];
  const runs: { a: number; b: number }[] = []; // frame indices (unwrapped, a < b): hw changes monotonically a..b
  let start = -1;
  let sign = 0;
  for (let n = 0; n <= K; n++) {
    const i = i0 + n;
    const d = n < K ? dir(i) : 0;
    if (start >= 0 && d !== sign) {
      runs.push({ a: start, b: i });
      start = -1;
    }
    if (start < 0 && d !== 0) {
      start = i;
      sign = d;
    }
  }
  const marks: TaperMark[] = [];
  for (const run of runs) {
    let { a, b } = run;
    const h0 = sp.hw[a % K]!;
    const h1 = sp.hw[b % K]!;
    // trim the flat ends (the spline eases in and out, and overshoots a few cm around a section)
    const tol = 0.02 + 0.01 * Math.abs(h1 - h0);
    while (a < b && Math.abs(sp.hw[(a + 1) % K]! - h0) < tol) a++;
    while (b > a && Math.abs(sp.hw[(b - 1) % K]! - h1) < tol) b--;
    const ha = sp.hw[a % K]!;
    const hb = sp.hw[b % K]!;
    // (a 0.1 m allowance: the spline overshoots a few cm, and a 1 m half-width step must not count as more than 2 m)
    if (Math.abs(hb - ha) * 2 <= minWidthChange + 0.1) continue;
    const [n, w] = ha < hb ? [a % K, b % K] : [b % K, a % K];
    const fwd = ha < hb ? 1 : -1; // tangent direction from narrow to wide
    const tx0 = sp.tx[n]! * fwd;
    const tz0 = sp.tz[n]! * fwd;
    const l = Math.hypot(tx0, tz0) || 1;
    const tx = tx0 / l;
    const tz = tz0 / l;
    const dx = sp.px[w]! - sp.px[n]!;
    const dz = sp.pz[w]! - sp.pz[n]!;
    const along = dx * tx + dz * tz;
    const lat = dx * tz - dz * tx;
    marks.push({
      x: sp.px[n]!,
      y: sp.py[n]!,
      z: sp.pz[n]!,
      tx,
      tz,
      length: along,
      hwNarrow: Math.min(ha, hb),
      hwWide: Math.max(ha, hb),
      curvature: along > 1 ? (2 * lat) / (along * along) : 0,
    });
  }
  if (marks.length > MAX_TAPER_MARKS) {
    marks.sort((p, q) => q.hwWide - q.hwNarrow - (p.hwWide - p.hwNarrow));
    marks.length = MAX_TAPER_MARKS;
  }
  return marks;
}

/** Packs marks into the shader's vec4 array: per mark (x, z, tx, tz), (length, hwNarrow, hwWide, curvature),
 *  (y, 0, 0, 0); unused slots are zero (length 0 = skipped). */
export function packTaperMarks(marks: readonly TaperMark[]): Float32Array {
  const out = new Float32Array(MAX_TAPER_MARKS * 12);
  marks.slice(0, MAX_TAPER_MARKS).forEach((m, i) => {
    out.set([m.x, m.z, m.tx, m.tz, m.length, m.hwNarrow, m.hwWide, m.curvature, m.y, 0, 0, 0], i * 12);
  });
  return out;
}
