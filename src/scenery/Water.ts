// Water: the lake surface (browser only). A PBR material + plugin (GLSL + WGSL) on the render-only water mesh
// that Terrain builds (a fine grid over the wet part of the map, positions in world xz, y = water level).
//  - vertex: four directional sines, a few cm high (the sim water level and the car splash are unchanged)
//  - fragment: the same waves' analytic normal plus two scrolling normal layers (ripple texture sampled with
//    world xz, never mesh UVs), depth-based colour and alpha from the scene depth (water thickness along the
//    view ray: clear in the shallows, dark blue-green and opaque when deep), soft animated shoreline foam where
//    the vertical depth goes to 0, fresnel, and (waterQuality "high") a planar MirrorTexture reflection sampled
//    at the screen position distorted by the normal.
// No new varyings: everything is derived from vPositionW / the fragment coordinate / scene uniforms.
//
// The depth map is the shared scene DepthRenderer (view-space z, sky cleared to 0) that Atmosphere also uses:
// both must call `enableDepthRenderer(camera, false, false, undefined, true)` so they get the same instance.
// Alpha-blended meshes (the water itself) are not drawn into it. Reading it by texel needs no sampler.
import { Constants } from "@babylonjs/core/Engines/constants";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { MirrorTexture } from "@babylonjs/core/Materials/Textures/mirrorTexture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Plane } from "@babylonjs/core/Maths/math.plane";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { DepthRenderer } from "@babylonjs/core/Rendering/depthRenderer";
import type { Material } from "@babylonjs/core/Materials/material";

import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { Scene } from "@babylonjs/core/scene";
import type { SmartArray } from "@babylonjs/core/Misc/smartArray";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { WATER_REFLECTION_RATIO } from "../app/GraphicsConfig";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import { makeRng } from "./MeshData";

// ------------------------------------------------------------------------------------------------ ripples

/** Tileable ripple normal map for the water (sum of a few sines + noise), 256x256 RGBA. */
function buildRipplePixels(): Uint8Array {
  const S = 256;
  const rnd = makeRng(777);
  // many waves of mixed direction and wavelength (integer wave numbers keep the tile seamless); the
  // amplitude falls off with wave number so the swell is broad and the ripples are fine. A handful of
  // equal sines made a visible regular grid at grazing angles.
  const waves = Array.from({ length: 18 }, () => {
    const kx = Math.round((rnd() - 0.5) * 16);
    const kz = Math.round((rnd() - 0.5) * 16);
    return { kx, kz, amp: (0.4 + rnd() * 0.6) / (1 + 0.35 * Math.hypot(kx, kz)), ph: rnd() * 6.28 };
  }).filter((w) => w.kx !== 0 || w.kz !== 0);
  const h = new Float32Array(S * S);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      let v = 0;
      for (const w of waves) v += w.amp * Math.sin(((w.kx * x + w.kz * y) / S) * Math.PI * 2 + w.ph);
      h[y * S + x] = v;
    }
  const out = new Uint8Array(S * S * 4);
  const k = 2.0; // normal strength (amplitudes fall off with wave number)
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const dx = h[y * S + ((x + 1) % S)]! - h[y * S + ((x + S - 1) % S)]!;
      const dy = h[((y + 1) % S) * S + x]! - h[((y + S - 1) % S) * S + x]!;
      let nx = -dx * k;
      let ny = -dy * k;
      let nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l;
      ny /= l;
      nz /= l;
      const i = (y * S + x) * 4;
      out[i] = Math.round((nx * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[i + 3] = 255;
    }
  return out;
}

let rippleCache: Uint8Array | null = null;

// ------------------------------------------------------------------------------------------------ shaders

/** Wave table: (dir x, dir z, wave number k, amplitude m). Wavelengths 20, 12, 8 and 6 m: the water grid has
 *  a vertex every 2.5 m, so the shortest wave still has 2.4 vertices per period. Total height <= 12 cm. */
