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
import { buildFoldModel } from "./foldModel";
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
  data: DamageMeshData;
  sec: Uint8Array;
  secF: Float32Array;
  roofW: Float32Array;
  guard: Float32Array;
  /** the same for lights: holds below level 5 */
  lguard: Float32Array;
  /** zones (bits 0..7) and the roof (bit 8) that can move the vertex */
  zmask: Uint16Array;
  /** share of a push that a tyre close by leaves (smooth round the arch) */
  tyreFade: Float32Array;
  /** bit per wheel: the vertex may reach that tyre */
  nearWheel: Uint8Array;
  /** where the shading normal is taken: the corner nudged into its triangles */
  probe: Float32Array;
  part: Int16Array;
  groups: number;
  memoStamp: Int32Array;
  memo: Float32Array;
  base: Float32Array;
  centre: Float32Array;
}

const RANGE_INDEX = new Map<RangeId, number>(RANGE_IDS.map((id, i) => [id, i]));
const GLASS_IDS: readonly RangeId[] = ["glassL", "glassR", "windscreen", "rearScreen"];

// ------------------------------------------------------------------------------------------------------ prepare

export function prepareDeform(geo: DamageGeometry, dims: DeformDims, outputs?: DeformOut[]): Deformer {
  const T = TUNING.damage.body.deform;
  const meshes = geo.meshes;
  const model = buildFoldModel(meshes, dims.classId, geo.mode);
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
    const tyreFade = new Float32Array(n).fill(1);
    const nearWheel = new Uint8Array(n);
    const part = new Int16Array(n);
    const probe = new Float32Array(n * 3);
    const groups = (data.weld.reduce((a, b) => (b > a ? b : a), -1) as number) + 1;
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
        zmask[v] = (1 << stt.sec) | (stt.f > 0 ? 1 << ((stt.sec + 1) % 8) : 0) | (stt.roofW > 0 ? 256 : 0);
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
      data,
      sec,
      secF,
      roofW,
      guard,
      lguard,
      zmask,
      tyreFade,
      nearWheel,
      probe,
      part,
      groups,
      memoStamp: new Int32Array(groups),
      memo: new Float32Array(groups * 3),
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
  };
  for (const def of PARTS) {
    if (def.hang === null || !def.hinge) continue;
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
  const hangAngle = (id: string): number =>
    id.startsWith("bumper") ? T.hang.bumperPitchRad : id.startsWith("mirror") ? T.hang.mirrorRad : T.hang.exhaustRad;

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
  const lightF = new Float64Array(LIGHTS.length * 3);
  const lightR = new Float64Array(LIGHTS.length * 9);
  const SHEETS: RangeId[] = ["sheetSideL", "sheetSideR", "sheetWindscreen", "sheetRear"];
  const sheetOff = new Uint8Array(RANGE_IDS.length);
  for (const id of SHEETS) sheetOff[RANGE_INDEX.get(id)!] = 1;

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

  const apply = (levels: ArrayLike<number>): void => {
    let any = false;
    let active = 0;
    for (let i = 0; i < BODY_ZONE_COUNT; i++) {
      const v = levels[i] as number;
      const l = v > 0 ? Math.min(BODY_LEVEL_MAX, Math.floor(v)) : 0;
      levelsL[i] = l;
      if (l >= 2) {
        any = true;
        active |= 1 << i;
      }
    }
    for (let m = 0; m < st.length; m++) {
      out[m]!.positions.set(initial[m]!.positions);
      out[m]!.normals.set(initial[m]!.normals);
    }
    if (!any) return;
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
      else if (def.hang !== null && l >= def.hang) state[idx] = 1;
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
      const ang = pz.sign * hangAngle(pz.def.id) * (1 + 0.15 * (l - (pz.def.hang ?? l)));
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
        const li = lightIdx[ri]!;
        if (li >= 0) {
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
        const turned = hasRot[ri] === 1;
        const ro = rotOf[ri]! * 9;
        const pv = rotOf[ri]! * 3;
        for (let v = r.start; v < r.start + r.count; v++) {
          const live = (s.zmask[v]! & active) !== 0;
          let x = d.rest[v * 3]!;
          let y = d.rest[v * 3 + 1]!;
          let z = d.rest[v * 3 + 2]!;
          let nx = d.restNormals[v * 3]!;
          let ny = d.restNormals[v * 3 + 1]!;
          let nz = d.restNormals[v * 3 + 2]!;
          if (live) {
            const g = d.weld[v]!;
            if (s.memoStamp[g] !== stamp) {
              s.memoStamp[g] = stamp;
              model.field(levelsL, x, y, z, s.sec[v]!, s.secF[v]!, s.roofW[v]!, s.guard[v]!, s.lguard[v]!, F, null);
              const fade = s.tyreFade[v]!;
              if (fade < 1) {
                F[0] = F[0]! * fade;
                F[1] = F[1]! * fade;
                F[2] = F[2]! * fade;
              }
              if (s.nearWheel[v] && (F[0] !== 0 || F[1] !== 0 || F[2] !== 0)) {
                const mk = s.nearWheel[v]!;
                if (insideTyres(mk, x + F[0]!, y + F[1]!, z + F[2]!)) {
                  let lo = 0;
                  let hi = 1;
                  for (let it = 0; it < 8; it++) {
                    const mid = (lo + hi) / 2;
                    if (insideTyres(mk, x + F[0]! * mid, y + F[1]! * mid, z + F[2]! * mid)) hi = mid;
                    else lo = mid;
                  }
                  if (insideTyres(mk, x, y, z)) lo = 0;
                  F[0] = F[0]! * lo;
                  F[1] = F[1]! * lo;
                  F[2] = F[2]! * lo;
                }
              }
              s.memo[g * 3] = F[0]!;
              s.memo[g * 3 + 1] = F[1]!;
              s.memo[g * 3 + 2] = F[2]!;
            }
            const g3 = d.weld[v]! * 3;
            x += s.memo[g3]!;
            y += s.memo[g3 + 1]!;
            z += s.memo[g3 + 2]!;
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
          nor[v * 3] = nx;
          nor[v * 3 + 1] = ny;
          nor[v * 3 + 2] = nz;
        }
      }
    }
  };

  return {
    out,
    initial,
    apply,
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
