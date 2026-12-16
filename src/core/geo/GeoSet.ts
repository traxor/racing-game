// Mesh-data builder (garage room, weapon models): primitives (chamfered box, lathe, tube, prism, quad) written into one buffer per
// material, so a whole room is a few dozen draw calls. Pure maths; the Babylon meshes are made by the callers (garageRoom.ts, weapons/models/weaponMesh.ts).
//
// One transform stack is shared by every writer of a GeoSet, so a prop made of several materials is placed once:
//   S.push(); S.translate(x, y, z); S.rotY(a); S.m("steel").box(...); S.m("rubber").lathe(...); S.pop();
// Vertex colours carry the tint and a baked occlusion term (`ao` of the world position), triangle winding is
// fixed afterwards from the intended normals, so a primitive never has to care about handedness.

export type RGB = readonly [number, number, number];
export type V3 = readonly [number, number, number];
/** Baked ambient occlusion: a brightness factor for a world position. */
export type AoFn = (x: number, y: number, z: number) => number;

/** A 3x3 matrix and a translation: x' = m0 x + m1 y + m2 z + m9, and so on by rows. */
type Tf = number[];
const ident = (): Tf => [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

function mul(a: Tf, b: Tf): Tf {
  return [
    a[0]! * b[0]! + a[1]! * b[3]! + a[2]! * b[6]!,
    a[0]! * b[1]! + a[1]! * b[4]! + a[2]! * b[7]!,
    a[0]! * b[2]! + a[1]! * b[5]! + a[2]! * b[8]!,
    a[3]! * b[0]! + a[4]! * b[3]! + a[5]! * b[6]!,
    a[3]! * b[1]! + a[4]! * b[4]! + a[5]! * b[7]!,
    a[3]! * b[2]! + a[4]! * b[5]! + a[5]! * b[8]!,
    a[6]! * b[0]! + a[7]! * b[3]! + a[8]! * b[6]!,
    a[6]! * b[1]! + a[7]! * b[4]! + a[8]! * b[7]!,
    a[6]! * b[2]! + a[7]! * b[5]! + a[8]! * b[8]!,
    a[0]! * b[9]! + a[1]! * b[10]! + a[2]! * b[11]! + a[9]!,
    a[3]! * b[9]! + a[4]! * b[10]! + a[5]! * b[11]! + a[10]!,
    a[6]! * b[9]! + a[7]! * b[10]! + a[8]! * b[11]! + a[11]!,
  ];
}

export class MeshBuf {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];
  readonly idx: number[] = [];
  get vertexCount(): number {
    return this.pos.length / 3;
  }
  get triangleCount(): number {
    return this.idx.length / 3;
  }
}

/** Options shared by the primitives. */
export interface PrimOpts {
  /** Vertex colour (tint) of this primitive; default the writer's colour. */
  c?: RGB;
  /** Metres per texture repeat for the metric UVs (default 1). */
  uvTile?: number;
  /** Chamfer width of a box, metres. */
  bevel?: number;
  /** Boxes: faces to leave out, any of "+x" "-x" "+y" "-y" "+z" "-z". */
  skip?: string;
}

const TAU = Math.PI * 2;

export class GeoSet {
  private m: Tf = ident();
  private readonly stack: Tf[] = [];
  private readonly writers = new Map<string, Geo>();
  /** A factor on every round primitive's segment count (phones and far models use less than 1: no bevels either). */
  segScale = 1;
  constructor(readonly ao: AoFn | null = null) {}

  /** Segment count of a round primitive after the scale. */
  segs(n: number): number {
    return Math.max(5, Math.round(n * this.segScale));
  }

