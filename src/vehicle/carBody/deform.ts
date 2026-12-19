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
//  * Shading comes from the FIELD, not from the triangles: a corner's normal is its rest normal carried through the field's
//    Jacobian (inverse transpose), taken at a point nudged from the corner into its own triangles. Inside a facet every
//    triangle agrees (nobody sees the mesh), the two sides of a crease differ exactly at the crease, because the paint's
//    corners are split there (creaseSplit.ts, only where a fold line can pass). The model of the folds is foldModel.ts.
//  * Zones blend by angle (a hat over two neighbouring sectors), so there is no step at a sector border.
//  * Parts: a hanging part (bumper, mirror, exhaust) turns about its hinge, a gone part collapses to the centre of its
//    bounds, and inner structure unfolds only while a part that covers it hangs or is gone; it takes the same field,
//    so it never stands out of a crushed panel. Fenders, pillars and the roof only dent.
//  * Limits: crush stops at TUNING caps (end, side, roof), no vertex ends up inside a tyre's swept volume (steered
//    front wheels included), and folds fade out near glass so that paint never rises into a pane.
import { TUNING } from "../../config/tuning";
import { mulberry32 } from "../../core/rng";
import { buildFoldModel, recallFoldModel } from "./foldModel";
import { BODY_LEVEL_MAX, BODY_ZONE_COUNT } from "../bodyDamage";
import type { CarSpec } from "../CarClass";
import type { DamageGeometry, DamageMeshData } from "./damageBuild";
import { PARTS, RANGE_IDS, hangLevel, hingePoint, isInner } from "./damageParts";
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
  /**
   * The same work in slices, so a frame can spend a budget on it: `begin(levels)` starts a run (a run still going is
   * finished first), `step(budgetMs)` works for about that long and returns true when the run is done. The slices
   * write into back arrays that are copied into `out` by the last step, so `out` never shows a half-deformed car
   * and stays what the last finished run (or `apply`) made it. The window and light passes come last, one sheet or light
   * per unit of work. `apply` finishes a pending run first and stays the form for warm-up, tests and off-screen use.
   */
  begin(levels: ArrayLike<number>): void;
  step(budgetMs: number): boolean;
  /** A sliced run has begun and is not done. */
  readonly pending: boolean;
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

interface MeshStatic {
  data: Omit<DamageMeshData, "mesh">;
  sec: Uint8Array;
  secF: Float32Array;
  roofW: Float32Array;
  guard: Float32Array;
  /** the same for lights: holds below level 5 */
  lguard: Float32Array;
  /** zones (bits 0..7) and the roof (bit 8) that can move the vertex */
  zmask: Uint16Array;
  /** every zone whose level the field of the vertex reads (its sectors and the roof) */
  dep: Uint16Array;
  /** share of a push that a tyre close by leaves (smooth round the arch) */
  tyreFade: Float32Array;
  /** bit per wheel: the vertex may reach that tyre */
  nearWheel: Uint8Array;
  /** where the shading normal is taken: the corner nudged into its triangles */
  probe: Float32Array;
  part: Int16Array;
  groups: number;
  /** the first vertex of each weld group: the push of a group is taken at its place, whatever copy gets there first */
  groupRep: Int32Array;
  base: Float32Array;
  centre: Float32Array;
}

const RANGE_INDEX = new Map<RangeId, number>(RANGE_IDS.map((id, i) => [id, i]));
const GLASS_IDS: readonly RangeId[] = ["glassL", "glassR", "windscreen", "rearScreen"];

// ------------------------------------------------------------------------------------------------------ prepare

