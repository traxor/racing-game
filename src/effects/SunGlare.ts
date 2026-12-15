// SunGlare: a real, bright sun for the day maps (graphics.sun, all presets; no night maps).
//  1. The sun SPRITE: a camera-facing billboard at the sun's direction with a procedural radial profile (analytic in the shader:
//     no texture, because the VolumetricLightScattering pass draws it with another effect and WebGPU then misses the sampler): a hot core with a
//     soft limb and a corona that falls to exactly 0 at the quad's border (no outline is possible). An HDR ShaderMaterial
//     (GLSL + WGSL; StandardMaterial clamps to 1, so it never bloomed): core ~ 45x the linear sun colour, so the pipeline's
//     bloom (threshold 1.2) blows it up. Additive, depth tested (hills, trees and cars hide it per pixel), no depth write
//     (so the atmosphere's depth map reads it as sky). It is also the light-shaft source (PostProcessing).
//  2. The glare PASS (a PostProcess in the HDR part of the chain, after SSR and before the DefaultRenderingPipeline, so the
//     bloom and the tonemapper see it): reads the atmosphere's camera-space depth map (sky = 0). Sun visibility = the share
//     of ~16 depth taps around the sun's uv that are sky and inside the screen, so scenery dims everything smoothly. Adds a
//     halo, a 6 ray starburst, an anamorphic streak, lens ghosts along the sun -> centre line, a faint lens-dirt pattern near
//     the sun and a uniform veiling glare (lifted blacks) that grows with facing^k. GLSL + WGSL.
//  Per frame (scene.onBeforeCameraRenderObservable, no allocation): effects/sunGlareMath.ts projects the sun, the pass is
//  detached from the camera's chain while the sun is far off the screen (no cost at all) and re-attached at the same index.
import { Constants } from "@babylonjs/core/Engines/constants";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { EnvironmentTheme } from "../maps/types";
import {
  GHOST_COUNT,
  exposureDipAmount,
  layoutGhosts,
  newSunScreenState,
  projectSun,
  veilAmount,
} from "./sunGlareMath";

const SPRITE = "racingSunSprite";
const PASS = "racingSunGlare";
/** Depth taps for the sun's visibility. */
const VIS_TAPS = 8;

// ---------------------------------------------------------------------------------------------------- sprite shaders

