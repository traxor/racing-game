// TrackBuilder: turns a TrackSpline into scene objects: the road ribbon (visual + Havok MESH collider in
// the GROUND group), edge lines, start line, kerbs, barriers (visual strips + one compound of box
// colliders in the WALL group) and bridge decks (slab, pillars, parapets). Materials are placeholders:
// the visual meshes are exposed so another module can swap the materials.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { PhysicsAggregate } from "@babylonjs/core/Physics/v2/physicsAggregate";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType, PhysicsShapeType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeBox, PhysicsShapeContainer } from "@babylonjs/core/Physics/v2/physicsShape";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { CollisionGroup } from "../types";
import type { BoundaryContour } from "./Boundary";
import { markRoadBody } from "./RoadSurface";
import type { Terrain } from "./Terrain";
import { findTaperMarks } from "./taperMarks";
import type { TaperMark } from "./taperMarks";
import { newHit } from "./TrackSpline";
import type { TrackSpline } from "./TrackSpline";

type V3 = [number, number, number];

export interface TrackVisuals {
  road: Mesh;
  lines: Mesh[];
  kerbs: Mesh[];
  barriers: Mesh[];
  bridges: Mesh[];
  /** Paved terrain areas (TerrainSpec.paved), drawn with the road material. */
  pads: Mesh[];
  terrain: Mesh | null;
  water: Mesh | null;
  /** Width tapers that get chevron markings in the road shader (empty headless). */
  tapers: TaperMark[];
  /** Jump ramp tops (src/track/Ramps.ts, filled by Track; empty headless): drawn with the road material. */
  ramps: Mesh[];
}

export interface BuilderOptions {
  /** Headless: only what the physics needs (road mesh, barrier + pillar colliders). */
  lite?: boolean;
  /** false: build no Havok bodies (menu backdrop: visuals only, the scene has no physics). Default true. */
  colliders?: boolean;
  /** Invisible boundary wall: contours (src/track/Boundary.ts) become tall thin WALL boxes. */
  boundary?: { contours: readonly BoundaryContour[]; height: number };
  /** "rumble": red/white kerbs on the inside of tight curves (default). "curb": a raised 12 cm concrete curb along
   *  both road edges (city maps). Visual only. */
  kerbStyle?: "rumble" | "curb";
}

/** Boundary wall boxes: piece length, thickness (thick enough that a fast car cannot tunnel) and how far
 *  they reach below the lowest terrain under the piece. */
const WALL_PIECE = 8;
const WALL_THICKNESS = 1.6;
const WALL_SKIRT = 3;

const ASPHALT_V_METRES = 8;

/** Accumulates triangles; strips are quad rows between two polylines. */
class MeshData {
  pos: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  hasColor = false;

  /** a/b: matching points along two rows. `desired`: the side the first quad must face. */
  strip(
    a: V3[],
    b: V3[],
    desired: V3,
    uv: (k: number, side: 0 | 1) => [number, number],
    color?: (k: number) => [number, number, number],
  ): void {
    const m = a.length;
    if (m < 2) return;
    const base = this.pos.length / 3;
    for (let k = 0; k < m; k++) {
      this.pos.push(...a[k]!, ...b[k]!);
      this.uv.push(...uv(k, 0), ...uv(k, 1));
      if (color) {
        const c = color(Math.min(k, m - 2));
        this.col.push(c[0], c[1], c[2], 1, c[0], c[1], c[2], 1);
        this.hasColor = true;
      } else this.col.push(1, 1, 1, 1, 1, 1, 1, 1);
    }
    // Babylon's face normal is (p1 - p2) x (p3 - p2) for the triangle (p1, p2, p3)
    const a0 = a[0]!;
    const b0 = b[0]!;
    const a1 = a[1]!;
    const u = [a0[0] - b0[0], a0[1] - b0[1], a0[2] - b0[2]];
    const w = [a1[0] - b0[0], a1[1] - b0[1], a1[2] - b0[2]];
    const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
    const flip = n[0]! * desired[0] + n[1]! * desired[1] + n[2]! * desired[2] < 0;
    for (let k = 0; k < m - 1; k++) {
      const ia = base + 2 * k;
      const ib = ia + 1;
      const ia2 = ia + 2;
      const ib2 = ia + 3;
      if (flip) this.idx.push(ia, ia2, ib, ib, ia2, ib2);
      else this.idx.push(ia, ib, ia2, ib, ib2, ia2);
    }
  }

