// LightShafts: god rays from the sun sprite WITHOUT a geometry pass. Replaces Babylon's VolumetricLightScatteringPostProcess,
// which draws every visible mesh again as a black occluder (hundreds of draw calls) and then blurs at full resolution.
//
//  1. MASK pass (half resolution, one full-screen draw): the sun sprite's radiance at each pixel (the analytic profile of
//     SunGlare's sprite shader, evaluated from the pixel's view ray: effects/lightShaftMath.ts), times the share of the
//     pixel's 2x2 full-resolution depth texels that are sky (depth r <= 0). Pixels outside the sprite's quad read no depth.
//  2. BLUR pass (half resolution): exactly Babylon's radial loop (density, weight, decay, NUM_SAMPLES taps toward the sun,
//     the 0.4 per-tap gain) over the mask, WITHOUT the scene: the output is only the shaft radiance `color * exposure`.
//     Two passes, not one: a combined pass would redo the profile maths and 4 depth reads at each of the 40-70 taps
//     (160-280 loads); as two passes the blur reads one half-size bilinear texture per tap and the mask costs 4 loads once.
//  3. The composite is not a pass here: the caller adds `texture` in an existing full-screen pass: `scene * SHAFT_SCENE_GAIN + texture`
//     (only when `active`).
//
// WHEN render() MAY RUN. EffectRenderer.render binds its own framebuffer and unbinds it again (WebGL: back to the default
// framebuffer; WebGPU: the current render pass ends), so it must not run while a post process's target is bound for the draw,
// which is the case inside every PostProcess onApply of the chain (`_finalizeFrame` activates the NEXT post process, binding
// its target, before it applies the current one). Safe: `scene.postProcessManager.onBeforeRenderObservable` (start of the chain,
// before the first `activate`; the scene's frame buffer is complete, nothing is bound that the chain needs again, every
// post process of the chain binds its own target after it) or any moment before the camera's scene render starts (the
// depth must exist by then: it does not before the main pass). `bindToChain(getDepth)` registers exactly that hook.
// scene.onAfterCameraRenderObservable is too late (the chain has run) and onBeforeRenderTargets too early (no depth yet).
// State: the alpha mode and the viewport are restored; depth / stencil test by the EffectRenderer; culling and depth write are
// reset by every post process's own apply. Allocation: none per frame but the two `{}` payloads of EffectWrapper's onApply.
import { Constants } from "@babylonjs/core/Engines/constants";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { PostProcessManager } from "@babylonjs/core/PostProcesses/postProcessManager";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { EnvironmentTheme } from "../maps/types";
import { SHAFT_SCENE_GAIN, SHAFT_TAP_GAIN, newShaftMap, shaftMap, shaftsActive, spriteHalfTan } from "./lightShaftMath";
import type { SunScreenState } from "./sunGlareMath";

export { SHAFT_SCENE_GAIN };

const MASK = "racingShaftMask";
const BLUR = "racingShaftBlur";

// ---------------------------------------------------------------------------------------------------- shaders

const MASK_GLSL = `precision highp float;
varying vec2 vUV;
uniform sampler2D depthSampler;
uniform vec4 uMap;   // kx, ky, sun u, sun v: a = kx * (uv.x - u), b = ky * (uv.y - v) = 2 * (sprite uv - 0.5)
uniform vec3 sunCol; // linear sun colour * intensity
uniform vec4 gain;   // core gain, corona gain, core whiteness, 0
uniform vec4 uShape; // core radius, limb half width, corona tight radius, corona wide falloff
void main(void) {
  float r = length(vec2(uMap.x * (vUV.x - uMap.z), uMap.y * (vUV.y - uMap.w)));
  vec3 rad = vec3(0.0);
  if (r < 1.0) {
    float core = 1.0 - smoothstep(uShape.x - uShape.y, uShape.x + uShape.y, r);
    float win = 1.0 - smoothstep(0.55, 1.0, r);
    float rt = r / uShape.z;
    float corona = (0.62 / (1.0 + rt * rt) + 0.38 * exp(-r * uShape.w)) * win;
    vec3 coreCol = mix(sunCol, vec3(1.0), gain.z);
    rad = coreCol * (core * gain.x) + sunCol * (corona * gain.y);
    // sky share of the 2x2 depth texels around this pixel's centre (depth 0 = sky)
    ivec2 dims = textureSize(depthSampler, 0);
    ivec2 hi = dims - ivec2(1);
    ivec2 t0 = ivec2(floor(vUV * vec2(dims) - 0.5));
    ivec2 p0 = clamp(t0, ivec2(0), hi);
    ivec2 p1 = clamp(t0 + ivec2(1), ivec2(0), hi);
    float sky = float(texelFetch(depthSampler, p0, 0).r <= 0.0)
      + float(texelFetch(depthSampler, ivec2(p1.x, p0.y), 0).r <= 0.0)
      + float(texelFetch(depthSampler, ivec2(p0.x, p1.y), 0).r <= 0.0)
      + float(texelFetch(depthSampler, p1, 0).r <= 0.0);
    rad *= sky * 0.25;
  }
  gl_FragColor = vec4(rad, 1.0);
}
`;

