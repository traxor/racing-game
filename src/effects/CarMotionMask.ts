// CarMotionMask: keeps the cars sharp under the screen-based motion blur.
//
// Screen-based blur reconstructs each pixel's motion from depth and the previous camera, i.e. it assumes the whole
// world is static. The chase camera moves with the car, so the car itself (nearly still relative to the camera) got
// the full world-speed streak. A low-res mask of the car meshes (flat white, rendered with the chase camera before
// the post chain) zeroes the blur on car pixels and drops car samples from the background's blur taps, so the
// background streaks without smearing the car into it. The car's shadow moves with the car too, so the mask also
// covers the contact-shadow blob and (with real shadows on) the car flattened onto the ground along the sun.
//
// The blur shader is Babylon's own; the change is injected through PostProcess.RegisterShaderCodeProcessing (one
// extra sampler, a few lines in the SCREEN_BASED branch, GLSL and WGSL). No material gets an extra varying, so the
// WebGPU 16 inter-stage limit is untouched. If the expected shader text is not found the code is left alone (plain
// screen-based blur) and a warning is logged once.
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { Effect } from "@babylonjs/core/Materials/effect";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Frustum } from "@babylonjs/core/Maths/math.frustum";
import { Plane } from "@babylonjs/core/Maths/math.plane";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import type { Scene } from "@babylonjs/core/scene";

/** Name of the motion blur post-process the code processing is registered for. */
export const CAR_MOTION_BLUR_NAME = "carMotionBlur";
const SAMPLER = "carMaskSampler";

// [anchor, replacement] pairs; every anchor must be present exactly as Babylon ships it.
const GLSL_EDITS: [string, string][] = [
  ["uniform vec2 screenSize;", `uniform vec2 screenSize;uniform sampler2D ${SAMPLER};`],
  [
    "vec2 velocity=(ppos.xy-vUV)*motionScale*motionStrength;",
    `vec2 velocity=(ppos.xy-vUV)*motionScale*motionStrength;velocity*=1.0-textureLod(${SAMPLER},vUV,0.0).r;float carWsum=1.0;`,
  ],
  [
    "result+=textureLod(textureSampler,offset1,0.0);}",
    `float carW=1.0-textureLod(${SAMPLER},offset1,0.0).r;result+=textureLod(textureSampler,offset1,0.0)*carW;carWsum+=carW;}`,
  ],
  ["gl_FragColor=result/float(nSamples);", "gl_FragColor=result/carWsum;"],
];
const WGSL_EDITS: [string, string][] = [
  [
    "uniform screenSize: vec2f;",
    `uniform screenSize: vec2f;var ${SAMPLER}Sampler: sampler;var ${SAMPLER}: texture_2d<f32>;`,
  ],
  [
    "var velocity: vec2f=(ppos.xy-input.vUV)*uniforms.motionScale*uniforms.motionStrength;",
    `var velocity: vec2f=(ppos.xy-input.vUV)*uniforms.motionScale*uniforms.motionStrength;velocity*=1.0-textureSampleLevel(${SAMPLER},${SAMPLER}Sampler,input.vUV,0.0).r;var carWsum: f32=1.0;`,
  ],
  [
    "result+=textureSampleLevel(textureSampler,textureSamplerSampler, offset1,0.0);}",
    `let carW: f32=1.0-textureSampleLevel(${SAMPLER},${SAMPLER}Sampler,offset1,0.0).r;result+=textureSampleLevel(textureSampler,textureSamplerSampler, offset1,0.0)*carW;carWsum+=carW;}`,
  ],
  ["fragmentOutputs.color=result/ f32(nSamples);", "fragmentOutputs.color=result/carWsum;"],
];

/** Pure: applies the edits if every anchor is present once; null otherwise. */
export function patchMotionBlurShader(code: string): string | null {
  const edits = code.includes("fn main") ? WGSL_EDITS : GLSL_EDITS;
  for (const [anchor] of edits) if (code.split(anchor).length !== 2) return null;
  let out = code;
  for (const [anchor, repl] of edits) out = out.replace(anchor, repl);
  return out;
}

let registered = false;
let warned = false;