/** Everything about a car of one class and mode that no single car changes (built once, never written to by `apply`). */
function buildPrep(geo: DamageGeometry, dims: DeformDims) {
  const T = TUNING.damage.body.deform;
  const meshes = geo.meshes;
  const paintRest = meshes.find((m) => m.key === "paint")!.rest;
  const model = recallFoldModel(paintRest) ?? buildFoldModel(meshes, dims.classId, geo.mode);
  const zones = model.zones;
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

  // ---- tyres: swept volumes (steered front wheels included)
  const swing = dims.maxSteer;
  const steers = [0, swing * 0.5, -swing * 0.5, swing, -swing];
  const hw = dims.tyreHalfWidth;
  const R = dims.wheelRadius;
  const margin = T.tyreMarginM;
  const wheelReach = R + hw + Math.max(T.capEndM, 0.3) + T.tyreMarginM + T.tyreFadeM;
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
  /** Distance from (x, y, z) to the swept volume of the tyres in `mask` (0 inside). */
  const tyreGap = (mask: number, x: number, y: number, z: number): number => {
    let best = Infinity;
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
        const gx = Math.max(0, Math.abs(lx) - hw);
        const gr = Math.max(0, Math.hypot(y - c[1], lz) - R);
        const d = Math.hypot(gx, gr);
        if (d < best) best = d;
      }
    }
    return best;
  };

  // ---- statics of every vertex
  const st: MeshStatic[] = meshes.map((data) => {
    const n = data.rest.length / 3;
    const sec = new Uint8Array(n);
    const secF = new Float32Array(n);
    const roofW = new Float32Array(n);
    const guard = new Float32Array(n);
    const lguard = new Float32Array(n);
    const zmask = new Uint16Array(n);
    const dep = new Uint16Array(n);
    const tyreFade = new Float32Array(n).fill(1);
    const nearWheel = new Uint8Array(n);
    const part = new Int16Array(n);
    const probe = new Float32Array(n * 3);
    const groups = (data.weld.reduce((a, b) => (b > a ? b : a), -1) as number) + 1;
    const groupRep = new Int32Array(groups).fill(-1);
    for (let v = 0; v < n; v++) if (groupRep[data.weld[v]!]! < 0) groupRep[data.weld[v]!] = v;
    const guardOf = new Float32Array(groups).fill(-1);
    const lguardOf = new Float32Array(groups).fill(-1);
    const stt = { sec: 0, f: 0, roofW: 0 };
    for (const r of data.ranges) {
      const idx = RANGE_INDEX.get(r.id)!;
      const isGlass = (GLASS_IDS as readonly string[]).includes(r.id);
      for (let v = r.start; v < r.start + r.count; v++) {
        part[v] = idx;
        const x = data.rest[v * 3]!;
        const y = data.rest[v * 3 + 1]!;
        const z = data.rest[v * 3 + 2]!;
        model.statics(x, y, z, stt);
        sec[v] = stt.sec;
        secF[v] = stt.f;
        roofW[v] = stt.roofW;
        // the zones that can move the vertex: its sectors, and only where the zone's crush length reaches
        let zm = stt.roofW > 0 ? 256 : 0;
        for (let j = 0; j < 2; j++) {
          const k = j === 0 ? stt.sec : (stt.sec + 1) % 8;
          if (j === 1 && !(stt.f > 0)) break;
          const Zk = zones[k]!;
          const dd = Zk.extent - (x * Zk.ux + z * Zk.uz);
          if (dd < Zk.Lc + 0.03 && (!Zk.side || (z > Zk.zA - 0.02 && z < Zk.zB + 0.02))) zm |= 1 << k;
        }
        zmask[v] = zm;
        dep[v] = (1 << stt.sec) | (stt.f > 0 ? 1 << ((stt.sec + 1) % 8) : 0) | (stt.roofW > 0 ? 256 : 0);
        const g = data.weld[v]!;
        if (guardOf[g]! < 0) guardOf[g] = isGlass ? 0 : model.guardAt(x, y, z);
        guard[v] = guardOf[g]!;
        if (lguardOf[g]! < 0) lguardOf[g] = model.lightGuardAt(x, y, z);
        lguard[v] = lguardOf[g]!;
        let mask = 0;
        for (let w = 0; w < dims.wheels.length; w++) {
          const c = dims.wheels[w]!;
          if ((x - c[0]) ** 2 + (y - c[1]) ** 2 + (z - c[2]) ** 2 < wheelReach * wheelReach) mask |= 1 << w;
        }
        nearWheel[v] = mask;
        if (mask) tyreFade[v] = smooth(margin, margin + T.tyreFadeM, tyreGap(mask, x, y, z));
      }
    }
    // the shading probe: the corner nudged 30 % towards the mean centre of its triangles
    const cx = new Float64Array(n * 3);
    const cnt = new Uint16Array(n);
    for (let t = 0; t < data.indices.length; t += 3) {
      const a = data.indices[t]!;
      const b = data.indices[t + 1]!;
      const c = data.indices[t + 2]!;
      for (let k = 0; k < 3; k++) {
        const mx = (data.rest[a * 3 + k]! + data.rest[b * 3 + k]! + data.rest[c * 3 + k]!) / 3;
        cx[a * 3 + k] = cx[a * 3 + k]! + mx;
        cx[b * 3 + k] = cx[b * 3 + k]! + mx;
        cx[c * 3 + k] = cx[c * 3 + k]! + mx;
      }
      cnt[a]!++;
      cnt[b]!++;
      cnt[c]!++;
    }
    for (let v = 0; v < n; v++)
      for (let k = 0; k < 3; k++) {
        const r0 = data.rest[v * 3 + k]!;
        probe[v * 3 + k] = cnt[v]! > 0 ? r0 + 0.3 * (cx[v * 3 + k]! / cnt[v]! - r0) : r0;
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
      data: { ...data, mesh: undefined as never },
      sec,
      secF,
      roofW,
      guard,
      lguard,
      zmask,
      dep,
      tyreFade,
      nearWheel,
      probe,
      part,
      groups,
      groupRep,
      base,
      centre,
    };
  });

  // ---- parts: hinges and hang poses
  interface PartPose {
    def: PartDef;
    pivot: [number, number, number];
    axis: [number, number, number];
    sign: number;
    /** bumpers: roll about the length of the car (one end drops), the end that drops is on side `rollSide` */
    roll: number;
    width: number;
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
    bootLid: [0, 1, 0], // a sedan's lid pops up on its front hinge
    rearDoorL: [0, 0, -1], // a van's rear doors swing out and back
    rearDoorR: [0, 0, -1],
  };
  for (const def of PARTS) {
    if (hangLevel(def, dims.classId) === null || !def.hinge) continue;
    const b = boundsOf(def.id);
    if (!b) continue;
    let pivot = hingePoint(b, def.hinge, def.side);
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
    const sign = (test[0] - c0[0]) * pref[0] + (test[1] - c0[1]) * pref[1] + (test[2] - c0[2]) * pref[2] >= 0 ? 1 : -1;
    let roll = 0;
    const width = b.max[0] - b.min[0];
    if (def.id.startsWith("bumper")) {
      // one end stays on, the other drops: the pivot is the end that stays
      const rr = mulberry32(hashString(`${dims.classId}/hang2/${def.id}`));
      const dropSide = rr() < 0.5 ? -1 : 1;
      pivot = [-dropSide * (width / 2 - 0.02), b.max[1], (b.min[2] + b.max[2]) / 2];
      roll = (-dropSide * T.hang.bumperDropM) / Math.max(0.5, width - 0.04);
    }
    poses.push({ def, pivot, axis, sign, roll, width, index: poses.length });
  }
  // the hang level of every range on this class (null = never hangs)
  const hangs: (number | null)[] = RANGE_IDS.map((id) => {
    const d = PARTS.find((q) => q.id === id);
    return d ? hangLevel(d, dims.classId) : null;
  });
  const hangAngle = (id: string): number =>
    id === "bootLid"
      ? 0.55
      : id.startsWith("rearDoor")
        ? 0.9
        : id.startsWith("bumper")
          ? T.hang.bumperPitchRad
          : id.startsWith("mirror")
            ? T.hang.mirrorRad
            : T.hang.exhaustRad;

  // ---- lights move as rigid pieces: one translation and one small turn per light, from the field at its centre
  const LIGHTS: RangeId[] = ["headL", "headR", "tailL", "tailR"];
  const lightIdx = new Int8Array(RANGE_IDS.length).fill(-1);
  const lightC = new Float64Array(LIGHTS.length * 3);
  LIGHTS.forEach((id, i) => {
    const b = boundsOf(id);
    if (!b) return;
    lightIdx[RANGE_INDEX.get(id)!] = i;
    for (let k = 0; k < 3; k++) lightC[i * 3 + k] = (b.min[k]! + b.max[k]!) / 2;
  });
  const SHEETS: RangeId[] = ["sheetSideL", "sheetSideR", "sheetWindscreen", "sheetRear"];
  const sheetOff = new Uint8Array(RANGE_IDS.length);
  for (const id of SHEETS) sheetOff[RANGE_INDEX.get(id)!] = 1;

  // ---- window sheets: paint must never lie in front of an uncovered sheet's interior
  const paintIdx = meshes.indexOf(meshes.find((m) => m.key === "paint")!);
  interface SheetInfo {
    ri: number;
    mesh: number;
    /** vertex triples of the sheet's triangles, and +1 / -1: which side of each faces out */
    tris: Int32Array;
    sg: Float32Array;
    cand: Int32Array;
    /** paint triangles (vertex triples) whose box overlaps the sheet's */
    ptris: Int32Array;
    /** paint vertices the sinking can move (candidates and the weld copies of long triangles' corners) */
    affected: Int32Array;
    /** zones the sinking depends on: the sheet's own and those of every affected vertex */
    dep: number;
  }
  const sheets: SheetInfo[] = [];
  const pw = st[paintIdx]!.data.weld;
  const pgroups = (pw.reduce((a, b) => (b > a ? b : a), -1) as number) + 1;
  const gStart = new Int32Array(pgroups + 1);
  for (let v = 0; v < pw.length; v++) gStart[pw[v]! + 1]!++;
  for (let g = 0; g < pgroups; g++) gStart[g + 1] = gStart[g + 1]! + gStart[g]!;
  const gList = new Int32Array(pw.length);
  {
    const fill = gStart.slice(0, pgroups);
    for (let v = 0; v < pw.length; v++) gList[fill[pw[v]!]!++] = v;
  }
  for (const id of SHEETS) {
    const ri = RANGE_INDEX.get(id)!;
    let mi = -1;
    let rg: { start: number; count: number } | null = null;
    st.forEach((q, m) => {
      const r = q.data.ranges.find((e) => e.id === id);
      if (r) {
        mi = m;
        rg = r;
      }
    });
    if (mi < 0 || !rg) continue;
    const r0 = rg as { start: number; count: number };
    const d = st[mi]!.data;
    const tl: number[] = [];
    const sgl: number[] = [];
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let v = r0.start; v < r0.start + r0.count; v++)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, d.rest[v * 3 + k]!);
        hi[k] = Math.max(hi[k]!, d.rest[v * 3 + k]!);
      }
    for (let t = 0; t < d.indices.length; t += 3) {
      const a = d.indices[t]!;
      if (a < r0.start || a >= r0.start + r0.count) continue;
      const b = d.indices[t + 1]!;
      const c = d.indices[t + 2]!;
      const ux = d.rest[b * 3]! - d.rest[a * 3]!;
      const uy = d.rest[b * 3 + 1]! - d.rest[a * 3 + 1]!;
      const uz = d.rest[b * 3 + 2]! - d.rest[a * 3 + 2]!;
      const wx = d.rest[c * 3]! - d.rest[a * 3]!;
      const wy = d.rest[c * 3 + 1]! - d.rest[a * 3 + 1]!;
      const wz = d.rest[c * 3 + 2]! - d.rest[a * 3 + 2]!;
      const nx = uy * wz - uz * wy;
      const ny = uz * wx - ux * wz;
      const nz = ux * wy - uy * wx;
      const cx = (d.rest[a * 3]! + d.rest[b * 3]! + d.rest[c * 3]!) / 3;
      const cy = (d.rest[a * 3 + 1]! + d.rest[b * 3 + 1]! + d.rest[c * 3 + 1]!) / 3 - 0.5;
      const cz = (d.rest[a * 3 + 2]! + d.rest[b * 3 + 2]! + d.rest[c * 3 + 2]!) / 3;
      tl.push(a, b, c);
      sgl.push(nx * cx + ny * cy + nz * cz >= 0 ? 1 : -1);
    }
    const pd = st[paintIdx]!.data;
    const cand: number[] = [];
    for (let v = 0; v < pd.rest.length / 3; v++) {
      let inside = true;
      for (let k = 0; k < 3; k++)
        if (pd.rest[v * 3 + k]! < lo[k]! - 0.35 || pd.rest[v * 3 + k]! > hi[k]! + 0.35) inside = false;
      if (inside) cand.push(v);
    }
    const ptl: number[] = [];
    for (let t = 0; t < pd.indices.length; t += 3) {
      let over = true;
      for (let k = 0; k < 3; k++) {
        let mn = Infinity;
        let mx = -Infinity;
        for (let j = 0; j < 3; j++) {
          const q = pd.rest[pd.indices[t + j]! * 3 + k]!;
          if (q < mn) mn = q;
          if (q > mx) mx = q;
        }
        if (mx < lo[k]! - 0.05 || mn > hi[k]! + 0.05) over = false;
      }
      if (!over) continue;
      let longest = 0;
      for (let j = 0; j < 3; j++) {
        const a = pd.indices[t + j]! * 3;
        const b = pd.indices[t + ((j + 1) % 3)]! * 3;
        longest = Math.max(
          longest,
          Math.hypot(pd.rest[a]! - pd.rest[b]!, pd.rest[a + 1]! - pd.rest[b + 1]!, pd.rest[a + 2]! - pd.rest[b + 2]!),
        );
      }
      if (longest > 0.18) ptl.push(pd.indices[t]!, pd.indices[t + 1]!, pd.indices[t + 2]!);
    }
    sheets.push({
      ri,
      mesh: mi,
      tris: Int32Array.from(tl),
      sg: Float32Array.from(sgl),
      cand: Int32Array.from(cand),
      ptris: Int32Array.from(ptl),
      affected: new Int32Array(0),
      dep: 0,
    });
  }

  for (const sh of sheets) {
    const mark = new Uint8Array(pw.length);
    for (let k = 0; k < sh.cand.length; k++) mark[sh.cand[k]!] = 1;
    for (let k = 0; k < sh.ptris.length; k++) {
      const g = pw[sh.ptris[k]!]!;
      for (let e = gStart[g]!; e < gStart[g + 1]!; e++) mark[gList[e]!] = 1;
    }
    const list: number[] = [];
    let dep = 0;
    const pdep = st[paintIdx]!.dep;
    for (let v = 0; v < mark.length; v++)
      if (mark[v]) {
        list.push(v);
        dep |= pdep[v]!;
      }
    const sd = st[sh.mesh]!;
    const rg = sd.data.ranges.find((e) => e.id === RANGE_IDS[sh.ri])!;
    for (let v = rg.start; v < rg.start + rg.count; v++) dep |= sd.dep[v]!;
    sh.affected = Int32Array.from(list);
    sh.dep = dep;
  }
  const sheetOverlap = new Int32Array(sheets.length);
  sheets.forEach((a, i) => {
    const mark = new Set<number>(a.affected);
    sheets.forEach((b, j) => {
      if (i === j || b.affected.some((v) => mark.has(v))) sheetOverlap[i] = sheetOverlap[i]! | (1 << j);
    });
  });
  // sheets that share vertices (through others too) have to be redone together
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < sheets.length; i++)
      for (let j = 0; j < sheets.length; j++)
        if ((sheetOverlap[i]! & (1 << j)) !== 0 && (sheetOverlap[i]! | sheetOverlap[j]!) !== sheetOverlap[i]) {
          sheetOverlap[i] = sheetOverlap[i]! | sheetOverlap[j]!;
          again = true;
        }
  }

  // ---- lights: samples on the front face and the paint triangles round them (to clear the metal after the field)
  interface LightInfo {
    li: number;
    /** ranges of the light in every mesh: [mesh, start, count] */
    ranges: [number, number, number][];
    samples: [number, number][];
    nx: number;
    ny: number;
    nz: number;
    tris: Int32Array;
    zbits: number;
    /** zones that can change the paint under the light, or the light itself */
    dep: number;
    /** bit per sheet whose window pass can move a vertex of the paint round the light */
    sheetBits: number;
  }
  const lightInfos: LightInfo[] = [];
  LIGHTS.forEach((id, li) => {
    const ranges: [number, number, number][] = [];
    let nx = 0;
    let ny = 0;
    let nz = 0;
    st.forEach((q, m) => {
      const r = q.data.ranges.find((e) => e.id === id);
      if (!r) return;
      ranges.push([m, r.start, r.count]);
      for (let v = r.start; v < r.start + r.count; v++) {
        nx += q.data.restNormals[v * 3]!;
        ny += q.data.restNormals[v * 3 + 1]!;
        nz += q.data.restNormals[v * 3 + 2]!;
      }
    });
    if (ranges.length === 0) return;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    const samples: [number, number][] = [];
    for (const [m, start, count] of ranges) {
      const q = st[m]!.data;
      const step = Math.max(1, Math.floor(count / 12));
      for (let v = start; v < start + count; v += step) {
        const dot = q.restNormals[v * 3]! * nx + q.restNormals[v * 3 + 1]! * ny + q.restNormals[v * 3 + 2]! * nz;
        if (dot > 0.6) samples.push([m, v]);
      }
    }
    const pd = st[paintIdx]!.data;
    const tl: number[] = [];
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const [m, start, count] of ranges) {
      const q = st[m]!.data;
      for (let v = start; v < start + count; v++)
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k]!, q.rest[v * 3 + k]!);
          hi[k] = Math.max(hi[k]!, q.rest[v * 3 + k]!);
        }
    }
    for (let t = 0; t < pd.indices.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const v = pd.indices[t + k]!;
        let inside = true;
        for (let e = 0; e < 3; e++)
          if (pd.rest[v * 3 + e]! < lo[e]! - 0.15 || pd.rest[v * 3 + e]! > hi[e]! + 0.15) inside = false;
        if (inside) {
          tl.push(pd.indices[t]!, pd.indices[t + 1]!, pd.indices[t + 2]!);
          break;
        }
      }
    }
    const sv = { sec: 0, f: 0, roofW: 0 };
    model.statics(lightC[li * 3]!, lightC[li * 3 + 1]!, lightC[li * 3 + 2]!, sv);
    const zb = (1 << sv.sec) | (1 << ((sv.sec + 1) % 8));
    let ldep = zb;
    for (let k = 0; k < tl.length; k++) ldep |= st[paintIdx]!.dep[tl[k]!]!;
    lightInfos.push({
      li,
      ranges,
      samples,
      nx,
      ny,
      nz,
      tris: Int32Array.from(tl),
      zbits: zb,
      dep: ldep,
      sheetBits: (() => {
        let bits = 0;
        sheets.forEach((sh, si) => {
          const mark = new Set<number>(sh.affected);
          for (let k = 0; k < tl.length; k++)
            if (mark.has(tl[k]!)) {
              bits |= 1 << si;
              break;
            }
        });
        return bits;
      })(),
    });
  });

  return {
    T,
    model,
    zones,
    st,
    poses,
    hangs,
    hangAngle,
    insideTyres,
    LIGHTS,
    lightIdx,
    lightC,
    sheets,
    lightInfos,
    paintIdx,
    sheetOff,
    sheetOverlap,
    pw,
    gStart,
    gList,
  };
}

