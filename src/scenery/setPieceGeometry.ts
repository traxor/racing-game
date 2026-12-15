// Set piece geometry (MapDefinition.setPieces): pure triangle soups per surface look, flat shaded (every face has its own vertices
// and a face normal). No Babylon, no DOM: unit-testable, and the same data the renderer (SetPieces.ts) uploads. The collider side
// is track/setPieces.ts.
import type { SetPieceMaterial, SetPieceSpec } from "../maps/types";

/** One merged triangle soup (a surface look). */
export class Soup {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly indices: number[] = [];

  /** A planar polygon (3 or 4 corners, counter-clockwise seen from the side the normal points to). */
  face(pts: readonly [number, number, number][], n?: [number, number, number]): void {
    const a = pts[0]!;
    const b = pts[1]!;
    const c = pts[2]!;
    let nx = n?.[0] ?? 0;
    let ny = n?.[1] ?? 0;
    let nz = n?.[2] ?? 0;
    if (!n) {
      const ux = b[0] - a[0];
      const uy = b[1] - a[1];
      const uz = b[2] - a[2];
      const vx = c[0] - a[0];
      const vy = c[1] - a[1];
      const vz = c[2] - a[2];
      nx = uy * vz - uz * vy;
      ny = uz * vx - ux * vz;
      nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
    }
    const base = this.positions.length / 3;
    for (const p of pts) {
      this.positions.push(p[0], p[1], p[2]);
      this.normals.push(nx, ny, nz);
    }
    // Babylon's front face is the one whose normal is (p1 - p2) x (p3 - p2), the opposite of the right-handed
    // (p2 - p1) x (p3 - p1) the callers wind for: so each fan triangle is pushed reversed (else every face is inside out)
    for (let i = 1; i + 1 < pts.length; i++) this.indices.push(base, base + i + 1, base + i);
  }

  get triangles(): number {
    return this.indices.length / 3;
  }
}

type P3 = [number, number, number];

/** The 8 corners of a box -> 6 faces. Corner order: bottom (0..3, counter-clockwise from above), top (4..7). */
function hexahedron(s: Soup, c: readonly P3[]): void {
  s.face([c[4]!, c[5]!, c[6]!, c[7]!]); // top
  s.face([c[3]!, c[2]!, c[1]!, c[0]!]); // bottom
  s.face([c[0]!, c[1]!, c[5]!, c[4]!]);
  s.face([c[1]!, c[2]!, c[6]!, c[5]!]);
  s.face([c[2]!, c[3]!, c[7]!, c[6]!]);
  s.face([c[3]!, c[0]!, c[4]!, c[7]!]);
}

/** Local (u across, v along) -> world for a heading (0 = +Z, + toward +X): u is to the right of the heading. */
function rot(x: number, z: number, heading: number, u: number, v: number): [number, number] {
  const sn = Math.sin(heading);
  const cs = Math.cos(heading);
  return [x + cs * u + sn * v, z - sn * u + cs * v];
}

export function addBox(
  s: Soup,
  x: number,
  y0: number,
  z: number,
  w: number,
  h: number,
  d: number,
  heading: number,
): void {
  const k: [number, number][] = [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [w / 2, d / 2],
    [-w / 2, d / 2],
  ];
  const w3 = (u: number, v: number, y: number): P3 => {
    const [px, pz] = rot(x, z, heading, u, v);
    return [px, y, pz];
  };
  // counter-clockwise seen from above (x right, z toward the viewer's far side): (-,-) (+,-) (+,+) (-,+) is clockwise in x / z
  // handed space, so the order is reversed to keep the outward normals
  const bottom = k.map(([u, v]) => w3(u, v, y0));
  const top = k.map(([u, v]) => w3(u, v, y0 + h));
  hexahedron(s, [bottom[0]!, bottom[3]!, bottom[2]!, bottom[1]!, top[0]!, top[3]!, top[2]!, top[1]!]);
}

