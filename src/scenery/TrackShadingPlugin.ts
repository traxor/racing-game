// TrackShadingPlugin: PBR material plugin (GLSL + WGSL, so it works on WebGL2 and WebGPU) for the
// track's ground surfaces. It works in WORLD space (xz planar projection) so it does not depend on
// the mesh UVs, and hooks into PBR at CUSTOM_FRAGMENT_UPDATE_ALPHA (after the albedo and the final
// normal exist, before reflectivity / lighting) to overwrite surfaceAlbedo and normalW.
//  - mode "terrain": blends two PBR layers (A = flat ground, B = rock) by slope and a noise mask,
//    each layer sampled at two scales to hide tiling, B also projected on the sides on steep faces,
//    multiplied by a low-frequency brightness variation. Samplers: tA_d/n/a, tB_d/n/a (diffuse,
//    normal GL, arm) -> 6 textures.
//  - mode "variation": only a macro brightness / dirt variation (road, barriers, bridges).
//  - mode "road": asphalt in world space plus chevron hatching over width tapers (setTaperMarks, src/track/taperMarks.ts):
//    the marks come in as a uniform vec4 array and the fragment works out its road-relative position from
//    vPositionW, so the markings add no varyings (WebGPU allows only 16 and PBR + CSM + SSAO sit near that).
//  - mode "lit": no surface code, only the night lamp light (lines and paint share the road's lamp pools).
// Night (WP6b, only when `attachNight` was called, i.e. a night map): TRACK_LAMPS adds the baked street-lamp light map
// (src/track/lampLightMap.ts, held by NightLightHub) as irradiance: finalEmissive += surfaceAlbedo * lamp * level, read
// from vPositionW.xz (no varyings; one sampler tLamp, two vec4 uniforms trackLampA = map frame, trackLampB = level,
// lamp gain, wet strength). TRACK_WET (road, and the city surface): darker, glossier asphalt with mirror-like puddles
// (a noise mask kept in tPud) so SSR / the car probe / IBL show the lamps and neon. Day materials never get either define,
// the sampler or the uniforms.
// Tunnel (WP4, only when `attachTunnel` was called: a day map with tunnels): TRACK_TUNNEL samples the same texture slot
// (tLamp, trackLampA = map frame) with the tunnel light map (src/track/tunnelLightMap.ts): the IBL (irradiance + radiance)
// and the ambient are scaled by the sky visibility (R; terrain mode uses B, the outdoor shade, because the cap and the
// rock portals are seen from outside), the hemispheric fill is emulated here (trackFillA / trackFillB; dressTrack excludes
// the track meshes from the scene's fill light) so it can be scaled the same way without touching the headlights, and the
// ceiling lamps (G) add irradiance. Night materials and plain day materials never get the define, sampler or uniforms.
// Roughness and metalness stay the material's constants (ARM's red channel gives AO, folded into albedo).
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { MAX_TAPER_MARKS, packTaperMarks } from "../track/taperMarks";
import { LAMP_MAP_RANGE } from "../track/lampLightMap";
import { TUNNEL_LAMP_COLOR } from "../track/tunnelLightMap";
import { MAX_ICE_SEGMENTS, packIceLane } from "../track/iceLane";
import { TUNING } from "../config/tuning";
import type { IceLaneSegment } from "../track/iceLane";
import {
  GLSL_HOLES,
  GLSL_ICE_LANE,
  GLSL_SHEET,
  HOLES_SLOTS,
  ICE_DEFS_GLSL,
  ICE_DEFS_WGSL,
  ICE_ROUGHNESS,
  ICE_SAVE_GLSL,
  ICE_SAVE_WGSL,
  WGSL_HOLES,
  WGSL_ICE_LANE,
  WGSL_SHEET,
} from "./IceLookShaders";
import { boundIceHoleUniforms } from "./IceHoleData";
import type { NightLightHub } from "./NightLightMap";
import type { TaperMark } from "../track/taperMarks";

export type TerrainSurfaceId = 0 | 1 | 2 | 3 | 4; // forest, canyon, grassland, city (paving slabs + worn concrete), alpine (snow + cliff rock)
export interface TerrainLayerTextures {
  diffuse: BaseTexture;
  normal: BaseTexture;
  arm: BaseTexture;
}

const GLSL_NOISE = `
float tHash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float tNoise(vec2 p){ vec2 i=floor(p); vec2 f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(tHash(i),tHash(i+vec2(1.0,0.0)),f.x),mix(tHash(i+vec2(0.0,1.0)),tHash(i+vec2(1.0,1.0)),f.x),f.y); }
float tFbm(vec2 p){ return 0.5*tNoise(p)+0.25*tNoise(p*2.03+17.1)+0.125*tNoise(p*4.1+3.7)+0.0625*tNoise(p*8.3); }
`;
const WGSL_NOISE = `
fn tHash(p0: vec2f) -> f32 { var p = fract(p0*vec2f(123.34,456.21)); p = p + dot(p,p+45.32); return fract(p.x*p.y); }
fn tNoise(p: vec2f) -> f32 { let i = floor(p); var f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(tHash(i),tHash(i+vec2f(1.0,0.0)),f.x),mix(tHash(i+vec2f(0.0,1.0)),tHash(i+vec2f(1.0,1.0)),f.x),f.y); }
fn tFbm(p: vec2f) -> f32 { return 0.5*tNoise(p)+0.25*tNoise(p*2.03+17.1)+0.125*tNoise(p*4.1+3.7)+0.0625*tNoise(p*8.3); }
`;