type Prep = ReturnType<typeof buildPrep>;
const PREPS = new Map<Float32Array, { key: string; prep: Prep }>();

/** Drops the shared per-class data (tests, tools). */
export function clearDeformCache(): void {
  PREPS.clear();
}

export function prepareDeform(geo: DamageGeometry, dims: DeformDims, outputs?: DeformOut[]): Deformer {
  const rest = geo.meshes.find((m) => m.key === "paint")!.rest;
  const key = JSON.stringify(dims);
  let hit = PREPS.get(rest);
  if (!hit || hit.key !== key) {
    hit = { key, prep: buildPrep(geo, dims) };
    PREPS.set(rest, hit);
  }
  const {
    T,
    model,
    zones,
    st,
    poses,
    hangs,
    hangAngle,
    insideTyres,
    LIGHTS,
    lightIdx,
    lightC,
    sheets,
    lightInfos,
    paintIdx,
    sheetOff,
    sheetOverlap,
    pw,
    gStart,
    gList,
  } = hit.prep;
  void T;
  // per-car scratch (apply writes it)
  const prest = st[paintIdx]!.data.rest;
  /** moves a paint vertex k behind a sheet, never past the body's push cap from its rest place */
  const sink = (pos: Float32Array, v: number, k: number, nx: number, ny: number, nz: number): void => {
    const x = pos[v]! - k * nx;
    const y = pos[v + 1]! - k * ny;
    const z = pos[v + 2]! - k * nz;
    const dx = x - prest[v]!;
    const dy = y - prest[v + 1]!;
    const dz = z - prest[v + 2]!;
    if (dx * dx + dy * dy + dz * dz > 0.2575 * 0.2575) return;
    pos[v] = x;
    pos[v + 1] = y;
    pos[v + 2] = z;
  };
  const lightF = new Float64Array(LIGHTS.length * 3);
  const lightR = new Float64Array(LIGHTS.length * 9);
  const memoStamp = st.map((q) => new Int32Array(q.groups));
  const memo = st.map((q) => new Float32Array(q.groups * 3));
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
  const levelsL = new Int32Array(BODY_ZONE_COUNT);
  const state = new Int8Array(RANGE_IDS.length); // 0 attached, 1 hung, 2 gone (collapsed); inner: 0 folded, 1 open
  const rot = new Float64Array(PARTS.length * 9);
  const pivotLive = new Float64Array(PARTS.length * 3);
  const hasRot = new Uint8Array(RANGE_IDS.length);
  const rotOf = new Int16Array(RANGE_IDS.length);
  const F = new Float64Array(3);
  const G = new Float64Array(9);
  let stamp = 0;
  // what the output arrays hold now: the levels they were built from and the pose of every range
  const prevLevels = new Int32Array(BODY_ZONE_COUNT);
  const prevState = new Int8Array(RANGE_IDS.length);
  const prevHasRot = new Uint8Array(RANGE_IDS.length);
  const prevRot = new Float64Array(PARTS.length * 9);
  const prevPivot = new Float64Array(PARTS.length * 3);
  const prevLightF = new Float64Array(LIGHTS.length * 3);
  const prevLightR = new Float64Array(LIGHTS.length * 9);
  const prevLightOk = new Uint8Array(LIGHTS.length);
  const lightRec = new Uint8Array(LIGHTS.length);
  /** the paint before the window pass sank anything (that pass restarts from it) */
  const prePos = new Float32Array(st[paintIdx]!.data.rest.length);
  const sphereScratch = new Float32Array(
    4 * Math.max(1, ...sheets.map((q) => q.ptris.length / 3), ...lightInfos.map((q) => q.tris.length / 3)),
  );
  // a hashed grid of a sheet's candidate vertices, built for each window pass
  const CELL = 0.2;
  const CELL_N = 2048;
  const CELL_MASK = CELL_N - 1;
  const cellStart = new Int32Array(CELL_N + 1);
  const cellFill = new Int32Array(CELL_N);
  const maxCand = Math.max(1, ...sheets.map((q) => q.cand.length));
  const cellOf = new Int32Array(maxCand);
  const cellList = new Int32Array(maxCand);
  const cellKey = (x: number, y: number, z: number): number =>
    (Math.imul(Math.floor(x / CELL), 73856093) ^
      Math.imul(Math.floor(y / CELL), 19349663) ^
      Math.imul(Math.floor(z / CELL), 83492791)) &
    CELL_MASK;
  let outIsRest = false; // the arrays hold the rest pose (and the bookkeeping above says so)
  let prevAny = false;

  const copyRest = (): void => {
    for (let m = 0; m < st.length; m++) {
      tgt[m]!.positions.set(initial[m]!.positions);
      tgt[m]!.normals.set(initial[m]!.normals);
    }
    prePos.set(initial[paintIdx]!.positions);
    prevLevels.fill(0);
    prevState.fill(0);
    prevHasRot.fill(0);
    prevLightOk.fill(0);
    prevAny = false;
    outIsRest = true;
  };

  // the work of one apply, in tasks of at most TASK_VERTS vertices of one range (built by `prologue`)
  const TASK_VERTS = 384;
  const maxTasks =
    st.reduce((a, q) => a + Math.ceil(q.data.rest.length / 3 / TASK_VERTS) + q.data.ranges.length, 0) + 8;
  const taskM = new Int16Array(maxTasks);
  const taskRi = new Int16Array(maxTasks);
  const taskV0 = new Int32Array(maxTasks);
  const taskV1 = new Int32Array(maxTasks);
  const taskFull = new Uint8Array(maxTasks);
  let nTasks = 0;
  let cChanged = 0;
  let cActive = 0;
  let cSinkSheets = 0;
  let cSinkAll = false;
  /** where the work writes: the public arrays, or the back arrays of a sliced run */
  let tgt: DeformOut[] = out;

  const prologue = (levels: ArrayLike<number>): boolean => {
    if (!outIsRest && !prevAny) copyRest();
    let any = false;
    let active = 0;
    let changed = 0;
    for (let i = 0; i < BODY_ZONE_COUNT; i++) {
      const v = levels[i] as number;
      const l = v > 0 ? Math.min(BODY_LEVEL_MAX, Math.floor(v)) : 0;
      levelsL[i] = l;
      if (l !== prevLevels[i]) changed |= 1 << i;
      if (l >= 2) {
        any = true;
        active |= 1 << i;
      }
    }
    if (changed === 0) return false;
    for (let i = 0; i < BODY_ZONE_COUNT; i++) prevLevels[i] = levelsL[i]!;
    if (!any) {
      if (prevAny) {
        const keep = prevLevels.slice();
        copyRest();
        for (let i = 0; i < BODY_ZONE_COUNT; i++) prevLevels[i] = keep[i]!;
      }
      return false;
    }
    stamp++;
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
      else if (hangs[idx] !== null && l >= hangs[idx]!) state[idx] = 1;
      if (state[idx]! > 0)
        for (const inner of def.uncovers) {
          const ii = RANGE_INDEX.get(inner);
          if (ii !== undefined) state[ii] = 1;
        }
    }
    for (const pz of poses) {
      const idx = RANGE_INDEX.get(pz.def.id)!;
      if (state[idx] !== 1) continue;
      const p = pz.pivot;
      const sv = { sec: 0, f: 0, roofW: 0 };
      model.statics(p[0], p[1], p[2], sv);
      model.field(levelsL, p[0], p[1], p[2], sv.sec, sv.f, sv.roofW, 1, 1, F, null);
      const pi = pz.index * 3;
      pivotLive[pi] = p[0] + F[0]!;
      pivotLive[pi + 1] = p[1] + F[1]!;
      pivotLive[pi + 2] = p[2] + F[2]!;
      const l = partLevel(pz.def);
      const ang = pz.sign * hangAngle(pz.def.id) * (1 + 0.15 * (l - (hangs[idx] ?? l)));
      buildRot(rot, pz.index * 9, pz.axis, ang, pz.roll !== 0 ? Z_AXIS : pz.axis, pz.roll);
      hasRot[idx] = 1;
      rotOf[idx] = pz.index;
    }

    for (let i = 0; i < LIGHTS.length; i++) {
      const cx = lightC[i * 3]!;
      const cy = lightC[i * 3 + 1]!;
      const cz = lightC[i * 3 + 2]!;
      const sv = { sec: 0, f: 0, roofW: 0 };
      model.statics(cx, cy, cz, sv);
      model.field(levelsL, cx, cy, cz, sv.sec, sv.f, sv.roofW, 1, 1, F, G);
      lightF[i * 3] = F[0]!;
      lightF[i * 3 + 1] = F[1]!;
      lightF[i * 3 + 2] = F[2]!;
      // the turn: half the curl of the field, clamped
      let wx = (G[7]! - G[5]!) / 2;
      let wy = (G[2]! - G[6]!) / 2;
      let wz = (G[3]! - G[1]!) / 2;
      const th = Math.min(0.7, Math.hypot(wx, wy, wz));
      const wl = Math.hypot(wx, wy, wz);
      if (wl > 1e-9) {
        wx /= wl;
        wy /= wl;
        wz /= wl;
      } else {
        wx = 0;
        wy = 1;
        wz = 0;
      }
      buildRot(lightR, i * 9, [wx, wy, wz], th, [wx, wy, wz], 0);
    }

    // what changed besides the vertices' own zones: poses, lights, window sinking
    for (let i = 0; i < LIGHTS.length; i++) {
      let diff = prevLightOk[i] === 0;
      for (let k = 0; k < 3 && !diff; k++) if (lightF[i * 3 + k] !== prevLightF[i * 3 + k]) diff = true;
      for (let k = 0; k < 9 && !diff; k++) if (lightR[i * 9 + k] !== prevLightR[i * 9 + k]) diff = true;
      lightRec[i] = diff ? 1 : 0;
    }
    // a part that changed pose (hung, gone, turned further) can move metal under a light or round a window
    let poseChanged = false;
    for (let ri = 0; ri < RANGE_IDS.length && !poseChanged; ri++) {
      if (state[ri] !== prevState[ri] || hasRot[ri] !== prevHasRot[ri]) poseChanged = true;
      else if (hasRot[ri] === 1) {
        const ro = rotOf[ri]! * 9;
        const pv = rotOf[ri]! * 3;
        for (let k = 0; k < 9 && !poseChanged; k++) if (rot[ro + k] !== prevRot[ro + k]) poseChanged = true;
        for (let k = 0; k < 3 && !poseChanged; k++) if (pivotLive[pv + k] !== prevPivot[pv + k]) poseChanged = true;
      }
    }
    // the window passes to redo: those whose inputs changed, and the sheets sharing paint vertices with them
    let sinkSheets = 0;
    for (const [si, sh] of sheets.entries()) {
      const open = state[sh.ri] !== 0;
      const was = prevState[sh.ri] !== 0;
      if ((open || was) && (poseChanged || (sh.dep & changed) !== 0)) sinkSheets |= sheetOverlap[si]!;
    }
    for (const [si, sh] of sheets.entries()) if (state[sh.ri] === 0 && prevState[sh.ri] === 0) sinkSheets &= ~(1 << si);
    const sinkAll = sinkSheets !== 0;
    if (sinkAll) for (const lt of lightInfos) if ((lt.sheetBits & sinkSheets) !== 0) lightRec[lt.li] = 1;
    for (const lt of lightInfos) if (poseChanged || (lt.dep & changed) !== 0) lightRec[lt.li] = 1;
    cChanged = changed;
    cActive = active;
    cSinkSheets = sinkSheets;
    cSinkAll = sinkAll;
    nTasks = 0;

    for (let m = 0; m < st.length; m++) {
      const s = st[m]!;
      const d = s.data;
      const pos = tgt[m]!.positions;
      const nor = tgt[m]!.normals;
      const ipos = initial[m]!.positions;
      const inor = initial[m]!.normals;
      const isPaint = m === paintIdx;
      for (const r of d.ranges) {
        const ri = RANGE_INDEX.get(r.id)!;
        const stt = state[ri]!;
        const inner = isInner(r.id);
        const li = lightIdx[ri]!;
        // the whole range again: its pose changed (state, hinge turn, light placement)
        let full = stt !== prevState[ri];
        const turned = hasRot[ri] === 1;
        const ro = rotOf[ri]! * 9;
        const pv = rotOf[ri]! * 3;
        if (!full && (turned ? 1 : 0) !== prevHasRot[ri]) full = true;
        if (!full && turned) {
          for (let k = 0; k < 9 && !full; k++) if (rot[ro + k] !== prevRot[ro + k]) full = true;
          for (let k = 0; k < 3 && !full; k++) if (pivotLive[pv + k] !== prevPivot[pv + k]) full = true;
        }
        if (li >= 0) full = lightRec[li] === 1;
        if (inner && stt === 0) {
          if (full) {
            pos.set(ipos.subarray(r.start * 3, (r.start + r.count) * 3), r.start * 3);
            nor.set(inor.subarray(r.start * 3, (r.start + r.count) * 3), r.start * 3);
          }
          continue;
        }
        if (!inner && stt === 2) {
          if (!full) continue;
          nor.set(inor.subarray(r.start * 3, (r.start + r.count) * 3), r.start * 3);
          for (let v = r.start; v < r.start + r.count; v++) {
            pos[v * 3] = s.centre[ri * 3]!;
            pos[v * 3 + 1] = s.centre[ri * 3 + 1]!;
            pos[v * 3 + 2] = s.centre[ri * 3 + 2]!;
            if (isPaint) {
              prePos[v * 3] = pos[v * 3]!;
              prePos[v * 3 + 1] = pos[v * 3 + 1]!;
              prePos[v * 3 + 2] = pos[v * 3 + 2]!;
            }
          }
          continue;
        }
        if (li >= 0) {
          if (!full) continue;
          for (let v = r.start; v < r.start + r.count; v++) {
            const rx = d.rest[v * 3]! - lightC[li * 3]!;
            const ry = d.rest[v * 3 + 1]! - lightC[li * 3 + 1]!;
            const rz = d.rest[v * 3 + 2]! - lightC[li * 3 + 2]!;
            const o9 = li * 9;
            pos[v * 3] =
              lightC[li * 3]! + lightF[li * 3]! + lightR[o9]! * rx + lightR[o9 + 1]! * ry + lightR[o9 + 2]! * rz;
            pos[v * 3 + 1] =
              lightC[li * 3 + 1]! +
              lightF[li * 3 + 1]! +
              lightR[o9 + 3]! * rx +
              lightR[o9 + 4]! * ry +
              lightR[o9 + 5]! * rz;
            pos[v * 3 + 2] =
              lightC[li * 3 + 2]! +
              lightF[li * 3 + 2]! +
              lightR[o9 + 6]! * rx +
              lightR[o9 + 7]! * ry +
              lightR[o9 + 8]! * rz;
            const nx = d.restNormals[v * 3]!;
            const ny = d.restNormals[v * 3 + 1]!;
            const nz = d.restNormals[v * 3 + 2]!;
            nor[v * 3] = lightR[o9]! * nx + lightR[o9 + 1]! * ny + lightR[o9 + 2]! * nz;
            nor[v * 3 + 1] = lightR[o9 + 3]! * nx + lightR[o9 + 4]! * ny + lightR[o9 + 5]! * nz;
            nor[v * 3 + 2] = lightR[o9 + 6]! * nx + lightR[o9 + 7]! * ny + lightR[o9 + 8]! * nz;
          }
          continue;
        }
        for (let v0 = r.start; v0 < r.start + r.count; v0 += TASK_VERTS) {
          taskM[nTasks] = m;
          taskRi[nTasks] = ri;
          taskV0[nTasks] = v0;
          taskV1[nTasks] = Math.min(r.start + r.count, v0 + TASK_VERTS);
          taskFull[nTasks] = full ? 1 : 0;
          nTasks++;
        }
      }
    }

    return true;
  };

  const runTask = (k: number): void => {
    const m = taskM[k]!;
    const ri = taskRi[k]!;
    const v0 = taskV0[k]!;
    const v1 = taskV1[k]!;
    const full = taskFull[k] === 1;
    const s = st[m]!;
    const d = s.data;
    const pos = tgt[m]!.positions;
    const nor = tgt[m]!.normals;
    const isPaint = m === paintIdx;
    const turned = hasRot[ri] === 1;
    const ro = rotOf[ri]! * 9;
    const pv = rotOf[ri]! * 3;
    const changed = cChanged;
    const active = cActive;
    const dep = s.dep;
    for (let v = v0; v < v1; v++) {
      if (!full && (dep[v]! & changed) === 0) continue;
      const live = (s.zmask[v]! & active) !== 0;
      let x = d.rest[v * 3]!;
      let y = d.rest[v * 3 + 1]!;
      let z = d.rest[v * 3 + 2]!;
      let nx = d.restNormals[v * 3]!;
      let ny = d.restNormals[v * 3 + 1]!;
      let nz = d.restNormals[v * 3 + 2]!;
      if (live) {
        const g = d.weld[v]!;
        if (memoStamp[m][g] !== stamp) {
          memoStamp[m][g] = stamp;
          const rv = s.groupRep[g]!;
          const gx = d.rest[rv * 3]!;
          const gy = d.rest[rv * 3 + 1]!;
          const gz = d.rest[rv * 3 + 2]!;
          model.field(levelsL, gx, gy, gz, s.sec[rv]!, s.secF[rv]!, s.roofW[rv]!, s.guard[rv]!, s.lguard[rv]!, F, null);
          const fade = s.tyreFade[rv]!;
          if (fade < 1) {
            F[0] = F[0]! * fade;
            F[1] = F[1]! * fade;
            F[2] = F[2]! * fade;
          }
          if (s.nearWheel[rv] && (F[0] !== 0 || F[1] !== 0 || F[2] !== 0)) {
            const mk = s.nearWheel[rv]!;
            if (insideTyres(mk, gx + F[0]!, gy + F[1]!, gz + F[2]!)) {
              let lo = 0;
              let hi = 1;
              for (let it = 0; it < 8; it++) {
                const mid = (lo + hi) / 2;
                if (insideTyres(mk, gx + F[0]! * mid, gy + F[1]! * mid, gz + F[2]! * mid)) hi = mid;
                else lo = mid;
              }
              if (insideTyres(mk, gx, gy, gz)) lo = 0;
              F[0] = F[0]! * lo;
              F[1] = F[1]! * lo;
              F[2] = F[2]! * lo;
            }
          }
          memo[m][g * 3] = F[0]!;
          memo[m][g * 3 + 1] = F[1]!;
          memo[m][g * 3 + 2] = F[2]!;
        }
        const g3 = d.weld[v]! * 3;
        x += memo[m][g3]!;
        y += memo[m][g3 + 1]!;
        z += memo[m][g3 + 2]!;
        // the shading normal: n' ~ cof(I + G) n at the probe point, G = dF / dx
        const px = s.probe[v * 3]!;
        const py = s.probe[v * 3 + 1]!;
        const pz = s.probe[v * 3 + 2]!;
        model.field(levelsL, px, py, pz, s.sec[v]!, s.secF[v]!, s.roofW[v]!, s.guard[v]!, s.lguard[v]!, F, G);
        const j00 = 1 + G[0]!;
        const j01 = G[1]!;
        const j02 = G[2]!;
        const j10 = G[3]!;
        const j11 = 1 + G[4]!;
        const j12 = G[5]!;
        const j20 = G[6]!;
        const j21 = G[7]!;
        const j22 = 1 + G[8]!;
        // cofactor matrix of J (J^-T * det)
        const c00 = j11 * j22 - j12 * j21;
        const c01 = j12 * j20 - j10 * j22;
        const c02 = j10 * j21 - j11 * j20;
        const c10 = j02 * j21 - j01 * j22;
        const c11 = j00 * j22 - j02 * j20;
        const c12 = j01 * j20 - j00 * j21;
        const c20 = j01 * j12 - j02 * j11;
        const c21 = j02 * j10 - j00 * j12;
        const c22 = j00 * j11 - j01 * j10;
        const tx = c00 * nx + c01 * ny + c02 * nz;
        const ty = c10 * nx + c11 * ny + c12 * nz;
        const tz = c20 * nx + c21 * ny + c22 * nz;
        const tl = Math.hypot(tx, ty, tz);
        if (tl > 1e-9) {
          nx = tx / tl;
          ny = ty / tl;
          nz = tz / tl;
        }
      }
      if (sheetOff[ri] === 1) {
        // an opened window sheet stays a little behind the metal round it, which its own tessellation cannot match
        const k = T.sheetInsetM * s.guard[v]!;
        x -= d.restNormals[v * 3]! * k;
        y -= d.restNormals[v * 3 + 1]! * k;
        z -= d.restNormals[v * 3 + 2]! * k;
      }
      if (turned) {
        const rx = x - pivotLive[pv]!;
        const ry = y - pivotLive[pv + 1]!;
        const rz = z - pivotLive[pv + 2]!;
        x = pivotLive[pv]! + rot[ro]! * rx + rot[ro + 1]! * ry + rot[ro + 2]! * rz;
        y = pivotLive[pv + 1]! + rot[ro + 3]! * rx + rot[ro + 4]! * ry + rot[ro + 5]! * rz;
        z = pivotLive[pv + 2]! + rot[ro + 6]! * rx + rot[ro + 7]! * ry + rot[ro + 8]! * rz;
        const ox = rot[ro]! * nx + rot[ro + 1]! * ny + rot[ro + 2]! * nz;
        const oy = rot[ro + 3]! * nx + rot[ro + 4]! * ny + rot[ro + 5]! * nz;
        const oz = rot[ro + 6]! * nx + rot[ro + 7]! * ny + rot[ro + 8]! * nz;
        nx = ox;
        ny = oy;
        nz = oz;
      }
      pos[v * 3] = x;
      pos[v * 3 + 1] = y;
      pos[v * 3 + 2] = z;
      if (isPaint) {
        prePos[v * 3] = x;
        prePos[v * 3 + 1] = y;
        prePos[v * 3 + 2] = z;
      }
      nor[v * 3] = nx;
      nor[v * 3 + 1] = ny;
      nor[v * 3 + 2] = nz;
    }
  };

  /** The window and light passes, one unit at a time: restore, one per sheet, one per light, then the bookkeeping. */
  const epilogueUnits = 2 + sheets.length + lightInfos.length;
  const epilogueUnit = (u: number): void => {
    const active = cActive;
    const sinkAll = cSinkAll;
    const sinkSheets = cSinkSheets;
    const ppos = tgt[paintIdx]!.positions;
    if (u === 0) {
      // ---- paint never lies in front of an uncovered window sheet: such vertices go just behind it
      if (sinkAll)
        for (const [si, sh] of sheets.entries()) {
          if ((sinkSheets & (1 << si)) === 0) continue;
          for (let k = 0; k < sh.affected.length; k++) {
            const v = sh.affected[k]! * 3;
            ppos[v] = prePos[v]!;
            ppos[v + 1] = prePos[v + 1]!;
            ppos[v + 2] = prePos[v + 2]!;
          }
        }
      return;
    }
    if (u <= sheets.length) {
      const sh = sheets[u - 1]!;
      if (!sinkAll || state[sh.ri] === 0 || (sinkSheets & (1 << (u - 1))) === 0) return;
      const spos = tgt[sh.mesh]!.positions;
      const nt = sh.tris.length / 3;
      triSpheres(ppos, sh.ptris, sphereScratch, 0.15);
      cellStart.fill(0);
      for (let k = 0; k < sh.cand.length; k++) {
        const v = sh.cand[k]! * 3;
        cellOf[k] = cellKey(ppos[v]!, ppos[v + 1]!, ppos[v + 2]!);
        cellStart[cellOf[k]! + 1]!++;
      }
      for (let c = 0; c < CELL_N; c++) cellStart[c + 1] = cellStart[c + 1]! + cellStart[c]!;
      cellFill.set(cellStart.subarray(0, CELL_N));
      for (let k = 0; k < sh.cand.length; k++) cellList[cellFill[cellOf[k]!]!++] = sh.cand[k]!;
      for (let t = 0; t < nt; t++) {
        const a = sh.tris[t * 3]! * 3;
        const b = sh.tris[t * 3 + 1]! * 3;
        const c = sh.tris[t * 3 + 2]! * 3;
        const ux = spos[b]! - spos[a]!;
        const uy = spos[b + 1]! - spos[a + 1]!;
        const uz = spos[b + 2]! - spos[a + 2]!;
        const wx = spos[c]! - spos[a]!;
        const wy = spos[c + 1]! - spos[a + 1]!;
        const wz = spos[c + 2]! - spos[a + 2]!;
        let nx = uy * wz - uz * wy;
        let ny = uz * wx - ux * wz;
        let nz = ux * wy - uy * wx;
        const nl = Math.hypot(nx, ny, nz);
        if (nl < 1e-9) continue;
        const sg = sh.sg[t]! / nl;
        nx *= sg;
        ny *= sg;
        nz *= sg;
        const uu = ux * ux + uy * uy + uz * uz;
        const uw = ux * wx + uy * wy + uz * wz;
        const ww = wx * wx + wy * wy + wz * wz;
        const den = uu * ww - uw * uw;
        if (Math.abs(den) < 1e-12) continue;
        // the candidates near the triangle (cells of the grid built above; a hashed cell may hold others too)
        const ex = Math.max(Math.hypot(ux, uy, uz), Math.hypot(wx, wy, wz), Math.hypot(wx - ux, wy - uy, wz - uz));
        const E = 0.28 + 0.16 * ex;
        const lox = Math.min(spos[a]!, spos[b]!, spos[c]!) - E;
        const loy = Math.min(spos[a + 1]!, spos[b + 1]!, spos[c + 1]!) - E;
        const loz = Math.min(spos[a + 2]!, spos[b + 2]!, spos[c + 2]!) - E;
        const hix = Math.max(spos[a]!, spos[b]!, spos[c]!) + E;
        const hiy = Math.max(spos[a + 1]!, spos[b + 1]!, spos[c + 1]!) + E;
        const hiz = Math.max(spos[a + 2]!, spos[b + 2]!, spos[c + 2]!) + E;
        for (let cx = Math.floor(lox / CELL); cx <= Math.floor(hix / CELL); cx++)
          for (let cy = Math.floor(loy / CELL); cy <= Math.floor(hiy / CELL); cy++)
            for (let cz = Math.floor(loz / CELL); cz <= Math.floor(hiz / CELL); cz++) {
              const key = (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) & CELL_MASK;
              for (let e = cellStart[key]!; e < cellStart[key + 1]!; e++) {
                const v = cellList[e]! * 3;
                const px = ppos[v]! - spos[a]!;
                const py = ppos[v + 1]! - spos[a + 1]!;
                const pz = ppos[v + 2]! - spos[a + 2]!;
                const dd = px * nx + py * ny + pz * nz;
                // up to 0.2 m in front: the pillars lean in, so the paint vertices that bound a window sit up to ~0.15 m off its plane
                // (a wider or longer spec than the nominal body: 0.12 left a triangle spanning from such a vertex to a sunk one in front)
                if (dd < -0.012 || dd > 0.2) continue;
                const qx = px - dd * nx;
                const qy = py - dd * ny;
                const qz = pz - dd * nz;
                const qu = qx * ux + qy * uy + qz * uz;
                const qw = qx * wx + qy * wy + qz * wz;
                const bu = (ww * qu - uw * qw) / den;
                const bw = (uu * qw - uw * qu) / den;
                const MG = -0.15;
                if (bu < MG || bw < MG || bu + bw > 1 - MG) continue;
                sink(ppos, v, dd + 0.012, nx, ny, nz);
              }
            }
        // a long paint triangle can span the sheet with all three corners outside it: sink it too
        for (let q = 0; q < 4; q++) {
          const b0 = q === 0 ? 1 / 3 : q === 1 ? 0.7 : q === 2 ? 0.15 : 0.15;
          const b1 = q === 0 ? 1 / 3 : q === 1 ? 0.15 : q === 2 ? 0.7 : 0.15;
          const sx = spos[a]! + b0 * ux + b1 * wx;
          const sy = spos[a + 1]! + b0 * uy + b1 * wy;
          const sz = spos[a + 2]! + b0 * uz + b1 * wz;
          for (let ti = 0; ti < sh.ptris.length; ti += 3) {
            const so = (ti / 3) * 4;
            const ex = sphereScratch[so]! - sx;
            const ey = sphereScratch[so + 1]! - sy;
            const ez = sphereScratch[so + 2]! - sz;
            const sr = sphereScratch[so + 3]!;
            if (ex * ex + ey * ey + ez * ez > sr * sr) continue;
            if (
              rayHit(ppos, sh.ptris[ti]! * 3, sh.ptris[ti + 1]! * 3, sh.ptris[ti + 2]! * 3, sx, sy, sz, nx, ny, nz) <=
              0.001
            )
              continue;
            for (let j = 0; j < 3; j++) {
              const v0 = sh.ptris[ti + j]!;
              const v = v0 * 3;
              const px = ppos[v]! - sx;
              const py = ppos[v + 1]! - sy;
              const pz = ppos[v + 2]! - sz;
              const dd = px * nx + py * ny + pz * nz;
              if (dd > -0.012) {
                const g = pw[v0]!;
                const k = dd + 0.012;
                for (let e = gStart[g]!; e < gStart[g + 1]!; e++) {
                  sink(ppos, gList[e]! * 3, k, nx, ny, nz);
                }
              }
            }
          }
        }
      }
      return;
    }
    if (u <= sheets.length + lightInfos.length) {
      const lt = lightInfos[u - 1 - sheets.length]!;
      if (lightRec[lt.li] !== 1 || (lt.zbits & active) === 0) return;
      const o9 = lt.li * 9;
      const ox = lightR[o9]! * lt.nx + lightR[o9 + 1]! * lt.ny + lightR[o9 + 2]! * lt.nz;
      const oy = lightR[o9 + 3]! * lt.nx + lightR[o9 + 4]! * lt.ny + lightR[o9 + 5]! * lt.nz;
      const oz = lightR[o9 + 6]! * lt.nx + lightR[o9 + 7]! * lt.ny + lightR[o9 + 8]! * lt.nz;
      let need = 0;
      triSpheres(ppos, lt.tris, sphereScratch, 0);
      for (const [m, v] of lt.samples) {
        const lp = tgt[m]!.positions;
        const ln = tgt[m]!.normals;
        const dx = ln[v * 3]!;
        const dy = ln[v * 3 + 1]!;
        const dz = ln[v * 3 + 2]!;
        const t = rayDepthS(ppos, lt.tris, sphereScratch, lp[v * 3]!, lp[v * 3 + 1]!, lp[v * 3 + 2]!, dx, dy, dz);
        if (t > need) need = t;
      }
      if (need <= 0) return;
      const k = Math.min(0.03, need + 0.004);
      for (const [m, start, count] of lt.ranges) {
        const lp = tgt[m]!.positions;
        for (let v = start; v < start + count; v++) {
          lp[v * 3] = lp[v * 3]! + ox * k;
          lp[v * 3 + 1] = lp[v * 3 + 1]! + oy * k;
          lp[v * 3 + 2] = lp[v * 3 + 2]! + oz * k;
        }
      }
      return;
    }
    prevState.set(state);
    prevHasRot.set(hasRot);
    prevRot.set(rot);
    prevPivot.set(pivotLive);
    prevLightF.set(lightF);
    prevLightR.set(lightR);
    prevLightOk.fill(1);
    prevAny = true;
    outIsRest = false;
  };
  const epilogue = (): void => {
    for (let u = 0; u < epilogueUnits; u++) epilogueUnit(u);
  };

  const apply = (levels: ArrayLike<number>): void => {
    if (pendingRun) finishRun();
    tgt = out;
    if (!prologue(levels)) return;
    for (let k = 0; k < nTasks; k++) runTask(k);
    epilogue();
  };

  // ---- the sliced form: the same work in steps that write into back arrays, copied over when the last one is done
  const work: DeformOut[] = st.map((q) => ({
    positions: new Float32Array(q.data.rest.length),
    normals: new Float32Array(q.data.rest.length),
  }));
  let pendingRun = false;
  let nextTask = 0;
  let nextUnit = 0;
  const copyBack = (): void => {
    for (let m = 0; m < st.length; m++) {
      out[m]!.positions.set(work[m]!.positions);
      out[m]!.normals.set(work[m]!.normals);
    }
    tgt = out;
  };
  const finishRun = (): void => {
    for (; nextTask < nTasks; nextTask++) runTask(nextTask);
    for (; nextUnit < epilogueUnits; nextUnit++) epilogueUnit(nextUnit);
    copyBack();
    pendingRun = false;
  };
  const begin = (levels: ArrayLike<number>): void => {
    if (pendingRun) finishRun();
    for (let m = 0; m < st.length; m++) {
      work[m]!.positions.set(out[m]!.positions);
      work[m]!.normals.set(out[m]!.normals);
    }
    tgt = work;
    if (!prologue(levels)) {
      copyBack();
      return;
    }
    nextTask = 0;
    nextUnit = 0;
    pendingRun = true;
  };
  const finishStep = (): boolean => {
    copyBack();
    pendingRun = false;
    return true;
  };
  const step = (budgetMs: number): boolean => {
    if (!pendingRun) return true;
    const t0 = performance.now();
    while (nextTask < nTasks) {
      runTask(nextTask++);
      if (performance.now() - t0 >= budgetMs) return false;
    }
    // the window passes (one per sheet) and the light passes follow, one unit at a time
    while (nextUnit < epilogueUnits) {
      epilogueUnit(nextUnit++);
      if (performance.now() - t0 >= budgetMs) return nextUnit >= epilogueUnits ? finishStep() : false;
    }
    return finishStep();
  };

  return {
    out,
    initial,
    apply,
    begin,
    step,
    get pending() {
      return pendingRun;
    },
    restInsideTyre: 0,
    zones: zones.map((z) => ({ u: [z.ux, z.uz], extent: z.extent, crushLength: z.Lc, cap: z.cap })),
  };
}

