// Surface and lights of a damaged car (v35 WP4, docs/PLAN-v35-car-damage.md "Rendering"): what the paint, the lights and the glass
// look like under the zone levels. Pure (no Babylon, no DOM): it turns the 10 levels into the uniforms of the shaders
// (CarPaintPlugin wear, CarLensPlugin lamps and glass cracks) and into the light state that NightLights reads. Presentation only.
//
// The wear itself is evaluated per pixel from the object-space position (no varying, no texture). What the shader needs from the
// car is a handful of numbers that only change when the drawn levels change: the 10 levels, the fold lines (planes) of each of the
// eight sectors and of the roof, the two dents of each end sector, and where the crush moved them (the planes are the REST
// positions of the creases, so the pack shifts them by the crush of the level shown). All of it comes from the fold model that
// the deformer uses (carBody/foldModel.ts), so the scratches gather where the metal really folds.
import { TUNING } from "../config/tuning";
import { PARTS, partDef } from "./carBody/damageParts";
import type { PartId } from "./carBody/damageParts";
import { buildFoldModel } from "./carBody/foldModel";
import type { FoldModel, ModelMesh } from "./carBody/foldModel";

// ------------------------------------------------------------------------------------------------------ lights and glass

/** 0 = whole, 1 = cracked (dimmer, flickers gently), 2 = out (no emissive, no glow, no light). */
export type LampState = 0 | 1 | 2;
export const LAMP_OK = 0;
export const LAMP_CRACKED = 1;
export const LAMP_OUT = 2;

/** Light output of a cracked lamp as a share of a whole one. */
export const CRACKED_LAMP_K = 0.6;

export const LAMP_IDS = ["headL", "headR", "tailL", "tailR"] as const satisfies readonly PartId[];
export const GLASS_IDS = ["glassL", "glassR", "windscreen", "rearScreen"] as const satisfies readonly PartId[];

/** The level a part shows at: the highest of the zones that drive it. */
export function partLevel(id: PartId, levels: ArrayLike<number>): number {
  const def = partDef(id);
  let m = 0;
  for (const z of def.zones) m = Math.max(m, levels[z] ?? 0);
  return m;
}

/** A lamp's state at these levels, from the part table's crack / out levels. */
export function lampState(id: PartId, levels: ArrayLike<number>): LampState {
  const def = partDef(id);
  const l = partLevel(id, levels);
  if (def.out !== null && l >= def.out) return LAMP_OUT;
  if (def.crack !== null && l >= def.crack) return LAMP_CRACKED;
  return LAMP_OK;
}

/** Output of a lamp in 0..1 for its state. */
export const lampOutput = (s: LampState): number => (s === LAMP_OUT ? 0 : s === LAMP_CRACKED ? CRACKED_LAMP_K : 1);

/** Whether a glass part shows a crack (cracked, not yet gone: a gone pane has no geometry). */
export function glassCracked(id: PartId, levels: ArrayLike<number>): boolean {
  const def = partDef(id);
  const l = partLevel(id, levels);
  if (def.crack === null || l < def.crack) return false;
  return def.gone === null || l < def.gone;
}

/** The four lamps (head L / R, tail L / R) at these levels, written to `out`; a wreck puts every lamp out. */
export function lampStates(levels: ArrayLike<number>, wrecked: boolean, out: LampState[]): LampState[] {
  for (let i = 0; i < LAMP_IDS.length; i++) out[i] = wrecked ? LAMP_OUT : lampState(LAMP_IDS[i]!, levels);
  return out;
}

/**
 * What a night headlight spot of the car may do (the spot sits between the two lamps and is one light): its intensity as a share of
 * a whole pair and the sideways offset of its centre, in half track widths (-1 = left lamp, +1 = right lamp). With one lamp out the
 * spot is the remaining lamp's share and moves toward it; both out: nothing. Pure, so the intensity (never the light count)
 * carries the damage.
 */