// per-surface constants: TILE_A, TILE_B (metres per texture repeat), SLOPE_LO/HI (normal.y range where rock takes over),
// PATCH_T (noise threshold for rock/dirt patches), TINT_B (rgb multiplier on layer B)
const CONSTS = (lang: "glsl" | "wgsl"): string => {
  const f = (n: number): string => n.toFixed(3);
  const sets = [
    { tileA: 11, tileB: 9, lo: 0.74, hi: 0.9, patch: 0.56, tint: [1.0, 1.0, 1.0] }, // forest
    { tileA: 10, tileB: 13, lo: 0.7, hi: 0.9, patch: 0.5, tint: [1.0, 0.95, 0.9] }, // canyon
    { tileA: 9, tileB: 6.5, lo: 0.78, hi: 0.92, patch: 0.62, tint: [0.85, 0.8, 0.7] }, // grassland
    { tileA: 3.2, tileB: 7.5, lo: 0.78, hi: 0.92, patch: 0.55, tint: [0.9, 0.9, 0.9] }, // city: paving slabs / worn concrete
    { tileA: 7, tileB: 14, lo: 0.6, hi: 0.8, patch: 0.74, tint: [0.82, 0.84, 0.88] }, // alpine: powdery snow, rock only on steep slopes
  ];
  const decl = (name: string, v: string, type: string): string =>
    lang === "glsl" ? `const ${type} ${name} = ${v};` : `const ${name}: ${type === "float" ? "f32" : "vec3f"} = ${v};`;
  const vec3 = (t: number[]): string =>
    lang === "glsl" ? `vec3(${f(t[0]!)},${f(t[1]!)},${f(t[2]!)})` : `vec3f(${f(t[0]!)},${f(t[1]!)},${f(t[2]!)})`;
  return sets
    .map(
      (s, i) =>
        `#if TERRAIN_SURFACE == ${i}\n${decl("TILE_A", f(s.tileA), "float")}\n${decl("TILE_B", f(s.tileB), "float")}\n${decl("SLOPE_LO", f(s.lo), "float")}\n${decl("SLOPE_HI", f(s.hi), "float")}\n${decl("PATCH_T", f(s.patch), "float")}\n${decl("TINT_B", vec3(s.tint), "vec3")}\n#endif`,
    )
    .join("\n");
};

const GLSL_TERRAIN = `
{
  vec2 wp = vPositionW.xz;
  float nY = clamp(normalW.y, 0.0, 1.0);
  float slopeW = 1.0 - smoothstep(SLOPE_LO, SLOPE_HI, nY);
  float sideW = 1.0 - smoothstep(0.45, 0.72, nY);
  float patchNoise = tFbm(wp*0.017 + 7.3);
  float macroN = tFbm(wp*0.0105 + 31.7);
  float w = clamp(slopeW + (patchNoise - PATCH_T)*4.0, 0.0, 1.0);
  vec2 uvA = wp / TILE_A;
  vec2 uvA2 = vec2(wp.x*0.8 - wp.y*0.6, wp.x*0.6 + wp.y*0.8) / (TILE_A*3.7);
  vec2 uvB = wp / TILE_B;
  vec2 uvB2 = vec2(wp.x*0.8 - wp.y*0.6, wp.x*0.6 + wp.y*0.8) / (TILE_B*3.3);
  vec3 cA = pow(mix(texture2D(tA_d, uvA).rgb, texture2D(tA_d, uvA2).rgb, 0.4), vec3(2.2));
  vec3 cBt = mix(texture2D(tB_d, uvB).rgb, texture2D(tB_d, uvB2).rgb, 0.4);
  vec3 cBs = mix(texture2D(tB_d, vec2(wp.x, vPositionW.y)/TILE_B).rgb, texture2D(tB_d, vec2(wp.y, vPositionW.y)/TILE_B).rgb, clamp(abs(normalW.z)/(abs(normalW.x)+abs(normalW.z)+0.001), 0.0, 1.0));
  vec3 cB = pow(mix(cBt, cBs, sideW), vec3(2.2)) * TINT_B;
  float aoA = mix(1.0, texture2D(tA_a, uvA).r, 0.85);
  float aoB = mix(1.0, texture2D(tB_a, uvB).r, 0.85);
  vec3 alb = mix(cA*aoA, cB*aoB, w) * (0.78 + 0.44*macroN);
  vec2 nA = texture2D(tA_n, uvA).xy*2.0-1.0;
  vec2 nB = texture2D(tB_n, uvB).xy*2.0-1.0;
  vec2 nxz = mix(nA*0.9, nB*1.1*(1.0-sideW*0.7), w);
  surfaceAlbedo = alb;
  normalW = normalize(normalW + vec3(nxz.x, 0.0, nxz.y));
}
`;

const WGSL_TERRAIN = `
{
  let wp = input.vPositionW.xz;
  let nY = clamp(normalW.y, 0.0, 1.0);
  let slopeW = 1.0 - smoothstep(SLOPE_LO, SLOPE_HI, nY);
  let sideW = 1.0 - smoothstep(0.45, 0.72, nY);
  let patchNoise = tFbm(wp*0.017 + 7.3);
  let macroN = tFbm(wp*0.0105 + 31.7);
  let w = clamp(slopeW + (patchNoise - PATCH_T)*4.0, 0.0, 1.0);
  let uvA = wp / TILE_A;
  let uvA2 = vec2f(wp.x*0.8 - wp.y*0.6, wp.x*0.6 + wp.y*0.8) / (TILE_A*3.7);
  let uvB = wp / TILE_B;
  let uvB2 = vec2f(wp.x*0.8 - wp.y*0.6, wp.x*0.6 + wp.y*0.8) / (TILE_B*3.3);
  let cA = pow(mix(textureSample(tA_d, tA_dSampler, uvA).rgb, textureSample(tA_d, tA_dSampler, uvA2).rgb, 0.4), vec3f(2.2));
  let cBt = mix(textureSample(tB_d, tB_dSampler, uvB).rgb, textureSample(tB_d, tB_dSampler, uvB2).rgb, 0.4);
  let cBs = mix(textureSample(tB_d, tB_dSampler, vec2f(wp.x, input.vPositionW.y)/TILE_B).rgb, textureSample(tB_d, tB_dSampler, vec2f(wp.y, input.vPositionW.y)/TILE_B).rgb, clamp(abs(normalW.z)/(abs(normalW.x)+abs(normalW.z)+0.001), 0.0, 1.0));
  let cB = pow(mix(cBt, cBs, sideW), vec3f(2.2)) * TINT_B;
  let aoA = mix(1.0, textureSample(tA_a, tA_aSampler, uvA).r, 0.85);
  let aoB = mix(1.0, textureSample(tB_a, tB_aSampler, uvB).r, 0.85);
  let alb = mix(cA*aoA, cB*aoB, w) * (0.78 + 0.44*macroN);
  let nA = textureSample(tA_n, tA_nSampler, uvA).xy*2.0-1.0;
  let nB = textureSample(tB_n, tB_nSampler, uvB).xy*2.0-1.0;
  let nxz = mix(nA*0.9, nB*1.1*(1.0-sideW*0.7), w);
  surfaceAlbedo = alb;
  normalW = normalize(normalW + vec3f(nxz.x, 0.0, nxz.y));
}
`;

