// CityGeometry: pure geometry for the city renderer (no Babylon objects, no DOM): a flat-shaded triangle soup builder,
// the building shells, the prop / blockade templates and the "building id" raster the facade shader reads.
// Heading convention (src/track/City.ts): heading a points along V = (sin a, cos a), its right is U = (cos a, -sin a);
// local +Z of a template is the heading direction.
import type { CityBuilding, CityFountain } from "../track/City";
import { FOUNTAIN_RIM_HEIGHT, LAMP_HEIGHT, LAMP_REACH } from "../track/City";
import { makeRng } from "./MeshData";

export type V3 = [number, number, number];

/** Flat-shaded triangle soup with optional per-vertex colours. Winding is derived from the wanted face normal. */
export class Soup {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  idx: number[] = [];

  get triangles(): number {
    return this.idx.length / 3;
  }

  /** Quad a-b-c-d (a loop) facing `n`. */
  quad(a: V3, b: V3, c: V3, d: V3, n: V3, color: V3 = [1, 1, 1]): void {
    const base = this.pos.length / 3;
    for (const p of [a, b, c, d]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(color[0], color[1], color[2], 1);
    }
    // Babylon's front face normal is (p1 - p2) x (p3 - p2) for the triangle (p1, p2, p3)
    const ux = a[0] - b[0];
    const uy = a[1] - b[1];
    const uz = a[2] - b[2];
    const wx = c[0] - b[0];
    const wy = c[1] - b[1];
    const wz = c[2] - b[2];
    const gx = uy * wz - uz * wy;
    const gy = uz * wx - ux * wz;
    const gz = ux * wy - uy * wx;
    if (gx * n[0] + gy * n[1] + gz * n[2] >= 0) this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }

