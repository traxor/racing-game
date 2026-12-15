// worldModels: pure geometry (no Babylon objects, no DOM) of the v31 world-event visuals (docs/PLAN-v31-maps.md WP1 / WP3): an original diesel
// locomotive, freight wagons (box car, tanker, flatbed with containers) and a passenger coach, a twin-engine airliner (two levels of
// detail), the bascule leaf with railings, the corrugated container, the crane's gantry, the level-crossing mast and boom, boulders and the
// rockfall's landing reticle. Every model is a set of triangle soups keyed by MATERIAL GROUP (`ModelParts`): the renderer merges one mesh
// per group, so a model costs one draw call per material it uses. No vertex colours (a PBR varying less), flat or per-vertex normals only.
// Frame of every model: x across (right), y up, z forward (the travel direction), origin at the centre of the body's collision box.
import { Soup } from "../scenery/CityGeometry";
import type { V3 } from "../scenery/CityGeometry";
import { makeRng } from "../scenery/MeshData";

export type ModelParts = Record<string, Soup>;

/** A material group's look (the renderer builds one PBR material per key, shared by every model). */
export interface MatDef {
  color: V3;
  metallic: number;
  roughness: number;
  emissive?: V3;
}

export const WORLD_MATS: Record<string, MatDef> = {
  locoBody: { color: [0.55, 0.09, 0.07], metallic: 0.25, roughness: 0.42 },
  locoAccent: { color: [0.93, 0.74, 0.12], metallic: 0.2, roughness: 0.5 },
  dark: { color: [0.05, 0.05, 0.06], metallic: 0.2, roughness: 0.7 },
  metal: { color: [0.52, 0.54, 0.57], metallic: 0.7, roughness: 0.4 },
  glass: { color: [0.04, 0.07, 0.1], metallic: 0.9, roughness: 0.08 },
  light: { color: [1, 0.95, 0.8], metallic: 0, roughness: 0.3, emissive: [1.6, 1.5, 1.2] },
  boxcar: { color: [0.36, 0.17, 0.11], metallic: 0.1, roughness: 0.75 },
  boxcarDoor: { color: [0.48, 0.24, 0.14], metallic: 0.1, roughness: 0.7 },
  tank: { color: [0.2, 0.22, 0.24], metallic: 0.5, roughness: 0.5 },
  tankBand: { color: [0.85, 0.8, 0.2], metallic: 0.2, roughness: 0.55 },
  coachBody: { color: [0.8, 0.82, 0.85], metallic: 0.4, roughness: 0.35 },
  coachStripe: { color: [0.1, 0.28, 0.55], metallic: 0.3, roughness: 0.45 },
  cont0: { color: [0.14, 0.34, 0.6], metallic: 0.15, roughness: 0.6 },
  cont1: { color: [0.62, 0.2, 0.12], metallic: 0.15, roughness: 0.6 },
  cont2: { color: [0.18, 0.46, 0.27], metallic: 0.15, roughness: 0.6 },
  cont3: { color: [0.82, 0.62, 0.14], metallic: 0.15, roughness: 0.6 },
  planeBody: { color: [0.88, 0.9, 0.93], metallic: 0.5, roughness: 0.32 },
  planeBelly: { color: [0.55, 0.58, 0.63], metallic: 0.5, roughness: 0.4 },
  planeAccent: { color: [0.08, 0.26, 0.55], metallic: 0.4, roughness: 0.4 },
  planeMetal: { color: [0.4, 0.42, 0.46], metallic: 0.8, roughness: 0.35 },
  leafSteel: { color: [0.38, 0.4, 0.43], metallic: 0.35, roughness: 0.6 },
  leafAsphalt: { color: [0.11, 0.11, 0.12], metallic: 0, roughness: 0.9 },
  leafLine: { color: [0.85, 0.85, 0.8], metallic: 0, roughness: 0.8 },
  leafRail: { color: [0.75, 0.77, 0.8], metallic: 0.5, roughness: 0.45 },
  hazardYellow: { color: [0.92, 0.72, 0.08], metallic: 0.25, roughness: 0.5 },
  craneSteel: { color: [0.9, 0.62, 0.1], metallic: 0.35, roughness: 0.5 },
  boomRed: { color: [0.8, 0.07, 0.06], metallic: 0.1, roughness: 0.6 },
  boomWhite: { color: [0.92, 0.92, 0.92], metallic: 0.1, roughness: 0.6 },
  lampOff: { color: [0.25, 0.04, 0.04], metallic: 0, roughness: 0.5 },
  lampOn: { color: [1, 0.1, 0.08], metallic: 0, roughness: 0.4, emissive: [3.4, 0.25, 0.2] },
  reticle: { color: [0.5, 0.05, 0.03], metallic: 0, roughness: 0.8, emissive: [2.4, 0.2, 0.1] },
};

export function part(m: ModelParts, key: string): Soup {
  let s = m[key];
  if (!s) {
    s = new Soup();
    m[key] = s;
  }
  return s;
}

export function triangleCount(m: ModelParts): number {
  let n = 0;
  for (const k of Object.keys(m)) n += m[k]!.triangles;
  return n;
}

// ------------------------------------------------------------------------------------------------ primitives

/** Axis-aligned box about (cx, cy, cz) with half extents, in the model frame. */
export function cuboid(s: Soup, cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, top = true, bottom = true): void {
  s.box(cx, cz, cy - hy, cy + hy, hx, hz, 0, [1, 1, 1], top, bottom);
}

/** A glass / window quad on a side wall: x fixed, y from `y0` to `y1`, z from `z0` to `z1`, facing +x (`sign` 1) or -x (-1). */
function sideQuad(s: Soup, x: number, y0: number, y1: number, z0: number, z1: number, sign: 1 | -1): void {
  s.quad([x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1], [sign, 0, 0]);
}

/** A quad on an end wall: z fixed, facing +z (`sign` 1) or -z. */
function endQuad(s: Soup, z: number, x0: number, x1: number, y0: number, y1: number, sign: 1 | -1): void {
  s.quad([x0, y0, z], [x0, y1, z], [x1, y1, z], [x1, y0, z], [0, 0, sign]);
}

