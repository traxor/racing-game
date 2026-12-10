// MeshData: tiny indexed-geometry builder (positions/normals/uvs/colours) used by the procedural
// scenery. Pure maths + Babylon VertexData; no scene needed until toMesh.
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";

export type V3 = [number, number, number];

export const v3 = {
  add: (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a: V3): number => Math.hypot(a[0], a[1], a[2]),
  norm: (a: V3): V3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  lerp: (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
};

/** Seeded RNG (mulberry32). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class MeshData {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  colors: number[] = [];
  indices: number[] = [];

  get triangles(): number {
    return this.indices.length / 3;
  }

  vertex(p: V3, n: V3, u: number, v: number, shade = 1, tint: V3 = [1, 1, 1]): number {
    const i = this.positions.length / 3;
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.uvs.push(u, v);
    this.colors.push(tint[0] * shade, tint[1] * shade, tint[2] * shade, 1);
    return i;
  }

  tri(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d);
  }

  /**
   * Tube along a polyline with per-point radius. Open ends are closed by shrinking the last ring
   * to a point when `cap` is set. `uRange`/`vRange` map the tube into a texture rectangle.
   */
  tube(
    points: readonly V3[],
    radii: readonly number[],
    sides: number,
    uRange: [number, number],
    vRange: [number, number],
    shade: (t: number, a: number) => number = () => 1,
    cap = false,
  ): void {
    const base = this.positions.length / 3;
    const n = points.length;
    let prevN: V3 = [0, 0, 1];
    for (let i = 0; i < n; i++) {
      const p = points[i]!;
      const next = points[Math.min(i + 1, n - 1)]!;
      const prev = points[Math.max(i - 1, 0)]!;
      const t = v3.norm(v3.sub(next, prev));
      // parallel-transported frame
      let side = v3.cross(t, prevN);
      if (v3.len(side) < 1e-4) side = v3.cross(t, [1, 0, 0]);
      side = v3.norm(side);
      const nrm = v3.norm(v3.cross(side, t));
      prevN = nrm;
      for (let s = 0; s <= sides; s++) {
        const a = (s / sides) * Math.PI * 2;
        const dir = v3.add(v3.scale(side, Math.cos(a)), v3.scale(nrm, Math.sin(a)));
        const pos = v3.add(p, v3.scale(dir, radii[i]!));
        const tt = i / (n - 1);
        this.vertex(
          pos,
          dir,
          uRange[0] + (uRange[1] - uRange[0]) * (s / sides),
          vRange[0] + (vRange[1] - vRange[0]) * tt,
          shade(tt, s / sides),
        );
      }
    }
    const ring = sides + 1;
    for (let i = 0; i < n - 1; i++) {
      for (let s = 0; s < sides; s++) {
        const a = base + i * ring + s;
        const b = a + 1;
        const c = a + ring + 1;
        const d = a + ring;
        // CCW seen from outside
        this.tri(a, c, b);
        this.tri(a, d, c);
      }
    }
    if (cap) {
      const last = points[n - 1]!;
      const tip = this.vertex(
        v3.add(last, v3.scale(v3.norm(v3.sub(last, points[n - 2]!)), radii[n - 1]! * 0.8)),
        v3.norm(v3.sub(last, points[n - 2]!)),
        (uRange[0] + uRange[1]) / 2,
        vRange[1],
        shade(1, 0),
      );
      const r0 = base + (n - 1) * ring;
      for (let s = 0; s < sides; s++) this.tri(r0 + s, tip, r0 + s + 1);
    }
  }

  /** Flat card: corners given in order base-left, base-right, tip-right, tip-left; uv rect (u0,v0)-(u1,v1). */
  card(
    bl: V3,
    br: V3,
    tr: V3,
    tl: V3,
    uv: { u0: number; v0: number; u1: number; v1: number; flip?: boolean },
    normalAt: (p: V3) => V3,
    shadeAt: (p: V3, tip: boolean) => number,
    tint: V3 = [1, 1, 1],
  ): void {
    const { u0, v0, u1, v1, flip } = uv;
    const ua = flip ? u1 : u0;
    const ub = flip ? u0 : u1;
    const i0 = this.vertex(bl, normalAt(bl), ua, v0, shadeAt(bl, false), tint);
    const i1 = this.vertex(br, normalAt(br), ub, v0, shadeAt(br, false), tint);
    const i2 = this.vertex(tr, normalAt(tr), ub, v1, shadeAt(tr, true), tint);
    const i3 = this.vertex(tl, normalAt(tl), ua, v1, shadeAt(tl, true), tint);
    this.quad(i0, i1, i2, i3);
  }

  toMesh(name: string, scene: Scene): Mesh {
    const mesh = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = this.positions;
    vd.normals = this.normals;
    vd.uvs = this.uvs;
    vd.colors = this.colors;
    vd.indices = this.indices;
    vd.applyToMesh(mesh);
    mesh.isPickable = false;
    return mesh;
  }
}