function register(): void {
  if (registered) return;
  registered = true;
  PostProcess.RegisterShaderCodeProcessing(CAR_MOTION_BLUR_NAME, {
    defineCustomBindings: (_name: string, defines: string | null, _uniforms: string[], samplers: string[]) => {
      samplers.push(SAMPLER);
      return defines ?? "";
    },
    processCodeAfterIncludes: (_name: string, shaderType: string, code: string) => {
      if (shaderType !== "fragment") return code;
      const patched = patchMotionBlurShader(code);
      if (patched === null) {
        if (!warned) console.warn("[CarMotionMask] motion blur shader text changed; cars are blurred again");
        warned = true;
        return code;
      }
      return patched;
    },
    bindCustomBindings: (_name: string, effect: Effect) => {
      const mask = CarMotionMask.active;
      if (mask) effect.setTexture(SAMPLER, mask.texture);
    },
  });
}

/** What the mask needs from a car (vehicle/Car.ts). */
export interface MaskCar {
  readonly meshes: readonly AbstractMesh[];
  readonly renderPosition: Vector3;
  /** Root height above the ground at rest (the ground under the car = renderPosition.y - rideHeight). */
  readonly rideHeight: number;
  /** The soft blob under the car (vehicle/ContactShadow.ts), if any. */
  readonly contactShadowMesh: Mesh | null;
  // Batched path (all four needed; a car without them is drawn mesh by mesh, as before): the outline of the car is one
  // merged proxy per class, drawn as thin instances at the car root's rendered pose.
  readonly maskClassId?: string;
  readonly root?: TransformNode;
  /** Meshes that make the outline (merged once, from the geometry at setCars). */
  readonly maskOutlineMeshes?: readonly Mesh[];
  /** Meshes that come and go in a race (weapon mounts, shields): drawn one by one, only for a car within MASK_DYNAMIC_M. */
  readonly maskDynamicMeshes?: readonly Mesh[];
  /** False for a car hidden by distance (Car.setShown): no mask instance. */
  readonly isShown?: boolean;
}

/** Weapon mounts and shields of a car are drawn in the mask only within this distance of the camera. */
export const MASK_DYNAMIC_M = 60;

/** Pure: one source part of a proxy: positions (x y z ...), triangle indices and the row-vector matrix into car-root space. */
export interface ProxyPart {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  matrix: ArrayLike<number>;
}

/** Pure: merges parts into one position-only triangle soup in car-root space (row-vector matrices, as Babylon's). */
export function mergeProxyParts(parts: readonly ProxyPart[]): { positions: Float32Array; indices: Uint32Array } {
  let nv = 0;
  let ni = 0;
  for (const p of parts) {
    nv += Math.floor(p.positions.length / 3);
    ni += p.indices.length - (p.indices.length % 3);
  }
  const positions = new Float32Array(nv * 3);
  const indices = new Uint32Array(ni);
  let vo = 0;
  let io = 0;
  for (const p of parts) {
    const m = p.matrix;
    const n = Math.floor(p.positions.length / 3);
    for (let i = 0; i < n; i++) {
      const x = p.positions[i * 3]!;
      const y = p.positions[i * 3 + 1]!;
      const z = p.positions[i * 3 + 2]!;
      const o = (vo + i) * 3;
      positions[o] = x * m[0]! + y * m[4]! + z * m[8]! + m[12]!;
      positions[o + 1] = x * m[1]! + y * m[5]! + z * m[9]! + m[13]!;
      positions[o + 2] = x * m[2]! + y * m[6]! + z * m[10]! + m[14]!;
    }
    const nt = p.indices.length - (p.indices.length % 3);
    for (let i = 0; i < nt; i++) indices[io + i] = p.indices[i]! + vo;
    io += nt;
    vo += n;
  }
  return { positions, indices };
}

/** Pure: the planar projection along the light (lx, ly, lz; ly < 0) onto y = y0, row vectors (p' = p * S), into `out`. */
export function planarShadowToArray(
  lx: number,
  ly: number,
  lz: number,
  y0: number,
  out: ArrayLike<number> & { [i: number]: number },
): void {
  // prettier-ignore
  const v = [
    1, 0, 0, 0,
    -lx / ly, 0, -lz / ly, 0,
    0, 0, 1, 0,
    (lx * y0) / ly, y0, (lz * y0) / ly, 1,
  ];
  for (let i = 0; i < 16; i++) out[i] = v[i]!;
}

