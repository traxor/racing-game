// TunnelBuilder: the scene objects of the map's tunnels (docs/PLAN-v8-snow.md WP3).
//
// The terrain is a heightfield and cannot overhang, so Terrain.ts carves a trench along the tunnel and this builds, in it:
//   - the tube: walls and half-elliptic arch following the spline frames (concrete, a dark lower band, emissive lamp
//     fixtures, emergency niches), plus WALL colliders (walls, arch segments: one static compound) so cars, missiles
//     and gatling rays stop at the tube;
//   - the cap: a render mesh over the corridor copying the uncarved ground (Terrain `tunnelGround`), raised where it
//     would dip under the tube; its edges overlap the terrain by a cell and a half and sink below it, which hides the seam;
//   - the portals: faces at both ends that close the gap between the cap and the opening (rock or concrete).
// Headless (`lite`) builds only the colliders. Meshes use plain materials (WebGPU's varying limit); the tube and concrete
// portals are drawn with the barrier material and the cap and rock portals with the terrain's (TrackMaterials).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeBox, PhysicsShapeContainer } from "@babylonjs/core/Physics/v2/physicsShape";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { TunnelSpec } from "../maps/types";
import { CollisionGroup } from "../types";
import type { Terrain } from "./Terrain";
import type { TrackSpline } from "./TrackSpline";
import {
  capHalfWidth,
  tunnelDims,
  tunnelFrameRange,
  tunnelLampFrames,
  tunnelHalfWidth,
  tunnelProfile,
  archHeight,
} from "./Tunnel";
import type { ProfilePoint, TunnelDims } from "./Tunnel";

type V3 = [number, number, number];

export interface TunnelBuilderOptions {
  /** Headless: colliders only. */
  lite?: boolean;
  /** false: no Havok bodies (menu backdrop). Default true. */
  colliders?: boolean;
}

/** Frames per collider slice along the road. */
const SLICE = 6;
/** Frames between visual rows of the tube and of the cap. */
const TUBE_STEP = 2;
const CAP_STEP = 3;
/** Arch segments per half arch: visual, collider. */
const ARCH_VISUAL = 10;
const ARCH_PHYSICS = 4;
/** Lateral spacing of the cap's columns, metres. */
const CAP_COLUMN = 2.5;
/** Cap lift over the terrain in its overlap strip, and how far its outer edge sinks below it. */
const CAP_LIFT = 0.12;
const CAP_SINK = 0.7;
/** The portal faces reach this far below the road surface. */
const PORTAL_FOOT = -0.6;
/** Wall lifts where the dark lower band fades to the wall colour. */
const BAND_TOP = 1.1;
const BAND_FADE = 1.6;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Triangles with normals / uvs / colours; `tri` orients each by a desired side. */
class Geo {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  colored = false;

  vertex(p: V3, n: V3, uv: [number, number], c?: V3): number {
    const i = this.pos.length / 3;
    this.pos.push(p[0], p[1], p[2]);
    this.nrm.push(n[0], n[1], n[2]);
    this.uv.push(uv[0], uv[1]);
    if (c) {
      this.col.push(c[0], c[1], c[2], 1);
      this.colored = true;
    } else this.col.push(1, 1, 1, 1);
    return i;
  }

  /** Triangle (a, b, c) wound so that its front face looks along `desired`. Babylon's front normal of (v0, v1, v2) is
   *  (v0 - v1) x (v2 - v1). */
  tri(a: number, b: number, c: number, desired: V3): void {
    const p = this.pos;
    const ux = p[a * 3]! - p[b * 3]!;
    const uy = p[a * 3 + 1]! - p[b * 3 + 1]!;
    const uz = p[a * 3 + 2]! - p[b * 3 + 2]!;
    const wx = p[c * 3]! - p[b * 3]!;
    const wy = p[c * 3 + 1]! - p[b * 3 + 1]!;
    const wz = p[c * 3 + 2]! - p[b * 3 + 2]!;
    const nx = uy * wz - uz * wy;
    const ny = uz * wx - ux * wz;
    const nz = ux * wy - uy * wx;
    if (nx * nx + ny * ny + nz * nz < 1e-14) return;
    if (nx * desired[0] + ny * desired[1] + nz * desired[2] < 0) this.idx.push(a, c, b);
    else this.idx.push(a, b, c);
  }

