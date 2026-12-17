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
// The depth map (view-space z, 0 = nothing) is a small pass of Water's own: the water reads it DURING the main pass, so the
// main pass's own depth (effects/sceneDepth.ts) comes too late. It draws only what can lie under a water surface: meshes
// that reach below the water level where the map is wet (the bed, quay walls, piers, a sinking car), and it is skipped
// while no water is in view. Reading it by texel needs no sampler.
//
// The planar mirror is the expensive part (CPU: one draw per scenery chunk mesh). It is limited to what a lake
// can show: a WetMap (coarse cells over the real water vertices, not the 1500 m bbox of the water mesh) decides
// which scenery goes in (far impostors within 200 m of water, near LODs only within 40-60 m), the mirror is only
// rendered while a wet cell is inside the camera frustum, and every 2nd frame below the ultra preset.
import { Constants } from "@babylonjs/core/Engines/constants";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { MirrorTexture } from "@babylonjs/core/Materials/Textures/mirrorTexture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Frustum } from "@babylonjs/core/Maths/math.frustum";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Plane } from "@babylonjs/core/Maths/math.plane";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { DepthRenderer } from "@babylonjs/core/Rendering/depthRenderer";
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
import type { GraphicsConfig, GraphicsPreset } from "../app/GraphicsConfig";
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
  /** View-space depth of what lies under the water (null: flat colour). */
  depth: RenderTargetTexture | null;
  /** Whether the mirror should be rendered this frame (the lake is in view). Null: always. */
  mirrorWanted: (() => boolean) | null;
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
    const dm = this.inputs.depth;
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
    // runs once per frame during the active-mesh pass (current frustum); not listed = not rendered this frame
    if (this.inputs.mirror && (!this.inputs.mirrorWanted || this.inputs.mirrorWanted()))
      renderTargets.push(this.inputs.mirror);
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
    const dm = this.inputs.depth;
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

/** Reflection ranges (m) from the nearest wet cell. Far impostors (`<kind>_far_*`, enabled only where the chunk is
 *  far from the camera) carry the treeline; near LODs only matter right at the shore. */
const REFLECT_FAR_RANGE = 200;
const REFLECT_NEAR_TREE_RANGE = 60;
const REFLECT_NEAR_SMALL_RANGE = 40;
/** Mirror terrain proxy: triangles farther than this from any wet cell are dropped. */
export const REFLECT_TERRAIN_RANGE = 600;
/** Scenery kinds that are too small / too many to be worth reflecting. */
const SKIP_REFLECT = /^(grass|tuft|flower|fern|scrub|pebble)/i;
const TREE_KIND = /^(conifer|broadleaf|birch|deadTree|cactus)/;
/** The mirror is skipped when no wet cell is within this distance (x graphics.drawDistance) of the camera. */
const MIRROR_MAX_DISTANCE = 450;
/** Track visuals (road pieces, lines, kerbs) are drawn into the mirror out to MIRROR_MAX_DISTANCE plus this (m, x drawDistance)
 *  from the camera: beyond it they are a few pixels in the reflection (and a long lap has hundreds of pieces). */
const MIRROR_FIXED_EXTRA = 250;
/** Bushes, rocks and boulders are drawn into the mirror within this distance of the camera (m); trees twice MIRROR_MAX_DISTANCE. */
const MIRROR_SMALL_RANGE = 250;
/** Mirror refresh: every Nth frame (cost halves; the texture is half-res and rippled anyway). */
const MIRROR_REFRESH: Record<GraphicsPreset, number> = { low: 2, medium: 2, high: 2, ultra: 1 };
const WET_CELL = 32;

// ------------------------------------------------------------------------------------------------ wet extent

interface WetBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** The real water area: a coarse grid (WET_CELL m) of the cells that hold water mesh vertices (Terrain builds the
 *  water mesh over the wet terrain cells only, canal channels included, in world xz). Pure, built once. */
