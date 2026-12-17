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
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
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
  instances: { source: Mesh; inst: InstancedMesh; world: Matrix }[];
  /** Everything of this car the mask draws (meshes, silhouette instances, the blob), fixed at setCars. */
  items: AbstractMesh[];
  /** Decided in updateSilhouettes of each mask render: the car is drawn. */
  drawn: boolean;
}

export class CarMotionMask {
  /** The mask the blur shader binds (one race scene at a time). */
  static active: CarMotionMask | null = null;

  readonly texture: RenderTargetTexture;
  private readonly material: StandardMaterial;
  private readonly blobMaterial: StandardMaterial;
  private overridden: AbstractMesh[] = [];
  private silhouettes: Silhouette[] = [];
  private readonly shadowMatrix = Matrix.Identity();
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
    // The silhouettes are instances of the real car meshes. Left enabled after the mask pass, they were drawn in the
    // main pass too (with the car paint, flattened on the ground: a ghost car beside the player on WebGL), because
    // instances are drawn in their source mesh's batch and alwaysSelectAsActiveMesh skips the layer check. They are
    // enabled only for the mask render: the object renderer notifies onBeforeRender before it picks its meshes.
    this.afterRender = this.texture.onAfterRenderObservable.add(() => this.hideSilhouettes());
    CarMotionMask.active = this;
  }

  /**
   * The cars kept sharp: their meshes, their contact-shadow blobs, and (with real shadows on) their cast shadow,
   * approximated by every car mesh flattened onto the ground plane under the car along the sun direction (hidden
   * instances with layerMask 0, so only this mask renders them). Replaces the previous list.
   */
  setCars(cars: readonly MaskCar[]): void {
    this.clear();
    const list: AbstractMesh[] = [];
    for (const car of cars) {
      const sil: Silhouette = { car, instances: [], items: [], drawn: true };
      for (const mesh of car.meshes) {
        if (mesh.isDisposed()) continue;
        list.push(mesh);
        sil.items.push(mesh);
        this.override(mesh, this.material);
        if (mesh instanceof Mesh && mesh.getTotalVertices() > 0) {
          const inst = mesh.createInstance(`${mesh.name}_maskShadow`);
          inst.layerMask = 0; // never in the main render (the mask's own renderList skips the layer check)
          inst.isPickable = false;
          inst.alwaysSelectAsActiveMesh = true;
          inst.setParent(null);
          inst.setEnabled(false); // enabled only around the mask render (updateSilhouettes / hideSilhouettes)
          sil.instances.push({ source: mesh, inst, world: new Matrix() });
          list.push(inst);
          sil.items.push(inst);
        }
      }
      const blob = car.contactShadowMesh;
      if (blob && !blob.isDisposed()) {
        const tex = (blob.material as StandardMaterial | null)?.diffuseTexture ?? null;
        if (tex) {
          this.blobMaterial.opacityTexture = tex;
          list.push(blob);
          sil.items.push(blob);
          this.override(blob, this.blobMaterial);
        }
      }
      this.silhouettes.push(sil);
    }
    this.texture.renderList = list;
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
    for (const sil of this.silhouettes) {
      const rp = sil.car.renderPosition;
      sil.drawn = !cull || maskCarVisible(rp.x, rp.y, rp.z, cam.x, cam.y, cam.z, this.planes);
      if (!sil.drawn) continue; // its silhouettes stay disabled (hideSilhouettes), nothing is computed
      const y0 = sil.car.renderPosition.y - sil.car.rideHeight;
      // planar projection along the light onto y = y0 (row vectors: p' = p * S)
      // prettier-ignore
      Matrix.FromValuesToRef(
        1, 0, 0, 0,
        -lx / ly, 0, -lz / ly, 0,
        0, 0, 1, 0,
        (lx * y0) / ly, y0, (lz * y0) / ly, 1,
        this.shadowMatrix,
      );
      for (const { source, inst, world } of sil.instances) {
        inst.setEnabled(shadows && source.isEnabled() && source.isVisible);
        if (!shadows) continue;
        source.computeWorldMatrix(true).multiplyToRef(this.shadowMatrix, world);
        inst.freezeWorldMatrix(world); // keeps the reference: `world` is this instance's own matrix
      }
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
    for (const sil of this.silhouettes) {
      if (!sil.drawn) continue;
      for (const m of sil.items) out.push(m);
    }
    return out;
  }

  /** After each mask render: the silhouettes must never be enabled during the main pass. */
  private hideSilhouettes(): void {
    for (const sil of this.silhouettes) for (const { inst } of sil.instances) inst.setEnabled(false);
  }

  private clear(): void {
    for (const mesh of this.overridden) if (!mesh.isDisposed()) this.texture.setMaterialForRendering(mesh, undefined);
    this.overridden = [];
    for (const sil of this.silhouettes) for (const { inst } of sil.instances) inst.dispose();
    this.silhouettes = [];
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