  /** Quad between vertices a-b (one edge) and c-d (the opposite edge: a pairs with c, b with d). */
  quad(a: number, b: number, c: number, d: number, desired: V3): void {
    this.tri(a, b, c, desired);
    this.tri(b, d, c, desired);
  }

  build(name: string, scene: Scene, computeNormals = false): Mesh {
    const mesh = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = Float32Array.from(this.pos);
    vd.indices = Uint32Array.from(this.idx);
    vd.uvs = Float32Array.from(this.uv);
    if (this.colored) vd.colors = Float32Array.from(this.col);
    if (computeNormals) {
      const n = new Float32Array(this.pos.length);
      VertexData.ComputeNormals(vd.positions, vd.indices, n);
      vd.normals = n;
    } else vd.normals = Float32Array.from(this.nrm);
    vd.applyToMesh(mesh);
    mesh.isPickable = false;
    return mesh;
  }
}

export class TunnelBuilder {
  /** Tube, niches and concrete portals: dressTrack gives them the barrier material (TrackVisuals.barriers). */
  readonly concrete: Mesh[] = [];
  /** Cap and rock portals: the terrain material (TrackVisuals.tunnelRock). */
  readonly rock: Mesh[] = [];
  readonly shadowCasters: Mesh[] = [];

  private readonly meshes: Mesh[] = [];
  private readonly materials: StandardMaterial[] = [];
  private node: TransformNode | null = null;
  private body: PhysicsBody | null = null;
  private shape: PhysicsShapeContainer | null = null;
  private readonly children: PhysicsShapeBox[] = [];

  constructor(
    private readonly scene: Scene,
    private readonly sp: TrackSpline,
    tunnels: readonly TunnelSpec[],
    private readonly terrain: Terrain,
    private readonly capGround: (x: number, z: number) => number,
    opts: TunnelBuilderOptions = {},
  ) {
    for (const t of tunnels) {
      const dims = tunnelDims(t);
      const { i0, i1 } = tunnelFrameRange(sp, t);
      if (i1 - i0 < 2) continue;
      if (opts.colliders !== false) this.buildColliders(i0, i1, dims);
      if (!opts.lite) {
        this.buildTube(i0, i1, dims);
        this.buildLamps(sp, t, dims);
        this.buildNiches(i0, i1, dims);
        if (dims.building) this.buildShell(i0, i1, dims);
        else this.buildCap(i0, i1, dims);
      }
    }
    if (this.shape && this.body) this.body.shape = this.shape;
  }

  // ------------------------------------------------------------------ frame helpers

  /** World point on frame i (any index, wrapped) at banked lateral `l` and lift `lift` along the banked up vector. */
  private pt(i: number, l: number, lift: number): V3 {
    const sp = this.sp;
    const k = sp.wrap(i);
    return [
      sp.px[k]! + sp.rx[k]! * l + sp.ux[k]! * lift,
      sp.py[k]! + sp.ry[k]! * l + sp.uy[k]! * lift,
      sp.pz[k]! + sp.rz[k]! * l + sp.uz[k]! * lift,
    ];
  }

  /** A direction in the section plane (dl across, dlift up) of frame i as a world vector. */
  private dirAt(i: number, dl: number, dlift: number): V3 {
    const sp = this.sp;
    const k = sp.wrap(i);
    return [sp.rx[k]! * dl + sp.ux[k]! * dlift, sp.ry[k]! * dl + sp.uy[k]! * dlift, sp.rz[k]! * dl + sp.uz[k]! * dlift];
  }

  private upOf(i: number): V3 {
    const sp = this.sp;
    const k = sp.wrap(i);
    return [sp.ux[k]!, sp.uy[k]!, sp.uz[k]!];
  }

