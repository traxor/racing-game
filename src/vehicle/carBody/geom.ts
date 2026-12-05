// Geometry helpers for the procedural car body: lofted ribbons with auto-orientation, convex solids, lathes.
// All meshes are built without a material or parent; callers merge them per material.
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";

export type Row = readonly number[];

/** Piecewise-linear lookup over rows whose first column is z (sorted descending). Returns the full interpolated row. */
export function sample(rows: readonly Row[], z: number): number[] {
  if (z >= rows[0]![0]!) return [...rows[0]!];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1]!;
    const b = rows[i]!;
    if (z >= b[0]!) {
      const t = (z - b[0]!) / (a[0]! - b[0]!);
      return a.map((v, k) => b[k]! + (v - b[k]!) * t);
    }
  }
  return [...rows[rows.length - 1]!];
}

export type OutwardFn = (p: Vector3) => Vector3;

/** Sum of sign(normal . outward(position)) over the vertices: > 0 when the normals mostly point outwards. */
function outwardScore(m: Mesh, outward: OutwardFn): number {
  const pos = m.getVerticesData(VertexBuffer.PositionKind)!;
  const nor = m.getVerticesData(VertexBuffer.NormalKind)!;
  let score = 0;
  const p = new Vector3();
  for (let i = 0; i < pos.length / 3; i++) {
    p.set(pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!);
    const o = outward(p);
    const d = o.x * nor[i * 3]! + o.y * nor[i * 3 + 1]! + o.z * nor[i * 3 + 2]!;
    score += Math.sign(d);
  }
  return score;
}

/** Lofted ribbon; the winding is chosen so that the normals point along `outward` for most vertices. */
export function ribbon(name: string, paths: Vector3[][], closePath: boolean, scene: Scene, outward: OutwardFn): Mesh {
  const build = (side: number): Mesh =>
    MeshBuilder.CreateRibbon(name, { pathArray: paths, closePath, sideOrientation: side }, scene);
  let m = build(Mesh.FRONTSIDE);
  if (outwardScore(m, outward) < 0) {
    m.dispose();
    m = build(Mesh.BACKSIDE);
  }
  return m;
}

/** Flat-shaded convex solid from planar convex faces (any winding: each face is oriented away from the solid's centre). */
export function solid(name: string, scene: Scene, faces: Vector3[][]): Mesh {
  const c = new Vector3();
  let count = 0;
  for (const f of faces)
    for (const p of f) {
      c.addInPlace(p);
      count++;
    }
  c.scaleInPlace(1 / count);
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const f of faces) {
    // Newell normal
    const n = new Vector3();
    const fc = new Vector3();
    for (let i = 0; i < f.length; i++) {
      const a = f[i]!;
      const b = f[(i + 1) % f.length]!;
      n.x += (a.y - b.y) * (a.z + b.z);
      n.y += (a.z - b.z) * (a.x + b.x);
      n.z += (a.x - b.x) * (a.y + b.y);
      fc.addInPlace(a);
    }
    fc.scaleInPlace(1 / f.length);
    if (n.lengthSquared() < 1e-14) continue;
    n.normalize();
    if (Vector3.Dot(n, fc.subtract(c)) < 0) n.scaleInPlace(-1);
    const base = positions.length / 3;
    for (const p of f) {
      positions.push(p.x, p.y, p.z);
      normals.push(n.x, n.y, n.z);
    }
    for (let i = 1; i < f.length - 1; i++) {
      const a = f[0]!;
      const b = f[i]!;
      const cc = f[i + 1]!;
      // Babylon front face: (a - b) x (c - b) points towards the viewer
      const flip = Vector3.Dot(Vector3.Cross(a.subtract(b), cc.subtract(b)), n) < 0;
      const ib = flip ? i + 1 : i;
      const ic = flip ? i : i + 1;
      indices.push(base, base + ib, base + ic);
    }
  }
  const m = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = normals;
  vd.uvs = new Array((positions.length / 3) * 2).fill(0); // merging needs the same attribute set as the builder meshes
  vd.indices = indices;
  vd.applyToMesh(m);
  return m;
}

