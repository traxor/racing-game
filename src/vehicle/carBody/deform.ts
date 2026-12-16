// The deformer of the car body (v35 WP3, docs/PLAN-v35-car-damage.md): ten zone levels in, vertex positions and normals
// out. Pure (typed arrays in and out: no Babylon scene, no DOM, no clock, no Math.random): the result is a function of the
// levels only, so a client, a late joiner and the server agree. Nothing here runs in the sim or on the server.
//
// How a hit looks (sheet metal, not putty):
//  * One displacement FIELD of the car's position, never of the vertex: two vertices at the same place (a welded seam,
//    glass against the metal round it, a panel line) get the same push, so neighbouring panels stay closed.
//  * The field is made of straight things that end in creases: the end of the car is shortened along a piecewise
//    linear profile (kinks at fixed depths), a few slanted, slightly irregular fold lines lift ridges and sink valleys
//    (hat functions: flat facets between the creases), and dents are pressed hexagonal plateaus with flat flanks.
//    Lines, depths and positions are seeded from class + zone (+ a pair index so that left and right mirror).
//  * Hard edges: the paint has three vertices per triangle (damageBuild.ts, unweldTriangles), and each corner's normal is
//    its rest normal turned by how much ITS triangle tilted: both sides of a crease get different normals, a flat facet
//    has one. The rest normals are kept, so undamaged and unmoved triangles shade exactly as before. Other meshes keep
//    shared vertices (their corner normal is the mean of the tilts of the triangles round it): small parts, no creases.
//  * Zones blend by angle (a hat over two neighbouring sectors), so there is no step at a sector border.
//  * Parts: a hanging part (bumper, mirror, exhaust) turns about its hinge, a gone part collapses to the centre of its
//    bounds, and inner structure unfolds only while a part that covers it hangs or is gone; it takes the same field,
//    so it never stands out of a crushed panel. Fenders, pillars and the roof only dent.
//  * Limits: crush stops at TUNING caps (end, side, roof), no vertex ends up inside a tyre's swept volume (steered
//    front wheels included), and folds fade out near glass so that paint never rises into a pane.
import { TUNING } from "../../config/tuning";
import { mulberry32 } from "../../core/rng";
import { BODY_LEVEL_MAX, BODY_ZONE_COUNT } from "../bodyDamage";
import type { CarSpec } from "../CarClass";
import type { DamageGeometry, DamageMeshData } from "./damageBuild";
import { PARTS, RANGE_IDS, hingePoint, isInner } from "./damageParts";
import type { Bounds, PartDef, RangeId } from "./damageParts";
import { carProfile } from "./profiles";

export interface DeformDims {
  classId: string;
  /** wheel centres (model frame) in the order front-left, front-right, rear-left, rear-right */
  wheels: readonly (readonly [number, number, number])[];
  wheelRadius: number;
  tyreHalfWidth: number;
  /** most the front wheels steer (rad) */
  maxSteer: number;
}

export function deformDimsOf(spec: CarSpec): DeformDims {
  const h = spec.trackHalf;
  const z = spec.wheelBaseHalf;
  const y = spec.wheelRadius;
  return {
    classId: spec.classId,
    wheels: [
      [-h, y, z],
      [h, y, z],
      [-h, y, -z],
      [h, y, -z],
    ],
    wheelRadius: spec.wheelRadius,
    tyreHalfWidth: carProfile(spec.classId).wheel.tyreHalfWidth,
    maxSteer: spec.maxSteerAngle,
  };
}

/** The arrays a mesh is drawn from. */
export interface DeformOut {
  positions: Float32Array;
  normals: Float32Array;
}

export interface Deformer {
  /** per mesh of the geometry, in order: written by `apply` */
  readonly out: DeformOut[];
  /** Writes the look of these 10 levels (0..7, anything else is clamped) into `out`. Allocates nothing. */
  apply(levels: ArrayLike<number>): void;
  /** What the geometry looked like at build: everything undamaged, inner structure collapsed. */
  readonly initial: DeformOut[];
  /** Vertices that started inside a tyre's swept volume (they are left where the body had them). */
  readonly restInsideTyre: number;
  /** Placement, for tests and tools. */
  readonly zones: readonly ZoneInfo[];
}

export interface ZoneInfo {
  /** unit direction of the sector (x, z) */
  u: readonly [number, number];
  extent: number;
  crushLength: number;
  cap: number;
}

// ------------------------------------------------------------------------------------------------------ small maths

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

interface Fold {
  /** centre of the fold along the fold coordinate (m) */
  c: number;
  /** half width of the hat (m) */
  w: number;
  /** slant and chevron of the line */
  m: number;
  q: number;
  /** signed amplitude (ridge +, valley -) */
  amp: number;
  /** a ramp instead of a hat: everything nearer the end than the fold is lifted, the crumple rolls up like a curled hood */
  ramp?: boolean;
}

interface Dent {
  c: [number, number, number];
  /** unit direction the sheet is pushed (into the car) */
  dir: [number, number, number];
  e1: [number, number, number];
  e2: [number, number, number];
  ra: number;
  rb: number;
  depth: number;
  /** level from which the dent shows */
  level: number;
}

interface Zone {
  ux: number;
  uz: number;
  tx: number;
  tz: number;
  /** +1 / -1: the lateral coordinate of a mirrored zone is flipped so that mirrored points agree */
  tSign: number;
  extent: number;
  Lc: number;
  cap: number;
  /** the shortening profile: (0, 1) (s1, v1) (s2, v2) (1, 0) over s = depth / Lc */
  s1: number;
  v1: number;
  s2: number;
  v2: number;
  bow: number;
  tHalf: number;
  side: boolean;
  /** side zones only: the z window the hit lives in */
  zA: number;
  zB: number;
  folds: Fold[];
  dents: Dent[];
}