  /** A convex polygon (loop order) facing `n`, as a fan. */
  poly(points: V3[], n: V3, color: V3 = [1, 1, 1]): void {
    const base = this.pos.length / 3;
    for (const p of points) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(color[0], color[1], color[2], 1);
    }
    const p0 = points[0]!;
    const p1 = points[1]!;
    const p2 = points[2]!;
    const gx = (p0[1] - p1[1]) * (p2[2] - p1[2]) - (p0[2] - p1[2]) * (p2[1] - p1[1]);
    const gy = (p0[2] - p1[2]) * (p2[0] - p1[0]) - (p0[0] - p1[0]) * (p2[2] - p1[2]);
    const gz = (p0[0] - p1[0]) * (p2[1] - p1[1]) - (p0[1] - p1[1]) * (p2[0] - p1[0]);
    const flip = gx * n[0] + gy * n[1] + gz * n[2] < 0;
    for (let i = 1; i < points.length - 1; i++) {
      if (flip) this.idx.push(base, base + i + 1, base + i);
      else this.idx.push(base, base + i, base + i + 1);
    }
  }

  /** Oriented box: footprint centre (cx, cz), half extents across (`hu`, along U) and along the heading (`hv`),
   *  y from `y0` to `y1`. `top` / `bottom` choose the horizontal faces. */
  box(cx: number, cz: number, y0: number, y1: number, hu: number, hv: number, heading: number, color: V3 = [1, 1, 1], top = true, bottom = false): void {
    const c = Math.cos(heading);
    const s = Math.sin(heading);
    const ux = c;
    const uz = -s;
    const vx = s;
    const vz = c;
    const corner = (su: number, sv: number, y: number): V3 => [cx + ux * hu * su + vx * hv * sv, y, cz + uz * hu * su + vz * hv * sv];
    // +V, -V, +U, -U walls
    this.quad(corner(-1, 1, y0), corner(-1, 1, y1), corner(1, 1, y1), corner(1, 1, y0), [vx, 0, vz], color);
    this.quad(corner(1, -1, y0), corner(1, -1, y1), corner(-1, -1, y1), corner(-1, -1, y0), [-vx, 0, -vz], color);
    this.quad(corner(1, 1, y0), corner(1, 1, y1), corner(1, -1, y1), corner(1, -1, y0), [ux, 0, uz], color);
    this.quad(corner(-1, -1, y0), corner(-1, -1, y1), corner(-1, 1, y1), corner(-1, 1, y0), [-ux, 0, -uz], color);
    if (top) this.quad(corner(-1, -1, y1), corner(-1, 1, y1), corner(1, 1, y1), corner(1, -1, y1), [0, 1, 0], color);
    if (bottom) this.quad(corner(-1, 1, y0), corner(-1, -1, y0), corner(1, -1, y0), corner(1, 1, y0), [0, -1, 0], color);
  }

  /** Tube between two points (radius r0 at `a`, r1 at `b`), open or capped at the ends. */
  tube(a: V3, b: V3, r0: number, r1: number, sides: number, color: V3 = [1, 1, 1], capA = false, capB = true): void {
    let ax = b[0] - a[0];
    let ay = b[1] - a[1];
    let az = b[2] - a[2];
    const len = Math.hypot(ax, ay, az) || 1;
    ax /= len;
    ay /= len;
    az /= len;
    // any vector not parallel to the axis
    const rx = Math.abs(ay) > 0.9 ? 1 : 0;
    const ry = Math.abs(ay) > 0.9 ? 0 : 1;
    let px = ay * 0 - az * ry;
    let py = az * rx - ax * 0;
    let pz = ax * ry - ay * rx;
    const pl = Math.hypot(px, py, pz) || 1;
    px /= pl;
    py /= pl;
    pz /= pl;
    const qx = ay * pz - az * py;
    const qy = az * px - ax * pz;
    const qz = ax * py - ay * px;
    const ring = (centre: V3, r: number, k: number): V3 => {
      const t = (k / sides) * Math.PI * 2;
      const cs = Math.cos(t);
      const sn = Math.sin(t);
      return [centre[0] + (px * cs + qx * sn) * r, centre[1] + (py * cs + qy * sn) * r, centre[2] + (pz * cs + qz * sn) * r];
    };
    const slope = (r0 - r1) / len;
    for (let k = 0; k < sides; k++) {
      const tm = ((k + 0.5) / sides) * Math.PI * 2;
      const cs = Math.cos(tm);
      const sn = Math.sin(tm);
      const dx = px * cs + qx * sn;
      const dy = py * cs + qy * sn;
      const dz = pz * cs + qz * sn;
      const nl = Math.hypot(1, slope);
      const n: V3 = [(dx + ax * slope) / nl, (dy + ay * slope) / nl, (dz + az * slope) / nl];
      this.quad(ring(a, r0, k), ring(b, r1, k), ring(b, r1, k + 1), ring(a, r0, k + 1), n, color);
    }
    const cap = (centre: V3, r: number, n: V3): void => {
      const pts: V3[] = [];
      for (let k = 0; k < sides; k++) pts.push(ring(centre, r, k));
      this.poly(pts, n, color);
    };
    if (capA) cap(a, r0, [-ax, -ay, -az]);
    if (capB) cap(b, r1, [ax, ay, az]);
  }

  /** Prism: a convex profile in the local (x, y) plane extruded along z from z0 to z1. */
  /** `caps`: index groups of convex parts for the end faces (default: the whole profile, which must be convex). */
  prism(profile: readonly [number, number][], z0: number, z1: number, color: V3 | ((i: number, zAlong: number) => V3), caps?: number[][]): void {
    const n = profile.length;
    const col = (i: number, t: number): V3 => (typeof color === "function" ? color(i, t) : color);
    for (let i = 0; i < n; i++) {
      const p = profile[i]!;
      const q = profile[(i + 1) % n]!;
      const ex = q[0] - p[0];
      const ey = q[1] - p[1];
      const l = Math.hypot(ex, ey) || 1;
      // profile is counter-clockwise (x right, y up): the outward normal is (ey, -ex)
      const nrm: V3 = [ey / l, -ex / l, 0];
      const parts = typeof color === "function" ? 4 : 1;
      for (let k = 0; k < parts; k++) {
        const za = z0 + ((z1 - z0) * k) / parts;
        const zb = z0 + ((z1 - z0) * (k + 1)) / parts;
        this.quad([p[0], p[1], za], [q[0], q[1], za], [q[0], q[1], zb], [p[0], p[1], zb], nrm, col(i, (k + 0.5) / parts));
      }
    }
    const c0 = typeof color === "function" ? color(0, 0) : color;
    for (const part of caps ?? [profile.map((_, i) => i)]) {
      this.poly(part.map((i): V3 => [profile[i]![0], profile[i]![1], z0]), [0, 0, -1], c0);
      this.poly(part.map((i): V3 => [profile[i]![0], profile[i]![1], z1]), [0, 0, 1], c0);
    }
  }

  /** Appends `other` (a template) rotated about Y by `yaw`, scaled and moved. */
  append(other: Soup, x: number, y: number, z: number, yaw = 0, sx = 1, sy = 1, sz = 1): void {
    const base = this.pos.length / 3;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    for (let i = 0; i < other.pos.length; i += 3) {
      const px = other.pos[i]! * sx;
      const py = other.pos[i + 1]! * sy;
      const pz = other.pos[i + 2]! * sz;
      this.pos.push(x + px * c + pz * s, y + py, z - px * s + pz * c);
      const nx = other.nor[i]!;
      const nz = other.nor[i + 2]!;
      this.nor.push(nx * c + nz * s, other.nor[i + 1]!, -nx * s + nz * c);
    }
    for (const v of other.col) this.col.push(v);
    for (const i of other.idx) this.idx.push(base + i);
  }
}

