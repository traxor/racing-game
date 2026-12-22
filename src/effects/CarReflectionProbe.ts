// CarReflectionProbe: ONE shared dynamic reflection cube for every car's paint, glass and rims. It follows the
// view car (a cube is rendered from the car's position, so the road, the trees, the terrain, other cars and the
// sky show up in the body instead of just the static HDR). Distant cars sample the same cube (parallax error, they
// are small on screen).
//
// Cost control:
//  - the render list is tiny: sky, terrain, road + kerbs/lines/pads/bridges/barriers, the OTHER cars and the
//    tree/rock chunks within SCENERY_RANGE (refreshed every LIST_EVERY seconds, never per frame). No grass, plants,
//    pebbles, water, particles, sprites, contact shadows, skid marks, HUD.
//  - per face the list is culled against the 90 degree face frustum (getCustomRenderList, bounding spheres), so a
//    face only draws what it can see.
//  - the cube is refreshed once per `every` frames, without post-processes and the SSAO prepass (a plain
//    RenderTargetTexture is not part of the main camera's chain), but in SLICES (effects/probeSlices.ts): every frame
//    draws 6 / every of the faces, so the cost is the same on average and even from frame to frame (all six faces in
//    every third frame was ~390 extra draws, 2-3 ms, a judder). The faces of one cycle are drawn from the origin
//    captured at the cycle's start; a face that is not due is skipped before its render pass begins (the instance's
//    `_renderToTarget` is wrapped), keeping its old content. The mip chain is built once, when face 5 (the last of a
//    cycle) is done. A first render, a camera cut (setView, a jump of the view car) and the warm-up draw all six at once.
//
// Diffuse light: the PBR shader takes irradiance from reflectionTexture.sphericalPolynomial. Computing it from the
// render target would need a GPU readback, so the cube is given the static environment's polynomial instead,
// rotated by the environment texture's reflection matrix (the HDR is rotated with rotationY so its sun matches the
// theme; the cube is in world space and has an identity matrix). Diffuse lighting therefore stays what it was.
// The materials keep the scene environment until the cube has rendered once and has its polynomial (no black flash).
//
// Feedback loop: the cars in the render list sample this cube themselves, and a texture cannot be read and
// rendered to in one pass (WebGPU validation error). The other cars' paint / glass / rim meshes are therefore drawn
// into the cube with stand-in materials (CarModel.setProbeOverride, RenderTargetTexture.setMaterialForRendering) that
// reflect a tiny constant-colour cube (their reflection of the sky colour in the probe image: second-order, nobody
// sees the difference). The live materials keep the real cube for good: nothing is written to a material per frame
// (a texture assignment marks every sub-mesh texture-dirty and re-prepares the effect).
// The stand-in cube is a render target like the probe and has the same irradiance polynomial.
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Color4 } from "@babylonjs/core/Maths/math.color";
import { Constants } from "@babylonjs/core/Engines/constants";
import { ReflectionProbe } from "@babylonjs/core/Probes/reflectionProbe";
import { SphericalPolynomial } from "@babylonjs/core/Maths/sphericalPolynomial";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import { bigEnough, inRange } from "./viewCulling";
import type { Car } from "../vehicle/Car";
import type { Scenery } from "../scenery/Scenery";
import { cycleFrames, probeSlice } from "./probeSlices";

/** Trees/rocks whose chunk lies within this distance (m) of the view car are drawn into the cube. */
const SCENERY_RANGE = 70;
/** Seconds between render-list refreshes (scenery chunks near the car, cars, sky). */
const LIST_EVERY = 0.5;
/** Probe origin above the car's root (m): roughly the roof line. */
const LIFT = 0.7;
const SQRT2 = Math.SQRT2;
/** The terrain goes into the cube as a coarser copy (every n-th grid line): its 180k triangles would otherwise be
 *  drawn on five of the six faces, about two thirds of everything the probe draws. */
const TERRAIN_STEP = 2;
/** Contribution culling: smallest bounding-sphere radius drawn, as a share of half a face (0.02 = 1.3 of 64 texels). */
const FACE_MIN_RADIUS = 0.02;
/** Road pieces, edge lines and kerbs are drawn within this distance (m): a flat strip covers no texel beyond it. */
const FLAT_RANGE = 220;
const FLAT_NAME = /^(road|edgeLine|curb|kerb)/;

