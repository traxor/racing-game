// Geometry helpers for scripts/city-osm.mjs (real metres, x = east, y = north): polygons, fits, strip cuts.

export function area(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

export function convexHull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const q of p) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
    lo.push(q);
  }
  const up = [];
  for (const q of p.reverse()) {
    while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop();
    up.push(q);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/** Minimum-area oriented rectangle: centre, angle th (radians from +x) of the longer side, half extents ha (along) / hb. */
export function minRect(pts) {
  const hull = convexHull(pts);
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const [x0, y0] = hull[i];
    const [x1, y1] = hull[(i + 1) % hull.length];
    const th = Math.atan2(y1 - y0, x1 - x0);
    const c = Math.cos(th);
    const s = Math.sin(th);
    let a0 = Infinity,
      a1 = -Infinity,
      b0 = Infinity,
      b1 = -Infinity;
    for (const [x, y] of hull) {
      const a = x * c + y * s;
      const b = -x * s + y * c;
      a0 = Math.min(a0, a);
      a1 = Math.max(a1, a);
      b0 = Math.min(b0, b);
      b1 = Math.max(b1, b);
    }
    const A = (a1 - a0) * (b1 - b0);
    if (!best || A < best.A) {
      const ca = (a0 + a1) / 2;
      const cb = (b0 + b1) / 2;
      best = { A, cx: ca * c - cb * s, cy: ca * s + cb * c, th, ha: (a1 - a0) / 2, hb: (b1 - b0) / 2 };
    }
  }
  if (best.hb > best.ha) best = { ...best, th: best.th + Math.PI / 2, ha: best.hb, hb: best.ha };
  return best;
}

/** Clip a polygon to the half-plane n . p <= d (Sutherland-Hodgman). */
export function clipHalf(poly, nx, ny, d) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = a[0] * nx + a[1] * ny - d;
    const db = b[0] * nx + b[1] * ny - d;
    if (da <= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/** Douglas-Peucker on an open polyline. `keep`: indices that must survive. */
export function simplify(pts, eps, keep = new Set()) {
  if (pts.length < 3) return pts;
  const k = new Uint8Array(pts.length);
  k[0] = k[pts.length - 1] = 1;
  for (const i of keep) k[i] = 1;
  const stack = [];
  let prev = 0;
  for (let i = 1; i < pts.length; i++)
    if (k[i]) {
      stack.push([prev, i]);
      prev = i;
    }
  while (stack.length) {
    const [i, j] = stack.pop();
    const [ax, ay] = pts[i];
    const [bx, by] = pts[j];
    const L = Math.hypot(bx - ax, by - ay) || 1;
    let worst = -1,
      wd = 0;
    for (let q = i + 1; q < j; q++) {
      const d = Math.abs((bx - ax) * (ay - pts[q][1]) - (ax - pts[q][0]) * (by - ay)) / L;
      if (d > wd) {
        wd = d;
        worst = q;
      }
    }
    if (wd > eps) {
      k[worst] = 1;
      stack.push([i, worst], [worst, j]);
    }
  }
  return pts.filter((_, q) => k[q]);
}

export function pointInPoly(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function segDist(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax,
    dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** Distance from (x, y) to the open polyline `pts`. */
export function polyDist(pts, x, y) {
  let d = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) d = Math.min(d, segDist(x, y, pts[i], pts[i + 1]));
  return d;
}

// ------------------------------------------------------------------ strip cuts

/**
 * A strip cut: a band across the whole map, `width` real metres wide, centred on the line through `c` with unit normal
 * n = (sin bearing, cos bearing). The map `collapse` removes it: p - sum over bands of clamp(d + w/2, 0, w) n with
 * d = n . (p - c). Everything beyond a band moves back by its width along the normal, everything inside lands on the
 * band's near edge (zero width), so the map is continuous and a road crossing the band stays connected.
 */
export function makeCuts(cuts, toXY) {
  return cuts.map((c) => {
    const b = (c.normalDeg * Math.PI) / 180;
    const [cx, cy] = toXY(c.center[0], c.center[1]);
    return { ...c, nx: Math.sin(b), ny: Math.cos(b), cx, cy, w: c.width };
  });
}
export const cutDist = (c, x, y) => (x - c.cx) * c.nx + (y - c.cy) * c.ny;

export function collapse(cuts, [x, y]) {
  let px = x,
    py = y;
  for (const c of cuts) {
    const d = cutDist(c, x, y);
    const t = Math.min(c.w, Math.max(0, d + c.w / 2));
    px -= t * c.nx;
    py -= t * c.ny;
  }
  return [px, py];
}

/** The cut band (index) whose open interior contains the point, or -1. */
export function inBand(cuts, x, y, margin = 0) {
  for (let i = 0; i < cuts.length; i++) if (Math.abs(cutDist(cuts[i], x, y)) < cuts[i].w / 2 + margin) return i;
  return -1;
}

/** Splits every segment of a polyline where it crosses a band edge (so `collapse` of the pieces is exact). */
export function splitAtBands(cuts, pts, closed = false) {
  const out = [];
  const n = pts.length;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    out.push(a);
    const ts = [];
    for (const c of cuts)
      for (const e of [-c.w / 2, c.w / 2]) {
        const da = cutDist(c, a[0], a[1]) - e;
        const db = cutDist(c, b[0], b[1]) - e;
        if ((da < 0 && db > 0) || (da > 0 && db < 0)) ts.push(da / (da - db));
      }
    ts.sort((p, q) => p - q);
    for (const t of ts) out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  if (!closed) out.push(pts[n - 1]);
  return out;
}

/** The part of the interval [lo, hi] of d along normal n that lies in a band (overlap test of a shape with a band). */
export function overlapsBand(c, pts) {
  let lo = Infinity,
    hi = -Infinity;
  for (const [x, y] of pts) {
    const d = cutDist(c, x, y);
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  return hi > -c.w / 2 && lo < c.w / 2;
}