// ------------------------------------------------------------------------------------------------ buildings

const WALL_SKIRT = 0.6; // walls reach this far below the base height (slopes, rounding)

type Style = CityBuilding["style"];
const STYLE_INDEX: Record<Style, number> = { towers: 0, midrise: 1, warehouse: 2, oldtown: 3 };

/** Brick facade (old town, warehouses) or plaster / concrete facade (towers, mid-rise). */
export function facadeOf(style: Style): "brick" | "plaster" {
  return style === "oldtown" || style === "warehouse" ? "brick" : "plaster";
}

/**
 * One building into `soup`: walls + roof (+ podium / setbacks for towers, a cornice, a parapet lip and rooftop boxes).
 * No UVs and no colours: the facade shader derives everything from the world position, the face normal and the
 * building id raster. `lod` < 1 drops the small rooftop details (low graphics).
 */
export function buildBuilding(soup: Soup, b: CityBuilding, detail = true): void {
  const rnd = makeRng(b.seed ^ 0x5bd1e995);
  const y0 = b.y - WALL_SKIRT;
  const top = b.y + b.height;
  const white: V3 = [1, 1, 1];
  const hw = b.halfWidth;
  const hd = b.halfDepth;
  const c = Math.cos(b.heading);
  const s = Math.sin(b.heading);
  const at = (u: number, v: number): [number, number] => [b.x + c * u + s * v, b.z - s * u + c * v];

  if (b.style === "towers" && b.height > 28 && Math.min(hw, hd) > 8) {
    // podium + one or two setback tiers
    const podium = Math.min(b.height * 0.25, 7 + rnd() * 5);
    soup.box(b.x, b.z, y0, b.y + podium, hw, hd, b.heading, white);
    const inset1 = 1.5 + rnd() * 2.5;
    const split = b.height * (0.62 + rnd() * 0.2);
    const tiers = b.height > 55 && rnd() < 0.7;
    const [t1x, t1z] = at(0, 0);
    soup.box(t1x, t1z, b.y + podium - 0.2, tiers ? b.y + split : top, hw - inset1, hd - inset1, b.heading, white);
    if (tiers) {
      const inset2 = inset1 + 2 + rnd() * 3;
      const ox = (rnd() - 0.5) * 2;
      const [t2x, t2z] = at(ox, 0);
      soup.box(t2x, t2z, b.y + split - 0.2, top, Math.max(2.5, hw - inset2), Math.max(2.5, hd - inset2), b.heading, white);
    }
  } else {
    soup.box(b.x, b.z, y0, top, hw, hd, b.heading, white);
  }

  // roof furniture: parapet lip + cornice
  if (b.style === "oldtown" || b.style === "midrise") soup.box(b.x, b.z, top - 0.45, top - 0.05, hw + 0.25, hd + 0.25, b.heading, white);
  // the lip follows the roof of the highest tier, which for towers is inset: skip it there
  const plain = !(b.style === "towers" && b.height > 28 && Math.min(hw, hd) > 8);
  if (plain) {
    const t = 0.35;
    const lip = 0.6;
    soup.box(...at(0, hd - t / 2), top, top + lip, hw, t / 2, b.heading, white);
    soup.box(...at(0, -hd + t / 2), top, top + lip, hw, t / 2, b.heading, white);
    soup.box(...at(hw - t / 2, 0), top, top + lip, t / 2, hd - t, b.heading, white);
    soup.box(...at(-hw + t / 2, 0), top, top + lip, t / 2, hd - t, b.heading, white);
  }
  if (!detail) return;
  // rooftop boxes: AC units, a stair house
  const rx = Math.max(1, hw - 3);
  const rz = Math.max(1, hd - 3);
  const n = 1 + Math.floor(rnd() * 3);
  for (let i = 0; i < n && plain; i++) {
    const u = (rnd() * 2 - 1) * rx * 0.8;
    const v = (rnd() * 2 - 1) * rz * 0.8;
    const big = i === 0 && b.height > 12 && rnd() < 0.7;
    const w = big ? 1.6 + rnd() * 1.2 : 0.7 + rnd() * 0.7;
    const d = big ? 1.6 + rnd() * 1.2 : 0.7 + rnd() * 0.9;
    const h = big ? 2.4 + rnd() * 0.6 : 0.8 + rnd() * 0.7;
    soup.box(...at(u, v), top, top + h, w, d, b.heading, white);
  }
  if (!plain) {
    // tower crown: a mechanical box on the top tier
    const u = (rnd() * 2 - 1) * 2;
    soup.box(...at(u, 0), top, top + 3 + rnd() * 2, 2 + rnd() * 1.5, 2 + rnd() * 1.5, b.heading, white);
  }
}