/** The coarse terrain sits this far (m) below the real one so it cannot cover the road, kerbs or pads. */
const TERRAIN_DROP = 0.4;
/** The view car moving this far (m) from the held origin between two renders is a cut: all six faces at once. */
const CUT_DISTANCE = 25;

/** Coarser copy of a regular-grid heightfield mesh (row-major N x N vertices, as Terrain builds it): same material,
 *  invisible except while the probe renders. Null for anything that is not such a grid. */
function coarseGridCopy(scene: Scene, src: Mesh, step: number): Mesh | null {
  const pos = src.getVerticesData(VertexBuffer.PositionKind);
  const nor = src.getVerticesData(VertexBuffer.NormalKind);
  const uv = src.getVerticesData(VertexBuffer.UVKind);
  if (!pos || !nor || !uv) return null;
  const n = Math.round(Math.sqrt(pos.length / 3));
  if (n * n * 3 !== pos.length || n < 2 * step + 1) return null;
  const lines: number[] = [];
  for (let i = 0; i < n - 1; i += step) lines.push(i);
  lines.push(n - 1);
  const m = lines.length;
  const positions = new Float32Array(m * m * 3);
  const normals = new Float32Array(m * m * 3);
  const uvs = new Float32Array(m * m * 2);
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < m; i++) {
      const from = lines[j]! * n + lines[i]!;
      const to = j * m + i;
      positions[to * 3] = pos[from * 3]!;
      positions[to * 3 + 1] = pos[from * 3 + 1]! - TERRAIN_DROP;
      positions[to * 3 + 2] = pos[from * 3 + 2]!;
      for (let k = 0; k < 3; k++) normals[to * 3 + k] = nor[from * 3 + k]!;
      uvs[to * 2] = uv[from * 2]!;
      uvs[to * 2 + 1] = uv[from * 2 + 1]!;
    }
  }
  const indices: number[] = [];
  for (let j = 0; j < m - 1; j++) {
    for (let i = 0; i < m - 1; i++) {
      const a = j * m + i;
      indices.push(a, a + 1, a + m, a + 1, a + m + 1, a + m); // same diagonal as Terrain
    }
  }
  const proxy = new Mesh(`${src.name}_probeLod`, scene);
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = normals;
  vd.uvs = uvs;
  vd.indices = indices;
  vd.applyToMesh(proxy);
  proxy.material = src.material;
  proxy.receiveShadows = src.receiveShadows;
  proxy.isPickable = false;
  proxy.isVisible = false;
  return proxy;
}

export interface CarProbeOptions {
  /** Cube face size, px. */
  size: number;
  /** Render every n-th frame (1 = every frame). */
  every: number;
}

export interface CarProbeSources {
  /** Static meshes to reflect (terrain, road, kerbs, lines, pads, bridges, barriers). */
  fixed: readonly AbstractMesh[];
  /** Every car. The view car's own meshes are never drawn into the cube. */
  cars: readonly Car[];
  /** The car the cube follows. */
  view: Car;
  /** The scenery to take tree/rock chunks from (may arrive later: setScenery). */
  scenery: Scenery | null;
  /** The scene environment's resolution: resolves when scene.environmentTexture is final. */
  envReady: Promise<void>;
}

/** p(R n) as a polynomial again: `src` is the quadratic form  L.n + n^T Q n  per colour channel (the spherical
 *  polynomial has no constant term, the ambient is folded into xx/yy/zz) and `m` the rotation applied to the
 *  normal before the lookup (Babylon row-vector convention: n' = n * m). */