/** A horizontal convex polygon (x, z) slab from `y0` to `y1`. */
export function slabXZ(s: Soup, pts: readonly [number, number][], y0: number, y1: number): void {
  s.poly(
    pts.map((p): V3 => [p[0], y1, p[1]]),
    [0, 1, 0],
  );
  s.poly(
    pts.map((p): V3 => [p[0], y0, p[1]]),
    [0, -1, 0],
  );
  let cx = 0;
  let cz = 0;
  for (const p of pts) {
    cx += p[0];
    cz += p[1];
  }
  cx /= pts.length;
  cz /= pts.length;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    let nx = b[1] - a[1];
    let nz = -(b[0] - a[0]);
    if (nx * ((a[0] + b[0]) / 2 - cx) + nz * ((a[1] + b[1]) / 2 - cz) < 0) {
      nx = -nx;
      nz = -nz;
    }
    const l = Math.hypot(nx, nz) || 1;
    s.quad([a[0], y0, a[1]], [a[0], y1, a[1]], [b[0], y1, b[1]], [b[0], y0, b[1]], [nx / l, 0, nz / l]);
  }
}

/** A vertical convex polygon in the (z, y) plane, thickness from `x0` to `x1` (a tail fin, a winglet). */
export function slabYZ(s: Soup, pts: readonly [number, number][], x0: number, x1: number): void {
  s.poly(
    pts.map((p): V3 => [x1, p[1], p[0]]),
    [1, 0, 0],
  );
  s.poly(
    pts.map((p): V3 => [x0, p[1], p[0]]),
    [-1, 0, 0],
  );
  let cz = 0;
  let cy = 0;
  for (const p of pts) {
    cz += p[0];
    cy += p[1];
  }
  cz /= pts.length;
  cy /= pts.length;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    let nz = b[1] - a[1];
    let ny = -(b[0] - a[0]);
    if (nz * ((a[0] + b[0]) / 2 - cz) + ny * ((a[1] + b[1]) / 2 - cy) < 0) {
      nz = -nz;
      ny = -ny;
    }
    const l = Math.hypot(nz, ny) || 1;
    s.quad([x0, a[1], a[0]], [x1, a[1], a[0]], [x1, b[1], b[0]], [x0, b[1], b[0]], [0, ny / l, nz / l]);
  }
}

/** A cylinder along x (an axle, a wheel): centre, radius, length. */
function wheelX(s: Soup, x: number, y: number, z: number, r: number, len: number, sides = 10): void {
  s.tube([x - len / 2, y, z], [x + len / 2, y, z], r, r, sides, [1, 1, 1], true, true);
}

export interface Ring {
  z: number;
  /** Half width / half height of the (elliptical) cross section. */
  rx: number;
  ry: number;
  /** Height of the section's centre. */
  cy: number;
}

/**
 * A smooth lofted body along z: elliptical rings joined with per-vertex normals. Quads whose centre angle lies below
 * `bellyBelow` (radians below the horizon, as sin: -0.45 = 27 degrees) go to the `belly` soup (livery split).
 */
export function loft(top: Soup, belly: Soup | null, rings: readonly Ring[], sides: number, bellyBelowSin = -0.45): void {
  const nrm = (i: number, t: number): V3 => {
    const r = rings[i]!;
    const a = rings[Math.max(0, i - 1)]!;
    const b = rings[Math.min(rings.length - 1, i + 1)]!;
    const dz = b.z - a.z || 1;
    const drx = (b.rx - a.rx) / dz;
    const dry = (b.ry - a.ry) / dz;
    const dcy = (b.cy - a.cy) / dz;
    const cs = Math.cos(t);
    const sn = Math.sin(t);
    // tangents: dt = (-rx sin, ry cos, 0), dz = (drx cos, dcy + dry sin, 1)
    const tx = -r.rx * sn;
    const ty = r.ry * cs;
    const ux = drx * cs;
    const uy = dcy + dry * sn;
    const cxn = ty;
    const cyn = -tx;
    const czn = tx * uy - ty * ux;
    const l = Math.hypot(cxn, cyn, czn) || 1;
    // cross(dt, dz) points inward or outward depending on the handedness: orient it away from the axis
    const s = cxn * cs + cyn * sn >= 0 ? 1 : -1;
    return [(s * cxn) / l, (s * cyn) / l, (s * czn) / l];
  };
  const pt = (i: number, t: number): V3 => {
    const r = rings[i]!;
    return [r.rx * Math.cos(t), r.cy + r.ry * Math.sin(t), r.z];
  };
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k < sides; k++) {
      const t0 = (k / sides) * Math.PI * 2;
      const t1 = ((k + 1) / sides) * Math.PI * 2;
      const mid = Math.sin((t0 + t1) / 2);
      const dst = belly && mid < bellyBelowSin ? belly : top;
      dst.quadN(pt(i, t0), pt(i + 1, t0), pt(i + 1, t1), pt(i, t1), nrm(i, t0), nrm(i + 1, t0), nrm(i + 1, t1), nrm(i, t1));
    }
  }
  // end caps
  const capOf = (i: number, nz: number): void => {
    const r = rings[i]!;
    if (r.rx < 0.08) return;
    const pts: V3[] = [];
    for (let k = 0; k < sides; k++) pts.push(pt(i, (k / sides) * Math.PI * 2));
    top.poly(pts, [0, 0, nz]);
  };
  capOf(0, -1);
  capOf(rings.length - 1, 1);
}

// ------------------------------------------------------------------------------------------------ rail vehicles

const TRAIN_HX = 1.5; // m: half width of the body shell (the box is 3.1 wide)

/** Wheelset pair of a bogie: frame, two axles, four wheels. `y0` = the underside of the body box. */
function bogie(m: ModelParts, z: number, y0: number): void {
  const dark = part(m, "dark");
  cuboid(dark, 0, y0 + 0.42, z, 1.05, 0.2, 1.5);
  for (const dz of [-0.9, 0.9]) {
    wheelX(dark, -0.72, y0 + 0.35, z + dz, 0.5, 0.18);
    wheelX(dark, 0.72, y0 + 0.35, z + dz, 0.5, 0.18);
    wheelX(dark, 0, y0 + 0.35, z + dz, 0.1, 1.5, 6);
  }
}