// Altitude blend of the forest ground (TERRAIN_ALT, TerrainSpec.altBlend, The Long Haul): snow above the snow line (patchy at its
// edge, thin on steep slopes) and a warm grade in the low valley. trackAlt = (snowFrom, snowTo, valleyBelow, 0) in metres.
const GLSL_ALT = `
#ifdef TERRAIN_ALT
{
  float aMacro = tFbm(vPositionW.xz*0.0105 + 31.7);
  float aPatch = tFbm(vPositionW.xz*0.021 + 12.9);
  float aY = vPositionW.y + (aMacro - 0.5) * 30.0 + (aPatch - 0.5) * 16.0;
  float aSteep = 1.0 - smoothstep(0.55, 0.85, clamp(normalW.y, 0.0, 1.0));
  float aSnow = smoothstep(trackAlt.x, trackAlt.y, aY) * (1.0 - 0.6 * aSteep);
  surfaceAlbedo = mix(surfaceAlbedo, vec3(0.80, 0.83, 0.88) * (0.88 + 0.2 * aPatch), aSnow);
  float aVal = 1.0 - smoothstep(trackAlt.z * 0.45, trackAlt.z, vPositionW.y);
  surfaceAlbedo *= mix(vec3(1.0), vec3(1.1, 1.02, 0.82), aVal * 0.8);
}
#endif
`;
const WGSL_ALT = `
#ifdef TERRAIN_ALT
{
  let aMacro = tFbm(fragmentInputs.vPositionW.xz*0.0105 + 31.7);
  let aPatch = tFbm(fragmentInputs.vPositionW.xz*0.021 + 12.9);
  let aY = fragmentInputs.vPositionW.y + (aMacro - 0.5) * 30.0 + (aPatch - 0.5) * 16.0;
  let aSteep = 1.0 - smoothstep(0.55, 0.85, clamp(normalW.y, 0.0, 1.0));
  let aSnow = smoothstep(uniforms.trackAlt.x, uniforms.trackAlt.y, aY) * (1.0 - 0.6 * aSteep);
  surfaceAlbedo = mix(surfaceAlbedo, vec3f(0.80, 0.83, 0.88) * (0.88 + 0.2 * aPatch), aSnow);
  let aVal = 1.0 - smoothstep(uniforms.trackAlt.z * 0.45, uniforms.trackAlt.z, fragmentInputs.vPositionW.y);
  surfaceAlbedo = surfaceAlbedo * mix(vec3f(1.0), vec3f(1.1, 1.02, 0.82), aVal * 0.8);
}
#endif
`;

// "city" surface (TERRAIN_SURFACE 3): paving slabs (layer A) with large patches of worn concrete (layer B) and a gentle
// large-scale brightness variation; no slope/rock/grass logic. Same samplers as the other terrain surfaces.
const GLSL_CITY = `
{
  vec2 wp = vPositionW.xz;
  float patchN = smoothstep(0.42, 0.68, tFbm(wp*0.023 + 7.3));
  float macroN = tFbm(wp*0.0105 + 31.7);
  vec2 uvA = wp / TILE_A;
  vec2 uvA2 = vec2(wp.x*0.8 - wp.y*0.6, wp.x*0.6 + wp.y*0.8) / (TILE_A*4.3);
  vec2 uvB = wp / TILE_B;
  vec3 cA = pow(mix(texture2D(tA_d, uvA).rgb, texture2D(tA_d, uvA2).rgb, 0.3), vec3(2.2));
  vec3 cB = pow(texture2D(tB_d, uvB).rgb, vec3(2.2)) * TINT_B;
  float aoA = mix(1.0, texture2D(tA_a, uvA).r, 0.85);
  float aoB = mix(1.0, texture2D(tB_a, uvB).r, 0.85);
  float w = patchN * 0.7;
  surfaceAlbedo = mix(cA*aoA, cB*aoB, w) * (0.8 + 0.4*macroN) * (0.9 + 0.2*tNoise(wp*0.9));
  vec2 nA = texture2D(tA_n, uvA).xy*2.0-1.0;
  vec2 nB = texture2D(tB_n, uvB).xy*2.0-1.0;
  vec2 nxz = mix(nA, nB, w);
  normalW = normalize(normalW + vec3(nxz.x, 0.0, nxz.y) * 0.8);
}
`;
const WGSL_CITY = `
{
  let wp = input.vPositionW.xz;
  let patchN = smoothstep(0.42, 0.68, tFbm(wp*0.023 + 7.3));
  let macroN = tFbm(wp*0.0105 + 31.7);
  let uvA = wp / TILE_A;
  let uvA2 = vec2f(wp.x*0.8 - wp.y*0.6, wp.x*0.6 + wp.y*0.8) / (TILE_A*4.3);
  let uvB = wp / TILE_B;
  let cA = pow(mix(textureSample(tA_d, tA_dSampler, uvA).rgb, textureSample(tA_d, tA_dSampler, uvA2).rgb, 0.3), vec3f(2.2));
  let cB = pow(textureSample(tB_d, tB_dSampler, uvB).rgb, vec3f(2.2)) * TINT_B;
  let aoA = mix(1.0, textureSample(tA_a, tA_aSampler, uvA).r, 0.85);
  let aoB = mix(1.0, textureSample(tB_a, tB_aSampler, uvB).r, 0.85);
  let w = patchN * 0.7;
  surfaceAlbedo = mix(cA*aoA, cB*aoB, w) * (0.8 + 0.4*macroN) * (0.9 + 0.2*tNoise(wp*0.9));
  let nA = textureSample(tA_n, tA_nSampler, uvA).xy*2.0-1.0;
  let nB = textureSample(tB_n, tB_nSampler, uvB).xy*2.0-1.0;
  let nxz = mix(nA, nB, w);
  normalW = normalize(normalW + vec3f(nxz.x, 0.0, nxz.y) * 0.8);
}
`;

const GLSL_VARIATION = `
{
  vec2 wp = vPositionW.xz;
  float big = tFbm(wp*0.045 + 3.1);
  float fine = tFbm(wp*0.7 + 11.0);
  float dirt = smoothstep(0.55, 0.72, tFbm(wp*0.02 + 91.0));
  surfaceAlbedo *= (0.85 + 0.3*big) * (0.92 + 0.16*fine) * (1.0 - 0.28*dirt);
}
`;
const WGSL_VARIATION = `
{
  let wp = input.vPositionW.xz;
  let big = tFbm(wp*0.045 + 3.1);
  let fine = tFbm(wp*0.7 + 11.0);
  let dirt = smoothstep(0.55, 0.72, tFbm(wp*0.02 + 91.0));
  surfaceAlbedo = surfaceAlbedo * (0.85 + 0.3*big) * (0.92 + 0.16*fine) * (1.0 - 0.28*dirt);
}
`;