const WAVES = [
  [0.87, 0.5, 0.31, 0.05],
  [-0.5, 0.87, 0.52, 0.035],
  [0.2, -0.98, 0.79, 0.022],
  [-0.95, -0.31, 1.05, 0.014],
] as const;
const f3 = (n: number): string => n.toFixed(3);

const GLSL_WAVES = `
vec3 wWave1(vec4 w, vec2 p, float t) {
  float ph = dot(w.xy, p) * w.z - sqrt(9.81 * w.z) * 0.55 * t;
  return vec3(w.w * sin(ph), w.w * w.z * cos(ph) * w.xy);
}
// (height, dh/dx, dh/dz)
vec3 wWaves(vec2 p, float t) {
  return ${WAVES.map((w) => `wWave1(vec4(${w.map(f3).join(",")}), p, t)`).join(" + ")};
}
`;
const WGSL_WAVES = `
fn wWave1(w: vec4f, p: vec2f, t: f32) -> vec3f {
  let ph = dot(w.xy, p) * w.z - sqrt(9.81 * w.z) * 0.55 * t;
  return vec3f(w.w * sin(ph), w.w * w.z * cos(ph) * w.xy);
}
fn wWaves(p: vec2f, t: f32) -> vec3f {
  return ${WAVES.map((w) => `wWave1(vec4f(${w.map(f3).join(",")}), p, t)`).join(" + ")};
}
`;

const GLSL_NOISE = `
float wHash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float wNoise(vec2 p){ vec2 i=floor(p); vec2 f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(wHash(i),wHash(i+vec2(1.0,0.0)),f.x),mix(wHash(i+vec2(0.0,1.0)),wHash(i+vec2(1.0,1.0)),f.x),f.y); }
float wFbm(vec2 p){ return 0.5*wNoise(p)+0.25*wNoise(p*2.03+17.1)+0.125*wNoise(p*4.1+3.7); }
`;
const WGSL_NOISE = `
fn wHash(p0: vec2f) -> f32 { var p = fract(p0*vec2f(123.34,456.21)); p = p + dot(p,p+45.32); return fract(p.x*p.y); }
fn wNoise(p: vec2f) -> f32 { let i = floor(p); var f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(wHash(i),wHash(i+vec2f(1.0,0.0)),f.x),mix(wHash(i+vec2f(0.0,1.0)),wHash(i+vec2f(1.0,1.0)),f.x),f.y); }
fn wFbm(p: vec2f) -> f32 { return 0.5*wNoise(p)+0.25*wNoise(p*2.03+17.1)+0.125*wNoise(p*4.1+3.7); }
`;