  private tangent(i: number): V3 {
    const sp = this.sp;
    const k = sp.wrap(i);
    return [sp.tx[k]!, sp.ty[k]!, sp.tz[k]!];
  }

  private mat(name: string, color: Color3, emissive?: Color3): StandardMaterial {
    const m = new StandardMaterial(name, this.scene);
    m.diffuseColor = color;
    m.specularColor = new Color3(0.04, 0.04, 0.04);
    if (emissive) {
      m.emissiveColor = emissive;
      m.disableLighting = true;
    }
    this.materials.push(m);
    return m;
  }

  private keep(mesh: Mesh, receive = true): Mesh {
    this.meshes.push(mesh);
    mesh.receiveShadows = receive;
    return mesh;
  }

  // ------------------------------------------------------------------ colliders

  /** Walls and arch as boxes along the road, one static compound in the WALL group: per slice of SLICE frames one box per
   *  cross-section segment, pushed outward by the wall thickness. */
  private buildColliders(i0: number, i1: number, d: TunnelDims): void {
    const sp = this.sp;
    if (!this.shape) {
      this.node = new TransformNode("tunnelWalls", this.scene);
      this.body = new PhysicsBody(this.node, PhysicsMotionType.STATIC, false, this.scene);
      this.shape = new PhysicsShapeContainer(this.scene);
      this.shape.filterMembershipMask = CollisionGroup.WALL;
      this.shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    }
    const profileAt = (i: number): ProfilePoint[] =>
      tunnelProfile(tunnelHalfWidth(sp.hw[sp.wrap(i)]!, d), d, ARCH_PHYSICS).filter((p) => p.lift !== 0);
    for (let i = i0; i < i1; i += SLICE) {
      const i2 = Math.min(i1, i + SLICE);
      const a = profileAt(i);
      const b = profileAt(i2);
      for (let j = 0; j + 1 < a.length; j++) {
        const a0 = a[j]!;
        const a1 = a[j + 1]!;
        const b0 = b[j]!;
        const b1 = b[j + 1]!;
        const dl = a1.l - a0.l;
        const dlift = a1.lift - a0.lift;
        const segLen = Math.hypot(dl, dlift);
        if (segLen < 1e-6) continue;
        // outward = away from the axis = -(inward normal); the in-section direction rotated: inward = (dlift, -dl)/len
        const nIn = this.dirAt(i, dlift / segLen, -dl / segLen);
        const mA = this.pt(i, (a0.l + a1.l) / 2, (a0.lift + a1.lift) / 2);
        const mB = this.pt(i2, (b0.l + b1.l) / 2, (b0.lift + b1.lift) / 2);
        const half = d.thickness / 2;
        const centre: V3 = [
          (mA[0] + mB[0]) / 2 - nIn[0] * half,
          (mA[1] + mB[1]) / 2 - nIn[1] * half,
          (mA[2] + mB[2]) / 2 - nIn[2] * half,
        ];
        const along: V3 = [mB[0] - mA[0], mB[1] - mA[1], mB[2] - mA[2]];
        const len = Math.hypot(along[0], along[1], along[2]);
        const segDir = this.dirAt(i, dl / segLen, dlift / segLen);
        this.addBox(
          centre,
          [along[0] / len, along[1] / len, along[2] / len],
          segDir,
          d.thickness,
          segLen + 0.3,
          len * 1.25 + 0.2,
        );
      }
    }
  }

  /** A box collider with its z axis along `dir` and its y axis as close to `up` as possible. */
  private addBox(centre: V3, dir: V3, up: V3, width: number, height: number, length: number): void {
    if (!this.shape) return;
    const z = new Vector3(dir[0], dir[1], dir[2]).normalize();
    const x = Vector3.Cross(new Vector3(up[0], up[1], up[2]), z).normalize();
    const y = Vector3.Cross(z, x).normalize();
    const q = Quaternion.RotationQuaternionFromAxis(x, y, z);
    const box = new PhysicsShapeBox(
      Vector3.Zero(),
      Quaternion.Identity(),
      new Vector3(width, height, length),
      this.scene,
    );
    box.material = { friction: 0.1, restitution: 0.1 };
    box.filterMembershipMask = CollisionGroup.WALL;
    box.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    this.shape.addChild(box, new Vector3(centre[0], centre[1], centre[2]), q);
    this.children.push(box);
  }