export class WetMap {
  /** Wet cells merged into x runs (one rectangle per run), for the frustum test. */
  readonly boxes: WetBox[] = [];
  /** The same runs as integer cell indices (row iz, columns ix0..ix1), for the near-cell mask. */
  private readonly runs: { iz: number; ix0: number; ix1: number }[] = [];
  private readonly keys = new Set<number>();
  private static key(ix: number, iz: number): number {
    return (ix + 4096) * 8192 + (iz + 4096);
  }

  /** `xz`: flat x,z pairs of water vertices. */
  constructor(
    xz: ArrayLike<number>,
    readonly cell = WET_CELL,
  ) {
    const cells: [number, number][] = [];
    for (let i = 0; i + 1 < xz.length; i += 2) {
      const ix = Math.floor(xz[i]! / cell);
      const iz = Math.floor(xz[i + 1]! / cell);
      const k = WetMap.key(ix, iz);
      if (!this.keys.has(k)) {
        this.keys.add(k);
        cells.push([ix, iz]);
      }
    }
    cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    let run: WetBox | null = null;
    let runEnd = 0;
    let runZ = 0;
    for (const [ix, iz] of cells) {
      if (run && iz === runZ && ix === runEnd + 1) {
        run.maxX = (ix + 1) * cell;
        runEnd = ix;
        this.runs[this.runs.length - 1]!.ix1 = ix;
        continue;
      }
      run = { minX: ix * cell, maxX: (ix + 1) * cell, minZ: iz * cell, maxZ: (iz + 1) * cell };
      runEnd = ix;
      runZ = iz;
      this.boxes.push(run);
      this.runs.push({ iz, ix0: ix, ix1: ix });
    }
  }

  get empty(): boolean {
    return this.keys.size === 0;
  }

  /** True when a wet cell lies within `r` metres (xz) of the point. */
  within(x: number, z: number, r: number): boolean {
    const c = this.cell;
    const x0 = Math.floor((x - r) / c);
    const x1 = Math.floor((x + r) / c);
    const z0 = Math.floor((z - r) / c);
    const z1 = Math.floor((z + r) / c);
    const r2 = r * r;
    for (let iz = z0; iz <= z1; iz++) {
      const dz = Math.max(iz * c - z, 0, z - (iz + 1) * c);
      for (let ix = x0; ix <= x1; ix++) {
        if (!this.keys.has(WetMap.key(ix, iz))) continue;
        const dx = Math.max(ix * c - x, 0, x - (ix + 1) * c);
        if (dx * dx + dz * dz <= r2) return true;
      }
    }
    return false;
  }

  /**
   * `nearMask(r)`: the cells whose centre has a wet cell within `r` (the answer of `within(centre, r)`, computed once for
   * all cells by dilating every wet run row by row, instead of scanning ~(2r/cell)^2 cells per query). Exact for a
   * power-of-two cell size (the distances are then exact in floats), which WET_CELL is.
   */
  nearMask(r: number): NearMask {
    const c = this.cell;
    const r2 = r * r;
    const R = Math.ceil(r / c) + 1;
    // reach[k + R]: how many cells either side a wet cell k rows away still has a centre within r (-1: none), by the
    // same dx / dz expressions as `within`, for a centre cell at (0, 0)
    const reach: number[] = [];
    for (let k = -R; k <= R; k++) {
      const dz = Math.max(k * c - 0.5 * c, 0, 0.5 * c - (k + 1) * c);
      let m = -1;
      for (let d = 0; d <= R; d++) {
        const dx = Math.max(d * c - 0.5 * c, 0, 0.5 * c - (d + 1) * c);
        if (dx * dx + dz * dz <= r2) m = d;
        else break;
      }
      reach.push(m);
    }
    if (this.runs.length === 0) return new NearMask(0, 0, 0, 0, new Uint8Array(0));
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const u of this.runs) {
      minX = Math.min(minX, u.ix0);
      maxX = Math.max(maxX, u.ix1);
      minZ = Math.min(minZ, u.iz);
      maxZ = Math.max(maxZ, u.iz);
    }
    const x0 = minX - R;
    const z0 = minZ - R;
    const w = maxX - minX + 1 + 2 * R;
    const h = maxZ - minZ + 1 + 2 * R;
    const bits = new Uint8Array(w * h);
    for (const u of this.runs) {
      for (let k = -R; k <= R; k++) {
        const m = reach[k + R]!;
        if (m < 0) continue;
        // the centre cell row is the wet row minus k (the wet cell is k rows from the centre: jz - iz = k)
        const row = u.iz - k - z0;
        bits.fill(1, row * w + (u.ix0 - m - x0), row * w + (u.ix1 + m - x0) + 1);
      }
    }
    return new NearMask(x0, z0, w, h, bits);
  }

  /** Whether any wet cell is inside the frustum planes and within `maxDist` (xz) of (cx, cz). */
  inView(planes: readonly Plane[], cx: number, cz: number, maxDist: number, level: number): boolean {
    const m2 = maxDist * maxDist;
    const y0 = level - 0.5;
    const y1 = level + 0.5;
    for (const b of this.boxes) {
      const dx = Math.max(b.minX - cx, 0, cx - b.maxX);
      const dz = Math.max(b.minZ - cz, 0, cz - b.maxZ);
      if (dx * dx + dz * dz > m2) continue;
      let inside = true;
      for (const pl of planes) {
        const n = pl.normal;
        const px = n.x >= 0 ? b.maxX : b.minX;
        const py = n.y >= 0 ? y1 : y0;
        const pz = n.z >= 0 ? b.maxZ : b.minZ;
        if (n.x * px + n.y * py + n.z * pz + pl.d < 0) {
          inside = false;
          break;
        }
      }
      if (inside) return true;
    }
    return false;
  }
}