const GLSL_ROAD = `
{
  vec2 wp = vPositionW.xz;
  vec2 uvA = wp / 4.5;
  vec2 uvA2 = vec2(wp.x*0.8 - wp.y*0.6, wp.x*0.6 + wp.y*0.8) / 17.0;
  vec3 c = pow(mix(texture2D(tA_d, uvA).rgb, texture2D(tA_d, uvA2).rgb, 0.3), vec3(2.2));
  float ao = mix(1.0, texture2D(tA_a, uvA).r, 0.8);
  float big = tFbm(wp*0.045 + 3.1);
  float fine = tFbm(wp*0.7 + 11.0);
  float dirt = smoothstep(0.55, 0.72, tFbm(wp*0.02 + 91.0));
  surfaceAlbedo = c * ao * (0.85 + 0.3*big) * (0.92 + 0.16*fine) * (1.0 - 0.28*dirt);
  vec2 n = texture2D(tA_n, uvA).xy*2.0-1.0;
  normalW = normalize(normalW + vec3(n.x, 0.0, n.y) * 0.7);
}
`;
const WGSL_ROAD = `
{
  let wp = input.vPositionW.xz;
  let uvA = wp / 4.5;
  let uvA2 = vec2f(wp.x*0.8 - wp.y*0.6, wp.x*0.6 + wp.y*0.8) / 17.0;
  let c = pow(mix(textureSample(tA_d, tA_dSampler, uvA).rgb, textureSample(tA_d, tA_dSampler, uvA2).rgb, 0.3), vec3f(2.2));
  let ao = mix(1.0, textureSample(tA_a, tA_aSampler, uvA).r, 0.8);
  let big = tFbm(wp*0.045 + 3.1);
  let fine = tFbm(wp*0.7 + 11.0);
  let dirt = smoothstep(0.55, 0.72, tFbm(wp*0.02 + 91.0));
  surfaceAlbedo = c * ao * (0.85 + 0.3*big) * (0.92 + 0.16*fine) * (1.0 - 0.28*dirt);
  let n = textureSample(tA_n, tA_nSampler, uvA).xy*2.0-1.0;
  normalW = normalize(normalW + vec3f(n.x, 0.0, n.y) * 0.7);
}
`;

// chevron hatching over width tapers: per mark trackChev[3i] = (x, z, tx, tz) of the narrow end, [3i+1] = (length,
// hwNarrow, hwWide, curvature), [3i+2] = (y, -, -, -). The narrow section's edge line (hw - 0.9 .. hw - 0.55) carries on
// through the taper, and the strip between it and the widening edge gets diagonal stripes.
const GLSL_CHEVRONS = `
#ifdef TRACK_CHEVRONS
{
  float chevPaint = 0.0;
  for (int ci = 0; ci < ${MAX_TAPER_MARKS}; ci++) {
    vec4 cA = trackChev[ci*3];
    vec4 cB = trackChev[ci*3+1];
    vec4 cC = trackChev[ci*3+2];
    vec2 cd = vPositionW.xz - cA.xy;
    float ca = dot(cd, cA.zw);
    if (cB.x <= 0.0 || ca < 0.0 || ca > cB.x || abs(vPositionW.y - cC.x) > 6.0) { continue; }
    float cl = abs(dot(cd, vec2(cA.w, -cA.z)) - 0.5*cB.w*ca*ca);
    float ct = ca / cB.x;
    float cEdge = mix(cB.y, cB.z, ct*ct*(3.0-2.0*ct)) - 0.55;
    float cIn = cl - (cB.y - 0.55);
    if (cIn < -0.35 || cl > cEdge) { continue; }
    float border = cIn < 0.0 ? 1.0 : 0.0;
    float u = fract((ca + cIn) / 2.6);
    float stripe = smoothstep(0.0, 0.05, u) * (1.0 - smoothstep(0.42, 0.47, u)) * step(0.0, cIn);
    chevPaint = max(chevPaint, max(border, stripe));
  }
  surfaceAlbedo = mix(surfaceAlbedo, vec3(0.62), chevPaint * 0.9);
}
#endif
`;
const WGSL_CHEVRONS = `
#ifdef TRACK_CHEVRONS
{
  var chevPaint = 0.0;
  for (var ci = 0; ci < ${MAX_TAPER_MARKS}; ci++) {
    let cA = uniforms.trackChev[ci*3];
    let cB = uniforms.trackChev[ci*3+1];
    let cC = uniforms.trackChev[ci*3+2];
    let cd = input.vPositionW.xz - cA.xy;
    let ca = dot(cd, cA.zw);
    if (cB.x <= 0.0 || ca < 0.0 || ca > cB.x || abs(input.vPositionW.y - cC.x) > 6.0) { continue; }
    let cl = abs(dot(cd, vec2f(cA.w, -cA.z)) - 0.5*cB.w*ca*ca);
    let ct = ca / cB.x;
    let cEdge = mix(cB.y, cB.z, ct*ct*(3.0-2.0*ct)) - 0.55;
    let cIn = cl - (cB.y - 0.55);
    if (cIn < -0.35 || cl > cEdge) { continue; }
    let border = select(0.0, 1.0, cIn < 0.0);
    let u = fract((ca + cIn) / 2.6);
    let stripe = smoothstep(0.0, 0.05, u) * (1.0 - smoothstep(0.42, 0.47, u)) * step(0.0, cIn);
    chevPaint = max(chevPaint, max(border, stripe));
  }
  surfaceAlbedo = mix(surfaceAlbedo, vec3f(0.62), chevPaint * 0.9);
}
#endif
`;