export function addGable(
  s: Soup,
  x: number,
  y0: number,
  z: number,
  w: number,
  d: number,
  h: number,
  heading: number,
): void {
  const w3 = (u: number, v: number, y: number): P3 => {
    const [px, pz] = rot(x, z, heading, u, v);
    return [px, y, pz];
  };
  // a gable usually sits on a box whose top is at y0: lift the eaves 2 cm so the two are not one plane (z-fighting)
  y0 += 0.02;
  const a = w3(-w / 2, -d / 2, y0);
  const b = w3(w / 2, -d / 2, y0);
  const c = w3(w / 2, d / 2, y0);
  const e = w3(-w / 2, d / 2, y0);
  const r0 = w3(0, -d / 2, y0 + h);
  const r1 = w3(0, d / 2, y0 + h);
  s.face([a, e, r1, r0]); // left slope
  s.face([b, r0, r1, c]); // right slope
  s.face([a, r0, b]); // gable end (front)
  s.face([e, c, r1]); // gable end (back)
  s.face([a, b, c, e].reverse() as P3[]); // eaves underside
}

export function addCylinder(
  s: Soup,
  x: number,
  y0: number,
  z: number,
  r: number,
  rTop: number,
  h: number,
  sides: number,
): void {
  const ring = (rr: number, y: number): P3[] =>
    Array.from({ length: sides }, (_, i) => {
      const a = (i / sides) * Math.PI * 2;
      return [x + Math.cos(a) * rr, y, z + Math.sin(a) * rr] as P3;
    });
  const lo = ring(r, y0);
  const hi = ring(rTop, y0 + h);
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    // outward normal from the angle (smooth sides look better than faceted ones on a tank)
    const am = ((i + 0.5) / sides) * Math.PI * 2;
    const slope = (r - rTop) / Math.max(h, 1e-6);
    const nl = Math.hypot(1, slope);
    s.face([lo[j]!, lo[i]!, hi[i]!, hi[j]!], [Math.cos(am) / nl, slope / nl, Math.sin(am) / nl]);
  }
  if (rTop > 0.01) s.face([...hi].reverse(), [0, 1, 0]);
  s.face(lo, [0, -1, 0]);
}

/** A square-section beam between two points (width `w` in both cross directions). */
export function addBeam(s: Soup, a: P3, b: P3, w: number): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const l = Math.hypot(dx, dy, dz);
  if (l < 1e-6) return;
  const f: P3 = [dx / l, dy / l, dz / l];
  // a side axis: horizontal and perpendicular to the beam (or x for a vertical one)
  let sx = -f[2];
  let sz = f[0];
  const sl = Math.hypot(sx, sz);
  if (sl < 1e-4) {
    sx = 1;
    sz = 0;
  } else {
    sx /= sl;
    sz /= sl;
  }
  const side: P3 = [sx, 0, sz];
  // up = f x side
  const up: P3 = [f[1] * side[2] - f[2] * side[1], f[2] * side[0] - f[0] * side[2], f[0] * side[1] - f[1] * side[0]];
  const h = w / 2;
  const corner = (p: P3, su: number, sv: number): P3 => [
    p[0] + side[0] * su * h + up[0] * sv * h,
    p[1] + side[1] * su * h + up[1] * sv * h,
    p[2] + side[2] * su * h + up[2] * sv * h,
  ];
  const bottom = [corner(a, -1, -1), corner(a, 1, -1), corner(a, 1, 1), corner(a, -1, 1)];
  const top = [corner(b, -1, -1), corner(b, 1, -1), corner(b, 1, 1), corner(b, -1, 1)];
  // orient the faces outward whatever the handedness of (f, side, up)
  const c = [...bottom, ...top];
  const flip =
    f[0] * (side[1] * up[2] - side[2] * up[1]) +
      f[1] * (side[2] * up[0] - side[0] * up[2]) +
      f[2] * (side[0] * up[1] - side[1] * up[0]) <
    0;
  const order = flip ? [0, 1, 2, 3, 4, 5, 6, 7] : [0, 3, 2, 1, 4, 7, 6, 5];
  hexahedron(
    s,
    order.map((i) => c[i]!),
  );
}