/** The locomotive: cab, hood, vents, stripe, headlights. */
export function locomotiveParts(len: number, w: number, h: number): ModelParts {
  const m: ModelParts = {};
  const y0 = -h / 2;
  const top = h / 2;
  const hw = Math.min(TRAIN_HX, w / 2 - 0.05);
  const body = part(m, "locoBody");
  const acc = part(m, "locoAccent");
  const dark = part(m, "dark");
  const glass = part(m, "glass");
  const metal = part(m, "metal");
  const cabEnd = -len / 2 + 6.4;
  cuboid(dark, 0, y0 + 0.65, 0, 1.3, 0.3, len / 2 - 0.4);
  bogie(m, -len * 0.28, y0);
  bogie(m, len * 0.28, y0);
  // hood and cab
  const cabZ0 = -len / 2 + 0.15;
  const hoodZ1 = len / 2 - 0.15;
  cuboid(body, 0, (y0 + 0.95 + y0 + 3.0) / 2, (cabEnd + hoodZ1) / 2, hw - 0.05, 1.025, (hoodZ1 - cabEnd) / 2);
  cuboid(body, 0, (y0 + 0.95 + top - 0.15) / 2, (cabZ0 + cabEnd) / 2, hw, (top - 0.15 - y0 - 0.95) / 2, (cabEnd - cabZ0) / 2);
  cuboid(acc, 0, top - 0.07, (cabZ0 + cabEnd) / 2, hw + 0.05, 0.08, (cabEnd - cabZ0) / 2 + 0.2);
  // livery stripe round the hood
  cuboid(acc, 0, y0 + 1.7, (cabEnd + len / 2 - 0.15) / 2, hw - 0.02, 0.18, (len / 2 - 0.15 - cabEnd) / 2 + 0.01);
  // windows: two per side on the cab, a windscreen in front of it and a rear one
  for (const sg of [1, -1] as const) {
    const x = sg * (hw + 0.005);
    sideQuad(glass, x, y0 + 2.3, y0 + 3.6, -len / 2 + 1.1, -len / 2 + 2.9, sg);
    sideQuad(glass, x, y0 + 2.3, y0 + 3.6, -len / 2 + 3.5, -len / 2 + 5.3, sg);
  }
  endQuad(glass, cabEnd + 0.01, -1.15, 1.15, y0 + 3.05, y0 + 3.85, 1);
  endQuad(glass, -len / 2 + 0.16, -1.15, 1.15, y0 + 2.3, y0 + 3.6, -1);
  // roof vents (radiator fans), exhaust stack, grilles
  const hoodMid = (cabEnd + len / 2) / 2;
  for (const dz of [-3.6, -1.2, 1.2, 3.6]) {
    const z = hoodMid + dz;
    if (z > len / 2 - 0.8) continue;
    dark.tube([0, y0 + 3.0, z], [0, y0 + 3.22, z], 0.62, 0.55, 10, [1, 1, 1], false, true);
  }
  metal.tube([0, y0 + 3.0, cabEnd + 0.8], [0, y0 + 3.75, cabEnd + 0.8], 0.22, 0.2, 8, [1, 1, 1], false, true);
  for (const sg of [1, -1] as const) {
    for (let k = 0; k < 5; k++) {
      const z = hoodMid - 3.2 + k * 1.6;
      sideQuad(dark, sg * (hw - 0.05 + 0.007), y0 + 1.1, y0 + 2.7, z - 0.55, z + 0.55, sg);
    }
  }
  // front: headlights, number board, pilot
  const light = part(m, "light");
  const fz = len / 2 - 0.15;
  endQuad(light, fz + 0.005, -0.3, 0.3, y0 + 2.3, y0 + 2.7, 1);
  endQuad(light, fz + 0.005, -1.0, -0.7, y0 + 1.2, y0 + 1.4, 1);
  endQuad(light, fz + 0.005, 0.7, 1.0, y0 + 1.2, y0 + 1.4, 1);
  endQuad(dark, fz + 0.004, -1.2, 1.2, y0 + 0.95, y0 + 1.1, 1);
  cuboid(dark, 0, y0 + 0.62, len / 2 - 0.25, 1.1, 0.28, 0.25);
  // handrail along the hood, fuel tank
  cuboid(metal, 0, y0 + 0.62, 0, 0.9, 0.26, 3.0);
  return m;
}

/** The freight wagon variants: 0 box car, 1 tanker, 2 flatbed with two containers. */
export function freightParts(variant: number, len: number, w: number, h: number): ModelParts {
  const m: ModelParts = {};
  const y0 = -h / 2;
  const hw = Math.min(TRAIN_HX, w / 2 - 0.05);
  const dark = part(m, "dark");
  const zb = len / 2 - 2.2;
  bogie(m, -zb, y0);
  bogie(m, zb, y0);
  const v = ((variant % 3) + 3) % 3;
  if (v === 0) {
    const body = part(m, "boxcar");
    const door = part(m, "boxcarDoor");
    cuboid(dark, 0, y0 + 0.62, 0, 1.05, 0.2, len / 2 - 0.5);
    cuboid(body, 0, y0 + 2.35, 0, hw, 1.5, len / 2 - 0.3);
    // gently arched roof: two sloped slabs
    cuboid(body, 0, y0 + 3.97, 0, hw - 0.25, 0.12, len / 2 - 0.3);
    // corrugation ribs on both sides and the doors
    for (let z = -len / 2 + 1; z < len / 2 - 0.9; z += 1.25) {
      if (Math.abs(z) < 1.9) continue;
      cuboid(body, hw + 0.03, y0 + 2.35, z, 0.04, 1.42, 0.06, true, true);
      cuboid(body, -hw - 0.03, y0 + 2.35, z, 0.04, 1.42, 0.06, true, true);
    }
    for (const sg of [1, -1]) {
      cuboid(door, sg * (hw + 0.05), y0 + 2.2, 0, 0.05, 1.3, 1.6);
      cuboid(dark, sg * (hw + 0.1), y0 + 3.62, 0, 0.04, 0.05, 1.8);
    }
  } else if (v === 1) {
    const tank = part(m, "tank");
    const band = part(m, "tankBand");
    const metal = part(m, "metal");
    const cy = y0 + 2.2;
    cuboid(dark, 0, y0 + 0.62, 0, 1.05, 0.2, len / 2 - 0.5);
    tank.tube([0, cy, -len / 2 + 1.0], [0, cy, len / 2 - 1.0], hw - 0.05, hw - 0.05, 14, [1, 1, 1], false, false);
    tank.tube([0, cy, len / 2 - 1.0], [0, cy, len / 2 - 0.4], hw - 0.05, hw - 0.65, 14, [1, 1, 1], false, true);
    tank.tube([0, cy, -len / 2 + 1.0], [0, cy, -len / 2 + 0.4], hw - 0.05, hw - 0.65, 14, [1, 1, 1], false, true);
    band.tube([0, cy, -0.5], [0, cy, 0.5], hw - 0.035, hw - 0.035, 14, [1, 1, 1], false, false);
    for (const dz of [-3.6, 3.6]) cuboid(dark, 0, y0 + 1.0, dz, 0.8, 0.3, 0.3);
    cuboid(metal, 0, cy + hw - 0.05 + 0.05, 0, 0.3, 0.05, len / 2 - 1.5);
    metal.tube([0, cy + hw - 0.1, 2.0], [0, cy + hw + 0.25, 2.0], 0.5, 0.42, 10, [1, 1, 1], false, true);
  } else {
    const deck = part(m, "dark");
    cuboid(deck, 0, y0 + 0.95, 0, hw, 0.1, len / 2 - 0.3);
    cuboid(deck, 0, y0 + 0.62, 0, 1.05, 0.2, len / 2 - 0.5);
    const c0 = (hashPick(len, 1) % 4) | 0;
    const c1 = (c0 + 1 + (hashPick(len, 2) % 3)) % 4;
    addContainer(m, 0, y0 + 1.05 + 1.3, -3.4, 6.0, 2.5, 2.6, c0);
    addContainer(m, 0, y0 + 1.05 + 1.3, 3.4, 6.0, 2.5, 2.6, c1);
  }
  return m;
}