function rotatePolynomial(src: SphericalPolynomial, m: Matrix): SphericalPolynomial {
  // A[:, k] = image of axis k
  const a: number[][] = [[], [], []];
  const e = new Vector3();
  const t = new Vector3();
  for (let k = 0; k < 3; k++) {
    e.set(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0);
    Vector3.TransformNormalToRef(e, m, t);
    a[0]![k] = t.x;
    a[1]![k] = t.y;
    a[2]![k] = t.z;
  }
  const out = new SphericalPolynomial();
  const lin = [src.x, src.y, src.z];
  for (let c = 0; c < 3; c++) {
    const ch = (v: Vector3): number => (c === 0 ? v.x : c === 1 ? v.y : v.z);
    const l = lin.map(ch);
    const q = [
      [ch(src.xx), ch(src.xy) / 2, ch(src.zx) / 2],
      [ch(src.xy) / 2, ch(src.yy), ch(src.yz) / 2],
      [ch(src.zx) / 2, ch(src.yz) / 2, ch(src.zz)],
    ];
    // L'_k = sum_i L_i A_ik ; Q' = A^T Q A
    const l2 = [0, 1, 2].map((k) => l[0]! * a[0]![k]! + l[1]! * a[1]![k]! + l[2]! * a[2]![k]!);
    const q2 = [0, 1, 2].map((i) =>
      [0, 1, 2].map((j) => {
        let s = 0;
        for (let p = 0; p < 3; p++) for (let r = 0; r < 3; r++) s += a[p]![i]! * q[p]![r]! * a[r]![j]!;
        return s;
      }),
    );
    const set = (v: Vector3, x: number): void => {
      if (c === 0) v.x = x;
      else if (c === 1) v.y = x;
      else v.z = x;
    };
    set(out.x, l2[0]!);
    set(out.y, l2[1]!);
    set(out.z, l2[2]!);
    set(out.xx, q2[0]![0]!);
    set(out.yy, q2[1]![1]!);
    set(out.zz, q2[2]![2]!);
    set(out.xy, q2[0]![1]! * 2);
    set(out.yz, q2[1]![2]! * 2);
    set(out.zx, q2[2]![0]! * 2);
  }
  return out;
}

/** Face axes in ReflectionProbe's order: +x, -x, -y, +y, +z, -z (up-vector independent for a 90 degree face).
 *  [axis, u, v] as component indices plus the sign of the axis. */
const FACES: readonly { a: 0 | 1 | 2; s: 1 | -1; u: 0 | 1 | 2; v: 0 | 1 | 2 }[] = [
  { a: 0, s: 1, u: 1, v: 2 },
  { a: 0, s: -1, u: 1, v: 2 },
  { a: 1, s: -1, u: 0, v: 2 },
  { a: 1, s: 1, u: 0, v: 2 },
  { a: 2, s: 1, u: 0, v: 1 },
  { a: 2, s: -1, u: 0, v: 1 },
];

export class CarReflectionProbe {
  readonly size: number;
  readonly every: number;
  private readonly scene: Scene;
  private readonly probe: ReflectionProbe;
  private readonly standIn: RenderTargetTexture;
  private readonly cars: readonly Car[];
  private view: Car;
  private readonly fixed: AbstractMesh[];
  private readonly proxies: Mesh[] = [];
  /** The mesh each proxy (same index) stands in for. */
  private readonly proxySources: AbstractMesh[] = [];
  private readonly flat = new Set<AbstractMesh>();
  private scenery: Scenery | null;
  private readonly master: AbstractMesh[] = [];
  private readonly faceList: AbstractMesh[] = [];
  /** The cube's origin: captured at the start of a slice cycle and held to its end (the culling reads it). */
  private readonly origin = new Vector3();
  /** Where the view car is now (set by update, read when a cycle starts). */
  private readonly live = new Vector3();
  /** Faces drawn by the render in progress (all true outside the sliced mode). */
  private readonly due = [true, true, true, true, true, true];
  private firstDue = 0;
  private lastDue = 5;
  /** Slice cycle length in frames; 1 = every render draws all six faces (no slicing). */
  private readonly cycle: number;
  private slicing = false;
  private renderCount = 0;
  /** Where in the cycle the next render is; a render that is not a cycle's first continues the held origin. */
  private cycleStep = 0;
  private cycleEnds = true;
  private fullNext = true;
  private readonly axis = [0, 0, 0];
  /** Warm-up mode (beginWarm .. endWarm): every face renders this list instead of the culled one. */
  private warmList: AbstractMesh[] | null = null;
  private warmAll: AbstractMesh[] = [];
  private warmAt = 0;
  private readonly warmEnabled: AbstractMesh[] = [];
  private warmRefresh = 1;
  private listTimer = 0;
  private rendered = false;
  private hasSh = false;
  private active = false;
  private disposed = false;
  private readonly observers: { before: Observer<number>; after: Observer<number> };