const SPRITE_VS_GLSL = `precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 worldViewProjection;
varying vec2 vUV;
void main(void) {
  gl_Position = worldViewProjection * vec4(position, 1.0);
  vUV = uv;
}
`;
const SPRITE_FS_GLSL = `precision highp float;
varying vec2 vUV;
uniform vec3 sunCol;
uniform vec4 gain; // core gain, corona gain, core whiteness, 0
uniform vec4 shape; // core radius, limb half width, corona tight radius, corona wide falloff
void main(void) {
  float r = length((vUV - 0.5) * 2.0);
  float core = 1.0 - smoothstep(shape.x - shape.y, shape.x + shape.y, r);
  float win = 1.0 - smoothstep(0.55, 1.0, r);
  float rt = r / shape.z;
  float corona = (0.62 / (1.0 + rt * rt) + 0.38 * exp(-r * shape.w)) * win;
  vec3 coreCol = mix(sunCol, vec3(1.0), gain.z);
  gl_FragColor = vec4(coreCol * (core * gain.x) + sunCol * (corona * gain.y), 1.0);
}
`;
const SPRITE_VS_WGSL = `attribute position: vec3f;
attribute uv: vec2f;
uniform worldViewProjection: mat4x4f;
varying vUV: vec2f;
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  vertexOutputs.position = uniforms.worldViewProjection * vec4f(vertexInputs.position, 1.0);
  vertexOutputs.vUV = vertexInputs.uv;
}
`;
const SPRITE_FS_WGSL = `varying vUV: vec2f;
uniform sunCol: vec3f;
uniform gain: vec4f;
uniform shape: vec4f;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let r = length((input.vUV - 0.5) * 2.0);
  let core = 1.0 - smoothstep(uniforms.shape.x - uniforms.shape.y, uniforms.shape.x + uniforms.shape.y, r);
  let win = 1.0 - smoothstep(0.55, 1.0, r);
  let rt = r / uniforms.shape.z;
  let corona = (0.62 / (1.0 + rt * rt) + 0.38 * exp(-r * uniforms.shape.w)) * win;
  let coreCol = mix(uniforms.sunCol, vec3f(1.0), uniforms.gain.z);
  fragmentOutputs.color = vec4f(coreCol * (core * uniforms.gain.x) + uniforms.sunCol * (corona * uniforms.gain.y), 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------- glare shaders

const GLSL = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D depthSampler;
uniform vec4 uSun;   // sun uv.xy, aspect, visibility tap radius (uv height units)
uniform vec4 uA;     // halo, halo size, star, streak (already scaled by the disc's on-screen fade)
uniform vec4 uB;     // dirt, veil, star length, 0
uniform vec3 sunCol; // linear, scaled by the intensity
uniform vec4 uGhost[${GHOST_COUNT}]; // xy position (uv), size (uv height), intensity

float hash11(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 ghostTint(int i) {
  if (i == 0) return vec3(1.0, 0.55, 0.25);
  if (i == 1) return vec3(0.35, 0.8, 0.55);
  if (i == 2) return vec3(0.55, 0.6, 1.0);
  if (i == 3) return vec3(1.0, 0.8, 0.45);
  return vec3(0.75, 0.45, 1.0);
}

void main(void) {
  vec4 base = texture2D(textureSampler, vUV);
  // sun visibility: the share of on-screen taps around the sun that look at the sky (depth 0)
  ivec2 dims = textureSize(depthSampler, 0);
  float sky = 0.0;
  float seen = 0.0;
  for (int i = 0; i < ${VIS_TAPS}; i++) {
    float fi = float(i);
    float a = fi * 2.399963;
    float rr = sqrt((fi + 0.5) / ${VIS_TAPS}.0) * uSun.w;
    vec2 q = uSun.xy + vec2(cos(a) * rr / uSun.z, sin(a) * rr);
    if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) continue;
    seen += 1.0;
    ivec2 tc = min(ivec2(q * vec2(dims)), dims - ivec2(1));
    if (texelFetch(depthSampler, tc, 0).r <= 0.0) sky += 1.0;
  }
  float vis = seen > 0.0 ? sky / seen : 1.0;
  vec3 add = vec3(uB.y);
  vec2 p = (vUV - uSun.xy) * vec2(uSun.z, 1.0);
  float r = length(p) + 1e-5;
  // everything below fades out within ~1.2 screen heights of the sun: skip it beyond (most of the screen when the sun is near an edge)
  if (vis > 0.0 && r < 1.2) {
    float halo = uA.x * (0.65 * exp(-r / uA.y) + 0.35 * exp(-r / (uA.y * 3.5)));
    // six thin rays: only the nearest one contributes, pow(cos d, 900) ~ exp(-450 d^2)
    float ang = atan(p.y, p.x) - 0.31;
    float k = floor(ang / 1.047198 + 0.5);
    float d = ang - k * 1.047198;
    float len = uB.z * (0.55 + 0.65 * hash11(mod(k, 6.0) + 3.0));
    float star = uA.z * exp(-450.0 * d * d) * exp(-r / len) / (1.0 + r * 18.0);
    float streak = uA.w * exp(-abs(p.y) * 70.0) * exp(-abs(p.x) * 2.6);
    float dirt = 0.0;
    if (uB.x > 0.0 && r < 0.8) {
      float dirtMask = smoothstep(0.52, 0.9, 0.6 * vnoise(vUV * vec2(uSun.z, 1.0) * 6.0 + 3.7) + 0.4 * vnoise(vUV * vec2(uSun.z, 1.0) * 17.0));
      dirt = uB.x * dirtMask * exp(-r * 6.0);
    }
    vec3 glare = sunCol * (halo + star + streak * 0.7 + dirt);
    glare += sunCol * vec3(0.0, 0.08, 0.2) * streak * 0.6;
    add += glare;
  }
  vec3 ghosts = vec3(0.0);
  for (int i = 0; i < ${GHOST_COUNT}; i++) {
    vec4 g = uGhost[i];
    if (g.w <= 0.0) continue;
    float d = length((vUV - g.xy) * vec2(uSun.z, 1.0));
    float s = g.z;
    float shape = i == 2 ? exp(-pow((d - s) / (s * 0.22), 2.0)) + 0.12 * smoothstep(s, 0.0, d)
                         : smoothstep(s, s * 0.1, d);
    ghosts += ghostTint(i) * (shape * g.w);
  }
  add += (sunCol + vec3(0.25)) * ghosts * 0.5;
  gl_FragColor = vec4(base.rgb + add * vis, base.a);
}
`;

