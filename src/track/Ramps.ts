// Ramps: the map's jump ramps as scene objects (docs/PLAN-v3-maps.md WP3). Each ramp is a rigid convex solid in its
// lip's road frame (src/track/rampFlight.ts: RampFrame, rampProfile): a kicker is a wedge rising to `height` at the lip,
// a table a run-up, a flat top and a down slope. Collider: one static Havok convex hull per ramp in the GROUND group,
// marked as a ramp (and road) body, identical headless and in the browser. Visuals (browser only): asphalt top (the
// road material once dressTrack runs), yellow/black hazard stripes along the lip / crest and side edges, concrete
// sides. Plain StandardMaterials, no vertex colours or custom shader code (WebGPU varying limit).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeConvexHull } from "@babylonjs/core/Physics/v2/physicsShape";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { CollisionGroup } from "../types";
import { RAMP_BASE_SINK, rampExtent, rampLocalToWorld, rampProfile } from "./rampFlight";
import type { RampFrame } from "./rampFlight";
import { markRampBody } from "./RoadSurface";

export interface RampsOptions {
  /** Headless: colliders only (no visual meshes or materials). */
  lite?: boolean;
  /** false: no Havok bodies (menu backdrop). Default true. */
  colliders?: boolean;
}

type V3 = [number, number, number];

/** Road friction (TrackBuilder's road collider). */
const FRICTION = 0.8;
/** Hazard paint: stripe period along a band (one yellow + one black), band widths, stripe slant, lift off the top. */
const STRIPE_PERIOD = 0.7;
const SIDE_BAND = 0.3;
const LIP_BAND = 0.45;
const STRIPE_SLANT = 1;
const PAINT_LIFT = 0.012;
/** The run-up band starts this far up the ramp, where the top is clear of the road surface. */
const FRONT_BAND_START = 0.35;

/** Corners of the ramp's side profile in (a, h), counter-clockwise from the base under the run-up start. */
function profilePolygon(fr: RampFrame): [number, number][] {
  const spec = fr.spec;
  const [a0, a1] = rampExtent(spec);
  const pts: [number, number][] = [[a0, -RAMP_BASE_SINK]];
  const kinks = spec.kind === "table" ? [a0, 0, spec.top ?? TUNING.ramps.tableTop, a1] : [a0, 0];
  for (const a of kinks) pts.push([a, rampProfile(spec, a)!]);
  pts.push([a1, -RAMP_BASE_SINK]);
  return pts;
}

/** Collects flat-shaded triangles; each triangle is wound so Babylon's face normal points along `desired`. */
class Tris {
  readonly pos: number[] = [];
  readonly idx: number[] = [];
  readonly uv: number[] = [];

  /** Convex polygon (world points) as a fan, facing `desired`. */
  poly(pts: V3[], desired: V3, uvs?: [number, number][]): void {
    if (pts.length < 3) return;
    const base = this.pos.length / 3;
    pts.forEach((p, i) => {
      this.pos.push(p[0], p[1], p[2]);
      const t = uvs?.[i] ?? [0, 0];
      this.uv.push(t[0], t[1]);
    });
    for (let k = 1; k < pts.length - 1; k++) {
      // Babylon's face normal is (p1 - p2) x (p3 - p2) for the triangle (p1, p2, p3)
      const p1 = pts[0]!;
      const p2 = pts[k]!;
      const p3 = pts[k + 1]!;
      const u = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]];
      const w = [p3[0] - p2[0], p3[1] - p2[1], p3[2] - p2[2]];
      const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
      const flip = n[0]! * desired[0] + n[1]! * desired[1] + n[2]! * desired[2] < 0;
      if (flip) this.idx.push(base, base + k + 1, base + k);
      else this.idx.push(base, base + k, base + k + 1);
    }
  }

  build(name: string, scene: Scene): Mesh | null {
    if (this.idx.length === 0) return null;
    const mesh = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = Float32Array.from(this.pos);
    vd.indices = Uint32Array.from(this.idx);
    vd.uvs = Float32Array.from(this.uv);
    const normals: number[] = [];
    VertexData.ComputeNormals(this.pos, this.idx, normals);
    vd.normals = Float32Array.from(normals);
    vd.applyToMesh(mesh);
    return mesh;
  }
}

/** Clips a convex polygon in (u, v) to umin <= u <= umax (Sutherland-Hodgman, two half-planes). */
function clipU(poly: [number, number][], umin: number, umax: number): [number, number][] {
  const clip = (pts: [number, number][], keep: (u: number) => boolean, edge: number): [number, number][] => {
    const out: [number, number][] = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      const q = pts[(i + 1) % pts.length]!;
      const pin = keep(p[0]);
      const qin = keep(q[0]);
      if (pin) out.push(p);
      if (pin !== qin) {
        const t = (edge - p[0]) / (q[0] - p[0]);
        out.push([edge, p[1] + (q[1] - p[1]) * t]);
      }
    }
    return out;
  };
  return clip(
    clip(poly, (u) => u >= umin, umin),
    (u) => u <= umax,
    umax,
  );
}