  /** One flat quad with a single colour (p00 p10 / p01 p11: rows of two points). */
  quad(p00: V3, p10: V3, p01: V3, p11: V3, desired: V3, color: [number, number, number]): void {
    this.strip(
      [p00, p01],
      [p10, p11],
      desired,
      (k, side) => [side, k],
      () => color,
    );
  }

  build(name: string, scene: Scene): Mesh {
    const mesh = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = Float32Array.from(this.pos);
    vd.indices = Uint32Array.from(this.idx);
    vd.uvs = Float32Array.from(this.uv);
    if (this.hasColor) vd.colors = Float32Array.from(this.col);
    const normals = new Float32Array(this.pos.length);
    VertexData.ComputeNormals(vd.positions, vd.indices, normals);
    vd.normals = normals;
    vd.applyToMesh(mesh);
    mesh.isPickable = false;
    return mesh;
  }
}

export class TrackBuilder {
  readonly visuals: TrackVisuals;
  readonly shadowCasters: AbstractMesh[] = [];

  private readonly meshes: Mesh[] = [];
  private readonly materials: StandardMaterial[] = [];
  private readonly aggregates: PhysicsAggregate[] = [];
  private wallNode: TransformNode | null = null;
  private wallBody: PhysicsBody | null = null;
  private wallShape: PhysicsShapeContainer | null = null;
  private readonly wallChildren: PhysicsShapeBox[] = [];

  private readonly K: number;
  private readonly isBridge: Uint8Array;

  constructor(
    private readonly scene: Scene,
    private readonly sp: TrackSpline,
    private readonly bridges: readonly { from: number; to: number }[],
    barriers: boolean | readonly { from: number; to: number }[],
    private readonly terrain: Terrain,
    private readonly opts: BuilderOptions = {},
  ) {
    this.K = sp.count;
    this.isBridge = new Uint8Array(sp.count + 1);
    for (let i = 0; i <= sp.count; i++) {
      const s = i * sp.ds;
      for (const b of bridges) if (s >= b.from && s <= b.to) this.isBridge[i] = 1;
    }
    const road = this.buildRoad();
    this.visuals = {
      road,
      lines: [],
      kerbs: [],
      barriers: [],
      bridges: [],
      pads: [],
      terrain: terrain.mesh,
      water: terrain.water,
      tapers: opts.lite ? [] : findTaperMarks(sp),
      ramps: [],
    };
    this.buildBarriers(barriers);
    this.buildBridgeDecks();
    if (opts.boundary) this.buildBoundaryWall(opts.boundary.contours, opts.boundary.height);
    if (!opts.lite) {
      this.buildLines();
      if (opts.kerbStyle === "curb") this.buildCurbs();
      else this.buildKerbs();
      this.buildPads(terrain);
    }
    this.finishWalls();
  }

  // ------------------------------------------------------------------ helpers

  private mat(name: string, color: Color3, emissive?: Color3): StandardMaterial {
    const m = new StandardMaterial(name, this.scene);
    m.diffuseColor = color;
    m.specularColor = new Color3(0.05, 0.05, 0.05);
    if (emissive) m.emissiveColor = emissive;
    this.materials.push(m);
    return m;
  }

  /** Flat asphalt quads over the paved areas, just under the road ribbon (flat terrain only: the test oval). */
  private buildPads(terrain: Terrain): void {
    for (const [i, r] of (terrain.spec.paved ?? []).entries()) {
      const cx = (r.minX + r.maxX) / 2;
      const cz = (r.minZ + r.maxZ) / 2;
      const pad = MeshBuilder.CreateGround(`pad${i}`, { width: r.maxX - r.minX, height: r.maxZ - r.minZ }, this.scene);
      pad.position.set(cx, terrain.terrainHeight(cx, cz) + 0.03, cz);
      this.visuals.pads.push(this.track(pad));
    }
  }

  private track(mesh: Mesh, receive = true): Mesh {
    this.meshes.push(mesh);
    mesh.receiveShadows = receive;
    return mesh;
  }

  /** Point on frame i (any index, wrapped) at lateral offset `lat` along the banked right vector and
   *  `lift` along the banked up vector. */
  private pt(i: number, lat: number, lift: number): V3 {
    const sp = this.sp;
    const k = sp.wrap(i);
    return [
      sp.px[k]! + sp.rx[k]! * lat + sp.ux[k]! * lift,
      sp.py[k]! + sp.ry[k]! * lat + sp.uy[k]! * lift,
      sp.pz[k]! + sp.rz[k]! * lat + sp.uz[k]! * lift,
    ];
  }

