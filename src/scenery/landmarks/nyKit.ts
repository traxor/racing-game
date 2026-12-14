// nyKit: the small building blocks the New York landmark models share (plan v31): walls of a box, window floors and
// strips, setback stacks, a profile extruded along z (arches cut as holes), a plan polygon extruded up (the Flatiron, the
// Fort Wood star), ear-clipped triangulation, a pointed-arch outline. Pure (no Babylon, no DOM). The `M` model builder
// (scenery/LandmarkModels.ts) is only a type import here, so the two files do not import each other at run time.
import type { V3 } from "../CityGeometry";
import type { LandmarkMat, M } from "../LandmarkModels";

export type Mat = LandmarkMat;
export const TAU = Math.PI * 2;

/** A straight wall: from (x0, z0) to (x1, z1), outward normal (nx, nz) (the same shape as LandmarkModels' Wall). */
export interface Wall {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  nx: number;
  nz: number;
}

/** The four walls of an axis-aligned rectangle: front (-v), back (+v), right (+u), left (-u). */
export function rectWalls(
  cx: number,
  cz: number,
  hu: number,
  hv: number,
): { front: Wall; back: Wall; right: Wall; left: Wall } {
  return {
    front: { x0: cx - hu, z0: cz - hv, x1: cx + hu, z1: cz - hv, nx: 0, nz: -1 },
    back: { x0: cx + hu, z0: cz + hv, x1: cx - hu, z1: cz + hv, nx: 0, nz: 1 },
    right: { x0: cx + hu, z0: cz - hv, x1: cx + hu, z1: cz + hv, nx: 1, nz: 0 },
    left: { x0: cx - hu, z0: cz + hv, x1: cx - hu, z1: cz - hv, nx: -1, nz: 0 },
  };
}

export const wallList = (r: ReturnType<typeof rectWalls>): Wall[] => [r.front, r.back, r.right, r.left];

/** `n` x model detail: a coarser pitch in the low model. */
export const coarse = (m: M, pitch: number, k = 1.8): number => (m.opt.detail ? pitch : pitch * k);

/** Floors of punched windows on a wall: one row per floor (two floors per row in the low model). */
export function floors(
  m: M,
  wall: Wall,
  y0: number,
  y1: number,
  floorH: number,
  o: {
    w: number;
    pitch: number;
    margin?: number;
    arch?: boolean;
    trim?: Mat;
    fill?: number;
    skip?: (t: number) => boolean;
  },
): void {
  const fh = m.opt.detail ? floorH : floorH * 2;
  const n = Math.max(1, Math.floor((y1 - y0) / fh));
  const pitch = m.opt.detail ? o.pitch : o.pitch * 1.4;
  const hgt = fh * (o.fill ?? 0.6);
  for (let i = 0; i < n; i++) {
    const ya = y0 + i * fh + (fh - hgt) * 0.5;
    m.windows(wall, {
      y0: ya,
      y1: ya + hgt,
      w: o.w,
      pitch,
      margin: o.margin ?? pitch * 0.5,
      ...(o.arch ? { arch: true } : {}),
      ...(o.trim ? { trim: o.trim } : {}),
      ...(o.skip ? { skip: o.skip } : {}),
    });
  }
}

/** Tall glass strips (a curtain wall seen from afar) between piers on the walls of a box. */
export function strips(
  m: M,
  cx: number,
  cz: number,
  hu: number,
  hv: number,
  y0: number,
  y1: number,
  pitch: number,
  w: number,
  sides: ("front" | "back" | "right" | "left")[] = ["front", "back", "right", "left"],
): void {
  const r = rectWalls(cx, cz, hu, hv);
  const p = coarse(m, pitch);
  for (const s of sides) m.windows(r[s], { y0, y1, w: Math.min(w * (p / pitch), p * 0.8), pitch: p, margin: p * 0.6 });
}

/** One setback tier of a tower. */
export interface Tier {
  y0: number;
  y1: number;
  hu: number;
  hv: number;
  /** Windows: strip pitch / width, `floor` = height of one floor (rows of punched windows) else tall strips. */
  win?: {
    pitch: number;
    w: number;
    y0?: number;
    y1?: number;
    floor?: number;
    sides?: ("front" | "back" | "right" | "left")[];
  };
  /** Cornice ring at the top (limestone trim), projection in metres. */
  cornice?: number;
  mat?: Mat;
}