/** Per-building id raster for the facade shader: RGBA8, `texel` metres per pixel over the buildings' extent.
 *  R: seed byte. G: style * 64 + 32. B: (base height + 16) * 2. A: ceil(roof height), 0 = no building. */
export interface BuildingIdRaster {
  data: Uint8Array;
  width: number;
  height: number;
  originX: number;
  originZ: number;
  texel: number;
}

export function buildingIdRaster(buildings: readonly CityBuilding[], maxSize = 2048): BuildingIdRaster | null {
  if (buildings.length === 0) return null;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const b of buildings) {
    const r = Math.hypot(b.halfWidth, b.halfDepth) + 1;
    minX = Math.min(minX, b.x - r);
    maxX = Math.max(maxX, b.x + r);
    minZ = Math.min(minZ, b.z - r);
    maxZ = Math.max(maxZ, b.z + r);
  }
  const texel = Math.max(1, Math.max(maxX - minX, maxZ - minZ) / maxSize);
  const width = Math.max(1, Math.ceil((maxX - minX) / texel));
  const height = Math.max(1, Math.ceil((maxZ - minZ) / texel));
  const data = new Uint8Array(width * height * 4);
  for (const b of buildings) {
    const c = Math.cos(b.heading);
    const s = Math.sin(b.heading);
    const r = Math.hypot(b.halfWidth, b.halfDepth);
    const ix0 = Math.max(0, Math.floor((b.x - r - minX) / texel));
    const ix1 = Math.min(width - 1, Math.ceil((b.x + r - minX) / texel));
    const iz0 = Math.max(0, Math.floor((b.z - r - minZ) / texel));
    const iz1 = Math.min(height - 1, Math.ceil((b.z + r - minZ) / texel));
    const seed = (b.seed ^ (b.seed >>> 8) ^ (b.seed >>> 16) ^ (b.seed >>> 24)) & 255;
    const baseByte = Math.max(0, Math.min(255, Math.round((b.y + 16) * 2)));
    const topByte = Math.max(1, Math.min(255, Math.ceil(b.height)));
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const dx = minX + (ix + 0.5) * texel - b.x;
        const dz = minZ + (iz + 0.5) * texel - b.z;
        const u = dx * c - dz * s;
        const v = dx * s + dz * c;
        if (Math.abs(u) > b.halfWidth || Math.abs(v) > b.halfDepth) continue;
        const o = (iz * width + ix) * 4;
        data[o] = seed;
        data[o + 1] = STYLE_INDEX[b.style] * 64 + 32;
        data[o + 2] = baseByte;
        data[o + 3] = topByte;
      }
    }
  }
  return { data, width, height, originX: minX, originZ: minZ, texel };
}