  constructor(scene: Scene, opts: CarProbeOptions, src: CarProbeSources) {
    this.scene = scene;
    this.size = opts.size;
    this.every = opts.every;
    this.cars = src.cars;
    this.view = src.view;
    // heightfield meshes are swapped for coarse copies that are visible only during the probe pass
    this.fixed = src.fixed.map((m) => {
      if (m.name !== "terrain") return m;
      const proxy = coarseGridCopy(scene, m as Mesh, TERRAIN_STEP);
      if (!proxy) return m;
      this.proxies.push(proxy);
      this.proxySources.push(m);
      return proxy;
    });
    for (const m of this.fixed) if (FLAT_NAME.test(m.name)) this.flat.add(m);
    this.scenery = src.scenery;
    const standIn = new RenderTargetTexture(
      "carProbeStandIn",
      4,
      scene,
      false,
      true,
      Constants.TEXTURETYPE_HALF_FLOAT,
      true,
    );
    standIn.gammaSpace = false;
    standIn.clearColor = new Color4(0.3, 0.38, 0.5, 1);
    standIn.renderList = [];
    standIn.renderParticles = false;
    standIn.renderSprites = false;
    standIn.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
    this.standIn = standIn;
    // HDR half-float, linear, with mips (rough surfaces sample the blurrier levels through the PBR LOD lookup)
    // linearSpace false on purpose: with true, Babylon's probe sets scene.imageProcessingConfiguration.applyByPostProcess
    // before every refresh and restores it after. Without the HDR post pipeline (post off: the low preset, phones, a GPU
    // workaround) the value really changes, and each change marks every material in the scene image-processing dirty:
    // ~70 ms each way on a grand map, so every refresh was a ~150 ms frame (measured on Five Boroughs: 16 -> 62 fps).
    // The main pass never applies image processing in the material (the pipeline does it, or nothing does), so the cube
    // holds the same linear colours either way; the texture is linear (gammaSpace false, as linearSpace would set it).
    const probe = new ReflectionProbe("carProbe", opts.size, scene, true, true, false);
    this.probe = probe;
    const cube = probe.cubeTexture;
    cube.gammaSpace = false;
    this.cycle = cycleFrames(opts.every);
    cube.refreshRate = Math.max(1, Math.round(opts.every));
    // PBR picks the mip from the roughness through lodGenerationScale/Offset (a render target defaults to 0 = always
    // the sharp level, the prefiltered HDR uses 0.8): the plain box-filtered chain is blurrier the rougher the paint
    cube.lodGenerationScale = 0.8;
    cube.renderParticles = false;
    cube.renderSprites = false;
    cube.renderList = this.master;
    cube.getCustomRenderList = (face): AbstractMesh[] => this.cullFace(face);
    this.observers = {
      before: cube.onBeforeRenderObservable.add((face) => {
        if (face === this.firstDue) for (const p of this.proxies) p.isVisible = true;
      }),
      after: cube.onAfterRenderObservable.add((face) => {
        if (face !== this.lastDue) return;
        for (const p of this.proxies) p.isVisible = false;
        if (!this.active && this.cycleEnds) {
          this.rendered = true;
          this.tryActivate();
        }
      }),
    };
    this.installSlicing(cube);
    // Babylon renders a cube that a visible material uses as its reflectionTexture (scene._materialsRenderTargets),
    // once per refresh. Nothing uses it before activation, so it is driven as a custom render target until then.
    scene.customRenderTargets.push(standIn, cube);
    this.refreshList();
    void src.envReady.then(() => {
      if (this.disposed) return;
      this.applySh();
      this.tryActivate();
    });
  }