/** Which grid cells have a wet cell within a range (`WetMap.nearMask`); cell indices, false outside the grid. */
export class NearMask {
  constructor(
    private readonly x0: number,
    private readonly z0: number,
    private readonly w: number,
    private readonly h: number,
    private readonly bits: Uint8Array,
  ) {}

  cell(ix: number, iz: number): boolean {
    const u = ix - this.x0;
    const v = iz - this.z0;
    return u >= 0 && v >= 0 && u < this.w && v < this.h && this.bits[v * this.w + u] === 1;
  }

  /** Whether any cell in the index rectangle (inclusive) is near: a tile clear of the water is skipped at once. */
  anyIn(ix0: number, iz0: number, ix1: number, iz1: number): boolean {
    const u0 = Math.max(ix0 - this.x0, 0);
    const u1 = Math.min(ix1 - this.x0, this.w - 1);
    const v0 = Math.max(iz0 - this.z0, 0);
    const v1 = Math.min(iz1 - this.z0, this.h - 1);
    for (let v = v0; v <= v1; v++) for (let u = u0; u <= u1; u++) if (this.bits[v * this.w + u] === 1) return true;
    return false;
  }
}

function waterVertexXZ(waterMeshes: readonly AbstractMesh[]): number[] {
  const out: number[] = [];
  for (const w of waterMeshes) {
    const pos = (w as Mesh).getVerticesData?.(VertexBuffer.PositionKind);
    if (!pos) continue;
    const ox = w.position.x;
    const oz = w.position.z;
    for (let i = 0; i + 2 < pos.length; i += 3) out.push(pos[i]! + ox, pos[i + 2]! + oz);
  }
  return out;
}

/** Waves and foam look this far (m) above the water level for the ground. */
const DEPTH_ABOVE = 0.6;
/** Meshes wider than this (m, half diagonal in xz) are not tested against the wet cells: terrain, long quays. */
const DEPTH_WIDE = 80;

/**
 * Pure: can a mesh lie behind a water surface? `minY` is its lowest point, (x, z) and `r` its extent in plan. Everything that
 * stays above the water level, or stands where the map is dry, never shows through water.
 */
export function underWater(wet: WetMap, level: number, minY: number, x: number, z: number, r: number): boolean {
  return minY < level + DEPTH_ABOVE && (r > DEPTH_WIDE || wet.within(x, z, r));
}

/** Scenes whose water depth pass draws everything in view, water or not: the shader warm-up (RaceSession.warmUp). */
const depthWarm = new WeakSet<Scene>();
export function setWaterDepthWarm(scene: Scene, on: boolean): void {
  if (on) depthWarm.add(scene);
  else depthWarm.delete(scene);
}