interface MeshStatic {
  data: DamageMeshData;
  /** sector, its neighbour's share (0 = only the sector) */
  sec: Uint8Array;
  secF: Float32Array;
  roofW: Float32Array;
  guard: Float32Array;
  /** bit per wheel: the vertex may reach that tyre */
  nearWheel: Uint8Array;
  /** vertex -> index into RANGE_IDS */
  part: Int16Array;
  /** per range: first and last+1 triangle */
  triStart: Int32Array;
  triEnd: Int32Array;
  triN: Float32Array;
  valence: Uint16Array;
  groups: number;
  /** scratch, reused by every apply */
  memoStamp: Int32Array;
  memo: Float32Array;
  delta: Float32Array;
  /** rest with inner structure collapsed: the buffer a mesh starts with */
  base: Float32Array;
  centre: Float32Array;
}

const RANGE_INDEX = new Map<RangeId, number>(RANGE_IDS.map((id, i) => [id, i]));

// ------------------------------------------------------------------------------------------------------ prepare

const GLASS_IDS: readonly RangeId[] = ["glassL", "glassR", "windscreen", "rearScreen"];

export function prepareDeform(geo: DamageGeometry, dims: DeformDims, outputs?: DeformOut[]): Deformer {
  const T = TUNING.damage.body.deform;
  const meshes = geo.meshes;
  const paint = meshes.find((m) => m.key === "paint")!;

  // ---- overall measures of the body (paint, without the wing and the mirrors, which stick out)
  let zFront = -Infinity;
  let zRear = Infinity;
  let xMax = 0;
  let yMin = Infinity;
  for (const r of paint.ranges) {
    if (isInner(r.id) || r.id === "wing" || r.id === "mirrorL" || r.id === "mirrorR") continue;
    for (let v = r.start; v < r.start + r.count; v++) {
      const x = paint.rest[v * 3]!;
      const y = paint.rest[v * 3 + 1]!;
      const z = paint.rest[v * 3 + 2]!;
      zFront = Math.max(zFront, z);
      zRear = Math.min(zRear, z);
      xMax = Math.max(xMax, Math.abs(x));
      yMin = Math.min(yMin, y);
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
  const yBodyTop = fender.max[1]!;
  const yc = (yMin + yBodyTop) / 2;
  const screenF = boundsOf("windscreen");
  const screenR = boundsOf("rearScreen");
  const glassSide = boundsOf("glassR");
  const door = boundsOf("doorR");
  const cowlZ = screenF ? screenF.max[2]! : zFront - 1.2;
  const lcFront = Math.min(T.crushLengthM, 0.94 * (zFront - cowlZ));
  const lcRear = Math.min(T.crushLengthM * 0.75, 0.94 * (screenR ? (zRear - screenR.min[2]!) * -1 + 0.8 : 0.8));
  const stretch = Math.pow((zFront - zRear) / 2 / xMax, T.angleStretch * 0.5);
  const capsuleLo = zRear + 0.5;
  const capsuleHi = zFront - 0.5;

  // ---- sector zones
  const zones: Zone[] = [];
  for (let k = 0; k < 8; k++) {
    const a = k * HALF_PI_4;
    const ux = Math.sin(a);
    const uz = Math.cos(a);
    const side = k === 2 || k === 6;
    const mirrored = k > 4;
    const canon = mirrored ? 8 - k : k;
    const rng = mulberry32(hashString(`${dims.classId}/zone/${canon}`));
    let extent = -Infinity;
    for (const r of paint.ranges) {
      if (isInner(r.id) || r.id === "wing" || r.id === "mirrorL" || r.id === "mirrorR") continue;
      for (let v = r.start; v < r.start + r.count; v++)
        extent = Math.max(extent, paint.rest[v * 3]! * ux + paint.rest[v * 3 + 2]! * uz);
    }
    const front = uz > 0.3;
    const rear = uz < -0.3;
    const Lc = side ? T.sideLengthM : front ? (rear ? 0 : lcFront) : rear ? lcRear : lcFront;
    const cap = side ? T.capSideM : T.capEndM;
    // the crush profile: kinks at two seeded depths
    const s1 = 0.24 + rng() * 0.14;
    const v1 = 0.7 + rng() * 0.14;
    const s2 = 0.52 + rng() * 0.16;
    const v2 = 0.28 + rng() * 0.14;
    const folds: Fold[] = [];
    if (!side) {
      const n = 3;
      for (let i = 0; i < n; i++) {
        const base = (0.2 + (0.6 * i) / (n - 1)) * Lc;
        folds.push({
          c: base + (rng() - 0.5) * 0.1 * Lc,
          w: Lc * (0.13 + rng() * 0.05),
          m: (rng() - 0.5) * 0.9,
          q: (rng() - 0.5) * 0.7,
          amp: (i % 2 === 0 ? 1 : -1) * (0.75 + rng() * 0.4),
        });
      }
      // the end of the car rolls up about a slanted line (a curled hood, a lifted boot lid)
      folds.push({
        c: Lc * (0.4 + rng() * 0.12),
        w: Lc * (0.3 + rng() * 0.1),
        m: (rng() - 0.5) * 0.8,
        q: (rng() - 0.5) * 0.5,
        amp: 0.6 + rng() * 0.25,
        ramp: true,
      });
    } else {
      // across the door: slanted creases up the skin, at seeded places along the car
      const z0 = door ? door.min[2]! : -0.3;
      const z1 = door ? door.max[2]! : 0.8;
      const n = 3;
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        folds.push({
          c: z0 + (z1 - z0) * (0.12 + 0.76 * t) + (rng() - 0.5) * 0.08,
          w: 0.07 + rng() * 0.04,
          m: (rng() - 0.5) * 1.4,
          q: (rng() - 0.5) * 0.5,
          amp: (i % 2 === 0 ? 1 : -1) * (0.8 + rng() * 0.35),
        });
      }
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
      bow: side ? 0.15 : T.endBow,
      tHalf: side ? 1 : Math.max(0.8, xMax * 1.1),
      side,
      zA: door ? door.min[2]! - 0.3 : -0.6,
      zB: door ? door.max[2]! + 0.3 : 1.1,
      folds,
      dents: [],
    });
  }

  // ---- statics of every vertex: sector blend, roof weight, distance to glass, reach of the tyres
  const glassPts: number[] = [];
  const pushEdge = (m: DamageMeshData, a: number, b: number): void => {
    const ax = m.rest[a * 3]!;
    const ay = m.rest[a * 3 + 1]!;
    const az = m.rest[a * 3 + 2]!;
    const dx = m.rest[b * 3]! - ax;
    const dy = m.rest[b * 3 + 1]! - ay;
    const dz = m.rest[b * 3 + 2]! - az;
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.04));
    for (let i = 0; i <= n; i++) glassPts.push(ax + (dx * i) / n, ay + (dy * i) / n, az + (dz * i) / n);
  };
  for (const m of meshes)
    for (const r of m.ranges) {
      if (!(GLASS_IDS as readonly string[]).includes(r.id)) continue;
      const lo = r.start;
      const hi = r.start + r.count;
      for (let t = 0; t < m.indices.length; t += 3) {
        const a = m.indices[t]!;
        if (a < lo || a >= hi) continue;
        pushEdge(m, a, m.indices[t + 1]!);
        pushEdge(m, m.indices[t + 1]!, m.indices[t + 2]!);
        pushEdge(m, m.indices[t + 2]!, a);
      }
    }
  const roofB = boundsOf("roof")!;
  const yRoof0 = (glassSide ? glassSide.min[1]! : roofB.min[1]!) + 0.06;
  const yRoof1 = yRoof0 + 0.16;
  const zRoof0 = screenR ? screenR.min[2]! - 0.05 : roofB.min[2]!;
  const zRoof1 = screenF ? screenF.max[2]! + 0.03 : roofB.max[2]!;
  const wheelReach = dims.wheelRadius + dims.tyreHalfWidth + Math.max(T.capEndM, 0.3) + T.tyreMarginM;

  const statics = (x: number, y: number, z: number): { sec: number; f: number; roofW: number } => {
    let ang = Math.atan2(x * stretch, z);
    if (ang < 0) ang += 2 * Math.PI;
    const s = ang / HALF_PI_4;
    const i = Math.floor(s);
    const f = s - i;
    const roofW = smooth(yRoof0, yRoof1, y) * smooth(zRoof0, zRoof0 + 0.12, z) * (1 - smooth(zRoof1 - 0.12, zRoof1, z));
    return { sec: i % 8, f, roofW };
  };

  const st: MeshStatic[] = meshes.map((data) => {
    const n = data.rest.length / 3;
    const sec = new Uint8Array(n);
    const secF = new Float32Array(n);
    const roofW = new Float32Array(n);
    const guard = new Float32Array(n);
    const nearWheel = new Uint8Array(n);
    const part = new Int16Array(n);
    const groups = (data.weld.reduce((a, b) => (b > a ? b : a), -1) as number) + 1;
    const guardOf = new Float32Array(groups).fill(-1);
    for (const r of data.ranges) {
      const idx = RANGE_INDEX.get(r.id)!;
      const isGlass = (GLASS_IDS as readonly string[]).includes(r.id);
      for (let v = r.start; v < r.start + r.count; v++) part[v] = idx;
      for (let v = r.start; v < r.start + r.count; v++) {
        const x = data.rest[v * 3]!;
        const y = data.rest[v * 3 + 1]!;
        const z = data.rest[v * 3 + 2]!;
        const s = statics(x, y, z);
        sec[v] = s.sec;
        secF[v] = s.f;
        roofW[v] = s.roofW;
        const g = data.weld[v]!;
        if (guardOf[g]! < 0) {
          let best = Infinity;
          if (isGlass) best = 0;
          else
            for (let k = 0; k < glassPts.length; k += 3) {
              const dx = glassPts[k]! - x;
              const dy = glassPts[k + 1]! - y;
              const dz = glassPts[k + 2]! - z;
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 < best) best = d2;
            }
          guardOf[g] = smooth(T.glassGuardM[0]!, T.glassGuardM[1]!, Math.sqrt(best));
        }
        guard[v] = guardOf[g]!;
        let mask = 0;
        for (let w = 0; w < dims.wheels.length; w++) {
          const c = dims.wheels[w]!;
          if ((x - c[0]) ** 2 + (y - c[1]) ** 2 + (z - c[2]) ** 2 < wheelReach * wheelReach) mask |= 1 << w;
        }
        nearWheel[v] = mask;
      }
    }
    // triangles: rest face normals, valence, the triangle range of every part range
    const tris = data.indices.length / 3;
    const triN = new Float32Array(tris * 3);
    const valence = new Uint16Array(n);
    const triStart = new Int32Array(RANGE_IDS.length).fill(0);
    const triEnd = new Int32Array(RANGE_IDS.length).fill(0);
    const seen = new Uint8Array(RANGE_IDS.length);
    for (let t = 0; t < tris; t++) {
      const a = data.indices[t * 3]!;
      const b = data.indices[t * 3 + 1]!;
      const c = data.indices[t * 3 + 2]!;
      valence[a]!++;
      valence[b]!++;
      valence[c]!++;
      const p = part[a]!;
      if (!seen[p]) {
        seen[p] = 1;
        triStart[p] = t;
      }
      triEnd[p] = t + 1;
      faceNormal(data.rest, a, b, c, triN, t * 3);
    }
    const base = data.rest.slice();
    const centre = new Float32Array(RANGE_IDS.length * 3);
    for (const r of data.ranges) {
      const b = data.bounds[r.id]!;
      const i = RANGE_INDEX.get(r.id)!;
      centre[i * 3] = (b.min[0] + b.max[0]) / 2;
      centre[i * 3 + 1] = (b.min[1] + b.max[1]) / 2;
      centre[i * 3 + 2] = (b.min[2] + b.max[2]) / 2;
      if (!isInner(r.id)) continue;
      for (let v = r.start; v < r.start + r.count; v++) {
        base[v * 3] = centre[i * 3]!;
        base[v * 3 + 1] = centre[i * 3 + 1]!;
        base[v * 3 + 2] = centre[i * 3 + 2]!;
      }
    }
    return {
      data,
      sec,
      secF,
      roofW,
      guard,
      nearWheel,
      part,
      triStart,
      triEnd,
      triN,
      valence,
      groups,
      memoStamp: new Int32Array(groups),
      memo: new Float32Array(groups * 3),
      delta: new Float32Array(n * 3),
      base,
      centre,
    };
  });

  // ---- dents: seeded centres on the rest paint (the left zones mirror the right ones)
  const normalOf = (v: number): [number, number, number] => [
    paint.restNormals[v * 3]!,
    paint.restNormals[v * 3 + 1]!,
    paint.restNormals[v * 3 + 2]!,
  ];
  const paintSt = st[meshes.indexOf(paint)]!;
  const makeDent = (
    rng: () => number,
    c: [number, number, number],
    n: [number, number, number],
    level: number,
  ): Dent => {
    // two tangent axes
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
    const r1: [number, number, number] = [e1[0] * cs + e2[0] * sn, e1[1] * cs + e2[1] * sn, e1[2] * cs + e2[2] * sn];
    const r2: [number, number, number] = [-e1[0] * sn + e2[0] * cs, -e1[1] * sn + e2[1] * cs, -e1[2] * sn + e2[2] * cs];
    const R = 0.2 + rng() * 0.14;
    return {
      c,
      dir: [-n[0], -n[1], -n[2]],
      e1: r1,
      e2: r2,
      ra: R * (0.75 + rng() * 0.5),
      rb: R * (0.75 + rng() * 0.5),
      depth: 0.8 + rng() * 0.45,
      level,
    };
  };
  const candidates = (zi: number): number[] => {
    const Z = zones[zi]!;
    const out: number[] = [];
    for (const r of paint.ranges) {
      if (isInner(r.id) || r.id === "wing" || r.id === "mirrorL" || r.id === "mirrorR" || r.id === "floor") continue;
      for (let v = r.start; v < r.start + r.count; v++) {
        const w = paintSt.sec[v] === zi ? 1 - paintSt.secF[v]! : paintSt.sec[v] === (zi + 7) % 8 ? paintSt.secF[v]! : 0;
        if (w < 0.7 || paintSt.guard[v]! < 0.8) continue;
        const x = paint.rest[v * 3]!;
        const y = paint.rest[v * 3 + 1]!;
        const z = paint.rest[v * 3 + 2]!;
        const n = normalOf(v);
        const d = Z.extent - (x * Z.ux + z * Z.uz);
        if (d > Z.Lc * 0.9) continue;
        if (zi === 1 || zi === 2 || zi === 3) if (x < 0.05) continue;
        const face = n[0] * Z.ux + n[2] * Z.uz > (Z.side ? 0.85 : 0.35);
        const top = n[1] > 0.75 && !Z.side;
        if (!face && !top) continue;
        if (Z.side) {
          const win = smooth(Z.zA, Z.zA + 0.3, z) * (1 - smooth(Z.zB - 0.3, Z.zB, z));
          if (win < 0.9 || y < 0.35 || y > 0.8) continue;
        }
        out.push(v);
      }
    }
    return out;
  };
  for (let canon = 0; canon <= 4; canon++) {
    const rng = mulberry32(hashString(`${dims.classId}/dents/${canon}`));
    const cand = candidates(canon);
    const Z = zones[canon]!;
    const picked: number[] = [];
    // greedy with a minimum spacing, in a seeded order
    const order = cand
      .map((v, i) => [v, rng() + i * 0])
      .sort((a, b) => a[1]! - b[1]!)
      .map((e) => e[0]!);
    for (const v of order) {
      if (picked.length >= T.dentCount) break;
      let ok = true;
      for (const p of picked)
        if (
          Math.hypot(
            paint.rest[v * 3]! - paint.rest[p * 3]!,
            paint.rest[v * 3 + 1]! - paint.rest[p * 3 + 1]!,
            paint.rest[v * 3 + 2]! - paint.rest[p * 3 + 2]!,
          ) < 0.34
        )
          ok = false;
      if (ok) picked.push(v);
    }
    picked.forEach((v, j) => {
      const c: [number, number, number] = [paint.rest[v * 3]!, paint.rest[v * 3 + 1]!, paint.rest[v * 3 + 2]!];
      const level = j < 2 ? 2 : j < 4 ? 3 : 4;
      Z.dents.push(makeDent(rng, c, normalOf(v), level));
      if (canon >= 1 && canon <= 3) {
        const m = zones[8 - canon]!;
        const n = normalOf(v);
        // the same dent seen in a mirror: the tangent axes of the mirrored dent are the mirrored axes
        const d = Z.dents[Z.dents.length - 1]!;
        m.dents.push({
          c: [-d.c[0], d.c[1], d.c[2]],
          dir: [-d.dir[0], d.dir[1], d.dir[2]],
          e1: [-d.e1[0], d.e1[1], d.e1[2]],
          e2: [-d.e2[0], d.e2[1], d.e2[2]],
          ra: d.ra,
          rb: d.rb,
          depth: d.depth,
          level: d.level,
        });
        void n;
      }
    });
  }
  // the roof: dents and creases across it
  const roofRng = mulberry32(hashString(`${dims.classId}/roof`));
  const roofDents: Dent[] = [];
  {
    const cand: number[] = [];
    for (const r of paint.ranges) {
      if (r.id !== "roof") continue;
      for (let v = r.start; v < r.start + r.count; v++)
        if (paintSt.roofW[v]! > 0.9 && paintSt.guard[v]! > 0.85 && paint.restNormals[v * 3 + 1]! > 0.8) cand.push(v);
    }
    const order = cand
      .map((v) => [v, roofRng()] as const)
      .sort((a, b) => a[1] - b[1])
      .map((e) => e[0]);
    const picked: number[] = [];
    for (const v of order) {
      if (picked.length >= 4) break;
      let ok = true;
      for (const p of picked)
        if (
          Math.hypot(
            paint.rest[v * 3]! - paint.rest[p * 3]!,
            paint.rest[v * 3 + 1]! - paint.rest[p * 3 + 1]!,
            paint.rest[v * 3 + 2]! - paint.rest[p * 3 + 2]!,
          ) < 0.4
        )
          ok = false;
      if (ok) picked.push(v);
    }
    picked.forEach((v, j) =>
      roofDents.push(
        makeDent(
          roofRng,
          [paint.rest[v * 3]!, paint.rest[v * 3 + 1]!, paint.rest[v * 3 + 2]!],
          normalOf(v),
          j < 2 ? 2 : 3,
        ),
      ),
    );
  }
  const roofFolds: Fold[] = [];
  for (let i = 0; i < 3; i++) {
    roofFolds.push({
      c: zRoof0 + (zRoof1 - zRoof0) * (0.2 + 0.3 * i + (roofRng() - 0.5) * 0.08),
      w: 0.14 + roofRng() * 0.06,
      m: (roofRng() - 0.5) * 0.9,
      q: (roofRng() - 0.5) * 0.6,
      amp: (i % 2 === 0 ? 1 : -0.6) * (0.8 + roofRng() * 0.3),
    });
  }

  // ---- parts: bounds, hinges, hang directions
  interface PartPose {
    def: PartDef;
    pivot: [number, number, number];
    axis: [number, number, number];
    sign: number;
    yaw: number;
    index: number;
  }
  const poses: PartPose[] = [];
  const HANG_PREF: Partial<Record<string, [number, number, number]>> = {
    bumperF: [0, -0.3, 1],
    bumperR: [0, -0.3, -1],
    mirrorL: [0, -0.2, -1],
    mirrorR: [0, -0.2, -1],
    exhaustL: [0, -1, 0],
    exhaustR: [0, -1, 0],
  };
  for (const def of PARTS) {
    if (def.hang === null || !def.hinge) continue;
    const b = boundsOf(def.id);
    if (!b) continue;
    const pivot = hingePoint(b, def.hinge, def.side);
    const c0: [number, number, number] = [
      (b.min[0] + b.max[0]) / 2 - pivot[0],
      (b.min[1] + b.max[1]) / 2 - pivot[1],
      (b.min[2] + b.max[2]) / 2 - pivot[2],
    ];
    const ax = def.hinge.axis;
    const al = Math.hypot(ax[0], ax[1], ax[2]);
    const axis: [number, number, number] = [ax[0] / al, ax[1] / al, ax[2] / al];
    const pref = HANG_PREF[def.id] ?? [0, -1, 0];
    const test = rotateAxis(c0, axis, 0.3);
    let sign = (test[0] - c0[0]) * pref[0] + (test[1] - c0[1]) * pref[1] + (test[2] - c0[2]) * pref[2] >= 0 ? 1 : -1;
    // a hanging bumper also slips a little to one side (a seeded corner)
    const rr = mulberry32(hashString(`${dims.classId}/hang/${def.id}`));
    const yaw = def.id.startsWith("bumper") ? (rr() < 0.5 ? -1 : 1) * (0.1 + rr() * 0.06) : 0;
    void sign;
    sign = sign >= 0 ? 1 : -1;
    poses.push({ def, pivot, axis, sign, yaw, index: poses.length });
  }
  const hangAngle = (id: string): number =>
    id.startsWith("bumper") ? T.hangRad.bumper : id.startsWith("mirror") ? T.hangRad.mirror : T.hangRad.exhaust;

  // ---- tyres
  const swing = dims.maxSteer;
  const steers = [0, swing * 0.5, -swing * 0.5, swing, -swing];
  const hw = dims.tyreHalfWidth;
  const R = dims.wheelRadius;
  const margin = T.tyreMarginM;
  /** Whether (x, y, z) is inside the swept volume (plus margin) of a tyre in `mask`. */
  const insideTyres = (mask: number, x: number, y: number, z: number): boolean => {
    for (let w = 0; w < dims.wheels.length; w++) {
      if (!(mask & (1 << w))) continue;
      const c = dims.wheels[w]!;
      const n = c[2] > 0 ? steers.length : 1;
      for (let i = 0; i < n; i++) {
        const cs = Math.cos(steers[i]!);
        const sn = Math.sin(steers[i]!);
        const rx = x - c[0];
        const rz = z - c[2];
        const lx = rx * cs - rz * sn;
        const lz = rx * sn + rz * cs;
        if (Math.abs(lx) < hw + margin && Math.hypot(y - c[1], lz) < R + margin) return true;
      }
    }
    return false;
  };

  const restInsideTyre = 0;

  // ---- the field
  const gain = T.facetGain;
  const levelsL = new Int32Array(BODY_ZONE_COUNT);
  const field = new Float64Array(3);
  const zoneCaps = new Float64Array(8);

  const gProfile = (Z: Zone, s: number): number => {
    if (s <= 0) return 1;
    if (s >= 1) return 0;
    if (s < Z.s1) return 1 + ((Z.v1 - 1) * s) / Z.s1;
    if (s < Z.s2) return Z.v1 + ((Z.v2 - Z.v1) * (s - Z.s1)) / (Z.s2 - Z.s1);
    return Z.v2 * (1 - (s - Z.s2) / (1 - Z.s2));
  };

  const dentField = (d: Dent, depth: number, x: number, y: number, z: number, out: Float64Array, wgt: number): void => {
    const vx = x - d.c[0];
    const vy = y - d.c[1];
    const vz = z - d.c[2];
    const hn = -(vx * d.dir[0] + vy * d.dir[1] + vz * d.dir[2]);
    const reach = 0.7 * Math.max(d.ra, d.rb);
    if (Math.abs(hn) > reach) return;
    const a = (vx * d.e1[0] + vy * d.e1[1] + vz * d.e1[2]) / d.ra;
    const b = (vx * d.e2[0] + vy * d.e2[1] + vz * d.e2[2]) / d.rb;
    // a hexagon: flat flanks, a flat floor
    const u = Math.max(Math.abs(a), Math.abs(a * 0.5 + b * 0.866), Math.abs(a * 0.5 - b * 0.866));
    if (u >= 1) return;
    const shape = u < 0.35 ? 1 : (1 - u) / 0.65;
    const k = shape * (1 - smooth(0.35 * reach, reach, Math.abs(hn))) * depth * wgt;
    out[0]! += d.dir[0] * k;
    out[1]! += d.dir[1] * k;
    out[2]! += d.dir[2] * k;
  };

  /** The displacement of a point (field[0..2]); statics are those of the vertex (or of the point itself). */
  const evalField = (
    x: number,
    y: number,
    z: number,
    sec: number,
    secF: number,
    roofW: number,
    guard: number,
    out: Float64Array,
  ): void => {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    let cap = 0;
    // the outward direction of the body (a capsule round the car's axis) for the folds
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
      const L = levelsL[zi]!;
      if (L < 2) continue;
      const Z = zones[zi]!;
      cap += w * Z.cap;
      let win = 1;
      if (Z.side) win = smooth(Z.zA, Z.zA + 0.3, z) * (1 - smooth(Z.zB - 0.3, Z.zB, z));
      const d = Math.max(0, Z.extent - (x * Z.ux + z * Z.uz));
      const tc = Z.tSign * (x * Z.tx + z * Z.tz);
      if (d < Z.Lc && win > 0) {
        const s = d / Z.Lc;
        const bowT = Math.min(1, (tc * tc) / (Z.tHalf * Z.tHalf));
        const S = Z.cap * T.crush[L]! * gProfile(Z, s) * (1 + Z.bow * (1 - bowT)) * w * win;
        out[0]! -= S * Z.ux;
        out[2]! -= S * Z.uz;
        const amp = T.pleatM[L]!;
        if (amp > 0 && guard > 0) {
          let W = 0;
          let rampLift = 0;
          for (const f of Z.folds) {
            const phase = Z.side
              ? tc * 0 + z + f.m * (y - yc) + f.q * Math.abs(y - yc)
              : d + f.m * tc + f.q * Math.abs(tc);
            const xi = (phase - f.c) / f.w;
            if (f.ramp) {
              if (xi < 0) rampLift += f.amp * Math.min(1, -xi);
              continue;
            }
            const h = 1 - Math.abs(xi);
            if (h > 0) W += f.amp * h;
          }
          if (rampLift > 0) out[1]! += rampLift * amp * w * (1 - s * s) * guard * win;
          const P = W * amp * w * (1 - s) * guard * win;
          if (Z.side) {
            out[0]! += Z.ux * -P;
          } else {
            out[0]! += ox * P;
            out[1]! += oy * P;
            out[2]! += oz * P;
          }
        }
      }
      if (guard > 0)
        for (const dn of Z.dents)
          if (L >= dn.level) dentField(dn, T.dentM[L]! * dn.depth, x, y, z, out, w * guard * win);
    }
    // the roof: sagging, creases across it, dents
    const LR = levelsL[8]!;
    if (roofW > 0 && LR >= 2) {
      const cap2 = TUNING.damage.body.deform.capRoofM * roofW;
      cap += cap2;
      if (guard > 0) {
        const xr = xMax * 0.9;
        const sag = Math.max(0, 1 - (x * x) / (xr * xr));
        let W = 0;
        for (const f of roofFolds) {
          const xi = (z + f.m * x + f.q * Math.abs(x) - f.c) / f.w;
          const h = 1 - Math.abs(xi);
          if (h > 0) W += f.amp * h;
        }
        const depth = T.capRoofM * T.roofCrease[LR]! * (0.45 * sag + 0.55 * Math.max(0, W) * sag) * roofW * guard;
        out[1]! -= depth;
        const dd = field; // scratch is `out` itself: dents add straight into it
        void dd;
        for (const dn of roofDents)
          if (LR >= dn.level) dentField(dn, T.dentM[LR]! * dn.depth, x, y, z, out, roofW * guard);
      }
    }
    // the cap
    const mag = Math.hypot(out[0]!, out[1]!, out[2]!);
    if (mag > cap && mag > 0) {
      const k = cap / mag;
      out[0] = out[0]! * k;
      out[1] = out[1]! * k;
      out[2] = out[2]! * k;
    }
  };
  void zoneCaps;

  // ---- outputs
  const out: DeformOut[] =
    outputs ??
    st.map((s) => ({ positions: new Float32Array(s.data.rest.length), normals: new Float32Array(s.data.rest.length) }));
  const initial: DeformOut[] = st.map((s) => ({ positions: s.base.slice(), normals: s.data.restNormals.slice() }));
  for (let m = 0; m < st.length; m++) {
    out[m]!.positions.set(initial[m]!.positions);
    out[m]!.normals.set(initial[m]!.normals);
  }

  // ---- apply
  const state = new Int8Array(RANGE_IDS.length); // 0 attached, 1 hung, 2 gone (collapsed); inner: 0 folded, 1 open
  const rot = new Float64Array(PARTS.length * 9);
  const pivotLive = new Float64Array(PARTS.length * 3);
  const hasRot = new Uint8Array(RANGE_IDS.length);
  const rotOf = new Int16Array(RANGE_IDS.length);
  const dentRotTmp = new Float64Array(9);
  let stamp = 0;

  const apply = (levels: ArrayLike<number>): void => {
    let any = false;
    for (let i = 0; i < BODY_ZONE_COUNT; i++) {
      const v = levels[i] as number;
      const l = v > 0 ? Math.min(BODY_LEVEL_MAX, Math.floor(v)) : 0;
      levelsL[i] = l;
      if (l >= 2) any = true;
    }
    for (let m = 0; m < st.length; m++) {
      out[m]!.positions.set(initial[m]!.positions);
      out[m]!.normals.set(initial[m]!.normals);
    }
    if (!any) return;
    stamp++;
    // part states
    state.fill(0);
    hasRot.fill(0);
    const partLevel = (def: PartDef): number => {
      let l = 0;
      for (const z of def.zones) if (levelsL[z]! > l) l = levelsL[z]!;
      return l;
    };
    for (const def of PARTS) {
      const l = partLevel(def);
      const idx = RANGE_INDEX.get(def.id)!;
      if (def.gone !== null && l >= def.gone) state[idx] = 2;
      else if (def.hang !== null && l >= def.hang) state[idx] = 1;
      if (state[idx]! > 0)
        for (const inner of def.uncovers) {
          const ii = RANGE_INDEX.get(inner);
          if (ii !== undefined) state[ii] = 1;
        }
    }
    // hung parts: the turn, about the hinge as the crush has moved it
    for (const pz of poses) {
      const idx = RANGE_INDEX.get(pz.def.id)!;
      if (state[idx] !== 1) continue;
      const b = boundsOf(pz.def.id)!;
      void b;
      const p = pz.pivot;
      const s = statics(p[0], p[1], p[2]);
      evalField(p[0], p[1], p[2], s.sec, s.f, s.roofW, 1, field);
      const pi = pz.index * 3;
      pivotLive[pi] = p[0] + field[0]!;
      pivotLive[pi + 1] = p[1] + field[1]!;
      pivotLive[pi + 2] = p[2] + field[2]!;
      const l = partLevel(pz.def);
      const ang = pz.sign * hangAngle(pz.def.id) * (1 + 0.15 * (l - (pz.def.hang ?? l)));
      buildRot(rot, pz.index * 9, pz.axis, ang, pz.yaw);
      hasRot[idx] = 1;
      rotOf[idx] = pz.index;
    }
    void dentRotTmp;

    for (let m = 0; m < st.length; m++) {
      const s = st[m]!;
      const d = s.data;
      const pos = out[m]!.positions;
      const nor = out[m]!.normals;
      for (const r of d.ranges) {
        const ri = RANGE_INDEX.get(r.id)!;
        const stt = state[ri]!;
        const inner = isInner(r.id);
        if (inner && stt === 0) continue;
        if (!inner && stt === 2) {
          for (let v = r.start; v < r.start + r.count; v++) {
            pos[v * 3] = s.centre[ri * 3]!;
            pos[v * 3 + 1] = s.centre[ri * 3 + 1]!;
            pos[v * 3 + 2] = s.centre[ri * 3 + 2]!;
          }
          continue;
        }
        const turned = hasRot[ri] === 1;
        const ro = rotOf[ri]! * 9;
        const pv = rotOf[ri]! * 3;
        let touched = turned;
        for (let v = r.start; v < r.start + r.count; v++) {
          const g = d.weld[v]!;
          if (s.memoStamp[g] !== stamp) {
            s.memoStamp[g] = stamp;
            const x = d.rest[v * 3]!;
            const y = d.rest[v * 3 + 1]!;
            const z = d.rest[v * 3 + 2]!;
            evalField(x, y, z, s.sec[v]!, s.secF[v]!, s.roofW[v]!, s.guard[v]!, field);
            if (s.nearWheel[v] && (field[0] !== 0 || field[1] !== 0 || field[2] !== 0)) {
              const mk = s.nearWheel[v]!;
              if (insideTyres(mk, x + field[0]!, y + field[1]!, z + field[2]!)) {
                // the largest share of the push that stays out of the tyres (nothing when it starts inside)
                let lo = 0;
                let hi = 1;
                for (let it = 0; it < 8; it++) {
                  const mid = (lo + hi) / 2;
                  if (insideTyres(mk, x + field[0]! * mid, y + field[1]! * mid, z + field[2]! * mid)) hi = mid;
                  else lo = mid;
                }
                if (insideTyres(mk, x, y, z)) lo = 0;
                field[0] = field[0]! * lo;
                field[1] = field[1]! * lo;
                field[2] = field[2]! * lo;
              }
            }
            s.memo[g * 3] = field[0]!;
            s.memo[g * 3 + 1] = field[1]!;
            s.memo[g * 3 + 2] = field[2]!;
          }
          let x = d.rest[v * 3]! + s.memo[g * 3]!;
          let y = d.rest[v * 3 + 1]! + s.memo[g * 3 + 1]!;
          let z = d.rest[v * 3 + 2]! + s.memo[g * 3 + 2]!;
          if (s.memo[g * 3] !== 0 || s.memo[g * 3 + 1] !== 0 || s.memo[g * 3 + 2] !== 0) touched = true;
          if (turned) {
            const rx = x - pivotLive[pv]!;
            const ry = y - pivotLive[pv + 1]!;
            const rz = z - pivotLive[pv + 2]!;
            x = pivotLive[pv]! + rot[ro]! * rx + rot[ro + 1]! * ry + rot[ro + 2]! * rz;
            y = pivotLive[pv + 1]! + rot[ro + 3]! * rx + rot[ro + 4]! * ry + rot[ro + 5]! * rz;
            z = pivotLive[pv + 2]! + rot[ro + 6]! * rx + rot[ro + 7]! * ry + rot[ro + 8]! * rz;
          }
          pos[v * 3] = x;
          pos[v * 3 + 1] = y;
          pos[v * 3 + 2] = z;
        }
        if (!touched) continue;
        // normals: the rest normal (turned with the part) plus the tilt of the triangles
        const t0 = s.triStart[ri]!;
        const t1 = s.triEnd[ri]!;
        const delta = s.delta;
        for (let v = r.start * 3; v < (r.start + r.count) * 3; v++) delta[v] = 0;
        for (let t = t0; t < t1; t++) {
          const a = d.indices[t * 3]!;
          const b = d.indices[t * 3 + 1]!;
          const c = d.indices[t * 3 + 2]!;
          const ux = pos[b * 3]! - pos[a * 3]!;
          const uy = pos[b * 3 + 1]! - pos[a * 3 + 1]!;
          const uz = pos[b * 3 + 2]! - pos[a * 3 + 2]!;
          const wx = pos[c * 3]! - pos[a * 3]!;
          const wy = pos[c * 3 + 1]! - pos[a * 3 + 1]!;
          const wz = pos[c * 3 + 2]! - pos[a * 3 + 2]!;
          let nx = uy * wz - uz * wy;
          let ny = uz * wx - ux * wz;
          let nz = ux * wy - uy * wx;
          const len = Math.hypot(nx, ny, nz);
          if (len < 1e-12) continue;
          nx /= len;
          ny /= len;
          nz /= len;
          let fx = s.triN[t * 3]!;
          let fy = s.triN[t * 3 + 1]!;
          let fz = s.triN[t * 3 + 2]!;
          if (turned) {
            const ox = rot[ro]! * fx + rot[ro + 1]! * fy + rot[ro + 2]! * fz;
            const oy = rot[ro + 3]! * fx + rot[ro + 4]! * fy + rot[ro + 5]! * fz;
            const oz = rot[ro + 6]! * fx + rot[ro + 7]! * fy + rot[ro + 8]! * fz;
            fx = ox;
            fy = oy;
            fz = oz;
          }
          const dx = (nx - fx) * gain;
          const dy = (ny - fy) * gain;
          const dz = (nz - fz) * gain;
          for (const v of [a, b, c]) {
            const k = 1 / s.valence[v]!;
            delta[v * 3] = delta[v * 3]! + dx * k;
            delta[v * 3 + 1] = delta[v * 3 + 1]! + dy * k;
            delta[v * 3 + 2] = delta[v * 3 + 2]! + dz * k;
          }
        }
        for (let v = r.start; v < r.start + r.count; v++) {
          let nx = d.restNormals[v * 3]!;
          let ny = d.restNormals[v * 3 + 1]!;
          let nz = d.restNormals[v * 3 + 2]!;
          if (turned) {
            const ox = rot[ro]! * nx + rot[ro + 1]! * ny + rot[ro + 2]! * nz;
            const oy = rot[ro + 3]! * nx + rot[ro + 4]! * ny + rot[ro + 5]! * nz;
            const oz = rot[ro + 6]! * nx + rot[ro + 7]! * ny + rot[ro + 8]! * nz;
            nx = ox;
            ny = oy;
            nz = oz;
          }
          nx += delta[v * 3]!;
          ny += delta[v * 3 + 1]!;
          nz += delta[v * 3 + 2]!;
          const l = Math.hypot(nx, ny, nz);
          if (l > 1e-9) {
            nor[v * 3] = nx / l;
            nor[v * 3 + 1] = ny / l;
            nor[v * 3 + 2] = nz / l;
          }
        }
      }
    }
  };

  return {
    out,
    initial,
    apply,
    restInsideTyre,
    zones: zones.map((z) => ({ u: [z.ux, z.uz], extent: z.extent, crushLength: z.Lc, cap: z.cap })),
  };
}