const MASK_WGSL = `varying vUV: vec2f;
var depthSampler: texture_2d<f32>;
uniform uMap: vec4f;
uniform sunCol: vec3f;
uniform gain: vec4f;
uniform uShape: vec4f;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let r = length(vec2f(uniforms.uMap.x * (input.vUV.x - uniforms.uMap.z), uniforms.uMap.y * (input.vUV.y - uniforms.uMap.w)));
  var rad = vec3f(0.0);
  if (r < 1.0) {
    let core = 1.0 - smoothstep(uniforms.uShape.x - uniforms.uShape.y, uniforms.uShape.x + uniforms.uShape.y, r);
    let win = 1.0 - smoothstep(0.55, 1.0, r);
    let rt = r / uniforms.uShape.z;
    let corona = (0.62 / (1.0 + rt * rt) + 0.38 * exp(-r * uniforms.uShape.w)) * win;
    let coreCol = mix(uniforms.sunCol, vec3f(1.0), uniforms.gain.z);
    rad = coreCol * (core * uniforms.gain.x) + uniforms.sunCol * (corona * uniforms.gain.y);
    let dims = vec2i(textureDimensions(depthSampler, 0));
    let hi = dims - vec2i(1);
    let t0 = vec2i(floor(input.vUV * vec2f(dims) - vec2f(0.5)));
    let p0 = clamp(t0, vec2i(0), hi);
    let p1 = clamp(t0 + vec2i(1), vec2i(0), hi);
    let sky = f32(textureLoad(depthSampler, p0, 0).r <= 0.0)
      + f32(textureLoad(depthSampler, vec2i(p1.x, p0.y), 0).r <= 0.0)
      + f32(textureLoad(depthSampler, vec2i(p0.x, p1.y), 0).r <= 0.0)
      + f32(textureLoad(depthSampler, p1, 0).r <= 0.0);
    rad *= sky * 0.25;
  }
  fragmentOutputs.color = vec4f(rad, 1.0);
}
`;

// Babylon's loop (volumetricLightScattering.fragment): the first tap unweighted, then NUM_SAMPLES taps toward the sun, each
// times illuminationDecay * weight; every tap is read with a 0.4 gain; the result times exposure (the scene part is not here).
const BLUR_GLSL = `precision highp float;
varying vec2 vUV;
uniform sampler2D maskSampler;
uniform vec4 uBlur; // sun u, sun v, density, weight
uniform vec2 uOut;  // decay, exposure
void main(void) {
  vec2 tc = vUV;
  vec2 delta = (tc - uBlur.xy) * (1.0 / float(NUM_SAMPLES) * uBlur.z);
  float illum = 1.0;
  vec3 color = texture2D(maskSampler, tc).rgb;
  for (int i = 0; i < NUM_SAMPLES; i++) {
    tc -= delta;
    color += texture2D(maskSampler, tc).rgb * (illum * uBlur.w);
    illum *= uOut.x;
  }
  gl_FragColor = vec4(color * (${SHAFT_TAP_GAIN.toFixed(3)} * uOut.y), 1.0);
}
`;