// wParams: x = time (s), y = mirror distortion, z = foam depth band (m), w = fine normal strength
// wScreen: x,y = render size (px); wViewZ: the view matrix z row (view-space z = dot(xyz, posW) + w). GLSL uses it
// instead of Babylon's `view`: without uniform buffers (Babylon turns them off by user agent, e.g. on macOS WebKit) the
// PBR fragment shader declares `view` only with PREPASS, so presets without SSAO failed to compile the water.
// wDeep: rgb = deep colour (linear), w = absorption per metre; wShallow: rgb = shallow tint
const GLSL_MAIN = `
#ifdef WATER_PLUGIN
vec3 wMirrorC = vec3(0.0);
float wMirrorW = 0.0;
{
  vec2 wp = vPositionW.xz;
  float wt = wParams.x;
  vec3 wh = wWaves(wp, wt);
  vec3 wToP = vPositionW - vEyePosition.xyz;
  float wDist = max(length(wToP), 0.001);
  vec3 wVr = wToP / wDist;
  float wDetail = 1.0 - smoothstep(60.0, 240.0, wDist);
  vec2 wq = vec2(wp.x * 0.8 - wp.y * 0.6, wp.x * 0.6 + wp.y * 0.8);
  vec2 wn1 = texture2D(wNormTex, wp / 13.0 + wt * vec2(0.021, 0.012)).xy * 2.0 - 1.0;
  vec2 wn2 = texture2D(wNormTex, wq / 4.3 + vec2(0.37, 0.11) + wt * vec2(-0.034, 0.047)).xy * 2.0 - 1.0;
  vec2 wnxz = -wh.yz + (wn1 * 0.5 + wn2 * 0.32) * wDetail * wParams.w;
  normalW = normalize(vec3(wnxz.x, 1.0, wnxz.y));
  float wNdV = clamp(dot(normalW, -wVr), 0.0, 1.0);
  float wFres = 0.02 + 0.98 * pow(1.0 - wNdV, 5.0);

  float wRay = 400.0;
  float wVert = 400.0;
  #ifdef WATER_DEPTH
  ivec2 wDims = textureSize(wDepthTex, 0);
  float wZb = texelFetch(wDepthTex, ivec2(gl_FragCoord.xy / wScreen.xy * vec2(wDims)), 0).r;
  float wZw = dot(wViewZ.xyz, vPositionW) + wViewZ.w;
  if (wZb > 0.0) {
    wRay = max(wZb - wZw, 0.0) * wDist / max(wZw, 0.1);
    wVert = wRay * abs(wVr.y);
  }
  #endif
  float wK = 1.0 - exp(-wRay * wDeep.w);
  vec3 wBody = mix(wShallow.rgb, wDeep.rgb, smoothstep(0.0, 1.0, wK));
  float wA = mix(0.1, 0.97, wK);
  // soft edge where the water meets the ground, and foam in the last few cm / dm
  float wEdge = smoothstep(0.0, 0.14, wVert);
  float wBand = 1.0 - smoothstep(0.0, wParams.z, wVert);
  float wF1 = wFbm(wp * 1.4 + vec2(wt * 0.11, -wt * 0.07));
  float wF2 = wNoise(wp * 5.0 - vec2(wt * 0.35, wt * 0.2));
  float wPulse = 0.5 + 0.5 * sin(wt * 1.4 + wVert * 8.0 + wF1 * 7.0);
  float wFoam = wBand * smoothstep(0.34, 0.7, wF1 + 0.3 * wF2 + 0.22 * wPulse + wBand * 0.4);
  wFoam = clamp(wFoam + (1.0 - smoothstep(0.0, 0.05, wVert)) * 0.7 * smoothstep(0.2, 0.5, wF1 + 0.3 * wF2), 0.0, 1.0);
  surfaceAlbedo = mix(wBody, vec3(0.85, 0.88, 0.9), wFoam);
  wA = mix(wA * wEdge, 0.92, wFoam);
  alpha = clamp(wA + wFres * (1.0 - wA), 0.0, 1.0);
  #ifdef WATER_MIRROR
  vec2 wUv = gl_FragCoord.xy / wScreen.xy + wnxz * wParams.y * wDetail / max(1.0, wDist * 0.03);
  wMirrorC = texture2D(wMirrorTex, clamp(wUv, vec2(0.002), vec2(0.998))).rgb;
  wMirrorW = wFres * (1.0 - wFoam);
  #endif
}
#endif
`;
const GLSL_END = `
#ifdef WATER_MIRROR
finalColor = vec4(mix(finalColor.rgb, wMirrorC, clamp(wMirrorW / max(finalColor.a, 0.02), 0.0, 1.0)), finalColor.a);
#endif
`;

