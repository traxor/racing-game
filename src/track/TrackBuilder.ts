// TrackBuilder: turns a TrackSpline into scene objects: the road ribbon (visual + Havok MESH collider in
// the GROUND group), edge lines, start line, kerbs, barriers (visual strips + one compound of box
// colliders in the WALL group) and bridge decks (slab, pillars, parapets). Materials are placeholders:
// the visual meshes are exposed so another module can swap the materials.
import { setViewCull } from "../effects/viewCulling";
import { edgeDepth, outsideRuns, runFrames } from "./roadOutline";
import type { OutlineRoad } from "./roadOutline";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { PhysicsAggregate } from "@babylonjs/core/Physics/v2/physicsAggregate";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType, PhysicsShapeType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import {
  PhysicsShapeBox,
  PhysicsShapeContainer,
  PhysicsShapeConvexHull,
} from "@babylonjs/core/Physics/v2/physicsShape";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { runSync } from "../core/slicing";
import type { Sliced } from "../core/slicing";
import { CollisionGroup } from "../types";
import type { BoundaryContour } from "./Boundary";
import type { RoadLookRange, SurfaceRange } from "../maps/types";
import { barrierBoxes, barrierLateral, barrierPieceHull, barrierRuns } from "./barrierRuns";
import type { BarrierRun } from "./barrierRuns";
import { iceLaneSegments } from "./iceLane";
import type { IceLaneSegment } from "./iceLane";
import { markRoadBody, markSurfaceBody } from "./RoadSurface";
import { inArcRange, surfaceAtDistance } from "./arcRanges";
import type { Terrain } from "./Terrain";
import { inGapAlong } from "./rampFlight";
import type { RampGap } from "./rampFlight";
import { placeWall } from "./boundaryWall";
import type { WallBuilding, WallSegment } from "./boundaryWall";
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
  /** Tiled terrain (TerrainSpec.tiles): every tile's meshes, all LOD levels (empty on a single-mesh map; `terrain` is then null). */
  terrainTiles: Mesh[];
  /** With BuilderOptions.chunkM: the road ribbon's pieces after the first (`road` is piece 0), else empty. */
  roadChunks: Mesh[];
  water: Mesh | null;
  /** Width tapers that get chevron markings in the road shader (empty headless). */
  tapers: TaperMark[];
  /** Jump ramp tops (src/track/Ramps.ts, filled by Track; empty headless): drawn with the road material. */
  ramps: Mesh[];
  /** A frozen lake's ice sheet (src/track/IceSheetBuilder.ts, filled by Track; null elsewhere and headless). */
  iceSheet: Mesh | null;
  /** The ice lane as world-xz segments for the road shader's ice look (empty without ice ranges and headless). */
  iceLane: IceLaneSegment[];
  /** The `puddle` surface ranges as world-xz segments for the road shader's pools (rain maps; empty otherwise and headless). */
  puddleLane: IceLaneSegment[];
  /** Tunnel caps and rock portal faces (src/track/TunnelBuilder.ts, filled by Track): drawn with the terrain material.
   *  The tube and concrete portals are in `barriers`. */
  tunnelRock: Mesh[];
}

export interface BuilderOptions {
  /** Headless: only what the physics needs (road mesh, barrier + pillar colliders). */
  lite?: boolean;
  /** false: build no Havok bodies (menu backdrop: visuals only, the scene has no physics). Default true. */
  colliders?: boolean;
  /** Invisible boundary wall: contours (src/track/Boundary.ts) become tall thin WALL boxes. */
  boundary?: {
    contours: readonly BoundaryContour[];
    height: number;
    /** Larger on the blocked side of a contour (decides which side of the contour the wall sits on). */
    outward: (x: number, z: number) => number;
    /** City buildings and blockades (track/boundaryWall.ts): the wall slides to a backing facade. */
    buildings?: readonly WallBuilding[];
    blockades?: readonly WallSegment[];
  };
  /** "rumble": red/white kerbs on the inside of tight curves (default). "curb": a raised 12 cm concrete curb along
   *  both road edges (city maps). Visual only. */
  kerbStyle?: "rumble" | "curb";
  /** Drawbridge deck gaps (src/track/rampFlight.ts rampGap): on the gap's side the road ribbon (and its collider),
   *  edge line, bridge slab, parapet, barrier and curbs stop at the gap's inner edge over its frames, and a low
   *  divider wall (DIVIDER_*) runs along that edge. Expected inside a `bridges` range (the terrain under it is cut). */
  gaps?: readonly RampGap[];
  /** Leave the boundary wall (the many Havok boxes) and the wall body's final assignment to the caller: `completeWalls()`
   *  is a resumable computation (core/slicing.ts) that adds them, in the same order as without this option. */
  deferWalls?: boolean;
  /** Non-asphalt road ranges (MapDefinition.surfaces): the road ribbon's collider is one Havok body per surface run
   *  (an ice run is in the ICE group and marked as ice for the wheels); the render mesh stays one mesh. */
  surfaces?: readonly SurfaceRange[];
  /** v31 WP4b: this builder makes a route branch (an open spline): no start line, taper chevrons, paved pads or boundary
   *  wall, and the ribbon rides TUNING.track.branch.lift above a coincident road. */
  branch?: boolean;
  /** Build the road ribbon (visual and collider), the edge lines and the curbs in pieces of about this many metres, so
   *  frustum culling works on a long lap (tiled-terrain maps: TUNING.longMap.roadChunkM). Default: one piece. */
  chunkM?: number;
  /** Visual road looks (MapDefinition.roadLooks): cobbles and an embedded freight rail, one extra merged mesh. */
  roadLooks?: readonly RoadLookRange[];
  /** The roads this one forks from or merges with: edge lines, kerbs and curbs stop where they lie on the other road
   *  (src/track/roadOutline.ts). */
  joins?: readonly OutlineRoad[];
}