function hashPick(a: number, b: number): number {
  return Math.floor(makeRng(Math.floor(a * 100) * 31 + b)() * 1000);
}

/** The passenger coach: window band, doors, stripe, roof. */
export function coachParts(len: number, w: number, h: number): ModelParts {
  const m: ModelParts = {};
  const y0 = -h / 2;
  const hw = Math.min(TRAIN_HX, w / 2 - 0.05);
  const body = part(m, "coachBody");
  const stripe = part(m, "coachStripe");
  const dark = part(m, "dark");
  const glass = part(m, "glass");
  cuboid(dark, 0, y0 + 0.62, 0, 1.05, 0.2, len / 2 - 0.5);
  bogie(m, -len * 0.34, y0);
  bogie(m, len * 0.34, y0);
  cuboid(body, 0, y0 + 2.3, 0, hw, 1.45, len / 2 - 0.1);
  cuboid(body, 0, y0 + 3.85, 0, hw - 0.3, 0.1, len / 2 - 0.2);
  cuboid(stripe, 0, y0 + 1.55, 0, hw + 0.01, 0.22, len / 2 - 0.09);
  for (const sg of [1, -1] as const) {
    for (let z = -len / 2 + 2.6; z < len / 2 - 2.0; z += 1.95) {
      sideQuad(glass, sg * (hw + 0.006), y0 + 2.25, y0 + 3.35, z - 0.7, z + 0.7, sg);
    }
    for (const dz of [-len / 2 + 1.2, len / 2 - 1.2]) cuboid(stripe, sg * (hw + 0.02), y0 + 2.2, dz, 0.03, 1.1, 0.5);
  }
  cuboid(dark, 0, y0 + 2.2, len / 2 - 0.05, 0.9, 1.3, 0.06);
  cuboid(dark, 0, y0 + 2.2, -len / 2 + 0.05, 0.9, 1.3, 0.06);
  return m;
}

// ------------------------------------------------------------------------------------------------ containers

/** A 40 ft style container with corrugated sides and a door end at +z, appended to `m` (centre cx, cy, cz). `colour` 0..3. */
export function addContainer(m: ModelParts, cx: number, cy: number, cz: number, len: number, wid: number, hgt: number, colour: number): void {
  const key = `cont${((colour % 4) + 4) % 4}`;
  const s = part(m, key);
  const dark = part(m, "dark");
  const hx = wid / 2;
  const hy = hgt / 2;
  const hz = len / 2;
  cuboid(s, cx, cy, cz, hx - 0.05, hy - 0.02, hz - 0.02);
  // corrugation: shallow ribs along both long sides and the roof
  const pitch = 0.3;
  for (let z = cz - hz + 0.3; z < cz + hz - 0.2; z += pitch) {
    for (const sg of [1, -1]) cuboid(s, cx + sg * (hx - 0.01), cy, z, 0.045, hy - 0.2, 0.07, false, false);
  }
  for (let x = cx - hx + 0.3; x < cx + hx - 0.2; x += pitch) cuboid(s, x, cy + hy - 0.01, cz, 0.07, 0.04, hz - 0.2, true, false);
  // corner castings and the door end (two doors, locking bars)
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) cuboid(dark, cx + sx * (hx - 0.1), cy + sy * (hy - 0.08), cz + sz * (hz - 0.1), 0.1, 0.09, 0.1);
    }
  }
  const zf = cz + hz;
  endQuad(dark, zf + 0.006, cx - 0.02, cx + 0.02, cy - hy + 0.15, cy + hy - 0.15, 1);
  for (const dx of [-0.8, -0.35, 0.35, 0.8]) cuboid(dark, cx + dx, cy, zf - 0.005, 0.025, hy - 0.15, 0.04);
}

/**
 * A straddle carrier (Container Port): four tall legs on wheels, a top frame with a cab, and a 40 ft container slung low between the legs. The
 * collision box is `w` x `h` x `len` (the legs' outer width, up to the carried container's top); the legs and frame rise above it. Frame: the
 * origin is the centre of that box, +z the travel direction.
 */