const WGSL_MAIN = `
#ifdef WATER_PLUGIN
var wMirrorC: vec3f = vec3f(0.0);
var wMirrorW: f32 = 0.0;
{
  let wp = fragmentInputs.vPositionW.xz;
  let wt = uniforms.wParams.x;
  let wh = wWaves(wp, wt);
  let wToP = fragmentInputs.vPositionW - scene.vEyePosition.xyz;
  let wDist = max(length(wToP), 0.001);
  let wVr = wToP / wDist;
  let wDetail = 1.0 - smoothstep(60.0, 240.0, wDist);
  let wq = vec2f(wp.x * 0.8 - wp.y * 0.6, wp.x * 0.6 + wp.y * 0.8);
  let wn1 = textureSample(wNormTex, wNormTexSampler, wp / 13.0 + wt * vec2f(0.021, 0.012)).xy * 2.0 - 1.0;
  let wn2 = textureSample(wNormTex, wNormTexSampler, wq / 4.3 + vec2f(0.37, 0.11) + wt * vec2f(-0.034, 0.047)).xy * 2.0 - 1.0;
  let wnxz = -wh.yz + (wn1 * 0.5 + wn2 * 0.32) * wDetail * uniforms.wParams.w;
  normalW = normalize(vec3f(wnxz.x, 1.0, wnxz.y));
  let wNdV = clamp(dot(normalW, -wVr), 0.0, 1.0);
  let wFres = 0.02 + 0.98 * pow(1.0 - wNdV, 5.0);

  var wRay = 400.0;
  var wVert = 400.0;
  #ifdef WATER_DEPTH
  let wDims = vec2f(textureDimensions(wDepthTex, 0));
  let wZb = textureLoad(wDepthTex, vec2i(fragmentInputs.position.xy / uniforms.wScreen.xy * wDims), 0).r;
  let wZw = (scene.view * vec4f(fragmentInputs.vPositionW, 1.0)).z;
  if (wZb > 0.0) {
    wRay = max(wZb - wZw, 0.0) * wDist / max(wZw, 0.1);
    wVert = wRay * abs(wVr.y);
  }
  #endif
  let wK = 1.0 - exp(-wRay * uniforms.wDeep.w);
  let wBody = mix(uniforms.wShallow.rgb, uniforms.wDeep.rgb, smoothstep(0.0, 1.0, wK));
  var wA = mix(0.1, 0.97, wK);
  let wEdge = smoothstep(0.0, 0.14, wVert);
  let wBand = 1.0 - smoothstep(0.0, uniforms.wParams.z, wVert);
  let wF1 = wFbm(wp * 1.4 + vec2f(wt * 0.11, -wt * 0.07));
  let wF2 = wNoise(wp * 5.0 - vec2f(wt * 0.35, wt * 0.2));
  let wPulse = 0.5 + 0.5 * sin(wt * 1.4 + wVert * 8.0 + wF1 * 7.0);
  var wFoam = wBand * smoothstep(0.34, 0.7, wF1 + 0.3 * wF2 + 0.22 * wPulse + wBand * 0.4);
  wFoam = clamp(wFoam + (1.0 - smoothstep(0.0, 0.05, wVert)) * 0.7 * smoothstep(0.2, 0.5, wF1 + 0.3 * wF2), 0.0, 1.0);
  surfaceAlbedo = mix(wBody, vec3f(0.85, 0.88, 0.9), wFoam);
  wA = mix(wA * wEdge, 0.92, wFoam);
  alpha = clamp(wA + wFres * (1.0 - wA), 0.0, 1.0);
  #ifdef WATER_MIRROR
  let wUv = fragmentInputs.position.xy / uniforms.wScreen.xy + wnxz * uniforms.wParams.y * wDetail / max(1.0, wDist * 0.03);
  wMirrorC = textureSampleLevel(wMirrorTex, wMirrorTexSampler, clamp(wUv, vec2f(0.002), vec2f(0.998)), 0.0).rgb;
  wMirrorW = wFres * (1.0 - wFoam);
  #endif
}
#endif
`;
const WGSL_END = `
#ifdef WATER_MIRROR
finalColor = vec4f(mix(finalColor.rgb, wMirrorC, clamp(wMirrorW / max(finalColor.a, 0.02), 0.0, 1.0)), finalColor.a);
#endif
`;

const GLSL_VERT = `
#ifdef WATER_PLUGIN
positionUpdated.y += wWaves(positionUpdated.xz, wParams.x).x;
#endif
`;
const WGSL_VERT = `
#ifdef WATER_PLUGIN
positionUpdated.y = positionUpdated.y + wWaves(positionUpdated.xz, uniforms.wParams.x).x;
#endif
`;