export function headlightBeam(
  left: LampState,
  right: LampState,
  out: { k: number; side: number } = { k: 1, side: 0 },
): { k: number; side: number } {
  const l = lampOutput(left);
  const r = lampOutput(right);
  const sum = l + r;
  out.k = sum / 2;
  out.side = sum > 0 ? (r - l) / sum : 0;
  return out;
}

// ------------------------------------------------------------------------------------------------------ the wear uniform

/** vec4 slots of the `carWear` uniform array. */
export const WEAR_INFO = 0;
export const WEAR_LEVELS = 1; // 3 slots: levels 0-3, 4-7, then (roof, underbody, hub x, hub z)
export const WEAR_PLANES = 4; // 8 sectors x 3 planes
export const WEAR_DENTS = 28; // 8 sectors x 2 dents (xyz centre, radius)
export const WEAR_ROOF = 44; // 4 roof planes
export const WEAR_COUNT = 48;

export interface WearProfile {
  classId: string;
  /** plan stretch of the sector angle (foldModel `statics`) */
  stretch: number;
  /** y where the roof wear starts (the shader blends over +-0.08 m) */
  roofY: number;
  zFront: number;
  zRear: number;
  xMax: number;
  /** per sector (8): the planes n.xyz, d (3 each), their rest `n . u` (how much a crush of the end moves the plane), the end push scale */
  planes: Float32Array;
  planeU: Float32Array;
  /** per sector: dents (2 each): centre xyz, radius, and the unit push direction xyz (the way the crush moves them) */
  dents: Float32Array;
  push: Float32Array;
  /** roof planes n.xyz, d (4) */
  roof: Float32Array;
  /** per sector: the cap of its crush (m), 0 on the sides */
  cap: Float32Array;
}

/** Plane count per sector, dents per sector. */
const PLANES = 3;
const DENTS = 2;

/**
 * The static data of a car class's wear, from its fold model. `meshes` are the damage meshes of a car (carBody/damageBuild.ts),
 * `mode` the geometry mode they were built in. Takes about as long as the deformer's own fold model: the CarModel caches it by class and mode.
 */