interface WaterDepth {
  readonly map: RenderTargetTexture;
  /** Once per frame before the camera's render targets: skips the pass while no water is in view. */
  update(): void;
  dispose(): void;
}

/** The water's own depth pass (see the file header). Null where it cannot be built: flat water colour. */
function createWaterDepth(scene: Scene, camera: Camera, wet: WetMap, level: number): WaterDepth | null {
  let depth: DepthRenderer;
  const key = `water_${camera.uniqueId}`;
  try {
    depth = new DepthRenderer(
      scene,
      Constants.TEXTURETYPE_HALF_FLOAT,
      camera,
      false,
      Texture.NEAREST_SAMPLINGMODE,
      true,
      "waterDepth",
    );
  } catch (e) {
    console.warn("[Water] depth renderer unavailable; flat water colour", e);
    return null;
  }
  depth.useOnlyInActiveCamera = false;
  ((scene as unknown as { _depthRenderer?: Record<string, DepthRenderer> })._depthRenderer ??= {})[key] = depth;
  const map = depth.getDepthMap();
  const out: AbstractMesh[] = [];
  map.getCustomRenderList = (_layer, list, length) => {
    if (!list || depthWarm.has(scene)) return null;
    out.length = 0;
    for (let i = 0; i < length; i++) {
      const m = list[i] as AbstractMesh;
      const box = m.getBoundingInfo().boundingBox;
      if (box.minimumWorld.y >= level + DEPTH_ABOVE) continue; // most of the scene: no call
      if (m.material?.needAlphaTesting()) continue; // leaves
      const ex = box.extendSizeWorld;
      const c = box.centerWorld;
      if (underWater(wet, level, box.minimumWorld.y, c.x, c.z, Math.hypot(ex.x, ex.z))) out.push(m);
    }
    return out;
  };
  const planes = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
  const viewProj = new Matrix();
  return {
    map,
    update(): void {
      camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), viewProj);
      Frustum.GetPlanesToRef(viewProj, planes);
      const p = camera.globalPosition;
      depth.enabled = depthWarm.has(scene) || wet.inView(planes, p.x, p.z, Infinity, level);
    },
    dispose: () => depth.dispose(), // also leaves scene._depthRenderer
  };
}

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
  /** Under a frozen lake's ice (seen only through holes): no mirror, a near-black body, little sky reflection. */
  underIce = false,
  /** No planar reflection (TerrainSpec.waterMirror false): a murky, rain-pocked river that mirrors nothing (saves a scene pass and its warm-up). */
  noMirror = false,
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

  // ---- wet extent (the real water area, not the water mesh bounds)
  const wet = new WetMap(waterVertexXZ(waterMeshes));

  // ---- depth for the thickness-based colour
  // Under ice: none. The depth pass draws the ice sheet / lane without their hole cut-outs, so through a hole the
  // water would read zero thickness and turn into shoreline foam (white). Without depth it is deep and opaque.
  const depth = camera && !underIce ? createWaterDepth(scene, camera, wet, waterLevel) : null;
  if (depth && camera) {
    const obs = scene.onBeforeCameraRenderObservable.add((cam) => {
      if (cam === camera) depth.update();
    });
    disposers.push(() => {
      scene.onBeforeCameraRenderObservable.remove(obs);
      depth.dispose();
    });
  }

  // ---- planar reflection (waterQuality high)
  let mirror: MirrorTexture | null = null;
  let mirrorWanted: (() => boolean) | null = null;
  if (graphics.waterQuality === "high" && !underIce && !noMirror) {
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
      mirror.refreshRate = MIRROR_REFRESH[graphics.preset];
      const warm: { list: AbstractMesh[] | null } = { list: null };
      const fixedRange = (MIRROR_MAX_DISTANCE + MIRROR_FIXED_EXTRA) * graphics.drawDistance;
      disposers.push(
        setupMirrorList(scene, mirror, waterMeshes, reflectable, terrainMeshes, waterLevel, wet, warm, fixedRange),
      );
      // visibility gate: evaluated once per frame (the material hook can run per submesh); a fresh frame
      // after the lake was out of view restarts the refresh counter so the texture is never stale
      const m = mirror;
      const maxDist = MIRROR_MAX_DISTANCE * graphics.drawDistance;
      let frame = -1;
      let wanted = true;
      let wasWanted = true;
      mirrorWanted = (): boolean => {
        if (warm.list) return true; // warm-up: drawn whether the lake is in view or not
        const f = scene.getFrameId();
        if (f === frame) return wanted;
        frame = f;
        const cam = scene.activeCamera;
        const planes = scene.frustumPlanes;
        wanted = !cam || !planes || wet.inView(planes, cam.globalPosition.x, cam.globalPosition.z, maxDist, waterLevel);
        if (wanted && !wasWanted) m.resetRefreshCounter();
        wasWanted = wanted;
        return wanted;
      };
      disposers.push(() => m.dispose());
    } catch (e) {
      console.warn("[Water] planar reflection unavailable; IBL reflection only", e);
      mirror?.dispose();
      mirror = null;
      mirrorWanted = null;
    }
  }

  // ---- material
  const mat = new PBRMaterial("waterMat", scene);
  mat.albedoColor = underIce ? new Color3(0.004, 0.018, 0.026) : new Color3(0.01, 0.045, 0.06);
  mat.metallic = 0;
  mat.roughness = 0.03;
  mat.alpha = 1;
  mat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  mat.backFaceCulling = false;
  mat.environmentIntensity = underIce ? 0.35 : mirror ? 0.5 : 1.2;
  const plugin = new WaterPlugin(mat, { normal, mirror, depth: depth?.map ?? null, mirrorWanted }, scene);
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

