// FoliageWindPlugin: PBR material plugin (GLSL + WGSL) for trees, bushes, grass, ferns and scrub.
//  - wind (vertex stage): bends the world position by (height above the instance base)^2, so trunks and tuft roots
//    stay put and tips move most; a travelling gust field (world xz + time) modulates the sway.
//    It runs after vPositionW is written, so lighting and the fade use the displaced position.
//    The shadow depth pass uses Babylon's own depth shader, not this code: shadows stay static
//    (ShadowDepthWrapper would re-run the whole PBR fragment shader per caster; a few centimetres of
//    sway are below the shadow-map texel size at the shadow distances we use).
//  - fade (fragment): dithered discard between `fadeStart` and `fadeEnd` metres from the camera, so
//    distant grass thins out instead of popping when its chunk switches off.
//  - jitter (fragment): brightness / hue variation from smooth world-xz noise, replacing per-instance
//    colour buffers (patches of lighter and darker trees, no extra attribute or varying).
// Everything is derived from existing varyings and two vec4 uniforms (WebGPU's 16 inter-stage limit).
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";

/** Shared per-scene wind clock: advance `time` once per frame (Scenery does it). */
export class FoliageWindState {
  /** Seconds. */
  time = 0;
}

export interface FoliageOptions {
  /** Sway: `strength` metres of displacement per (metre of height above the base)^2, `speed` oscillation rate (rad/s). */
  wind?: { strength: number; speed: number };
  /** Dithered fade-out between these camera distances, metres. */
  fade?: { start: number; end: number };
  /** Colour variation amplitude (0.25 = about +-12% brightness). */
  jitter?: number;
}

const GLSL_VERTEX = `
#ifdef FOLIAGE_WIND
{
  float fgH = max(worldPos.y - finalWorld[3].y, 0.0);
  vec2 fgP = worldPos.xz;
  float fgT = fWind.x;
  float fgGust = 0.5 + 0.5 * sin(dot(fgP, vec2(0.035, 0.027)) - fgT * 0.55) * sin(fgP.x * 0.021 - fgP.y * 0.033 + fgT * 0.31);
  float fgPh = dot(fgP, vec2(0.21, 0.17));
  float fgOsc = 0.65 * sin(fgT * fWind.z + fgPh) + 0.35 * sin(fgT * fWind.z * 2.3 + fgPh * 1.7 + 1.3);
  float fgAmp = fgH * fgH * fWind.y * (0.3 + 1.2 * fgGust);
  worldPos.x += fgAmp * (0.8 + 0.5 * fgOsc);
  worldPos.z += fgAmp * (0.45 + 0.4 * fgOsc) + fgAmp * 0.3 * sin(fgT * fWind.z * 1.7 + fgPh * 0.6);
  vPositionW = worldPos.xyz;
}
#endif
`;

const WGSL_VERTEX = `
#ifdef FOLIAGE_WIND
{
  let fgH = max(worldPos.y - finalWorld[3].y, 0.0);
  let fgP = worldPos.xz;
  let fgT = uniforms.fWind.x;
  let fgGust = 0.5 + 0.5 * sin(dot(fgP, vec2f(0.035, 0.027)) - fgT * 0.55) * sin(fgP.x * 0.021 - fgP.y * 0.033 + fgT * 0.31);
  let fgPh = dot(fgP, vec2f(0.21, 0.17));
  let fgOsc = 0.65 * sin(fgT * uniforms.fWind.z + fgPh) + 0.35 * sin(fgT * uniforms.fWind.z * 2.3 + fgPh * 1.7 + 1.3);
  let fgAmp = fgH * fgH * uniforms.fWind.y * (0.3 + 1.2 * fgGust);
  worldPos.x = worldPos.x + fgAmp * (0.8 + 0.5 * fgOsc);
  worldPos.z = worldPos.z + fgAmp * (0.45 + 0.4 * fgOsc) + fgAmp * 0.3 * sin(fgT * uniforms.fWind.z * 1.7 + fgPh * 0.6);
  vertexOutputs.vPositionW = worldPos.xyz;
}
#endif
`;

const GLSL_DEFS = `
#ifdef FOLIAGE_JITTER
float fgHash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float fgNoise(vec2 p){ vec2 i=floor(p); vec2 f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(fgHash(i),fgHash(i+vec2(1.0,0.0)),f.x),mix(fgHash(i+vec2(0.0,1.0)),fgHash(i+vec2(1.0,1.0)),f.x),f.y); }
#endif
`;
const WGSL_DEFS = `
#ifdef FOLIAGE_JITTER
fn fgHash(p0: vec2f) -> f32 { var p = fract(p0*vec2f(123.34,456.21)); p = p + dot(p,p+45.32); return fract(p.x*p.y); }
fn fgNoise(p: vec2f) -> f32 { let i = floor(p); var f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(fgHash(i),fgHash(i+vec2f(1.0,0.0)),f.x),mix(fgHash(i+vec2f(0.0,1.0)),fgHash(i+vec2f(1.0,1.0)),f.x),f.y); }
#endif
`;