export class Ramps {
  /** Visual meshes (empty headless). */
  readonly meshes: Mesh[] = [];
  /** The asphalt tops: dressTrack gives them the road material (TrackVisuals.ramps). */
  readonly tops: Mesh[] = [];
  /** Meshes that cast shadows. */
  readonly shadowCasters: Mesh[] = [];
  private readonly hullMeshes: Mesh[] = [];
  private readonly bodies: PhysicsBody[] = [];
  private readonly shapes: PhysicsShapeConvexHull[] = [];
  private readonly materials: StandardMaterial[] = [];

  constructor(
    private readonly scene: Scene,
    frames: readonly RampFrame[],
    opts: RampsOptions = {},
  ) {
    if (frames.length === 0) return;
    if (opts.colliders !== false) frames.forEach((fr, i) => this.buildCollider(fr, i));
    if (!opts.lite) this.buildVisuals(frames);
  }

  private buildCollider(fr: RampFrame, i: number): void {
    const prof = profilePolygon(fr);
    const w = fr.spec.width / 2;
    const pos: number[] = [];
    for (const l of [-w, w]) for (const [a, h] of prof) pos.push(...rampLocalToWorld(fr, a, l, h));
    // a point cloud is enough for the hull; one degenerate triangle keeps the mesh valid
    const mesh = new Mesh(`rampHull${i}`, this.scene);
    const vd = new VertexData();
    vd.positions = Float32Array.from(pos);
    vd.indices = Uint32Array.from([0, 1, 2]);
    vd.applyToMesh(mesh);
    mesh.rotationQuaternion = Quaternion.Identity();
    mesh.isVisible = false;
    mesh.isPickable = false;
    const body = new PhysicsBody(mesh, PhysicsMotionType.STATIC, false, this.scene);
    const shape = new PhysicsShapeConvexHull(mesh, this.scene);
    shape.material = { friction: FRICTION, restitution: 0 };
    shape.filterMembershipMask = CollisionGroup.GROUND;
    shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    body.shape = shape;
    markRampBody(body);
    this.hullMeshes.push(mesh);
    this.bodies.push(body);
    this.shapes.push(shape);
  }

  /** StandardMaterial like TrackBuilder's (a PBRMaterial registers a scene-level BRDF observer that outlives the track:
   *  lifecycle check). The top gets the road's PBR material from dressTrack. */
  private mat(name: string, color: [number, number, number], specular: number): StandardMaterial {
    const m = new StandardMaterial(name, this.scene);
    m.diffuseColor = new Color3(...color);
    m.specularColor = new Color3(specular, specular, specular);
    this.materials.push(m);
    return m;
  }

  private buildVisuals(frames: readonly RampFrame[]): void {
    const top = new Tris();
    const sides = new Tris();
    const yellow = new Tris();
    const black = new Tris();
    for (const fr of frames) this.addRamp(fr, top, sides, yellow, black);
    const topMat = this.mat("rampTopMat", [0.09, 0.09, 0.095], 0.04);
    const sideMat = this.mat("rampSideMat", [0.46, 0.45, 0.43], 0.03);
    const yellowMat = this.mat("rampPaintYellow", [0.85, 0.62, 0.04], 0.1);
    const blackMat = this.mat("rampPaintBlack", [0.02, 0.02, 0.02], 0.1);
    const add = (t: Tris, name: string, mat: StandardMaterial, casts: boolean): Mesh | null => {
      const m = t.build(name, this.scene);
      if (!m) return null;
      m.material = mat;
      m.receiveShadows = true;
      m.isPickable = false;
      this.meshes.push(m);
      if (casts) this.shadowCasters.push(m);
      return m;
    };
    const topMesh = add(top, "rampTops", topMat, true);
    if (topMesh) this.tops.push(topMesh);
    add(sides, "rampSides", sideMat, true);
    add(yellow, "rampPaintYellow", yellowMat, false);
    add(black, "rampPaintBlack", blackMat, false);
  }

