// PostProcessing: builds the camera's post-process chain from the GraphicsConfig. Every stage is guarded,
// so a failure only degrades the look (console.warn).
//
// Chain order (the scene renders into the first element):
//   [FSR1 upscale when renderScale < 1] -> Atmosphere + light shafts (HDR) -> TAA (HDR) -> SSR (HDR)
//   -> sun glare (HDR, effects/SunGlare.ts; detached from the chain while the sun is far off screen)
//   -> DefaultRenderingPipeline (bloom, FXAA, tonemapper with the theme grade, vignette, sharpen, DoF)
//   -> SSAO2 -> motion blur (those two run on the tone-mapped image, as before; the blur keeps the cars sharp,
//   see CarMotionMask).
// The DefaultRenderingPipeline is built after the HDR stages and its structural flags are never toggled
// afterwards (toggling rebuilds it, which re-appends it to the end of the camera's chain).
//
// MSAA ("msaa") needs to sit on the first element of the chain, because that is the one the scene
// is rendered into; whichever stage is first receives the sample count.
import { Camera } from "@babylonjs/core/Cameras/camera";
import { ColorCurves } from "@babylonjs/core/Materials/colorCurves";
import { Constants } from "@babylonjs/core/Engines/constants";
import { DefaultRenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import { FSR1RenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/fsr1RenderingPipeline";
import { ImageProcessingConfiguration } from "@babylonjs/core/Materials/imageProcessingConfiguration";
import { MotionBlurPostProcess } from "@babylonjs/core/PostProcesses/motionBlurPostProcess";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { Scene } from "@babylonjs/core/scene";
import { SSAO2RenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline";
import { SSRRenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline";
import { TAARenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/taaRenderingPipeline";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { CubeTexture } from "@babylonjs/core/Materials/Textures/cubeTexture";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import type { EnvironmentTheme } from "../maps/types";
import { Atmosphere } from "./Atmosphere";
import { CAR_MOTION_BLUR_NAME, CarMotionMask } from "./CarMotionMask";
import type { MaskCar } from "./CarMotionMask";
import { DEFAULT_THEME } from "./Environment";
import { eyeExposureScale, eyeGlare } from "./eyeAdaptation";
import type { EyeState } from "./eyeAdaptation";
import { applyRenderScale } from "./RenderScale";
import { LightShafts, SHAFT_SCENE_GAIN } from "./LightShafts";
import { chainSlot, setPassInChain } from "./postChain";
import type { ChainSlot } from "./postChain";
import { SunGlare } from "./SunGlare";
import { prepassDepthSupported, sceneDepthTexture } from "./sceneDepth";
import { debugFault } from "../app/gpuHealth";
import { RCAS_PATCH_COUNT, patchRcasSource } from "./rcasPatch";
import { fsr1SharpenPixelShader } from "@babylonjs/core/Shaders/fsr1Sharpen.fragment";
import { fsr1SharpenPixelShaderWGSL } from "@babylonjs/core/ShadersWGSL/fsr1Sharpen.fragment";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { devLog } from "../app/devLog";

/** MSAA sample count when graphics.antiAliasing is "msaa". */
const MSAA_SAMPLES = 4;
const HDR = Constants.TEXTURETYPE_HALF_FLOAT;

/**
 * Sets an image-processing exposure without notifying the configuration's observers. The `exposure` setter fires
 * onUpdateParameters, and every material of the scene listens (the pipeline shares the scene's configuration): each
 * write marks all of them ImageProcessing-dirty, so a per-frame exposure change (tunnel eye adaptation) re-prepared every
 * material every frame (~80k re-prepares per tunnel pass on ultra). The post-process reads `exposure` into its uniform
 * on every bind, so the quiet write still shows. Only the EXPOSURE define (exposure !== 1) needs the notification: when
 * the write flips it, the normal setter runs.
 */
export function setExposureQuiet(config: ImageProcessingConfiguration, value: number): void {
  if (config.exposure === value) return;
  if (config.exposure !== 1 && value !== 1) (config as unknown as { _exposure: number })._exposure = value;
  else config.exposure = value;
}

let rcasPatched = false;
/** Replaces Babylon's FSR1 sharpen shader (both languages) with the NaN-safe version (effects/rcasPatch.ts), once.
 *  Babylon's lazy shader import only registers a source that is not in the store yet, so ours stays. */
function installSafeRcas(): void {
  if (rcasPatched) return;
  rcasPatched = true;
  for (const [sh, wgsl] of [
    [fsr1SharpenPixelShader, false],
    [fsr1SharpenPixelShaderWGSL, true],
  ] as const) {
    const { source, replaced } = patchRcasSource(sh.shader, wgsl);
    if (replaced !== RCAS_PATCH_COUNT) {
      console.warn(
        `[PostProcessing] FSR sharpen patch matched ${replaced}/${RCAS_PATCH_COUNT} (${wgsl ? "WGSL" : "GLSL"})`,
      );
      continue;
    }
    (wgsl ? ShaderStore.ShadersStoreWGSL : ShaderStore.ShadersStore)[sh.name] = source;
  }
}

export interface PostProcessingOptions {
  /** Menu backdrop: depth of field behind the menu, none of the expensive temporal / screen-space stages. */
  backdrop?: boolean;
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

export class PostProcessing {
  private readonly pipeline: DefaultRenderingPipeline;
  private ssao: SSAO2RenderingPipeline | null = null;
  private motionBlur: MotionBlurPostProcess | null = null;
  private carMask: CarMotionMask | null = null;
  private atmosphere: Atmosphere | null = null;
  private shafts: LightShafts | null = null;
  private sun: SunGlare | null = null;
  private taa: TAARenderingPipeline | null = null;
  private ssr: SSRRenderingPipeline | null = null;
  private fsr: FSR1RenderingPipeline | null = null;
  private chromatic: ChainSlot | null = null;
  private boost = -1;
  private baseBloomWeight = 0;
  private baseExposure = 1;
  private glareBloom = 0;
  private eyeScale = 1;
  private lastExposure = -1;
  private lastCut = -1;
  private readonly lastCamPos = new Vector3();
  private hasLastPos = false;
  private msaaGiven = false;

  private readonly graphics: GraphicsConfig;
  private readonly scene: Scene;
  private readonly theme: EnvironmentTheme;

  constructor(
    scene: Scene,
    private readonly camera: Camera,
    graphics: GraphicsConfig,
    theme: EnvironmentTheme = DEFAULT_THEME,
    options: PostProcessingOptions = {},
  ) {
    this.graphics = graphics;
    this.scene = scene;
    this.theme = theme;
    const g = TUNING.graphics;
    const engine = scene.getEngine();
    const backdrop = options.backdrop === true;
    const wantMsaa = graphics.antiAliasing === "msaa";
    /** Gives MSAA to the first stage of the chain (once). */
    const giveMsaa = (set: () => void, name: string): void => {
      if (!wantMsaa || this.msaaGiven) return;
      this.msaaGiven = true;
      try {
        set();
      } catch (e) {
        console.warn(`[PostProcessing] MSAA unsupported on ${name}`, e);
      }
    };

    // ---- 1. FSR1: the scene renders at 1/scaleFactor of the screen, the upscale + sharpen come first ----
    if (graphics.renderScale < 0.999 && !backdrop) {
      try {
        installSafeRcas();
        const fsr = new FSR1RenderingPipeline("fsr1", scene, [camera]);
        if (fsr.isSupported) {
          fsr.sharpnessStops = 0.35;
          fsr.scaleFactor = 1 / Math.max(graphics.renderScale, 0.25); // rebuilds the upscale stage
          // The first stages hold HDR values: give them half-float targets (the pipeline uses 8 bit)
          const internals = fsr as unknown as {
            _upscalePostProcess: PostProcess | null;
            _sharpenPostProcess: PostProcess | null;
          };
          for (const pp of [internals._upscalePostProcess, internals._sharpenPostProcess]) {
            if (pp) (pp as unknown as { _textureType: number })._textureType = HDR;
          }
          this.fsr = fsr;
          applyRenderScale(engine, 1); // the pipeline does the scaling, the canvas stays native
          giveMsaa(() => (fsr.samples = MSAA_SAMPLES), "FSR1");
        } else {
          fsr.dispose();
          devLog("[PostProcessing] FSR1 unsupported, using plain hardware scaling");
        }
      } catch (e) {
        console.warn("[PostProcessing] FSR1 disabled, using plain hardware scaling", e);
        this.fsr = null;
      }
    }

    // ---- 2. the sun sprite (every preset, day maps) and the light shafts around it ----
    if (!theme.night) {
      try {
        this.sun = new SunGlare(scene, camera, theme, () => {
          this.applyExposure();
          if (this.sun) this.shafts?.update(this.sun.screenState);
        });
      } catch (e) {
        console.warn("[PostProcessing] sun disabled", e);
        this.sun?.dispose();
        this.sun = null;
      }
    }
    const shaftsOn = graphics.lightShafts && !backdrop && this.sun !== null;
    if (shaftsOn && g.lightShafts.strength > 0 && prepassDepthSupported(scene)) {
      try {
        this.shafts = new LightShafts(scene, camera, theme, {
          samples: graphics.preset === "ultra" ? 70 : 40,
          textureType: HDR,
        });
        this.shafts.bindToChain(() => sceneDepthTexture(scene, camera));
      } catch (e) {
        console.warn("[PostProcessing] light shafts disabled", e);
        this.disposeShafts();
      }
    }

    // ---- 3. atmosphere (HDR); the light shafts are added in the same pass ----
    if (graphics.atmosphere || shaftsOn) {
      try {
        this.atmosphere = new Atmosphere(scene, camera, theme, {
          separateDepth: backdrop,
          shafts: this.shafts,
          haze: graphics.atmosphere,
          sceneGain: shaftsOn ? SHAFT_SCENE_GAIN : 1,
        });
        if (graphics.atmosphere) scene.fogDensity = theme.fogDensity * g.atmosphere.residualFog;
        giveMsaa(() => (this.atmosphere!.postProcess.samples = MSAA_SAMPLES), "atmosphere");
      } catch (e) {
        console.warn("[PostProcessing] atmosphere disabled", e);
        this.atmosphere?.dispose();
        this.atmosphere = null;
        this.disposeShafts();
        scene.fogDensity = theme.fogDensity;
      }
    }

    // ---- 4. TAA (HDR) ----
    let useFxaa = graphics.antiAliasing === "fxaa" || graphics.antiAliasing === "msaa";
    if (graphics.antiAliasing === "taa" && !backdrop) {
      try {
        const taa = new TAARenderingPipeline("taa", scene, [camera], HDR);
        if (!taa.isSupported) throw new Error("TAA unsupported");
        taa.samples = 8;
        taa.factor = g.taa.factorRest;
        // The chase camera is always "moving"; with reprojection off (it needs the velocity prepass, which
        // does not fit WebGPU's varying budget) the pipeline's own camera-move switch would disable it all
        // the time. Keep it running and raise the current-frame weight with speed instead (update()).
        taa.disableOnCameraMove = false;
        taa.reprojectHistory = false;
        taa.clampHistory = true;
        Object.defineProperty(camera, "hasMoved", { configurable: true, get: () => false });
        this.taa = taa;
      } catch (e) {
        console.warn("[PostProcessing] TAA unavailable, using FXAA", e);
        this.taa?.dispose();
        this.taa = null;
        delete (camera as unknown as Record<string, unknown>).hasMoved;
        useFxaa = true;
      }
    } else if (graphics.antiAliasing === "taa") {
      useFxaa = true;
    }

    // ---- 5. screen-space reflections (HDR, ultra) ----
    if (graphics.reflections === "high" && !backdrop) {
      try {
        const t = g.ssr;
        const ssr = new SSRRenderingPipeline("ssr", scene, [camera], false, HDR);
        ssr.thickness = t.thickness;
        ssr.maxDistance = t.maxDistance;
        ssr.maxSteps = t.maxSteps;
        ssr.step = t.step;
        ssr.strength = t.strength;
        ssr.roughnessFactor = t.roughnessFactor;
        ssr.blurDispersionStrength = t.blur;
        ssr.reflectivityThreshold = 0.05;
        ssr.ssrDownsample = Math.round(1 / t.ratio) - 1;
        ssr.blurDownsample = 1;
        ssr.enableSmoothReflections = true;
        ssr.useFresnel = true;
        // SSR sits before the tonemapper in a linear HDR chain (the defaults assume gamma input/output and
        // wash the whole image out)
        ssr.inputTextureColorIsInGammaSpace = false;
        ssr.generateOutputInGammaSpace = false;
        ssr.attenuateScreenBorders = true;
        ssr.attenuateIntersectionDistance = true;
        if (scene.environmentTexture) ssr.environmentTexture = scene.environmentTexture as CubeTexture;
        this.ssr = ssr;
      } catch (e) {
        console.warn("[PostProcessing] SSR disabled", e);
        this.ssr?.dispose();
        this.ssr = null;
      }
    }

    // ---- 5b. the sun glare pass (HDR): after SSR, before the pipeline, so bloom and the tonemapper apply to it ----
    if (this.sun && this.atmosphere) {
      try {
        this.sun.attachPass(HDR);
      } catch (e) {
        console.warn("[PostProcessing] sun glare pass disabled", e);
      }
    }

    // ---- 6. the default pipeline: bloom, FXAA, tonemapper + grade, vignette, sharpen, DoF ----
    const p = new DefaultRenderingPipeline("defaultPipeline", true, scene, [camera]);
    this.pipeline = p;
    // No pass writes into another pass's texture. The pipeline lets a pass share the output of the pass two before it, but
    // the first pass of the camera's chain draws into a render target it is handed and has no texture of its own (image
    // processing on Low with motion blur: the pre-pass renderer feeds it). The boost's chromatic aberration shared it, so
    // it drew into nothing and threw on every frame from the first boost on: a frozen picture. Rebuilt on every pipeline
    // build (each property change rebuilds); a pass's own texture is made only while it runs.
    p.onBuildObservable.add(() => {
      for (const pass of [p.imageProcessing, p.sharpen, p.grain, p.chromaticAberration]) {
        if (pass && (pass as unknown as { _shareOutputWithPostProcess: unknown })._shareOutputWithPostProcess)
          pass.useOwnOutput();
      }
    });

    p.bloomEnabled = graphics.bloom;
    const night = theme.night ? g.night : null;
    p.bloomThreshold = night ? night.bloomThreshold : g.bloomThreshold;
    p.bloomWeight = night ? night.bloomWeight : g.bloomWeight;
    this.baseBloomWeight = p.bloomWeight;
    p.bloomKernel = g.bloomKernel;
    p.bloomScale = 0.5;

    p.fxaaEnabled = useFxaa;
    giveMsaa(() => (p.samples = MSAA_SAMPLES), "the default pipeline");

    p.imageProcessingEnabled = true;
    const ip = p.imageProcessing;
    ip.toneMappingEnabled = true;
    const aces = g.toneMapping === "aces";
    ip.toneMappingType = aces
      ? ImageProcessingConfiguration.TONEMAPPING_ACES
      : ImageProcessingConfiguration.TONEMAPPING_KHR_PBR_NEUTRAL;
    ip.ditheringEnabled = true; // removes banding in the sky gradients
    ip.ditheringIntensity = g.dithering;
    ip.exposure = (theme.exposure ?? (night ? night.exposure : g.exposure)) * (aces ? g.acesExposure : 1);
    if (debugFault() === "white" && graphics.renderScale < 0.999 && !backdrop) ip.exposure *= 1e4; // ?gpufault=white (app/gpuHealth.ts)
    this.baseExposure = ip.exposure;
    ip.contrast = theme.contrast ?? g.contrast;
    const saturation = theme.saturation ?? g.saturation;
    if (Math.abs(saturation - 1) > 0.001) {
      const curves = new ColorCurves();
      curves.globalSaturation = (saturation - 1) * 100;
      ip.colorCurves = curves;
      ip.colorCurvesEnabled = true;
    }
    ip.vignetteEnabled = true;
    ip.vignetteWeight = night ? night.vignetteWeight : g.vignetteWeight;
    ip.vignetteStretch = 0.4;
    ip.vignetteBlendMode = ImageProcessingConfiguration.VIGNETTEMODE_MULTIPLY;

    p.sharpenEnabled = g.sharpen > 0;
    if (g.sharpen > 0) {
      p.sharpen.edgeAmount = g.sharpen;
      p.sharpen.colorAmount = 1;
    }

    p.chromaticAberrationEnabled = true;
    p.chromaticAberration.aberrationAmount = 0;
    p.chromaticAberration.radialIntensity = 1.2;

    p.depthOfFieldEnabled = g.depthOfField || backdrop;
    if (backdrop) {
      const d = g.backdropDof;
      p.depthOfField.focalLength = d.focalLength;
      p.depthOfField.fStop = d.fStop;
      p.depthOfField.focusDistance = d.focusDistance;
      p.depthOfField.lensSize = d.lensSize;
    }

    // ---- optional effects after the pipeline (they run on the tone-mapped image) ----
    if (graphics.ssao && !backdrop) {
      try {
        const ssao = new SSAO2RenderingPipeline("ssao", scene, { ssaoRatio: 0.5, blurRatio: 0.5 }, [camera]);
        ssao.radius = g.ssaoRadius;
        ssao.totalStrength = g.ssaoStrength;
        ssao.samples = graphics.preset === "ultra" ? g.ssaoSamples.ultra : g.ssaoSamples.high;
        ssao.maxZ = 120;
        ssao.expensiveBlur = false;
        this.ssao = ssao;
      } catch (e) {
        console.warn("[PostProcessing] SSAO disabled", e);
        this.ssao = null;
      }
    }
    // Screen-based (camera) motion blur: reconstructs velocity from depth and the previous
    // view-projection matrix. Object-based blur makes every material output a per-vertex velocity
    // varying, which on WebGPU pushed PBR + cascaded shadows + the SSAO prepass past the 16
    // fragment-input limit and blanked the screen. For a chase camera the difference is small.
    if (graphics.motionBlur && !backdrop) {
      try {
        // the car mask (CarMotionMask) keeps the cars sharp: they barely move relative to the chase camera
        this.carMask = new CarMotionMask(scene, camera);
        const mb = new MotionBlurPostProcess(CAR_MOTION_BLUR_NAME, scene, 1.0, camera);
        mb.isObjectBased = false;
        mb.motionStrength = g.motionBlurStrength;
        mb.motionBlurSamples = 16;
        this.motionBlur = mb;
      } catch (e) {
        console.warn("[PostProcessing] motion blur disabled", e);
        this.motionBlur = null;
        this.carMask?.dispose();
        this.carMask = null;
      }
    }
    this.setBoost(0);
    // in the chain until the race's first setBoost, so the warm-up draws it once
    this.chromatic = chainSlot(camera, p.chromaticAberration);
    if (backdrop && this.chromatic) setPassInChain(camera, this.chromatic, false);
  }

  /** 0..1: stronger motion feel while boosting (chromatic aberration, bloom kick, motion blur). */
  setBoost(amount: number): void {
    const a = Math.min(Math.max(amount, 0), 1);
    if (this.chromatic) setPassInChain(this.camera, this.chromatic, a >= 0.005); // a full-screen copy while not boosting
    if (Math.abs(a - this.boost) < 0.005) return;
    this.boost = a;
    const g = TUNING.graphics;
    this.pipeline.chromaticAberration.aberrationAmount = g.boostChromatic * a;
    this.applyBloom();
    if (this.motionBlur) this.motionBlur.motionStrength = g.motionBlurStrength + g.motionBlurBoostAdd * a;
  }

  private applyBloom(): void {
    if (this.graphics.bloom)
      this.pipeline.bloomWeight =
        this.baseBloomWeight + TUNING.graphics.boostBloomAdd * Math.max(0, this.boost) + this.glareBloom;
  }

  /** Tonemapper exposure = theme base x tunnel eye adaptation x the dip while looking into the sun. */
  private applyExposure(): void {
    if (!(this.pipeline as DefaultRenderingPipeline | undefined)) return; // the sun's first update runs inside the constructor
    const sun = this.sun ? this.sun.exposureScale : 1;
    const value = this.baseExposure * this.eyeScale * sun;
    if (Math.abs(value - this.lastExposure) < 1e-5) return;
    this.lastExposure = value;
    setExposureQuiet(this.pipeline.imageProcessing.imageProcessingConfiguration, value);
  }

  /**
   * Tunnels: eye adaptation (effects/eyeAdaptation.ts). The exposure rises with the adapted darkness, and the glare of
   * leaving the dark (adapted minus the actual depth) adds bloom. Uniform changes only; call once per frame.
   */
  setEye(eye: EyeState, depth: number): void {
    this.atmosphere?.setIndoor(depth);
    if (!this.atmosphere || !this.graphics.atmosphere)
      this.scene.fogDensity =
        this.theme.fogDensity * (1 - TUNING.graphics.atmosphere.indoorClear * Math.max(0, Math.min(1, depth)));
    const scale = eyeExposureScale(eye);
    const glare = eyeGlare(eye, depth);
    if (Math.abs(scale - this.eyeScale) > 1e-4) {
      this.eyeScale = scale;
      this.applyExposure();
    }
    if (Math.abs(glare - this.glareBloom) > 1e-3) {
      this.glareBloom = glare;
      this.applyBloom();
    }
  }

  /**
   * Per frame: `speedKmh` of the viewed car (TAA current-frame weight rises with speed to limit ghosting),
   * `cutId` a counter that changes on every camera cut (respawn / snap), which drops the TAA history.
   */
  update(speedKmh: number, cutId = 0): void {
    const taa = this.taa;
    if (!taa) return;
    const t = TUNING.graphics.taa;
    const pos = this.camera.globalPosition;
    let cut = cutId !== this.lastCut && this.lastCut >= 0;
    if (this.hasLastPos && Vector3.DistanceSquared(pos, this.lastCamPos) > t.cutJumpMeters * t.cutJumpMeters)
      cut = true;
    this.lastCut = cutId;
    this.lastCamPos.copyFrom(pos);
    this.hasLastPos = true;
    if (cut) this.camera.resetViewHistory();
    const k = clamp01(speedKmh / t.fastKmh);
    taa.factor = t.factorRest + (t.factorFast - t.factorRest) * k * k;
  }

  private disposeShafts(): void {
    this.shafts?.dispose();
    this.shafts = null;
  }

  /** Warm-up: draws the sun glare pass although the sun may be out of view at the grid. */
  setGlareWarm(on: boolean): void {
    if (this.sun) this.sun.warming = on;
  }

  /** Far and off-screen cars are left out of the motion mask render (off while the scene warms up: every variant must compile). */
  setMotionMaskCulling(on: boolean): void {
    if (this.carMask) this.carMask.cull = on;
  }

  /** Cars kept sharp under the motion blur (meshes, contact shadow, cast shadow). */
  setMotionMaskCars(cars: readonly MaskCar[]): void {
    this.carMask?.setCars(cars);
  }

  dispose(): void {
    this.motionBlur?.dispose();
    this.motionBlur = null;
    this.carMask?.dispose();
    this.carMask = null;
    this.ssao?.dispose();
    this.ssao = null;
    this.pipeline.dispose();
    this.ssr?.dispose();
    this.ssr = null;
    if (this.taa) {
      this.taa.dispose();
      this.taa = null;
      delete (this.camera as unknown as Record<string, unknown>).hasMoved;
    }
    this.disposeShafts();
    this.sun?.dispose();
    this.sun = null;
    if (this.atmosphere) {
      this.atmosphere.dispose();
      this.atmosphere = null;
      this.scene.fogDensity = this.theme.fogDensity; // the atmosphere lowered it (the post-process replaces the fog)
    }
    if (this.fsr) {
      const name = this.fsr.name;
      this.fsr.dispose();
      this.fsr = null;
      // FSR1RenderingPipeline.dispose leaves the pipeline registered with the scene's manager
      this.scene.postProcessRenderPipelineManager.removePipeline(name);
    }
  }
}