export function buildWearProfile(meshes: readonly ModelMesh[], classId: string, mode: "base" | "dense"): WearProfile {
  const model: FoldModel = buildFoldModel(meshes, classId, mode);
  const T = TUNING.damage.body.deform;
  const planes = new Float32Array(8 * PLANES * 4);
  const planeU = new Float32Array(8 * PLANES);
  const dents = new Float32Array(8 * DENTS * 4);
  const push = new Float32Array(8 * DENTS * 3);
  const cap = new Float32Array(8);
  const unit = (x: number, y: number, z: number): [number, number, number] => {
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  };
  for (let k = 0; k < 8; k++) {
    const Z = model.zones[k]!;
    for (let j = 0; j < PLANES; j++) {
      const o = (k * PLANES + j) * 4;
      planes[o + 3] = 99; // empty: the distance to it is huge
    }
    if (Z.side) {
      Z.creases.forEach((cr, j) => {
        if (j >= PLANES) return;
        const [nx, ny, nz] = unit(0, 1, -cr.m);
        const l = Math.hypot(0, 1, -cr.m);
        const o = (k * PLANES + j) * 4;
        planes[o] = nx;
        planes[o + 1] = ny;
        planes[o + 2] = nz;
        planes[o + 3] = (cr.y0 - cr.m * cr.zc) / l;
        planeU[k * PLANES + j] = 0; // the flank's crease lines are horizontal: the crush does not move them
      });
    } else {
      cap[k] = Z.cap;
      Z.folds.slice(0, PLANES).forEach((f, j) => {
        const [nx, ny, nz] = unit(-Z.ux + f.m * Z.tSign * Z.tx, 0, -Z.uz + f.m * Z.tSign * Z.tz);
        const l = Math.hypot(-Z.ux + f.m * Z.tSign * Z.tx, 0, -Z.uz + f.m * Z.tSign * Z.tz);
        const o = (k * PLANES + j) * 4;
        planes[o] = nx;
        planes[o + 1] = ny;
        planes[o + 2] = nz;
        planes[o + 3] = (f.c - Z.extent) / l;
        planeU[k * PLANES + j] = nx * Z.ux + nz * Z.uz;
      });
      Z.dents.slice(0, DENTS).forEach((dn, j) => {
        const o = (k * DENTS + j) * 4;
        dents[o] = dn.c[0];
        dents[o + 1] = dn.c[1];
        dents[o + 2] = dn.c[2];
        dents[o + 3] = Math.max(dn.ra, dn.rb);
        push[(k * DENTS + j) * 3] = -Z.ux;
        push[(k * DENTS + j) * 3 + 2] = -Z.uz;
      });
    }
  }
  // the roof's fold lines are the last four planes the model cuts the paint along (foldModel.ts cutPlanes: two folds, mirrored)
  const cuts = model.cutPlanes(true);
  const roof = new Float32Array(4 * 4);
  for (let j = 0; j < 4; j++) {
    const c = cuts[cuts.length - 4 + j];
    if (!c) {
      roof[j * 4 + 3] = 99;
      continue;
    }
    roof[j * 4] = c.n[0];
    roof[j * 4 + 1] = c.n[1];
    roof[j * 4 + 2] = c.n[2];
    roof[j * 4 + 3] = c.d;
  }
  // where the roof band starts: the y at which the model's roof weight is one half, over the z that gives it the most
  const st = { sec: 0, f: 0, roofW: 0 };
  let zBest = (model.zFront + model.zRear) / 2;
  let wBest = -1;
  for (let z = model.zRear; z <= model.zFront; z += 0.05) {
    model.statics(0, 2.5, z, st);
    if (st.roofW > wBest) {
      wBest = st.roofW;
      zBest = z;
    }
  }
  let lo = 0.3;
  let hi = 2.5;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    model.statics(0, mid, zBest, st);
    if (st.roofW < 0.5) lo = mid;
    else hi = mid;
  }
  return {
    classId,
    stretch: Math.pow((model.zFront - model.zRear) / 2 / model.xMax, T.angleStretch * 0.5),
    roofY: (lo + hi) / 2,
    zFront: model.zFront,
    zRear: model.zRear,
    xMax: model.xMax,
    planes,
    planeU,
    dents,
    push,
    roof,
    cap,
  };
}

/** How far (m) the crush of a sector's level has moved its creases and dents (about the share of the end that the folds sit at). */
export function crushShift(level: number, cap: number): number {
  const L = Math.max(0, Math.min(7, Math.round(level)));
  return cap * (TUNING.damage.body.deform.crush[L] ?? 0) * 0.72;
}

/** How much of a wreck's burnt look a car shows: the wreck flag lifts the soot (shader). */
export const WRECK_BURN = 1;

/**
 * Writes the uniform array of the wear: `out` holds WEAR_COUNT vec4 (4 floats each). Levels are 0..7 (10 zones). `on` is the paint
 * wear setting (high only); `wreck` 0..1 the burnt look. The same inputs give the same numbers; allocation free.
 */