const Z_AXIS: readonly number[] = [0, 0, 1];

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

/** Writes the 3 x 3 matrix (row major) of a turn of `ang2` about `axis2` after a turn of `ang` about `axis` at `o`. */
function buildRot(
  m: Float64Array,
  o: number,
  axis: readonly number[],
  ang: number,
  axis2: readonly number[],
  ang2: number,
): void {
  const mat = (ax: readonly number[], a: number): number[] => {
    const c = Math.cos(a);
    const s = Math.sin(a);
    const t = 1 - c;
    const x = ax[0]!;
    const y = ax[1]!;
    const z = ax[2]!;
    return [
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
  };
  const a = mat(axis, ang);
  const b = mat(axis2, ang2);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      m[o + i * 3 + j] = b[i * 3]! * a[j]! + b[i * 3 + 1]! * a[3 + j]! + b[i * 3 + 2]! * a[6 + j]!;
}

/** Distance along (dx, dy, dz) from the point to the triangle at pos[a], pos[b], pos[c] (offsets) within 8 cm, else 0. */
function rayHit(
  pos: Float32Array,
  a: number,
  b: number,
  c: number,
  px: number,
  py: number,
  pz: number,
  dx: number,
  dy: number,
  dz: number,
): number {
  const e1x = pos[b]! - pos[a]!;
  const e1y = pos[b + 1]! - pos[a + 1]!;
  const e1z = pos[b + 2]! - pos[a + 2]!;
  const e2x = pos[c]! - pos[a]!;
  const e2y = pos[c + 1]! - pos[a + 1]!;
  const e2z = pos[c + 2]! - pos[a + 2]!;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-10) return 0;
  const inv = 1 / det;
  const sx = px - pos[a]!;
  const sy = py - pos[a + 1]!;
  const sz = pz - pos[a + 2]!;
  const u = (sx * hx + sy * hy + sz * hz) * inv;
  if (u < 0 || u > 1) return 0;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) return 0;
  const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return tt > 1e-4 && tt < 0.08 ? tt : 0;
}

