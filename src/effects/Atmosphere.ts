// Atmosphere: full-screen aerial perspective as a post-process (graphics.atmosphere).
//  - distance fog toward a haze/horizon blend, starting `fogStart` metres from the camera
//  - exponential height fog (valleys hazier than ridges), analytic integral along the view ray
//  - warm sun in-scattering toward the sun
//  - the sky (no depth) only gets a light horizon haze
// It reads the view-space depth of the main pass (effects/sceneDepth.ts; 0 = sky) and rebuilds the world position from the camera basis, so no matrices are needed in the
// shader. It sits at the start of the camera's post-process chain, before the tonemapper (HDR).
// GLSL + WGSL; the depth is fetched with texelFetch/textureLoad, so no sampler is needed.
// Explosion clouds (v27): particles write no depth, so a black cloud over the sky would get the sky's haze and read pale.
// Each live cloud is fed in as a soft sphere (centre, half width, opacity: setAtmosphereClouds); where it covers a pixel,
// the haze blends toward the haze at the cloud's own distance by its coverage, a smooth falloff with no hard edge.
import { Constants } from "@babylonjs/core/Engines/constants";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { DepthRenderer } from "@babylonjs/core/Rendering/depthRenderer";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { EnvironmentTheme } from "../maps/types";
import type { LightShafts } from "./LightShafts";
import { requestPrepassDepth, sceneDepthTexture, separateDepthKey } from "./sceneDepth";

const NAME = "racingAtmosphere";
/** Explosion clouds the haze knows about at once (the oldest beyond are left out: they are fading). Multiple of 4. */
export const MAX_CLOUDS = 8;

const GLSL = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D depthSampler;
uniform vec3 camPos;
uniform vec3 camFwd;
uniform vec3 camRight;
uniform vec3 camUp;
uniform vec2 tanXY;
uniform vec3 fogColor;
uniform vec3 sunColor;
uniform vec3 sunToward;
uniform vec4 p0; // fogStart, density, heightDensity, heightFalloff
uniform vec4 p1; // heightBase, inscatter, skyHaze, maxFog
uniform vec4 clouds[${MAX_CLOUDS}]; // xyz centre, w half width (m)
uniform vec4 cloudA[${MAX_CLOUDS / 4}]; // opacity per cloud
uniform float cloudCount;
uniform vec2 skyKeep; // luminance range over which a bright sky pixel (the sun) stops being hazed
uniform vec2 shafts; // scene gain, shaft strength (0 = none, or the sun is off screen)
#ifdef SHAFTS
uniform sampler2D shaftSampler;
#endif

float fogAt(vec3 off) {
  float d = length(off);
  float fd = 1.0 - exp(-p0.y * max(d - p0.x, 0.0));
  float k = p0.w * off.y;
  float e = abs(k) < 1e-4 ? 1.0 : (1.0 - exp(-k)) / k;
  float tau = p0.z * exp(-p0.w * (camPos.y - p1.x)) * d * e;
  float fh = 1.0 - exp(-max(tau, 0.0));
  return min(1.0 - (1.0 - fd) * (1.0 - fh), p1.w);
}

void main(void) {
  vec4 base = texture2D(textureSampler, vUV);
  ivec2 dims = textureSize(depthSampler, 0);
  ivec2 tc = ivec2(vUV * vec2(dims));
  float z = texelFetch(depthSampler, tc, 0).r;
  vec2 ndc = vUV * 2.0 - 1.0;
  vec3 ray = camFwd + camRight * (ndc.x * tanXY.x) + camUp * (ndc.y * tanXY.y);
  vec3 dir = normalize(ray);
  float sd = pow(max(dot(dir, sunToward), 0.0), 6.0);
  vec3 haze = fogColor * (1.0 + 0.25 * sd) + sunColor * (p1.y * 0.55 * sd);
  float f;
  float pixD;
  if (z <= 0.0) {
    f = exp(-abs(dir.y) * 3.0) * p1.z * (1.0 - smoothstep(skyKeep.x, skyKeep.y, dot(base.rgb, vec3(0.2126, 0.7152, 0.0722))));
    pixD = 1e9;
  } else {
    vec3 off = ray * z;
    pixD = length(off);
    f = fogAt(off);
  }
  int n = int(cloudCount);
  for (int i = 0; i < ${MAX_CLOUDS}; i++) {
    if (i >= n) break;
    vec4 c = clouds[i];
    vec3 v = c.xyz - camPos;
    float t = dot(v, dir);
    if (t <= 0.0 || t > pixD) continue;
    float r = length(v - dir * t) / c.w;
    float cover = cloudA[i / 4][i - (i / 4) * 4] * (1.0 - smoothstep(0.45, 1.0, r));
    f = mix(f, fogAt(v), cover);
  }
  vec3 col = mix(base.rgb, haze, f) * shafts.x;
#ifdef SHAFTS
  col += texture2D(shaftSampler, vUV).rgb * shafts.y;
#endif
  gl_FragColor = vec4(col, base.a);
}
`;

const WGSL = `
varying vUV: vec2f;
var textureSamplerSampler: sampler;
var textureSampler: texture_2d<f32>;
var depthSampler: texture_2d<f32>;
uniform camPos: vec3f;
uniform camFwd: vec3f;
uniform camRight: vec3f;
uniform camUp: vec3f;
uniform tanXY: vec2f;
uniform fogColor: vec3f;
uniform sunColor: vec3f;
uniform sunToward: vec3f;
uniform p0: vec4f;
uniform p1: vec4f;
uniform clouds: array<vec4f, ${MAX_CLOUDS}>;
uniform cloudA: array<vec4f, ${MAX_CLOUDS / 4}>;
uniform cloudCount: f32;
uniform skyKeep: vec2f;
uniform shafts: vec2f;
#ifdef SHAFTS
var shaftSamplerSampler: sampler;
var shaftSampler: texture_2d<f32>;
#endif