const WGSL = `
varying vUV: vec2f;
var textureSamplerSampler: sampler;
var textureSampler: texture_2d<f32>;
var depthSampler: texture_2d<f32>;
uniform uSun: vec4f;
uniform uA: vec4f;
uniform uB: vec4f;
uniform sunCol: vec3f;
uniform uGhost: array<vec4f, ${GHOST_COUNT}>;

fn hash11(n: f32) -> f32 { return fract(sin(n * 12.9898) * 43758.5453); }
fn hash21(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2f(1.0, 0.0)), f.x), mix(hash21(i + vec2f(0.0, 1.0)), hash21(i + vec2f(1.0, 1.0)), f.x), f.y);
}
fn ghostTint(i: i32) -> vec3f {
  if (i == 0) { return vec3f(1.0, 0.55, 0.25); }
  if (i == 1) { return vec3f(0.35, 0.8, 0.55); }
  if (i == 2) { return vec3f(0.55, 0.6, 1.0); }
  if (i == 3) { return vec3f(1.0, 0.8, 0.45); }
  return vec3f(0.75, 0.45, 1.0);
}

#define CUSTOM_FRAGMENT_DEFINITIONS
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let base = textureSample(textureSampler, textureSamplerSampler, input.vUV);
  let dims = vec2i(textureDimensions(depthSampler, 0));
  var sky = 0.0;
  var seen = 0.0;
  for (var i = 0; i < ${VIS_TAPS}; i++) {
    let fi = f32(i);
    let a = fi * 2.399963;
    let rr = sqrt((fi + 0.5) / ${VIS_TAPS}.0) * uniforms.uSun.w;
    let q = uniforms.uSun.xy + vec2f(cos(a) * rr / uniforms.uSun.z, sin(a) * rr);
    if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) { continue; }
    seen += 1.0;
    let tc = min(vec2i(q * vec2f(dims)), dims - vec2i(1));
    if (textureLoad(depthSampler, tc, 0).r <= 0.0) { sky += 1.0; }
  }
  var vis = 1.0;
  if (seen > 0.0) { vis = sky / seen; }
  var add = vec3f(uniforms.uB.y);
  let p = (input.vUV - uniforms.uSun.xy) * vec2f(uniforms.uSun.z, 1.0);
  let r = length(p) + 1e-5;
  if (vis > 0.0 && r < 1.2) {
    let halo = uniforms.uA.x * (0.65 * exp(-r / uniforms.uA.y) + 0.35 * exp(-r / (uniforms.uA.y * 3.5)));
    let ang = atan2(p.y, p.x) - 0.31;
    let k = floor(ang / 1.047198 + 0.5);
    let d = ang - k * 1.047198;
    let len = uniforms.uB.z * (0.55 + 0.65 * hash11(k - 6.0 * floor(k / 6.0) + 3.0));
    let star = uniforms.uA.z * exp(-450.0 * d * d) * exp(-r / len) / (1.0 + r * 18.0);
    let streak = uniforms.uA.w * exp(-abs(p.y) * 70.0) * exp(-abs(p.x) * 2.6);
    var dirt = 0.0;
    if (uniforms.uB.x > 0.0 && r < 0.8) {
      let q = input.vUV * vec2f(uniforms.uSun.z, 1.0);
      let dirtMask = smoothstep(0.52, 0.9, 0.6 * vnoise(q * 6.0 + 3.7) + 0.4 * vnoise(q * 17.0));
      dirt = uniforms.uB.x * dirtMask * exp(-r * 6.0);
    }
    var glare = uniforms.sunCol * (halo + star + streak * 0.7 + dirt);
    glare += uniforms.sunCol * vec3f(0.0, 0.08, 0.2) * streak * 0.6;
    add += glare;
  }
  var ghosts = vec3f(0.0);
  for (var i = 0; i < ${GHOST_COUNT}; i++) {
    let g = uniforms.uGhost[i];
    if (g.w <= 0.0) { continue; }
    let d = length((input.vUV - g.xy) * vec2f(uniforms.uSun.z, 1.0));
    let s = g.z;
    var shape = smoothstep(s, s * 0.1, d);
    if (i == 2) {
      let k = (d - s) / (s * 0.22);
      shape = exp(-k * k) + 0.12 * smoothstep(s, 0.0, d);
    }
    ghosts += ghostTint(i) * (shape * g.w);
  }
  add += (uniforms.sunCol + vec3f(0.25)) * ghosts * 0.5;
  fragmentOutputs.color = vec4f(base.rgb + add * vis, base.a);
}
`;