// night lamp pools: the map stores sqrt(value / LAMP_MAP_RANGE); see src/track/lampLightMap.ts
const GLSL_LAMP_DEFS = `
#if defined(TRACK_LAMPS) || defined(TRACK_TUNNEL)
uniform sampler2D tLamp;
float tPud;
#endif
`;
const WGSL_LAMP_DEFS = `
#if defined(TRACK_LAMPS) || defined(TRACK_TUNNEL)
var tLampSampler: sampler;
var tLamp: texture_2d<f32>;
var<private> tPud: f32 = 0.0;
#endif
`;
const GLSL_LAMP_LIGHT = `
#ifdef TRACK_LAMPS
{
  vec3 tlS = texture2D(tLamp, (vPositionW.xz - trackLampA.xy) * trackLampA.zw).rgb;
  vec3 tl = tlS * tlS * ${LAMP_MAP_RANGE.toFixed(1)} * trackLampB.x * trackLampB.y;
  float tlUp = 0.35 + 0.65 * clamp(normalW.y, 0.0, 1.0);
  finalEmissive += surfaceAlbedo * tl * tlUp;
#ifdef TRACK_WET
  finalEmissive += tl * (0.005 + 0.06 * tPud) * trackLampB.z * tlUp;
#endif
}
#endif
`;
const WGSL_LAMP_LIGHT = `
#ifdef TRACK_LAMPS
{
  let tlS = textureSampleLevel(tLamp, tLampSampler, (fragmentInputs.vPositionW.xz - uniforms.trackLampA.xy) * uniforms.trackLampA.zw, 0.0).rgb;
  let tl = tlS * tlS * ${LAMP_MAP_RANGE.toFixed(1)} * uniforms.trackLampB.x * uniforms.trackLampB.y;
  let tlUp = 0.35 + 0.65 * clamp(normalW.y, 0.0, 1.0);
  finalEmissive = finalEmissive + surfaceAlbedo * tl * tlUp;
#ifdef TRACK_WET
  finalEmissive = finalEmissive + tl * (0.005 + 0.06 * tPud) * uniforms.trackLampB.z * tlUp;
#endif
}
#endif
`;
const TUNNEL_RGB = TUNNEL_LAMP_COLOR.map((c) => c.toFixed(3)).join(",");
const GLSL_TUNNEL_LIGHT = `
#ifdef TRACK_TUNNEL
{
  vec4 tuS = texture2D(tLamp, (vPositionW.xz - trackLampA.xy) * trackLampA.zw);
#ifdef TRACK_TUNNEL_TERRAIN
  float tuSky = tuS.b;
#else
  float tuSky = tuS.r;
#endif
#ifdef REFLECTION
  finalIrradiance *= tuSky;
  finalRadianceScaled *= tuSky;
#endif
  finalAmbient *= tuSky;
  finalEmissive += surfaceAlbedo * mix(trackFillB.rgb, trackFillA.rgb, clamp(normalW.y * 0.5 + 0.5, 0.0, 1.0)) * tuSky;
#ifndef TRACK_TUNNEL_TERRAIN
  float tuL = tuS.g * tuS.g * ${LAMP_MAP_RANGE.toFixed(1)} * trackLampB.y;
  finalEmissive += surfaceAlbedo * vec3(${TUNNEL_RGB}) * tuL * (0.55 + 0.45 * clamp(normalW.y, 0.0, 1.0));
#endif
}
#endif
`;
const WGSL_TUNNEL_LIGHT = `
#ifdef TRACK_TUNNEL
{
  let tuS = textureSampleLevel(tLamp, tLampSampler, (fragmentInputs.vPositionW.xz - uniforms.trackLampA.xy) * uniforms.trackLampA.zw, 0.0);
#ifdef TRACK_TUNNEL_TERRAIN
  let tuSky = tuS.b;
#else
  let tuSky = tuS.r;
#endif
#ifdef REFLECTION
  finalIrradiance = finalIrradiance * tuSky;
  finalRadianceScaled = finalRadianceScaled * tuSky;
#endif
  finalAmbient = finalAmbient * tuSky;
  finalEmissive = finalEmissive + surfaceAlbedo * mix(uniforms.trackFillB.rgb, uniforms.trackFillA.rgb, clamp(normalW.y * 0.5 + 0.5, 0.0, 1.0)) * tuSky;
#ifndef TRACK_TUNNEL_TERRAIN
  let tuL = tuS.g * tuS.g * ${LAMP_MAP_RANGE.toFixed(1)} * uniforms.trackLampB.y;
  finalEmissive = finalEmissive + surfaceAlbedo * vec3f(${TUNNEL_RGB}) * tuL * (0.55 + 0.45 * clamp(normalW.y, 0.0, 1.0));
#endif
}
#endif
`;
// ripples of the rain on the puddles (TUNING.weather.wet): the numbers are baked into the shader text
const RIPPLE_CELL = TUNING.weather.wet.rippleCell.toFixed(3);
const RIPPLE_SPEED = TUNING.weather.wet.rippleSpeed.toFixed(3);
const RIPPLE_STRENGTH = TUNING.weather.wet.rippleStrength.toFixed(3);
const GLSL_WET_ALBEDO = `
#ifdef TRACK_WET
{
  tPud = smoothstep(0.5 - trackRain.y, 0.64 - trackRain.y, tFbm(vPositionW.xz * 0.06 + 41.3));
#ifdef TRACK_PUDDLES
  {
    vec2 pp = vPositionW.xz;
    if (pp.x > trackPudB.x && pp.x < trackPudB.z && pp.y > trackPudB.y && pp.y < trackPudB.w) {
      float pEdge = -100.0;
      for (int pi = 0; pi < ${MAX_ICE_SEGMENTS}; pi++) {
        vec4 sA = trackPud[pi*2];
        vec4 sB = trackPud[pi*2+1];
        if (sB.x <= 0.0) { break; }
        vec2 ab = sA.zw - sA.xy;
        float l2 = dot(ab, ab);
        vec2 ap = pp - sA.xy;
        float t = dot(ap, ab) / l2;
        if (t < (sB.y > 0.5 ? 0.0 : -0.1) || t > (sB.z > 0.5 ? 1.0 : 1.1)) { continue; }
        vec2 dir = ab * inversesqrt(l2);
        pEdge = max(pEdge, sB.x - abs(dot(ap, vec2(dir.y, -dir.x))));
      }
      float pool = smoothstep(0.1, 0.3, tFbm(pp * 0.35 + 9.7)) * smoothstep(-0.05, 0.4, pEdge);
      tPud = max(tPud, pool);
    }
  }
#endif
  surfaceAlbedo *= 1.0 - trackLampB.z * (0.32 + 0.22 * tPud);
  float rr = trackRain.x * tPud;
  if (rr > 0.001) {
    // ripples: one ring per cell, growing and fading, as a normal tilt
    vec2 rp = vPositionW.xz / ${RIPPLE_CELL};
    vec2 rc = floor(rp);
    vec2 rf = fract(rp) - 0.5;
    float rh = tHash(rc);
    vec2 ctr = (vec2(tHash(rc + 3.1), tHash(rc + 7.7)) - 0.5) * 0.4;
    float age = fract(trackRain.z * ${RIPPLE_SPEED} + rh);
    vec2 dv = rf - ctr;
    float rd = length(dv);
    float rad = age * 0.5;
    float ring = sin((rd - rad) * 38.0) * exp(-abs(rd - rad) * 16.0) * (1.0 - age);
    vec2 g = dv / max(rd, 1e-3) * ring * ${RIPPLE_STRENGTH} * rr;
    normalW = normalize(normalW + vec3(g.x, 0.0, g.y));
  }
}
#endif
`;
const WGSL_WET_ALBEDO = `
#ifdef TRACK_WET
{
  tPud = smoothstep(0.5 - uniforms.trackRain.y, 0.64 - uniforms.trackRain.y, tFbm(fragmentInputs.vPositionW.xz * 0.06 + 41.3));
#ifdef TRACK_PUDDLES
  {
    let pp = fragmentInputs.vPositionW.xz;
    if (pp.x > uniforms.trackPudB.x && pp.x < uniforms.trackPudB.z && pp.y > uniforms.trackPudB.y && pp.y < uniforms.trackPudB.w) {
      var pEdge = -100.0;
      for (var pi = 0; pi < ${MAX_ICE_SEGMENTS}; pi++) {
        let sA = uniforms.trackPud[pi*2];
        let sB = uniforms.trackPud[pi*2+1];
        if (sB.x <= 0.0) { break; }
        let ab = sA.zw - sA.xy;
        let l2 = dot(ab, ab);
        let ap = pp - sA.xy;
        let t = dot(ap, ab) / l2;
        if (t < select(-0.1, 0.0, sB.y > 0.5) || t > select(1.1, 1.0, sB.z > 0.5)) { continue; }
        let dir = ab * inverseSqrt(l2);
        pEdge = max(pEdge, sB.x - abs(dot(ap, vec2f(dir.y, -dir.x))));
      }
      let pool = smoothstep(0.1, 0.3, tFbm(pp * 0.35 + 9.7)) * smoothstep(-0.05, 0.4, pEdge);
      tPud = max(tPud, pool);
    }
  }
#endif
  surfaceAlbedo = surfaceAlbedo * (1.0 - uniforms.trackLampB.z * (0.32 + 0.22 * tPud));
  let rr = uniforms.trackRain.x * tPud;
  if (rr > 0.001) {
    let rp = fragmentInputs.vPositionW.xz / ${RIPPLE_CELL};
    let rc = floor(rp);
    let rf = fract(rp) - 0.5;
    let rh = tHash(rc);
    let ctr = (vec2f(tHash(rc + 3.1), tHash(rc + 7.7)) - 0.5) * 0.4;
    let age = fract(uniforms.trackRain.z * ${RIPPLE_SPEED} + rh);
    let dv = rf - ctr;
    let rd = length(dv);
    let rad = age * 0.5;
    let ring = sin((rd - rad) * 38.0) * exp(-abs(rd - rad) * 16.0) * (1.0 - age);
    let g = dv / max(rd, 1e-3) * ring * ${RIPPLE_STRENGTH} * rr;
    normalW = normalize(normalW + vec3f(g.x, 0.0, g.y));
  }
}
#endif
`;
const WET_ROUGHNESS = `
#ifdef TRACK_WET
metallicRoughness.g = mix(metallicRoughness.g, mix(0.34, 0.045, tPud), 0.85 * LAMPB_Z);
#endif
`;