// ------------------------------------------------------------------------------------------------ plugin

interface WaterPluginInputs {
  normal: BaseTexture;
  mirror: RenderTargetTexture | null;
  depth: DepthRenderer | null;
}

class WaterPlugin extends MaterialPluginBase {
  /** Seconds, advanced by Water each frame. */
  time = 0;
  private screenW = 1;
  private screenH = 1;

  constructor(
    material: Material,
    private readonly inputs: WaterPluginInputs,
    private readonly scene: Scene,
  ) {
    super(material, "WaterShading", 220, { WATER_PLUGIN: false, WATER_MIRROR: false, WATER_DEPTH: false });
    this.registerForExtraEvents = true; // hasRenderTargetTextures / fillRenderTargetTextures (the mirror)
    this._enable(true);
  }

  override getClassName(): string {
    return "WaterPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    const d = defines as unknown as Record<string, unknown>;
    d.WATER_PLUGIN = true;
    d.WATER_MIRROR = this.inputs.mirror !== null;
    d.WATER_DEPTH = this.inputs.depth !== null;
  }

  private textures(): BaseTexture[] {
    const out: BaseTexture[] = [this.inputs.normal];
    if (this.inputs.mirror) out.push(this.inputs.mirror);
    const dm = this.inputs.depth?.getDepthMap();
    if (dm) out.push(dm);
    return out;
  }

  override isReadyForSubMesh(): boolean {
    return this.inputs.normal.isReady();
  }

  override hasTexture(texture: BaseTexture): boolean {
    return this.textures().includes(texture);
  }

  override getActiveTextures(activeTextures: BaseTexture[]): void {
    activeTextures.push(...this.textures());
  }

  // The scene renders the render targets of the materials of the ACTIVE meshes: the mirror (and nothing at all
  // when the lake is out of view) is rendered through this hook.
  override hasRenderTargetTextures(): boolean {
    return this.inputs.mirror !== null;
  }

  override fillRenderTargetTextures(renderTargets: SmartArray<RenderTargetTexture>): void {
    if (this.inputs.mirror) renderTargets.push(this.inputs.mirror);
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("wNormTex");
    if (this.inputs.mirror) samplers.push("wMirrorTex");
    if (this.inputs.depth) samplers.push("wDepthTex");
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; vertex: string; fragment: string } {
    const decl =
      "#ifdef WATER_PLUGIN\nuniform vec4 wParams;\nuniform vec4 wScreen;\nuniform vec4 wDeep;\nuniform vec4 wShallow;\nuniform vec4 wViewZ;\n#endif";
    return {
      ubo: [
        { name: "wParams", size: 4, type: "vec4" },
        { name: "wScreen", size: 4, type: "vec4" },
        { name: "wDeep", size: 4, type: "vec4" },
        { name: "wShallow", size: 4, type: "vec4" },
        { name: "wViewZ", size: 4, type: "vec4" },
      ],
      vertex: decl,
      fragment: decl,
    };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    const engine = this.scene.getEngine();
    this.screenW = engine.getRenderWidth();
    this.screenH = engine.getRenderHeight();
    uniformBuffer.updateFloat4("wParams", this.time, 0.06, 0.22, this.inputs.mirror ? 1 : 0.5);
    uniformBuffer.updateFloat4("wScreen", this.screenW, this.screenH, 0, 0);
    uniformBuffer.updateFloat4("wDeep", DEEP[0], DEEP[1], DEEP[2], ABSORPTION);
    uniformBuffer.updateFloat4("wShallow", SHALLOW[0], SHALLOW[1], SHALLOW[2], 0);
    const vm = this.scene.getViewMatrix().m; // z row of the current pass's view (Babylon matrices: z = x*m2 + y*m6 + z*m10 + m14)
    uniformBuffer.updateFloat4("wViewZ", vm[2], vm[6], vm[10], vm[14]);
    uniformBuffer.setTexture("wNormTex", this.inputs.normal);
    if (this.inputs.mirror) uniformBuffer.setTexture("wMirrorTex", this.inputs.mirror);
    const dm = this.inputs.depth?.getDepthMap();
    if (dm) uniformBuffer.setTexture("wDepthTex", dm);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    if (shaderType === "vertex") {
      return {
        CUSTOM_VERTEX_DEFINITIONS: `#ifdef WATER_PLUGIN\n${wgsl ? WGSL_WAVES : GLSL_WAVES}\n#endif`,
        CUSTOM_VERTEX_UPDATE_POSITION: wgsl ? WGSL_VERT : GLSL_VERT,
      };
    }
    if (shaderType !== "fragment") return null;
    const samplers = wgsl
      ? `var wNormTexSampler: sampler;\nvar wNormTex: texture_2d<f32>;\n#ifdef WATER_MIRROR\nvar wMirrorTexSampler: sampler;\nvar wMirrorTex: texture_2d<f32>;\n#endif\n#ifdef WATER_DEPTH\nvar wDepthTex: texture_2d<f32>;\n#endif`
      : `uniform sampler2D wNormTex;\n#ifdef WATER_MIRROR\nuniform sampler2D wMirrorTex;\n#endif\n#ifdef WATER_DEPTH\nuniform sampler2D wDepthTex;\n#endif`;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef WATER_PLUGIN\n${samplers}\n${wgsl ? WGSL_WAVES : GLSL_WAVES}\n${wgsl ? WGSL_NOISE : GLSL_NOISE}\n#endif`,
      CUSTOM_FRAGMENT_UPDATE_ALPHA: wgsl ? WGSL_MAIN : GLSL_MAIN,
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: `#ifdef WATER_PLUGIN\n${wgsl ? WGSL_END : GLSL_END}\n#endif`,
    };
  }
}