export function carrierParts(len: number, w: number, h: number, colour: number): ModelParts {
  const m: ModelParts = {};
  const gy = -h / 2 - 0.15;
  const steel = part(m, "craneSteel");
  const dark = part(m, "dark");
  const metal = part(m, "metal");
  const glass = part(m, "glass");
  const hw = w / 2 - 0.45;
  const hl = len / 2 - 0.8;
  const top = gy + 7.3;
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      cuboid(steel, sx * hw, (gy + 0.9 + top) / 2, sz * hl, 0.3, (top - gy - 0.9) / 2, 0.42);
      cuboid(dark, sx * hw, gy + 0.65, sz * hl, 0.42, 0.65, 0.78); // wheel
      cuboid(metal, sx * hw, gy + 1.6, sz * hl, 0.34, 0.14, 0.48); // axle housing
    }
  // top frame and the lifting beams along both sides
  cuboid(steel, 0, top + 0.5, 0, hw + 0.7, 0.5, hl + 0.7);
  for (const sx of [-1, 1]) cuboid(metal, sx * (hw - 0.35), gy + 4.2, 0, 0.1, 0.1, hl - 0.2, false, false);
  // cab on the front left corner, with a window
  cuboid(metal, -hw - 0.5, top + 1.5, hl - 0.2, 0.85, 0.9, 1.0);
  cuboid(glass, -hw - 0.5, top + 1.65, hl + 0.82, 0.7, 0.4, 0.03);
  // the load: a container carried low between the legs, held by the spreader above it
  addContainer(m, 0, gy + 0.65 + 1.3, 0, len - 2.4, 2.44, 2.59, colour);
  cuboid(dark, 0, gy + 0.65 + 2.6 + 0.12, 0, 1.0, 0.12, (len - 2.4) / 2 - 0.4);
  return m;
}

/** The container the crane carries (one body, `colour` 0..3). */
export function containerParts(len: number, wid: number, hgt: number, colour: number): ModelParts {
  const m: ModelParts = {};
  addContainer(m, 0, 0, 0, len, wid, hgt, colour);
  return m;
}

// ------------------------------------------------------------------------------------------------ airliner

export interface AirlinerDims {
  lengthM: number;
  spanM: number;
  radiusM: number;
  wheelToCentreM: number;
}

function airlinerRings(L: number, R: number): Ring[] {
  const h = L / 2;
  const k = R / 3.1;
  return [
    { z: h, rx: 0.02, ry: 0.02, cy: -0.3 * k },
    { z: h - 0.6 * k, rx: 1.15 * k, ry: 1.2 * k, cy: -0.25 * k },
    { z: h - 2.4 * k, rx: 2.15 * k, ry: 2.2 * k, cy: -0.1 * k },
    { z: h - 6 * k, rx: 2.85 * k, ry: 2.95 * k, cy: 0 },
    { z: h - 10 * k, rx: R, ry: R, cy: 0 },
    { z: -h + 18 * k, rx: R, ry: R, cy: 0 },
    { z: -h + 12 * k, rx: R * 0.9, ry: R * 0.92, cy: 0.15 * k },
    { z: -h + 6 * k, rx: R * 0.58, ry: R * 0.62, cy: 0.75 * k },
    { z: -h + 2 * k, rx: R * 0.27, ry: R * 0.3, cy: 1.15 * k },
    { z: -h, rx: R * 0.12, ry: R * 0.14, cy: 1.3 * k },
  ].reverse();
}

function ringRadiusAt(rings: readonly Ring[], z: number): number {
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i]!;
    const b = rings[i + 1]!;
    if (z >= a.z && z <= b.z) {
      const t = (z - a.z) / (b.z - a.z || 1);
      return a.rx + (b.rx - a.rx) * t;
    }
  }
  return 0;
}