// ------------------------------------------------------------------------------------------------ props

const STEEL: V3 = [0.2, 0.22, 0.23];
const DARK: V3 = [0.09, 0.09, 0.1];
const CONCRETE: V3 = [0.62, 0.62, 0.6];

/** Streetlight without the lens: base plinth, tapered pole, curved arm, lamp housing. The head is at
 *  (0, LAMP_HEIGHT, LAMP_REACH) in local space. */
export function lampTemplate(): Soup {
  const s = new Soup();
  s.tube([0, 0, 0], [0, 0.45, 0], 0.17, 0.17, 6, STEEL, false, true);
  s.tube([0, 0.4, 0], [0, LAMP_HEIGHT - 0.2, 0], 0.1, 0.065, 6, STEEL, false, false);
  s.tube([0, LAMP_HEIGHT - 0.2, 0], [0, LAMP_HEIGHT + 0.12, LAMP_REACH * 0.35], 0.065, 0.05, 5, STEEL, false, false);
  s.tube([0, LAMP_HEIGHT + 0.12, LAMP_REACH * 0.35], [0, LAMP_HEIGHT + 0.06, LAMP_REACH - 0.2], 0.05, 0.045, 5, STEEL, false, true);
  s.box(0, LAMP_REACH, LAMP_HEIGHT - 0.02, LAMP_HEIGHT + 0.14, 0.16, 0.42, 0, [0.3, 0.31, 0.32]);
  return s;
}

/** The lamp's emissive lens: a flat plate under the housing. */
export function lampLensTemplate(): Soup {
  const s = new Soup();
  s.box(0, LAMP_REACH, LAMP_HEIGHT - 0.06, LAMP_HEIGHT - 0.015, 0.13, 0.36, 0, [1, 1, 1], true, true);
  return s;
}

export function trafficLightTemplate(): Soup {
  const s = new Soup();
  s.tube([0, 0, 0], [0, 0.35, 0], 0.16, 0.16, 6, STEEL, false, true);
  s.tube([0, 0.3, 0], [0, 5.7, 0], 0.1, 0.075, 6, STEEL, false, false);
  s.tube([0, 5.6, 0], [0, 5.62, 4.2], 0.06, 0.05, 5, STEEL, false, true);
  // hanging signal head on the arm and one on the pole, lit on both faces (traffic comes from both ways)
  for (const z of [3.5, 0.45]) {
    s.box(0, z, 4.55, 5.75, 0.17, 0.15, 0, DARK);
    for (const x of [-0.17, 0.17]) {
      s.box(x, z, 5.5, 5.64, 0.02, 0.11, 0, [0.95, 0.12, 0.08]); // red
      s.box(x, z, 5.17, 5.31, 0.02, 0.11, 0, [0.95, 0.65, 0.05]); // amber
      s.box(x, z, 4.84, 4.98, 0.02, 0.11, 0, [0.1, 0.8, 0.3]); // green
    }
  }
  return s;
}

