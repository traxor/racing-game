// The fold model of a car body (v35 WP3, round 2): WHERE and HOW the sheet metal gives, as a pure function of position and
// the 10 zone levels. deform.ts moves vertices with it and shades them from its Jacobian; damageBuild.ts uses its `cell`
// (creaseSplit.ts) to split vertices only where a crease can pass (so the paint needs few extra vertices).
//
// One displacement FIELD of the car's position (never of a vertex): welded seams, glass edges and panel lines get the
// same push and stay closed. Terms, all piecewise linear so that they end in creases:
//  * end zones (nose, tail, corners): the end is shortened along a profile with two kinks, the middle of the nose more than
//    its corners (a V, so the beam behind it bends), two slanted hat folds lift ridges, a ramp rolls the end up, and two
//    broad hexagonal dents;
//  * side zones: one long, slightly bent crease with a broad hollow above or below it, a second one from level 4;
//  * roof: a broad sag with two crossing creases.
// Feature sizes are never below the local mesh edge of the mode being built (`edge`), so a feature is always several
// triangles wide. Left and right zones are seeded from one canonical zone and mirror exactly.
import { TUNING } from "../../config/tuning";
import { mulberry32 } from "../../core/rng";
import { DENSE_EDGE_M, PARTS, isInner } from "./damageParts";
import type { Bounds, RangeId } from "./damageParts";

export interface ModelMesh {
  key: string;
  rest: Float32Array;
  restNormals: Float32Array;
  indices: ArrayLike<number>;
  ranges: { id: RangeId; start: number; count: number }[];
  bounds: Partial<Record<RangeId, Bounds>>;
}

export interface Fold {
  c: number;
  w: number;
  m: number;
  q: number;
  amp: number;
  ramp?: boolean;
}

export interface Dent {
  c: [number, number, number];
  dir: [number, number, number];
  e1: [number, number, number];
  e2: [number, number, number];
  ra: number;
  rb: number;
  depth: number;
  level: number;
}

export interface SideCrease {
  y0: number;
  zc: number;
  m: number;
  q: number;
  /** +1: the hollow is above the crease, -1: below */
  sigma: number;
  /** width of the steep edge and of the gentle slope (m) */
  sharp: number;
  gentle: number;
  level: number;
}

export interface Zone {
  ux: number;
  uz: number;
  tx: number;
  tz: number;
  tSign: number;
  extent: number;
  Lc: number;
  cap: number;
  s1: number;
  v1: number;
  s2: number;
  v2: number;
  bowK: number;
  tHalf: number;
  side: boolean;
  zA: number;
  zB: number;
  /** side zones: centre and half length of the door */
  zc0: number;
  halfL: number;
  edge: number;
  folds: Fold[];
  dents: Dent[];
  creases: SideCrease[];
}

export interface FoldModel {
  classId: string;
  zFront: number;
  zRear: number;
  xMax: number;
  yc: number;
  zones: Zone[];
  /** distance-to-glass / light fade (0 on them, 1 from `glassGuardM[1]` away) */
  guardAt(x: number, y: number, z: number): number;
  /** the same for lights (a fade that only holds below level 5) */
  lightGuardAt(x: number, y: number, z: number): number;
  /** the straight fold lines of the model, to cut the paint along (dense: all of them, base: the main ones) */
  cutPlanes(dense: boolean): CutPlane[];
  statics(x: number, y: number, z: number, out: Statics): void;
  /** F (3) and optionally G (3 x 3, row major dF_i / dx_j) at a point; `levels` is the 10 zone levels */
  field(
    levels: ArrayLike<number>,
    x: number,
    y: number,
    z: number,
    sec: number,
    secF: number,
    roofW: number,
    guard: number,
    lguard: number,
    F: Float64Array,
    G: Float64Array | null,
  ): void;
  /** the longest the body gets crushed round (for tyre reach) */
  edgeOfRoof: number;
}

export interface CutPlane {
  n: [number, number, number];
  d: number;
  region: (x: number, y: number, z: number) => boolean;
}

export interface Statics {
  sec: number;
  f: number;
  roofW: number;
}

const HALF_PI_4 = Math.PI / 4;
const smooth = (a: number, b: number, x: number): number => {
  if (x <= a) return 0;
  if (x >= b) return 1;
  const t = (x - a) / (b - a);
  return t * t * (3 - 2 * t);
};

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const GLASS_IDS: readonly RangeId[] = ["glassL", "glassR", "windscreen", "rearScreen"];
const SHEET_IDS: readonly RangeId[] = ["sheetSideL", "sheetSideR", "sheetWindscreen", "sheetRear"];
const LIGHT_KEYS = ["lens", "head", "tail"];