/** Points along a polyline about every `step` metres (a corner is kept): [x, z, tangent x, tangent z]. */
export function resample(line: readonly [number, number][], step: number): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, az] = line[i]!;
    const [bx, bz] = line[i + 1]!;
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 1e-6) continue;
    const n = Math.max(1, Math.ceil(l / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push([ax + (bx - ax) * t, az + (bz - az) * t, (bx - ax) / l, (bz - az) / l]);
    }
  }
  const last = line[line.length - 1];
  const prev = out[out.length - 1];
  if (last && prev) out.push([last[0], last[1], prev[2], prev[3]]);
  return out;
}

export function addStrip(
  s: Soup,
  line: readonly [number, number][],
  width: number,
  lift: number,
  ground: (x: number, z: number) => number,
): void {
  const pts = resample(line, 4);
  const hw = width / 2;
  let prevL: P3 | null = null;
  let prevR: P3 | null = null;
  for (const [x, z, tx, tz] of pts) {
    // right of the direction (tx, tz) in the x / z plane
    const lx = x + tz * hw;
    const lz = z - tx * hw;
    const rx = x - tz * hw;
    const rz = z + tx * hw;
    const L: P3 = [lx, ground(lx, lz) + lift, lz];
    const R: P3 = [rx, ground(rx, rz) + lift, rz];
    if (prevL && prevR) {
      // wind the quad so it faces up whichever way the line runs (a strip wound downward is culled from above: invisible)
      const up = (prevR[2] - prevL[2]) * (R[0] - prevL[0]) - (prevR[0] - prevL[0]) * (R[2] - prevL[2]);
      s.face(up >= 0 ? [prevL, prevR, R, L] : [L, R, prevR, prevL], [0, 1, 0]);
    }
    prevL = L;
    prevR = R;
  }
}

export function addTies(
  s: Soup,
  line: readonly [number, number][],
  every: number,
  len: number,
  w: number,
  h: number,
  lift: number,
  ground: (x: number, z: number) => number,
): void {
  for (const [x, z, tx, tz] of resample(line, every)) {
    const heading = Math.atan2(tx, tz); // along the line
    // the tie lies across the line: its long side is local u, so turn the heading a quarter
    addBox(s, x, ground(x, z) + lift, z, len, h, w, heading);
  }
}

/** Every material's soup for a map's set pieces. */
export function buildSetPieceSoups(
  specs: readonly SetPieceSpec[],
  ground: (x: number, z: number) => number,
): Map<SetPieceMaterial, Soup> {
  const soups = new Map<SetPieceMaterial, Soup>();
  const of = (m: SetPieceMaterial): Soup => {
    let s = soups.get(m);
    if (!s) soups.set(m, (s = new Soup()));
    return s;
  };
  const base = (p: { x: number; z: number; y?: number; abs?: boolean }): number =>
    p.abs ? (p.y ?? 0) : ground(p.x, p.z) + (p.y ?? 0);
  for (const p of specs) {
    switch (p.kind) {
      case "box":
        addBox(of(p.mat), p.x, base(p), p.z, p.w, p.h, p.d, p.heading ?? 0);
        break;
      case "gable":
        addGable(of(p.mat), p.x, base(p), p.z, p.w, p.d, p.h, p.heading ?? 0);
        break;
      case "cylinder":
        addCylinder(of(p.mat), p.x, base(p), p.z, p.r, p.rTop ?? p.r, p.h, p.sides ?? 14);
        break;
      case "beam":
        addBeam(of(p.mat), p.from, p.to, p.w);
        break;
      case "strip":
        addStrip(of(p.mat), p.line, p.width, p.lift ?? 0.1, ground);
        break;
      case "ties":
        addTies(of(p.mat), p.line, p.every, p.len, p.w, p.h, p.lift ?? 0.1, ground);
        break;
    }
  }
  return soups;
}