  /**
   * Wraps the cube's `_renderToTarget` (private in Babylon's typings, called once per face by its `_render`) so that a
   * face that is not due begins no render pass at all. Needs refreshRate 1 (a render per frame, the slicing is ours).
   * If the member is missing the probe keeps Babylon's refresh rate and draws all six faces in every n-th frame.
   */
  private installSlicing(cube: RenderTargetTexture): void {
    if (this.cycle < 2) return;
    const rtt = cube as unknown as { _renderToTarget?: (face: number, ...rest: unknown[]) => void };
    const original = rtt._renderToTarget;
    if (typeof original !== "function" || !cube.isCube) {
      console.warn("[CarReflectionProbe] RenderTargetTexture._renderToTarget not found; rendering all faces at once");
      return;
    }
    rtt._renderToTarget = (face: number, ...rest: unknown[]): void => {
      if (face === 0) this.planRender();
      if (this.due[face]) original.call(cube, face, ...rest);
    };
    cube.refreshRate = 1;
    this.slicing = true;
  }

  /** Called at the start of every cube render (face 0): decides which faces this render draws and from where. */
  private planRender(): void {
    const live = this.live;
    const o = this.origin;
    const cut =
      this.fullNext ||
      !this.rendered ||
      this.warmList !== null ||
      Math.hypot(live.x - o.x, live.y - o.y, live.z - o.z) > CUT_DISTANCE;
    let first = 0;
    let last = 5;
    let end = true;
    if (cut || !this.slicing) {
      this.due.fill(true);
      o.copyFrom(live);
      this.cycleStep = 0;
      this.fullNext = false;
    } else {
      const s = probeSlice(this.cycleStep, this.cycle);
      if (s.start) o.copyFrom(live);
      this.due.fill(false);
      for (const f of s.faces) this.due[f] = true;
      first = s.faces[0] ?? 0;
      last = s.faces[s.faces.length - 1] ?? 5;
      end = s.end;
      this.cycleStep = s.end ? 0 : this.cycleStep + 1;
    }
    this.firstDue = first;
    this.lastDue = last;
    this.cycleEnds = end;
    this.renderCount++;
    this.probe.position.copyFrom(o);
  }

  /** Renders that planRender has planned (debug / tests). */
  get renders(): number {
    return this.renderCount;
  }

  /** The cube (assigned to the car materials once it is ready). */
  get texture(): BaseTexture {
    return this.probe.cubeTexture;
  }

  /** The track materials were rebuilt (live settings change): disposing the old ones took them off the coarse copies
   *  too, so these take their source's new one. */
  refreshProxyMaterials(): void {
    this.proxies.forEach((p, i) => (p.material = this.proxySources[i]!.material));
  }

  /** The scenery was rebuilt (live settings change): take its chunks from now on. */
  setScenery(s: Scenery | null): void {
    this.scenery = s;
    this.listTimer = 0;
  }

  /**
   * The view car changed (RaceSession.setViewCar): the cube follows `car` from the next update, whose list refresh puts
   * the old view car into the cube and takes the new one out. Nothing is created: every car got its stand-in materials
   * at activation and the warm-up rendered the view car's too (beginWarm).
   */
  setView(car: Car): void {
    if (this.disposed || car === this.view || !this.cars.includes(car)) return;
    this.view = car;
    this.listTimer = 0;
    this.fullNext = true; // a camera cut: the next render redraws every face from the new car
  }

  /** Per frame, before scene.render(): moves the cube to the view car and refreshes the render list on a timer. */
  update(dt: number): void {
    if (this.disposed) return;
    const p = this.view.renderPosition;
    this.live.set(p.x, p.y + LIFT, p.z);
    if (!this.slicing) {
      this.probe.position.copyFrom(this.live);
      this.origin.copyFrom(this.live);
    }
    this.listTimer -= dt;
    if (this.listTimer <= 0) this.refreshList();
  }