export function buildFoldModel(
  meshes: readonly ModelMesh[],
  classId: string,
  mode: "base" | "dense",
  withDents = true,
): FoldModel {
  const T = TUNING.damage.body.deform;
  const paint = meshes.find((m) => m.key === "paint")!;
  const skip = (id: RangeId): boolean => isInner(id) || id === "wing" || id === "mirrorL" || id === "mirrorR";

  let zFront = -Infinity;
  let zRear = Infinity;
  let xMax = 0;
  let yMin = Infinity;
  for (const r of paint.ranges) {
    if (skip(r.id)) continue;
    for (let v = r.start; v < r.start + r.count; v++) {
      const x = paint.rest[v * 3]!;
      const z = paint.rest[v * 3 + 2]!;
      zFront = Math.max(zFront, z);
      zRear = Math.min(zRear, z);
      xMax = Math.max(xMax, Math.abs(x));
      yMin = Math.min(yMin, paint.rest[v * 3 + 1]!);
    }
  }
  const boundsOf = (id: RangeId): Bounds | null => {
    let out: Bounds | null = null;
    for (const m of meshes) {
      const b = m.bounds[id];
      if (!b) continue;
      if (!out) out = { min: [...b.min], max: [...b.max] };
      else
        for (let k = 0; k < 3; k++) {
          out.min[k] = Math.min(out.min[k]!, b.min[k]!);
          out.max[k] = Math.max(out.max[k]!, b.max[k]!);
        }
    }
    return out;
  };
  const fender = boundsOf("fenderR")!;
  const yc = (yMin + fender.max[1]!) / 2;
  const screenF = boundsOf("windscreen");
  const screenR = boundsOf("rearScreen");
  const glassSide = boundsOf("glassR");
  const door = boundsOf("doorR");
  const cowlZ = screenF ? screenF.max[2]! : zFront - 1.2;
  const lcFront = Math.min(T.crushLengthM, 0.94 * (zFront - cowlZ));
  const lcRear = T.crushLengthM * 0.65;
  const stretch = Math.pow((zFront - zRear) / 2 / xMax, T.angleStretch * 0.5);
  const capsuleLo = zRear + 0.5;
  const capsuleHi = zFront - 0.5;

  // the local mesh edge of the mode being built, by table (not measured, so the cut mesh and the final geometry agree)
  const edgeOf = (ids: RangeId[]): number =>
    mode === "dense" ? Math.max(...ids.map((id) => DENSE_EDGE_M[id] ?? 0.45)) : 0.35;
  const edgeHood = edgeOf(["hood", "bumperF"]);
  const edgeCorner = edgeOf(["bumperF", "fenderR"]);
  const edgeRear = edgeOf(["bumperR", "bootLid"]);
  const edgeRearCorner = edgeOf(["bumperR", "fenderR"]);
  const edgeDoor = edgeOf(["doorR"]);
  const edgeRoof = edgeOf(["roof"]);

  const zones: Zone[] = [];
  for (let k = 0; k < 8; k++) {
    const a = k * HALF_PI_4;
    const ux = Math.sin(a);
    const uz = Math.cos(a);
    const side = k === 2 || k === 6;
    const mirrored = k > 4;
    const canon = mirrored ? 8 - k : k;
    const rng = mulberry32(hashString(`${classId}/zone2/${canon}`));
    let extent = -Infinity;
    for (const r of paint.ranges) {
      if (skip(r.id)) continue;
      for (let v = r.start; v < r.start + r.count; v++)
        extent = Math.max(extent, paint.rest[v * 3]! * ux + paint.rest[v * 3 + 2]! * uz);
    }
    const front = uz > 0.3;
    const rear = uz < -0.3;
    const diag = !side && Math.abs(ux) > 0.3;
    const Lc = side ? T.sideLengthM : front ? lcFront : rear ? lcRear : lcFront;
    const cap = side ? T.capSideM : T.capEndM;
    const edge = side
      ? edgeDoor
      : front
        ? diag
          ? edgeCorner
          : edgeHood
        : rear
          ? diag
            ? edgeRearCorner
            : edgeRear
          : edgeHood;
    const s1 = 0.24 + rng() * 0.14;
    const v1 = 0.7 + rng() * 0.14;
    const s2 = 0.52 + rng() * 0.16;
    const v2 = 0.28 + rng() * 0.14;
    const folds: Fold[] = [];
    const creases: SideCrease[] = [];
    const z0 = door ? door.min[2]! : -0.3;
    const z1 = door ? door.max[2]! : 0.8;
    if (!side) {
      for (let i = 0; i < 2; i++) {
        folds.push({
          c: (0.3 + 0.38 * i) * Lc + (rng() - 0.5) * 0.08 * Lc,
          w: Math.max(Lc * (0.14 + rng() * 0.04), 1.05 * edge),
          m: (rng() - 0.5) * 0.9,
          q: 0,
          amp: (i === 0 ? 1 : -1) * (0.8 + rng() * 0.35),
        });
      }
      folds.push({
        c: Lc * (0.4 + rng() * 0.12),
        w: Math.max(Lc * (0.3 + rng() * 0.1), 1.5 * edge),
        m: (rng() - 0.5) * 0.8,
        q: 0,
        amp: 0.6 + rng() * 0.25,
        ramp: true,
      });
    } else {
      const y0 = door ? door.min[1]! : 0.3;
      const y1 = door ? door.max[1]! : 0.8;
      const h = y1 - y0;
      const sharp = 0.1;
      creases.push({
        y0: y0 + 0.38 * h,
        zc: (z0 + z1) / 2 + (rng() - 0.5) * 0.15,
        m: (rng() - 0.5) * 0.24,
        q: 0,
        sigma: 1,
        sharp,
        gentle: 0.45,
        level: 2,
      });
      creases.push({
        y0: y0 + 0.82 * h,
        zc: (z0 + z1) / 2 + (rng() - 0.5) * 0.2,
        m: (rng() - 0.5) * 0.3,
        q: 0,
        sigma: -1,
        sharp,
        gentle: 0.4,
        level: 4,
      });
    }
    zones.push({
      ux,
      uz,
      tx: Math.cos(a),
      tz: -Math.sin(a),
      tSign: mirrored ? -1 : 1,
      extent,
      Lc,
      cap,
      s1,
      v1,
      s2,
      v2,
      bowK: T.endBow,
      tHalf: Math.max(0.8, xMax * 1.1),
      side,
      zA: z0 - 0.3,
      zB: z1 + 0.3,
      zc0: (z0 + z1) / 2,
      halfL: ((z1 - z0) / 2) * 1.25,
      edge,
      folds,
      dents: [],
      creases,
    });
  }

  // ---- glass / sheet guard points and light guard points (edges densified)
  const addEdge = (gp: number[], m: ModelMesh, a: number, b: number): void => {
    const ax = m.rest[a * 3]!;
    const ay = m.rest[a * 3 + 1]!;
    const az = m.rest[a * 3 + 2]!;
    const dx = m.rest[b * 3]! - ax;
    const dy = m.rest[b * 3 + 1]! - ay;
    const dz = m.rest[b * 3 + 2]! - az;
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.05));
    for (let i = 0; i <= n; i++) gp.push(ax + (dx * i) / n, ay + (dy * i) / n, az + (dz * i) / n);
  };
  const glassPts: number[] = [];
  const lightPts: number[] = [];
  for (const m of meshes) {
    const lightMesh = LIGHT_KEYS.includes(m.key);
    for (const r of m.ranges) {
      const isGlass =
        (GLASS_IDS as readonly string[]).includes(r.id) || (SHEET_IDS as readonly string[]).includes(r.id);
      const isLight = lightMesh || (m.key === "metal" && r.id === "bumperR");
      if (!isGlass && !isLight) continue;
      const out = isGlass ? glassPts : lightPts;
      const lo = r.start;
      const hi = r.start + r.count;
      for (let t = 0; t < m.indices.length; t += 3) {
        const a = m.indices[t]!;
        if (a < lo || a >= hi) continue;
        addEdge(out, m, a, m.indices[t + 1]!);
        addEdge(out, m, m.indices[t + 1]!, m.indices[t + 2]!);
        addEdge(out, m, m.indices[t + 2]!, a);
      }
    }
  }
  /** Distance to the nearest of `pts` when it is under `reach`, else Infinity (a grid of reach-sized cells). */
  const nearestGrid = (pts: number[], reach: number): ((x: number, y: number, z: number) => number) => {
    const cells = new Map<number, number[]>();
    const key = (i: number, j: number, k: number): number => (i + 512) * 1048576 + (j + 512) * 1024 + (k + 512);
    for (let q = 0; q < pts.length; q += 3) {
      const kk = key(Math.floor(pts[q]! / reach), Math.floor(pts[q + 1]! / reach), Math.floor(pts[q + 2]! / reach));
      let list = cells.get(kk);
      if (!list) {
        list = [];
        cells.set(kk, list);
      }
      list.push(pts[q]!, pts[q + 1]!, pts[q + 2]!);
    }
    return (x, y, z) => {
      const ci = Math.floor(x / reach);
      const cj = Math.floor(y / reach);
      const ck = Math.floor(z / reach);
      let best = reach * reach;
      for (let i = ci - 1; i <= ci + 1; i++)
        for (let j = cj - 1; j <= cj + 1; j++)
          for (let k = ck - 1; k <= ck + 1; k++) {
            const list = cells.get(key(i, j, k));
            if (!list) continue;
            for (let q = 0; q < list.length; q += 3) {
              const dx = list[q]! - x;
              const dy = list[q + 1]! - y;
              const dz = list[q + 2]! - z;
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 < best) best = d2;
            }
          }
      return best >= reach * reach ? Infinity : Math.sqrt(best);
    };
  };
  const glassNear = nearestGrid(glassPts, T.glassGuardM[1]!);
  const lightNear = nearestGrid(lightPts, T.lightGuardM[1]!);
  const guardAt = (x: number, y: number, z: number): number =>
    smooth(T.glassGuardM[0]!, T.glassGuardM[1]!, glassNear(x, y, z));
  const lightGuardAt = (x: number, y: number, z: number): number =>
    smooth(T.lightGuardM[0]!, T.lightGuardM[1]!, lightNear(x, y, z));

  const roofB = boundsOf("roof")!;
  const yRoof0 = (glassSide ? glassSide.min[1]! : roofB.min[1]!) + 0.06;
  const yRoof1 = yRoof0 + 0.16;
  const zRoof0 = screenR ? screenR.min[2]! - 0.05 : roofB.min[2]!;
  const zRoof1 = screenF ? screenF.max[2]! + 0.03 : roofB.max[2]!;
  const statics = (x: number, y: number, z: number, out: Statics): void => {
    let ang = Math.atan2(x * stretch, z);
    if (ang < 0) ang += 2 * Math.PI;
    const s = ang / HALF_PI_4;
    const i = Math.floor(s);
    out.f = s - i;
    out.sec = i % 8;
    out.roofW = smooth(yRoof0, yRoof1, y) * smooth(zRoof0, zRoof0 + 0.12, z) * (1 - smooth(zRoof1 - 0.12, zRoof1, z));
  };

  // ---- roof creases
  const roofRng = mulberry32(hashString(`${classId}/roof2`));
  const zMid = (zRoof0 + zRoof1) / 2;
  const roofW0 = Math.max(0.45, 1.5 * edgeRoof);
  const roofFolds: Fold[] = [
    { c: zMid + (roofRng() - 0.5) * 0.3, w: roofW0, m: 0.45 + roofRng() * 0.3, q: 0, amp: 1 },
    { c: zMid + (roofRng() - 0.5) * 0.3, w: roofW0, m: -(0.45 + roofRng() * 0.3), q: 0, amp: 1 },
  ];
  const xr = xMax * 0.9;

  // ---- dents of the end zones: deterministic (sorted by position, seeded), fewer and larger than the mesh edge
  const makeDent = (
    rng: () => number,
    c: [number, number, number],
    n: [number, number, number],
    level: number,
    edge: number,
  ): Dent => {
    const ref: [number, number, number] = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let e1: [number, number, number] = [
      n[1] * ref[2] - n[2] * ref[1],
      n[2] * ref[0] - n[0] * ref[2],
      n[0] * ref[1] - n[1] * ref[0],
    ];
    const l1 = Math.hypot(...e1) || 1;
    e1 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
    const e2: [number, number, number] = [
      n[1] * e1[2] - n[2] * e1[1],
      n[2] * e1[0] - n[0] * e1[2],
      n[0] * e1[1] - n[1] * e1[0],
    ];
    const rot = rng() * Math.PI;
    const cs = Math.cos(rot);
    const sn = Math.sin(rot);
    const R = Math.max(0.3 + rng() * 0.12, 1.3 * edge);
    return {
      c,
      dir: [-n[0], -n[1], -n[2]],
      e1: [e1[0] * cs + e2[0] * sn, e1[1] * cs + e2[1] * sn, e1[2] * cs + e2[2] * sn],
      e2: [-e1[0] * sn + e2[0] * cs, -e1[1] * sn + e2[1] * cs, -e1[2] * sn + e2[2] * cs],
      ra: R * (0.8 + rng() * 0.4),
      rb: R * (0.8 + rng() * 0.4),
      depth: 0.85 + rng() * 0.4,
      level,
    };
  };
  const st: Statics = { sec: 0, f: 0, roofW: 0 };
  // unique paint surface points, sorted: the same set whatever the vertex order or the unwelding
  const pts = new Map<string, number>();
  for (const r of paint.ranges) {
    if (skip(r.id) || r.id === "floor") continue;
    for (let v = r.start; v < r.start + r.count; v++) {
      const key = `${Math.round(paint.rest[v * 3]! * 2000)},${Math.round(paint.rest[v * 3 + 1]! * 2000)},${Math.round(paint.rest[v * 3 + 2]! * 2000)}`;
      if (!pts.has(key)) pts.set(key, v);
    }
  }
  const sortedPts = [...pts.entries()].sort((p, q) => (p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : 0)).map((e) => e[1]);
  for (const canon of withDents ? [0, 1, 2, 3, 4] : []) {
    const Z = zones[canon]!;
    if (Z.side) continue;
    const rng = mulberry32(hashString(`${classId}/dents2/${canon}`));
    const cand: number[] = [];
    for (const v of sortedPts) {
      const x = paint.rest[v * 3]!;
      const y = paint.rest[v * 3 + 1]!;
      const z = paint.rest[v * 3 + 2]!;
      statics(x, y, z, st);
      const w = st.sec === canon ? 1 - st.f : st.sec === (canon + 7) % 8 ? st.f : 0;
      if (w < 0.7) continue;
      if ((canon === 1 || canon === 3) && x < 0.05) continue;
      const d = Z.extent - (x * Z.ux + z * Z.uz);
      if (d > Z.Lc * 0.85 || d < 0.08) continue;
      const nx = paint.restNormals[v * 3]!;
      const ny = paint.restNormals[v * 3 + 1]!;
      const nz = paint.restNormals[v * 3 + 2]!;
      if (!(nx * Z.ux + nz * Z.uz > 0.35 || ny > 0.75)) continue;
      if (guardAt(x, y, z) < 0.9) continue;
      cand.push(v);
    }
    const order = cand
      .map((v) => [v, rng()] as const)
      .sort((a, b) => a[1] - b[1])
      .map((e) => e[0]);
    const picked: number[] = [];
    for (const v of order) {
      if (picked.length >= T.dentCount) break;
      if (
        picked.some(
          (p) =>
            Math.hypot(
              paint.rest[v * 3]! - paint.rest[p * 3]!,
              paint.rest[v * 3 + 1]! - paint.rest[p * 3 + 1]!,
              paint.rest[v * 3 + 2]! - paint.rest[p * 3 + 2]!,
            ) < 0.55,
        )
      )
        continue;
      picked.push(v);
    }
    picked.forEach((v, j) => {
      const c: [number, number, number] = [paint.rest[v * 3]!, paint.rest[v * 3 + 1]!, paint.rest[v * 3 + 2]!];
      const n: [number, number, number] = [
        paint.restNormals[v * 3]!,
        paint.restNormals[v * 3 + 1]!,
        paint.restNormals[v * 3 + 2]!,
      ];
      const d = makeDent(rng, c, n, j < 1 ? 2 : 3, Z.edge);
      Z.dents.push(d);
      if (canon >= 1 && canon <= 3)
        zones[8 - canon]!.dents.push({
          c: [-d.c[0], d.c[1], d.c[2]],
          dir: [-d.dir[0], d.dir[1], d.dir[2]],
          e1: [-d.e1[0], d.e1[1], d.e1[2]],
          e2: [-d.e2[0], d.e2[1], d.e2[2]],
          ra: d.ra,
          rb: d.rb,
          depth: d.depth,
          level: d.level,
        });
    });
  }

  // ------------------------------------------------------------------------------------------------ the field
  const gProfile = (Z: Zone, s: number): number =>
    s <= Z.s1
      ? 1 + ((Z.v1 - 1) * s) / Z.s1
      : s < Z.s2
        ? Z.v1 + ((Z.v2 - Z.v1) * (s - Z.s1)) / (Z.s2 - Z.s1)
        : Z.v2 * (1 - (s - Z.s2) / (1 - Z.s2));
  const gSlope = (Z: Zone, s: number): number =>
    s <= Z.s1 ? (Z.v1 - 1) / Z.s1 : s < Z.s2 ? (Z.v2 - Z.v1) / (Z.s2 - Z.s1) : -Z.v2 / (1 - Z.s2);

  // vec (vx, vy, vz) * value(p): adds to F, and vec (x) grad to G
  const add = (
    F: Float64Array,
    G: Float64Array | null,
    vx: number,
    vy: number,
    vz: number,
    val: number,
    gx: number,
    gy: number,
    gz: number,
  ): void => {
    F[0] = F[0]! + vx * val;
    F[1] = F[1]! + vy * val;
    F[2] = F[2]! + vz * val;
    if (G) {
      G[0] = G[0]! + vx * gx;
      G[1] = G[1]! + vx * gy;
      G[2] = G[2]! + vx * gz;
      G[3] = G[3]! + vy * gx;
      G[4] = G[4]! + vy * gy;
      G[5] = G[5]! + vy * gz;
      G[6] = G[6]! + vz * gx;
      G[7] = G[7]! + vz * gy;
      G[8] = G[8]! + vz * gz;
    }
  };

  const dentField = (
    d: Dent,
    depth: number,
    x: number,
    y: number,
    z: number,
    wgt: number,
    F: Float64Array,
    G: Float64Array | null,
  ): void => {
    const vx = x - d.c[0];
    const vy = y - d.c[1];
    const vz = z - d.c[2];
    const hn = -(vx * d.dir[0] + vy * d.dir[1] + vz * d.dir[2]);
    const reach = 0.7 * Math.max(d.ra, d.rb);
    if (Math.abs(hn) > reach) return;
    const a = (vx * d.e1[0] + vy * d.e1[1] + vz * d.e1[2]) / d.ra;
    const b = (vx * d.e2[0] + vy * d.e2[1] + vz * d.e2[2]) / d.rb;
    const f1 = a;
    const f2 = a * 0.5 + b * 0.866;
    const f3 = a * 0.5 - b * 0.866;
    const u = Math.max(Math.abs(f1), Math.abs(f2), Math.abs(f3));
    if (u >= 1) return;
    const shape = u < 0.35 ? 1 : (1 - u) / 0.65;
    const fall = 1 - smooth(0.35 * reach, reach, Math.abs(hn));
    const k = shape * fall * depth * wgt;
    let gx = 0;
    let gy = 0;
    let gz = 0;
    if (G && u >= 0.35) {
      const sl = (-1 / 0.65) * fall * depth * wgt;
      let c1: number;
      let c2: number;
      let sg: number;
      if (Math.abs(f1) >= Math.abs(f2) && Math.abs(f1) >= Math.abs(f3)) {
        c1 = 1;
        c2 = 0;
        sg = Math.sign(f1);
      } else if (Math.abs(f2) >= Math.abs(f3)) {
        c1 = 0.5;
        c2 = 0.866;
        sg = Math.sign(f2);
      } else {
        c1 = 0.5;
        c2 = -0.866;
        sg = Math.sign(f3);
      }
      const p1 = (c1 / d.ra) * sg * sl;
      const p2 = (c2 / d.rb) * sg * sl;
      gx = d.e1[0] * p1 + d.e2[0] * p2;
      gy = d.e1[1] * p1 + d.e2[1] * p2;
      gz = d.e1[2] * p1 + d.e2[2] * p2;
    }
    add(F, G, d.dir[0], d.dir[1], d.dir[2], k, gx, gy, gz);
  };

  const field: FoldModel["field"] = (levels, x, y, z, sec, secF, roofW, guard, lguard, F, G) => {
    F[0] = 0;
    F[1] = 0;
    F[2] = 0;
    if (G) G.fill(0);
    let cap = 0;
    const cz = z > capsuleHi ? capsuleHi : z < capsuleLo ? capsuleLo : z;
    let ox = x;
    let oy = y - yc;
    let oz = z - cz;
    const ol = Math.hypot(ox, oy, oz);
    if (ol > 1e-6) {
      ox /= ol;
      oy /= ol;
      oz /= ol;
    } else {
      ox = 0;
      oy = 1;
      oz = 0;
    }
    for (let j = 0; j < 2; j++) {
      const zi = j === 0 ? sec : (sec + 1) % 8;
      const w = j === 0 ? 1 - secF : secF;
      if (w <= 0) continue;
      const L = levels[zi]!;
      if (L < 2) continue;
      const Z = zones[zi]!;
      cap += w * Z.cap;
      const gz = L >= 5 ? guard : Math.min(guard, lguard);
      if (Z.side) {
        const win = smooth(Z.zA, Z.zA + 0.3, z) * (1 - smooth(Z.zB - 0.3, Z.zB, z));
        if (win <= 0) continue;
        const raw = Z.extent - (x * Z.ux + z * Z.uz);
        const d = raw > 0 ? raw : 0;
        if (d < Z.Lc) {
          const s = d / Z.Lc;
          const az = Math.abs(z - Z.zc0) / Z.halfL;
          const vf = 1 - Z.bowK * (az < 1 ? az : 1);
          const dvf = az < 1 ? (-Z.bowK * Math.sign(z - Z.zc0)) / Z.halfL : 0;
          const sb = Z.cap * T.crush[L]! * w * win;
          const g = gProfile(Z, s);
          const S = sb * g * vf;
          const dSdd = ((sb * gSlope(Z, s)) / Z.Lc) * vf;
          add(F, G, -Z.ux, 0, -Z.uz, S, raw > 0 ? -Z.ux * dSdd : 0, 0, (raw > 0 ? -Z.uz * dSdd : 0) + sb * g * dvf);
        }
        for (const cr of Z.creases) {
          if (L < cr.level || gz <= 0) continue;
          const dz = z - cr.zc;
          const phi = y - cr.y0 - cr.m * dz - cr.q * Math.abs(dz);
          const psi = cr.sigma * phi;
          let H = 0;
          let dH = 0;
          if (psi > -cr.sharp && psi < 0) {
            H = (psi + cr.sharp) / cr.sharp;
            dH = 1 / cr.sharp;
          } else if (psi >= 0 && psi < cr.gentle) {
            H = 1 - psi / cr.gentle;
            dH = -1 / cr.gentle;
          }
          if (H <= 0) continue;
          // the crease fades out before the door's edges (so it never ends abruptly on the fender)
          const z0 = Z.zA + 0.3;
          const z1 = Z.zB - 0.3;
          const e0 = smooth(z0, z0 + 0.3, z);
          const e1 = 1 - smooth(z1 - 0.3, z1, z);
          const cw = e0 * e1;
          if (cw <= 0) continue;
          const de0 = z > z0 && z < z0 + 0.3 ? (6 * ((z - z0) / 0.3) * (1 - (z - z0) / 0.3)) / 0.3 : 0;
          const de1 = z > z1 - 0.3 && z < z1 ? (-6 * ((z - z1 + 0.3) / 0.3) * (1 - (z - z1 + 0.3) / 0.3)) / 0.3 : 0;
          const amp = T.sideDepthM[L]! * gz * w * win * cw;
          add(
            F,
            G,
            -Z.ux,
            0,
            -Z.uz,
            amp * H,
            0,
            amp * dH * cr.sigma,
            amp * dH * cr.sigma * (-cr.m - cr.q * Math.sign(dz)) +
              T.sideDepthM[L]! * gz * w * win * H * (de0 * e1 + e0 * de1),
          );
        }
        continue;
      }
      const raw = Z.extent - (x * Z.ux + z * Z.uz);
      const d = raw > 0 ? raw : 0;
      const tc = Z.tSign * (x * Z.tx + z * Z.tz);
      if (d < Z.Lc) {
        const s = d / Z.Lc;
        const at = Math.abs(tc) / Z.tHalf;
        const vf = 1 - Z.bowK * (at < 1 ? at : 1);
        const dvf = at < 1 ? (-Z.bowK * Math.sign(tc)) / Z.tHalf : 0;
        const sb = Z.cap * T.crush[L]! * w;
        const g = gProfile(Z, s);
        const S = sb * g * vf;
        const dSdd = ((sb * gSlope(Z, s)) / Z.Lc) * vf;
        const dSdt = sb * g * dvf;
        // grad d = (-ux, 0, -uz) (while raw > 0); grad tc = tSign (tx, 0, tz)
        const gdx = raw > 0 ? -Z.ux : 0;
        const gdz = raw > 0 ? -Z.uz : 0;
        const gtx = Z.tSign * Z.tx;
        const gtz = Z.tSign * Z.tz;
        add(F, G, -Z.ux, 0, -Z.uz, S, dSdd * gdx + dSdt * gtx, 0, dSdd * gdz + dSdt * gtz);
        const amp = T.pleatM[L]!;
        if (amp > 0 && gz > 0) {
          let W = 0;
          let wx = 0;
          let wz = 0;
          let lift = 0;
          let lx = 0;
          let lz = 0;
          const stc = Math.sign(tc);
          for (const f of Z.folds) {
            const phase = d + f.m * tc + f.q * Math.abs(tc);
            const xi = (phase - f.c) / f.w;
            const px = gdx + (f.m + f.q * stc) * gtx;
            const pz = gdz + (f.m + f.q * stc) * gtz;
            if (f.ramp) {
              if (xi < 0) {
                const e = -xi < 1 ? -xi : 1;
                lift += f.amp * e;
                if (-xi < 1) {
                  lx -= (f.amp / f.w) * px;
                  lz -= (f.amp / f.w) * pz;
                }
              }
              continue;
            }
            const h = 1 - Math.abs(xi);
            if (h > 0) {
              W += f.amp * h;
              const sg = -Math.sign(xi) / f.w;
              wx += f.amp * sg * px;
              wz += f.amp * sg * pz;
            }
          }
          const P = amp * w * (1 - s) * gz;
          if (W !== 0) add(F, G, ox, oy, oz, W * P, wx * P, 0, wz * P);
          if (lift > 0) {
            const P2 = amp * w * (1 - s * s) * gz;
            add(F, G, 0, 1, 0, lift * P2, lx * P2, 0, lz * P2);
          }
        }
        if (gz > 0)
          for (const dn of Z.dents) if (L >= dn.level) dentField(dn, T.dentM[L]! * dn.depth, x, y, z, w * gz, F, G);
      }
    }
    const LR = levels[8]!;
    if (roofW > 0 && LR >= 2) {
      cap += T.capRoofM * roofW;
      if (guard > 0) {
        const inside = Math.abs(x) < xr;
        const sag = inside ? 1 - (x * x) / (xr * xr) : 0;
        const dsag = inside ? (-2 * x) / (xr * xr) : 0;
        let H = 0;
        let hx = 0;
        let hz = 0;
        const nf = LR >= 4 ? 2 : 1;
        for (let i = 0; i < nf; i++) {
          const f = roofFolds[i]!;
          const xi = (z + f.m * Math.abs(x) - f.c) / f.w;
          const h = 1 - Math.abs(xi);
          if (h > 0) {
            H += h;
            const sg = -Math.sign(xi) / f.w;
            hx += sg * f.m * Math.sign(x);
            hz += sg;
          }
        }
        const k = T.capRoofM * T.roofCrease[LR]! * roofW * guard;
        const val = k * sag * (0.2 + 0.95 * H);
        add(F, G, 0, -1, 0, val, k * (dsag * (0.2 + 0.95 * H) + sag * 0.95 * hx), 0, k * sag * 0.95 * hz);
      }
    }
    const mag = Math.hypot(F[0]!, F[1]!, F[2]!);
    if (mag > cap && mag > 0) {
      const k = cap / mag;
      F[0] = F[0]! * k;
      F[1] = F[1]! * k;
      F[2] = F[2]! * k;
      if (G) for (let i = 0; i < 9; i++) G[i] = G[i]! * k;
    }
  };

  // ---- the straight fold lines, to cut the paint along them
  const cutPlanes = (dense: boolean): CutPlane[] => {
    const out: CutPlane[] = [];
    const norm = (nx: number, ny: number, nz: number, c: number): { n: [number, number, number]; d: number } => {
      const l = Math.hypot(nx, ny, nz) || 1;
      return { n: [nx / l, ny / l, nz / l], d: c / l };
    };
    const sv: Statics = { sec: 0, f: 0, roofW: 0 };
    const zoneW = (k: number, x: number, y: number, z: number): number => {
      statics(x, y, z, sv);
      return sv.sec === k ? 1 - sv.f : (sv.sec + 1) % 8 === k ? sv.f : 0;
    };
    for (let k = 0; k < 8; k++) {
      const Z = zones[k]!;
      if (Z.side) {
        if (!dense && k !== 2) continue;
        const sgn = Math.sign(Z.ux);
        Z.creases.forEach((cr, ci) => {
          if (!dense && ci > 0) return;
          const lines = dense ? [0, -cr.sigma * cr.sharp] : [0];
          for (const off of lines) {
            const p = norm(0, 1, -cr.m, cr.y0 - cr.m * cr.zc + off);
            out.push({
              ...p,
              region: (x, _y, z) =>
                x * sgn > 0.2 && z > Z.zA + 0.45 && z < Z.zB - 0.45 && Z.extent - x * Z.ux < Z.Lc * 1.2,
            });
          }
        });
        continue;
      }
      if (!dense) continue;
      const reg = (x: number, y: number, z: number): boolean => {
        const d = Z.extent - (x * Z.ux + z * Z.uz);
        return d > 0 && d < Z.Lc && zoneW(k, x, y, z) >= 0.5;
      };
      const folds = Z.folds;
      for (const f of folds) {
        if (!dense && (f.ramp || f !== folds[0])) continue;
        const p = norm(-Z.ux + f.m * Z.tSign * Z.tx, 0, -Z.uz + f.m * Z.tSign * Z.tz, f.c - Z.extent);
        out.push({ ...p, region: reg });
      }
      if (!dense) continue;
      for (const s of [Z.s1, Z.s2]) out.push({ n: [Z.ux, 0, Z.uz], d: Z.extent - s * Z.Lc, region: reg });
      out.push({ ...norm(Z.tSign * Z.tx, 0, Z.tSign * Z.tz, 0), region: reg });
    }
    if (dense)
      for (const f of roofFolds)
        for (const sx of [1, -1]) {
          const p = norm(f.m * sx, 0, 1, f.c);
          out.push({
            ...p,
            region: (x, y, z) => {
              statics(x, y, z, sv);
              return x * sx > 0 && sv.roofW >= 0.5;
            },
          });
        }
    return out;
  };

  void PARTS;
  return {
    classId,
    zFront,
    zRear,
    xMax,
    yc,
    zones,
    guardAt,
    lightGuardAt,
    cutPlanes,
    statics,
    field,
    edgeOfRoof: edgeRoof,
  };
}

/** The final fold model of a geometry, by its paint's rest array (shared by every car of a class and mode). */
const MODELS = new WeakMap<object, FoldModel>();
export const rememberFoldModel = (key: object, model: FoldModel): void => {
  MODELS.set(key, model);
};
export const recallFoldModel = (key: object): FoldModel | undefined => MODELS.get(key);