export function bollardTemplate(): Soup {
  const s = new Soup();
  s.tube([0, 0, 0], [0, 0.95, 0], 0.09, 0.09, 8, [0.14, 0.14, 0.16], false, true);
  s.tube([0, 0.7, 0], [0, 0.82, 0], 0.095, 0.095, 8, [0.9, 0.78, 0.15], false, false);
  return s;
}

export function benchTemplate(): Soup {
  const s = new Soup();
  const wood: V3 = [0.38, 0.26, 0.16];
  s.box(0, 0, 0.44, 0.5, 0.85, 0.22, 0, wood);
  s.box(0, -0.2, 0.62, 0.9, 0.85, 0.025, 0, wood);
  for (const x of [-0.7, 0.7]) {
    s.box(x, 0, 0, 0.44, 0.04, 0.2, 0, STEEL);
    s.box(x, -0.2, 0.44, 0.9, 0.04, 0.025, 0, STEEL);
  }
  return s;
}

export function treeGrateTemplate(): Soup {
  const s = new Soup();
  s.box(0, 0, 0, 0.05, 0.62, 0.62, 0, [0.12, 0.12, 0.13]);
  s.box(0, 0, 0.05, 0.1, 0.66, 0.66, 0, [0.5, 0.5, 0.48], false);
  return s;
}

// ------------------------------------------------------------------------------------------------ blockades

/** Concrete jersey barrier, `length` m along local z (centred). `striped`: a red / white reflective band on top. */
export function jerseyTemplate(length: number, striped: boolean): Soup {
  const s = new Soup();
  const profile: [number, number][] = [
    [-0.31, 0],
    [0.31, 0],
    [0.31, 0.2],
    [0.12, 0.55],
    [0.12, 0.8],
    [-0.12, 0.8],
    [-0.12, 0.55],
    [-0.31, 0.2],
  ];
  const hl = length / 2 - 0.02;
  s.prism(profile, -hl, hl, (i, t) => {
    if (striped && i >= 3 && i <= 6) return Math.floor(t * 4) % 2 === 0 ? [0.8, 0.1, 0.07] : [0.88, 0.88, 0.86];
    return CONCRETE;
  }, [
    [0, 1, 2, 3, 6, 7],
    [3, 4, 5, 6],
  ]);
  return s;
}

/** Construction fence panel: posts, rails, wire mesh bars, a striped banner and two feet. `length` m along z. */
export function fenceTemplate(length: number): Soup {
  const s = new Soup();
  const metal: V3 = [0.6, 0.62, 0.65];
  const hl = length / 2;
  for (const z of [-hl + 0.04, hl - 0.04]) {
    s.box(0, z, 0, 2.0, 0.025, 0.025, 0, metal);
    s.box(0, z, 0, 0.07, 0.3, 0.1, 0, [0.15, 0.15, 0.16]); // foot
  }
  s.box(0, 0, 1.94, 1.98, 0.02, hl - 0.04, 0, metal);
  s.box(0, 0, 0.12, 0.16, 0.02, hl - 0.04, 0, metal);
  for (let i = 0; i < 6; i++) s.box(0, 0, 0.4 + i * 0.28, 0.41 + i * 0.28, 0.008, hl - 0.06, 0, [0.5, 0.52, 0.55]);
  // banner: diagonal-ish stripes as alternating panels, orange and white
  const stripes = Math.max(4, Math.round(length / 0.3));
  const bw = (length - 0.1) / stripes;
  for (let i = 0; i < stripes; i++) {
    const z = -hl + 0.05 + bw * (i + 0.5);
    s.box(0.012, z, 1.05, 1.9, 0.004, bw / 2, 0, i % 2 === 0 ? [0.92, 0.42, 0.06] : [0.9, 0.9, 0.88]);
  }
  return s;
}

export function railingTemplate(length: number): Soup {
  const s = new Soup();
  const hl = length / 2;
  for (const z of [-hl + 0.04, hl - 0.04]) s.box(0, z, 0, 1.0, 0.03, 0.03, 0, STEEL);
  s.box(0, 0, 0.93, 0.98, 0.025, hl, 0, STEEL);
  s.box(0, 0, 0.5, 0.54, 0.02, hl, 0, STEEL);
  return s;
}