/** Linear-space colours: dark blue-green body, a muddy green tint for the shallows. */
const DEEP: readonly [number, number, number] = [0.006, 0.045, 0.058];
const SHALLOW: readonly [number, number, number] = [0.05, 0.09, 0.07];
/** Absorption per metre of water along the view ray (e^-k t): ~90% opaque after 7 m. */
const ABSORPTION = 0.32;

// ------------------------------------------------------------------------------------------------ setup

export interface Water {
  dispose(): void;
}

/** How far from the lake (m) scenery still goes into the planar reflection. */
const REFLECT_RANGE = 260;
/** Scenery kinds that are too small / too many to be worth reflecting. */
const SKIP_REFLECT = /grass|tuft|flower|fern|pebble/i;

/** Builds the water material for `waterMeshes` (Terrain's water mesh) and assigns it. `reflectable` are the
 *  track meshes (terrain, road, bridges, ...) that belong in the mirror. Throws are caught by the caller. */
export function createWater(
  scene: Scene,
  waterMeshes: readonly AbstractMesh[],
  reflectable: readonly AbstractMesh[],
  terrainMeshes: readonly AbstractMesh[],
  waterLevel: number,
  graphics: GraphicsConfig,
  camera: Camera | null,
): Water {
  const engine = scene.getEngine();
  const anisotropy = graphics.preset === "low" ? 4 : 8;
  const disposers: (() => void)[] = [];

  rippleCache ??= buildRipplePixels();
  const normal = RawTexture.CreateRGBATexture(rippleCache, 256, 256, scene, true, true, Texture.TRILINEAR_SAMPLINGMODE);
  normal.wrapU = Texture.WRAP_ADDRESSMODE;
  normal.wrapV = Texture.WRAP_ADDRESSMODE;
  normal.anisotropicFilteringLevel = anisotropy;
  disposers.push(() => normal.dispose());

  // ---- scene depth for the thickness-based colour (shared with Atmosphere: same call signature)
  let depth: DepthRenderer | null = null;
  if (camera) {
    try {
      depth = scene.enableDepthRenderer(camera, false, false, undefined, true);
      const map = depth.getDepthMap();
      if (!map.renderListPredicate) map.renderListPredicate = (m) => !m.infiniteDistance;
    } catch (e) {
      console.warn("[Water] depth renderer unavailable; flat water colour", e);
      depth = null;
    }
  }

  // ---- planar reflection (waterQuality high)
  let mirror: MirrorTexture | null = null;
  if (graphics.waterQuality === "high") {
    try {
      const type = engine.getCaps().textureHalfFloatRender
        ? Constants.TEXTURETYPE_HALF_FLOAT
        : Constants.TEXTURETYPE_UNSIGNED_BYTE;
      const ratio = WATER_REFLECTION_RATIO[graphics.preset];
      mirror = new MirrorTexture("waterMirror", { ratio }, scene, false, type, Texture.BILINEAR_SAMPLINGMODE, true);
      mirror.mirrorPlane = new Plane(0, -1, 0, waterLevel);
      mirror.renderParticles = false;
      mirror.renderSprites = false;
      mirror.noPrePassRenderer = true;
      mirror.refreshRate = 1;
      disposers.push(setupMirrorList(scene, mirror, waterMeshes, reflectable, terrainMeshes, waterLevel));
      const m = mirror;
      disposers.push(() => m.dispose());
    } catch (e) {
      console.warn("[Water] planar reflection unavailable; IBL reflection only", e);
      mirror?.dispose();
      mirror = null;
    }
  }

  // ---- material
  const mat = new PBRMaterial("waterMat", scene);
  mat.albedoColor = new Color3(0.01, 0.045, 0.06);
  mat.metallic = 0;
  mat.roughness = 0.03;
  mat.alpha = 1;
  mat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  mat.backFaceCulling = false;
  mat.environmentIntensity = mirror ? 0.5 : 1.2;
  const plugin = new WaterPlugin(mat, { normal, mirror, depth }, scene);
  for (const mesh of waterMeshes) {
    mesh.material = mat;
    mesh.receiveShadows = false;
  }
  disposers.push(() => {
    for (const mesh of waterMeshes) if (mesh.material === mat) mesh.material = null;
    mat.dispose(false, false);
  });

  const obs: Observer<Scene> = scene.onBeforeRenderObservable.add(() => {
    plugin.time += engine.getDeltaTime() * 0.001;
  })!;
  disposers.push(() => scene.onBeforeRenderObservable.remove(obs));

  return {
    dispose(): void {
      for (const d of disposers.reverse()) d();
      disposers.length = 0;
    },
  };
}