// ------------------------------------------------------------------------------------------------------ helpers

function faceNormal(pos: Float32Array, a: number, b: number, c: number, out: Float32Array, o: number): void {
  const ux = pos[b * 3]! - pos[a * 3]!;
  const uy = pos[b * 3 + 1]! - pos[a * 3 + 1]!;
  const uz = pos[b * 3 + 2]! - pos[a * 3 + 2]!;
  const wx = pos[c * 3]! - pos[a * 3]!;
  const wy = pos[c * 3 + 1]! - pos[a * 3 + 1]!;
  const wz = pos[c * 3 + 2]! - pos[a * 3 + 2]!;
  const nx = uy * wz - uz * wy;
  const ny = uz * wx - ux * wz;
  const nz = ux * wy - uy * wx;
  const l = Math.hypot(nx, ny, nz);
  if (l < 1e-12) {
    out[o] = 0;
    out[o + 1] = 0;
    out[o + 2] = 0;
  } else {
    out[o] = nx / l;
    out[o + 1] = ny / l;
    out[o + 2] = nz / l;
  }
}

function rotateAxis(v: readonly number[], axis: readonly number[], ang: number): [number, number, number] {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const dot = axis[0]! * v[0]! + axis[1]! * v[1]! + axis[2]! * v[2]!;
  const cx = axis[1]! * v[2]! - axis[2]! * v[1]!;
  const cy = axis[2]! * v[0]! - axis[0]! * v[2]!;
  const cz = axis[0]! * v[1]! - axis[1]! * v[0]!;
  return [
    v[0]! * c + cx * s + axis[0]! * dot * (1 - c),
    v[1]! * c + cy * s + axis[1]! * dot * (1 - c),
    v[2]! * c + cz * s + axis[2]! * dot * (1 - c),
  ];
}

/** Writes the 3 x 3 matrix of (a turn of `yaw` about +y) after (a turn of `ang` about `axis`) at `o` (row major). */
function buildRot(m: Float64Array, o: number, axis: readonly number[], ang: number, yaw: number): void {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const t = 1 - c;
  const x = axis[0]!;
  const y = axis[1]!;
  const z = axis[2]!;
  const a = [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,
    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,
    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c,
  ];
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      m[o + i * 3 + j] = ry[i * 3]! * a[j]! + ry[i * 3 + 1]! * a[3 + j]! + ry[i * 3 + 2]! * a[6 + j]!;
}