/** Shader warm-up of the planar mirror (RaceSession.warmUp): its pass has its own variants (MIRRORED) for every
 *  material it draws, and drawing the whole list in the first render compiled them all in one task (Pinewood: 15
 *  compiles, ~0.3 s). begin() .. next(n) .. end() draws one mesh per variant, n per render, mirror forced on. */
export interface MirrorWarm {
  begin(): void;
  /** The next n meshes become the mirror's list (false when used up). */
  next(n: number): boolean;
  end(): void;
}
const mirrorWarms = new WeakMap<Scene, MirrorWarm>();
/** The scene's water mirror warm-up, if it has a mirror. */
export function waterMirrorWarm(scene: Scene): MirrorWarm | null {
  return mirrorWarms.get(scene) ?? null;
}

/** The mirror renders only: the sky, the track visuals, cars and the scenery chunks near the lake (no grass or
 *  other small stuff). The render list is maintained incrementally (see below), not rebuilt per render. */
function setupMirrorList(
  scene: Scene,
  mirror: MirrorTexture,
  waterMeshes: readonly AbstractMesh[],
  reflectable: readonly AbstractMesh[],
  terrainMeshes: readonly AbstractMesh[],
  waterLevel: number,
  wet: WetMap,
  warm: { list: AbstractMesh[] | null },
  fixedRange: number,
): () => void {
  // The mirror pass cannot use a clip plane: it adds a varying to every material, and PBR + CSM / the car paint
  // are at WebGPU's 16 inter-stage limit (the whole frame goes black). So the mirror pass runs without clipping,
  // and the ground below the water is removed geometrically: a copy of the terrain without the triangles that
  // lie fully under the water, and the rest raised to the water level. It shares the terrain material, is only
  // visible during the mirror pass, and replaces the real terrain in the mirror list.
  const proxySource = new Map<AbstractMesh, AbstractMesh>();
  const proxies: Mesh[] = [];
  // one mask for every terrain mesh (a tiled map has tiles x LOD levels of them over the same wet cells)
  const nearMask = wet.nearMask(REFLECT_TERRAIN_RANGE);
  for (const t of terrainMeshes) {
    const p = buildMirrorTerrain(scene, t, waterLevel, wet, nearMask);
    if (!p) continue;
    proxies.push(p);
    proxySource.set(p, t);
  }
  // A tiled terrain's LOD levels are separate meshes (linked with addLODLevel), each with its own proxy: the pass draws
  // only the proxy of the level the main view picked for that tile (else every level of every tile overlapped)
  const lodRoot = new Map<AbstractMesh, Mesh>();
  for (const t of terrainMeshes) {
    const levels = (t as Mesh).getLODLevels?.() ?? [];
    if (levels.length === 0) continue;
    lodRoot.set(t, t as Mesh);
    for (const lv of levels) if (lv.mesh) lodRoot.set(lv.mesh, t as Mesh);
  }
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
  const isCarPart = (m: AbstractMesh): boolean => {
    let p = m.parent;
    for (let i = 0; i < 5 && p; i++, p = p.parent) if (p.name.endsWith("_model")) return true;
    return false;
  };
  // Incremental render list (docs/PLAN-v9-performance.md WP3.5): the mirror pass gets a maintained array (getCustomRenderList), not a
  // predicate over every scene mesh at each render. A mesh is decided when it is added to the scene, and every mesh is
  // decided again round-robin over about 2 s (cars get their model parent late, far impostor meshes change their
  // instance count). Enabled / visible stay live: the render pass itself skips disabled meshes.
  const list: AbstractMesh[] = [];
  const listIndex = new Map<AbstractMesh, number>();
  const known: AbstractMesh[] = [];
  const knownIndex = new Map<AbstractMesh, number>();
  const nameFlags = new WeakMap<AbstractMesh, number>(); // bit 0: skip reflect, 1: far, 2: tree kind (name never changes)
  const setMember = (m: AbstractMesh, want: boolean): void => {
    const at = listIndex.get(m);
    if (want) {
      if (at === undefined) {
        listIndex.set(m, list.length);
        list.push(m);
      }
    } else if (at !== undefined) {
      const last = list.pop()!;
      if (last !== m) {
        list[at] = last;
        listIndex.set(last, at);
      }
      listIndex.delete(m);
    }
  };
  const decide = (m: AbstractMesh): boolean => {
    if (proxySet.has(m)) return true; // invisible except during the mirror pass
    if (water.has(m)) return false;
    if (m.infiniteDistance || fixed.has(m)) return true;
    if (isCarPart(m)) return true;
    if (((m as Mesh).thinInstanceCount ?? 0) > 0) {
      let f = nameFlags.get(m);
      if (f === undefined) {
        f = (SKIP_REFLECT.test(m.name) ? 1 : 0) | (/_far/.test(m.name) ? 2 : 0) | (TREE_KIND.test(m.name) ? 4 : 0);
        nameFlags.set(m, f);
      }
      if (f & 1 || wet.empty) return false;
      const bs = m.getBoundingInfo().boundingSphere;
      const c = bs.centerWorld;
      const range = f & 2 ? REFLECT_FAR_RANGE : f & 4 ? REFLECT_NEAR_TREE_RANGE : REFLECT_NEAR_SMALL_RANGE;
      return wet.within(c.x, c.z, range + bs.radiusWorld);
    }
    return false;
  };
  const track = (m: AbstractMesh): void => {
    if (knownIndex.has(m) || water.has(m)) return;
    knownIndex.set(m, known.length);
    known.push(m);
    setMember(m, decide(m));
  };
  const untrack = (m: AbstractMesh): void => {
    setMember(m, false);
    const at = knownIndex.get(m);
    if (at === undefined) return;
    const last = known.pop()!;
    if (last !== m) {
      known[at] = last;
      knownIndex.set(last, at);
    }
    knownIndex.delete(m);
  };
  for (const m of scene.meshes) track(m);
  for (const p of proxies) track(p);
  // `renderList` itself is an observed array: Babylon marks every scene mesh light-dirty (all materials re-prepare) when it goes
  // empty -> non-empty. So it is set once to a fixed one-element array and never touched; the maintained plain `list` is
  // handed to the pass through getCustomRenderList (and there is no renderListPredicate, which empties and refills it per render).
  const sentinel = waterMeshes[0] ?? scene.meshes[0];
  if (sentinel) mirror.renderList = [sentinel];
  // per render: terrain proxies of the selected LOD only, and the track visuals (road pieces, lines, kerbs: one per
  // ~250 m piece on a long lap) only near the camera; the sky, cars and the wet-range scenery as decided above
  const view: AbstractMesh[] = [];
  const selected = new Map<Mesh, AbstractMesh | null>();
  let viewFrame = -1;
  mirror.getCustomRenderList = (): AbstractMesh[] => {
    if (warm.list) return warm.list;
    const f = scene.getFrameId();
    if (f === viewFrame) return view;
    viewFrame = f;
    view.length = 0;
    selected.clear();
    const cam = scene.activeCamera;
    if (!cam) {
      for (const m of list) view.push(m);
      return view;
    }
    const cx = cam.globalPosition.x;
    const cz = cam.globalPosition.z;
    for (const m of list) {
      const src = proxySource.get(m);
      if (src) {
        const root = lodRoot.get(src);
        if (root) {
          let pick = selected.get(root);
          if (pick === undefined) {
            pick = root.getLOD(cam);
            selected.set(root, pick);
          }
          if (pick !== src) continue;
        }
      } else if (fixed.has(m)) {
        const bs = m.getBoundingInfo().boundingSphere;
        const c = bs.centerWorld;
        if (Math.hypot(c.x - cx, c.z - cz) - bs.radiusWorld > fixedRange) continue;
      } else if (((m as Mesh).thinInstanceCount ?? 0) > 0) {
        // scenery chunks: the far small ones (bushes, rocks) are a few texels of a rippling reflection
        const bs = m.getBoundingInfo().boundingSphere;
        const c = bs.centerWorld;
        const range = (nameFlags.get(m) ?? 0) & 6 ? MIRROR_MAX_DISTANCE * 2 : MIRROR_SMALL_RANGE;
        if (Math.hypot(c.x - cx, c.z - cz) - bs.radiusWorld > range) continue;
      }
      view.push(m);
    }
    return view;
  };
  // warm-up: one mesh per shader variant of the current list, the nearest to the camera (a far chunk has no LOD there)
  let warmAll: AbstractMesh[] = [];
  let warmAt = 0;
  let warmRefresh = 1;
  let warmCustom = false;
  const warmEnabled: AbstractMesh[] = [];
  const unwarm = (): void => {
    for (const m of warmEnabled) if (!m.isDisposed()) m.setEnabled(false);
    warmEnabled.length = 0;
  };
  mirrorWarms.set(scene, {
    begin: () => {
      if (warm.list) return;
      const best = new Map<string, { m: AbstractMesh; d: number }>();
      const cam = scene.activeCamera?.globalPosition;
      for (const m of list) {
        const mat = m.material;
        if (!mat || m.isDisposed()) continue;
        const kinds = m instanceof Mesh ? m.getVerticesDataKinds().join(",") : "";
        const key = `${mat.uniqueId}:${m.hasThinInstances ? 1 : 0}:${m.hasInstances ? 1 : 0}:${m.useVertexColors ? 1 : 0}${m.hasVertexAlpha ? 1 : 0}:${m.lightSources.length}:${kinds}`;
        const c = m.getBoundingInfo().boundingSphere.centerWorld;
        const d = m.infiniteDistance || !cam ? 0 : Math.hypot(c.x - cam.x, c.z - cam.z);
        const prev = best.get(key);
        if (!prev || d < prev.d) best.set(key, { m, d });
      }
      warmAll = [...best.values()].map((b) => b.m);
      warmAt = 0;
      warm.list = [];
      warmRefresh = mirror.refreshRate;
      mirror.refreshRate = 1;
      // the scene renders a material's targets only for active meshes: the lake may be out of view at the grid
      if (!scene.customRenderTargets.includes(mirror)) {
        scene.customRenderTargets.push(mirror);
        warmCustom = true;
      }
    },
    next: (n: number): boolean => {
      const wl = warm.list;
      if (!wl || warmAt >= warmAll.length) return false;
      unwarm();
      let k = 0;
      for (; k < n && warmAt < warmAll.length; k++) {
        const m = warmAll[warmAt++]!;
        wl[k] = m;
        if (!m.isEnabled()) {
          m.setEnabled(true);
          warmEnabled.push(m);
        }
      }
      wl.length = k;
      return true;
    },
    end: () => {
      if (!warm.list) return;
      unwarm();
      warm.list = null;
      warmAll = [];
      mirror.refreshRate = warmRefresh;
      mirror.resetRefreshCounter();
      if (warmCustom) {
        const i = scene.customRenderTargets.indexOf(mirror);
        if (i >= 0) scene.customRenderTargets.splice(i, 1);
        warmCustom = false;
      }
    },
  });
  const added = scene.onNewMeshAddedObservable.add(track);
  const removed = scene.onMeshRemovedObservable.add(untrack);
  let cursor = 0;
  const obs = scene.onBeforeRenderObservable.add(() => {
    const n = known.length;
    if (n === 0) return;
    const budget = Math.min(n, Math.max(16, Math.ceil(n / 120)));
    for (let i = 0; i < budget; i++) {
      if (cursor >= known.length) cursor = 0;
      const m = known[cursor++]!;
      setMember(m, decide(m));
    }
  });
  return () => {
    mirrorWarms.get(scene)?.end();
    mirrorWarms.delete(scene);
    scene.onBeforeRenderObservable.remove(obs);
    scene.onNewMeshAddedObservable.remove(added);
    scene.onMeshRemovedObservable.remove(removed);
    mirror.onBeforeRenderObservable.remove(before);
    mirror.onAfterRenderObservable.remove(after);
    mirror.getCustomRenderList = null;
    for (const p of proxies) p.dispose();
    list.length = 0;
    listIndex.clear();
    known.length = 0;
    knownIndex.clear();
  };
}