  private addRamp(fr: RampFrame, top: Tris, sides: Tris, yellow: Tris, black: Tris): void {
    const spec = fr.spec;
    const w = spec.width / 2;
    const W = (a: number, l: number, h: number): V3 => rampLocalToWorld(fr, a, l, h);
    const up: V3 = [fr.ux, fr.uy, fr.uz];
    const right: V3 = [fr.rx, fr.ry, fr.rz];
    const fwd: V3 = [fr.tx, fr.ty, fr.tz];
    const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];
    const prof = profilePolygon(fr);
    // top faces: consecutive top corners (prof[1..n-2])
    const topPts = prof.slice(1, prof.length - 1);
    const faces: [number, number][] = [];
    for (let k = 0; k < topPts.length - 1; k++) {
      const [a0, h0] = topPts[k]!;
      const [a1, h1] = topPts[k + 1]!;
      faces.push([a0, a1]);
      top.poly([W(a0, -w, h0), W(a1, -w, h1), W(a1, w, h1), W(a0, w, h0)], up, [
        [a0, -w],
        [a1, -w],
        [a1, w],
        [a0, w],
      ]);
    }
    // side walls (the convex profile, both sides), front/back faces
    sides.poly(
      prof.map(([a, h]) => W(a, -w, h)),
      neg(right),
    );
    sides.poly(
      prof.map(([a, h]) => W(a, w, h)),
      right,
    );
    const first = prof[0]!;
    const second = prof[1]!;
    const last = prof[prof.length - 1]!;
    const beforeLast = prof[prof.length - 2]!;
    sides.poly(
      [W(first[0], -w, first[1]), W(second[0], -w, second[1]), W(second[0], w, second[1]), W(first[0], w, first[1])],
      neg(fwd),
    );
    sides.poly(
      [
        W(beforeLast[0], -w, beforeLast[1]),
        W(last[0], -w, last[1]),
        W(last[0], w, last[1]),
        W(beforeLast[0], w, beforeLast[1]),
      ],
      fwd,
    );

    // hazard paint on the top, PAINT_LIFT above it: side bands over every top face, a band along the lip (kicker) or
    // along both crest edges (table) and one at the foot of the run-up, between the side bands so no two paint quads
    // overlap
    const h = (a: number): number => rampProfile(spec, a)! + PAINT_LIFT;
    const emit = (pts: [number, number][], yellowStripe: boolean): void => {
      const t = yellowStripe ? yellow : black;
      t.poly(
        pts.map(([a, l]) => W(a, l, h(a))),
        up,
      );
    };
    /** Stripes over a band of a top face: u along the band, v across it; (u, v) -> (a, l) by `toAL`. Stripe
     *  boundaries are slanted lines u = c + STRIPE_SLANT (v - v0), c on a global grid (continuous across faces). */
    const band = (
      u0: number,
      u1: number,
      v0: number,
      v1: number,
      toAL: (u: number, v: number) => [number, number],
    ): void => {
      const half = STRIPE_PERIOD / 2;
      const s = STRIPE_SLANT * (v1 - v0);
      const k0 = Math.floor((u0 - s) / half) - 1;
      const k1 = Math.ceil(u1 / half) + 1;
      for (let k = k0; k <= k1; k++) {
        const c0 = k * half;
        const c1 = c0 + half;
        const quad: [number, number][] = [
          [c0, v0],
          [c1, v0],
          [c1 + s, v1],
          [c0 + s, v1],
        ];
        const clipped = clipU(quad, u0, u1);
        if (clipped.length < 3) continue;
        emit(
          clipped.map(([u, v]) => toAL(u, v)),
          ((k % 2) + 2) % 2 === 0,
        );
      }
    };
    for (const [a0, a1] of faces) {
      band(a0, a1, w - SIDE_BAND, w, (u, v) => [u, v]);
      band(a0, a1, w - SIDE_BAND, w, (u, v) => [u, -v]);
    }
    const lipBand = (a0: number, a1: number): void => band(-w + SIDE_BAND, w - SIDE_BAND, a0, a1, (u, v) => [v, u]);
    if (spec.kind === "table") {
      const T = spec.top ?? TUNING.ramps.tableTop;
      lipBand(0, Math.min(LIP_BAND, T / 2));
      lipBand(Math.max(T - LIP_BAND, T / 2), T);
    } else lipBand(-Math.min(LIP_BAND, spec.length / 2), 0);
    // a band where the run-up leaves the road (the front edge itself sits RAMP_EDGE_SINK under the road surface)
    const [front] = rampExtent(spec);
    lipBand(front + FRONT_BAND_START, front + FRONT_BAND_START + LIP_BAND);
  }

  dispose(): void {
    for (const b of this.bodies) b.dispose();
    for (const s of this.shapes) s.dispose();
    for (const m of this.hullMeshes) m.dispose();
    for (const m of this.meshes) m.dispose();
    for (const m of this.materials) m.dispose();
    this.bodies.length = 0;
    this.shapes.length = 0;
    this.hullMeshes.length = 0;
    this.meshes.length = 0;
    this.materials.length = 0;
  }
}