/** Drawbridge divider wall along a gap's inner edge: height above the road (a jumping car clears it, a car on the
 *  deck cannot slide into the gap), thickness (on the deck side of the edge), how far it reaches below the road, and
 *  how far it runs before the lip and past the gap's far end. */
const DIVIDER_HEIGHT = 0.7;
const DIVIDER_THICKNESS = 0.4;
const DIVIDER_SINK = 0.3;
const DIVIDER_OVERRUN = 0.5;

/** Boundary wall boxes: piece length, thickness (thick enough that a fast car cannot tunnel) and how far
 *  they reach below the lowest terrain under the piece. */
const WALL_PIECE = 8;
const WALL_THICKNESS = 1.6;
const WALL_MIN_PIECE = 1;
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
  private readonly roadExtra: Mesh[] = [];
  private wallNode: TransformNode | null = null;
  private wallBody: PhysicsBody | null = null;
  private wallShape: PhysicsShapeContainer | null = null;
  private readonly wallChildren: (PhysicsShapeBox | PhysicsShapeConvexHull)[] = [];

  private readonly K: number;
  private readonly isBridge: Uint8Array;
  /** Per frame, per side (0 = left, 1 = right): 1 = no deck beyond `cutEdge` on that side (a drawbridge gap). */
  private readonly cut: [Uint8Array, Uint8Array];
  /** Per frame: extra lateral offset of the bridge parapets (BridgeSpec.flare), metres. */
  private readonly flare: Float32Array;
  private readonly cutEdge: [Float32Array, Float32Array];
  /** Per frame: 1 = no road at all (a mandatory jump's chasm, RampGap.full): the ribbon, its collider, lines and barriers stop. */
  private readonly hole: Uint8Array;

  constructor(
    private readonly scene: Scene,
    private readonly sp: TrackSpline,
    private readonly bridges: readonly { from: number; to: number; flare?: number }[],
    barriers: boolean | readonly { from: number; to: number }[],
    private readonly terrain: Terrain,
    private readonly opts: BuilderOptions = {},
  ) {
    this.K = sp.closed ? sp.count : sp.count - 1;
    this.isBridge = new Uint8Array(sp.count + 1);
    for (let i = 0; i <= sp.count; i++) {
      const s = i * sp.ds;
      for (const b of bridges) if (s >= b.from && s <= b.to) this.isBridge[i] = 1;
    }
    // flared bridge starts: the parapets' extra lateral offset per frame (smoothstep from `flare` to 0)
    this.flare = new Float32Array(sp.count + 1);
    const flareLen = TUNING.track.build.bridgeFlareLength;
    for (const b of bridges) {
      if (!b.flare) continue;
      for (let i = 0; i <= sp.count; i++) {
        const t = (i * sp.ds - b.from) / flareLen;
        if (t < 0 || t > 1) continue;
        const u = 1 - t;
        this.flare[i] = Math.max(this.flare[i]!, b.flare * u * u * (3 - 2 * u));
      }
    }
    this.cut = [new Uint8Array(sp.count + 1), new Uint8Array(sp.count + 1)];
    this.cutEdge = [new Float32Array(sp.count + 1), new Float32Array(sp.count + 1)];
    this.hole = new Uint8Array(sp.count + 1);
    for (const g of opts.gaps ?? []) {
      if (g.full) {
        // the road ends one frame before the lip (under the kicker's end) and resumes at the first frame past the far edge
        const early: RampGap = { ...g, from: g.from - sp.ds };
        for (let i = 0; i <= sp.count; i++) if (inGapAlong(early, i * sp.ds, sp.length)) this.hole[i] = 1;
        continue;
      }
      // from one frame before the lip (under the ramp's end, which covers it): the ribbon's diagonal between a full
      // and a cut frame then lies under the ramp, and the deck ends where heightAt's gap starts
      const early: RampGap = { ...g, from: g.from - sp.ds };
      const k = g.side < 0 ? 0 : 1;
      for (let i = 0; i <= sp.count; i++) {
        if (!inGapAlong(early, i * sp.ds, sp.length)) continue;
        this.cut[k][i] = 1;
        this.cutEdge[k][i] = g.inner;
      }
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
      terrainTiles: terrain.meshes,
      roadChunks: this.roadExtra,
      water: terrain.water,
      tapers: opts.lite || opts.branch ? [] : findTaperMarks(sp),
      ramps: [],
      iceSheet: null,
      iceLane: opts.lite || !opts.surfaces?.length ? [] : iceLaneSegments(sp, opts.surfaces),
      puddleLane: opts.lite || !opts.surfaces?.length ? [] : iceLaneSegments(sp, opts.surfaces, 12, "puddle"),
      tunnelRock: [],
    };
    this.buildBarriers(barriers);
    this.buildBridgeDecks();
    this.buildDividers(opts.gaps ?? []);
    if (!opts.deferWalls) runSync(this.completeWalls(false));
    if (!opts.lite) {
      this.buildLines();
      this.visuals.tapers = this.visuals.tapers.filter((t) => !this.onJoin(t));
      if (opts.roadLooks?.length) this.buildRoadLooks(opts.roadLooks);
      if (opts.kerbStyle === "curb") this.buildCurbs();
      else this.buildKerbs();
      if (!opts.branch) this.buildPads(terrain);
    }
    if (!opts.deferWalls) this.finishWalls();
  }

  /** With `BuilderOptions.deferWalls`: adds the boundary wall boxes (a safe point every few boxes) and hands the wall
   *  compound to its body. Call once, right after construction. */
  *completeWalls(finish = true): Sliced<void> {
    const b = this.opts.boundary;
    if (b) yield* this.buildBoundaryWall(b);
    if (finish) this.finishWalls();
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

  /** `pt` at a fractional frame: on the flat ribbon between the two frames. */
  private ptAt(f: number, lat: (k: number) => number, lift: number): V3 {
    const i = Math.floor(f);
    const a = this.pt(i, lat(this.sp.wrap(i)), lift);
    const t = f - i;
    if (t === 0) return a;
    const b = this.pt(i + 1, lat(this.sp.wrap(i + 1)), lift);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }

  /** How deep the paint at `offset` outside the road edge lies on a joining road, per frame (null: nowhere). */
  private joinDepth(side: number, offset: number): Float32Array | null {
    const joins = this.opts.joins;
    return joins?.length ? edgeDepth(this.sp, joins, side, offset, this.opts.branch === true) : null;
  }

  /** A width taper whose edge lies on a joining road: its chevrons would cross that road's mouth. */
  private onJoin(t: TaperMark): boolean {
    const depths = [this.joinDepth(-1, -0.725), this.joinDepth(1, -0.725)];
    if (!depths[0] && !depths[1]) return false;
    const hit = [newHit()];
    for (let d = 0; d <= t.length; d += 2) {
      if (this.sp.roadHits(t.x + t.tx * d, t.z + t.tz * d, t.hwWide, hit) === 0) continue;
      if (depths.some((e) => e !== null && e[hit[0]!.i]! > 0)) return true;
    }
    return false;
  }

  private row(i0: number, i1: number, lat: (k: number) => number, lift: number): V3[] {
    const out: V3[] = [];
    for (let i = i0; i <= i1; i++) out.push(this.pt(i, lat(this.sp.wrap(i)), lift));
    return out;
  }

  /** Signed lateral of the deck edge on `side` at frame i: the road edge, or a drawbridge gap's inner edge. */
  private deckEdge(i: number, side: number): number {
    const k = this.sp.wrap(i);
    const c = side < 0 ? 0 : 1;
    return this.cut[c][k] ? this.cutEdge[c][k]! : side * this.sp.hw[k]!;
  }

  /** 1 when frame i has a drawbridge gap on `side`. */
  private isCut(i: number, side: number): boolean {
    const k = this.sp.wrap(i);
    return this.cut[side < 0 ? 0 : 1][k] === 1 || this.hole[k] === 1;
  }

  /** Runs [a, b] of frames 0..K that have road (not inside a mandatory jump's chasm). One run without chasms. */
  private roadRuns(): [number, number][] {
    const out: [number, number][] = [];
    let a = 0;
    while (a <= this.K) {
      if (this.hole[a]) {
        a++;
        continue;
      }
      let b = a;
      while (b < this.K && !this.hole[b + 1]) b++;
      out.push([a, b]);
      a = b + 1;
    }
    return out;
  }

  /** Runs [a, b] of frames 0..K that are not cut on `side`. */
  private uncutRuns(side: number): [number, number][] {
    const out: [number, number][] = [];
    let a = 0;
    while (a <= this.K) {
      if (this.isCut(a, side)) {
        a++;
        continue;
      }
      let b = a;
      while (b < this.K && !this.isCut(b + 1, side)) b++;
      out.push([a, b]);
      a = b + 1;
    }
    return out;
  }

  /** Splits frame runs [a, b] at the ice lane: the lane has no edge lines (docs/PLAN-v8-snow.md WP2). */
  private withoutIce(runs: [number, number][]): [number, number][] {
    const surfaces = this.opts.surfaces;
    if (!surfaces?.length) return runs;
    const sp = this.sp;
    const ice = (k: number): boolean => surfaceAtDistance(surfaces, (k + 0.5) * sp.ds, sp.length) === "ice";
    const out: [number, number][] = [];
    for (const [a, b] of runs) {
      let s = a;
      while (s < b) {
        if (ice(s)) {
          s++;
          continue;
        }
        let e = s + 1;
        while (e < b && !ice(e)) e++;
        out.push([s, e]);
        s = e;
      }
    }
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
    const lift = this.opts.branch ? TUNING.track.branch.lift : 0;
    const left = this.row(0, K, (k) => this.deckEdge(k, -1), lift);
    const right = this.row(0, K, (k) => this.deckEdge(k, 1), lift);
    if (this.opts.chunkM && this.opts.chunkM > 0) return this.buildRoadChunks(left, right);
    const md = new MeshData();
    for (const [a, b] of this.roadRuns())
      md.strip(left.slice(a, b + 1), right.slice(a, b + 1), this.upOf(a), (k, side) => [
        side,
        ((a + k) * sp.ds) / ASPHALT_V_METRES,
      ]);
    const road = this.track(md.build("road", this.scene));
    road.material = this.mat("asphalt", new Color3(0.3, 0.3, 0.32));
    if (this.opts.colliders === false) return road;
    if ((this.opts.surfaces?.length ?? 0) > 0) {
      this.buildSurfaceColliders(left, right);
      return road;
    }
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

  /**
   * The road ribbon in pieces of about `chunkM` metres (a long lap: frustum culling and a Havok mesh shape per piece
   * instead of one shape over 15 km). The pieces share their end rows, so there is no seam; uv and normals are the
   * single ribbon's. The first piece is returned as `visuals.road`, the rest are `visuals.roadChunks`. With surface ranges
   * the colliders stay one body per surface run (buildSurfaceColliders), the visual is still in pieces.
   */
  private buildRoadChunks(left: V3[], right: V3[]): Mesh {
    const sp = this.sp;
    const per = Math.max(4, Math.round((this.opts.chunkM ?? 250) / sp.ds));
    const mat = this.mat("asphalt", new Color3(0.3, 0.3, 0.32));
    const surfaceColliders = (this.opts.surfaces?.length ?? 0) > 0;
    let first: Mesh | null = null;
    let n = 0;
    // chunks of `per` frames inside each road run (a mandatory jump's chasm splits the road into runs)
    const pieces: [number, number][] = [];
    for (const [ra, rb] of this.roadRuns()) for (let a = ra; a < rb; a += per) pieces.push([a, Math.min(rb, a + per)]);
    for (const [a, b] of pieces) {
      const md = new MeshData();
      md.strip(left.slice(a, b + 1), right.slice(a, b + 1), this.upOf(a), (k, side) => [
        side,
        ((a + k) * sp.ds) / ASPHALT_V_METRES,
      ]);
      const piece = this.track(md.build(n === 0 ? "road" : `road${n}`, this.scene));
      piece.material = mat;
      if (!first) first = piece;
      else this.roadExtra.push(piece);
      n++;
      if (this.opts.colliders === false || surfaceColliders) continue;
      const agg = new PhysicsAggregate(
        piece,
        PhysicsShapeType.MESH,
        { mass: 0, friction: 0.8, restitution: 0 },
        this.scene,
      );
      agg.shape.filterMembershipMask = CollisionGroup.GROUND;
      agg.shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
      markRoadBody(agg.body);
      this.aggregates.push(agg);
    }
    if (surfaceColliders && this.opts.colliders !== false) this.buildSurfaceColliders(left, right);
    return first!;
  }

  /**
   * The road collider split by surface: consecutive segments (frame k to k+1, classified at their midpoint) of one
   * surface form a run, built from the same frame rows as the render ribbon (shared vertices at the seams, so no lip).
   * Invisible meshes carry the shapes; ice runs get the ICE group only (a car can fall through it later) and a
   * slippery Havok material so wrecks, barriers and car-car contacts slide.
   */
  private buildSurfaceColliders(left: V3[], right: V3[]): void {
    const sp = this.sp;
    const K = this.K;
    const surfaces = this.opts.surfaces ?? [];
    const kindOf = (k: number) => surfaceAtDistance(surfaces, (k + 0.5) * sp.ds, sp.length);
    let a = 0;
    let n = 0;
    while (a < K) {
      if (this.hole[a] || this.hole[a + 1]) {
        a++; // no road between these frames (a mandatory jump's chasm)
        continue;
      }
      const kind = kindOf(a);
      let b = a + 1;
      while (b < K && kindOf(b) === kind && !this.hole[b + 1]) b++;
      const md = new MeshData();
      md.strip(left.slice(a, b + 1), right.slice(a, b + 1), this.upOf(a), (k, side) => [
        side,
        ((a + k) * sp.ds) / ASPHALT_V_METRES,
      ]);
      const mesh = this.track(md.build(`roadCollider${n++}`, this.scene), false);
      mesh.isVisible = false;
      const ice = kind === "ice";
      const agg = new PhysicsAggregate(
        mesh,
        PhysicsShapeType.MESH,
        { mass: 0, friction: ice ? TUNING.track.build.iceFriction : 0.8, restitution: 0 },
        this.scene,
      );
      agg.shape.filterMembershipMask = ice ? CollisionGroup.ICE : CollisionGroup.GROUND;
      agg.shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
      markSurfaceBody(agg.body, kind);
      this.aggregates.push(agg);
      a = b;
    }
  }

  // ------------------------------------------------------------------ lines

  private buildLines(): void {
    const sp = this.sp;
    const white = this.mat("lines", new Color3(0.85, 0.85, 0.82));
    const per = this.opts.chunkM && this.opts.chunkM > 0 ? Math.max(4, Math.round(this.opts.chunkM / sp.ds)) : Infinity;
    for (const side of [-1, 1]) {
      // no edge line over a drawbridge gap on this side (no deck there); a long lap: one mesh per ~chunkM piece
      let md = new MeshData();
      let pieces = 0;
      const flush = (): void => {
        const line = this.track(md.build(`edgeLine${side > 0 ? "R" : "L"}${pieces++ || ""}`, this.scene), true);
        line.material = white;
        this.visuals.lines.push(line);
        md = new MeshData();
      };
      for (const [r0, r1] of outsideRuns(this.withoutIce(this.uncutRuns(side)), this.joinDepth(side, -0.725))) {
        for (let i0 = r0; i0 < r1 || i0 === r0; i0 += per) {
          const i1 = Math.min(r1, i0 + per);
          const at = runFrames(i0, i1);
          const a = at.map((f) => this.ptAt(f, (k) => side * (sp.hw[k]! - 0.9), 0.025));
          const b = at.map((f) => this.ptAt(f, (k) => side * (sp.hw[k]! - 0.55), 0.025));
          md.strip(a, b, this.upOf(Math.floor(i0)), (k, s) => [s, (at[k]! * sp.ds) / ASPHALT_V_METRES]);
          if (per !== Infinity) flush();
          if (i1 >= r1) break;
        }
      }
      if (per === Infinity) flush();
    }
    if (this.opts.branch) return;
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

  // ------------------------------------------------------------------ road looks

  /** Cobbles (a strip of per-cell tinted quads just over the road, inside the edge lines) and, for "cobbleRail", two
   *  steel rails (standard gauge) with a flush groove either side, in one merged vertex-coloured mesh. Visual only. */
  private buildRoadLooks(looks: readonly RoadLookRange[]): void {
    const sp = this.sp;
    const md = new MeshData();
    const hash = (a: number, b: number): number => {
      let h = Math.imul(a ^ 0x9e3779b1, 0x85ebca6b) ^ Math.imul(b + 0x27d4eb2f, 0xc2b2ae35);
      h ^= h >>> 15;
      return (h >>> 0) / 4294967296;
    };
    const RAIL_C = -1.6; // lateral centre of the track, m (left of the line)
    const GAUGE = 1.435;
    for (let i = 0; i < this.K; i++) {
      const d = (i + 0.5) * sp.ds;
      let look: RoadLookRange["look"] | null = null;
      for (const r of looks) if (inArcRange(d, r, sp.length)) look = r.look;
      if (!look || this.isBridge[i]) continue;
      const up = this.upOf(i);
      const hw = Math.min(sp.hw[sp.wrap(i)]!, sp.hw[sp.wrap(i + 1)]!) - 0.95;
      const cells = Math.max(2, Math.round((2 * hw) / 0.9));
      const quad = (l0: number, l1: number, lift: number, col: V3): void => {
        md.quad(
          this.pt(i, l0, lift),
          this.pt(i, l1, lift),
          this.pt(i + 1, l0, lift),
          this.pt(i + 1, l1, lift),
          up,
          col,
        );
      };
      for (let c = 0; c < cells; c++) {
        const t = 0.2 + 0.09 * hash(i, c);
        quad(-hw + (2 * hw * c) / cells, -hw + (2 * hw * (c + 1)) / cells, 0.03, [t, t * 1.02, t * 1.08]);
      }
      if (look === "cobbleRail") {
        for (const side of [-1, 1]) {
          const x = RAIL_C + (side * GAUGE) / 2;
          quad(x - 0.2, x - 0.07, 0.036, [0.06, 0.06, 0.07]); // groove
          quad(x - 0.07, x + 0.07, 0.05, [0.5, 0.48, 0.46]); // rail head
          quad(x + 0.07, x + 0.2, 0.036, [0.06, 0.06, 0.07]);
        }
      }
    }
    if (!md.pos.length) return;
    const mesh = this.track(md.build("roadLooks", this.scene));
    mesh.material = this.mat("roadLooks", new Color3(1, 1, 1));
    this.visuals.lines.push(mesh);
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
    const depths = [this.joinDepth(-1, -0.725), this.joinDepth(1, -0.725)];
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
      const depth = depths[side < 0 ? 0 : 1]!;
      let q = 0;
      for (let k = a; k < b; k += per) {
        const k2 = Math.min(b, k + per);
        if (depth && (depth[k]! > 0 || depth[k2]! > 0)) continue; // on the joining road
        const hw0 = sp.hw[k]!;
        const hw1 = sp.hw[sp.wrap(k2)]!;
        const p00 = this.pt(k, side * (hw0 - 1.4), 0.035);
        const p10 = this.pt(k, side * hw0, 0.035);
        const p01 = this.pt(k2, side * (hw1 - 1.4), 0.035);
        const p11 = this.pt(k2, side * hw1, 0.035);
        const color: [number, number, number] = q++ % 2 === 0 ? [0.78, 0.07, 0.05] : [0.92, 0.92, 0.9];
        md.quad(p00, p10, p01, p11, this.upOf(k), color);
      }
      if (md.idx.length === 0) continue;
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
    const depths = [this.joinDepth(-1, 0.15), this.joinDepth(1, 0.15)]; // none standing on a joining road either
    // no curbs on bridges nor beside a drawbridge gap
    const skip = (i: number): boolean => this.isBridge[i] === 1 || this.isCut(i, -1) || this.isCut(i, 1);
    while (a <= K) {
      if (skip(a)) {
        a++;
        continue;
      }
      let b = a;
      while (b < K && !skip(b + 1) && b - a < maxPoints) b++;
      if (b > a) {
        const parts = [-1, 1].flatMap((side) =>
          outsideRuns([[a, b]], depths[side < 0 ? 0 : 1]!).map(([r0, r1]) => ({ side, r0, r1 })),
        );
        for (const { side, r0, r1 } of parts) {
          const md = new MeshData();
          const at = runFrames(r0, r1);
          const row = (lat: number, lift: number): V3[] =>
            at.map((f) => this.ptAt(f, (k) => side * (sp.hw[k]! + lat), lift));
          const up = this.upOf(Math.floor(r0));
          const out = this.rightOf(Math.floor(r0));
          const outward: V3 = [out[0] * side, out[1] * side, out[2] * side];
          const inward: V3 = [-outward[0], -outward[1], -outward[2]];
          const uv = (k: number, s: 0 | 1): [number, number] => [s, (at[k]! * sp.ds) / ASPHALT_V_METRES];
          const col = (): [number, number, number] => grey;
          md.strip(row(0, 0), row(0, H - CHAMFER), inward, uv, col); // face toward the road
          md.strip(
            row(0, H - CHAMFER),
            row(CHAMFER, H),
            [inward[0] + up[0], inward[1] + up[1], inward[2] + up[2]],
            uv,
            col,
          ); // chamfer
          md.strip(row(CHAMFER, H), row(WIDTH, H), up, uv, col); // top
          md.strip(row(WIDTH, H), row(WIDTH, -0.03), outward, uv, col); // face away from the road
          const curb = this.track(md.build(`curb${n++}`, this.scene));
          curb.material = mat;
          setViewCull(curb, { viewRange: 320 }); // 12 cm high: under a pixel beyond that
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
    // a mandatory jump's guarded stretch always has barriers (no driving round the chasm), whatever the map says
    for (const g of this.opts.gaps ?? []) {
      if (!g.guard) continue;
      for (let i = 0; i <= K; i++)
        if (inGapAlong({ ...g, from: g.guard[0], to: g.guard[1] }, i * sp.ds, sp.length)) want[i] = 1;
    }
    const wallH = TUNING.track.wallHeight;
    const t = TUNING.track.wallThickness;
    const concrete = this.mat("barrier", new Color3(0.55, 0.53, 0.5));
    const parapet = this.mat("parapet", new Color3(0.62, 0.6, 0.57));
    // per side: bridge parapet / barrier wanted, both off beside a drawbridge gap (no deck to stand on)
    const sideMasks = (side: number): { bridge: Uint8Array; want: Uint8Array } => {
      const bridge = new Uint8Array(K + 1);
      const w = new Uint8Array(K + 1);
      for (let i = 0; i <= K; i++) {
        const cut = this.isCut(i, side);
        bridge[i] = cut ? 0 : this.isBridge[i]!;
        w[i] = cut ? 0 : want[i]!;
      }
      return { bridge, want: w };
    };
    const masks = { [-1]: sideMasks(-1), [1]: sideMasks(1) } as Record<
      number,
      { bridge: Uint8Array; want: Uint8Array }
    >;

    // one run list and one lateral-offset rule per side, for the visuals and the colliders alike
    const runsOf = {
      [-1]: barrierRuns(masks[-1]!.bridge, masks[-1]!.want, K),
      [1]: barrierRuns(masks[1]!.bridge, masks[1]!.want, K),
    } as Record<number, BarrierRun[]>;
    const flareAt = (k: number): number => this.flare[Math.min(K, Math.max(0, k))]!;

    // visual strips, one per run
    if (!this.opts.lite) {
      for (const side of [-1, 1]) {
        const piece =
          this.opts.chunkM && this.opts.chunkM > 0 ? Math.max(4, Math.round(this.opts.chunkM / sp.ds)) : Infinity;
        const pieces: { a: number; b: number; kind: BarrierRun["kind"] }[] = [];
        for (const run of runsOf[side]!) {
          for (let a = run.a; a < run.b || a === run.a; a += piece) {
            pieces.push({ a, b: Math.min(run.b, a + piece), kind: run.kind });
            if (a + piece >= run.b) break;
          }
        }
        for (const { a, b, kind } of pieces) {
          const h = kind ? wallH + 0.15 : wallH;
          const inner = (k: number): number => barrierLateral(kind, side, sp.hw[k]!, flareAt(k));
          const outer = (k: number): number => inner(k) + side * t;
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
        }
      }
    }

    // colliders: boxes along the same runs at the same offsets, one static compound body
    const step = TUNING.track.build.barrierStep;
    const lift = (wallH - 0.4) / 2;
    for (const side of [-1, 1]) {
      for (const run of runsOf[side]!) {
        // the box centre line sits in the middle of the wall's thickness; same wrap as the visual rows
        const lat = (i: number): number => {
          const k = sp.wrap(i);
          return barrierLateral(run.kind, side, sp.hw[k]!, flareAt(k)) + side * (t / 2);
        };
        for (const box of barrierBoxes(run, step)) {
          const p0 = this.pt(box.i0, lat(box.i0), lift);
          const p1 = this.pt(box.i1, lat(box.i1), lift);
          const dx = p1[0] - p0[0];
          const dy = p1[1] - p0[1];
          const dz = p1[2] - p0[2];
          const len = Math.hypot(dx, dy, dz);
          const u0 = this.upOf(box.i0);
          const u1 = this.upOf(box.i1);
          const o0 = this.pt(box.i0, lat(box.i0) + side, lift);
          // a piece is a convex hull: an end that meets a neighbour of the run continues as a chamfer behind the
          // neighbour's road-facing face (barrierRuns.ts), a run's own end stays flat and flush
          this.addWallHull(
            [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2],
            [dx / len, dy / len, dz / len],
            [u0[0] + u1[0], u0[1] + u1[1], u0[2] + u1[2]],
            [o0[0] - p0[0], o0[1] - p0[1], o0[2] - p0[2]],
            len,
            t,
            wallH + 0.4,
            box.openA,
            box.openB,
          );
        }
      }
    }
  }

  /** The invisible boundary: thin boxes along every contour (terrain height + `height`), in the wall compound. */
  private *buildBoundaryWall(b: NonNullable<BuilderOptions["boundary"]>): Sliced<void> {
    if (this.opts.colliders === false) return;
    let boxes = 0;
    const ground = (x: number, z: number): number => this.terrain.terrainHeight(x, z);
    const pieces = placeWall(b.contours, {
      thickness: WALL_THICKNESS,
      piece: WALL_PIECE,
      minPiece: WALL_MIN_PIECE,
      outward: b.outward,
      buildings: b.buildings,
      blockades: b.blockades,
    });
    for (const p of pieces) {
      const h = p.length / 2;
      let lo = Infinity;
      let hi = -Infinity;
      for (const t of [-h, 0, h]) {
        const y = ground(p.cx + p.dx * t, p.cz + p.dz * t);
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      }
      const bottom = lo - WALL_SKIRT;
      const top = hi + b.height;
      if (boxes++ % 12 === 0) yield undefined;
      this.addWallBox(
        [p.cx, (bottom + top) / 2, p.cz],
        [p.dx, 0, p.dz],
        [0, 1, 0],
        WALL_THICKNESS,
        top - bottom,
        p.length + 0.4,
      );
    }
  }

  /** A convex-hull wall piece (barrierPieceHull), its z axis along `dir`, y as close to `up` as possible; `outward` points
   *  away from the road (picks which side is the road-facing face). Same filter and material as addWallBox. */
  private addWallHull(
    centre: V3,
    dir: V3,
    up: V3,
    outward: V3,
    length: number,
    width: number,
    height: number,
    openA: boolean,
    openB: boolean,
  ): void {
    if (this.opts.colliders === false) return;
    const z = new Vector3(dir[0], dir[1], dir[2]).normalize();
    const x = Vector3.Cross(new Vector3(up[0], up[1], up[2]), z).normalize();
    const y = Vector3.Cross(z, x).normalize();
    const q = Quaternion.RotationQuaternionFromAxis(x, y, z);
    const sx = x.x * outward[0] + x.y * outward[1] + x.z * outward[2] < 0 ? -1 : 1;
    const b = TUNING.track.build;
    const pos = barrierPieceHull(length, width, height, openA, openB, {
      length: b.barrierChamferLength,
      drop: b.barrierChamferDrop,
      backDrop: b.barrierChamferBackDrop,
    });
    for (let i = 0; i < pos.length; i += 3) pos[i] = pos[i]! * sx;
    const mesh = new Mesh("wallHull", this.scene);
    const vd = new VertexData();
    vd.positions = Float32Array.from(pos);
    vd.indices = Uint32Array.from([0, 1, 2]);
    vd.applyToMesh(mesh);
    const hull = new PhysicsShapeConvexHull(mesh, this.scene);
    mesh.dispose();
    this.addWallShape(hull, centre, q);
  }

  private addWallShape(box: PhysicsShapeBox | PhysicsShapeConvexHull, centre: V3, q: Quaternion): void {
    if (!this.wallShape) {
      this.wallNode = new TransformNode("trackWalls", this.scene);
      this.wallBody = new PhysicsBody(this.wallNode, PhysicsMotionType.STATIC, false, this.scene);
      this.wallShape = new PhysicsShapeContainer(this.scene);
      this.wallShape.filterMembershipMask = CollisionGroup.WALL;
      this.wallShape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    }
    box.material = { friction: 0.1, restitution: 0.1 };
    box.filterMembershipMask = CollisionGroup.WALL;
    box.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    this.wallShape.addChild(box, new Vector3(centre[0], centre[1], centre[2]), q);
    this.wallChildren.push(box);
  }

  /** A box collider with its z axis along `dir` and its y axis as close to `up` as possible. */
  private addWallBox(centre: V3, dir: V3, up: V3, width: number, height: number, length: number): void {
    if (this.opts.colliders === false) return;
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
    this.addWallShape(box, centre, q);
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
      // the slab's edge on each side: beyond the parapet, or a drawbridge gap's inner edge
      const slabEdge = (k: number, s: number): number => (this.isCut(k, s) ? this.deckEdge(k, s) : s * over(k));
      if (!this.opts.lite) {
        const md = new MeshData();
        const lat = (s: number) => (k: number) => slabEdge(k, s);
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
            [this.pt(k, slabEdge(k, -1), -thickness), this.pt(k, slabEdge(k, -1), -0.03)],
            [this.pt(k, slabEdge(k, 1), -thickness), this.pt(k, slabEdge(k, 1), -0.03)],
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
          if (this.isCut(k, side)) continue; // no deck above on this side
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

  // ------------------------------------------------------------------ drawbridge dividers

  /** A low divider wall along each drawbridge gap's inner edge, on the deck side, from DIVIDER_OVERRUN before the lip to
   *  DIVIDER_OVERRUN past the gap's far end: WALL boxes in the wall compound (like the barriers) plus a concrete body
   *  (TrackVisuals.barriers: the barrier material) with a steel cap rail. */
  private buildDividers(allGaps: readonly RampGap[]): void {
    const gaps = allGaps.filter((g) => !g.full);
    const sp = this.sp;
    const H = DIVIDER_HEIGHT;
    const T = DIVIDER_THICKNESS;
    const steel = gaps.length > 0 && !this.opts.lite ? this.mat("dividerRail", new Color3(0.2, 0.22, 0.24)) : null;
    if (steel) steel.specularColor = new Color3(0.35, 0.35, 0.35);
    for (const [gi, g] of gaps.entries()) {
      const i0 = Math.floor((g.from - DIVIDER_OVERRUN) / sp.ds);
      const i1 = Math.ceil((g.to + DIVIDER_OVERRUN) / sp.ds);
      if (i1 - i0 < 2) continue;
      // lateral of the wall's two faces: the gap-side face on the edge, the deck-side face T inward
      const outer = g.inner;
      const inner = g.inner - g.side * T;
      const mid = (outer + inner) / 2;
      // colliders: ~2 m boxes, overlapping a little (no seam for a sliding car to catch)
      const step = Math.max(1, Math.round(2 / sp.ds));
      for (let i = i0; i < i1; i += step) {
        const i2 = Math.min(i1, i + step);
        const lift = (H - DIVIDER_SINK) / 2;
        const p0 = this.pt(i, mid, lift);
        const p1 = this.pt(i2, mid, lift);
        const dx = p1[0] - p0[0];
        const dy = p1[1] - p0[1];
        const dz = p1[2] - p0[2];
        const len = Math.hypot(dx, dy, dz);
        if (len < 1e-6) continue;
        const u0 = this.upOf(i);
        const u1 = this.upOf(i2);
        this.addWallBox(
          [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2],
          [dx / len, dy / len, dz / len],
          [u0[0] + u1[0], u0[1] + u1[1], u0[2] + u1[2]],
          T,
          H + DIVIDER_SINK,
          len + 0.1,
        );
      }
      if (this.opts.lite || !steel) continue;
      const up = this.upOf(i0);
      const r = this.rightOf(i0);
      const toGap: V3 = [r[0] * g.side, r[1] * g.side, r[2] * g.side];
      const toDeck: V3 = [-toGap[0], -toGap[1], -toGap[2]];
      const uv = (k: number, s: 0 | 1): [number, number] => [s, ((i0 + k) * sp.ds) / 4];
      // concrete body up to the rail; its gap-side face drops a metre under the deck (the leaf's pit edge)
      const RAIL = 0.12;
      const body = new MeshData();
      const rowAt = (lat: number, lift: number): V3[] => this.row(i0, i1, () => lat, lift);
      body.strip(rowAt(inner, -0.03), rowAt(inner, H - RAIL), toDeck, uv);
      body.strip(rowAt(outer, -1.0), rowAt(outer, H - RAIL), toGap, uv);
      body.strip(rowAt(inner, H - RAIL), rowAt(outer, H - RAIL), up, uv);
      for (const [k, sgn] of [
        [i0, -1],
        [i1, 1],
      ] as const) {
        const kk = sp.wrap(k);
        const tn: V3 = [sp.tx[kk]! * sgn, sp.ty[kk]! * sgn, sp.tz[kk]! * sgn];
        body.quad(
          this.pt(k, inner, -0.03),
          this.pt(k, outer, -0.03),
          this.pt(k, inner, H - RAIL),
          this.pt(k, outer, H - RAIL),
          tn,
          [1, 1, 1],
        );
      }
      const bodyMesh = this.track(body.build(`divider${gi}`, this.scene));
      bodyMesh.material = this.mat(`dividerConcrete${gi}`, new Color3(0.55, 0.53, 0.5));
      this.shadowCasters.push(bodyMesh);
      this.visuals.barriers.push(bodyMesh);
      // steel cap rail: a flat box section on top, slightly overhanging both faces
      const rail = new MeshData();
      const ri = inner - g.side * 0.04;
      const ro = outer + g.side * 0.04;
      rail.strip(rowAt(ri, H), rowAt(ro, H), up, uv);
      rail.strip(rowAt(ri, H - RAIL), rowAt(ri, H), toDeck, uv);
      rail.strip(rowAt(ro, H - RAIL), rowAt(ro, H), toGap, uv);
      const railMesh = this.track(rail.build(`dividerRail${gi}`, this.scene));
      railMesh.material = steel;
      this.shadowCasters.push(railMesh);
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