  private row(i0: number, i1: number, lat: (k: number) => number, lift: number): V3[] {
    const out: V3[] = [];
    for (let i = i0; i <= i1; i++) out.push(this.pt(i, lat(this.sp.wrap(i)), lift));
    return out;
  }

  private upOf(i: number): V3 {
    const k = this.sp.wrap(i);
    return [this.sp.ux[k]!, this.sp.uy[k]!, this.sp.uz[k]!];
  }
  private rightOf(i: number): V3 {
    const k = this.sp.wrap(i);
    return [this.sp.rx[k]!, this.sp.ry[k]!, this.sp.rz[k]!];
  }

  // ------------------------------------------------------------------ road

  private buildRoad(): Mesh {
    const sp = this.sp;
    const K = this.K;
    const md = new MeshData();
    const left = this.row(0, K, (k) => -sp.hw[k]!, 0);
    const right = this.row(0, K, (k) => sp.hw[k]!, 0);
    md.strip(left, right, this.upOf(0), (k, side) => [side, (k * sp.ds) / ASPHALT_V_METRES]);
    const road = this.track(md.build("road", this.scene));
    road.material = this.mat("asphalt", new Color3(0.3, 0.3, 0.32));
    if (this.opts.colliders === false) return road;
    const agg = new PhysicsAggregate(
      road,
      PhysicsShapeType.MESH,
      { mass: 0, friction: 0.8, restitution: 0 },
      this.scene,
    );
    agg.shape.filterMembershipMask = CollisionGroup.GROUND;
    agg.shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    markRoadBody(agg.body);
    this.aggregates.push(agg);
    return road;
  }

  // ------------------------------------------------------------------ lines

  private buildLines(): void {
    const sp = this.sp;
    const K = this.K;
    const white = this.mat("lines", new Color3(0.85, 0.85, 0.82));
    for (const side of [-1, 1]) {
      const md = new MeshData();
      const a = this.row(0, K, (k) => side * (sp.hw[k]! - 0.9), 0.025);
      const b = this.row(0, K, (k) => side * (sp.hw[k]! - 0.55), 0.025);
      md.strip(a, b, this.upOf(0), (k, s) => [s, (k * sp.ds) / ASPHALT_V_METRES]);
      const line = this.track(md.build(`edgeLine${side > 0 ? "R" : "L"}`, this.scene), true);
      line.material = white;
      this.visuals.lines.push(line);
    }
    // start / finish line: two rows of black and white squares across the road at s = 0
    const md = new MeshData();
    const f0 = sp.frame(-0.6);
    const f1 = sp.frame(0);
    const f2 = sp.frame(0.6);
    const hw = f1.hw;
    const cols = Math.max(2, Math.round((2 * hw) / 1.0));
    const at = (f: typeof f0, lat: number): V3 => [
      f.x + f.rx * lat + f.ux * 0.03,
      f.y + f.ry * lat + f.uy * 0.03,
      f.z + f.rz * lat + f.uz * 0.03,
    ];
    const up: V3 = [f1.ux, f1.uy, f1.uz];
    for (let c = 0; c < cols; c++) {
      const l0 = -hw + (2 * hw * c) / cols;
      const l1 = -hw + (2 * hw * (c + 1)) / cols;
      for (let r = 0; r < 2; r++) {
        const fa = r === 0 ? f0 : f1;
        const fb = r === 0 ? f1 : f2;
        const col: [number, number, number] = (c + r) % 2 === 0 ? [0.95, 0.95, 0.95] : [0.04, 0.04, 0.04];
        md.quad(at(fa, l0), at(fa, l1), at(fb, l0), at(fb, l1), up, col);
      }
    }
    const start = this.track(md.build("startLine", this.scene));
    start.material = this.mat("startMat", new Color3(1, 1, 1));
    this.visuals.lines.push(start);
  }

  // ------------------------------------------------------------------ kerbs