/** The twin-engine airliner. `lod` 0 = full (windows, gear, nacelle detail), 1 = a hull, wings, fin and engines only. */
export function airlinerParts(d: AirlinerDims, lod: 0 | 1): ModelParts {
  const m: ModelParts = {};
  const L = d.lengthM;
  const R = d.radiusM;
  const k = R / 3.1;
  const body = part(m, "planeBody");
  const belly = part(m, "planeBelly");
  const accent = part(m, "planeAccent");
  const metal = part(m, "planeMetal");
  const rings = airlinerRings(L, R);
  loft(body, belly, rings, lod === 0 ? 20 : 8);
  // swept wings (mirrored), low mounted
  const half = d.spanM / 2;
  const yw = -1.35 * k;
  const root = 0.9 * R;
  const wing = (sg: number): [number, number][] =>
    (
      [
        [root, 4.2 * k],
        [half, -12.5 * k],
        [half, -16.5 * k],
        [root, -8.6 * k],
      ] as [number, number][]
    ).map((p): [number, number] => [sg * p[0], p[1]]);
  for (const sg of [1, -1]) {
    const pts = wing(sg);
    slabXZ(body, sg > 0 ? pts : [...pts].reverse(), yw - 0.2 * k, yw + 0.12 * k);
    // winglet
    const x0 = sg * (half - 0.15);
    slabYZ(accent, [
      [-12.5 * k, yw],
      [-16.5 * k, yw],
      [-18.2 * k, yw + 2.4 * k],
      [-16.4 * k, yw + 2.4 * k],
    ], Math.min(x0, x0 + sg * 0.3), Math.max(x0, x0 + sg * 0.3));
  }
  // tail fin and stabilisers
  slabYZ(accent, [
    [-L / 2 + 15 * k, 2.4 * k],
    [-L / 2 + 6.5 * k, 10.4 * k],
    [-L / 2 + 2.8 * k, 10.4 * k],
    [-L / 2 + 3.8 * k, 2.2 * k],
  ], -0.25 * k, 0.25 * k);
  for (const sg of [1, -1]) {
    const pts: [number, number][] = [
      [sg * 0.8 * k, -L / 2 + 8.5 * k],
      [sg * 11 * k, -L / 2 + 2.2 * k],
      [sg * 11 * k, -L / 2 - 0.3 * k + 0.2],
      [sg * 0.8 * k, -L / 2 + 3.2 * k],
    ];
    slabXZ(body, sg > 0 ? pts : [...pts].reverse(), 1.3 * k, 1.5 * k);
  }
  // engines under the wings
  for (const sg of [1, -1]) {
    const ex = sg * 11 * k;
    const ey = yw - 0.95 * k;
    const ez = 0.4 * k;
    metal.tube([ex, ey, ez - 4.2 * k], [ex, ey, ez + 2.2 * k], 1.1 * k, 1.15 * k, lod === 0 ? 14 : 6, [1, 1, 1], false, false);
    if (lod === 0) {
      body.tube([ex, ey, ez + 2.2 * k], [ex, ey, ez + 2.9 * k], 1.15 * k, 1.0 * k, 14, [1, 1, 1], false, false);
      part(m, "dark").tube([ex, ey, ez + 2.9 * k], [ex, ey, ez + 2.85 * k], 0.9 * k, 0.9 * k, 14, [1, 1, 1], false, true);
      metal.tube([ex, ey, ez - 4.2 * k], [ex, ey, ez - 5.4 * k], 1.1 * k, 0.62 * k, 12, [1, 1, 1], false, true);
      cuboid(metal, ex, yw - 0.2 * k, ez - 0.5 * k, 0.16 * k, 0.55 * k, 2.0 * k);
    }
  }
  if (lod === 0) {
    const glass = part(m, "glass");
    // cabin windows: two rows of small panes following the hull
    for (let z = L / 2 - 10 * k; z > -L / 2 + 17 * k; z -= 1.55 * k) {
      const r = ringRadiusAt(rings, z);
      const y = 0.75 * k;
      const x = Math.sqrt(Math.max(0, r * r - y * y)) + 0.015;
      for (const sg of [1, -1] as const) sideQuad(glass, sg * x, y, y + 0.55 * k, z - 0.32 * k, z + 0.32 * k, sg);
    }
    // cockpit: side panes and two front panes on the nose
    for (const sg of [1, -1] as const) {
      const za = L / 2 - 3.9 * k;
      const zb = L / 2 - 5.9 * k;
      const ya = 0.85 * k;
      const yb = 1.55 * k;
      const xa = Math.sqrt(Math.max(0, ringRadiusAt(rings, za) ** 2 - ya * ya)) + 0.02;
      const xb = Math.sqrt(Math.max(0, ringRadiusAt(rings, zb) ** 2 - ya * ya)) + 0.02;
      glass.quad([sg * xa, ya, za], [sg * xa, yb - 0.1, za], [sg * xb, yb - 0.1, zb], [sg * xb, ya, zb], [sg * 0.970, 0, 0.243]);
      glass.quad([sg * 0.1, ya, L / 2 - 3.0 * k], [sg * 0.1, yb, L / 2 - 3.0 * k], [sg * xa, yb - 0.1, za], [sg * xa, ya, za], [sg * 0.447, 0, 0.894]);
    }
    // landing gear: nose pair, two main trucks, struts, bay fairings
    const rw = 0.55 * k;
    const wy = -d.wheelToCentreM + rw + 0.05;
    const dark = part(m, "dark");
    metal.tube([0, -R + 0.2, L / 2 - 9 * k], [0, wy, L / 2 - 9 * k], 0.14 * k, 0.12 * k, 6, [1, 1, 1], false, false);
    for (const sx of [-0.38, 0.38]) wheelX(dark, sx * k, wy, L / 2 - 9 * k, rw * 0.85, 0.28 * k, 10);
    for (const sg of [1, -1]) {
      const gx = sg * 3.3 * k;
      metal.tube([gx, yw - 0.2 * k, -3.0 * k], [gx, wy, -3.0 * k], 0.2 * k, 0.17 * k, 6, [1, 1, 1], false, false);
      cuboid(metal, gx, wy, -3.0 * k, 0.05 * k, 0.1 * k, 0.8 * k);
      for (const dz of [-3.8 * k, -2.2 * k]) wheelX(dark, gx, wy, dz, rw, 0.45 * k, 10);
      cuboid(belly, sg * 2.2 * k, yw - 0.25 * k, -2 * k, 1.1 * k, 0.28 * k, 3.4 * k);
    }
  }
  return m;
}

// ------------------------------------------------------------------------------------------------ bascule

/** One bascule leaf: deck, asphalt, centre line, railings and posts, a counterweight at the hinge (-z) and a hazard strip at the tip (+z). */
export function basculeLeafParts(widthM: number, thickM: number, leafM: number): ModelParts {
  const m: ModelParts = {};
  const hx = widthM / 2;
  const hy = thickM / 2;
  const hz = leafM / 2;
  const steel = part(m, "leafSteel");
  const asph = part(m, "leafAsphalt");
  const line = part(m, "leafLine");
  const rail = part(m, "leafRail");
  const dark = part(m, "dark");
  const yel = part(m, "hazardYellow");
  cuboid(steel, 0, 0, 0, hx, hy, hz);
  // roadway (a hair above the collider's top) and the dashed centre line
  cuboid(asph, 0, hy + 0.012, 0, hx - 0.65, 0.022, hz - 0.05, true, false);
  for (let z = -hz + 2; z < hz - 3; z += 4) cuboid(line, 0, hy + 0.04, z, 0.08, 0.012, 1.0, true, false);
  // side girders and railings
  for (const sg of [1, -1]) {
    const x = sg * (hx - 0.3);
    cuboid(steel, x, hy + 0.3, 0, 0.3, 0.3, hz - 0.05);
    for (let z = -hz + 0.8; z <= hz - 0.7; z += 2.4) cuboid(rail, x, hy + 0.9, z, 0.05, 0.62, 0.05);
    cuboid(rail, x, hy + 1.45, 0, 0.06, 0.05, hz - 0.5);
    cuboid(rail, x, hy + 1.0, 0, 0.04, 0.04, hz - 0.5);
  }
  // hinge counterweight under the deck (shows when the leaf rises)
  cuboid(dark, 0, -hy - 0.9, -hz + 1.8, hx - 0.8, 0.9, 1.7);
  cuboid(steel, 0, -hy - 0.2, -hz + 3.6, hx - 0.4, 0.2, 2.2);
  // the tip: alternating yellow / dark blocks across the edge and a lip
  const n = Math.max(2, Math.round((hx * 2) / 1.1));
  for (let i = 0; i < n; i++) {
    const x0 = -hx + ((i + 0.5) * (hx * 2)) / n;
    cuboid(i % 2 ? dark : yel, x0, hy + 0.05, hz - 0.35, hx / n, 0.04, 0.3, true, false);
  }
  return m;
}

// ------------------------------------------------------------------------------------------------ crane

