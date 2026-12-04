// PostProcessing: DefaultRenderingPipeline (HDR, ACES, bloom, FXAA/MSAA, vignette, sharpen,
// chromatic aberration) plus optional SSAO2 and motion blur, each guarded so a failure only
// degrades the look.
//
// Ordering note: the DefaultRenderingPipeline is built FIRST and its structural flags are never
// toggled afterwards (toggling rebuilds it, which would re-append it after SSAO / motion blur in
// the camera's post-process chain). SSAO and motion blur are added after it, so they run on the
// tone-mapped image; this keeps HDR range available to bloom.
import { Camera } from "@babylonjs/core/Cameras/camera";
import { DefaultRenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import { ImageProcessingConfiguration } from "@babylonjs/core/Materials/imageProcessingConfiguration";
import { MotionBlurPostProcess } from "@babylonjs/core/PostProcesses/motionBlurPostProcess";
import { Scene } from "@babylonjs/core/scene";
import { SSAO2RenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";

/** MSAA sample count when graphics.antiAliasing is "msaa". */
const MSAA_SAMPLES = 4;

export class PostProcessing {
  private readonly pipeline: DefaultRenderingPipeline;
  private ssao: SSAO2RenderingPipeline | null = null;
  private motionBlur: MotionBlurPostProcess | null = null;
  private boost = -1;

  private readonly graphics: GraphicsConfig;

  constructor(scene: Scene, camera: Camera, graphics: GraphicsConfig) {
    this.graphics = graphics;
    const g = TUNING.graphics;
    const p = new DefaultRenderingPipeline("defaultPipeline", true, scene, [camera]);
    this.pipeline = p;

    p.bloomEnabled = graphics.bloom;
    p.bloomThreshold = g.bloomThreshold;
    p.bloomWeight = g.bloomWeight;
    p.bloomKernel = g.bloomKernel;
    p.bloomScale = 0.5;

    p.fxaaEnabled = graphics.antiAliasing !== "off";
    try {
      if (graphics.antiAliasing === "msaa") p.samples = MSAA_SAMPLES;
    } catch (e) {
      console.warn("[PostProcessing] MSAA unsupported, FXAA only", e);
    }

    p.imageProcessingEnabled = true;
    const ip = p.imageProcessing;
    ip.toneMappingEnabled = true;
    ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    ip.exposure = g.exposure;
    ip.contrast = g.contrast;
    ip.vignetteEnabled = true;
    ip.vignetteWeight = g.vignetteWeight;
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

    p.depthOfFieldEnabled = g.depthOfField; // off by default

    // ---- optional effects (added after the pipeline, see note at the top) ----
    if (graphics.ssao) {
      try {
        const ssao = new SSAO2RenderingPipeline("ssao", scene, { ssaoRatio: 0.5, blurRatio: 1 }, [camera]);
        ssao.radius = g.ssaoRadius;
        ssao.totalStrength = g.ssaoStrength;
        ssao.samples = 12;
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
    if (graphics.motionBlur) {
      try {
        const mb = new MotionBlurPostProcess("motionBlur", scene, 1.0, camera);
        mb.isObjectBased = false;
        mb.motionStrength = g.motionBlurStrength;
        mb.motionBlurSamples = 16;
        this.motionBlur = mb;
      } catch (e) {
        console.warn("[PostProcessing] motion blur disabled", e);
        this.motionBlur = null;
      }
    }
    this.setBoost(0);
  }

  /** 0..1: stronger motion feel while boosting (chromatic aberration, bloom kick, motion blur). */
  setBoost(amount: number): void {
    const a = Math.min(Math.max(amount, 0), 1);
    if (Math.abs(a - this.boost) < 0.005) return;
    this.boost = a;
    const g = TUNING.graphics;
    this.pipeline.chromaticAberration.aberrationAmount = g.boostChromatic * a;
    if (this.graphics.bloom) this.pipeline.bloomWeight = g.bloomWeight + g.boostBloomAdd * a;
    if (this.motionBlur) this.motionBlur.motionStrength = g.motionBlurStrength + g.motionBlurBoostAdd * a;
  }

  dispose(): void {
    this.motionBlur?.dispose();
    this.motionBlur = null;
    this.ssao?.dispose();
    this.ssao = null;
    this.pipeline.dispose();
  }
}