  private buildKerbs(): void {
    const sp = this.sp;
    const K = this.K;
    const thr = 1 / TUNING.track.build.kerbRadius;
    const flagged = new Uint8Array(K);
    for (let i = 0; i < K; i++) flagged[i] = Math.abs(sp.curvature[i]!) > thr ? 1 : 0;
    // close small gaps, drop short runs, extend a little
    const runs: { a: number; b: number }[] = [];
    let i = 0;
    while (i < K) {
      if (!flagged[i]) {
        i++;
        continue;
      }
      let j = i;
      let gap = 0;
      let last = i;
      while (j < K && gap <= 12) {
        if (flagged[j]) {
          last = j;
          gap = 0;
        } else gap++;
        j++;
      }
      runs.push({ a: i, b: last });
      i = last + 1;
    }
    const mat = this.mat("kerb", new Color3(1, 1, 1));
    let n = 0;
    for (const run of runs) {
      if (run.b - run.a < 20) continue;
      const a = Math.max(0, run.a - 6);
      const b = Math.min(K - 1, run.b + 6);
      let mean = 0;
      for (let k = run.a; k <= run.b; k++) mean += sp.curvature[k]!;
      const side = mean > 0 ? 1 : -1; // + curvature turns right: the inside is the right edge
      const md = new MeshData();
      const piece = 1.6;
      const per = Math.max(1, Math.round(piece / sp.ds));
      let q = 0;
      for (let k = a; k < b; k += per) {
        const k2 = Math.min(b, k + per);
        const hw0 = sp.hw[k]!;
        const hw1 = sp.hw[sp.wrap(k2)]!;
        const p00 = this.pt(k, side * (hw0 - 1.4), 0.035);
        const p10 = this.pt(k, side * hw0, 0.035);
        const p01 = this.pt(k2, side * (hw1 - 1.4), 0.035);
        const p11 = this.pt(k2, side * hw1, 0.035);
        const color: [number, number, number] = q++ % 2 === 0 ? [0.78, 0.07, 0.05] : [0.92, 0.92, 0.9];
        md.quad(p00, p10, p01, p11, this.upOf(k), color);
      }
      const kerb = this.track(md.build(`kerb${n++}`, this.scene));
      kerb.material = mat;
      this.visuals.kerbs.push(kerb);
    }
  }

  // ------------------------------------------------------------------ curbs (city maps)

  /** A raised 12 cm concrete curb along both road edges, except on bridges (they have parapets): a 0.3 m wide strip
   *  just outside the road edge, flat top with a small chamfer toward the road. Visual only (no collider); it uses
   *  the kerb visual list and light-grey vertex colours, so dressTrack's kerb material applies. */
  private buildCurbs(): void {
    const sp = this.sp;
    const K = this.K;
    const mat = this.mat("curb", new Color3(1, 1, 1));
    const H = 0.12;
    const CHAMFER = 0.04;
    const WIDTH = 0.3;
    const grey: [number, number, number] = [0.74, 0.74, 0.72];
    const maxPoints = Math.max(8, Math.round(100 / sp.ds)); // one mesh per ~100 m so frustum culling works
    let n = 0;
    let a = 0;
    while (a <= K) {
      if (this.isBridge[a]) {
        a++;
        continue;
      }
      let b = a;
      while (b < K && !this.isBridge[b + 1] && b - a < maxPoints) b++;
      if (b > a) {
        for (const side of [-1, 1]) {
          const md = new MeshData();
          const row = (lat: number, lift: number): V3[] => this.row(a, b, (k) => side * (sp.hw[k]! + lat), lift);
          const up = this.upOf(a);
          const out = this.rightOf(a);
          const outward: V3 = [out[0] * side, out[1] * side, out[2] * side];
          const inward: V3 = [-outward[0], -outward[1], -outward[2]];
          const uv = (k: number, s: 0 | 1): [number, number] => [s, ((a + k) * sp.ds) / ASPHALT_V_METRES];
          const col = (): [number, number, number] => grey;
          md.strip(row(0, 0), row(0, H - CHAMFER), inward, uv, col); // face toward the road
          md.strip(row(0, H - CHAMFER), row(CHAMFER, H), [inward[0] + up[0], inward[1] + up[1], inward[2] + up[2]], uv, col); // chamfer
          md.strip(row(CHAMFER, H), row(WIDTH, H), up, uv, col); // top
          md.strip(row(WIDTH, H), row(WIDTH, -0.03), outward, uv, col); // face away from the road
          const curb = this.track(md.build(`curb${n++}`, this.scene));
          curb.material = mat;
          this.visuals.kerbs.push(curb);
        }
      }
      a = b > a ? b : b + 1;
    }
  }