  push(): this {
    this.stack.push(this.m);
    return this;
  }
  pop(): this {
    this.m = this.stack.pop() ?? ident();
    return this;
  }
  translate(x: number, y: number, z: number): this {
    this.m = mul(this.m, [1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z]);
    return this;
  }
  rotY(a: number): this {
    const c = Math.cos(a);
    const s = Math.sin(a);
    this.m = mul(this.m, [c, 0, s, 0, 1, 0, -s, 0, c, 0, 0, 0]);
    return this;
  }
  rotX(a: number): this {
    const c = Math.cos(a);
    const s = Math.sin(a);
    this.m = mul(this.m, [1, 0, 0, 0, c, -s, 0, s, c, 0, 0, 0]);
    return this;
  }
  rotZ(a: number): this {
    const c = Math.cos(a);
    const s = Math.sin(a);
    this.m = mul(this.m, [c, -s, 0, s, c, 0, 0, 0, 1, 0, 0, 0]);
    return this;
  }
  scale(x: number, y = x, z = x): this {
    this.m = mul(this.m, [x, 0, 0, 0, y, 0, 0, 0, z, 0, 0, 0]);
    return this;
  }
  /** Post-multiplies a raw transform (rotation rows then translation). */
  apply(m: number[]): this {
    this.m = mul(this.m, m);
    return this;
  }
  /** Runs `f` with the transform restored afterwards. */
  at(x: number, y: number, z: number, ry: number, f: () => void): void {
    this.push().translate(x, y, z);
    if (ry !== 0) this.rotY(ry);
    f();
    this.pop();
  }

  /** The writer of one material's buffer. */
  mat(key: string): Geo {
    let g = this.writers.get(key);
    if (!g) {
      g = new Geo(this, new MeshBuf());
      this.writers.set(key, g);
    }
    return g;
  }
  /** Shorthand for mat(). */
  g(key: string): Geo {
    return this.mat(key);
  }
  entries(): IterableIterator<[string, Geo]> {
    return this.writers.entries();
  }
  get triangleCount(): number {
    let n = 0;
    for (const g of this.writers.values()) n += g.buf.triangleCount;
    return n;
  }

  /** @internal */
  get matrix(): Tf {
    return this.m;
  }
}

export class Geo {
  /** Vertex colour used when a primitive gives none. */
  color: RGB = [1, 1, 1];
  constructor(
    readonly set: GeoSet,
    readonly buf: MeshBuf,
  ) {}