  /**
   * Shader warm-up (RaceSession.warmUp, before the real renders): until endWarm(), every cube face renders one mesh
   * per distinct material of everything the probe can ever draw (fixed meshes, sky, the other cars, every scenery
   * chunk, far ones temporarily enabled), and the cube refreshes every frame. The probe pass has its own shader
   * variants (no prepass), so without this each material compiled the first time the probe met it mid-race
   * (Skyline: ~20 PBR compiles, a 300 ms task, half a second into the race).
   */
  beginWarm(): void {
    if (this.disposed || this.warmList) return;
    // one mesh per shader variant: the nearest to the probe, since a far scenery chunk has no LOD at the probe's
    // distance (Babylon's LOD pick skips it: nothing compiles)
    const best = new Map<string, { m: AbstractMesh; d: number }>();
    const o = this.view.renderPosition;
    const add = (m: AbstractMesh, into = best): void => {
      const mat = m.material;
      if (!mat || m.isDisposed()) return;
      // everything that changes the shader variant for one material: instancing, vertex streams, scaling, lights,
      // shadows received (barrierMat: the barriers receive, the tunnel tube does not)
      const kinds = m instanceof Mesh ? m.getVerticesDataKinds().join(",") : "";
      m.computeWorldMatrix(true);
      const key = `${mat.uniqueId}:${m.hasThinInstances ? 1 : 0}:${m.hasInstances ? 1 : 0}:${m.nonUniformScaling ? 1 : 0}:${m.useVertexColors ? 1 : 0}${m.hasVertexAlpha ? 1 : 0}:${m.lightSources.length}:${m.receiveShadows ? 1 : 0}:${kinds}`;
      const c = m.getBoundingInfo().boundingSphere.centerWorld;
      const d = m.infiniteDistance ? 0 : Math.hypot(c.x - o.x, c.z - o.z);
      const prev = into.get(key);
      if (!prev || d < prev.d) into.set(key, { m, d });
    };
    for (const m of this.fixed) add(m);
    for (const m of this.scene.meshes) if (m.infiniteDistance) add(m);
    for (const c of this.cars) if (c !== this.view) for (const m of c.meshes) add(m);
    if (this.scenery) for (const ch of this.scenery.reflectChunks) for (const m of ch.meshes) add(m);
    // the view car's own meshes last (after the first batch has activated the probe, so they render with their stand-in
    // materials): never drawn into the cube while it is the view car, but they are once setViewCar moves the view on
    const own = new Map<string, { m: AbstractMesh; d: number }>();
    for (const m of this.view.meshes) add(m, own);
    const list: AbstractMesh[] = [];
    for (const { m } of best.values()) list.push(m);
    for (const { m } of own.values()) list.push(m);
    this.warmAll = list;
    this.warmAt = 0;
    this.warmList = [];
    const cube = this.probe.cubeTexture;
    this.warmRefresh = cube.refreshRate;
    cube.refreshRate = 1;
  }

  /**
   * Next warm-up batch: the following `n` meshes of the warm list become the faces' list. Each render compiles its
   * batch on the main thread, so small batches keep the load's tasks short. False when the list is used up.
   */
  nextWarmBatch(n: number): boolean {
    if (!this.warmList || this.warmAt >= this.warmAll.length) return false;
    const list = this.warmList;
    // far meshes are enabled for their own batch only: enabled all at once, every one of them met the main, shadow
    // and other passes in the first render (24 compiles, a 0.5 s task)
    this.disableWarmed();
    let k = 0;
    for (; k < n && this.warmAt < this.warmAll.length; k++) {
      const m = this.warmAll[this.warmAt++]!;
      list[k] = m;
      if (!m.isEnabled()) {
        m.setEnabled(true);
        this.warmEnabled.push(m);
      }
    }
    list.length = k;
    return true;
  }

  endWarm(): void {
    if (!this.warmList) return;
    this.warmList = null;
    this.warmAll = [];
    this.disableWarmed();
    this.probe.cubeTexture.refreshRate = this.warmRefresh;
    this.listTimer = 0;
  }

  private disableWarmed(): void {
    for (const m of this.warmEnabled) if (!m.isDisposed()) m.setEnabled(false);
    this.warmEnabled.length = 0;
  }

  /** Number of meshes currently in the (unculled) render list. */
  get listSize(): number {
    return this.master.length;
  }

  private applySh(): void {
    const env = this.scene.environmentTexture;
    const poly = env?.sphericalPolynomial;
    if (!env || !poly) return;
    // rotation the shader applies to the normal for the environment (identity for the cube, which is world space)
    const rot = env.getReflectionTextureMatrix();
    this.probe.cubeTexture.sphericalPolynomial = rotatePolynomial(poly, rot);
    this.standIn.sphericalPolynomial = rotatePolynomial(poly, rot);
    this.hasSh = true;
  }