/** The mirror renders only: the sky, the track visuals, cars and the scenery chunks near the lake (no grass or
 *  other small stuff). Decided per mesh through a cache that is dropped every second, so meshes created later
 *  (cars, scenery chunks) are picked up without a per-frame scan. */
function setupMirrorList(
  scene: Scene,
  mirror: MirrorTexture,
  waterMeshes: readonly AbstractMesh[],
  reflectable: readonly AbstractMesh[],
  terrainMeshes: readonly AbstractMesh[],
  waterLevel: number,
): () => void {
  // The mirror pass cannot use a clip plane: it adds a varying to every material, and PBR + CSM / the car paint
  // are at WebGPU's 16 inter-stage limit (the whole frame goes black). So the mirror pass runs without clipping,
  // and the ground below the water is removed geometrically: a copy of the terrain without the triangles that
  // lie fully under the water, and the rest raised to the water level. It shares the terrain material, is only
  // visible during the mirror pass, and replaces the real terrain in the mirror list.
  const proxies = terrainMeshes
    .map((t) => buildMirrorTerrain(scene, t, waterLevel))
    .filter((m): m is Mesh => m !== null);
  const fixed = new Set<AbstractMesh>(reflectable);
  const proxySet = new Set<AbstractMesh>(proxies);
  const before = mirror.onBeforeRenderObservable.add(() => {
    scene.clipPlane = null; // runs after MirrorTexture's own observer, which restores the saved plane afterwards
    for (const p of proxies) p.isVisible = true;
  });
  const after = mirror.onAfterRenderObservable.add(() => {
    for (const p of proxies) p.isVisible = false;
  });
  const water = new Set<AbstractMesh>(waterMeshes);
  // lake rectangle (xz) from the water mesh bounds
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const w of waterMeshes) {
    const b = w.getBoundingInfo().boundingBox;
    minX = Math.min(minX, b.minimumWorld.x);
    maxX = Math.max(maxX, b.maximumWorld.x);
    minZ = Math.min(minZ, b.minimumWorld.z);
    maxZ = Math.max(maxZ, b.maximumWorld.z);
  }
  const isCarPart = (m: AbstractMesh): boolean => {
    let p = m.parent;
    for (let i = 0; i < 5 && p; i++, p = p.parent) if (p.name.endsWith("_model")) return true;
    return false;
  };
  const decide = (m: AbstractMesh): boolean => {
    if (proxySet.has(m)) return true; // invisible except during the mirror pass
    if (water.has(m) || !m.isEnabled() || !m.isVisible) return false;
    if (m.infiniteDistance || fixed.has(m)) return true;
    if (isCarPart(m)) return true;
    if (((m as Mesh).thinInstanceCount ?? 0) > 0 && !SKIP_REFLECT.test(m.name)) {
      const bs = m.getBoundingInfo().boundingSphere;
      const c = bs.centerWorld;
      const dx = Math.max(minX - c.x, 0, c.x - maxX);
      const dz = Math.max(minZ - c.z, 0, c.z - maxZ);
      return Math.hypot(dx, dz) - bs.radiusWorld < REFLECT_RANGE;
    }
    return false;
  };
  const cache = new Map<number, boolean>();
  mirror.renderListPredicate = (m): boolean => {
    let v = cache.get(m.uniqueId);
    if (v === undefined) {
      v = decide(m);
      cache.set(m.uniqueId, v);
    }
    return v;
  };
  let frames = 0;
  const obs = scene.onBeforeRenderObservable.add(() => {
    if (++frames % 60 === 0) cache.clear();
  });
  return () => {
    scene.onBeforeRenderObservable.remove(obs);
    mirror.onBeforeRenderObservable.remove(before);
    mirror.onAfterRenderObservable.remove(after);
    for (const p of proxies) p.dispose();
    cache.clear();
  };
}