/** Pure: copies a 16-number matrix into slot `slot` of a packed instance buffer. */
export function packMatrix(buffer: { [i: number]: number }, slot: number, m: ArrayLike<number>): void {
  const o = slot * 16;
  for (let i = 0; i < 16; i++) buffer[o + i] = m[i]!;
}

/** One class's merged outline, drawn as thin instances: the cars' own poses, then (shadows on) their flattened copies. */
interface ProxyGroup {
  mesh: Mesh;
  buffer: Float32Array;
  cars: Silhouette[];
  count: number;
}

/** A car farther than this from the camera is left out of the mask render (its blur is not visible at that size). */
export const MASK_CULL_DISTANCE_M = 150;
/** Radius of the sphere around a car's centre that must touch the view for the mask to draw it (covers the projected shadow). */
export const MASK_CULL_RADIUS_M = 8;

/**
 * Pure: does the mask draw a car whose centre is (px, py, pz)? Not when it is farther than `maxDist` from the camera
 * (cx, cy, cz), nor when the sphere of `radius` around the centre is wholly outside one of the six frustum planes
 * (`planes`: nx, ny, nz, d per plane, normals pointing inward, as Babylon's Frustum.GetPlanes; null = no frustum test).
 */
export function maskCarVisible(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  planes: ArrayLike<number> | null,
  maxDist = MASK_CULL_DISTANCE_M,
  radius = MASK_CULL_RADIUS_M,
): boolean {
  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  if (dx * dx + dy * dy + dz * dz > maxDist * maxDist) return false;
  if (planes) {
    for (let i = 0; i + 3 < planes.length; i += 4) {
      if (planes[i]! * px + planes[i + 1]! * py + planes[i + 2]! * pz + planes[i + 3]! < -radius) return false;
    }
  }
  return true;
}