/** Hexahedron from two quads: p[0..3] and p[4..7] (p[i + 4] sits "above" p[i]). */
export function hexa(name: string, scene: Scene, p: Vector3[]): Mesh {
  return solid(name, scene, [
    [p[0]!, p[1]!, p[2]!, p[3]!],
    [p[4]!, p[5]!, p[6]!, p[7]!],
    [p[0]!, p[1]!, p[5]!, p[4]!],
    [p[1]!, p[2]!, p[6]!, p[5]!],
    [p[2]!, p[3]!, p[7]!, p[6]!],
    [p[3]!, p[0]!, p[4]!, p[7]!],
  ]);
}

/** Convex polygon (coplanar points) extruded along `d`. */
export function prism(name: string, scene: Scene, base: Vector3[], d: Vector3): Mesh {
  const top = base.map((p) => p.add(d));
  const faces: Vector3[][] = [base, top];
  for (let i = 0; i < base.length; i++) {
    const j = (i + 1) % base.length;
    faces.push([base[i]!, base[j]!, top[j]!, top[i]!]);
  }
  return solid(name, scene, faces);
}

/** Tapered rectangular beam from `a` to `b`: half widths (across x) and half depths (perpendicular, in the YZ plane). */
export function beam(
  name: string,
  scene: Scene,
  a: Vector3,
  b: Vector3,
  hx0: number,
  hv0: number,
  hx1 = hx0,
  hv1 = hv0,
): Mesh {
  const dir = b.subtract(a).normalize();
  const ux = new Vector3(1, 0, 0);
  let v = Vector3.Cross(dir, ux);
  if (v.lengthSquared() < 1e-8) v = new Vector3(0, 0, 1);
  v.normalize();
  const corner = (c: Vector3, hx: number, hv: number, sx: number, sv: number): Vector3 =>
    c.add(ux.scale(sx * hx)).add(v.scale(sv * hv));
  return hexa(name, scene, [
    corner(a, hx0, hv0, -1, -1),
    corner(a, hx0, hv0, 1, -1),
    corner(a, hx0, hv0, 1, 1),
    corner(a, hx0, hv0, -1, 1),
    corner(b, hx1, hv1, -1, -1),
    corner(b, hx1, hv1, 1, -1),
    corner(b, hx1, hv1, 1, 1),
    corner(b, hx1, hv1, -1, 1),
  ]);
}

/** Axis-aligned box centred at (x, y, z) with optional rotation about X (tilt along z/y) and Y (yaw). */
export function box(
  name: string,
  scene: Scene,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
): Mesh {
  const m = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, 0);
  return m;
}

/** Surface of revolution around Y; `shape` is (radius, y) and orientation is derived from the profile's winding. */
export function lathe(name: string, scene: Scene, shape: [number, number][], tessellation: number): Mesh {
  let area = 0;
  for (let i = 0; i < shape.length; i++) {
    const [x0, y0] = shape[i]!;
    const [x1, y1] = shape[(i + 1) % shape.length]!;
    area += x0 * y1 - x1 * y0;
  }
  // clockwise in (radius right, y up) = negative area = outward normals need BACKSIDE
  const side = area < 0 ? Mesh.BACKSIDE : Mesh.FRONTSIDE;
  return MeshBuilder.CreateLathe(
    name,
    { shape: shape.map(([r, y]) => new Vector3(r, y, 0)), tessellation, sideOrientation: side },
    scene,
  );
}

export function merge(name: string, parts: Mesh[]): Mesh | null {
  if (parts.length === 0) return null;
  for (const p of parts) p.computeWorldMatrix(true);
  const m = Mesh.MergeMeshes(parts, true, true)!;
  m.name = name;
  return m;
}