  /** Writes one vertex (local position and normal) and returns its index. */
  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, c: RGB): number {
    const m = this.set.matrix;
    const wx = m[0]! * x + m[1]! * y + m[2]! * z + m[9]!;
    const wy = m[3]! * x + m[4]! * y + m[5]! * z + m[10]!;
    const wz = m[6]! * x + m[7]! * y + m[8]! * z + m[11]!;
    let tx = m[0]! * nx + m[1]! * ny + m[2]! * nz;
    let ty = m[3]! * nx + m[4]! * ny + m[5]! * nz;
    let tz = m[6]! * nx + m[7]! * ny + m[8]! * nz;
    const l = Math.hypot(tx, ty, tz) || 1;
    tx /= l;
    ty /= l;
    tz /= l;
    const b = this.buf;
    const i = b.pos.length / 3;
    b.pos.push(wx, wy, wz);
    b.nor.push(tx, ty, tz);
    b.uv.push(u, v);
    const k = this.set.ao ? this.set.ao(wx, wy, wz) : 1;
    b.col.push(c[0] * k, c[1] * k, c[2] * k, 1);
    return i;
  }

  /** A triangle whose winding is chosen from the vertex normals (Babylon: front faces run against the right-hand cross product). */
  tri(a: number, b: number, c: number): void {
    const p = this.buf.pos;
    const n = this.buf.nor;
    const ux = p[b * 3]! - p[a * 3]!;
    const uy = p[b * 3 + 1]! - p[a * 3 + 1]!;
    const uz = p[b * 3 + 2]! - p[a * 3 + 2]!;
    const vx = p[c * 3]! - p[a * 3]!;
    const vy = p[c * 3 + 1]! - p[a * 3 + 1]!;
    const vz = p[c * 3 + 2]! - p[a * 3 + 2]!;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const dot =
      cx * (n[a * 3]! + n[b * 3]! + n[c * 3]!) +
      cy * (n[a * 3 + 1]! + n[b * 3 + 1]! + n[c * 3 + 1]!) +
      cz * (n[a * 3 + 2]! + n[b * 3 + 2]! + n[c * 3 + 2]!);
    if (dot > 0) this.buf.idx.push(a, c, b);
    else this.buf.idx.push(a, b, c);
  }
  quad(a: number, b: number, c: number, d: number): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  /** A flat quad from four local corners (any order round the edge) with a UV rectangle. */
  panel(p: readonly [V3, V3, V3, V3], uv: readonly [number, number, number, number], o: PrimOpts = {}): void {
    const c = o.c ?? this.color;
    const [a, b, cc, d] = p;
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let nx = e1[1]! * e2[2]! - e1[2]! * e2[1]!;
    let ny = e1[2]! * e2[0]! - e1[0]! * e2[2]!;
    let nz = e1[0]! * e2[1]! - e1[1]! * e2[0]!;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    // the caller's corner order decides the side: counter-clockwise seen from the front
    const [u0, v0, u1, v1] = uv;
    const i0 = this.vert(a[0], a[1], a[2], -nx, -ny, -nz, u0, v0, c);
    const i1 = this.vert(b[0], b[1], b[2], -nx, -ny, -nz, u1, v0, c);
    const i2 = this.vert(cc[0], cc[1], cc[2], -nx, -ny, -nz, u1, v1, c);
    const i3 = this.vert(d[0], d[1], d[2], -nx, -ny, -nz, u0, v1, c);
    this.quad(i0, i1, i2, i3);
  }

  /**
   * A wall-like quad facing an axis: centre (cx, cy, cz), width w along the face's first tangent, height h along the
   * second. Facing "+z": w along x, h along y. "-z": w along -x. "+x": w along -z. "-x": w along z. "+y": w along x,
   * h along -z (facing up).
   */
  face(
    axis: "+x" | "-x" | "+z" | "-z" | "+y" | "-y",
    cx: number,
    cy: number,
    cz: number,
    w: number,
    h: number,
    uv: readonly [number, number, number, number] = [0, 0, 1, 1],
    o: PrimOpts = {},
  ): void {
    const hw = w / 2;
    const hh = h / 2;
    let p: [V3, V3, V3, V3];
    let n: V3;
    switch (axis) {
      case "+z":
        p = [
          [cx - hw, cy - hh, cz],
          [cx + hw, cy - hh, cz],
          [cx + hw, cy + hh, cz],
          [cx - hw, cy + hh, cz],
        ];
        n = [0, 0, 1];
        break;
      case "-z":
        p = [
          [cx + hw, cy - hh, cz],
          [cx - hw, cy - hh, cz],
          [cx - hw, cy + hh, cz],
          [cx + hw, cy + hh, cz],
        ];
        n = [0, 0, -1];
        break;
      case "+x":
        p = [
          [cx, cy - hh, cz + hw],
          [cx, cy - hh, cz - hw],
          [cx, cy + hh, cz - hw],
          [cx, cy + hh, cz + hw],
        ];
        n = [1, 0, 0];
        break;
      case "-x":
        p = [
          [cx, cy - hh, cz - hw],
          [cx, cy - hh, cz + hw],
          [cx, cy + hh, cz + hw],
          [cx, cy + hh, cz - hw],
        ];
        n = [-1, 0, 0];
        break;
      case "+y":
        p = [
          [cx - hw, cy, cz + hh],
          [cx + hw, cy, cz + hh],
          [cx + hw, cy, cz - hh],
          [cx - hw, cy, cz - hh],
        ];
        n = [0, 1, 0];
        break;
      default:
        p = [
          [cx - hw, cy, cz - hh],
          [cx + hw, cy, cz - hh],
          [cx + hw, cy, cz + hh],
          [cx - hw, cy, cz + hh],
        ];
        n = [0, -1, 0];
    }
    const c = o.c ?? this.color;
    const [u0, v0, u1, v1] = uv;
    const i0 = this.vert(p[0][0], p[0][1], p[0][2], n[0], n[1], n[2], u0, v0, c);
    const i1 = this.vert(p[1][0], p[1][1], p[1][2], n[0], n[1], n[2], u1, v0, c);
    const i2 = this.vert(p[2][0], p[2][1], p[2][2], n[0], n[1], n[2], u1, v1, c);
    const i3 = this.vert(p[3][0], p[3][1], p[3][2], n[0], n[1], n[2], u0, v1, c);
    this.quad(i0, i1, i2, i3);
  }

  /** Box centred at (cx, cy, cz) with size (sx, sy, sz); `bevel` chamfers every edge. */
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, o: PrimOpts = {}): void {
    const c = o.c ?? this.color;
    const t = o.uvTile ?? 1;
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    const b = this.set.segScale < 1 ? 0 : Math.min(o.bevel ?? 0, hx * 0.9, hy * 0.9, hz * 0.9);
    const skip = o.skip ?? "";
    const ix = hx - b;
    const iy = hy - b;
    const iz = hz - b;
    const uvOf = (x: number, y: number, z: number, nx: number, ny: number, nz: number): [number, number] => {
      const ax = Math.abs(nx);
      const ay = Math.abs(ny);
      const az = Math.abs(nz);
      if (ax >= ay && ax >= az) return [(z + cz) / t, (y + cy) / t];
      if (ay >= az) return [(x + cx) / t, (z + cz) / t];
      return [(x + cx) / t, (y + cy) / t];
    };
    const v = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
      const l = Math.hypot(nx, ny, nz);
      const [u, w] = uvOf(x, y, z, nx, ny, nz);
      return this.vert(cx + x, cy + y, cz + z, nx / l, ny / l, nz / l, u, w, c);
    };
    const axes: [string, number, number, number][] = [
      ["+x", 1, 0, 0],
      ["-x", -1, 0, 0],
      ["+y", 0, 1, 0],
      ["-y", 0, -1, 0],
      ["+z", 0, 0, 1],
      ["-z", 0, 0, -1],
    ];
    for (const [name, nx, ny, nz] of axes) {
      if (skip.includes(name)) continue;
      const corner = (s1: number, s2: number): number => {
        if (nx !== 0) return v(nx * hx, s2 * iy, s1 * iz, nx, 0, 0);
        if (ny !== 0) return v(s1 * ix, ny * hy, s2 * iz, 0, ny, 0);
        return v(s1 * ix, s2 * iy, nz * hz, 0, 0, nz);
      };
      this.quad(corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1));
    }
    if (b <= 0) return;
    // edge strips (twelve) and corner triangles (eight)
    const sx3 = [-1, 1];
    for (const sa of sx3) {
      for (const sb of sx3) {
        // along x: edge between +-y and +-z faces
        if (!skip.includes(sa > 0 ? "+y" : "-y") || !skip.includes(sb > 0 ? "+z" : "-z")) {
          this.quad(
            v(-ix, sa * hy, sb * iz, 0, sa, sb),
            v(ix, sa * hy, sb * iz, 0, sa, sb),
            v(ix, sa * iy, sb * hz, 0, sa, sb),
            v(-ix, sa * iy, sb * hz, 0, sa, sb),
          );
        }
        // along y: between +-x and +-z
        if (!skip.includes(sa > 0 ? "+x" : "-x") || !skip.includes(sb > 0 ? "+z" : "-z")) {
          this.quad(
            v(sa * hx, -iy, sb * iz, sa, 0, sb),
            v(sa * hx, iy, sb * iz, sa, 0, sb),
            v(sa * ix, iy, sb * hz, sa, 0, sb),
            v(sa * ix, -iy, sb * hz, sa, 0, sb),
          );
        }
        // along z: between +-x and +-y
        if (!skip.includes(sa > 0 ? "+x" : "-x") || !skip.includes(sb > 0 ? "+y" : "-y")) {
          this.quad(
            v(sa * hx, sb * iy, -iz, sa, sb, 0),
            v(sa * hx, sb * iy, iz, sa, sb, 0),
            v(sa * ix, sb * hy, iz, sa, sb, 0),
            v(sa * ix, sb * hy, -iz, sa, sb, 0),
          );
        }
      }
    }
    for (const sx2 of sx3)
      for (const sy2 of sx3)
        for (const sz2 of sx3)
          this.tri(
            v(sx2 * hx, sy2 * iy, sz2 * iz, sx2, sy2, sz2),
            v(sx2 * ix, sy2 * hy, sz2 * iz, sx2, sy2, sz2),
            v(sx2 * ix, sy2 * iy, sz2 * hz, sx2, sy2, sz2),
          );
  }

  /**
   * Surface of revolution round the local Y axis. `profile` is [radius, y] pairs from bottom to top; a third entry of 1
   * makes a hard edge between that point and the next. `arc` limits the sweep (rad, from angle 0 on +x).
   */
  lathe(
    profile: readonly (readonly [number, number, number?])[],
    seg: number,
    o: PrimOpts & { arc?: number; arc0?: number; flip?: boolean } = {},
  ): void {
    seg = this.set.segs(seg);
    const c = o.c ?? this.color;
    const t = o.uvTile ?? 1;
    const arc = o.arc ?? TAU;
    const a0 = o.arc0 ?? 0;
    const n = profile.length;
    const segN: [number, number][] = [];
    for (let i = 0; i < n - 1; i++) {
      const dr = profile[i + 1]![0] - profile[i]![0];
      const dy = profile[i + 1]![1] - profile[i]![1];
      const l = Math.hypot(dr, dy) || 1;
      // outward normal of a profile that rises: (dy, -dr) / l in (radius, y)
      segN.push([dy / l, -dr / l]);
    }
    const blend = (a: [number, number], b: [number, number]): [number, number] => {
      const rr = a[0] + b[0];
      const yy = a[1] + b[1];
      const l = Math.hypot(rr, yy) || 1;
      return [rr / l, yy / l];
    };
    const sgn = o.flip ? -1 : 1;
    for (let i = 0; i < n - 1; i++) {
      const [r0, y0] = profile[i]!;
      const [r1, y1] = profile[i + 1]!;
      const hardStart = i === 0 || profile[i - 1]![2] === 1;
      const hardEnd = i + 1 === n - 1 || profile[i]![2] === 1;
      const na = hardStart ? segN[i]! : blend(segN[i - 1]!, segN[i]!);
      const nb = hardEnd ? segN[i]! : blend(segN[i]!, segN[i + 1]!);
      let prevA = -1;
      let prevB = -1;
      for (let k = 0; k <= seg; k++) {
        const a = a0 + (arc * k) / seg;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const u = (a * Math.max(r0, r1)) / t;
        const ia = this.vert(r0 * ca, y0, r0 * sa, sgn * na[0] * ca, sgn * na[1], sgn * na[0] * sa, u, y0 / t, c);
        const ib = this.vert(r1 * ca, y1, r1 * sa, sgn * nb[0] * ca, sgn * nb[1], sgn * nb[0] * sa, u, y1 / t, c);
        if (k > 0) {
          this.tri(prevA, prevB, ib);
          this.tri(prevA, ib, ia);
        }
        prevA = ia;
        prevB = ib;
      }
    }
  }

  /** A strip of a cylinder wall (angle a0..a1, height y0..y1) mapped to a texture rectangle: a label on a drum or can. */
  band(
    r: number,
    y0: number,
    y1: number,
    a0: number,
    a1: number,
    seg: number,
    uv: readonly [number, number, number, number],
    o: PrimOpts = {},
  ): void {
    const c = o.c ?? this.color;
    const [u0, v0, u1, v1] = uv;
    let pa = -1;
    let pb = -1;
    for (let k = 0; k <= seg; k++) {
      const f = k / seg;
      const a = a0 + (a1 - a0) * f;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const u = u0 + (u1 - u0) * f;
      const ia = this.vert(r * ca, y0, r * sa, ca, 0, sa, u, v0, c);
      const ib = this.vert(r * ca, y1, r * sa, ca, 0, sa, u, v1, c);
      if (k > 0) {
        this.tri(pa, pb, ib);
        this.tri(pa, ib, ia);
      }
      pa = ia;
      pb = ib;
    }
  }

  /** Cylinder / cone between two local points; `caps` closes the ends. */
  cyl(a: V3, b: V3, r0: number, r1: number, seg: number, caps: boolean, o: PrimOpts & { arc?: number } = {}): void {
    seg = this.set.segs(seg);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return;
    this.set.push();
    this.set.translate(a[0], a[1], a[2]);
    this.alignY(dx / len, dy / len, dz / len);
    const prof: [number, number, number?][] = [];
    if (caps) prof.push([0, 0, 1]);
    prof.push([r0, 0, caps ? 1 : 0]);
    prof.push([r1, len, caps ? 1 : 0]);
    if (caps) prof.push([0, len]);
    this.lathe(prof, seg, o);
    this.set.pop();
  }

  /** Rotates the local frame so its +Y points along (x, y, z) (unit). */
  private alignY(x: number, y: number, z: number): void {
    // rotate about the axis (0,1,0) x (x,y,z) by the angle between them
    const ax = z;
    const az = -x;
    const al = Math.hypot(ax, az);
    if (al < 1e-6) {
      if (y < 0) this.set.rotX(Math.PI);
      return;
    }
    const ang = Math.acos(Math.max(-1, Math.min(1, y)));
    const ux = ax / al;
    const uz = az / al;
    const cs = Math.cos(ang);
    const sn = Math.sin(ang);
    const k = 1 - cs;
    // Rodrigues for axis (ux, 0, uz)
    const m: Tf = [
      cs + ux * ux * k,
      -uz * sn,
      ux * uz * k,
      uz * sn,
      cs,
      -ux * sn,
      ux * uz * k,
      ux * sn,
      cs + uz * uz * k,
      0,
      0,
      0,
    ];
    this.set.apply(m);
  }

  /** Torus round the local Y axis (major radius R, minor r). */
  torus(
    R: number,
    r: number,
    segMajor: number,
    segMinor: number,
    o: PrimOpts & { arc?: number; arc0?: number } = {},
  ): void {
    const prof: [number, number][] = [];
    for (let i = 0; i <= segMinor; i++) {
      const a = (i / segMinor) * TAU;
      prof.push([R + r * Math.cos(a), r * Math.sin(a)]);
    }
    this.lathe(prof, segMajor, o);
  }

  /** Flat ring (annulus) facing +y at local height y, with UVs polar (u round, v out) for stripe textures. */
  ring(rIn: number, rOut: number, y: number, seg: number, periods: number, vScale: number, o: PrimOpts = {}): void {
    const c = o.c ?? this.color;
    let pa = -1;
    let pb = -1;
    for (let k = 0; k <= seg; k++) {
      const a = (k / seg) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const u = (k / seg) * periods;
      const ia = this.vert(rIn * ca, y, rIn * sa, 0, 1, 0, u, 0, c);
      const ib = this.vert(rOut * ca, y, rOut * sa, 0, 1, 0, u, vScale, c);
      if (k > 0) {
        this.tri(pa, pb, ib);
        this.tri(pa, ib, ia);
      }
      pa = ia;
      pb = ib;
    }
  }

  /** Round pipe along a polyline. `r` may change along it (start, end). */
  tube(path: readonly V3[], r: number, seg: number, caps = true, o: PrimOpts & { r1?: number } = {}): void {
    seg = this.set.segs(seg);
    const n = path.length;
    if (n < 2) return;
    const c = o.c ?? this.color;
    const t = o.uvTile ?? 1;
    const r1 = o.r1 ?? r;
    const tan: [number, number, number][] = [];
    for (let i = 0; i < n; i++) {
      const p0 = path[Math.max(0, i - 1)]!;
      const p1 = path[Math.min(n - 1, i + 1)]!;
      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const dz = p1[2] - p0[2];
      const l = Math.hypot(dx, dy, dz) || 1;
      tan.push([dx / l, dy / l, dz / l]);
    }
    let nrm: [number, number, number] = Math.abs(tan[0]![1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const rings: number[][] = [];
    const frames: { nx: number; ny: number; nz: number; bx: number; by: number; bz: number; rad: number }[] = [];
    let dist = 0;
    for (let i = 0; i < n; i++) {
      const tg = tan[i]!;
      const d = nrm[0] * tg[0] + nrm[1] * tg[1] + nrm[2] * tg[2];
      let nx = nrm[0] - d * tg[0];
      let ny = nrm[1] - d * tg[1];
      let nz = nrm[2] - d * tg[2];
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      nrm = [nx, ny, nz];
      const bx = tg[1] * nz - tg[2] * ny;
      const by = tg[2] * nx - tg[0] * nz;
      const bz = tg[0] * ny - tg[1] * nx;
      if (i > 0) {
        const q = path[i - 1]!;
        dist += Math.hypot(path[i]![0] - q[0], path[i]![1] - q[1], path[i]![2] - q[2]);
      }
      const rad = r + (r1 - r) * (i / (n - 1));
      frames.push({ nx, ny, nz, bx, by, bz, rad });
      const ring: number[] = [];
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * TAU;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const ox = nx * ca + bx * sa;
        const oy = ny * ca + by * sa;
        const oz = nz * ca + bz * sa;
        ring.push(
          this.vert(
            path[i]![0] + ox * rad,
            path[i]![1] + oy * rad,
            path[i]![2] + oz * rad,
            ox,
            oy,
            oz,
            (k / seg) * ((TAU * rad) / t),
            dist / t,
            c,
          ),
        );
      }
      rings.push(ring);
    }
    for (let i = 0; i < n - 1; i++)
      for (let k = 0; k < seg; k++)
        this.quad(rings[i]![k]!, rings[i]![k + 1]!, rings[i + 1]![k + 1]!, rings[i + 1]![k]!);
    if (!caps) return;
    for (const [i, sign] of [
      [0, -1],
      [n - 1, 1],
    ] as const) {
      const tg = tan[i]!;
      const f = frames[i]!;
      const p = path[i]!;
      const centre = this.vert(p[0], p[1], p[2], sign * tg[0], sign * tg[1], sign * tg[2], 0.5, 0.5, c);
      let prev = -1;
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * TAU;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const idx = this.vert(
          p[0] + (f.nx * ca + f.bx * sa) * f.rad,
          p[1] + (f.ny * ca + f.by * sa) * f.rad,
          p[2] + (f.nz * ca + f.bz * sa) * f.rad,
          sign * tg[0],
          sign * tg[1],
          sign * tg[2],
          0.5 + 0.5 * ca,
          0.5 + 0.5 * sa,
          c,
        );
        if (k > 0) this.tri(centre, prev, idx);
        prev = idx;
      }
    }
  }

  /** Extrudes a convex or star-shaped polygon (x, y pairs, any winding) along z by `depth`, centred. */
  prism(poly: readonly (readonly [number, number])[], depth: number, o: PrimOpts = {}): void {
    const c = o.c ?? this.color;
    const t = o.uvTile ?? 1;
    const n = poly.length;
    let cx = 0;
    let cy = 0;
    for (const p of poly) {
      cx += p[0];
      cy += p[1];
    }
    cx /= n;
    cy /= n;
    const h = depth / 2;
    for (const sz of [-1, 1]) {
      const centre = this.vert(cx, cy, sz * h, 0, 0, sz, cx / t, cy / t, c);
      const ring = poly.map((p) => this.vert(p[0], p[1], sz * h, 0, 0, sz, p[0] / t, p[1] / t, c));
      for (let i = 0; i < n; i++) this.tri(centre, ring[i]!, ring[(i + 1) % n]!);
    }
    for (let i = 0; i < n; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % n]!;
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const l = Math.hypot(ex, ey) || 1;
      // outward normal for either winding: away from the centroid
      let nx = ey / l;
      let ny = -ex / l;
      if (nx * (a[0] - cx) + ny * (a[1] - cy) < 0) {
        nx = -nx;
        ny = -ny;
      }
      this.quad(
        this.vert(a[0], a[1], -h, nx, ny, 0, 0, 0, c),
        this.vert(b[0], b[1], -h, nx, ny, 0, l / t, 0, c),
        this.vert(b[0], b[1], h, nx, ny, 0, l / t, depth / t, c),
        this.vert(a[0], a[1], h, nx, ny, 0, 0, depth / t, c),
      );
    }
  }
}