const BLUR_WGSL = `varying vUV: vec2f;
var maskSamplerSampler: sampler;
var maskSampler: texture_2d<f32>;
uniform uBlur: vec4f;
uniform uOut: vec2f;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  var tc = input.vUV;
  let delta = (tc - uniforms.uBlur.xy) * (1.0 / f32(NUM_SAMPLES) * uniforms.uBlur.z);
  var illum = 1.0;
  var color = textureSampleLevel(maskSampler, maskSamplerSampler, tc, 0.0).rgb;
  for (var i: i32 = 0; i < NUM_SAMPLES; i++) {
    tc -= delta;
    color += textureSampleLevel(maskSampler, maskSamplerSampler, tc, 0.0).rgb * (illum * uniforms.uBlur.w);
    illum *= uniforms.uOut.x;
  }
  fragmentOutputs.color = vec4f(color * (${SHAFT_TAP_GAIN.toFixed(3)} * uniforms.uOut.y), 1.0);
}
`;

function registerShaders(): void {
  const gl = ShaderStore.ShadersStore;
  const wg = ShaderStore.ShadersStoreWGSL;
  // every key spelling Babylon may look a post-process-style fragment up under
  for (const [name, g, w] of [
    [MASK, MASK_GLSL, MASK_WGSL],
    [BLUR, BLUR_GLSL, BLUR_WGSL],
  ] as const) {
    for (const key of [`${name}FragmentShader`, `${name}PixelShader`]) {
      if (!gl[key]) gl[key] = g;
      if (!wg[key]) wg[key] = w;
    }
  }
}

const toLinear = (c: number): number => Math.pow(Math.max(c, 0), 2.2);

export interface LightShaftsOptions {
  /** Radial blur taps (compile-time): 40, ultra 70. */
  samples: number;
  /** Texture type of the half-size targets: an HDR type (Constants.TEXTURETYPE_HALF_FLOAT). */
  textureType: number;
}

export class LightShafts {
  /** Half-size HDR shaft radiance (bilinear, clamped). Only valid while `active`. */
  readonly texture: RenderTargetTexture;
  /**
   * False: the sun sprite is fully off screen or behind the camera (or the shaders are not ready): nothing was rendered and the
   * composite must not add `texture`. Set by `update`; `render` clears it when it cannot draw.
   */
  active = false;