function registerShaders(): void {
  const gl = ShaderStore.ShadersStore;
  const wg = ShaderStore.ShadersStoreWGSL;
  // the sprite is a ShaderMaterial: register under every key spelling Babylon may look up
  for (const key of [`${SPRITE}VertexShader`]) {
    if (!gl[key]) gl[key] = SPRITE_VS_GLSL;
    if (!wg[key]) wg[key] = SPRITE_VS_WGSL;
  }
  for (const key of [`${SPRITE}FragmentShader`, `${SPRITE}PixelShader`]) {
    if (!gl[key]) gl[key] = SPRITE_FS_GLSL;
    if (!wg[key]) wg[key] = SPRITE_FS_WGSL;
  }
  if (!gl[`${PASS}FragmentShader`]) gl[`${PASS}FragmentShader`] = GLSL;
  if (!wg[`${PASS}PixelShader`]) wg[`${PASS}PixelShader`] = WGSL;
}

const toLinear = (c: number): number => Math.pow(Math.max(c, 0), 2.2);

export class SunGlare {
  /** The sun billboard (the light-shaft source). */
  readonly sprite: Mesh;
  /** Multiplier for the tonemapper exposure while looking into the sun (1 = none). */
  exposureScale = 1;

  private readonly material: ShaderMaterial;
  private pass: PostProcess | null = null;
  private passIndex = -1;
  private attached = false;
  private observer: Observer<Camera> | null = null;
  private readonly toward: Vector3;
  private readonly state = newSunScreenState();
  private readonly ghosts = new Array<number>(GHOST_COUNT * 4).fill(0);
  private readonly glareColor: Color3;
  private dip = 0;
  private readonly discScale: number;
  private readonly glareScale: number;

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
    theme: EnvironmentTheme,
    /** Called after each frame's update (the exposure scale may have changed). */
    private readonly onFrame: (() => void) | null = null,
  ) {
    registerShaders();
    const S = TUNING.graphics.sun;
    this.discScale = theme.sun?.disc ?? 1;
    this.glareScale = theme.sun?.glare ?? 1;
    this.toward = new Vector3(...theme.sunDirection).normalize().scaleInPlace(-1);
    const sunCol = new Color3(toLinear(theme.sunColor[0]), toLinear(theme.sunColor[1]), toLinear(theme.sunColor[2]));
    // the glare is hotter than the orange sun colour: whitened, so it still reads against a bright sky
    this.glareColor = new Color3(
      (sunCol.r + (1 - sunCol.r) * 0.35) * S.intensity,
      (sunCol.g + (1 - sunCol.g) * 0.35) * S.intensity,
      (sunCol.b + (1 - sunCol.b) * 0.35) * S.intensity,
    );

    const far = this.camera.maxZ > 0 ? this.camera.maxZ : 2000;
    const dist = Math.min(S.sprite.distance, far * 0.8);
    const quad = 2 * dist * Math.tan((S.sprite.quadAngle * Math.min(Math.max(this.discScale, 0.3), 2)) / 2);
    const mat = new ShaderMaterial(
      "sunSpriteMat",
      scene,
      { vertex: SPRITE, fragment: SPRITE },
      {
        attributes: ["position", "uv"],
        uniforms: ["worldViewProjection", "sunCol", "gain", "shape"],
        needAlphaBlending: true,
        shaderLanguage: scene.getEngine().isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      },
    );
    mat.setColor3("sunCol", sunCol.scale(S.intensity));
    mat.setVector4(
      "gain",
      new Vector4(S.sprite.coreGain * this.discScale, S.sprite.coronaGain * this.discScale, S.sprite.coreWhite, 0),
    );
    mat.setVector4("shape", new Vector4(S.sprite.coreRadius, S.sprite.limb, S.sprite.coronaTight, S.sprite.coronaWide));
    mat.alphaMode = Constants.ALPHA_ADD;
    mat.disableDepthWrite = true;
    mat.backFaceCulling = false;
    this.material = mat;

    const sprite = MeshBuilder.CreatePlane("sunSprite", { size: quad }, scene);
    sprite.material = mat;
    sprite.billboardMode = Mesh.BILLBOARDMODE_ALL;
    sprite.infiniteDistance = true;
    sprite.position.copyFrom(this.toward).scaleInPlace(dist);
    sprite.isPickable = false;
    sprite.alwaysSelectAsActiveMesh = true;
    sprite.receiveShadows = false;
    sprite.applyFog = false;
    // Rendering group 1 with group 0's depth kept: in group 0's transparent queue the sprite was never drawn on WebGPU
    // (the depth test failed over the whole sky; found in the browser), while group 1 still tests against the scene's depth,
    // so hills, buildings, trees and cars hide it per pixel. Nothing else renders in group 1.
    sprite.renderingGroupId = 1;
    scene.setRenderingAutoClearDepthStencil(1, false, false, false);
    this.sprite = sprite;

    this.observer = scene.onBeforeCameraRenderObservable.add((cam) => {
      if (cam === this.camera) this.update();
    });
  }

  /**
   * The glare pass; needs the atmosphere's camera-space depth map (sky = 0). Call after SSR / TAA are in the camera's chain
   * and before the DefaultRenderingPipeline is built, so bloom and the tonemapper see it.
   */
  attachPass(depthMap: RenderTargetTexture, hdrTextureType: number): void {
    const engine = this.scene.getEngine();
    const pp = new PostProcess(PASS, PASS, {
      uniforms: ["uSun", "uA", "uB", "sunCol", "uGhost"],
      samplers: ["depthSampler"],
      size: 1,
      camera: this.camera,
      engine,
      textureType: hdrTextureType,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    });
    const S = TUNING.graphics.sun.glare;
    const col = this.glareColor;
    pp.onApplyObservable.add((effect) => {
      const st = this.state;
      const k = this.glareScale;
      const core = st.core * k;
      effect.setFloat4("uSun", st.u, st.v, engine.getAspectRatio(this.camera), S.visRadius);
      effect.setFloat4("uA", S.halo * core, S.haloSize, S.star * core, S.streak * core);
      effect.setFloat4("uB", S.dirt * core, veilAmount(st, S.veil * k, S.veilPower), S.starLength, 0);
      effect.setColor3("sunCol", col);
      effect.setTexture("depthSampler", depthMap);
      effect.setArray4("uGhost", this.ghosts);
    });
    this.pass = pp;
    this.passIndex = (this.camera as unknown as { _postProcesses: (PostProcess | null)[] })._postProcesses.indexOf(pp);
    this.attached = true;
    this.update(); // sets the bypass right away
  }

  /** Per frame: project the sun, lay out the ghosts, bypass the pass when the sun is far off screen, smooth the exposure dip. */
  private update(): void {
    const cam = this.camera;
    const w = cam.getWorldMatrix().m;
    // right / up / forward = the first three rows of the camera's world matrix (as effects/Atmosphere.ts)
    const rx = w[0]!,
      ry = w[1]!,
      rz = w[2]!;
    const ux = w[4]!,
      uy = w[5]!,
      uz = w[6]!;
    const fx = w[8]!,
      fy = w[9]!,
      fz = w[10]!;
    const rl = Math.hypot(rx, ry, rz) || 1;
    const ul = Math.hypot(ux, uy, uz) || 1;
    const fl = Math.hypot(fx, fy, fz) || 1;
    const tanY = Math.tan(cam.fov * 0.5);
    const tanX = tanY * this.scene.getEngine().getAspectRatio(cam);
    const t = this.toward;
    projectSun(
      this.state,
      fx / fl,
      fy / fl,
      fz / fl,
      rx / rl,
      ry / rl,
      rz / rl,
      ux / ul,
      uy / ul,
      uz / ul,
      t.x,
      t.y,
      t.z,
      tanX,
      tanY,
    );
    const S = TUNING.graphics.sun;
    layoutGhosts(this.ghosts, this.state, S.glare.ghost * this.glareScale);
    const want = this.state.fade > 0.002 && this.glareScale > 0.001;
    if (this.pass && want !== this.attached) {
      // Not camera.attachPostProcess / detachPostProcess: both mark the pre-pass renderer dirty, and its rebuild
      // flips imageProcessingConfiguration.applyByPostProcess off and on and marks every material dirty (~140 ms
      // on Thames Reach, each time the sun came into or left the view). The glare pass uses no pre-pass texture
      // and no image processing, so its own slot in the chain is swapped and the framebuffers invalidated.
      const cam = this.camera as unknown as {
        _postProcesses: (PostProcess | null)[];
        _cascadePostProcessesToRigCams(): void;
      };
      const list = cam._postProcesses;
      if (want && this.passIndex >= 0 && this.passIndex < list.length && list[this.passIndex] === null)
        list[this.passIndex] = this.pass;
      else if (want)
        this.camera.attachPostProcess(this.pass, this.passIndex); // slot taken: the safe (slow) path
      else {
        const at = list.indexOf(this.pass);
        if (at !== -1) list[at] = null;
      }
      cam._cascadePostProcessesToRigCams();
      this.attached = want;
    }
    // exposure dip: the eye adapts to a bright sun in view (CPU: facing and the on-screen fade, not the GPU visibility)
    const target = exposureDipAmount(this.state, S.dipPower) * this.glareScale;
    const dt = Math.min(0.1, Math.max(0.001, this.scene.getEngine().getDeltaTime() / 1000));
    this.dip += (target - this.dip) * (1 - Math.exp(-dt / S.dipTau));
    if (this.dip < 1e-4) this.dip = 0;
    this.exposureScale = 1 - S.exposureDip * this.dip;
    this.onFrame?.();
  }

  dispose(): void {
    if (this.observer) this.scene.onBeforeCameraRenderObservable.remove(this.observer);
    this.observer = null;
    this.pass?.dispose(this.camera);
    this.pass = null;
    this.sprite.dispose();
    this.material.dispose();
  }
}