fn fogAt(off: vec3f) -> f32 {
  let d = length(off);
  let fd = 1.0 - exp(-uniforms.p0.y * max(d - uniforms.p0.x, 0.0));
  let k = uniforms.p0.w * off.y;
  var e = 1.0;
  if (abs(k) >= 1e-4) { e = (1.0 - exp(-k)) / k; }
  let tau = uniforms.p0.z * exp(-uniforms.p0.w * (uniforms.camPos.y - uniforms.p1.x)) * d * e;
  let fh = 1.0 - exp(-max(tau, 0.0));
  return min(1.0 - (1.0 - fd) * (1.0 - fh), uniforms.p1.w);
}

#define CUSTOM_FRAGMENT_DEFINITIONS
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let base = textureSample(textureSampler, textureSamplerSampler, input.vUV);
  let dims = vec2f(textureDimensions(depthSampler, 0));
  let tc = vec2i(input.vUV * dims);
  let z = textureLoad(depthSampler, tc, 0).r;
  let ndc = input.vUV * 2.0 - 1.0;
  let ray = uniforms.camFwd + uniforms.camRight * (ndc.x * uniforms.tanXY.x) + uniforms.camUp * (ndc.y * uniforms.tanXY.y);
  let dir = normalize(ray);
  let sd = pow(max(dot(dir, uniforms.sunToward), 0.0), 6.0);
  let haze = uniforms.fogColor * (1.0 + 0.25 * sd) + uniforms.sunColor * (uniforms.p1.y * 0.55 * sd);
  var f = 0.0;
  var pixD = 1e9;
  if (z <= 0.0) {
    f = exp(-abs(dir.y) * 3.0) * uniforms.p1.z * (1.0 - smoothstep(uniforms.skyKeep.x, uniforms.skyKeep.y, dot(base.rgb, vec3f(0.2126, 0.7152, 0.0722))));
  } else {
    let off = ray * z;
    pixD = length(off);
    f = fogAt(off);
  }
  let n = i32(uniforms.cloudCount);
  for (var i = 0; i < ${MAX_CLOUDS}; i++) {
    if (i >= n) { break; }
    let c = uniforms.clouds[i];
    let v = c.xyz - uniforms.camPos;
    let t = dot(v, dir);
    if (t <= 0.0 || t > pixD) { continue; }
    let r = length(v - dir * t) / c.w;
    let cover = uniforms.cloudA[i / 4][i % 4] * (1.0 - smoothstep(0.45, 1.0, r));
    f = mix(f, fogAt(v), cover);
  }
  var col = mix(base.rgb, haze, f) * uniforms.shafts.x;
#ifdef SHAFTS
  col += textureSampleLevel(shaftSampler, shaftSamplerSampler, input.vUV, 0.0).rgb * uniforms.shafts.y;