const SAMPLERS = ["tA_d", "tA_n", "tA_a", "tB_d", "tB_n", "tB_a"] as const;

export class TrackShadingPlugin extends MaterialPluginBase {
  private layers: { a: TerrainLayerTextures; b: TerrainLayerTextures } | null = null;
  private surface: TerrainSurfaceId = 0;
  private chevrons: Float32Array | null = null;
  private hub: NightLightHub | null = null;
  private wetOn = false;
  private puddles: { data: Float32Array; bounds: [number, number, number, number] } | null = null;
  private tunnel = false;
  private alt: [number, number, number] | null = null;
  /** The material this plugin belongs to. */
  readonly owner: Material;
  private ice: { data: Float32Array; bounds: [number, number, number, number] } | null = null;

  constructor(
    material: Material,
    readonly mode: "terrain" | "variation" | "road" | "lit" | "sheet",
  ) {
    super(material, "TrackShading", 200, {
      TRACK_TERRAIN: false,
      TRACK_VARIATION: false,
      TRACK_ROAD: false,
      TRACK_CHEVRONS: false,
      TRACK_LAMPS: false,
      TRACK_WET: false,
      TRACK_PUDDLES: false,
      TRACK_TUNNEL: false,
      TRACK_TUNNEL_TERRAIN: false,
      TRACK_ICE: false,
      TRACK_SHEET: false,
      TRACK_HOLES: false,
      TERRAIN_SURFACE: 0,
      TERRAIN_ALT: false,
    });
    this.owner = material;
    this._enable(true);
  }

  /** The ice looks (the lane in road mode, the lake sheet) draw the scene's ice holes (scenery/IceHoleData.ts). */
  private wantsHoles(): boolean {
    return (this.mode === "road" && this.ice !== null) || this.mode === "sheet";
  }

  /** Road mode: chevron markings over these width tapers (none: the shader skips the loop). */
  setTaperMarks(marks: readonly TaperMark[]): void {
    this.chevrons = marks.length ? packTaperMarks(marks) : null;
    this.markAllDefinesAsDirty();
  }

  /** Road mode: the road over these lane segments (src/track/iceLane.ts) is drawn as clear ice (scenery/IceLookShaders.ts). */
  setIceLane(segs: readonly IceLaneSegment[]): void {
    this.ice = segs.length ? packIceLane(segs) : null;
    this.markAllDefinesAsDirty();
  }

  /** Road mode, rain maps: the road over these `puddle` range segments (src/track/iceLane.ts, kind "puddle") is drawn as pools
   *  (TRACK_PUDDLES, needs the wet look: attachNight with wet). */
  setPuddleLanes(segs: readonly IceLaneSegment[]): void {
    this.puddles = segs.length ? packIceLane(segs) : null;
    this.markAllDefinesAsDirty();
  }

  /** Night map: sample the hub's lamp light map (and, with `wet`, show wet asphalt in road mode and on the city surface).
   *  Call before the material first renders: it changes the shader. Day materials never call it. */
  attachNight(hub: NightLightHub, wet = false): void {
    this.hub = hub;
    this.wetOn = wet;
    this.markAllDefinesAsDirty();
  }

  /** Day map with tunnels: sample the hub's tunnel light map (see the header). Call before the material first renders. */
  attachTunnel(hub: NightLightHub, wet = false): void {
    this.hub = hub;
    this.tunnel = true;
    this.wetOn = wet; // a rain map with tunnels (The Long Haul): the wet look and the tunnel light share the hub's slot
    this.markAllDefinesAsDirty();
  }

  setRoad(a: TerrainLayerTextures): void {
    this.layers = { a, b: a };
    this.markAllDefinesAsDirty();
  }