export const TRUCK_LENGTH = 7.6;
export const TRUCK_VARIANTS = 3;

/** A parked box truck, long axis along z (cab at +z), original design and colours. */
export function truckTemplate(variant: number): Soup {
  const s = new Soup();
  const cargo: V3[] = [
    [0.86, 0.86, 0.82],
    [0.78, 0.8, 0.84],
    [0.5, 0.58, 0.66],
  ];
  const cab: V3[] = [
    [0.7, 0.12, 0.1],
    [0.14, 0.3, 0.55],
    [0.88, 0.72, 0.1],
  ];
  const cg = cargo[variant % 3]!;
  const cc = cab[variant % 3]!;
  s.box(0, -0.7, 0.95, 3.7, 1.25, 3.0, 0, cg); // cargo box
  s.box(0, 3.35, 0.7, 2.6, 1.15, 1.0, 0, cc); // cab
  s.box(0, 3.35, 2.6, 2.75, 1.1, 0.95, 0, [0.9, 0.9, 0.9]); // roof deflector lip
  // windscreen and side windows
  s.quad([-0.95, 1.65, 4.37], [-0.95, 2.45, 4.37], [0.95, 2.45, 4.37], [0.95, 1.65, 4.37], [0, 0, 1], [0.05, 0.07, 0.1]);
  for (const x of [-1.16, 1.16]) {
    const nx = Math.sign(x);
    s.quad([x, 1.65, 2.9], [x, 2.45, 2.9], [x, 2.45, 3.9], [x, 1.65, 3.9], [nx, 0, 0], [0.05, 0.07, 0.1]);
  }
  s.box(0, 0.6, 0.45, 0.95, 0.9, 5.6, 0, DARK); // chassis
  s.box(0, 4.4, 0.5, 0.95, 1.2, 0.08, 0, [0.15, 0.15, 0.16]); // front bumper
  // wheels (axis along x)
  for (const z of [3.3, -1.6, -3.0]) {
    for (const x of [-1.0, 1.0]) {
      const o = Math.sign(x) * 0.28;
      s.tube([x - o, 0.5, z], [x + o, 0.5, z], 0.5, 0.5, 10, [0.06, 0.06, 0.07], true, true);
    }
  }
  return s;
}

// ------------------------------------------------------------------------------------------------ placement helpers

/** Yaw (about Y, 0 = +Z) of the direction (dx, dz). */
export const yawOf = (dx: number, dz: number): number => Math.atan2(dx, dz);

/** Writes a thin-instance matrix (scale, then yaw about Y, then translation) at `o`. */
/**
 * A plaza fountain (world space, our own design): a round stone basin (a low plinth step, the rim wall of
 * FOUNTAIN_RIM_HEIGHT with a coping slab overhanging both faces, the basin floor) and a two-tier centre: a column
 * carrying a wide shallow bowl, a slimmer stem with a small upper bowl and a finial. `water`: the basin and both bowls'
 * water surfaces (flat discs).
 */