export interface GantryDims {
  /** Half width across the road between the legs, metres. */
  span: number;
  /** Height of the beam's underside above the road, metres. */
  height: number;
}

/** The static gantry in a frame where x runs across the road and z along it (centre at the road centre line). */
export function gantryParts(d: GantryDims): ModelParts {
  const m: ModelParts = {};
  const steel = part(m, "craneSteel");
  const dark = part(m, "dark");
  const yel = part(m, "hazardYellow");
  const H = d.height;
  const S = d.span;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const x = sx * S;
      const z = sz * 2.3;
      cuboid(steel, x, H / 2, z, 0.38, H / 2, 0.38);
      // hazard bands on the lower legs
      for (let y = 0.4; y < 4.2; y += 1.2) cuboid(i2(y) ? yel : dark, x, y + 0.3, z, 0.4, 0.3, 0.4, false, false);
      cuboid(dark, x, 0.12, z, 0.62, 0.12, 0.62);
    }
    // cross brace between the two legs of a side (X)
    const x = sx * S;
    steel.tube([x, 0.5, -2.3], [x, H - 0.4, 2.3], 0.08, 0.08, 6, [1, 1, 1], false, true);
    steel.tube([x, 0.5, 2.3], [x, H - 0.4, -2.3], 0.08, 0.08, 6, [1, 1, 1], false, true);
    cuboid(steel, x, H * 0.55, 0, 0.3, 0.12, 2.3);
  }
  // two box girders along x with a walkway between, end trucks and the operator cab
  for (const sz of [-1, 1]) cuboid(steel, 0, H + 0.55, sz * 2.3, S + 0.9, 0.65, 0.5);
  cuboid(dark, 0, H + 1.28, 0, S + 0.9, 0.05, 2.3);
  for (const sx of [-1, 1]) cuboid(steel, sx * (S + 0.9), H + 0.55, 0, 0.5, 0.45, 2.8);
  for (const sx of [-1, 1]) {
    cuboid(steel, sx * (S + 0.7), H + 2.0, -2.5, 0.05, 0.6, 0.05);
    cuboid(steel, sx * (S + 0.7), H + 2.0, 2.5, 0.05, 0.6, 0.05);
  }
  cuboid(steel, -S * 0.55, H + 2.2, -1.6, 1.3, 0.95, 1.4);
  endQuad(part(m, "glass"), -1.6 + 1.41, -S * 0.55 - 1.0, -S * 0.55 + 1.0, H + 1.8, H + 2.8, 1);
  sideQuad(part(m, "glass"), -S * 0.55 + 1.31, H + 1.8, H + 2.8, -2.7, -0.5, 1);
  return m;
}

function i2(y: number): boolean {
  return Math.round(y / 1.2) % 2 === 0;
}

/** The crane's trolley (a box with wheels, in the beam's frame), centred on the origin. */
export function trolleyParts(): ModelParts {
  const m: ModelParts = {};
  const steel = part(m, "craneSteel");
  const dark = part(m, "dark");
  cuboid(steel, 0, 0, 0, 1.0, 0.35, 1.6);
  for (const sz of [-1, 1]) for (const sx of [-1, 1]) wheelX(dark, sx * 0.95, -0.3, sz * 1.2, 0.2, 0.15, 8);
  cuboid(dark, 0, -0.45, 0, 0.5, 0.1, 0.5);
  return m;
}

/** The spreader frame the container hangs from, centred on the origin (top = +y). */
export function spreaderParts(len: number, wid: number): ModelParts {
  const m: ModelParts = {};
  const dark = part(m, "dark");
  const yel = part(m, "hazardYellow");
  cuboid(dark, 0, 0, 0, wid / 2 - 0.1, 0.12, len / 2 - 0.6);
  cuboid(yel, 0, 0.15, 0, 0.35, 0.1, len / 2 - 1.0);
  for (const sz of [-1, 1]) cuboid(dark, 0, 0, sz * (len / 2 - 0.5), wid / 2, 0.1, 0.18);
  return m;
}

/** A unit-length thin cable along y from 0 to 1. */
export function cableParts(): ModelParts {
  const m: ModelParts = {};
  part(m, "dark").tube([0, 0, 0], [0, 1, 0], 0.045, 0.045, 5, [1, 1, 1], false, false);
  return m;
}

// ------------------------------------------------------------------------------------------------ level crossing

/** A signal mast at the roadside (frame: z along the road, x across): pole, crossbuck, two lamp housings per direction. */
export function crossingMastParts(): ModelParts {
  const m: ModelParts = {};
  const pole = part(m, "boomWhite");
  const dark = part(m, "dark");
  pole.tube([0, 0, 0], [0, 3.8, 0], 0.1, 0.085, 8, [1, 1, 1], false, true);
  // crossbuck: two bars crossing at 45 degrees, facing both ways
  for (const a of [Math.PI / 4, -Math.PI / 4]) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    const hl = 0.62;
    const ht = 0.07;
    const prof: [number, number][] = [
      [-hl * c + ht * s, 3.45 - hl * s - ht * c],
      [hl * c + ht * s, 3.45 + hl * s - ht * c],
      [hl * c - ht * s, 3.45 + hl * s + ht * c],
      [-hl * c - ht * s, 3.45 - hl * s + ht * c],
    ];
    // counter-clockwise in (x, y)
    pole.prism(prof, -0.03, 0.03, [1, 1, 1]);
  }
  // crossbar carrying the lamps (x +- 0.4), housings in front and behind
  cuboid(dark, 0, 2.75, 0, 0.62, 0.05, 0.05);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      cuboid(dark, sx * 0.4, 2.75, sz * 0.12, 0.24, 0.24, 0.07);
    }
  }
  return m;
}

/** The two lamp discs of one wig-wag side (`side` -1 or +1 across), both directions, as one soup. */
export function crossingLampParts(side: -1 | 1): Soup {
  const s = new Soup();
  for (const sz of [-1, 1]) {
    s.tube([side * 0.4, 2.75, sz * 0.2], [side * 0.4, 2.75, sz * 0.2 + sz * 0.02], 0.16, 0.16, 10, [1, 1, 1], false, true);
  }
  return s;
}