  /** Terrain mode: the altitude blend (`TerrainSpec.altBlend`): snow between `snowFrom` and `snowTo`, a warm valley below `valleyBelow`. */
  setAltBlend(blend: { snowFrom: number; snowTo: number; valleyBelow: number } | undefined): void {
    this.alt = blend ? [blend.snowFrom, blend.snowTo, blend.valleyBelow] : null;
    this.markAllDefinesAsDirty();
  }

  setTerrain(surface: TerrainSurfaceId, a: TerrainLayerTextures, b: TerrainLayerTextures): void {
    this.surface = surface;
    this.layers = { a, b };
    this.markAllDefinesAsDirty();
  }

  override getClassName(): string {
    return "TrackShadingPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    const d = defines as unknown as Record<string, unknown>;
    d.TRACK_TERRAIN = this.mode === "terrain";
    d.TRACK_VARIATION = this.mode === "variation";
    d.TRACK_ROAD = this.mode === "road";
    d.TRACK_CHEVRONS = this.mode === "road" && this.chevrons !== null;
    d.TRACK_ICE = this.mode === "road" && this.ice !== null;
    d.TRACK_SHEET = this.mode === "sheet";
    d.TRACK_HOLES = this.wantsHoles();
    d.TERRAIN_SURFACE = this.surface;
    d.TERRAIN_ALT = this.mode === "terrain" && this.alt !== null;
    d.TRACK_LAMPS = this.hub !== null && !this.tunnel;
    d.TRACK_TUNNEL = this.hub !== null && this.tunnel;
    d.TRACK_TUNNEL_TERRAIN = this.hub !== null && this.tunnel && this.mode === "terrain";
    d.TRACK_WET =
      this.hub !== null &&
      this.wetOn &&
      (this.mode === "road" || (this.mode === "terrain" && this.surface === 3));
    d.TRACK_PUDDLES = d.TRACK_WET === true && this.mode === "road" && this.puddles !== null;
  }

  override getUniforms(): {
    ubo: { name: string; size: number; type: string; arraySize?: number }[];
    fragment: string;
  } {
    const ubo: { name: string; size: number; type: string; arraySize?: number }[] = [];
    let fragment = "";
    if (this.mode === "road") {
      ubo.push({ name: "trackChev", size: 4, type: "vec4", arraySize: MAX_TAPER_MARKS * 3 });
      fragment += `#ifdef TRACK_CHEVRONS\nuniform vec4 trackChev[${MAX_TAPER_MARKS * 3}];\n#endif\n`;
    }
    if (this.mode === "road" && this.ice) {
      ubo.push(
        { name: "trackIce", size: 4, type: "vec4", arraySize: MAX_ICE_SEGMENTS * 2 },
        { name: "trackIceB", size: 4, type: "vec4" },
      );
      fragment += `#ifdef TRACK_ICE\nuniform vec4 trackIce[${MAX_ICE_SEGMENTS * 2}];\nuniform vec4 trackIceB;\n#endif\n`;
    }
    if (this.mode === "terrain" && this.alt) {
      ubo.push({ name: "trackAlt", size: 4, type: "vec4" });
      fragment += "#ifdef TERRAIN_ALT\nuniform vec4 trackAlt;\n#endif\n";
    }
    if (this.wantsHoles()) {
      ubo.push({ name: "trackHoles", size: 4, type: "vec4", arraySize: HOLES_SLOTS * 2 });
      fragment += `#ifdef TRACK_HOLES\nuniform vec4 trackHoles[${HOLES_SLOTS * 2}];\n#endif\n`;
    }
    if (this.hub && this.wetOn) {
      ubo.push({ name: "trackRain", size: 4, type: "vec4" });
      fragment += "#ifdef TRACK_WET\nuniform vec4 trackRain;\n#endif\n";
      if (this.mode === "road" && this.puddles) {
        ubo.push(
          { name: "trackPud", size: 4, type: "vec4", arraySize: MAX_ICE_SEGMENTS * 2 },
          { name: "trackPudB", size: 4, type: "vec4" },
        );
        fragment += `#ifdef TRACK_PUDDLES\nuniform vec4 trackPud[${MAX_ICE_SEGMENTS * 2}];\nuniform vec4 trackPudB;\n#endif\n`;
      }
    }
    if (this.hub) {
      ubo.push({ name: "trackLampA", size: 4, type: "vec4" }, { name: "trackLampB", size: 4, type: "vec4" });
      fragment +=
        "#if defined(TRACK_LAMPS) || defined(TRACK_TUNNEL)\nuniform vec4 trackLampA;\nuniform vec4 trackLampB;\n#endif\n";
      if (this.tunnel) {
        ubo.push({ name: "trackFillA", size: 4, type: "vec4" }, { name: "trackFillB", size: 4, type: "vec4" });
        fragment += "#ifdef TRACK_TUNNEL\nuniform vec4 trackFillA;\nuniform vec4 trackFillB;\n#endif\n";
      }
    }
    return { ubo, fragment: fragment.replace(/\n$/, "") };
  }

  private all(): BaseTexture[] {
    if (this.mode === "variation" || this.mode === "lit" || this.mode === "sheet")
      return this.hub ? [this.hub.texture] : [];
    const lamp = this.hub ? [this.hub.texture] : [];
    return [...this.allLayers(), ...lamp];
  }

  private allLayers(): BaseTexture[] {
    if (this.mode === "road")
      return this.layers ? [this.layers.a.diffuse, this.layers.a.normal, this.layers.a.arm] : [];
    return this.layers
      ? [
          this.layers.a.diffuse,
          this.layers.a.normal,
          this.layers.a.arm,
          this.layers.b.diffuse,
          this.layers.b.normal,
          this.layers.b.arm,
        ]
      : [];
  }

  override isReadyForSubMesh(): boolean {
    return (
      this.mode === "variation" ||
      this.mode === "lit" ||
      this.mode === "sheet" ||
      (this.layers !== null && this.all().every((t) => t.isReady()))
    );
  }

  override hasTexture(texture: BaseTexture): boolean {
    return this.all().includes(texture);
  }

  override getActiveTextures(activeTextures: BaseTexture[]): void {
    activeTextures.push(...this.all());
  }