/**
 * The mirror proxy's triangles: those not fully below `level` whose centroid cell has a wet cell within
 * REFLECT_TERRAIN_RANGE (`near` = WetMap.nearMask(REFLECT_TERRAIN_RANGE), cells of `cell` m).
 */
export function mirrorKeepIndices(
  pos: ArrayLike<number>,
  idx: ArrayLike<number>,
  level: number,
  near: NearMask,
  cell: number,
): number[] {
  const keep: number[] = [];
  if (idx.length > 0) {
    // a mesh whose cells are all out of range (most tiles of a long map) is dropped without a triangle walk
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i]!;
      const z = pos[i + 2]!;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    if (!near.anyIn(Math.floor(x0 / cell), Math.floor(z0 / cell), Math.floor(x1 / cell), Math.floor(z1 / cell)))
      return keep;
  }
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i]!;
    const b = idx[i + 1]!;
    const c = idx[i + 2]!;
    if (pos[a * 3 + 1]! < level && pos[b * 3 + 1]! < level && pos[c * 3 + 1]! < level) continue;
    const cx = (pos[a * 3]! + pos[b * 3]! + pos[c * 3]!) / 3;
    const cz = (pos[a * 3 + 2]! + pos[b * 3 + 2]! + pos[c * 3 + 2]!) / 3;
    if (!near.cell(Math.floor(cx / cell), Math.floor(cz / cell))) continue;
    keep.push(a, b, c);
  }
  return keep;
}

/** Copy of the terrain mesh for the mirror pass: triangles fully below `level` dropped, the others clamped up to it. */
function buildMirrorTerrain(
  scene: Scene,
  terrain: AbstractMesh,
  level: number,
  wet: WetMap,
  near: NearMask,
): Mesh | null {
  const src = terrain as Mesh;
  const pos = src.getVerticesData(VertexBuffer.PositionKind);
  const nor = src.getVerticesData(VertexBuffer.NormalKind);
  const uv = src.getVerticesData(VertexBuffer.UVKind);
  const idx = src.getIndices();
  if (!pos || !nor || !idx || typeof src.getVerticesData !== "function") return null;
  const mat = src.getWorldMatrix();
  if (!mat.isIdentity()) return null; // the terrain mesh is built in world space
  // drop triangles far from any water
  const keep = mirrorKeepIndices(pos, idx, level, near, wet.cell);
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