/** The boom arm along +z from the hinge (origin), `len` metres: red / white stripes; counterweight behind the hinge. */
export function boomParts(len: number): ModelParts {
  const m: ModelParts = {};
  const red = part(m, "boomRed");
  const white = part(m, "boomWhite");
  const n = Math.max(2, Math.round(len / 0.9));
  for (let i = 0; i < n; i++) {
    const z0 = (i * len) / n;
    const z1 = ((i + 1) * len) / n;
    cuboid(i % 2 ? white : red, 0, 0, (z0 + z1) / 2, 0.05, 0.06, (z1 - z0) / 2);
  }
  cuboid(red, 0, 0, -0.45, 0.14, 0.14, 0.35);
  return m;
}

// ------------------------------------------------------------------------------------------------ rockfall

export interface RawMesh {
  pos: number[];
  nor: number[];
  uv: number[];
  idx: number[];
}

/**
 * An irregular boulder (unit-ish radius): a twice-subdivided icosahedron with its vertices pushed and pulled by seeded noise and
 * squashed per axis, flat shaded (a vertex per corner). Same `seed` = same rock.
 */
export function boulderMesh(seed: number): RawMesh {
  const t = (1 + Math.sqrt(5)) / 2;
  const base: V3[] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  const faces: [number, number, number][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const norm = (v: V3): V3 => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  let tris: [V3, V3, V3][] = faces.map((f) => [norm(base[f[0]!]!), norm(base[f[1]!]!), norm(base[f[2]!]!)]);
  for (let level = 0; level < 2; level++) {
    const next: [V3, V3, V3][] = [];
    for (const [a, b, c] of tris) {
      const ab = norm([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
      const bc = norm([(b[0] + c[0]) / 2, (b[1] + c[1]) / 2, (b[2] + c[2]) / 2]);
      const ca = norm([(c[0] + a[0]) / 2, (c[1] + a[1]) / 2, (c[2] + a[2]) / 2]);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    tris = next;
  }
  const rng = makeRng(seed * 7919 + 13);
  // a few random lobes (direction, strength) and a per-axis squash make the silhouette irregular
  const lobes: { d: V3; w: number }[] = [];
  for (let i = 0; i < 6; i++) lobes.push({ d: norm([rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1]), w: 0.14 + rng() * 0.22 });
  const sq: V3 = [0.85 + rng() * 0.3, 0.7 + rng() * 0.25, 0.85 + rng() * 0.3];
  const bump = (v: V3): V3 => {
    let r = 1;
    for (const l of lobes) {
      const d = v[0] * l.d[0] + v[1] * l.d[1] + v[2] * l.d[2];
      r += l.w * Math.max(0, d) ** 3 - 0.06;
      r -= l.w * 0.5 * Math.max(0, -d) ** 3;
    }
    const jitter = 1 + 0.06 * Math.sin(v[0] * 9.1 + seed) * Math.sin(v[1] * 7.3 + seed * 2) * Math.sin(v[2] * 8.7 + seed * 3);
    return [v[0] * r * jitter * sq[0], v[1] * r * jitter * sq[1], v[2] * r * jitter * sq[2]];
  };
  const out: RawMesh = { pos: [], nor: [], uv: [], idx: [] };
  for (const tri of tris) {
    const p = tri.map(bump) as [V3, V3, V3];
    const ux = p[1][0] - p[0][0];
    const uy = p[1][1] - p[0][1];
    const uz = p[1][2] - p[0][2];
    const vx = p[2][0] - p[0][0];
    const vy = p[2][1] - p[0][1];
    const vz = p[2][2] - p[0][2];
    let n: V3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    n = norm(n);
    // outward: the face centre points away from the origin
    const cx = p[0][0] + p[1][0] + p[2][0];
    const cy = p[0][1] + p[1][1] + p[2][1];
    const cz = p[0][2] + p[1][2] + p[2][2];
    const flip = n[0] * cx + n[1] * cy + n[2] * cz < 0;
    if (flip) n = [-n[0], -n[1], -n[2]];
    const base0 = out.pos.length / 3;
    for (let i = 0; i < 3; i++) {
      const v = p[i]!;
      out.pos.push(v[0], v[1], v[2]);
      out.nor.push(n[0], n[1], n[2]);
      const d = norm(tri[i]!);
      out.uv.push(Math.atan2(d[2], d[0]) / (Math.PI * 2) + 0.5, Math.asin(Math.max(-1, Math.min(1, d[1]))) / Math.PI + 0.5);
    }
    // Babylon's front face: (p1 - p2) x (p3 - p2) along the normal
    const a = p[0];
    const b = p[1];
    const c = p[2];
    const gx = (a[1] - b[1]) * (c[2] - b[2]) - (a[2] - b[2]) * (c[1] - b[1]);
    const gy = (a[2] - b[2]) * (c[0] - b[0]) - (a[0] - b[0]) * (c[2] - b[2]);
    const gz = (a[0] - b[0]) * (c[1] - b[1]) - (a[1] - b[1]) * (c[0] - b[0]);
    if (gx * n[0] + gy * n[1] + gz * n[2] >= 0) out.idx.push(base0, base0 + 1, base0 + 2);
    else out.idx.push(base0, base0 + 2, base0 + 1);
  }
  return out;
}

/** The landing reticle: a flat ring with four ticks, lying in the xz plane (normal +y), unit outer radius. */
export function reticleParts(): Soup {
  const s = new Soup();
  const n = 28;
  const ro = 1;
  const ri = 0.84;
  const up: V3 = [0, 1, 0];
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    s.quad(
      [Math.cos(a0) * ri, 0, Math.sin(a0) * ri],
      [Math.cos(a0) * ro, 0, Math.sin(a0) * ro],
      [Math.cos(a1) * ro, 0, Math.sin(a1) * ro],
      [Math.cos(a1) * ri, 0, Math.sin(a1) * ri],
      up,
    );
  }
  for (let q = 0; q < 4; q++) {
    const a = (q * Math.PI) / 2;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    // a tick pointing inward from the ring
    const p = (r: number, w: number): V3 => [c * r - sn * w, 0, sn * r + c * w];
    s.quad(p(0.3, -0.04), p(0.3, 0.04), p(0.7, 0.04), p(0.7, -0.04), up);
  }
  return s;
}