  override getSamplers(samplers: string[]): void {
    if (this.mode === "terrain") samplers.push(...SAMPLERS);
    else if (this.mode === "road") samplers.push(...SAMPLERS.slice(0, 3));
    if (this.hub) samplers.push("tLamp");
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    const hub = this.hub;
    if (hub) {
      uniformBuffer.setTexture("tLamp", hub.texture);
      uniformBuffer.updateFloat4(
        "trackLampA",
        hub.frame.originX,
        hub.frame.originZ,
        hub.frame.invWidth,
        hub.frame.invHeight,
      );
      // lamp gain: painted lines and stub paint (white, high albedo) get less, or they glare and bloom under every lamp
      uniformBuffer.updateFloat4(
        "trackLampB",
        hub.level,
        this.mode === "lit" ? 0.55 : 1,
        this.wetOn ? Math.max(hub.level, hub.rain) : 0,
        0,
      );
      if (this.wetOn) {
        uniformBuffer.updateFloat4("trackRain", hub.rain, hub.puddle, hub.rainTime % 1000, 0);
        if (this.mode === "road" && this.puddles) {
          uniformBuffer.updateFloatArray("trackPud", this.puddles.data);
          uniformBuffer.updateFloat4("trackPudB", ...this.puddles.bounds);
        }
      }
      if (this.tunnel) {
        uniformBuffer.updateFloat4("trackFillA", ...hub.fillSky, 0);
        uniformBuffer.updateFloat4("trackFillB", ...hub.fillGround, 0);
      }
    }
    if (this.wantsHoles())
      uniformBuffer.updateFloatArray("trackHoles", boundIceHoleUniforms(this._material.getScene()));
    if (this.mode === "variation" || this.mode === "lit" || this.mode === "sheet" || !this.layers) return;
    if (this.mode === "terrain" && this.alt) uniformBuffer.updateFloat4("trackAlt", this.alt[0], this.alt[1], this.alt[2], 0);
    if (this.mode === "road" && this.chevrons) uniformBuffer.updateFloatArray("trackChev", this.chevrons);
    if (this.mode === "road" && this.ice) {
      uniformBuffer.updateFloatArray("trackIce", this.ice.data);
      uniformBuffer.updateFloat4("trackIceB", ...this.ice.bounds);
    }
    this.allLayers().forEach((tex, i) => uniformBuffer.setTexture(SAMPLERS[i]!, tex));
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    const lang = wgsl ? "wgsl" : "glsl";
    const noise = wgsl ? WGSL_NOISE : GLSL_NOISE;
    const lampDefs = wgsl ? WGSL_LAMP_DEFS : GLSL_LAMP_DEFS;
    const lampLight = wgsl ? WGSL_LAMP_LIGHT : GLSL_LAMP_LIGHT;
    const wetAlbedo = wgsl ? WGSL_WET_ALBEDO : GLSL_WET_ALBEDO;
    const tunnelLight = wgsl ? WGSL_TUNNEL_LIGHT : GLSL_TUNNEL_LIGHT;
    const wetRough = WET_ROUGHNESS.replace("LAMPB_Z", wgsl ? "uniforms.trackLampB.z" : "trackLampB.z");
    // the lamp / wet parts (all behind TRACK_LAMPS / TRACK_WET, which day materials never define)
    const lit = this.hub !== null;
    const night = (extra: { defs?: string; alpha?: string }): { [pointName: string]: string } =>
      lit
        ? {
            CUSTOM_FRAGMENT_DEFINITIONS: `${extra.defs ?? ""}\n${lampDefs}`,
            CUSTOM_FRAGMENT_UPDATE_ALPHA: extra.alpha ?? "",
            CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS: wetRough,
            CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: this.tunnel ? tunnelLight : lampLight,
          }
        : { CUSTOM_FRAGMENT_DEFINITIONS: extra.defs ?? "", CUSTOM_FRAGMENT_UPDATE_ALPHA: extra.alpha ?? "" };
    const wetA = lit ? `\n${wetAlbedo}` : "";
    const iceDefs = wgsl ? ICE_DEFS_WGSL : ICE_DEFS_GLSL;
    // the ice looks (lane and sheet) override the roughness whatever the night setup is
    const withIceRough = (code: { [pointName: string]: string }): { [pointName: string]: string } => {
      code.CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS = `${code.CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS ?? ""}\n${ICE_ROUGHNESS}`;
      return code;
    };
    if (this.mode === "sheet") {
      return withIceRough(
        night({
          defs: `${noise}\n${iceDefs}`,
          alpha: `${wgsl ? WGSL_SHEET : GLSL_SHEET}\n${wgsl ? WGSL_HOLES : GLSL_HOLES}`,
        }),
      );
    }
    if (this.mode === "lit") return lit ? night({}) : null;
    if (this.mode === "variation") {
      return night({
        defs: `#ifdef TRACK_VARIATION\n${noise}\n#endif`,
        alpha: `#ifdef TRACK_VARIATION\n${wgsl ? WGSL_VARIATION : GLSL_VARIATION}\n#endif`,
      });
    }
    if (this.mode === "road") {
      const names = SAMPLERS.slice(0, 3);
      const decl = wgsl
        ? names.map((n) => `var ${n}Sampler: sampler;\nvar ${n}: texture_2d<f32>;`).join("\n")
        : names.map((n) => `uniform sampler2D ${n};`).join("\n");
      const iceOn = this.ice !== null;
      const road = night({
        defs: `#ifdef TRACK_ROAD\n${decl}\n${noise}\n#endif${iceOn ? `\n${iceDefs}` : ""}`,
        alpha: `#ifdef TRACK_ROAD\n${iceOn ? (wgsl ? ICE_SAVE_WGSL : ICE_SAVE_GLSL) : ""}\n${wgsl ? WGSL_ROAD : GLSL_ROAD}\n${wgsl ? WGSL_CHEVRONS : GLSL_CHEVRONS}${iceOn ? `\n${wgsl ? WGSL_ICE_LANE : GLSL_ICE_LANE}\n${wgsl ? WGSL_HOLES : GLSL_HOLES}` : ""}${wetA}\n#endif`,
      });
      return iceOn ? withIceRough(road) : road;
    }
    const samplerDecl = wgsl
      ? SAMPLERS.map((n) => `var ${n}Sampler: sampler;\nvar ${n}: texture_2d<f32>;`).join("\n")
      : SAMPLERS.map((n) => `uniform sampler2D ${n};`).join("\n");
    return night({
      defs: `#ifdef TRACK_TERRAIN\n${samplerDecl}\n${noise}\n${CONSTS(lang)}\n#endif`,
      alpha: `#ifdef TRACK_TERRAIN\n#if TERRAIN_SURFACE == 3\n${wgsl ? WGSL_CITY : GLSL_CITY}${wetA}\n#else\n${wgsl ? WGSL_TERRAIN : GLSL_TERRAIN}${this.alt ? (wgsl ? WGSL_ALT : GLSL_ALT) : ""}\n#endif\n#endif`,
    });
  }
}