#endif
  fragmentOutputs.color = vec4f(col, base.a);
}
`;

if (!ShaderStore.ShadersStore[`${NAME}FragmentShader`]) ShaderStore.ShadersStore[`${NAME}FragmentShader`] = GLSL;
if (!ShaderStore.ShadersStoreWGSL[`${NAME}PixelShader`]) ShaderStore.ShadersStoreWGSL[`${NAME}PixelShader`] = WGSL;

const toLinear = (c: number): number => Math.pow(Math.max(c, 0), 2.2);

/** The colour fog fades into (linear): the theme haze blended with the sky's horizon colour. */
export function atmosphereFogColor(theme: EnvironmentTheme): Color3 {
  const k = theme.night ? TUNING.graphics.night.fogBrightness : TUNING.graphics.atmosphere.fogBrightness;
  const mix = (i: number): number => toLinear(theme.haze[i]! * 0.5 + theme.skyHorizon[i]! * 0.5) * k;
  return new Color3(mix(0), mix(1), mix(2));
}

/** Low plants and ground clutter (alpha-tested, tiny, thin instances named `<kind>_...`): not worth a depth draw.
 *  The ground behind them gives the depth. */
const DEPTH_SKIP = /^(grass|flowers|fern|scrub|pebbles)/;

/**
 * Leaves the low plants out of a depth map. Filters the camera's frustum-culled active meshes (the map's default list)
 * with getCustomRenderList: a renderListPredicate would build the list from every scene mesh and skip frustum culling,
 * drawing everything behind the camera too. Infinite-distance meshes (sky) are skipped by the DepthRenderer itself.
 * Used by Atmosphere's depth map and Water's own one (when atmosphere is off).
 */
export function skipLowPlantsInDepth(map: RenderTargetTexture): void {
  const out: AbstractMesh[] = [];
  // decided once per mesh (names never change): a map lookup per active mesh instead of a regex test
  const skip = new WeakMap<object, boolean>();
  map.getCustomRenderList = (_layer, list, length) => {
    out.length = 0;
    if (!list) return null;
    for (let i = 0; i < length; i++) {
      const m = list[i]!;
      let sk = skip.get(m);
      if (sk === undefined) {
        sk = DEPTH_SKIP.test(m.name);
        skip.set(m, sk);
      }
      if (!sk) out.push(m as AbstractMesh);
    }
    return out;
  };
}

/** Fills `pos` (xyz centre, half width; MAX_CLOUDS vec4) and `alpha` (MAX_CLOUDS) with the live clouds; returns the count. */
export type AtmosphereCloudFeed = (pos: number[], alpha: number[]) => number;
const cloudFeeds = new WeakMap<Scene, AtmosphereCloudFeed>();

/** The explosion clouds' source (Particles), per scene: a rebuilt post-process chain (graphics change) keeps it. */
export function setAtmosphereClouds(scene: Scene, fn: AtmosphereCloudFeed | null): void {
  if (fn) cloudFeeds.set(scene, fn);
  else cloudFeeds.delete(scene);
}

export interface AtmosphereOptions {
  /** Menu backdrop: a depth pass of its own, its scene has no prepass. */
  separateDepth?: boolean;
  /** Light shafts to add in this pass (saves a full-screen pass of their own). */
  shafts?: LightShafts | null;
  /** False: no haze at all, the pass only applies sceneGain and the shafts (graphics.atmosphere off, light shafts on). */
  haze?: boolean;
  /** Brightness of the scene behind the shafts (default 1). */
  sceneGain?: number;
}

export class Atmosphere {
  readonly postProcess: PostProcess;
  /** A separate depth pass, only when the main pass cannot deliver its depth (see the constructor). */
  private readonly depth: DepthRenderer | null = null;
  private readonly fwd = new Vector3();
  private readonly right = new Vector3();
  private readonly up = new Vector3();
  private readonly cloudPos = new Array<number>(MAX_CLOUDS * 4).fill(0);
  private readonly cloudAlpha = new Array<number>(MAX_CLOUDS).fill(0);
  /** 0..1: the camera is under a roof (tunnel): the haze thins out, there is no air to scatter the sky's light. */
  private indoor = 0;

  /** Tunnels: thins the distance and height fog and the in-scattering by the camera's tunnel depth. */
  setIndoor(k: number): void {
    this.indoor = k < 0 ? 0 : k > 1 ? 1 : k;
  }

  constructor(
    scene: Scene,
    private readonly camera: Camera,
    theme: EnvironmentTheme,
    options: AtmosphereOptions = {},
  ) {
    const engine = scene.getEngine();
    const t = TUNING.graphics.atmosphere;
    const fogColor = atmosphereFogColor(theme);
    const sunColor = new Color3(toLinear(theme.sunColor[0]), toLinear(theme.sunColor[1]), toLinear(theme.sunColor[2]));
    const sunToward = new Vector3(...theme.sunDirection).normalize().scaleInPlace(-1);
    const haze = options.haze === false ? 0 : 1;
    const shafts = options.shafts ?? null;
    const sceneGain = options.sceneGain ?? 1;
    const p0 = [
      theme.fogStart ?? t.fogStart,
      haze * (theme.atmoDensity ?? theme.fogDensity * (t.density / 0.0013)),
      haze * (theme.heightFogDensity ?? t.heightFogDensity),
      theme.heightFogFalloff ?? t.heightFogFalloff,
    ] as const;
    const p1 = [
      theme.heightFogBase ?? t.heightFogBase,
      theme.night ? 0 : (theme.inscatter ?? t.inscatter),
      haze * t.skyHaze,
      t.maxFog,
    ] as const;

    // vUV, the depth texel rows and so the view ray have the same convention on WebGL and WebGPU.

    const isWgsl = engine.isWebGPU;
    this.postProcess = new PostProcess(NAME, NAME, {
      uniforms: [
        "camPos",
        "camFwd",
        "camRight",
        "camUp",
        "tanXY",
        "fogColor",
        "sunColor",
        "sunToward",
        "p0",
        "p1",
        "clouds",
        "cloudA",
        "cloudCount",
        "skyKeep",
        "shafts",
      ],
      samplers: shafts ? ["depthSampler", "shaftSampler"] : ["depthSampler"],
      defines: shafts ? "#define SHAFTS" : null,
      size: 1,
      camera,
      engine,
      textureType: Constants.TEXTURETYPE_HALF_FLOAT,
      shaderLanguage: isWgsl ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    });
    if (options.separateDepth || !requestPrepassDepth(scene, this.postProcess)) {
      // View-space z of the opaque scene; the renderer skips infinite-distance meshes (sky) and meshes
      // without depth write, which read as 0. It is registered under its own key, not through
      // enableDepthRenderer: the pipeline's depth of field (backdrop) calls that for the same camera and
      // expects a normalised depth.
      const depth = new DepthRenderer(
        scene,
        Constants.TEXTURETYPE_HALF_FLOAT,
        camera,
        false,
        Texture.NEAREST_SAMPLINGMODE,
        true,
        "atmosphereDepth",
      );
      skipLowPlantsInDepth(depth.getDepthMap());
      depth.useOnlyInActiveCamera = false; // rendered every frame, from the camera set on the depth map
      const reg = ((scene as unknown as { _depthRenderer: Record<string, DepthRenderer> })._depthRenderer ??= {});
      reg[separateDepthKey(camera)] = depth;
      this.depth = depth;
    }
    this.postProcess.onApplyObservable.add((effect) => {
      const cam = this.camera;
      const w = cam.getWorldMatrix().m;
      this.right.set(w[0]!, w[1]!, w[2]!).normalize();
      this.up.set(w[4]!, w[5]!, w[6]!).normalize();
      this.fwd.set(w[8]!, w[9]!, w[10]!).normalize();
      const tanY = Math.tan(cam.fov * 0.5);
      effect.setVector3("camPos", cam.globalPosition);
      effect.setVector3("camFwd", this.fwd);
      effect.setVector3("camRight", this.right);
      effect.setVector3("camUp", this.up);
      effect.setFloat2("tanXY", tanY * engine.getAspectRatio(cam), tanY);
      effect.setColor3("fogColor", fogColor);
      effect.setColor3("sunColor", sunColor);
      effect.setVector3("sunToward", sunToward);
      const clear = 1 - TUNING.graphics.atmosphere.indoorClear * this.indoor;
      effect.setFloat4("p0", p0[0], p0[1] * clear, p0[2] * clear, p0[3]);
      effect.setFloat4("p1", p1[0], p1[1] * clear, p1[2] * clear, p1[3]);
      effect.setTexture("depthSampler", sceneDepthTexture(scene, cam));
      const feed = cloudFeeds.get(scene);
      const n = feed ? feed(this.cloudPos, this.cloudAlpha) : 0;
      effect.setArray4("clouds", this.cloudPos);
      effect.setArray4("cloudA", this.cloudAlpha);
      effect.setFloat("cloudCount", n);
      if (shafts) effect.setTexture("shaftSampler", shafts.texture);
      effect.setFloat2("shafts", sceneGain, shafts?.active ? TUNING.graphics.lightShafts.strength : 0);
      effect.setFloat2("skyKeep", TUNING.graphics.sun.skyKeep.lo, TUNING.graphics.sun.skyKeep.hi);
    });
  }

  dispose(): void {
    this.postProcess.dispose(this.camera);
    this.depth?.dispose(); // also removes it from scene._depthRenderer and disposes the map
  }
}