  // ------------------------------------------------------------------ barriers

  /** `true`: barriers along the whole road; a list: only these arc ranges; `false`: none. Bridge parapets are
   *  always built. */
  private buildBarriers(barriers: boolean | readonly { from: number; to: number }[]): void {
    const sp = this.sp;
    const K = this.K;
    // per frame: 1 = a barrier here (on top of the bridge parapets)
    const want = new Uint8Array(K + 1);
    for (let i = 0; i <= K; i++) {
      const s = i * sp.ds;
      want[i] = barriers === true ? 1 : barriers === false ? 0 : barriers.some((r) => s >= r.from && s <= r.to) ? 1 : 0;
    }
    const wallH = TUNING.track.wallHeight;
    const t = TUNING.track.wallThickness;
    const concrete = this.mat("barrier", new Color3(0.55, 0.53, 0.5));
    const parapet = this.mat("parapet", new Color3(0.62, 0.6, 0.57));

    // visual strips, split into runs of (not bridge) / (bridge)
    if (!this.opts.lite) {
      for (const side of [-1, 1]) {
        let a = 0;
        while (a < K) {
          const kind = this.isBridge[a]!;
          const wanted = want[a]!;
          let b = a;
          while (b < K && this.isBridge[b + 1] === kind && want[b + 1] === wanted) b++;
          b = Math.min(K, b + 1);
          if (!wanted && !kind) {
            a = b;
            continue;
          }
          const h = kind ? wallH + 0.15 : wallH;
          const inner = (k: number): number => side * sp.hw[k]!;
          const outer = (k: number): number => side * (sp.hw[k]! + t);
          const bot = -0.4;
          const md = new MeshData();
          const vv = (k: number): number => (k * sp.ds) / 4;
          const topIn = this.row(a, b, inner, h);
          const topOut = this.row(a, b, outer, h);
          const botIn = this.row(a, b, inner, bot);
          const botOut = this.row(a, b, outer, bot);
          const up = this.upOf(a);
          const r = this.rightOf(a);
          md.strip(topIn, topOut, up, (k, s) => [s, vv(a + k)]);
          md.strip(botIn, topIn, [-side * r[0], -side * r[1], -side * r[2]], (k, s) => [s, vv(a + k)]);
          md.strip(botOut, topOut, [side * r[0], side * r[1], side * r[2]], (k, s) => [s, vv(a + k)]);
          const mesh = this.track(md.build(`${kind ? "parapet" : "barrier"}${side > 0 ? "R" : "L"}${a}`, this.scene));
          mesh.material = kind ? parapet : concrete;
          this.shadowCasters.push(mesh);
          if (kind) this.visuals.bridges.push(mesh);
          else this.visuals.barriers.push(mesh);
          a = b;
          if (b >= K) break;
        }
      }
    }

    // colliders: boxes along both edges in one static compound body
    const step = TUNING.track.build.barrierStep;
    for (const side of [-1, 1]) {
      for (let i = 0; i < K; i += step) {
        const i2 = i + step;
        if (!want[i] && !want[Math.min(K, i2)] && !this.isBridge[i] && !this.isBridge[Math.min(K, i2)]) continue;
        const k0 = sp.wrap(i);
        const k1 = sp.wrap(i2);
        const lat0 = side * (sp.hw[k0]! + t / 2);
        const lat1 = side * (sp.hw[k1]! + t / 2);
        const lift = (wallH - 0.4) / 2;
        const p0 = this.pt(i, lat0, lift);
        const p1 = this.pt(i2, lat1, lift);
        const cx = (p0[0] + p1[0]) / 2;
        const cy = (p0[1] + p1[1]) / 2;
        const cz = (p0[2] + p1[2]) / 2;
        const dx = p1[0] - p0[0];
        const dy = p1[1] - p0[1];
        const dz = p1[2] - p0[2];
        const len = Math.hypot(dx, dy, dz);
        const u0 = this.upOf(i);
        const u1 = this.upOf(i2);
        this.addWallBox(
          [cx, cy, cz],
          [dx / len, dy / len, dz / len],
          [u0[0] + u1[0], u0[1] + u1[1], u0[2] + u1[2]],
          t,
          wallH + 0.4,
          len * 1.25 + 0.2,
        );
      }
    }
  }

