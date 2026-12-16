// Lighting of the garage: four lights (one with a shadow), the image-based light baked ONCE from the finished room,
// and the post-processing chain. A night interior has no sky, so the reflection cube is a probe rendered inside the room
// (twice: the second pass sees the first one's bounce light), prefiltered like Environment.buildProceduralEnvironment.
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Light } from "@babylonjs/core/Lights/light";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { SpotLight } from "@babylonjs/core/Lights/spotLight";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { ImageProcessingConfiguration } from "@babylonjs/core/Materials/imageProcessingConfiguration";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { Material } from "@babylonjs/core/Materials/material";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { DefaultRenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import { ReflectionProbe } from "@babylonjs/core/Probes/reflectionProbe";
import type { Scene } from "@babylonjs/core/scene";
import type { GraphicsConfig } from "../../../app/GraphicsConfig";
import { TUNING } from "../../../config/tuning";
import { makePause } from "../../../core/slicing";
import type { BuildPacing } from "../../../core/slicing";
import { CubeView } from "../../../effects/Environment";

export interface GarageLights {
  readonly key: SpotLight;
  readonly wall: SpotLight;
  readonly rim: SpotLight;
  readonly fill: HemisphericLight;
  /** The key light's shadow generator (the car casts), null with shadows off. */
  readonly shadows: ShadowGenerator | null;
  /** Extra ambient during the first probe pass (stands in for bounce light that is not there yet). */
  setProbeBoost(k: number): void;
  dispose(): void;
}

/** Key light position: the softbox hangs above the car, a little toward the camera and to the left, so the shadow shows. */
export const KEY_POS = new Vector3(-3.0, 5.0, 3.0);

export function createLights(scene: Scene, graphics: GraphicsConfig): GarageLights {
  const key = new SpotLight("garageKey", KEY_POS.clone(), new Vector3(3, -4.4, -3).normalize(), 1.8, 10, scene);
  // wide cones with a steep falloff: the light fades out before the cone ends, so no hard circle shows on the floor
  key.shadowAngleScale = 0.6;
  key.diffuse = new Color3(1, 0.93, 0.82);
  key.specular = new Color3(1, 0.95, 0.88);
  key.intensity = 11;
  key.range = 16;

  const wall = new SpotLight(
    "garageWall",
    new Vector3(0, 5.2, -2.2),
    new Vector3(0, -0.55, -1).normalize(),
    2.3,
    5,
    scene,
  );
  wall.diffuse = new Color3(1, 0.74, 0.46);
  wall.specular = new Color3(1, 0.8, 0.55);
  wall.intensity = 3.2;
  wall.range = 12;

  const rim = new SpotLight(
    "garageRim",
    new Vector3(-6.4, 3.4, -4.6),
    new Vector3(0.75, -0.32, 0.55).normalize(),
    2.0,
    7,
    scene,
  );
  rim.diffuse = new Color3(0.3, 0.7, 1);
  rim.specular = new Color3(0.4, 0.8, 1);
  rim.intensity = 5;
  rim.range = 15;

  for (const l of [key, wall, rim]) l.falloffType = Light.FALLOFF_STANDARD; // the car's materials default to physical falloff
  const fill = new HemisphericLight("garageFill", new Vector3(0.2, 1, 0.3), scene);
  fill.diffuse = new Color3(0.42, 0.48, 0.65);
  fill.groundColor = new Color3(0.16, 0.12, 0.1);
  fill.specular = Color3.Black();
  const FILL = 0.14;
  fill.intensity = FILL;

  let shadows: ShadowGenerator | null = null;
  if (graphics.shadows !== "off") {
    const size = graphics.shadows === "low" ? 1024 : 2048;
    shadows = new ShadowGenerator(size, key);
    shadows.usePercentageCloserFiltering = true;
    shadows.filteringQuality = ShadowGenerator.QUALITY_HIGH;
    shadows.bias = 0.0006;
    shadows.normalBias = 0.012;
    shadows.darkness = 0.25;
    shadows.transparencyShadow = false;
  }
  return {
    key,
    wall,
    rim,
    fill,
    shadows,
    setProbeBoost(k: number): void {
      fill.intensity = FILL * k;
    },
    dispose(): void {
      shadows?.dispose();
      key.dispose();
      wall.dispose();
      rim.dispose();
      fill.dispose();
    },
  };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const PROBE_SIZE = 256;
/** Mip levels of extra blur in the reflections. */
const CAR_REFLECTION_BLUR = 2.2;

/** Renders the scene by hand, away from the canvas (a camera output target), so a build behind a visible menu never flashes. */
export class OffscreenRenderer {
  private readonly rt: RenderTargetTexture;
  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
  ) {
    this.rt = new RenderTargetTexture("garageNullTarget", 16, scene, false);
    this.rt.renderList = [];
  }
  /** One render into the dummy target. */
  render(): void {
    const engine = this.scene.getEngine();
    const prev = this.camera.outputRenderTarget;
    this.camera.outputRenderTarget = this.rt;
    engine.beginFrame();
    try {
      this.scene.render();
    } finally {
      engine.endFrame();
      this.camera.outputRenderTarget = prev;
    }
  }
  /** Renders until every shader and pipeline is ready and `extra` more frames have been drawn. */
  async settle(isCancelled: () => boolean, extra = 3, timeoutMs = 6000): Promise<void> {
    const engine = this.scene.getEngine();
    const t0 = performance.now();
    let calm = 0;
    while (calm < extra + 3 && performance.now() - t0 < timeoutMs) {
      this.render();
      await sleep(16);
      if (isCancelled()) return;
      const waited = (engine as unknown as { _lastPipelineWaitFrameId?: number })._lastPipelineWaitFrameId ?? -1e9;
      if (this.scene.isReady() && engine.frameId - waited >= 2) calm++;
      else calm = 0;
    }
  }
  dispose(): void {
    this.rt.dispose();
  }
}

export interface BakedEnvironment {
  /** The prefiltered cube (scene.environmentTexture); never hand it to a car. */
  readonly cube: BaseTexture;
  /** A view for cars: disposing a car's materials does not dispose the shared cube. */
  readonly view: CubeView;
  dispose(): void;
}

async function bakeOnce(
  scene: Scene,
  renderer: OffscreenRenderer,
  meshes: readonly AbstractMesh[],
  overrides: readonly [AbstractMesh, Material][],
  isCancelled: () => boolean,
): Promise<ReflectionProbe | null> {
  const engine = scene.getEngine();
  const probe = new ReflectionProbe("garageProbe", PROBE_SIZE, scene, true, true, true);
  probe.position.set(0, 1.2, 0);
  probe.renderList = [...meshes];
  for (const [m, mat] of overrides) probe.cubeTexture.setMaterialForRendering(m, mat);
  scene.customRenderTargets.push(probe.cubeTexture); // a probe only renders when something asks for it
  probe.refreshRate = 1;
  const t0 = performance.now();
  let renders = 0;
  for (;;) {
    renderer.render();
    await sleep(4);
    if (isCancelled()) {
      probe.dispose();
      return null;
    }
    const waited = (engine as unknown as { _lastPipelineWaitFrameId?: number })._lastPipelineWaitFrameId ?? -1e9;
    renders = scene.isReady() ? renders + 1 : 0;
    if (renders >= 3 && performance.now() - t0 > 100 && (engine.frameId - waited >= 2 || renders >= 40)) break;
    if (performance.now() - t0 > 8000) break;
  }
  probe.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
  renderer.render();
  engine.flushFramebuffer();
  const cube = probe.cubeTexture;
  void cube.sphericalPolynomial;
  await cube.getInternalTexture()?._sphericalPolynomialPromise;
  if (isCancelled()) {
    probe.dispose();
    return null;
  }
  // the cube is now a texture to read, never a target again (a read and a write in one pass is a WebGPU validation error)
  const targets = scene.customRenderTargets;
  const at = targets.indexOf(cube);
  if (at >= 0) targets.splice(at, 1);
  return probe;
}

/**
 * Bakes the room's light into scene.environmentTexture. `lights.setProbeBoost` lifts the ambient for the first pass;
 * the second pass sees the room lit by the first (one bounce). Returns null when cancelled.
 */
export async function bakeEnvironment(
  scene: Scene,
  renderer: OffscreenRenderer,
  lights: GarageLights,
  meshes: readonly AbstractMesh[],
  overrides: readonly [AbstractMesh, Material][],
  envIntensity: number,
  pacing: BuildPacing,
): Promise<BakedEnvironment | null> {
  const pause = makePause(pacing);
  const cancelled = (): boolean => pacing.isCancelled?.() ?? false;
  lights.setProbeBoost(2.2);
  scene.environmentTexture = null;
  // compile the shaders a few meshes at a time, so no single frame carries the whole bill
  let slice = performance.now();
  for (const m of scene.meshes) {
    if (!m.isEnabled()) continue;
    m.isReady(true);
    if (performance.now() - slice > 25) {
      await sleep(0);
      if (cancelled()) return null;
      slice = performance.now();
    }
  }
  const first = await bakeOnce(scene, renderer, meshes, overrides, cancelled);
  if (!first) return null;
  await pause();
  lights.setProbeBoost(1);
  // the scene renders an environment texture that is a render target every frame: give it a plain view instead
  const firstView = new CubeView(first.cubeTexture, scene, first.cubeTexture.coordinatesMode);
  scene.environmentTexture = firstView;
  scene.environmentIntensity = envIntensity * 0.8;
  scene.markAllMaterialsAsDirty(Constants.MATERIAL_TextureDirtyFlag);
  const second = await bakeOnce(scene, renderer, meshes, overrides, cancelled);
  if (!second) {
    scene.environmentTexture = null;
    firstView.destroy();
    first.dispose();
    return null;
  }
  const cube = second.cubeTexture;
  const sceneView = new CubeView(cube, scene, cube.coordinatesMode);
  scene.environmentTexture = sceneView;
  scene.environmentIntensity = envIntensity;
  scene.markAllMaterialsAsDirty(Constants.MATERIAL_TextureDirtyFlag);
  await renderer.settle(cancelled, 1);
  firstView.destroy();
  first.dispose();
  const view = new CubeView(cube, scene, cube.coordinatesMode);
  // the lamps are tiny and very bright: a mirror-sharp lacquer would show them as broken pixels on curved edges
  view.lodGenerationOffset = CAR_REFLECTION_BLUR;
  return {
    cube,
    view,
    dispose(): void {
      view.destroy();
      if (scene.environmentTexture === sceneView) scene.environmentTexture = null;
      sceneView.destroy();
      second.dispose();
    },
  };
}

export interface GaragePost {
  dispose(): void;
}

/** The post chain: ACES tonemap in the same style as the maps, bloom for the emissives, FXAA, a vignette. Without
 *  `graphics.post` the scene's own image processing does the tonemap. */
export function createPost(scene: Scene, camera: Camera, graphics: GraphicsConfig): GaragePost | null {
  const g = TUNING.graphics;
  const exposure = 0.82 * g.acesExposure;
  if (!graphics.post) {
    const ip = scene.imageProcessingConfiguration;
    ip.toneMappingEnabled = true;
    ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    ip.exposure = exposure;
    ip.contrast = g.contrast;
    ip.vignetteEnabled = true;
    ip.vignetteWeight = 1.8;
    return null;
  }
  const p = new DefaultRenderingPipeline("garagePipeline", true, scene, [camera]);
  p.bloomEnabled = graphics.bloom;
  p.bloomThreshold = 0.95;
  p.bloomWeight = 0.42;
  p.bloomKernel = 56;
  p.bloomScale = 0.5;
  p.samples = graphics.antiAliasing === "off" || graphics.preset === "low" ? 1 : 4; // thin edges everywhere
  p.fxaaEnabled = graphics.antiAliasing !== "off";
  p.imageProcessingEnabled = true;
  const ip = p.imageProcessing;
  ip.toneMappingEnabled = true;
  ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
  ip.ditheringEnabled = true;
  ip.ditheringIntensity = g.dithering;
  ip.exposure = exposure;
  ip.contrast = g.contrast;
  ip.vignetteEnabled = true;
  ip.vignetteWeight = 2.0;
  ip.vignetteStretch = 0.5;
  ip.vignetteBlendMode = ImageProcessingConfiguration.VIGNETTEMODE_MULTIPLY;
  p.sharpenEnabled = g.sharpen > 0;
  if (g.sharpen > 0) {
    p.sharpen.edgeAmount = g.sharpen;
    p.sharpen.colorAmount = 1;
  }
  return { dispose: () => p.dispose() };
}