/** A stack of setback tiers centred on (cx, cz): boxes, window strips or floors, cornices. */
export function stack(m: M, mat: Mat, cx: number, cz: number, tiers: readonly Tier[], trim: Mat = "cream"): void {
  for (const t of tiers) {
    m.box(t.mat ?? mat, cx, cz, t.y0, t.y1, t.hu, t.hv, true);
    if (t.cornice) m.box(trim, cx, cz, t.y1 - 1.6, t.y1 + 0.3, t.hu + t.cornice, t.hv + t.cornice, true);
    if (t.win) {
      const wy0 = t.win.y0 ?? t.y0 + 1;
      const wy1 = t.win.y1 ?? t.y1 - (t.cornice ? 2.2 : 0.8);
      if (t.win.floor) {
        const r = rectWalls(cx, cz, t.hu, t.hv);
        for (const s of t.win.sides ?? (["front", "back", "right", "left"] as const))
          floors(m, r[s], wy0, wy1, t.win.floor, { w: t.win.w, pitch: t.win.pitch });
      } else strips(m, cx, cz, t.hu, t.hv, wy0, wy1, t.win.pitch, t.win.w, t.win.sides);
    }
  }
}

// ------------------------------------------------------------------------------------------------ polygons

/** Signed area of a 2D polygon (positive = counter-clockwise with x right, y up). */
export function area2(p: readonly (readonly [number, number])[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length]!;
    a += p[i]![0] * q[1] - q[0] * p[i]![1];
  }
  return a / 2;
}

/** Ear-clipping triangulation of a simple polygon (any winding): index triples into `pts`. */
export function triangulate(pts: readonly (readonly [number, number])[]): [number, number, number][] {
  const n = pts.length;
  const idx = Array.from({ length: n }, (_, i) => i);
  if (area2(pts) < 0) idx.reverse();
  const out: [number, number, number][] = [];
  const cross = (a: number, b: number, c: number): number =>
    (pts[b]![0] - pts[a]![0]) * (pts[c]![1] - pts[a]![1]) - (pts[b]![1] - pts[a]![1]) * (pts[c]![0] - pts[a]![0]);
  const inside = (p: number, a: number, b: number, c: number): boolean =>
    cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9 && cross(c, a, p) >= -1e-9;
  let guard = n * n + 10;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length]!;
      const b = idx[i]!;
      const c = idx[(i + 1) % idx.length]!;
      if (cross(a, b, c) <= 1e-9) continue;
      let ear = true;
      for (const p of idx) {
        if (p === a || p === b || p === c) continue;
        if (inside(p, a, b, c)) {
          ear = false;
          break;
        }
      }
      if (!ear) continue;
      out.push([a, b, c]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) out.push([idx[0]!, idx[1]!, idx[2]!]);
  return out;
}

/** A profile in the (u, y) plane extruded along v (z) from `z0` to `z1`: side walls and both end faces. Holes must be
 *  cut into the outline (notches from an edge), the polygon is simple. */
export function extrude(m: M, mat: Mat, pts: readonly (readonly [number, number])[], z0: number, z1: number): void {
  const soup = m.s[mat];
  const sgn = area2(pts) >= 0 ? 1 : -1;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    const ex = q[0] - p[0];
    const ey = q[1] - p[1];
    const l = Math.hypot(ex, ey);
    if (l < 1e-6) continue;
    soup.quad(
      [p[0], p[1], z0],
      [q[0], q[1], z0],
      [q[0], q[1], z1],
      [p[0], p[1], z1],
      [(sgn * ey) / l, (-sgn * ex) / l, 0],
    );
  }
  for (const [a, b, c] of triangulate(pts)) {
    const t = (z: number): V3[] => [
      [pts[a]![0], pts[a]![1], z],
      [pts[b]![0], pts[b]![1], z],
      [pts[c]![0], pts[c]![1], z],
    ];
    soup.poly(t(z0), [0, 0, -1]);
    soup.poly(t(z1), [0, 0, 1]);
  }
}