/** Mask resolution: half the render size, at most MASK_MAX_HEIGHT pixels tall (it is sampled with filtering). */
const MASK_MAX_HEIGHT = 540;
function maskSize(scene: Scene): { width: number; height: number } {
  const e = scene.getEngine();
  const w = e.getRenderWidth();
  const h = e.getRenderHeight();
  const k = Math.min(0.5, MASK_MAX_HEIGHT / Math.max(1, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** Steepest light direction used for the flattened silhouettes (caps the shadow length at a low sun). */
const MIN_LIGHT_DOWN = 0.3;

interface Silhouette {
  car: MaskCar;
  /** The meshes drawn one by one: weapons, shields (every mesh of a car without the batched path). */
  items: AbstractMesh[];
  blob: AbstractMesh | null;
  group: ProxyGroup | null;
  /** Decided in updateSilhouettes of each mask render: the car is drawn. */
  drawn: boolean;
  /** ... and its individually drawn meshes too (near cars only). */
  itemsDrawn: boolean;
}

export class CarMotionMask {
  /** The mask the blur shader binds (one race scene at a time). */
  static active: CarMotionMask | null = null;

  readonly texture: RenderTargetTexture;
  private readonly material: StandardMaterial;
  private readonly blobMaterial: StandardMaterial;
  private overridden: AbstractMesh[] = [];
  private silhouettes: Silhouette[] = [];
  private groups: ProxyGroup[] = [];
  /** Merged outline geometry per class, read once from the first car of the class (undamaged then). */
  private readonly proxyData = new Map<string, { positions: Float32Array; indices: Uint32Array } | null>();
  private readonly projection = new Float32Array(16);
  private readonly shadowMatrix = Matrix.Identity();
  private readonly tmpMatrix = new Matrix();
  /** Skip the cars that are far away or outside the view (off while the scene warms up: every variant must compile). */
  cull = false;
  private readonly cullList: AbstractMesh[] = [];
  private readonly planes = new Float64Array(24);
  private readonly viewProj = Matrix.Identity();
  private readonly frustum: Plane[] = [
    new Plane(0, 0, 0, 0),
    new Plane(0, 0, 0, 0),
    new Plane(0, 0, 0, 0),
    new Plane(0, 0, 0, 0),
    new Plane(0, 0, 0, 0),
    new Plane(0, 0, 0, 0),
  ];
  private readonly beforeRender: Observer<number> | null;
  private readonly afterRender: Observer<number> | null;
  private readonly resizeObs: Observer<AbstractEngine> | null;

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
  ) {
    register();
    // explicit size: a { ratio } size is rounded up to a power of two (2048x2048 on a supersampled 4K canvas)
    this.texture = new RenderTargetTexture("carMotionMask", maskSize(scene), scene, {
      generateMipMaps: false,
      generateDepthBuffer: true,
    });
    this.resizeObs = scene.getEngine().onResizeObservable.add(() => this.texture.resize(maskSize(scene)));
    this.texture.activeCamera = camera;
    this.texture.clearColor = new Color4(0, 0, 0, 0);
    this.texture.renderParticles = false;
    this.texture.renderSprites = false;
    const m = new StandardMaterial("carMotionMaskMat", scene);
    m.disableLighting = true;
    m.emissiveColor = new Color3(1, 1, 1);
    // Emissive added after the vertex colours, not multiplied by them: the weapon models carry dark vertex colours, which
    // made their mask nearly black (so they were blurred while the car under them stayed sharp)
    m.useEmissiveAsIllumination = true;
    m.diffuseColor = new Color3(0, 0, 0);
    m.specularColor = new Color3(0, 0, 0);
    m.backFaceCulling = false; // the flattened silhouettes face either way
    m.fogEnabled = false;
    this.material = m;
    // contact-shadow blobs: white with the blob's own radial alpha, blended over black = a soft mask
    const b = new StandardMaterial("carMotionMaskBlobMat", scene);
    b.disableLighting = true;
    b.emissiveColor = new Color3(1, 1, 1);
    b.diffuseColor = new Color3(0, 0, 0);
    b.specularColor = new Color3(0, 0, 0);
    b.backFaceCulling = false;
    b.disableDepthWrite = true;
    b.fogEnabled = false;
    this.blobMaterial = b;
    scene.customRenderTargets.push(this.texture);
    this.beforeRender = this.texture.onBeforeRenderObservable.add(() => this.updateSilhouettes());
    // read after onBeforeRender (objectRenderer._render): the silhouettes are enabled and the per-car decision is made by then.
    // The same reused array every render; renderList itself is never rebuilt (a push onto it marks every mesh light-dirty)
    this.texture.getCustomRenderList = () => this.cullRenderList();
    // The proxies are enabled only for the mask render (alwaysSelectAsActiveMesh would put them in the main pass too):
    // the object renderer notifies onBeforeRender before it picks its meshes.
    this.afterRender = this.texture.onAfterRenderObservable.add(() => this.hideSilhouettes());
    CarMotionMask.active = this;
  }

  /**
   * The cars kept sharp: their outline, their contact-shadow blobs, and (with real shadows on) their cast shadow,
   * approximated by the outline flattened onto the ground plane under the car along the sun direction. Outline and
   * shadow are thin instances of one merged mesh per class (one draw). Weapons and shields are drawn by their own meshes,
   * without a shadow of their own (it falls inside the car's) and never with createInstance: an instance gives its source
   * an INSTANCES shader variant, and whichever of the two variants the warm-up missed then compiled in the race.
   * Replaces the previous list.
   */
  setCars(cars: readonly MaskCar[]): void {
    this.clear();
    const list: AbstractMesh[] = [];
    const byClass = new Map<string, ProxyGroup>();
    for (const car of cars) {
      const sil: Silhouette = { car, items: [], blob: null, group: null, drawn: true, itemsDrawn: true };
      let drawn: readonly Mesh[] = car.meshes as readonly Mesh[];
      const classId = car.maskClassId;
      if (classId !== undefined && car.root && car.maskOutlineMeshes && car.maskDynamicMeshes) {
        let group = byClass.get(classId);
        if (!group) {
          const data = this.proxyFor(classId, car.root, car.maskOutlineMeshes);
          if (data) {
            group = this.makeGroup(classId, data, cars.filter((c) => c.maskClassId === classId).length);
            byClass.set(classId, group);
            list.push(group.mesh);
          }
        }
        if (group) {
          sil.group = group;
          group.cars.push(sil);
          drawn = car.maskDynamicMeshes;
        }
      }
      for (const mesh of drawn) {
        if (mesh.isDisposed()) continue;
        list.push(mesh);
        sil.items.push(mesh);
        this.override(mesh, this.material);
      }
      const blob = car.contactShadowMesh;
      if (blob && !blob.isDisposed()) {
        const tex = (blob.material as StandardMaterial | null)?.diffuseTexture ?? null;
        if (tex) {
          this.blobMaterial.opacityTexture = tex;
          list.push(blob);
          sil.blob = blob;
          this.override(blob, this.blobMaterial);
        }
      }
      this.silhouettes.push(sil);
    }
    this.groups = [...byClass.values()];
    this.texture.renderList = list;
  }

  /** The merged outline of a class (cached): the outline meshes in car-root space, position only. */
  private proxyFor(
    classId: string,
    root: TransformNode,
    meshes: readonly Mesh[],
  ): { positions: Float32Array; indices: Uint32Array } | null {
    if (this.proxyData.has(classId)) return this.proxyData.get(classId)!;
    const inv = root.computeWorldMatrix(true).clone().invert();
    const parts: ProxyPart[] = [];
    for (const m of meshes) {
      if (m.isDisposed() || m.getTotalVertices() === 0) continue;
      const positions = m.getVerticesData(VertexBuffer.PositionKind); // read only, once
      const indices = m.getIndices();
      if (!positions || !indices) continue;
      parts.push({ positions, indices, matrix: m.computeWorldMatrix(true).multiply(inv).m });
    }
    const data = parts.length > 0 ? mergeProxyParts(parts) : null;
    this.proxyData.set(classId, data);
    return data;
  }

  private makeGroup(
    classId: string,
    data: { positions: Float32Array; indices: Uint32Array },
    cars: number,
  ): ProxyGroup {
    const mesh = new Mesh(`carMaskProxy_${classId}`, this.scene);
    const vd = new VertexData();
    vd.positions = data.positions;
    vd.indices = data.indices;
    vd.applyToMesh(mesh, false);
    mesh.layerMask = 0; // never in a normal pass; the mask enables it around its own render
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true; // thin instances: the source's bounding box covers none of them
    mesh.doNotSyncBoundingInfo = true;
    mesh.receiveShadows = false;
    mesh.setEnabled(false);
    // two slots per car (the car and its flattened shadow); the matrices are rewritten each mask render
    const buffer = new Float32Array(16 * Math.max(1, cars * 2));
    mesh.thinInstanceSetBuffer("matrix", buffer, 16, false);
    mesh.thinInstanceCount = 1; // the instance variant of the shader exists from the start (warm-up)
    this.override(mesh, this.material);
    return { mesh, buffer, cars: [], count: 0 };
  }

  private override(mesh: AbstractMesh, mat: StandardMaterial): void {
    this.texture.setMaterialForRendering(mesh, mat);
    this.overridden.push(mesh);
  }

  /** Before each mask render (after the render pose is applied): re-flatten the silhouettes. */
  private updateSilhouettes(): void {
    const sun = this.scene.lights.find((l): l is DirectionalLight => l instanceof DirectionalLight);
    const shadows = !!sun && sun.isEnabled() && !!sun.getShadowGenerator();
    let lx = 0;
    let ly = -1;
    let lz = 0;
    if (sun) {
      const d = sun.direction;
      const len = Math.hypot(d.x, d.y, d.z) || 1;
      lx = d.x / len;
      ly = Math.min(d.y / len, -MIN_LIGHT_DOWN);
      lz = d.z / len;
    }
    const cull = this.cull;
    if (cull) this.readFrustum();
    const cam = this.camera.globalPosition;
    const maxDyn = MASK_DYNAMIC_M * MASK_DYNAMIC_M;
    for (const g of this.groups) g.count = 0;
    for (const sil of this.silhouettes) {
      const car = sil.car;
      const rp = car.renderPosition;
      const present = car.isShown !== false && (!car.root || car.root.isEnabled(false));
      sil.drawn = present && (!cull || maskCarVisible(rp.x, rp.y, rp.z, cam.x, cam.y, cam.z, this.planes));
      const dx = rp.x - cam.x;
      const dy = rp.y - cam.y;
      const dz = rp.z - cam.z;
      sil.itemsDrawn = sil.drawn && (!cull || dx * dx + dy * dy + dz * dz <= maxDyn);
      if (!sil.drawn) continue; // nothing of it is drawn, nothing is computed
      const y0 = rp.y - car.rideHeight;
      // planar projection along the light onto y = y0 (row vectors: p' = p * S)
      planarShadowToArray(lx, ly, lz, y0, this.projection);
      Matrix.FromArrayToRef(this.projection, 0, this.shadowMatrix);
      const S = this.shadowMatrix;
      const g = sil.group;
      if (g && car.root) {
        const world = car.root.computeWorldMatrix(false);
        packMatrix(g.buffer, g.count++, world.m);
        if (shadows) {
          world.multiplyToRef(S, this.tmpMatrix);
          packMatrix(g.buffer, g.count++, this.tmpMatrix.m);
        }
      }
    }
    for (const g of this.groups) {
      if (g.count === 0 && !cull) {
        // warm-up (every variant must compile): one degenerate instance keeps the thin-instance shader variant
        g.buffer.fill(0, 0, 16);
        g.count = 1;
      }
      if (g.count === 0) continue; // not in the render list (cullRenderList), never drawn as a plain mesh
      g.mesh.thinInstanceBufferUpdated("matrix");
      g.mesh.thinInstanceCount = g.count;
      g.mesh.setEnabled(true);
    }
  }

  /** The camera's six frustum planes of this frame into `planes`. */
  private readFrustum(): void {
    const cam = this.camera;
    cam.getViewMatrix().multiplyToRef(cam.getProjectionMatrix(), this.viewProj);
    Frustum.GetPlanesToRef(this.viewProj, this.frustum);
    for (let i = 0; i < 6; i++) {
      const p = this.frustum[i]!;
      this.planes[i * 4] = p.normal.x;
      this.planes[i * 4 + 1] = p.normal.y;
      this.planes[i * 4 + 2] = p.normal.z;
      this.planes[i * 4 + 3] = p.d;
    }
  }

  /** The render list of this mask render: every car, or only the ones decided as drawn by updateSilhouettes. */
  private cullRenderList(): AbstractMesh[] | null {
    if (!this.cull) return null; // the full renderList
    const out = this.cullList;
    out.length = 0;
    for (const g of this.groups) if (g.count > 0) out.push(g.mesh);
    for (const sil of this.silhouettes) {
      if (!sil.drawn) continue;
      if (sil.blob) out.push(sil.blob);
      if (sil.itemsDrawn) for (const m of sil.items) out.push(m);
    }
    return out;
  }

  /** After each mask render: the silhouettes and proxies must never be enabled during the main pass. */
  private hideSilhouettes(): void {
    for (const g of this.groups) g.mesh.setEnabled(false);
  }

  private clear(): void {
    for (const mesh of this.overridden) if (!mesh.isDisposed()) this.texture.setMaterialForRendering(mesh, undefined);
    this.overridden = [];
    this.silhouettes = [];
    for (const g of this.groups) g.mesh.dispose();
    this.groups = [];
    this.texture.renderList = [];
  }

  dispose(): void {
    if (CarMotionMask.active === this) CarMotionMask.active = null;
    this.texture.getCustomRenderList = null;
    if (this.beforeRender) this.texture.onBeforeRenderObservable.remove(this.beforeRender);
    if (this.afterRender) this.texture.onAfterRenderObservable.remove(this.afterRender);
    if (this.resizeObs) this.scene.getEngine().onResizeObservable.remove(this.resizeObs);
    this.clear();
    const i = this.scene.customRenderTargets.indexOf(this.texture);
    if (i >= 0) this.scene.customRenderTargets.splice(i, 1);
    this.texture.dispose();
    this.material.dispose();
    this.blobMaterial.opacityTexture = null; // shared with the contact shadows, not ours to dispose
    this.blobMaterial.dispose();
  }
}