  // ------------------------------------------------------------------ tube

  private wallColor(lift: number): V3 {
    const t = Math.max(0, Math.min(1, (lift - BAND_TOP) / (BAND_FADE - BAND_TOP)));
    const g = lerp(0.26, lift > 3.5 ? 0.56 : 0.5, t);
    return [g, g, g * 1.02];
  }

  /** Inner surface: rows of the cross-section along the frames, normals inward, a dark band along the foot. */
  private buildTube(i0: number, i1: number, d: TunnelDims): void {
    const g = new Geo();
    const rows: number[] = [];
    for (let i = i0; i < i1; i += TUBE_STEP) rows.push(i);
    rows.push(i1);
    let prev: number[] | null = null;
    let sAcc = 0;
    for (const i of rows) {
      const W = tunnelHalfWidth(this.sp.hw[this.sp.wrap(i)]!, d);
      const prof = tunnelProfile(W, d, ARCH_VISUAL, [BAND_TOP, BAND_FADE]);
      const v: number[] = [];
      let u = 0;
      for (let j = 0; j < prof.length; j++) {
        const p = prof[j]!;
        if (j > 0) u += Math.hypot(p.l - prof[j - 1]!.l, p.lift - prof[j - 1]!.lift);
        v.push(
          g.vertex(this.pt(i, p.l, p.lift), this.dirAt(i, p.nl, p.nlift), [u / 4, sAcc / 4], this.wallColor(p.lift)),
        );
      }
      if (prev) {
        for (let j = 0; j + 1 < v.length; j++) {
          const p = prof[j]!;
          const q = prof[j + 1]!;
          const nIn = this.dirAt(i, (p.nl + q.nl) / 2, (p.nlift + q.nlift) / 2);
          g.quad(prev[j]!, prev[j + 1]!, v[j]!, v[j + 1]!, nIn);
        }
      }
      prev = v;
      sAcc += TUBE_STEP * this.sp.ds;
    }
    // no sun shadows on the inside of the tube: the CSM would project the trees and rocks over the mountain onto the walls
    const mesh = this.keep(g.build("tunnelTube", this.scene), false);
    mesh.metadata = { noSunShadow: true };
    this.concrete.push(mesh);
    // not a shadow caster either: Environment.addShadowCasters would make it a receiver (the cap above it casts the shadow)
  }

  /** Emissive lamp fixtures on the ceiling every `lampSpacing` metres, one merged mesh. */
  private buildLamps(sp: TrackSpline, t: TunnelSpec, d: TunnelDims): void {
    const g = new Geo();
    for (const i of tunnelLampFrames(sp, t, d)) {
      const W = tunnelHalfWidth(sp.hw[sp.wrap(i)]!, d);
      const y = archHeight(0, W, d) - 0.05;
      this.fixture(g, i, 0, y, 0.55, 1.8);
    }
    if (g.idx.length === 0) return;
    const mesh = this.keep(g.build("tunnelLamps", this.scene), false);
    mesh.material = this.mat("tunnelLampMat", new Color3(0, 0, 0), new Color3(1, 0.92, 0.74));
  }