  private readonly mask: EffectWrapper;
  private readonly blur: EffectWrapper;
  private readonly renderer: EffectRenderer;
  private readonly maskRtt: RenderTargetTexture;
  private readonly map = newShaftMap();
  private readonly halfTan: number;
  private readonly sunCol: Color3;
  private readonly gain: [number, number, number];
  private readonly sizeBox = { width: 1, height: 1 };
  private depth: BaseTexture | null = null;
  private manager: PostProcessManager | null = null;
  private managerObserver: Observer<PostProcessManager> | null = null;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
    theme: EnvironmentTheme,
    opts: LightShaftsOptions,
  ) {
    registerShaders();
    const engine = scene.getEngine();
    const S = TUNING.graphics.sun;
    const L = TUNING.graphics.lightShafts;
    const disc = theme.sun?.disc ?? 1;
    this.halfTan = spriteHalfTan(S.sprite.quadAngle, disc);
    this.sunCol = new Color3(
      toLinear(theme.sunColor[0]) * S.intensity,
      toLinear(theme.sunColor[1]) * S.intensity,
      toLinear(theme.sunColor[2]) * S.intensity,
    );
    this.gain = [S.sprite.coreGain * disc, S.sprite.coronaGain * disc, S.sprite.coreWhite];

    const make = (name: string): RenderTargetTexture =>
      new RenderTargetTexture(name, { width: 1, height: 1 }, scene, {
        generateMipMaps: false,
        generateDepthBuffer: false,
        generateStencilBuffer: false,
        type: opts.textureType,
        format: Constants.TEXTUREFORMAT_RGBA,
        samplingMode: Texture.BILINEAR_SAMPLINGMODE,
      });
    this.maskRtt = make("lightShaftMask");
    this.texture = make("lightShafts");
    this.maskRtt.wrapU = this.maskRtt.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    this.texture.wrapU = this.texture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;

    const shaderLanguage = engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
    this.renderer = new EffectRenderer(engine);
    this.mask = new EffectWrapper({
      engine,
      name: MASK,
      fragmentShader: MASK,
      useShaderStore: true,
      uniforms: ["uMap", "sunCol", "gain", "uShape"],
      samplers: ["depthSampler"],
      shaderLanguage,
    });
    this.blur = new EffectWrapper({
      engine,
      name: BLUR,
      fragmentShader: BLUR,
      useShaderStore: true,
      uniforms: ["uBlur", "uOut"],
      samplers: ["maskSampler"],
      defines: `#define NUM_SAMPLES ${Math.max(1, Math.round(opts.samples))}`,
      shaderLanguage,
    });
    this.mask.onApplyObservable.add(() => {
      const e = this.mask.effect;
      const m = this.map;
      e.setFloat4("uMap", m.kx, m.ky, m.u, m.v);
      e.setColor3("sunCol", this.sunCol);
      e.setFloat4("gain", this.gain[0], this.gain[1], this.gain[2], 0);
      e.setFloat4("uShape", S.sprite.coreRadius, S.sprite.limb, S.sprite.coronaTight, S.sprite.coronaWide);
      e.setTexture("depthSampler", this.depth);
    });
    this.blur.onApplyObservable.add(() => {
      const e = this.blur.effect;
      e.setFloat4("uBlur", this.map.u, this.map.v, L.density, L.weight);
      e.setFloat2("uOut", L.decay, L.exposure);
      e.setTexture("maskSampler", this.maskRtt);
    });
  }

  /** Both shaders compiled (and the vertex shader module loaded). */
  isReady(): boolean {
    return this.mask.isReady() && this.blur.isReady();
  }

  /**
   * Once per frame, before render() (any time after the camera's matrices are final, e.g. scene.onBeforeCameraRenderObservable):
   * takes the sun projected by sunGlareMath.projectSun (SunGlare's state) and decides `active`. No allocation.
   */
  update(sun: SunScreenState): void {
    const cam = this.camera;
    const tanY = Math.tan(cam.fov * 0.5);
    const tanX = tanY * this.scene.getEngine().getAspectRatio(cam);
    shaftMap(this.map, sun, tanX, tanY, this.halfTan);
    this.active = shaftsActive(sun, tanX, tanY, this.halfTan);
  }

  /**
   * Draws the mask and the blur into `texture`. `depth`: the scene's view-space depth (r = z, 0 = sky; Atmosphere's
   * `sceneDepthTexture`), any size: the targets are half of its size. Does nothing unless `active`. Call at the start of the
   * post-process chain (see the file header; `bindToChain` does).
   */
  render(depth: BaseTexture): void {
    if (!this.active || this.disposed) return;
    if (!this.isReady()) {
      this.active = false;
      return;
    }
    const size = depth.getSize();
    const w = Math.max(1, size.width >> 1);
    const h = Math.max(1, size.height >> 1);
    const cur = this.texture.getSize();
    if (cur.width !== w || cur.height !== h) {
      this.sizeBox.width = w;
      this.sizeBox.height = h;
      this.texture.resize(this.sizeBox);
      this.maskRtt.resize(this.sizeBox);
    }
    const engine = this.scene.getEngine();
    // the engine's viewport cache is protected: the chain's next bindFramebuffer reads it
    const eng = engine as unknown as { _cachedViewport: Parameters<typeof engine.setViewport>[0] | null };
    const viewport = eng._cachedViewport;
    const alpha = engine.getAlphaMode();
    engine.setAlphaMode(Constants.ALPHA_DISABLE);
    this.depth = depth;
    this.renderer.render(this.mask, this.maskRtt);
    this.renderer.render(this.blur, this.texture);
    this.depth = null;
    engine.setAlphaMode(alpha);
    if (viewport) engine.setViewport(viewport);
  }

  /**
   * Convenience: renders at the start of every post-process chain of this scene (`scene.postProcessManager.onBeforeRenderObservable`),
   * the safe moment (file header). `getDepth` returns the depth texture (null = skip this frame).
   */
  bindToChain(getDepth: () => BaseTexture | null): void {
    this.unbindFromChain();
    const pm = this.scene.postProcessManager;
    this.manager = pm;
    this.managerObserver = pm.onBeforeRenderObservable.add(() => {
      if (this.scene.activeCamera !== this.camera) return;
      const d = this.active ? getDepth() : null;
      if (d) this.render(d);
    });
  }

  unbindFromChain(): void {
    if (this.manager && this.managerObserver) this.manager.onBeforeRenderObservable.remove(this.managerObserver);
    this.manager = null;
    this.managerObserver = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unbindFromChain();
    this.mask.dispose();
    this.blur.dispose();
    this.renderer.dispose();
    this.maskRtt.dispose();
    this.texture.dispose();
  }
}