  private tryActivate(): void {
    if (this.active || this.disposed || !this.rendered || !this.hasSh) return;
    this.active = true;
    this.dropCustomTarget(); // from here on the car materials pull the cube into the frame (no double render)
    const cube = this.probe.cubeTexture;
    // every car, the view car too (its meshes are not in the cube until setViewCar moves the view to another car: then
    // nothing has to be created mid-race); before the cube is sampled
    for (const c of this.cars) c.setProbeOverride(cube, this.standIn);
    for (const c of this.cars) c.setReflectionTexture(cube);
  }

  private dropCustomTarget(): void {
    const list = this.scene.customRenderTargets;
    const i = list.indexOf(this.probe.cubeTexture);
    if (i >= 0) list.splice(i, 1);
  }

  private refreshList(): void {
    this.listTimer = LIST_EVERY;
    // Built by index and then truncated: the cube's renderList is an observed array, and a push onto an empty list
    // (or a splice that empties it) makes Babylon mark EVERY scene mesh light-dirty, so every material re-prepared its
    // effect for every sub-mesh in every pass twice a second. Index writes and `length =` are not observed.
    const list = this.master;
    let n = 0;
    for (const m of this.fixed) list[n++] = m;
    for (const m of this.scene.meshes) if (m.infiniteDistance && m.isEnabled()) list[n++] = m; // the sky
    for (const c of this.cars) if (c !== this.view) for (const m of c.meshes) list[n++] = m;
    const s = this.scenery;
    if (s) {
      const o = this.live;
      for (const ch of s.reflectChunks) {
        if (Math.hypot(ch.x - o.x, ch.z - o.z) - (ch.radius ?? s.chunkRadius) < SCENERY_RANGE)
          for (const m of ch.meshes) list[n++] = m;
      }
    }
    list.length = n;
  }

  /** The master list culled against one face's 90 degree frustum (bounding spheres, conservative). */
  private cullFace(face: number): AbstractMesh[] {
    if (this.warmList) return this.warmList;
    const out = this.faceList;
    out.length = 0;
    const f = FACES[face]!;
    const o = this.origin;
    for (const m of this.master) {
      if (m.infiniteDistance) {
        out.push(m);
        continue;
      }
      const bs = m.getBoundingInfo().boundingSphere;
      const c = bs.centerWorld;
      const r = bs.radiusWorld + 1; // slack: world matrices may be one frame old
      const dx = c.x - o.x;
      const dy = c.y - o.y;
      const dz = c.z - o.z;
      const d = this.axis;
      d[0] = dx;
      d[1] = dy;
      d[2] = dz;
      const t = d[f.a]! * f.s;
      if (t < -r) continue;
      const lim = t + r * SQRT2;
      if (Math.abs(d[f.u]!) > lim || Math.abs(d[f.v]!) > lim) continue;
      // contribution culling: a mesh under about a texel of the face, and flat road pieces seen edge-on from far away
      const d2 = dx * dx + dy * dy + dz * dz;
      if (!bigEnough(d2, bs.radiusWorld, 1, FACE_MIN_RADIUS)) continue;
      if (this.flat.has(m) && !inRange(d2, bs.radiusWorld, FLAT_RANGE)) continue;
      out.push(m);
    }
    return out;
  }

  dispose(): void {
    if (this.disposed) return;
    this.endWarm();
    this.disposed = true;
    const cube = this.probe.cubeTexture;
    this.dropCustomTarget();
    for (const c of this.cars) c.setProbeOverride(null, null);
    for (const c of this.cars) c.setReflectionTexture(null); // back to the scene environment before the cube goes
    cube.onBeforeRenderObservable.remove(this.observers.before);
    cube.onAfterRenderObservable.remove(this.observers.after);
    cube.getCustomRenderList = null;
    delete (cube as unknown as { _renderToTarget?: unknown })._renderToTarget; // back to the prototype's
    cube.renderList = null;
    this.master.length = 0;
    this.faceList.length = 0;
    const j = this.scene.customRenderTargets.indexOf(this.standIn);
    if (j >= 0) this.scene.customRenderTargets.splice(j, 1);
    this.probe.dispose();
    this.standIn.dispose();
    for (const p of this.proxies) p.dispose();
    this.proxies.length = 0;
    this.proxySources.length = 0;
  }
}