export function fountainGeometry(f: CityFountain): { stone: Soup; water: Soup } {
  const stone = new Soup();
  const water = new Soup();
  const N = 36;
  const R = f.radius;
  const y = f.y;
  const H = FOUNTAIN_RIM_HEIGHT;
  const WALL = 0.45;
  const at = (r: number, k: number, h: number): V3 => {
    const t = (k / N) * Math.PI * 2;
    return [f.x + Math.cos(t) * r, y + h, f.z + Math.sin(t) * r];
  };
  const radial = (k: number, sgn: number): V3 => {
    const t = ((k + 0.5) / N) * Math.PI * 2;
    return [Math.cos(t) * sgn, 0, Math.sin(t) * sgn];
  };
  const UP: V3 = [0, 1, 0];
  const pale: V3 = [1.18, 1.14, 1.06];
  const dark: V3 = [0.95, 0.92, 0.86];
  /** A ring band between radii r0 < r1 at height h (facing up), or a wall at radius r from h0 to h1 facing out/in. */
  const ring = (r0: number, r1: number, h: number, c: V3): void => {
    for (let k = 0; k < N; k++) stone.quad(at(r0, k, h), at(r0, k + 1, h), at(r1, k + 1, h), at(r1, k, h), UP, c);
  };
  const wall = (r: number, h0: number, h1: number, sgn: number, c: V3): void => {
    for (let k = 0; k < N; k++) stone.quad(at(r, k, h0), at(r, k + 1, h0), at(r, k + 1, h1), at(r, k, h1), radial(k, sgn), c);
  };
  // plinth step round the basin
  wall(R + 0.6, -0.05, 0.15, 1, dark);
  ring(R, R + 0.6, 0.15, dark);
  // rim wall and coping (overhanging 8 cm on both sides, 12 cm thick)
  wall(R, 0.15, H - 0.12, 1, dark);
  wall(R - WALL, 0.2, H - 0.12, -1, dark);
  wall(R + 0.08, H - 0.12, H, 1, pale);
  wall(R - WALL - 0.08, H - 0.12, H, -1, pale);
  ring(R - WALL - 0.08, R + 0.08, H, pale);
  ring(R - WALL - 0.08, R - WALL, H - 0.12, pale);
  ring(R, R + 0.08, H - 0.12, pale);
  // basin floor (under the water) and the water
  const disc = (s: Soup, r: number, h: number, c: V3): void => {
    const pts: V3[] = [];
    for (let k = 0; k < N; k++) pts.push(at(r, k, h));
    s.poly(pts, UP, c);
  };
  disc(stone, R - WALL, 0.2, [0.6, 0.62, 0.6]);
  disc(water, R - WALL, H - 0.22, [1, 1, 1]);
  // the centre: column, lower bowl (a flared cone with a lip), stem, upper bowl, finial
  const c = (h: number): V3 => [f.x, y + h, f.z];
  stone.tube(c(0.2), c(1.45), 0.75, 0.55, 16, dark, false, false); // column
  stone.tube(c(1.45), c(1.75), 0.6, 0.85, 16, pale, false, false); // capital
  stone.tube(c(1.75), c(2.1), 0.85, 2.2, 20, dark, false, false); // lower bowl underside
  stone.tube(c(2.1), c(2.25), 2.2, 2.2, 20, pale, false, false); // its lip
  ring(1.95, 2.2, 2.25, pale);
  wall(1.95, 2.05, 2.25, -1, pale);
  disc(water, 1.95, 2.17, [1, 1, 1]);
  stone.tube(c(2.17), c(3.2), 0.32, 0.24, 12, dark, false, false); // stem
  stone.tube(c(3.2), c(3.45), 0.3, 1.05, 16, dark, false, false); // upper bowl underside
  stone.tube(c(3.45), c(3.55), 1.05, 1.05, 16, pale, false, false);
  ring(0.9, 1.05, 3.55, pale);
  wall(0.9, 3.42, 3.55, -1, pale);
  disc(water, 0.9, 3.5, [1, 1, 1]);
  stone.tube(c(3.5), c(3.95), 0.2, 0.12, 10, pale, false, true); // finial
  stone.tube(c(3.95), c(4.2), 0.16, 0.02, 10, pale, false, true);
  return { stone, water };
}

export function writeInstance(arr: Float32Array, o: number, x: number, y: number, z: number, yaw: number, sx = 1, sy = 1, sz = 1): void {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  arr[o] = sx * c;
  arr[o + 1] = 0;
  arr[o + 2] = -sx * s;
  arr[o + 3] = 0;
  arr[o + 4] = 0;
  arr[o + 5] = sy;
  arr[o + 6] = 0;
  arr[o + 7] = 0;
  arr[o + 8] = sz * s;
  arr[o + 9] = 0;
  arr[o + 10] = sz * c;
  arr[o + 11] = 0;
  arr[o + 12] = x;
  arr[o + 13] = y;
  arr[o + 14] = z;
  arr[o + 15] = 1;
}