export function packWear(
  profile: WearProfile,
  levels: ArrayLike<number>,
  on: boolean,
  wreck: number,
  out: Float32Array,
): void {
  let any = 0;
  for (let i = 0; i < 10; i++) any = Math.max(any, levels[i] ?? 0);
  out[WEAR_INFO * 4] = on && (any > 0 || wreck > 0) ? 1 : 0;
  out[WEAR_INFO * 4 + 1] = wreck;
  out[WEAR_INFO * 4 + 2] = profile.stretch;
  out[WEAR_INFO * 4 + 3] = profile.roofY;
  for (let i = 0; i < 10; i++) out[WEAR_LEVELS * 4 + i] = levels[i] ?? 0;
  // the fan of the scratches: from the end that took more (front sectors 7, 0, 1; rear 3, 4, 5), laterally at its level-weighted point
  const xs = profile.xMax * 0.75;
  const lf = (levels[7] ?? 0) + (levels[0] ?? 0) + (levels[1] ?? 0);
  const lr = (levels[3] ?? 0) + (levels[4] ?? 0) + (levels[5] ?? 0);
  const front = lf >= lr;
  const hubX = front
    ? lf > 0
      ? (-xs * (levels[7] ?? 0) + xs * (levels[1] ?? 0)) / lf
      : 0
    : lr > 0
      ? (xs * (levels[3] ?? 0) - xs * (levels[5] ?? 0)) / lr
      : 0;
  out[WEAR_LEVELS * 4 + 10] = hubX;
  out[WEAR_LEVELS * 4 + 11] = front ? profile.zFront + 1.4 : profile.zRear - 1.4;
  for (let k = 0; k < 8; k++) {
    const S = crushShift(levels[k] ?? 0, profile.cap[k]!);
    for (let j = 0; j < PLANES; j++) {
      const i = k * PLANES + j;
      const o = (WEAR_PLANES + i) * 4;
      out[o] = profile.planes[i * 4]!;
      out[o + 1] = profile.planes[i * 4 + 1]!;
      out[o + 2] = profile.planes[i * 4 + 2]!;
      // the crease moved by -S along the end's direction: n . p_rest = n . p + S (n . u)
      out[o + 3] = profile.planes[i * 4 + 3]! - S * profile.planeU[i]!;
    }
    for (let j = 0; j < DENTS; j++) {
      const i = k * DENTS + j;
      const o = (WEAR_DENTS + i) * 4;
      out[o] = profile.dents[i * 4]! + profile.push[i * 3]! * S;
      out[o + 1] = profile.dents[i * 4 + 1]!;
      out[o + 2] = profile.dents[i * 4 + 2]! + profile.push[i * 3 + 2]! * S;
      out[o + 3] = profile.dents[i * 4 + 3]!;
    }
  }
  for (let i = 0; i < 16; i++) out[WEAR_ROOF * 4 + i] = profile.roof[i]!;
}

/** The uniform array's length in floats. */
export const WEAR_FLOATS = WEAR_COUNT * 4;

// ------------------------------------------------------------------------------------------------------ glass cracks

export interface GlassCrack {
  /** centre of the crack in the model frame */
  c: [number, number, number];
  strength: number;
}

/** A pane's bounds in the model frame (carBody/damageParts.ts Bounds). */
export interface PaneBounds {
  min: readonly number[];
  max: readonly number[];
}

/**
 * Where a cracked pane's crack is centred: near the side the damage came from. A side pane: toward the front or the rear by which
 * flank corner took more; the windscreen and the rear screen: toward the right or the left by the corner levels; the height is
 * a third of the way up. No random numbers: the same levels give the same crack on every client.
 */
export function crackCentre(id: PartId, b: PaneBounds, levels: ArrayLike<number>, out: [number, number, number]): void {
  const cx = (b.min[0]! + b.max[0]!) / 2;
  const cy = b.min[1]! + (b.max[1]! - b.min[1]!) * 0.38;
  const cz = (b.min[2]! + b.max[2]! + 0) / 2;
  const w = b.max[0]! - b.min[0]!;
  const l = b.max[2]! - b.min[2]!;
  out[0] = cx;
  out[1] = cy;
  out[2] = cz;
  if (id === "glassL" || id === "glassR") {
    const left = id === "glassL";
    const frontLv = (left ? levels[7] : levels[1]) ?? 0;
    const rearLv = (left ? levels[5] : levels[3]) ?? 0;
    const t = frontLv + rearLv > 0 ? (frontLv - rearLv) / (frontLv + rearLv) : 0;
    out[2] = cz + t * l * 0.28;
  } else if (id === "windscreen") {
    const a = levels[7] ?? 0;
    const bb = levels[1] ?? 0;
    const t = a + bb > 0 ? (bb - a) / (a + bb) : 0;
    out[0] = cx + t * w * 0.3;
  } else if (id === "rearScreen") {
    const a = levels[5] ?? 0;
    const bb = levels[3] ?? 0;
    const t = a + bb > 0 ? (bb - a) / (a + bb) : 0;
    out[0] = cx + t * w * 0.3;
  }
}

/** The ids of every part (for the checks). */
export const ALL_PART_IDS = PARTS.map((p) => p.id);