  /** A flat box fixture (width across, length along the road, 0.1 high) hanging from lift `y` at lateral `l` of frame i. */
  private fixture(g: Geo, i: number, l: number, y: number, width: number, length: number): void {
    const k = this.sp.wrap(i);
    const t = this.tangent(i);
    const hw = width / 2;
    const hl = length / 2;
    const c = this.pt(i, l, y);
    const r: V3 = [this.sp.rx[k]!, this.sp.ry[k]!, this.sp.rz[k]!];
    const up: V3 = [this.sp.ux[k]!, this.sp.uy[k]!, this.sp.uz[k]!];
    const corner = (sx: number, sy: number, sz: number): V3 => [
      c[0] + r[0] * hw * sx + up[0] * 0.1 * sy + t[0] * hl * sz,
      c[1] + r[1] * hw * sx + up[1] * 0.1 * sy + t[1] * hl * sz,
      c[2] + r[2] * hw * sx + up[2] * 0.1 * sy + t[2] * hl * sz,
    ];
    const face = (a: V3, b: V3, c2: V3, d2: V3, n: V3): void => {
      const va = g.vertex(a, n, [0, 0]);
      const vb = g.vertex(b, n, [1, 0]);
      const vc = g.vertex(c2, n, [0, 1]);
      const vd = g.vertex(d2, n, [1, 1]);
      g.quad(va, vb, vc, vd, n);
    };
    const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];
    face(corner(-1, -1, -1), corner(1, -1, -1), corner(-1, -1, 1), corner(1, -1, 1), neg(up)); // underside
    face(corner(-1, 1, -1), corner(1, 1, -1), corner(-1, 1, 1), corner(1, 1, 1), up);
    face(corner(1, -1, -1), corner(1, -1, 1), corner(1, 1, -1), corner(1, 1, 1), r);
    face(corner(-1, -1, -1), corner(-1, -1, 1), corner(-1, 1, -1), corner(-1, 1, 1), neg(r));
    face(corner(-1, -1, 1), corner(1, -1, 1), corner(-1, 1, 1), corner(1, 1, 1), t);
    face(corner(-1, -1, -1), corner(1, -1, -1), corner(-1, 1, -1), corner(1, 1, -1), neg(t));
  }

  /** Emergency niches every ~60 m, alternating sides: dark recessed-looking panels on the wall (decor). */
  private buildNiches(i0: number, i1: number, d: TunnelDims): void {
    const sp = this.sp;
    const g = new Geo();
    const every = Math.max(1, Math.round(60 / sp.ds));
    const half = 0.65;
    let side = -1;
    for (let i = i0 + every; i < i1 - 8; i += every) {
      const W = tunnelHalfWidth(sp.hw[sp.wrap(i)]!, d);
      const l = side * (W - 0.03);
      const nrm = this.dirAt(i, -side, 0);
      const dark: V3 = [0.07, 0.07, 0.075];
      const frame: V3 = [0.5, 0.5, 0.2];
      const panel = (w: number, lo: number, hi: number, col: V3, lOff: number): void => {
        const a = g.vertex(this.pt(i - Math.round(w / sp.ds), l + lOff, lo), nrm, [0, 0], col);
        const b = g.vertex(this.pt(i + Math.round(w / sp.ds), l + lOff, lo), nrm, [1, 0], col);
        const c = g.vertex(this.pt(i - Math.round(w / sp.ds), l + lOff, hi), nrm, [0, 1], col);
        const e = g.vertex(this.pt(i + Math.round(w / sp.ds), l + lOff, hi), nrm, [1, 1], col);
        g.quad(a, b, c, e, nrm);
      };
      panel(half + 0.12, 0.2, 2.75, frame, 0);
      panel(half, 0.3, 2.65, dark, -side * 0.015);
      side = -side;
    }
    if (g.idx.length === 0) return;
    const mesh = this.keep(g.build("tunnelNiches", this.scene), false);
    mesh.metadata = { noSunShadow: true };
    this.concrete.push(mesh);
  }

  // ------------------------------------------------------------------ building shell (TunnelSpec.build "building")

  /** Wall bands of a building's outer face: [lift from, lift to, colour], bottom to the roof edge. */
  private shellBands(d: TunnelDims, edge: number): [number, number, V3][] {
    if (d.look === "terminal") {
      return [
        [-0.4, 1.1, [0.5, 0.5, 0.5]],
        [1.1, d.height - 1.4, [0.16, 0.24, 0.32]], // the glass front
        [d.height - 1.4, edge, [0.9, 0.9, 0.88]],
      ];
    }
    if (d.look === "arcade") {
      return [
        [-0.4, 0.9, [0.42, 0.42, 0.44]],
        [0.9, d.height - 0.8, [0.22, 0.34, 0.5]],
        [d.height - 0.8, edge, [0.7, 0.7, 0.72]],
      ];
    }
    // hangar: pale cladding with a dark skirt and a red stripe
    return [
      [-0.4, 1.0, [0.38, 0.38, 0.4]],
      [1.0, d.height * 0.55, [0.8, 0.82, 0.84]],
      [d.height * 0.55, d.height * 0.55 + 0.35, [0.62, 0.2, 0.18]],
      [d.height * 0.55 + 0.35, edge, [0.84, 0.86, 0.88]],
    ];
  }

  /** The outer shell of a building tunnel: two outer walls in colour bands, a roof slab with a small overhang and the
   *  two end faces (the wall columns beside the opening and the header over it). One merged vertex-coloured mesh. */
  private buildShell(i0: number, i1: number, d: TunnelDims): void {
    const sp = this.sp;
    const T = TUNING.track.tunnel;
    const g = new Geo();
    const roofTop = d.height + T.buildingRoofM;
    const edgeTop = roofTop - 0.45;
    const over = T.buildingOverhangM;
    const rows: number[] = [];
    for (let i = i0; i < i1; i += 4) rows.push(i);
    rows.push(i1);
    const bands = this.shellBands(d, edgeTop);
    const roofCol: V3 = d.look === "terminal" ? [0.78, 0.78, 0.8] : [0.6, 0.62, 0.64];
    const under: V3 = [0.5, 0.5, 0.5];
    const strip = (
      ia: number,
      ib: number,
      la: number,
      lb: number,
      ya: number,
      yb: number,
      n: V3,
      col: V3,
      sa: number,
      sb: number,
    ): void => {
      const a = g.vertex(this.pt(ia, la, ya), n, [sa / 4, ya / 4], col);
      const b = g.vertex(this.pt(ia, la, yb), n, [sa / 4, yb / 4], col);
      const c = g.vertex(this.pt(ib, lb, ya), n, [sb / 4, ya / 4], col);
      const e = g.vertex(this.pt(ib, lb, yb), n, [sb / 4, yb / 4], col);
      g.quad(a, b, c, e, n);
    };
    let sAcc = 0;
    for (let r = 0; r + 1 < rows.length; r++) {
      const ia = rows[r]!;
      const ib = rows[r + 1]!;
      const sNext = sAcc + (ib - ia) * sp.ds;
      const Wa = tunnelHalfWidth(sp.hw[sp.wrap(ia)]!, d) + d.thickness;
      const Wb = tunnelHalfWidth(sp.hw[sp.wrap(ib)]!, d) + d.thickness;
      const up = this.upOf(ia);
      const down: V3 = [-up[0], -up[1], -up[2]];
      for (const side of [-1, 1]) {
        const out = this.dirAt(ia, side, 0);
        for (const [y0, y1, col] of bands) strip(ia, ib, side * Wa, side * Wb, y0, y1, out, col, sAcc, sNext);
        // the underside of the overhang (faces down) and its edge face
        const a0 = g.vertex(this.pt(ia, side * Wa, edgeTop), down, [0, 0], under);
        const a1 = g.vertex(this.pt(ia, side * (Wa + over), edgeTop), down, [0, 1], under);
        const b0 = g.vertex(this.pt(ib, side * Wb, edgeTop), down, [1, 0], under);
        const b1 = g.vertex(this.pt(ib, side * (Wb + over), edgeTop), down, [1, 1], under);
        g.quad(a0, a1, b0, b1, down);
        strip(ia, ib, side * (Wa + over), side * (Wb + over), edgeTop, roofTop, out, [0.86, 0.86, 0.86], sAcc, sNext);
      }
      const r0 = g.vertex(this.pt(ia, -(Wa + over), roofTop), up, [0, 0], roofCol);
      const r1 = g.vertex(this.pt(ia, Wa + over, roofTop), up, [1, 0], roofCol);
      const r2 = g.vertex(this.pt(ib, -(Wb + over), roofTop), up, [0, 1], roofCol);
      const r3 = g.vertex(this.pt(ib, Wb + over, roofTop), up, [1, 1], roofCol);
      g.quad(r0, r1, r2, r3, up);
      sAcc = sNext;
    }
    // end faces
    const wallCol: V3 = [0.78, 0.8, 0.82];
    const lintel: V3 =
      d.look === "hangar" ? [0.22, 0.22, 0.25] : d.look === "terminal" ? [0.2, 0.28, 0.36] : [0.3, 0.38, 0.5];
    // the lintel band stops at the roof edge: above edgeTop it would poke through the roof and its wall face would fold back
    // over it in the same plane (z-fighting)
    const lintelTop = Math.min(d.height + 1.4, edgeTop);
    for (const [i, sign] of [
      [i0, -1],
      [i1, 1],
    ] as const) {
      const t = this.tangent(i);
      const n: V3 = [t[0] * sign, t[1] * sign, t[2] * sign];
      const W = tunnelHalfWidth(sp.hw[sp.wrap(i)]!, d);
      const WO = W + d.thickness;
      const face = (la: number, lb: number, ya: number, yb: number, yc: number, yd: number, col: V3): void => {
        // a quad between lateral la (lifts ya..yb) and lateral lb (lifts yc..yd)
        const a = g.vertex(this.pt(i, la, ya), n, [0, 0], col);
        const b = g.vertex(this.pt(i, la, yb), n, [0, 1], col);
        const c = g.vertex(this.pt(i, lb, yc), n, [1, 0], col);
        const e = g.vertex(this.pt(i, lb, yd), n, [1, 1], col);
        g.quad(a, b, c, e, n);
      };
      for (const side of [-1, 1]) face(side * W, side * WO, -0.4, edgeTop, -0.4, edgeTop, wallCol);
      const arch = tunnelProfile(W, d, ARCH_VISUAL).filter((p) => p.lift >= d.wallH - 1e-6);
      for (let k = 0; k + 1 < arch.length; k++) {
        const p = arch[k]!;
        const q = arch[k + 1]!;
        face(p.l, q.l, p.lift, lintelTop, q.lift, lintelTop, lintel);
        if (edgeTop - lintelTop > 0.01) face(p.l, q.l, lintelTop, edgeTop, lintelTop, edgeTop, wallCol);
      }
    }
    const mesh = this.keep(g.build("buildingShell", this.scene));
    this.concrete.push(mesh);
    this.shadowCasters.push(mesh);
  }

  // ------------------------------------------------------------------ cap and portals

  /** Cap height at lateral `l` of frame i (world y): the uncarved ground, a hair above it in the overlap strip and
   *  sinking below it at the outer edge; never less than the tube's shell plus the cover over it. */
  private capTop(i: number, l: number, d: TunnelDims, W: number, Lc: number): number {
    const p = this.pt(i, l, 0);
    const ground = this.capGround(p[0], p[2]);
    const edge = Math.max(0, Math.min(1, (Math.abs(l) - (Lc - this.terrain.cell)) / this.terrain.cell));
    const lifted = ground + CAP_LIFT - (CAP_LIFT + CAP_SINK) * edge;
    // the shell over the wall top / arch (flat beyond the wall over the wall's thickness)
    const lat = Math.min(Math.abs(l), W);
    const need =
      Math.abs(l) <= W + d.thickness + 1
        ? p[1] + archHeight(lat, W, d) + TUNING.track.tunnel.shellThickness + TUNING.track.tunnel.capCover
        : -Infinity;
    return Math.max(lifted, need);
  }

  private buildCap(i0: number, i1: number, d: TunnelDims): void {
    const sp = this.sp;
    const cell = this.terrain.cell;
    const rows: number[] = [];
    for (let i = i0; i < i1; i += CAP_STEP) rows.push(i);
    rows.push(i1);
    const up: V3 = [0, 1, 0];
    const cap = new Geo();
    const rockFaces: Geo[] = [new Geo(), new Geo()];
    const concreteFaces = d.portal === "concrete";
    let prev: number[] | null = null;
    let sAcc = 0;
    for (const i of rows) {
      const hw = sp.hw[sp.wrap(i)]!;
      const W = tunnelHalfWidth(hw, d);
      const Lc = capHalfWidth(hw, d, cell);
      const n = Math.max(2, Math.ceil((2 * Lc) / CAP_COLUMN));
      const ls: number[] = [];
      for (let c = 0; c <= n; c++) ls.push(-Lc + (2 * Lc * c) / n);
      const v: number[] = [];
      for (const l of ls) {
        const p = this.pt(i, l, 0);
        v.push(cap.vertex([p[0], this.capTop(i, l, d, W, Lc), p[2]], up, [l / 4, sAcc / 4]));
      }
      if (prev && prev.length === v.length) {
        for (let c = 0; c + 1 < v.length; c++) cap.quad(prev[c]!, prev[c + 1]!, v[c]!, v[c + 1]!, up);
      }
      prev = v;
      sAcc += CAP_STEP * sp.ds;
      if (i === i0) this.buildPortal(rockFaces[0]!, i, d, W, Lc, ls, -1);
      if (i === i1) this.buildPortal(rockFaces[1]!, i, d, W, Lc, ls, 1);
    }
    const capMesh = this.keep(cap.build("tunnelCap", this.scene, true));
    this.rock.push(capMesh);
    this.shadowCasters.push(capMesh);
    for (const [k, f] of rockFaces.entries()) {
      if (f.idx.length === 0) continue;
      const mesh = this.keep(f.build(`tunnelPortal${k}`, this.scene));
      (concreteFaces ? this.concrete : this.rock).push(mesh);
      this.shadowCasters.push(mesh);
    }
  }

  /** The face at a tunnel end: the area between the opening (walls and arch of the cross-section) and the cap's end edge,
   *  and beside the walls down to the trench floor. `dirSign` -1: the entrance (faces back along the road), +1: the exit. */
  private buildPortal(g: Geo, i: number, d: TunnelDims, W: number, Lc: number, ls: number[], dirSign: number): void {
    const t = this.tangent(i);
    const n: V3 = [t[0] * dirSign, t[1] * dirSign, t[2] * dirSign];
    interface Station {
      l: number;
      bottom: number;
    }
    const stations: Station[] = [];
    for (const l of ls) if (l < -W - 1e-6) stations.push({ l, bottom: PORTAL_FOOT });
    stations.push({ l: -W, bottom: PORTAL_FOOT });
    const arch = tunnelProfile(W, d, ARCH_VISUAL).filter((p) => p.lift >= d.wallH - 1e-6);
    for (const p of arch) stations.push({ l: p.l, bottom: p.lift });
    stations.push({ l: W, bottom: PORTAL_FOOT });
    for (const l of ls) if (l > W + 1e-6) stations.push({ l, bottom: PORTAL_FOOT });
    const bottomV: number[] = [];
    const topV: number[] = [];
    for (const s of stations) {
      const pb = this.pt(i, s.l, s.bottom);
      const pt0 = this.pt(i, s.l, 0);
      const top = this.capTop(i, s.l, d, W, Lc);
      bottomV.push(g.vertex(pb, n, [s.l / 4, s.bottom / 4]));
      topV.push(g.vertex([pt0[0], top, pt0[2]], n, [s.l / 4, top / 4]));
    }
    // the wall columns of the opening (-W and W) appear twice (floor and springline): the quad between them has no area
    for (let k = 0; k + 1 < stations.length; k++) g.quad(bottomV[k]!, topV[k]!, bottomV[k + 1]!, topV[k + 1]!, n);
  }

  dispose(): void {
    this.body?.dispose();
    this.shape?.dispose();
    for (const c of this.children) c.dispose();
    this.node?.dispose();
    for (const m of this.meshes) m.dispose();
    for (const m of this.materials) m.dispose();
    this.children.length = 0;
    this.meshes.length = 0;
    this.materials.length = 0;
    this.concrete.length = 0;
    this.rock.length = 0;
    this.shadowCasters.length = 0;
    this.body = null;
    this.shape = null;
    this.node = null;
  }
}