  /** The invisible boundary: thin boxes along every contour (terrain height + `height`), in the wall compound. */
  private buildBoundaryWall(contours: readonly BoundaryContour[], height: number): void {
    if (this.opts.colliders === false) return;
    const ground = (x: number, z: number): number => this.terrain.terrainHeight(x, z);
    for (const c of contours) {
      for (let i = 0; i < c.length; i++) {
        const a = c[i]!;
        const b = c[(i + 1) % c.length]!;
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        if (len < 1e-3) continue;
        const pieces = Math.max(1, Math.ceil(len / WALL_PIECE));
        const dx = (b.x - a.x) / len;
        const dz = (b.z - a.z) / len;
        for (let k = 0; k < pieces; k++) {
          const t0 = (k / pieces) * len;
          const t1 = ((k + 1) / pieces) * len;
          let lo = Infinity;
          let hi = -Infinity;
          for (const t of [t0, (t0 + t1) / 2, t1]) {
            const y = ground(a.x + dx * t, a.z + dz * t);
            lo = Math.min(lo, y);
            hi = Math.max(hi, y);
          }
          const bottom = lo - WALL_SKIRT;
          const top = hi + height;
          const tm = (t0 + t1) / 2;
          this.addWallBox(
            [a.x + dx * tm, (bottom + top) / 2, a.z + dz * tm],
            [dx, 0, dz],
            [0, 1, 0],
            WALL_THICKNESS,
            top - bottom,
            t1 - t0 + 0.4,
          );
        }
      }
    }
  }

  /** A box collider with its z axis along `dir` and its y axis as close to `up` as possible. */
  private addWallBox(centre: V3, dir: V3, up: V3, width: number, height: number, length: number): void {
    if (this.opts.colliders === false) return;
    const z = new Vector3(dir[0], dir[1], dir[2]).normalize();
    const x = Vector3.Cross(new Vector3(up[0], up[1], up[2]), z).normalize();
    const y = Vector3.Cross(z, x).normalize();
    const q = Quaternion.RotationQuaternionFromAxis(x, y, z);
    if (!this.wallShape) {
      this.wallNode = new TransformNode("trackWalls", this.scene);
      this.wallBody = new PhysicsBody(this.wallNode, PhysicsMotionType.STATIC, false, this.scene);
      this.wallShape = new PhysicsShapeContainer(this.scene);
      this.wallShape.filterMembershipMask = CollisionGroup.WALL;
      this.wallShape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    }
    const box = new PhysicsShapeBox(
      Vector3.Zero(),
      Quaternion.Identity(),
      new Vector3(width, height, length),
      this.scene,
    );
    box.material = { friction: 0.1, restitution: 0.1 };
    box.filterMembershipMask = CollisionGroup.WALL;
    box.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    this.wallShape.addChild(box, new Vector3(centre[0], centre[1], centre[2]), q);
    this.wallChildren.push(box);
  }

  private finishWalls(): void {
    if (this.wallBody && this.wallShape) this.wallBody.shape = this.wallShape;
  }

  // ------------------------------------------------------------------ bridges