/** A plan polygon (x, z) extruded from y0 to y1: walls and the roof (the Flatiron, the Fort Wood star). */
export function prismPlan(
  m: M,
  mat: Mat,
  pts: readonly (readonly [number, number])[],
  y0: number,
  y1: number,
  roof = true,
): void {
  const soup = m.s[mat];
  const sgn = area2(pts) >= 0 ? 1 : -1;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    const ex = q[0] - p[0];
    const ez = q[1] - p[1];
    const l = Math.hypot(ex, ez);
    if (l < 1e-6) continue;
    soup.quad(
      [p[0], y0, p[1]],
      [q[0], y0, q[1]],
      [q[0], y1, q[1]],
      [p[0], y1, p[1]],
      [(sgn * ez) / l, 0, (-sgn * ex) / l],
    );
  }
  if (roof)
    for (const [a, b, c] of triangulate(pts))
      soup.poly(
        [
          [pts[a]![0], y1, pts[a]![1]],
          [pts[b]![0], y1, pts[b]![1]],
          [pts[c]![0], y1, pts[c]![1]],
        ],
        [0, 1, 0],
      );
}

/** The walls (as `Wall`s with outward normals) of a plan polygon, for windows. */
export function planWalls(pts: readonly (readonly [number, number])[]): Wall[] {
  const sgn = area2(pts) >= 0 ? 1 : -1;
  const out: Wall[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    const ex = q[0] - p[0];
    const ez = q[1] - p[1];
    const l = Math.hypot(ex, ez) || 1;
    out.push({ x0: p[0], z0: p[1], x1: q[0], z1: q[1], nx: (sgn * ez) / l, nz: (-sgn * ex) / l });
  }
  return out;
}

/** Points along a circular arc (centre cx, cy, radius r, angle a0..a1) in a 2D plane. */
export function arcPts(cx: number, cy: number, r: number, a0: number, a1: number, n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

/** The pointed (two-centred) arch from the left spring to the right spring: spring height `ys`, half width `hw`, `rise`
 *  above the spring. Left to right, apex in the middle (one point). */
export function pointedArch(cx: number, ys: number, hw: number, rise: number, n: number): [number, number][] {
  const R = (rise * rise + hw * hw) / (2 * hw);
  const phiA = Math.atan2(rise, R - hw);
  const right: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const phi = (phiA * i) / n;
    right.push([cx + hw - R + R * Math.cos(phi), ys + R * Math.sin(phi)]);
  }
  // right goes spring -> apex; the left half is its mirror
  const left = right.map(([u, y]): [number, number] => [2 * cx - u, y]);
  return [...left, ...right.slice().reverse().slice(1)];
}

/** World position of a point (u across the face, y up, d out of the face) on face `f` of a square tower centred at
 *  (cx, cz): 0 front (-v), 1 back (+v), 2 right (+u), 3 left (-u). Returns the outward normal too. */
export function facePt(f: number, u: number, y: number, d: number, cx = 0, cz = 0): V3 {
  switch (f) {
    case 0:
      return [cx + u, y, cz - d];
    case 1:
      return [cx - u, y, cz + d];
    case 2:
      return [cx + d, y, cz + u];
    default:
      return [cx - d, y, cz - u];
  }
}
export const FACE_NORMAL: readonly V3[] = [
  [0, 0, -1],
  [0, 0, 1],
  [1, 0, 0],
  [-1, 0, 0],
];

/** A column: a 6- or 8-sided lathe shaft with a slightly wider capital and base. */
export function column(m: M, mat: Mat, cx: number, cz: number, y0: number, y1: number, r: number, sides = 8): void {
  m.lathe(
    mat,
    cx,
    cz,
    [
      [r * 1.3, y0],
      [r * 1.3, y0 + r * 0.6],
      [r, y0 + r * 0.6],
      [r * 0.9, y1 - r * 1.2],
      [r * 1.25, y1 - r * 1.2],
      [r * 1.25, y1],
    ],
    sides,
    { flat: true },
  );
}