/**
 * How far in front of (px, py, pz) along (dx, dy, dz) the nearest of the triangles `tris` (vertex triples into
 * `pos`) lies, within 8 cm; 0 when none does. A light vertex with a positive depth is behind that metal.
 */
export function rayDepth(
  pos: Float32Array,
  tris: ArrayLike<number>,
  px: number,
  py: number,
  pz: number,
  dx: number,
  dy: number,
  dz: number,
): number {
  let best = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const tt = rayHit(pos, tris[t]! * 3, tris[t + 1]! * 3, tris[t + 2]! * 3, px, py, pz, dx, dy, dz);
    if (tt > best) best = tt;
  }
  return best;
}

/** Centre and radius of every triangle of `tris` (vertex triples into `pos`), four floats each, into `out`. */
function triSpheres(pos: Float32Array, tris: ArrayLike<number>, out: Float32Array, pad: number): void {
  for (let t = 0, o = 0; t < tris.length; t += 3, o += 4) {
    const a = tris[t]! * 3;
    const b = tris[t + 1]! * 3;
    const c = tris[t + 2]! * 3;
    const cx = (pos[a]! + pos[b]! + pos[c]!) / 3;
    const cy = (pos[a + 1]! + pos[b + 1]! + pos[c + 1]!) / 3;
    const cz = (pos[a + 2]! + pos[b + 2]! + pos[c + 2]!) / 3;
    const ra = Math.hypot(pos[a]! - cx, pos[a + 1]! - cy, pos[a + 2]! - cz);
    const rb = Math.hypot(pos[b]! - cx, pos[b + 1]! - cy, pos[b + 2]! - cz);
    const rc = Math.hypot(pos[c]! - cx, pos[c + 1]! - cy, pos[c + 2]! - cz);
    out[o] = cx;
    out[o + 1] = cy;
    out[o + 2] = cz;
    out[o + 3] = Math.max(ra, rb, rc) + 0.082 + pad;
  }
}

/** `rayDepth` that skips the triangles whose sphere (from `triSpheres`) the ray's first 8 cm cannot reach. */
function rayDepthS(
  pos: Float32Array,
  tris: ArrayLike<number>,
  sph: Float32Array,
  px: number,
  py: number,
  pz: number,
  dx: number,
  dy: number,
  dz: number,
): number {
  let best = 0;
  for (let t = 0, o = 0; t < tris.length; t += 3, o += 4) {
    const ex = sph[o]! - px;
    const ey = sph[o + 1]! - py;
    const ez = sph[o + 2]! - pz;
    const r = sph[o + 3]!;
    if (ex * ex + ey * ey + ez * ez > r * r) continue;
    const tt = rayHit(pos, tris[t]! * 3, tris[t + 1]! * 3, tris[t + 2]! * 3, px, py, pz, dx, dy, dz);
    if (tt > best) best = tt;
  }
  return best;
}