/** Fillets the corners of a polyline: each interior point becomes a short arc (quadratic) of about `radius`. */
export function filletPath(points: readonly V3[], radius: number, steps = 5): V3[] {
  if (points.length < 3) return points.slice();
  const out: V3[] = [points[0]!];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i - 1]!;
    const q = points[i]!;
    const r = points[i + 1]!;
    const l0 = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    const l1 = Math.hypot(r[0] - q[0], r[1] - q[1], r[2] - q[2]);
    const d0 = Math.min(radius, l0 / 2);
    const d1 = Math.min(radius, l1 / 2);
    const a: V3 = [
      q[0] + ((p[0] - q[0]) / l0) * d0,
      q[1] + ((p[1] - q[1]) / l0) * d0,
      q[2] + ((p[2] - q[2]) / l0) * d0,
    ];
    const b: V3 = [
      q[0] + ((r[0] - q[0]) / l1) * d1,
      q[1] + ((r[1] - q[1]) / l1) * d1,
      q[2] + ((r[2] - q[2]) / l1) * d1,
    ];
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const w0 = (1 - u) * (1 - u);
      const w1 = 2 * u * (1 - u);
      const w2 = u * u;
      out.push([
        w0 * a[0] + w1 * q[0] + w2 * b[0],
        w0 * a[1] + w1 * q[1] + w2 * b[1],
        w0 * a[2] + w1 * q[2] + w2 * b[2],
      ]);
    }
  }
  out.push(points[points.length - 1]!);
  return out;
}