/** Copy of the terrain mesh for the mirror pass: triangles fully below `level` dropped, the others clamped up to it. */
function buildMirrorTerrain(scene: Scene, terrain: AbstractMesh, level: number): Mesh | null {
  const src = terrain as Mesh;
  const pos = src.getVerticesData(VertexBuffer.PositionKind);
  const nor = src.getVerticesData(VertexBuffer.NormalKind);
  const uv = src.getVerticesData(VertexBuffer.UVKind);
  const idx = src.getIndices();
  if (!pos || !nor || !idx || typeof src.getVerticesData !== "function") return null;
  const mat = src.getWorldMatrix();
  if (!mat.isIdentity()) return null; // the terrain mesh is built in world space
  const keep: number[] = [];
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i]!;
    const b = idx[i + 1]!;
    const c = idx[i + 2]!;
    if (pos[a * 3 + 1]! < level && pos[b * 3 + 1]! < level && pos[c * 3 + 1]! < level) continue;
    keep.push(a, b, c);
  }
  if (keep.length === 0) return null;
  const positions = Float32Array.from(pos);
  for (let i = 1; i < positions.length; i += 3) if (positions[i]! < level) positions[i] = level;
  const proxy = new Mesh("waterMirrorTerrain", scene);
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = nor;
  if (uv) vd.uvs = uv;
  vd.indices = keep;
  vd.applyToMesh(proxy);
  proxy.material = src.material;
  proxy.receiveShadows = true;
  proxy.isPickable = false;
  proxy.isVisible = false;
  return proxy;
}