  private buildBridgeDecks(): void {
    const sp = this.sp;
    const t = TUNING.track.wallThickness;
    const slabMat = this.mat("bridgeDeck", new Color3(0.5, 0.5, 0.5));
    const pillarMat = this.mat("bridgePillar", new Color3(0.45, 0.45, 0.46));
    const thickness = 1.0;
    const hits: ReturnType<typeof newHit>[] = [];
    for (const [bi, br] of this.bridges.entries()) {
      const a = Math.max(0, Math.floor(br.from / sp.ds));
      const b = Math.min(this.K, Math.ceil(br.to / sp.ds));
      if (b - a < 2) continue;
      const over = (k: number): number => sp.hw[sp.wrap(k)]! + t + 0.2;
      if (!this.opts.lite) {
        const md = new MeshData();
        const lat = (s: number) => (k: number) => s * over(k);
        const upTop = this.row(a, b, lat(-1), -0.03);
        const upTopR = this.row(a, b, lat(1), -0.03);
        const dnL = this.row(a, b, lat(-1), -thickness);
        const dnR = this.row(a, b, lat(1), -thickness);
        const up = this.upOf(a);
        const r = this.rightOf(a);
        const uv = (k: number, s: 0 | 1): [number, number] => [s, ((a + k) * sp.ds) / 4];
        md.strip(upTop, upTopR, up, uv);
        md.strip(dnL, dnR, [-up[0], -up[1], -up[2]], uv);
        md.strip(dnL, upTop, [-r[0], -r[1], -r[2]], uv);
        md.strip(dnR, upTopR, r, uv);
        // end caps
        for (const [k, sgn] of [
          [a, -1],
          [b, 1],
        ] as const) {
          const kk = sp.wrap(k);
          const tn: V3 = [sp.tx[kk]! * sgn, sp.ty[kk]! * sgn, sp.tz[kk]! * sgn];
          md.strip(
            [this.pt(k, -over(k), -thickness), this.pt(k, -over(k), -0.03)],
            [this.pt(k, over(k), -thickness), this.pt(k, over(k), -0.03)],
            tn,
            (kq, s) => [s, kq],
          );
        }
        const slab = this.track(md.build(`bridgeDeck${bi}`, this.scene));
        slab.material = slabMat;
        this.shadowCasters.push(slab);
        this.visuals.bridges.push(slab);
      }

      // pillars: a pair every ~14 m, skipped where a lower road passes underneath
      const pm = new MeshData();
      const spacing = 14;
      for (let k = a + 7; k < b - 4; k += spacing) {
        const kk = sp.wrap(k);
        for (const side of [-1, 1]) {
          const lat = side * (sp.hw[kk]! - 1.2);
          const top = this.pt(k, lat, -thickness + 0.1);
          const ground = this.terrain.terrainHeight(top[0], top[2]);
          const height = top[1] - ground;
          if (height < 1.2) continue;
          let blocked = false;
          const n = sp.roadHits(top[0], top[2], sp.maxHalfWidth + 2.5, hits);
          for (let q = 0; q < n; q++) {
            const h = hits[q]!;
            if (h.y < top[1] - 3 && h.dist < h.hw + 2.5) blocked = true;
          }
          if (blocked) continue;
          const half = 0.6;
          const cy = ground - 0.5 + (height + 0.5) / 2;
          this.addPillar(pm, [top[0], cy, top[2]], half, (height + 0.5) / 2, sp.heading[kk]!);
        }
      }
      if (!this.opts.lite && pm.pos.length > 0) {
        const pillars = this.track(pm.build(`bridgePillars${bi}`, this.scene));
        pillars.material = pillarMat;
        this.shadowCasters.push(pillars);
        this.visuals.bridges.push(pillars);
      }
    }
  }

  /** Axis-aligned-in-heading pillar box: visual geometry (into `md`) and a WALL collider. */
  private addPillar(md: MeshData, c: V3, half: number, halfH: number, heading: number): void {
    const ch = Math.cos(heading);
    const sh = Math.sin(heading);
    const fx = sh; // forward
    const fz = ch;
    const rx = ch; // right
    const rz = -sh;
    const corner = (sx: number, sy: number, sz: number): V3 => [
      c[0] + rx * half * sx + fx * half * sz,
      c[1] + halfH * sy,
      c[2] + rz * half * sx + fz * half * sz,
    ];
    const face = (a: V3, b: V3, c2: V3, d: V3, n: V3): void => md.quad(a, b, c2, d, n, [1, 1, 1]);
    // faces: +x, -x, +z, -z (sides) and top
    face(corner(1, -1, -1), corner(1, -1, 1), corner(1, 1, -1), corner(1, 1, 1), [rx, 0, rz]);
    face(corner(-1, -1, -1), corner(-1, -1, 1), corner(-1, 1, -1), corner(-1, 1, 1), [-rx, 0, -rz]);
    face(corner(-1, -1, 1), corner(1, -1, 1), corner(-1, 1, 1), corner(1, 1, 1), [fx, 0, fz]);
    face(corner(-1, -1, -1), corner(1, -1, -1), corner(-1, 1, -1), corner(1, 1, -1), [-fx, 0, -fz]);
    this.addWallBox(c, [fx, 0, fz], [0, 1, 0], half * 2, halfH * 2, half * 2);
  }

  dispose(): void {
    for (const a of this.aggregates) a.dispose();
    this.wallBody?.dispose();
    this.wallShape?.dispose();
    for (const c of this.wallChildren) c.dispose();
    this.wallNode?.dispose();
    for (const m of this.meshes) m.dispose();
    for (const m of this.materials) m.dispose();
    this.aggregates.length = 0;
    this.wallChildren.length = 0;
    this.meshes.length = 0;
    this.materials.length = 0;
    this.wallBody = null;
    this.wallShape = null;
    this.wallNode = null;
  }
}