const GLSL_FADE = `
#ifdef FOLIAGE_FADE
{
  float fgD = length(vPositionW - vEyePosition.xyz);
  float fgF = 1.0 - smoothstep(fFade.x, fFade.y, fgD);
  float fgN = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (fgN >= fgF) { discard; }
}
#endif
`;
const WGSL_FADE = `
#ifdef FOLIAGE_FADE
{
  let fgD = length(fragmentInputs.vPositionW - scene.vEyePosition.xyz);
  let fgF = 1.0 - smoothstep(uniforms.fFade.x, uniforms.fFade.y, fgD);
  let fgN = fract(52.9829189 * fract(dot(fragmentInputs.position.xy, vec2f(0.06711056, 0.00583715))));
  if (fgN >= fgF) { discard; }
}
#endif
`;

const GLSL_JITTER = `
#ifdef FOLIAGE_JITTER
{
  vec2 fgJ = vPositionW.xz;
  float fgA = fgNoise(fgJ * 0.23) * 0.6 + fgNoise(fgJ * 0.071 + 9.0) * 0.4;
  float fgB = fgNoise(fgJ * 0.12 + 31.0);
  float fgAmpJ = fFade.z;
  surfaceAlbedo *= (1.0 + (fgA - 0.5) * fgAmpJ) * vec3(1.0 + (fgB - 0.5) * fgAmpJ * 0.8, 1.0, 1.0 - (fgB - 0.5) * fgAmpJ * 0.8);
}
#endif
`;
const WGSL_JITTER = `
#ifdef FOLIAGE_JITTER
{
  let fgJ = fragmentInputs.vPositionW.xz;
  let fgA = fgNoise(fgJ * 0.23) * 0.6 + fgNoise(fgJ * 0.071 + 9.0) * 0.4;
  let fgB = fgNoise(fgJ * 0.12 + 31.0);
  let fgAmpJ = uniforms.fFade.z;
  surfaceAlbedo = surfaceAlbedo * (1.0 + (fgA - 0.5) * fgAmpJ) * vec3f(1.0 + (fgB - 0.5) * fgAmpJ * 0.8, 1.0, 1.0 - (fgB - 0.5) * fgAmpJ * 0.8);
}
#endif
`;

export class FoliageWindPlugin extends MaterialPluginBase {
  constructor(
    material: Material,
    private readonly state: FoliageWindState,
    private readonly options: FoliageOptions,
  ) {
    super(material, "FoliageWind", 220, { FOLIAGE_WIND: false, FOLIAGE_FADE: false, FOLIAGE_JITTER: false });
    this._enable(true);
  }

  override getClassName(): string {
    return "FoliageWindPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    const d = defines as unknown as Record<string, unknown>;
    d.FOLIAGE_WIND = this.options.wind !== undefined;
    d.FOLIAGE_FADE = this.options.fade !== undefined;
    d.FOLIAGE_JITTER = (this.options.jitter ?? 0) > 0;
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; vertex: string; fragment: string } {
    return {
      ubo: [
        { name: "fWind", size: 4, type: "vec4" },
        { name: "fFade", size: 4, type: "vec4" },
      ],
      vertex: "#ifdef FOLIAGE_WIND\nuniform vec4 fWind;\n#endif",
      fragment: "#if defined(FOLIAGE_FADE) || defined(FOLIAGE_JITTER)\nuniform vec4 fFade;\n#endif",
    };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    const { wind, fade, jitter } = this.options;
    uniformBuffer.updateFloat4("fWind", this.state.time, wind?.strength ?? 0, wind?.speed ?? 1, 0);
    uniformBuffer.updateFloat4("fFade", fade?.start ?? 0, fade?.end ?? 1, jitter ?? 0, 0);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    if (shaderType === "vertex") return { CUSTOM_VERTEX_UPDATE_WORLDPOS: wgsl ? WGSL_VERTEX : GLSL_VERTEX };
    if (shaderType !== "fragment") return null;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFS : GLSL_DEFS,
      CUSTOM_FRAGMENT_MAIN_BEGIN: wgsl ? WGSL_FADE : GLSL_FADE,
      CUSTOM_FRAGMENT_UPDATE_ALPHA: wgsl ? WGSL_JITTER : GLSL_JITTER,
    };
  }
}
