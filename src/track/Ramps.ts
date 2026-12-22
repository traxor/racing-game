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
import { RAMP_BASE_SINK, rampExtent, rampGap, rampLocalToWorld, rampProfile } from "./rampFlight";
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

/** Drawbridge (RampSpec.gap) bascule look: side girder width and depth below the top, counterweight and pit, tower,
 *  hydraulic rams and the far-bank rest pier (ramp-local metres). Visual only. */
const GIRDER_W = 0.28;
const GIRDER_DEPTH = 0.9;
const GIRDER_RISE = 0.07;
const CW_LEN = 3.2;
const CW_WIDTH = 3.0;
const CW_HEIGHT = 2.6;
const CW_SUNK = 1.6;
const TOWER_H = 7.5;
const RAM_R = 0.22;
const ROD_R = 0.09;
const PIER_LEN = 2.2;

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

  /** A box from eight corners given by `at(sx, sy, sz)` (each -1 or 1; x = along, y = up, z = across), faces outward. */
  box(at: (sx: number, sy: number, sz: number) => V3): void {
    const c = (sx: number, sy: number, sz: number): V3 => at(sx, sy, sz);
    const mid = c(0, 0, 0);
    const face = (pts: V3[]): void => {
      let x = 0;
      let y = 0;
      let z = 0;
      for (const p of pts) {
        x += p[0] / 4;
        y += p[1] / 4;
        z += p[2] / 4;
      }
      this.poly(pts, [x - mid[0], y - mid[1], z - mid[2]]);
    };
    for (const s of [-1, 1]) {
      face([c(s, -1, -1), c(s, 1, -1), c(s, 1, 1), c(s, -1, 1)]);
      face([c(-1, s, -1), c(1, s, -1), c(1, s, 1), c(-1, s, 1)]);
      face([c(-1, -1, s), c(1, -1, s), c(1, 1, s), c(-1, 1, s)]);
    }
  }

  /** An 8-sided prism of radius r from world point p to q (capped). */
  cylinder(p: V3, q: V3, r: number): void {
    const d: V3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const len = Math.hypot(d[0], d[1], d[2]);
    if (len < 1e-6) return;
    const n: V3 = [d[0] / len, d[1] / len, d[2] / len];
    // two unit vectors across the axis
    const ref: V3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const cross = (a: V3, b: V3): V3 => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const u0 = cross(n, ref);
    const ul = Math.hypot(u0[0], u0[1], u0[2]);
    const u: V3 = [u0[0] / ul, u0[1] / ul, u0[2] / ul];
    const v = cross(n, u);
    const N = 8;
    const ring = (o: V3, k: number): V3 => {
      const a = (k / N) * Math.PI * 2;
      const ca = Math.cos(a) * r;
      const sa = Math.sin(a) * r;
      return [o[0] + u[0] * ca + v[0] * sa, o[1] + u[1] * ca + v[1] * sa, o[2] + u[2] * ca + v[2] * sa];
    };
    for (let k = 0; k < N; k++) {
      const a = ((k + 0.5) / N) * Math.PI * 2;
      const out: V3 = [
        u[0] * Math.cos(a) + v[0] * Math.sin(a),
        u[1] * Math.cos(a) + v[1] * Math.sin(a),
        u[2] * Math.cos(a) + v[2] * Math.sin(a),
      ];
      this.poly([ring(p, k), ring(p, k + 1), ring(q, k + 1), ring(q, k)], out);
    }
    const capP: V3[] = [];
    const capQ: V3[] = [];
    for (let k = 0; k < N; k++) {
      capP.push(ring(p, k));
      capQ.push(ring(q, k));
    }
    this.poly(capP, [-n[0], -n[1], -n[2]]);
    this.poly(capQ, n);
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
  /** Per ramp (`RampSpec.whileJump`): its visual meshes and the collider shape's masks, switched by `setActive`. */
  private readonly switchable: { visuals: Mesh[]; shape: PhysicsShapeConvexHull | null; member: number; collide: number }[] = [];

  constructor(
    private readonly scene: Scene,
    frames: readonly RampFrame[],
    opts: RampsOptions = {},
  ) {
    if (frames.length === 0) return;
    if (opts.colliders !== false) frames.forEach((fr, i) => this.buildCollider(fr, i));
    // a `whileJump` ramp gets visuals of its own (a merged mesh could not be switched alone) and starts off
    const fixed = frames.filter((fr) => !fr.spec.whileJump);
    if (!opts.lite && fixed.length > 0) this.buildVisuals(fixed);
    frames.forEach((fr, i) => {
      this.switchable[i] = { visuals: [], shape: null, member: 0, collide: 0 };
      if (!fr.spec.whileJump) return;
      const sw = this.switchable[i]!;
      const before = this.meshes.length;
      if (!opts.lite) this.buildVisuals([fr]);
      sw.visuals = this.meshes.slice(before);
      sw.shape = opts.colliders !== false ? (this.shapes[i] ?? null) : null;
      if (sw.shape) {
        sw.member = sw.shape.filterMembershipMask ?? 0;
        sw.collide = sw.shape.filterCollideMask ?? 0;
      }
      this.setActive(i, false);
    });
  }

  /** Switches a `RampSpec.whileJump` ramp: collider (no ray, no contact while off) and visuals. Other ramps ignore it. */
  setActive(i: number, on: boolean): void {
    const sw = this.switchable[i];
    if (!sw || !(sw.visuals.length > 0 || sw.shape)) return;
    if (sw.shape) {
      sw.shape.filterMembershipMask = on ? sw.member : 0;
      sw.shape.filterCollideMask = on ? sw.collide : 0;
    }
    for (const m of sw.visuals) m.setEnabled(on);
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
    shape.filterMembershipMask = CollisionGroup.GROUND | CollisionGroup.SOLID;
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
    const steel = new Tris();
    const concrete = new Tris();
    const rods = new Tris();
    for (const fr of frames) {
      const bascule = rampGap(fr.spec) !== null;
      // a drawbridge leaf: its side plates are steel, plus the bascule's machinery
      this.addRamp(fr, top, bascule ? steel : sides, yellow, black);
      if (bascule) this.addBascule(fr, steel, concrete, rods);
    }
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
    if (steel.idx.length > 0) {
      add(steel, "basculeSteel", this.mat("basculeSteelMat", [0.17, 0.2, 0.23], 0.25), true);
      add(concrete, "basculeConcrete", this.mat("basculeConcreteMat", [0.5, 0.49, 0.46], 0.03), true);
      add(rods, "basculeRods", this.mat("basculeRodMat", [0.72, 0.73, 0.75], 0.8), false);
    }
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

  /**
   * The bascule look of a drawbridge leaf (our own design; visual only, no collider): steel side girders along both leaf
   * edges, a counterweight in a concrete pit beside the road on the gap's side behind the hinge (the run-up start), a
   * steel tower with a control cab on that side at the hinge, two hydraulic rams from the canal wall up to the lip,
   * and a low concrete rest pier at the far bank where the lowered leaf would sit.
   */
  private addBascule(fr: RampFrame, steel: Tris, concrete: Tris, rods: Tris): void {
    const spec = fr.spec;
    const g = rampGap(spec)!;
    const w = spec.width / 2;
    const L = spec.length;
    const o = g.side; // ramp-local lateral sign of the gap's (outer) side
    const gapLen = g.to - g.from;
    const W = (a: number, l: number, h: number): V3 => rampLocalToWorld(fr, a, l, h);
    /** A ramp-aligned box [a0, a1] x [l0, l1] x [h0, h1]. */
    const box = (t: Tris, a0: number, a1: number, l0: number, l1: number, h0: number, h1: number): void =>
      t.box((sx, sy, sz) =>
        W(a0 + ((a1 - a0) * (sx + 1)) / 2, l0 + ((l1 - l0) * (sz + 1)) / 2, h0 + ((h1 - h0) * (sy + 1)) / 2),
      );
    // side girders: a plain plate box along each leaf edge, a little proud of the deck, deepest at the lip
    const top = (a: number): number => rampProfile(spec, a)!;
    for (const e of [-1, 1]) {
      const l0 = e > 0 ? w - GIRDER_W : -w;
      const l1 = e > 0 ? w : -w + GIRDER_W;
      steel.poly(
        [
          W(-L, l0, top(-L) + GIRDER_RISE),
          W(0, l0, top(0) + GIRDER_RISE),
          W(0, l1, top(0) + GIRDER_RISE),
          W(-L, l1, top(-L) + GIRDER_RISE),
        ],
        [fr.ux, fr.uy, fr.uz],
      );
      for (const l of [l0, l1]) {
        const out = l === l0 ? -1 : 1;
        steel.poly(
          [
            W(-L, l, top(-L) + GIRDER_RISE),
            W(0, l, top(0) + GIRDER_RISE),
            W(0, l, top(0) - GIRDER_DEPTH),
            W(-L, l, -RAMP_BASE_SINK),
          ],
          [fr.rx * out, fr.ry * out, fr.rz * out],
        );
      }
      steel.poly(
        [
          W(0, l0, top(0) + GIRDER_RISE),
          W(0, l1, top(0) + GIRDER_RISE),
          W(0, l1, top(0) - GIRDER_DEPTH),
          W(0, l0, top(0) - GIRDER_DEPTH),
        ],
        [fr.tx, fr.ty, fr.tz],
      );
    }
    // the counterweight behind the hinge, on the gap's side beyond the road edge, half sunk into a concrete pit
    const beyond = 1.6; // past the outer leaf edge: clear of the road edge and its barrier
    const cl0 = o * (w + beyond);
    const cl1 = o * (w + beyond + CW_WIDTH);
    const [lo, hi] = cl0 < cl1 ? [cl0, cl1] : [cl1, cl0];
    const ca0 = -L - CW_LEN - 0.5;
    const ca1 = -L - 0.5;
    box(steel, ca0, ca1, lo, hi, -CW_SUNK, CW_HEIGHT - CW_SUNK);
    // the pit: a concrete kerb ring round the counterweight, 0.25 m above the ground
    const P = 0.35;
    box(concrete, ca0 - P, ca1 + P, lo - P, lo, -0.4, 0.25);
    box(concrete, ca0 - P, ca1 + P, hi, hi + P, -0.4, 0.25);
    box(concrete, ca0 - P, ca0, lo, hi, -0.4, 0.25);
    box(concrete, ca1, ca1 + P, lo, hi, -0.4, 0.25);
    // the tower at the hinge: four legs, a cab on top, and a beam out over the counterweight
    const tl0 = o * (w + beyond + 0.2);
    const tl1 = o * (w + beyond + 2.2);
    const T = 0.22;
    for (const ta of [-L - 0.9, -L + 0.9])
      for (const tl of [tl0, tl1]) box(steel, ta - T, ta + T, tl - T, tl + T, -0.2, TOWER_H);
    const [tlo, thi] = tl0 < tl1 ? [tl0, tl1] : [tl1, tl0];
    for (const h of [2.6, 5.2]) box(steel, -L - 1.1, -L + 1.1, tlo - 0.1, thi + 0.1, h, h + 0.18);
    box(steel, -L - 1.4, -L + 1.4, tlo - 0.3, thi + 0.3, TOWER_H, TOWER_H + 2.2); // the cab
    box(steel, ca0, -L + 1.1, tlo + 0.3, thi - 0.3, TOWER_H - 0.5, TOWER_H - 0.1); // beam to the counterweight side
    // hydraulic rams: from the canal wall below the lip up to the leaf's front face, inside both girders
    for (const e of [-1, 1]) {
      const l = e * (w - 1.4);
      const base = W(1.4, l, -2.6);
      const head = W(-0.3, l, top(0) * 0.45);
      const mid: V3 = [(base[0] + head[0]) / 2, (base[1] + head[1]) / 2, (base[2] + head[2]) / 2];
      steel.cylinder(base, mid, RAM_R);
      rods.cylinder(mid, head, ROD_R);
      box(concrete, 1.0, 1.9, l - 0.5, l + 0.5, -3.0, -2.5); // ram foot on the canal wall
    }
    // the rest pier on the far bank: where the lowered leaf's tip would sit, just under the deck level
    box(concrete, gapLen - PIER_LEN, gapLen, -w, w, -3.2, -0.18);
    box(steel, gapLen - PIER_LEN + 0.2, gapLen - 0.2, -w + 0.4, w - 0.4, -0.18, -0.1); // bearing plate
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
