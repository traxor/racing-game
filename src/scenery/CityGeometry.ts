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

  /** Quad a-b-c-d (a loop) with a normal per vertex (smooth shading); the winding follows the mean normal. */
  quadN(a: V3, b: V3, c: V3, d: V3, na: V3, nb: V3, nc: V3, nd: V3, color: V3 = [1, 1, 1]): void {
    const base = this.pos.length / 3;
    const ps = [a, b, c, d];
    const ns = [na, nb, nc, nd];
    for (let i = 0; i < 4; i++) {
      const p = ps[i]!;
      const n = ns[i]!;
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(color[0], color[1], color[2], 1);
    }
    const mx = na[0] + nb[0] + nc[0] + nd[0];
    const my = na[1] + nb[1] + nc[1] + nd[1];
    const mz = na[2] + nb[2] + nc[2] + nd[2];
    const gx = (a[1] - b[1]) * (c[2] - b[2]) - (a[2] - b[2]) * (c[1] - b[1]);
    const gy = (a[2] - b[2]) * (c[0] - b[0]) - (a[0] - b[0]) * (c[2] - b[2]);
    const gz = (a[0] - b[0]) * (c[1] - b[1]) - (a[1] - b[1]) * (c[0] - b[0]);
    if (gx * mx + gy * my + gz * mz >= 0) this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }

  /** Triangle with a normal per vertex (the apex of a smooth cone). */
  triN(a: V3, b: V3, c: V3, na: V3, nb: V3, nc: V3, color: V3 = [1, 1, 1]): void {
    const base = this.pos.length / 3;
    const ps = [a, b, c];
    const ns = [na, nb, nc];
    for (let i = 0; i < 3; i++) {
      const p = ps[i]!;
      const n = ns[i]!;
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(color[0], color[1], color[2], 1);
    }
    const gx = (a[1] - b[1]) * (c[2] - b[2]) - (a[2] - b[2]) * (c[1] - b[1]);
    const gy = (a[2] - b[2]) * (c[0] - b[0]) - (a[0] - b[0]) * (c[2] - b[2]);
    const gz = (a[0] - b[0]) * (c[1] - b[1]) - (a[1] - b[1]) * (c[0] - b[0]);
    const flip = gx * (na[0] + nb[0] + nc[0]) + gy * (na[1] + nb[1] + nc[1]) + gz * (na[2] + nb[2] + nc[2]) < 0;
    if (flip) this.idx.push(base, base + 2, base + 1);
    else this.idx.push(base, base + 1, base + 2);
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
  box(
    cx: number,
    cz: number,
    y0: number,
    y1: number,
    hu: number,
    hv: number,
    heading: number,
    color: V3 = [1, 1, 1],
    top = true,
    bottom = false,
  ): void {
    const c = Math.cos(heading);
    const s = Math.sin(heading);
    const ux = c;
    const uz = -s;
    const vx = s;
    const vz = c;
    const corner = (su: number, sv: number, y: number): V3 => [
      cx + ux * hu * su + vx * hv * sv,
      y,
      cz + uz * hu * su + vz * hv * sv,
    ];
    // +V, -V, +U, -U walls
    this.quad(corner(-1, 1, y0), corner(-1, 1, y1), corner(1, 1, y1), corner(1, 1, y0), [vx, 0, vz], color);
    this.quad(corner(1, -1, y0), corner(1, -1, y1), corner(-1, -1, y1), corner(-1, -1, y0), [-vx, 0, -vz], color);
    this.quad(corner(1, 1, y0), corner(1, 1, y1), corner(1, -1, y1), corner(1, -1, y0), [ux, 0, uz], color);
    this.quad(corner(-1, -1, y0), corner(-1, -1, y1), corner(-1, 1, y1), corner(-1, 1, y0), [-ux, 0, -uz], color);
    if (top) this.quad(corner(-1, -1, y1), corner(-1, 1, y1), corner(1, 1, y1), corner(1, -1, y1), [0, 1, 0], color);
    if (bottom)
      this.quad(corner(-1, 1, y0), corner(-1, -1, y0), corner(1, -1, y0), corner(1, 1, y0), [0, -1, 0], color);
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
      return [
        centre[0] + (px * cs + qx * sn) * r,
        centre[1] + (py * cs + qy * sn) * r,
        centre[2] + (pz * cs + qz * sn) * r,
      ];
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
  prism(
    profile: readonly [number, number][],
    z0: number,
    z1: number,
    color: V3 | ((i: number, zAlong: number) => V3),
    caps?: number[][],
  ): void {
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
        this.quad(
          [p[0], p[1], za],
          [q[0], q[1], za],
          [q[0], q[1], zb],
          [p[0], p[1], zb],
          nrm,
          col(i, (k + 0.5) / parts),
        );
      }
    }
    const c0 = typeof color === "function" ? color(0, 0) : color;
    for (const part of caps ?? [profile.map((_, i) => i)]) {
      this.poly(
        part.map((i): V3 => [profile[i]![0], profile[i]![1], z0]),
        [0, 0, -1],
        c0,
      );
      this.poly(
        part.map((i): V3 => [profile[i]![0], profile[i]![1], z1]),
        [0, 0, 1],
        c0,
      );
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
export function facadeOf(
  style: Style,
  stockholm = false,
  seed = 0,
  newyork = false,
  london = false,
): "brick" | "plaster" {
  if (london) {
    // London palette: red / yellow stock brick for the old streets and warehouses, Portland stone (plaster) for mid-rises and towers
    if (style === "oldtown" || style === "warehouse") return "brick";
    if (style === "midrise") return ((Math.imul(seed, 2654435761) >>> 0) / 4294967296) % 1 < 0.45 ? "brick" : "plaster";
    return "plaster";
  }
  if (newyork) {
    // New York palette: tenements and cast-iron warehouses are brick, three mid-rises in five too; Midtown towers stay glass and stone
    if (style === "oldtown" || style === "warehouse") return "brick";
    if (style === "midrise") return ((Math.imul(seed, 2654435761) >>> 0) / 4294967296) % 1 < 0.6 ? "brick" : "plaster";
    return "plaster";
  }
  if (stockholm) {
    // Stockholm palette: the old town is plaster (Gamla Stan), about one mid-rise in five is red brick
    if (style === "warehouse") return "brick";
    if (style === "midrise") return ((Math.imul(seed, 2654435761) >>> 0) / 4294967296) % 1 < 0.2 ? "brick" : "plaster";
    return "plaster";
  }
  return style === "oldtown" || style === "warehouse" ? "brick" : "plaster";
}

/**
 * New York facade geometry (own RNG, geometry only: no shader change, no varyings): fire escapes and stoops on the brick
 * tenements ('oldtown'), pilasters on the cast-iron warehouses (DUMBO, 'warehouse').
 */
function buildNewYorkFacade(soup: Soup, b: CityBuilding, at: (u: number, v: number) => [number, number]): void {
  const r = makeRng(b.seed ^ 0x3c6ef372);
  const hw = b.halfWidth;
  const hd = b.halfDepth;
  const y0 = b.y;
  const iron: V3 = [0.1, 0.1, 0.11];
  const face = r() < 0.5 ? 1 : -1;
  if (b.style === "oldtown" && b.height >= 9) {
    if (b.height < 20 && r() < 0.6) {
      // brownstone stoop: three steps up to the parlour floor and a landing
      const u = (r() * 2 - 1) * Math.max(0, hw - 2.5);
      for (let i = 0; i < 4; i++)
        soup.box(
          ...at(u, face * (hd + 0.25 + (3 - i) * 0.3)),
          y0,
          y0 + 0.4 + i * 0.4,
          1.0,
          0.18,
          b.heading,
          [0.6, 0.55, 0.5],
        );
    } else if (hw > 3) {
      // fire escape: a platform and a railing per floor, a ladder run between them
      const u = (r() * 2 - 1) * Math.max(0, hw - 2);
      const floors = Math.min(5, Math.floor((b.height - 3) / 3.2));
      for (let i = 1; i <= floors; i++) {
        const y = y0 + 3.2 * i;
        soup.box(...at(u, face * (hd + 0.55)), y, y + 0.08, 1.1, 0.55, b.heading, iron);
        soup.box(...at(u, face * (hd + 1.08)), y + 0.08, y + 0.95, 1.1, 0.03, b.heading, iron, false);
        if (i < floors)
          soup.box(...at(u + 0.8, face * (hd + 0.55)), y + 0.08, y + 3.2, 0.06, 0.5, b.heading, iron, false);
      }
    }
  } else if (b.style === "warehouse" && hw > 4) {
    // cast-iron pilasters between the window bays on both long faces
    for (const f of [1, -1])
      for (let u = -hw + 2; u < hw - 1; u += 5)
        soup.box(...at(u, f * (hd + 0.12)), y0, y0 + b.height - 0.4, 0.2, 0.14, b.heading, [0.55, 0.55, 0.55], false);
  }
}

/** Wooden rooftop water tank on a steel frame (New York palette). Its own RNG: other palettes' output is untouched. */
function buildWaterTower(
  soup: Soup,
  b: CityBuilding,
  top: number,
  rx: number,
  rz: number,
  at: (u: number, v: number) => [number, number],
): void {
  const r = makeRng(b.seed ^ 0x7a3b19);
  if (r() > 0.55) return;
  const u = (r() * 2 - 1) * rx * 0.6;
  const v = (r() * 2 - 1) * rz * 0.6;
  const wood: V3 = [0.42, 0.28, 0.18];
  const steel: V3 = [0.2, 0.2, 0.22];
  for (const [lu, lv] of [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ] as const)
    soup.box(...at(u + lu * 1.1, v + lv * 1.1), top, top + 3.2, 0.12, 0.12, b.heading, steel);
  soup.box(...at(u, v), top + 3.2, top + 3.4, 1.4, 1.4, b.heading, steel);
  soup.box(...at(u, v), top + 3.4, top + 6.2, 1.25, 1.25, b.heading, wood);
  soup.box(...at(u, v), top + 6.2, top + 7.0, 0.7, 0.7, b.heading, wood);
}

/**
 * One building into `soup`: walls + roof (+ podium / setbacks for towers, a cornice, a parapet lip and rooftop boxes).
 * No UVs and no colours: the facade shader derives everything from the world position, the face normal and the
 * building id raster. `lod` < 1 drops the small rooftop details (low graphics).
 */
export function buildBuilding(soup: Soup, b: CityBuilding, detail = true, newyork = false): void {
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
      soup.box(
        t2x,
        t2z,
        b.y + split - 0.2,
        top,
        Math.max(2.5, hw - inset2),
        Math.max(2.5, hd - inset2),
        b.heading,
        white,
      );
    }
  } else {
    soup.box(b.x, b.z, y0, top, hw, hd, b.heading, white);
  }

  // roof furniture: parapet lip + cornice
  if (b.style === "oldtown" || b.style === "midrise")
    soup.box(b.x, b.z, top - 0.45, top - 0.05, hw + 0.25, hd + 0.25, b.heading, white);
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
  if (newyork && plain && b.height > 10) buildWaterTower(soup, b, top, rx, rz, at);
  if (newyork && plain) buildNewYorkFacade(soup, b, at);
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
  s.tube(
    [0, LAMP_HEIGHT + 0.12, LAMP_REACH * 0.35],
    [0, LAMP_HEIGHT + 0.06, LAMP_REACH - 0.2],
    0.05,
    0.045,
    5,
    STEEL,
    false,
    true,
  );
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

/** Night (WP6b): the three signal lenses of `traffic light` heads for one lit colour (0 red, 1 amber, 2 green), on both
 *  heads and both faces, a hair proud of the baked lens plates in `trafficLightTemplate` (same positions). */
export function trafficLensTemplate(which: 0 | 1 | 2): Soup {
  const s = new Soup();
  const y: [number, number][] = [
    [5.5, 5.64],
    [5.17, 5.31],
    [4.84, 4.98],
  ];
  const [y0, y1] = y[which]!;
  for (const z of [3.5, 0.45]) for (const x of [-0.17, 0.17]) s.box(x, z, y0, y1, 0.03, 0.11, 0, [1, 1, 1], false);
  return s;
}

/** Night (WP6b): the glow of a lamp head: three crossed vertical halo discs around the lens (vertex alpha = the radial
 *  falloff; additive material, colour from the material). Local space like `lampTemplate`. Discs seen edge-on vanish,
 *  so no hard silhouette shows. WP7 removed the faint cone down to the ground: against the night sky (expressway
 *  lamps) it read as a solid brown triangle under every head even at 4% vertex alpha; the baked light map already
 *  draws the pool on the ground. */
export function lampGlowTemplate(): Soup {
  const s = new Soup();
  const sides = 12;
  const cy = LAMP_HEIGHT - 0.08;
  const pushV = (x: number, y: number, z: number, a: number): void => {
    s.pos.push(x, y, z);
    s.nor.push(0, 1, 0);
    s.col.push(1, 1, 1, a);
  };
  // halo discs: centre alpha 0.4, mid ring 0.08 at r = 0.55, edge 0 at r = 1.4 (WP7: was 0.5 / 0.16 at 0.8 / 2.1, read as fog puffs)
  for (let plane = 0; plane < 3; plane++) {
    const yaw = (plane / 3) * Math.PI;
    const ux = Math.cos(yaw);
    const uz = -Math.sin(yaw);
    const base = s.pos.length / 3;
    pushV(0, cy, LAMP_REACH, 0.4);
    for (const [r, a] of [
      [0.55, 0.08],
      [1.4, 0.0],
    ] as [number, number][])
      for (let k = 0; k < sides; k++) {
        const t = (k / sides) * Math.PI * 2;
        pushV(ux * Math.cos(t) * r, cy + Math.sin(t) * r, LAMP_REACH + uz * Math.cos(t) * r, a);
      }
    for (let k = 0; k < sides; k++) {
      s.idx.push(base, base + 1 + k, base + 1 + ((k + 1) % sides));
      const a0 = base + 1 + k;
      const a1 = base + 1 + ((k + 1) % sides);
      s.idx.push(a0, a0 + sides, a1 + sides, a0, a1 + sides, a1);
    }
  }
  return s;
}

/** Night (WP6b): the mast of a tall building's aviation light (local origin on the roof) and the light itself. */
export const AVIATION_MAST = 6.5;
export function aviationMastTemplate(): Soup {
  const s = new Soup();
  s.tube([0, 0, 0], [0, AVIATION_MAST, 0], 0.09, 0.05, 5, STEEL, false, true);
  s.box(0, 0, 3.2, 3.26, 0.7, 0.03, 0, STEEL);
  return s;
}
export function aviationLightTemplate(): Soup {
  const s = new Soup();
  s.box(0, 0, AVIATION_MAST - 0.02, AVIATION_MAST + 0.34, 0.17, 0.17, 0, [1, 1, 1], true, true);
  return s;
}

/** Neon sign colours (display values, brightened by the material's emissive intensity). */
export const NEON_COLORS: V3[] = [
  [1.0, 0.12, 0.5], // pink
  [0.08, 0.85, 1.0], // cyan
  [0.55, 0.22, 1.0], // violet
  [0.18, 1.0, 0.42], // green
];

export type NeonShape = "word" | "blade" | "ring" | "arrow" | "bars";
export const NEON_SHAPES: NeonShape[] = ["word", "blade", "ring", "arrow", "bars"];

/**
 * One invented neon sign into `soup` (all lit strips, no backing): `shape` on a wall at (x, y, z) whose outward
 * normal is `n` (xz, unit). `seed` in [0, 1) varies the glyph pattern. Original shapes only: a strip of random
 * "letters" (bars, hooks, dots), a vertical blade sign, a ring with a dot, an arrow, double bars.
 */
export function neonSign(
  soup: Soup,
  shape: NeonShape,
  x: number,
  y: number,
  z: number,
  n: [number, number],
  seed: number,
): void {
  const rnd = makeRng(Math.floor(seed * 4294967295) >>> 0);
  const t: [number, number] = [-n[1], n[0]]; // tangent along the wall
  const nrm: V3 = [n[0], 0, n[1]];
  const P = (u: number, v: number, o = 0): V3 => [x + t[0] * u + n[0] * o, y + v, z + t[1] * u + n[1] * o];
  const strip = (u0: number, u1: number, v0: number, v1: number, o = 0.1): void =>
    soup.quad(P(u0, v0, o), P(u0, v1, o), P(u1, v1, o), P(u1, v0, o), nrm);
  switch (shape) {
    case "word": {
      // a row of 4-7 glyphs: tall bar, bar with a cap, a hook (L), a dot
      const count = 4 + Math.floor(rnd() * 4);
      const h = 0.7;
      let u = 0;
      const glyphs: { w: number; draw: (u0: number) => void }[] = [];
      for (let i = 0; i < count; i++) {
        const k = Math.floor(rnd() * 4);
        const w = k === 3 ? 0.18 : 0.5 + rnd() * 0.2;
        glyphs.push({
          w,
          draw: (u0) => {
            if (k === 0) strip(u0, u0 + 0.1, 0, h);
            else if (k === 1) {
              strip(u0, u0 + 0.1, 0, h);
              strip(u0, u0 + w, h - 0.1, h);
              strip(u0 + w - 0.1, u0 + w, h * 0.45, h);
            } else if (k === 2) {
              strip(u0, u0 + 0.1, 0, h);
              strip(u0, u0 + w, 0, 0.1);
              strip(u0 + w * 0.55, u0 + w * 0.55 + 0.1, 0, h * 0.5);
            } else strip(u0, u0 + 0.16, h * 0.4, h * 0.4 + 0.16);
          },
        });
        u += w + 0.22;
      }
      let u0 = -u / 2;
      for (const g of glyphs) {
        g.draw(u0);
        u0 += g.w + 0.22;
      }
      break;
    }
    case "blade": {
      // a vertical sign projecting 0.9 m from the wall: a tall frame with 3-5 cross bars, lit on both faces
      const segs = 3 + Math.floor(rnd() * 3);
      const h = 0.9 * segs;
      const far = 0.9;
      const face = (o: number, flip: boolean): void => {
        const nn: V3 = [(flip ? -1 : 1) * t[0], 0, (flip ? -1 : 1) * t[1]];
        const q = (a: number, b: number, v0: number, v1: number): void => {
          const A: V3 = [x + n[0] * (o + a * far), y + v0, z + n[1] * (o + a * far)];
          const B: V3 = [x + n[0] * (o + b * far), y + v0, z + n[1] * (o + b * far)];
          const C: V3 = [x + n[0] * (o + b * far), y + v1, z + n[1] * (o + b * far)];
          const D: V3 = [x + n[0] * (o + a * far), y + v1, z + n[1] * (o + a * far)];
          soup.quad(A, D, C, B, nn);
        };
        q(0, 1, 0, 0.08);
        q(0, 1, h - 0.08, h);
        q(0, 0.08, 0, h);
        q(0.92, 1, 0, h);
        for (let i = 1; i < segs; i++) q(0.1, 0.9, i * 0.9 - 0.04, i * 0.9 + 0.04);
      };
      face(0.06, false);
      face(0.06, true);
      break;
    }
    case "ring": {
      const sides = 16;
      const r0 = 0.62;
      const r1 = 0.78;
      const o = 0.1;
      for (let k = 0; k < sides; k++) {
        const a0 = (k / sides) * Math.PI * 2;
        const a1 = ((k + 1) / sides) * Math.PI * 2;
        soup.quad(
          P(Math.cos(a0) * r0, 0.9 + Math.sin(a0) * r0, o),
          P(Math.cos(a0) * r1, 0.9 + Math.sin(a0) * r1, o),
          P(Math.cos(a1) * r1, 0.9 + Math.sin(a1) * r1, o),
          P(Math.cos(a1) * r0, 0.9 + Math.sin(a1) * r0, o),
          nrm,
        );
      }
      strip(-0.14, 0.14, 0.76, 1.04);
      break;
    }
    case "arrow": {
      const dir = rnd() < 0.5 ? 1 : -1;
      strip(-0.9, 0.5, 0.35, 0.47);
      if (dir < 0) strip(-0.5, 0.9, 0.35, 0.47);
      soup.poly([P(0.5 * dir, 0.05, 0.1), P(0.5 * dir, 0.77, 0.1), P(1.0 * dir, 0.41, 0.1)], nrm);
      break;
    }
    case "bars": {
      const w = 1.4 + rnd() * 1.4;
      strip(-w / 2, w / 2, 0, 0.12);
      strip(-w / 2, w / 2, 0.5, 0.62);
      strip(-w / 2, -w / 2 + 0.12, 0, 0.62);
      strip(w / 2 - 0.12, w / 2, 0, 0.62);
      break;
    }
  }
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

// ------------------------------------------------------------------------------------------------ parked vehicles
// Low-polygon cars and a bus (no real make): a side silhouette swept across the body, a narrower glasshouse, window / lamp
// panels a few centimetres proud of the skin (never coplanar with it: coplanar faces flicker) and round wheels.
// Local frame: +z is the nose, +x the right side, the wheels stand on y = 0.

type ZY = readonly [number, number];
/** m a panel stands off the face it lies on. */
const PROUD = 0.03;
const TYRE: V3 = [0.035, 0.035, 0.04];
const HUB: V3 = [0.42, 0.43, 0.45];
const TRIM: V3 = [0.07, 0.07, 0.08];
const HEADLAMP: V3 = [0.93, 0.92, 0.82];
const TAILLAMP: V3 = [0.62, 0.04, 0.03];

/** A convex silhouette in the (z, y) plane swept across the car from x = -hw to +hw, flat shaded. `color`: one colour, or one
 *  per edge (edge i runs from point i to point i + 1; the sides take edge `sideOf`'s). */
function sweepX(s: Soup, profile: readonly ZY[], hw: number, color: V3 | ((edge: number) => V3), sideOf = 2): void {
  const n = profile.length;
  const col = (i: number): V3 => (typeof color === "function" ? color(i) : color);
  let cz = 0;
  let cy = 0;
  for (const [z, y] of profile) {
    cz += z / n;
    cy += y / n;
  }
  for (let i = 0; i < n; i++) {
    const [za, ya] = profile[i]!;
    const [zb, yb] = profile[(i + 1) % n]!;
    let nz = yb - ya;
    let ny = za - zb;
    if (((za + zb) / 2 - cz) * nz + ((ya + yb) / 2 - cy) * ny < 0) {
      nz = -nz;
      ny = -ny;
    }
    const l = Math.hypot(nz, ny) || 1;
    s.quad([-hw, ya, za], [hw, ya, za], [hw, yb, zb], [-hw, yb, zb], [0, ny / l, nz / l], col(i));
  }
  for (const x of [-hw, hw])
    s.poly(
      profile.map(([z, y]): V3 => [x, y, z]),
      [Math.sign(x), 0, 0],
      col(sideOf),
    );
}

/** The same flat panel on both sides of the body (`side` 1 / -1: only the right / left one), `PROUD` outside x = +-hw. */
function sidePanels(s: Soup, pts: readonly ZY[], hw: number, color: V3, side = 0): void {
  for (const sx of [-1, 1])
    if (side === 0 || side === sx)
      s.poly(
        pts.map(([z, y]): V3 => [sx * (hw + PROUD), y, z]),
        [sx, 0, 0],
        color,
      );
}

/** A panel on the silhouette face through `a` and `b`, between the fractions t0..t1 of that edge and x0..x1 across (a
 *  windscreen, a lamp, a grille). The face must look up or straight out of an end. */
function facePanel(s: Soup, a: ZY, b: ZY, t0: number, t1: number, x0: number, x1: number, color: V3): void {
  let nz = b[1] - a[1];
  let ny = a[0] - b[0];
  const l = Math.hypot(nz, ny) || 1;
  nz /= l;
  ny /= l;
  if (Math.abs(ny) > 0.05 ? ny < 0 : nz * (a[0] + b[0]) < 0) {
    nz = -nz;
    ny = -ny;
  }
  const at = (t: number, x: number): V3 => [
    x,
    a[1] + (b[1] - a[1]) * t + ny * PROUD,
    a[0] + (b[0] - a[0]) * t + nz * PROUD,
  ];
  s.quad(at(t0, x0), at(t0, x1), at(t1, x1), at(t1, x0), [0, ny, nz], color);
}

/** The same face panel mirrored to both sides of the car's centre line. */
function facePair(s: Soup, a: ZY, b: ZY, t0: number, t1: number, x0: number, x1: number, color: V3): void {
  facePanel(s, a, b, t0, t1, x0, x1, color);
  facePanel(s, a, b, t0, t1, -x1, -x0, color);
}

/** Round wheels (tyre and hub cap) on both sides at each z of `zs`: outer face at x = +-x, radius r, width w. */
function wheels(s: Soup, x: number, zs: readonly number[], r: number, w: number): void {
  for (const sx of [-1, 1])
    for (const z of zs) {
      s.tube([sx * (x - w), r, z], [sx * x, r, z], r, r, 12, TYRE, false, true);
      s.tube([sx * x, r, z], [sx * (x + 0.025), r, z], r * 0.58, r * 0.5, 8, HUB, false, true);
    }
}

/** A saloon or a cab from its two silhouettes: the body (edge 2 = the nose face, the second to last = the tail face) and the
 *  glasshouse (edge 0 = its base, front to back; then the rear screen, the roof and the windscreen). */
function carShell(
  s: Soup,
  body: readonly ZY[],
  cabin: readonly ZY[],
  hw: number,
  cabinHw: number,
  paint: V3,
  glass: V3,
  windows: readonly (readonly ZY[])[],
): void {
  const n = body.length;
  sweepX(s, body, hw, (i) => (i <= 1 || i === n - 1 ? TRIM : paint));
  sweepX(s, cabin, cabinHw, paint);
  facePanel(s, cabin[3]!, cabin[0]!, 0.1, 0.9, -cabinHw + 0.1, cabinHw - 0.1, glass); // windscreen
  facePanel(s, cabin[1]!, cabin[2]!, 0.14, 0.88, -cabinHw + 0.14, cabinHw - 0.14, glass); // rear screen
  for (const w of windows) sidePanels(s, w, cabinHw, glass);
  facePair(s, body[2]!, body[3]!, 0.3, 0.92, hw * 0.52, hw * 0.92, HEADLAMP);
  facePair(s, body[n - 1]!, body[n - 2]!, 0.4, 0.92, hw * 0.5, hw * 0.92, TAILLAMP);
}

// ------------------------------------------------------------------------------------------------ New York street props
// Local frame: +z is the direction the prop faces (toward the road for sidewalk furniture), the base sits at y = 0.

/** A generic yellow cab (no logos), 4.6 m long along local z. */
export function taxiTemplate(): Soup {
  const s = new Soup();
  const yellow: V3 = [0.95, 0.72, 0.04];
  const glass: V3 = [0.07, 0.09, 0.11];
  const body: ZY[] = [
    [-2.24, 0.3],
    [2.18, 0.3],
    [2.3, 0.44],
    [2.3, 0.68],
    [2.12, 0.84],
    [0.82, 0.97],
    [-1.5, 0.97],
    [-2.2, 0.9],
    [-2.3, 0.72],
    [-2.3, 0.44],
  ];
  const cabin: ZY[] = [
    [0.82, 0.95],
    [-1.5, 0.95],
    [-1.12, 1.42],
    [0.12, 1.42],
  ];
  carShell(s, body, cabin, 0.9, 0.8, yellow, glass, [
    [
      [0.66, 1.01],
      [0.13, 1.37],
      [-0.28, 1.37],
      [-0.28, 1.01],
    ],
    [
      [-0.38, 1.01],
      [-0.38, 1.37],
      [-1.07, 1.37],
      [-1.35, 1.01],
    ],
  ]);
  facePanel(s, body[2]!, body[3]!, 0.25, 0.85, -0.4, 0.4, TRIM); // grille
  s.box(0, -0.45, 1.42, 1.55, 0.27, 0.09, 0, [0.96, 0.95, 0.88]); // the roof light
  wheels(s, 0.94, [-1.42, 1.42], 0.33, 0.24);
  return s;
}

/** Orange-and-white striped steam stack, 4 m tall. */
export function steamStackTemplate(): Soup {
  const s = new Soup();
  const orange: V3 = [0.95, 0.4, 0.05];
  const white: V3 = [0.95, 0.95, 0.92];
  s.box(0, 0, 0, 0.3, 0.55, 0.55, 0, [0.35, 0.35, 0.36]);
  for (let i = 0; i < 8; i++)
    s.tube([0, 0.3 + i * 0.45, 0], [0, 0.3 + (i + 1) * 0.45, 0], 0.22, 0.22, 8, i % 2 ? white : orange, false, i === 7);
  s.tube([0, 3.9, 0], [0, 4.1, 0], 0.3, 0.3, 8, orange, false, true);
  return s;
}

/** Subway entrance: railings round a stair opening and green globe lamps on posts. */
export function subwayGlobeTemplate(): Soup {
  const s = new Soup();
  const green: V3 = [0.05, 0.36, 0.16];
  const rail: V3 = [0.04, 0.2, 0.1];
  s.box(0, 0, 0, 0.02, 1.3, 1.1, 0, [0.04, 0.04, 0.05]);
  for (const x of [-1.25, 1.25]) s.box(x, 0, 0, 1.0, 0.05, 1.05, 0, rail);
  s.box(0, -1.0, 0, 1.0, 1.25, 0.05, 0, rail);
  for (const x of [-1.25, 1.25]) {
    s.tube([x, 1.0, -1.05], [x, 2.7, -1.05], 0.05, 0.05, 6, green, false, true);
    s.tube([x, 2.7, -1.05], [x, 3.05, -1.05], 0.2, 0.2, 8, [0.2, 0.85, 0.4], false, true);
  }
  return s;
}

/** Green street sign on a post, blade facing local z. */
export function streetSignTemplate(): Soup {
  const s = new Soup();
  s.tube([0, 0, 0], [0, 3.0, 0], 0.045, 0.045, 6, [0.3, 0.3, 0.32], false, true);
  s.box(0, 0.06, 2.75, 3.0, 0.5, 0.02, 0, [0.04, 0.4, 0.2]);
  s.box(0, 0.09, 2.8, 2.95, 0.45, 0.02, 0, [0.9, 0.95, 0.9], false);
  return s;
}

/** Red hydrant, 0.75 m. */
export function hydrantTemplate(): Soup {
  const s = new Soup();
  const red: V3 = [0.75, 0.08, 0.06];
  s.tube([0, 0, 0], [0, 0.65, 0], 0.15, 0.13, 8, red, false, true);
  s.tube([0, 0.65, 0], [0, 0.78, 0], 0.17, 0.1, 8, red, false, true);
  s.box(0, 0, 0.38, 0.5, 0.3, 0.07, 0, red);
  return s;
}

/** Hot-dog cart with a yellow umbrella. */
export function hotdogCartTemplate(): Soup {
  const s = new Soup();
  s.box(0, 0, 0.2, 0.95, 0.5, 0.45, 0, [0.7, 0.7, 0.72]);
  s.box(0, 0, 0.95, 1.05, 0.55, 0.5, 0, [0.5, 0.5, 0.52]);
  s.tube([0.35, 0.95, -0.3], [0.35, 2.3, -0.3], 0.025, 0.025, 6, [0.4, 0.4, 0.42], false, true);
  s.tube([0.35, 2.3, -0.3], [0.35, 2.55, -0.3], 0.95, 0.05, 8, [0.9, 0.78, 0.1], false, true);
  return s;
}

/** A horse carriage (cab, wheels, a horse) 4.8 m long along local z. */
export function carriageTemplate(): Soup {
  const s = new Soup();
  const black: V3 = [0.07, 0.07, 0.08];
  const horse: V3 = [0.4, 0.26, 0.15];
  s.box(0, -1.1, 0.55, 1.3, 0.65, 0.9, 0, black);
  s.box(0, -1.1, 1.3, 1.45, 0.7, 0.95, 0, [0.4, 0.05, 0.05]);
  for (const x of [-0.7, 0.7]) for (const z of [-1.4, -0.8]) s.box(x, z, 0, 0.8, 0.05, 0.4, 0, black);
  s.box(0, 1.2, 0.75, 1.5, 0.26, 0.9, 0, horse);
  s.box(0, 2.05, 1.2, 1.9, 0.2, 0.3, 0, horse);
  for (const x of [-0.14, 0.14]) for (const z of [0.5, 1.8]) s.box(x, z, 0, 0.78, 0.05, 0.05, 0, horse);
  return s;
}

const LONDON_RED: V3 = [0.72, 0.06, 0.05];

/** Double-decker bus (Routemaster-like), 9.5 m along local z, 4.4 m tall: a red body with a rounded roof, a cream band
 *  between the decks, a row of windows per deck, the open rear platform on the kerb (left) side and four wheels. */
export function busTemplate(): Soup {
  const s = new Soup();
  const glass: V3 = [0.05, 0.065, 0.08];
  const cream: V3 = [0.86, 0.82, 0.7];
  const roof: V3 = [0.56, 0.06, 0.05];
  const HW = 1.25;
  const HL = 4.72;
  // the cross-section (x, y), counter-clockwise: the roof rounds off over the upper deck
  const section: [number, number][] = [
    [HW, 0.38],
    [HW, 3.85],
    [1.08, 4.2],
    [0.68, 4.38],
    [-0.68, 4.38],
    [-1.08, 4.2],
    [-HW, 3.85],
    [-HW, 0.38],
  ];
  // (edge 0, a side, also colours the two ends; edge 3 is the roof's top, the last one the floor)
  s.prism(section, -HL, HL, (i) => (i === 7 ? TRIM : i === 3 ? roof : LONDON_RED));
  const pane = (z0: number, z1: number, y0: number, y1: number, color: V3, side = 0): void =>
    sidePanels(
      s,
      [
        [z0, y0],
        [z0, y1],
        [z1, y1],
        [z1, y0],
      ],
      HW,
      color,
      side,
    );
  const row = (from: number, to: number, count: number, y0: number, y1: number): void => {
    const w = (to - from) / count;
    for (let k = 0; k < count; k++) pane(from + k * w + 0.07, from + (k + 1) * w - 0.07, y0, y1, glass);
  };
  row(-3.5, 4.3, 5, 1.45, 2.2); // lower deck
  row(-4.4, 4.4, 6, 2.72, 3.5); // upper deck
  pane(-HL + 0.05, HL - 0.05, 2.3, 2.5, cream);
  pane(-4.6, -3.65, 0.5, 2.2, [0.03, 0.03, 0.035], -1); // the open platform
  pane(-4.6, -3.65, 1.45, 2.2, glass, 1);
  // the ends: a quad `PROUD` off the flat end face
  const end = (front: boolean, x0: number, x1: number, y0: number, y1: number, color: V3): void => {
    const z = (front ? 1 : -1) * (HL + PROUD);
    s.quad([x0, y0, z], [x0, y1, z], [x1, y1, z], [x1, y0, z], [0, 0, front ? 1 : -1], color);
  };
  for (const sx of [-1, 1]) {
    end(true, sx * 0.06, sx * 1.08, 1.4, 2.2, glass); // the split windscreen
    end(true, sx * 0.06, sx * 1.08, 2.72, 3.5, glass);
    end(true, sx * 0.72, sx * 1.02, 0.85, 1.1, HEADLAMP);
    end(false, sx * 0.78, sx * 1.06, 0.9, 1.12, TAILLAMP);
  }
  end(true, -0.62, 0.62, 2.27, 2.6, [0.02, 0.02, 0.025]); // the destination blind
  end(true, -0.36, 0.36, 0.7, 1.28, [0.2, 0.2, 0.22]); // the radiator grille
  end(false, -0.95, 0.95, 2.72, 3.5, glass);
  end(false, -0.1, 1.05, 1.45, 2.2, glass);
  end(false, -HW + 0.05, HW - 0.05, 2.3, 2.5, cream);
  wheels(s, HW + 0.04, [-2.9, 3.0], 0.5, 0.34);
  return s;
}

/** London black cab, 4.6 m along local z: a short bonnet with a chrome grille, a tall upright cabin with three windows a
 *  side under a crowned roof, and the amber roof sign. */
export function blackCabTemplate(): Soup {
  const s = new Soup();
  const black: V3 = [0.035, 0.035, 0.045];
  const glass: V3 = [0.15, 0.18, 0.21];
  const body: ZY[] = [
    [-2.24, 0.3],
    [2.2, 0.3],
    [2.3, 0.44],
    [2.3, 0.74],
    [2.16, 0.94],
    [1.0, 1.08],
    [-1.7, 1.08],
    [-2.22, 1.0],
    [-2.3, 0.8],
    [-2.3, 0.44],
  ];
  const cabin: ZY[] = [
    [1.0, 1.06],
    [-1.7, 1.06],
    [-1.52, 1.8],
    [0.5, 1.8],
  ];
  const quad = (z0: number, z1: number, zTop0 = z0, zTop1 = z1): ZY[] => [
    [z0, 1.14],
    [zTop0, 1.72],
    [zTop1, 1.72],
    [z1, 1.14],
  ];
  carShell(s, body, cabin, 0.9, 0.82, black, glass, [
    quad(0.85, -0.05, 0.48),
    quad(-0.15, -0.85),
    quad(-0.95, -1.6, -0.95, -1.47),
  ]);
  // the roof's crown
  sweepX(
    s,
    [
      [0.42, 1.79],
      [-1.44, 1.79],
      [-1.2, 1.87],
      [0.18, 1.87],
    ],
    0.68,
    black,
  );
  facePanel(s, body[2]!, body[3]!, 0.12, 0.96, -0.33, 0.33, [0.55, 0.56, 0.58]); // the chrome grille
  s.box(0, 0.22, 1.8, 1.94, 0.2, 0.07, 0, [0.96, 0.68, 0.12]); // the roof sign
  wheels(s, 0.94, [-1.45, 1.45], 0.34, 0.24);
  return s;
}

/** K6 phone box, 2.5 m. */
export function phoneBoxTemplate(): Soup {
  const s = new Soup();
  s.box(0, 0, 0, 2.3, 0.45, 0.45, 0, LONDON_RED);
  s.box(0, 0, 2.3, 2.5, 0.5, 0.5, 0, LONDON_RED);
  s.box(0, 0.05, 0.4, 1.9, 0.38, 0.38, 0, [0.7, 0.8, 0.85], false);
  return s;
}

/** Pillar box, 1.5 m. */
export function pillarBoxTemplate(): Soup {
  const s = new Soup();
  s.tube([0, 0, 0], [0, 1.35, 0], 0.32, 0.3, 10, LONDON_RED, false, true);
  s.tube([0, 1.35, 0], [0, 1.5, 0], 0.34, 0.1, 10, LONDON_RED, false, true);
  return s;
}

/** Dolphin lamp post, 6 m: a fluted black column with dolphins at the foot and a lantern on a scroll arm. */
export function dolphinLampTemplate(): Soup {
  const s = new Soup();
  const iron: V3 = [0.04, 0.07, 0.05];
  s.tube([0, 0, 0], [0, 0.9, 0], 0.26, 0.2, 8, iron, false, true);
  s.tube([0, 0.9, 0], [0, 5.4, 0], 0.11, 0.07, 8, iron, false, true);
  s.tube([0, 5.4, 0], [0, 6.1, 0], 0.2, 0.12, 8, [0.95, 0.92, 0.75], false, true);
  s.box(0, 0.3, 0.4, 0.5, 0.12, 0.3, 0, iron);
  return s;
}

/** Belisha beacon: black-and-white striped post with an amber globe, 3 m. */
export function belishaTemplate(): Soup {
  const s = new Soup();
  for (let i = 0; i < 6; i++)
    s.tube(
      [0, i * 0.4, 0],
      [0, (i + 1) * 0.4, 0],
      0.07,
      0.07,
      8,
      i % 2 ? [0.05, 0.05, 0.05] : [0.93, 0.93, 0.9],
      false,
      i === 5,
    );
  s.tube([0, 2.4, 0], [0, 3.0, 0], 0.2, 0.2, 10, [0.98, 0.7, 0.1], false, true);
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
  s.prism(
    profile,
    -hl,
    hl,
    (i, t) => {
      if (striped && i >= 3 && i <= 6) return Math.floor(t * 4) % 2 === 0 ? [0.8, 0.1, 0.07] : [0.88, 0.88, 0.86];
      return CONCRETE;
    },
    [
      [0, 1, 2, 3, 6, 7],
      [3, 4, 5, 6],
    ],
  );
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
  s.quad(
    [-0.95, 1.65, 4.37],
    [-0.95, 2.45, 4.37],
    [0.95, 2.45, 4.37],
    [0.95, 1.65, 4.37],
    [0, 0, 1],
    [0.05, 0.07, 0.1],
  );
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
    for (let k = 0; k < N; k++)
      stone.quad(at(r, k, h0), at(r, k + 1, h0), at(r, k + 1, h1), at(r, k, h1), radial(k, sgn), c);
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

export function writeInstance(
  arr: Float32Array,
  o: number,
  x: number,
  y: number,
  z: number,
  yaw: number,
  sx = 1,
  sy = 1,
  sz = 1,
): void {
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
