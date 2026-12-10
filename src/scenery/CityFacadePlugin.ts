// CityFacadePlugin: PBR material plugin (GLSL + WGSL) for the city buildings. The building meshes have NO UVs and NO
// vertex colours (WebGPU allows 16 inter-stage varyings and PBR + CSM + the SSAO prepass sit near it), so everything
// is derived in the fragment shader from the world position and the face normal:
//  - walls: u = world position along the wall (dot(xz, tangent)), v = height above the building's base. The facade
//    texture (diffuse / normal / ARM, tiled `tile` m) is sampled with (u, v); roofs use world xz.
//  - per-building variation comes from a small "building id" RGBA8 texture over the city's xz extent (1 m per texel,
//    nearest, see CityGeometry.buildingIdRaster): R seed, G style, B base height, A roof height (0 = no building).
//    It is sampled at the fragment's xz stepped 0.75 texel inside along -normal, so a wall always reads its own
//    building. Seed: tint, texture offset, window pattern; style: window pitch / size, floor height, shopfront.
//  - windows: a procedural grid (floor height 3.2-5 m by style, shopfront ground floors): darker glass with low
//    roughness (via the reflectivity hook), frames; beyond ~110 m the pattern fades to its average coverage (no moire).
//  - night: a seeded per-window lit / unlit mask times the `night` uniform, written to finalEmissive. Costs no light.
//  - night map (WP6b, only when `attachNight` was called: CITY_NIGHT): lit share from the theme (`windowLitShare`, the
//    per-style shares scaled around it), warm / neutral / cool tints, ~3% of lit windows a flickering TV blue (time
//    uniform), brighter shopfronts / lobbies on the ground floor, and the baked street-lamp light map (NightLightHub,
//    sampled one metre outside the wall) as a lit-from-below wash that fades out by ~7.5 m height.
// Samplers: fcDiff, fcNor, fcArm, fcId (+ fcLamp at night). Uniforms: 3 vec4 (fcA id raster frame, fcB night + step, fcC
// tile, tint, palette, mean luminance; fcB.z = Stockholm palette flag) (+ fcD lamp map frame, fcE lamp level / lit share scale / time at night).
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { LAMP_MAP_RANGE } from "../track/lampLightMap";
import type { NightLightHub } from "./NightLightMap";

export interface FacadeTextures {
  diffuse: BaseTexture;
  normal: BaseTexture;
  arm: BaseTexture;
}

export interface FacadeOptions {
  /** Metres per texture repeat on the wall. */
  tile: number;
  /** Per-building warm/cool shift amplitude (0.3 = about +-15% red against blue). */
  tint: number;
  /** Plaster: greyscale texture detail times a palette colour per building, normalised by `meanLum` (the texture's
   *  mean linear luminance). Default false (the texture's own colour, e.g. brick). */
  palette?: boolean;
  meanLum?: number;
  /** Stockholm palette (CitySpec.palette): warm plaster colours in the old town, cream / buff / grey elsewhere, copper
   *  green and black tin roofs. Default off: the shader renders exactly as before (uniform fcB.z = 0). */
  stockholm?: boolean;
}

const SAMPLERS = ["fcDiff", "fcNor", "fcArm", "fcId"] as const;
/** Mean of the style lit shares hard-coded in the shader (0.55, 0.45, 0.2, 0.5): the theme's windowLitShare replaces it. */
const MEAN_STYLE_SHARE = 0.425;

const GLSL_DEFS = `
#ifdef CITY_FACADE
uniform sampler2D fcDiff;
uniform sampler2D fcNor;
uniform sampler2D fcArm;
uniform sampler2D fcId;
#ifdef CITY_NIGHT
uniform sampler2D fcLamp;
#endif
vec3 fcEmit;
float fcGlass;
float fcHash2(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
#endif
`;
const WGSL_DEFS = `
#ifdef CITY_FACADE
var fcDiffSampler: sampler;
var fcDiff: texture_2d<f32>;
var fcNorSampler: sampler;
var fcNor: texture_2d<f32>;
var fcArmSampler: sampler;
var fcArm: texture_2d<f32>;
var fcIdSampler: sampler;
var fcId: texture_2d<f32>;
#ifdef CITY_NIGHT
var fcLampSampler: sampler;
var fcLamp: texture_2d<f32>;
#endif
var<private> fcEmit: vec3f = vec3f(0.0);
var<private> fcGlass: f32 = 0.0;
fn fcHash2(p: vec2f) -> f32 { var p3 = fract(vec3f(p.xyx) * 0.1031); p3 = p3 + dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
#endif
`;

const GLSL_MAIN = `
#ifdef CITY_FACADE
{
  vec3 fcGn = normalize(normalW);
  float fcWall = 1.0 - step(0.5, abs(fcGn.y));
  float fcRoof = step(0.5, fcGn.y);
  vec2 fcDir = fcGn.xz / max(length(fcGn.xz), 1e-4);
  vec2 fcTan = vec2(-fcDir.y, fcDir.x);
  vec2 fcWp = vPositionW.xz;
  float fcU = dot(fcWp, fcTan);
  vec4 fcIdv = texture2D(fcId, (fcWp - fcDir * (fcB.y * fcWall) - fcA.xy) * fcA.zw);
  float fcHas = step(0.5 / 255.0, fcIdv.a);
  float fcSeed = fcIdv.r;
  float fcStyle = floor(fcIdv.g * 4.0);
  float fcH = vPositionW.y - (fcIdv.b * 127.5 - 16.0);
  float fcTop = fcIdv.a * 255.0;
  float fcDist = length(vPositionW - vEyePosition.xyz);
  float fcFar = smoothstep(110.0, 300.0, fcDist);

  // style: (pitch, window width share, floor height, ground floor height), (window v0, v1, lit share, shopfront)
  vec4 fcSp = vec4(2.4, 0.84, 3.6, 5.5);
  vec4 fcSq = vec4(0.12, 0.88, 0.55, 1.0);
  if (fcStyle > 0.5) { fcSp = vec4(3.0, 0.56, 3.4, 4.5); fcSq = vec4(0.22, 0.78, 0.45, 1.0); }
  if (fcStyle > 1.5) { fcSp = vec4(6.0, 0.42, 5.0, 0.0); fcSq = vec4(0.5, 0.9, 0.2, 0.0); }
  if (fcStyle > 2.5) { fcSp = vec4(3.2, 0.46, 3.2, 3.8); fcSq = vec4(0.2, 0.8, 0.5, 1.0); }

  // facade texture: wall (u, height) or roof (world xz), offset per building
  vec2 fcUv = mix(vec2(fcU, fcH), fcWp, fcRoof) / fcC.x + vec2(fcSeed * 7.13, fract(fcSeed * 3.71) * 5.0);
  vec3 fcWallC = pow(texture2D(fcDiff, fcUv).rgb, vec3(2.2));
  float fcAo = mix(1.0, texture2D(fcArm, fcUv).r, 0.85);
  vec2 fcNm = texture2D(fcNor, fcUv).xy * 2.0 - 1.0;

  // window grid
  float fcCu = fcU / fcSp.x;
  float fcCell = floor(fcCu);
  float fcFu = fcCu - fcCell;
  float fcM = (1.0 - fcSp.y) * 0.5;
  float fcFf = (fcH - fcSp.w) / fcSp.z;
  float fcFloor = floor(fcFf);
  float fcFv = fcFf - fcFloor;
  float fcUpper = step(0.0, fcH - fcSp.w);
  float fcGate = fcHas * fcWall * (1.0 - step(fcTop - 1.2, fcH));
  // corners (WP7): the grid is world-aligned, so a window can straddle the building's corner. Read the id raster at
  // both side edges of this cell's window (same inward step); unless both are still this building, the cell is blank.
  float fcMe = mix(0.06, fcM, fcUpper);
  vec2 fcIn = fcWp - fcDir * fcB.y - fcA.xy;
  vec4 fcEa = texture2D(fcId, (fcIn + fcTan * ((fcCell + fcMe) * fcSp.x - fcU)) * fcA.zw);
  vec4 fcEb = texture2D(fcId, (fcIn + fcTan * ((fcCell + 1.0 - fcMe) * fcSp.x - fcU)) * fcA.zw);
  float fcWhole = step(0.5 / 255.0, min(fcEa.a, fcEb.a)) * step(max(abs(fcEa.r - fcSeed), abs(fcEb.r - fcSeed)), 0.5 / 255.0);
  fcGate *= mix(fcWhole, 1.0, fcFar);
  float fcRnd = fcHash2(vec2(fcCell + fcSeed * 97.0, fcFloor + fcSeed * 31.0));
  float fcInU = step(fcM, fcFu) - step(1.0 - fcM, fcFu);
  float fcInV = step(fcSq.x, fcFv) - step(fcSq.y, fcFv);
  float fcWinUp = fcInU * fcInV * fcUpper;
  float fcShop = (step(0.06, fcFu) - step(0.94, fcFu)) * (step(0.55, fcH) - step(fcSp.w - 0.9, fcH)) * (1.0 - fcUpper) * fcSq.w;
  float fcWin = (fcWinUp + fcShop) * fcGate;
  float fcM2 = fcM - 0.04;
  float fcFrameBox = (step(fcM2, fcFu) - step(1.0 - fcM2, fcFu)) * (step(fcSq.x - 0.05, fcFv) - step(fcSq.y + 0.05, fcFv)) * fcUpper * fcGate;
  float fcFrame = clamp(fcFrameBox - fcWin, 0.0, 1.0);
  float fcCov = fcSp.y * (fcSq.y - fcSq.x) * fcGate;
  fcWin = mix(fcWin, fcCov, fcFar);
  fcFrame = fcFrame * (1.0 - fcFar);

  // per-building colour. Brick: the texture's own colour with brightness and a small warm/cool shift along one axis
  // (independent per-channel jitter gave random hues such as olive). Plaster (fcC.z = 1): the texture as greyscale
  // detail (normalised by its mean linear luminance fcC.w) times a facade colour from a fixed palette.
  float fcK = fcHash2(vec2(fcSeed * 251.0, 3.0)) - 0.5;
  float fcBright = 0.86 + 0.28 * fcHash2(vec2(fcSeed * 251.0, 17.0));
  vec3 fcTint = vec3(1.0 + fcK * fcC.y, 1.0, 1.0 - fcK * fcC.y) * fcBright;
  float fcP = floor(fcHash2(vec2(fcSeed * 251.0, 7.0)) * 6.0);
  vec3 fcPal = vec3(0.80, 0.74, 0.62);
  if (fcP > 0.5) { fcPal = vec3(0.87, 0.84, 0.77); }
  if (fcP > 1.5) { fcPal = vec3(0.71, 0.71, 0.70); }
  if (fcP > 2.5) { fcPal = vec3(0.78, 0.55, 0.42); }
  if (fcP > 3.5) { fcPal = vec3(0.84, 0.71, 0.47); }
  if (fcP > 4.5) { fcPal = vec3(0.64, 0.69, 0.74); }
  if (fcB.z > 0.5) {
    if (fcStyle > 2.5) {
      fcPal = vec3(0.80, 0.60, 0.30);
      if (fcP > 0.5) { fcPal = vec3(0.88, 0.68, 0.22); }
      if (fcP > 1.5) { fcPal = vec3(0.62, 0.30, 0.20); }
      if (fcP > 2.5) { fcPal = vec3(0.86, 0.58, 0.50); }
      if (fcP > 3.5) { fcPal = vec3(0.90, 0.82, 0.52); }
      if (fcP > 4.5) { fcPal = vec3(0.88, 0.83, 0.70); }
    } else {
      fcPal = vec3(0.88, 0.83, 0.70);
      if (fcP > 0.5) { fcPal = vec3(0.82, 0.72, 0.55); }
      if (fcP > 1.5) { fcPal = vec3(0.72, 0.72, 0.70); }
      if (fcP > 2.5) { fcPal = vec3(0.84, 0.70, 0.45); }
      if (fcP > 3.5) { fcPal = vec3(0.90, 0.86, 0.76); }
      if (fcP > 4.5) { fcPal = vec3(0.78, 0.74, 0.64); }
    }
  }
  float fcWl = dot(fcWallC, vec3(0.2126, 0.7152, 0.0722));
  vec3 fcPlaster = pow(fcPal, vec3(2.2)) * clamp(mix(1.0, fcWl / max(fcC.w, 0.01), 0.6), 0.5, 1.5) * fcBright;
  vec3 fcBase = mix(fcWallC * fcTint, fcPlaster, fcC.z) * fcAo;
  // roofs: dark, desaturated; a darker plinth on the ground floor
  float fcLum = dot(fcBase, vec3(0.3, 0.55, 0.15));
  fcBase = mix(fcBase, vec3(fcLum) * 0.55, fcRoof * 0.8);
  vec3 fcRf = mix(vec3(0.035, 0.035, 0.04), vec3(0.10, 0.30, 0.22), step(0.7, fcHash2(vec2(fcSeed * 251.0, 31.0))));
  fcBase = mix(fcBase, fcRf, fcRoof * fcB.z);
  fcBase *= 1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.7, fcH)) * fcWall * fcHas;
  // window detail (near only): light or dark frames per building, a stone sill (and a lintel on brick), a mullion on
  // wide windows and a transom, blinds in some windows, a recess shadow at the top of the glass
  float fcNear = 1.0 - fcFar;
  float fcWv = clamp((fcFv - fcSq.x) / (fcSq.y - fcSq.x), 0.0, 1.0);
  float fcR2 = fcHash2(vec2(fcCell * 3.1 + fcSeed * 41.0, fcFloor * 1.3 + 2.0));
  float fcR3 = fcHash2(vec2(fcCell * 0.7 + fcSeed * 17.0, fcFloor * 5.1 + 8.0));
  vec3 fcFrameC = mix(vec3(0.03), vec3(0.6, 0.59, 0.56), step(0.4, fcHash2(vec2(fcSeed * 251.0, 23.0))));
  float fcBandU = (step(fcM2 - 0.03, fcFu) - step(1.0 - fcM2 + 0.03, fcFu)) * fcUpper * fcGate * fcNear;
  float fcSill = fcBandU * (step(fcSq.x - 0.1, fcFv) - step(fcSq.x - 0.05, fcFv));
  float fcLintel = fcBandU * (step(fcSq.y + 0.05, fcFv) - step(fcSq.y + 0.1, fcFv)) * (1.0 - fcC.z);
  float fcWide = step(1.5, fcSp.x * fcSp.y);
  float fcBars = max((1.0 - step(0.016, abs(fcFu - 0.5))) * fcWide, 1.0 - step(0.025, abs(fcWv - 0.74))) * fcWinUp * fcGate * fcNear;
  float fcBlind = step(fcR2, 0.4) * step(1.0 - 0.7 * fcR3, fcWv) * fcWinUp;
  vec3 fcGlassC = vec3(0.02, 0.026, 0.034) * (0.8 + 0.5 * fcRnd);
  fcGlassC = mix(fcGlassC, vec3(0.3, 0.28, 0.24) * (0.7 + 0.6 * fcR3), fcBlind * fcNear);
  fcGlassC *= 1.0 - 0.6 * smoothstep(0.8, 1.0, fcWv) * fcWinUp * fcNear;
  fcBase = mix(fcBase, vec3(0.42, 0.41, 0.38), clamp(fcSill + fcLintel, 0.0, 1.0));
  fcBase = mix(fcBase, fcFrameC, fcFrame);
  fcBase = mix(fcBase, fcGlassC, fcWin);
  // shopfronts: a visible lit interior by day, a centre mullion and a transom, a plain coloured fascia band above
  float fcShopN = fcShop * fcGate * fcNear;
  float fcShopV = clamp((fcH - 0.55) / max(fcSp.w - 1.45, 0.5), 0.0, 1.0);
  float fcR4 = fcHash2(vec2(fcCell * 2.3 + fcSeed * 7.0, 19.0));
  fcBase = mix(fcBase, vec3(0.1, 0.085, 0.07) * (0.7 + 0.9 * fcR4), fcShopN * (1.0 - smoothstep(0.7, 1.0, fcShopV) * 0.6));
  fcBars = max(fcBars, fcShopN * max(1.0 - step(0.012, abs(fcFu - 0.5)), 1.0 - step(0.02, abs(fcShopV - 0.8))));
  float fcFascia = (step(0.02, fcFu) - step(0.98, fcFu)) * (step(fcSp.w - 0.85, fcH) - step(fcSp.w - 0.3, fcH)) * (1.0 - fcUpper) * fcSq.w * fcGate * fcNear;
  float fcR5 = fcHash2(vec2(fcCell * 1.9 + fcSeed * 3.0, 29.0));
  vec3 fcFasC = vec3(0.03, 0.1, 0.06);
  if (fcR5 > 0.25) { fcFasC = vec3(0.22, 0.035, 0.04); }
  if (fcR5 > 0.5) { fcFasC = vec3(0.025, 0.05, 0.14); }
  if (fcR5 > 0.75) { fcFasC = vec3(0.5, 0.46, 0.38); }
  fcBase = mix(fcBase, fcFasC, fcFascia);
  fcBase = mix(fcBase, fcFrameC, fcBars);
  surfaceAlbedo = fcBase;
  fcGlass = fcWin;
  vec3 fcPerturb = mix(vec3(fcTan.x * fcNm.x, fcNm.y, fcTan.y * fcNm.x), vec3(fcNm.x, 0.0, fcNm.y), fcRoof);
  normalW = normalize(normalW + fcPerturb * 0.7 * (1.0 - fcWin));

#ifdef CITY_NIGHT
  // night: the theme's lit share, warm / neutral / cool tints, TV flicker, bright shopfronts and lobbies
  float fcShare = clamp(fcSq.z * fcE.y, 0.0, 1.0);
  float fcShopZ = fcShop * fcGate;
  float fcLit = mix(step(fcRnd, fcShare), step(fcRnd, 0.5), fcShopZ);
  float fcMix = fcHash2(vec2(fcCell * 1.7 + fcSeed * 13.0, fcFloor * 2.3 + 5.0));
  vec3 fcCol = vec3(1.0, 0.7, 0.38);
  if (fcMix > 0.55) { fcCol = vec3(1.0, 0.9, 0.72); }
  if (fcMix > 0.8) { fcCol = vec3(0.62, 0.78, 1.0); }
  float fcInt = 1.1 + 2.2 * fcHash2(vec2(fcFloor + fcSeed * 5.0, fcCell * 0.37 + 9.0));
  float fcTv = step(fcHash2(vec2(fcCell * 2.9 + fcSeed * 5.0, fcFloor * 4.1 + 1.0)), 0.03) * (1.0 - fcShopZ);
  float fcFl = 0.5 + 0.5 * sin(fcE.z * (5.0 + 9.0 * fcR3) + fcR2 * 40.0) * (0.6 + 0.4 * sin(fcE.z * 1.7 + fcR3 * 17.0));
  fcCol = mix(fcCol, vec3(0.2, 0.4, 1.0), fcTv);
  fcInt = mix(fcInt, 0.5 + 2.4 * fcFl, fcTv);
  fcCol = mix(fcCol, vec3(1.0, 0.82, 0.55), fcShopZ * 0.6);
  fcInt *= 0.32 * (1.0 + 0.3 * fcShopZ);
  fcEmit = fcCol * fcInt * mix(fcWin * fcLit, fcCov * fcShare * 0.6, fcFar) * fcB.x;
  vec3 fcLs = texture2D(fcLamp, (fcWp + fcDir * 0.8 - fcD.xy) * fcD.zw).rgb;
  fcEmit += fcBase * fcLs * fcLs * ${LAMP_MAP_RANGE.toFixed(1)} * fcE.x * (1.0 - smoothstep(0.4, 7.5, fcH)) * fcWall * fcHas * (1.0 - 0.8 * fcWin) * 0.9;
#else
  // night: a seeded share of the windows is lit, warm or cool, never flat
  float fcLit = step(fcRnd, fcSq.z);
  float fcMix = fcHash2(vec2(fcCell * 1.7 + fcSeed * 13.0, fcFloor * 2.3 + 5.0));
  vec3 fcCol = mix(vec3(1.0, 0.7, 0.38), vec3(0.62, 0.78, 1.0), step(0.72, fcMix));
  float fcInt = 1.1 + 2.2 * fcHash2(vec2(fcFloor + fcSeed * 5.0, fcCell * 0.37 + 9.0));
  fcEmit = fcCol * fcInt * mix(fcWin * fcLit, fcCov * fcSq.z * 0.6, fcFar) * fcB.x;
#endif
}
#endif
`;

const WGSL_MAIN = `
#ifdef CITY_FACADE
{
  let fcGn = normalize(normalW);
  let fcWall = 1.0 - step(0.5, abs(fcGn.y));
  let fcRoof = step(0.5, fcGn.y);
  let fcDir = fcGn.xz / max(length(fcGn.xz), 1e-4);
  let fcTan = vec2f(-fcDir.y, fcDir.x);
  let fcWp = fragmentInputs.vPositionW.xz;
  let fcU = dot(fcWp, fcTan);
  let fcIdv = textureSampleLevel(fcId, fcIdSampler, (fcWp - fcDir * (uniforms.fcB.y * fcWall) - uniforms.fcA.xy) * uniforms.fcA.zw, 0.0);
  let fcHas = step(0.5 / 255.0, fcIdv.a);
  let fcSeed = fcIdv.r;
  let fcStyle = floor(fcIdv.g * 4.0);
  let fcH = fragmentInputs.vPositionW.y - (fcIdv.b * 127.5 - 16.0);
  let fcTop = fcIdv.a * 255.0;
  let fcDist = length(fragmentInputs.vPositionW - scene.vEyePosition.xyz);
  let fcFar = smoothstep(110.0, 300.0, fcDist);

  var fcSp = vec4f(2.4, 0.84, 3.6, 5.5);
  var fcSq = vec4f(0.12, 0.88, 0.55, 1.0);
  if (fcStyle > 0.5) { fcSp = vec4f(3.0, 0.56, 3.4, 4.5); fcSq = vec4f(0.22, 0.78, 0.45, 1.0); }
  if (fcStyle > 1.5) { fcSp = vec4f(6.0, 0.42, 5.0, 0.0); fcSq = vec4f(0.5, 0.9, 0.2, 0.0); }
  if (fcStyle > 2.5) { fcSp = vec4f(3.2, 0.46, 3.2, 3.8); fcSq = vec4f(0.2, 0.8, 0.5, 1.0); }

  let fcUv = mix(vec2f(fcU, fcH), fcWp, fcRoof) / uniforms.fcC.x + vec2f(fcSeed * 7.13, fract(fcSeed * 3.71) * 5.0);
  let fcWallC = pow(textureSample(fcDiff, fcDiffSampler, fcUv).rgb, vec3f(2.2));
  let fcAo = mix(1.0, textureSample(fcArm, fcArmSampler, fcUv).r, 0.85);
  let fcNm = textureSample(fcNor, fcNorSampler, fcUv).xy * 2.0 - 1.0;

  let fcCu = fcU / fcSp.x;
  let fcCell = floor(fcCu);
  let fcFu = fcCu - fcCell;
  let fcM = (1.0 - fcSp.y) * 0.5;
  let fcFf = (fcH - fcSp.w) / fcSp.z;
  let fcFloor = floor(fcFf);
  let fcFv = fcFf - fcFloor;
  let fcUpper = step(0.0, fcH - fcSp.w);
  let fcMe = mix(0.06, fcM, fcUpper);
  let fcIn = fcWp - fcDir * uniforms.fcB.y - uniforms.fcA.xy;
  let fcEa = textureSampleLevel(fcId, fcIdSampler, (fcIn + fcTan * ((fcCell + fcMe) * fcSp.x - fcU)) * uniforms.fcA.zw, 0.0);
  let fcEb = textureSampleLevel(fcId, fcIdSampler, (fcIn + fcTan * ((fcCell + 1.0 - fcMe) * fcSp.x - fcU)) * uniforms.fcA.zw, 0.0);
  let fcWhole = step(0.5 / 255.0, min(fcEa.a, fcEb.a)) * step(max(abs(fcEa.r - fcSeed), abs(fcEb.r - fcSeed)), 0.5 / 255.0);
  let fcGate = fcHas * fcWall * (1.0 - step(fcTop - 1.2, fcH)) * mix(fcWhole, 1.0, fcFar);
  let fcRnd = fcHash2(vec2f(fcCell + fcSeed * 97.0, fcFloor + fcSeed * 31.0));
  let fcInU = step(fcM, fcFu) - step(1.0 - fcM, fcFu);
  let fcInV = step(fcSq.x, fcFv) - step(fcSq.y, fcFv);
  let fcWinUp = fcInU * fcInV * fcUpper;
  let fcShop = (step(0.06, fcFu) - step(0.94, fcFu)) * (step(0.55, fcH) - step(fcSp.w - 0.9, fcH)) * (1.0 - fcUpper) * fcSq.w;
  var fcWin = (fcWinUp + fcShop) * fcGate;
  let fcM2 = fcM - 0.04;
  let fcFrameBox = (step(fcM2, fcFu) - step(1.0 - fcM2, fcFu)) * (step(fcSq.x - 0.05, fcFv) - step(fcSq.y + 0.05, fcFv)) * fcUpper * fcGate;
  var fcFrame = clamp(fcFrameBox - fcWin, 0.0, 1.0);
  let fcCov = fcSp.y * (fcSq.y - fcSq.x) * fcGate;
  fcWin = mix(fcWin, fcCov, fcFar);
  fcFrame = fcFrame * (1.0 - fcFar);

  let fcK = fcHash2(vec2f(fcSeed * 251.0, 3.0)) - 0.5;
  let fcBright = 0.86 + 0.28 * fcHash2(vec2f(fcSeed * 251.0, 17.0));
  let fcTint = vec3f(1.0 + fcK * uniforms.fcC.y, 1.0, 1.0 - fcK * uniforms.fcC.y) * fcBright;
  let fcP = floor(fcHash2(vec2f(fcSeed * 251.0, 7.0)) * 6.0);
  var fcPal = vec3f(0.80, 0.74, 0.62);
  if (fcP > 0.5) { fcPal = vec3f(0.87, 0.84, 0.77); }
  if (fcP > 1.5) { fcPal = vec3f(0.71, 0.71, 0.70); }
  if (fcP > 2.5) { fcPal = vec3f(0.78, 0.55, 0.42); }
  if (fcP > 3.5) { fcPal = vec3f(0.84, 0.71, 0.47); }
  if (fcP > 4.5) { fcPal = vec3f(0.64, 0.69, 0.74); }
  if (uniforms.fcB.z > 0.5) {
    if (fcStyle > 2.5) {
      fcPal = vec3f(0.80, 0.60, 0.30);
      if (fcP > 0.5) { fcPal = vec3f(0.88, 0.68, 0.22); }
      if (fcP > 1.5) { fcPal = vec3f(0.62, 0.30, 0.20); }
      if (fcP > 2.5) { fcPal = vec3f(0.86, 0.58, 0.50); }
      if (fcP > 3.5) { fcPal = vec3f(0.90, 0.82, 0.52); }
      if (fcP > 4.5) { fcPal = vec3f(0.88, 0.83, 0.70); }
    } else {
      fcPal = vec3f(0.88, 0.83, 0.70);
      if (fcP > 0.5) { fcPal = vec3f(0.82, 0.72, 0.55); }
      if (fcP > 1.5) { fcPal = vec3f(0.72, 0.72, 0.70); }
      if (fcP > 2.5) { fcPal = vec3f(0.84, 0.70, 0.45); }
      if (fcP > 3.5) { fcPal = vec3f(0.90, 0.86, 0.76); }
      if (fcP > 4.5) { fcPal = vec3f(0.78, 0.74, 0.64); }
    }
  }
  let fcWl = dot(fcWallC, vec3f(0.2126, 0.7152, 0.0722));
  let fcPlaster = pow(fcPal, vec3f(2.2)) * clamp(mix(1.0, fcWl / max(uniforms.fcC.w, 0.01), 0.6), 0.5, 1.5) * fcBright;
  var fcBase = mix(fcWallC * fcTint, fcPlaster, uniforms.fcC.z) * fcAo;
  let fcLum = dot(fcBase, vec3f(0.3, 0.55, 0.15));
  fcBase = mix(fcBase, vec3f(fcLum) * 0.55, fcRoof * 0.8);
  let fcRf = mix(vec3f(0.035, 0.035, 0.04), vec3f(0.10, 0.30, 0.22), step(0.7, fcHash2(vec2f(fcSeed * 251.0, 31.0))));
  fcBase = mix(fcBase, fcRf, fcRoof * uniforms.fcB.z);
  fcBase = fcBase * (1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.7, fcH)) * fcWall * fcHas);
  let fcNear = 1.0 - fcFar;
  let fcWv = clamp((fcFv - fcSq.x) / (fcSq.y - fcSq.x), 0.0, 1.0);
  let fcR2 = fcHash2(vec2f(fcCell * 3.1 + fcSeed * 41.0, fcFloor * 1.3 + 2.0));
  let fcR3 = fcHash2(vec2f(fcCell * 0.7 + fcSeed * 17.0, fcFloor * 5.1 + 8.0));
  let fcFrameC = mix(vec3f(0.03), vec3f(0.6, 0.59, 0.56), step(0.4, fcHash2(vec2f(fcSeed * 251.0, 23.0))));
  let fcBandU = (step(fcM2 - 0.03, fcFu) - step(1.0 - fcM2 + 0.03, fcFu)) * fcUpper * fcGate * fcNear;
  let fcSill = fcBandU * (step(fcSq.x - 0.1, fcFv) - step(fcSq.x - 0.05, fcFv));
  let fcLintel = fcBandU * (step(fcSq.y + 0.05, fcFv) - step(fcSq.y + 0.1, fcFv)) * (1.0 - uniforms.fcC.z);
  let fcWide = step(1.5, fcSp.x * fcSp.y);
  let fcBars = max((1.0 - step(0.016, abs(fcFu - 0.5))) * fcWide, 1.0 - step(0.025, abs(fcWv - 0.74))) * fcWinUp * fcGate * fcNear;
  let fcBlind = step(fcR2, 0.4) * step(1.0 - 0.7 * fcR3, fcWv) * fcWinUp;
  var fcGlassC = vec3f(0.02, 0.026, 0.034) * (0.8 + 0.5 * fcRnd);
  fcGlassC = mix(fcGlassC, vec3f(0.3, 0.28, 0.24) * (0.7 + 0.6 * fcR3), fcBlind * fcNear);
  fcGlassC = fcGlassC * (1.0 - 0.6 * smoothstep(0.8, 1.0, fcWv) * fcWinUp * fcNear);
  fcBase = mix(fcBase, vec3f(0.42, 0.41, 0.38), clamp(fcSill + fcLintel, 0.0, 1.0));
  fcBase = mix(fcBase, fcFrameC, fcFrame);
  fcBase = mix(fcBase, fcGlassC, fcWin);
  let fcShopN = fcShop * fcGate * fcNear;
  let fcShopV = clamp((fcH - 0.55) / max(fcSp.w - 1.45, 0.5), 0.0, 1.0);
  let fcR4 = fcHash2(vec2f(fcCell * 2.3 + fcSeed * 7.0, 19.0));
  fcBase = mix(fcBase, vec3f(0.1, 0.085, 0.07) * (0.7 + 0.9 * fcR4), fcShopN * (1.0 - smoothstep(0.7, 1.0, fcShopV) * 0.6));
  let fcBars2 = max(fcBars, fcShopN * max(1.0 - step(0.012, abs(fcFu - 0.5)), 1.0 - step(0.02, abs(fcShopV - 0.8))));
  let fcFascia = (step(0.02, fcFu) - step(0.98, fcFu)) * (step(fcSp.w - 0.85, fcH) - step(fcSp.w - 0.3, fcH)) * (1.0 - fcUpper) * fcSq.w * fcGate * fcNear;
  let fcR5 = fcHash2(vec2f(fcCell * 1.9 + fcSeed * 3.0, 29.0));
  var fcFasC = vec3f(0.03, 0.1, 0.06);
  if (fcR5 > 0.25) { fcFasC = vec3f(0.22, 0.035, 0.04); }
  if (fcR5 > 0.5) { fcFasC = vec3f(0.025, 0.05, 0.14); }
  if (fcR5 > 0.75) { fcFasC = vec3f(0.5, 0.46, 0.38); }
  fcBase = mix(fcBase, fcFasC, fcFascia);
  fcBase = mix(fcBase, fcFrameC, fcBars2);
  surfaceAlbedo = fcBase;
  fcGlass = fcWin;
  let fcPerturb = mix(vec3f(fcTan.x * fcNm.x, fcNm.y, fcTan.y * fcNm.x), vec3f(fcNm.x, 0.0, fcNm.y), fcRoof);
  normalW = normalize(normalW + fcPerturb * 0.7 * (1.0 - fcWin));

#ifdef CITY_NIGHT
  let fcShare = clamp(fcSq.z * uniforms.fcE.y, 0.0, 1.0);
  let fcShopZ = fcShop * fcGate;
  let fcLit = mix(step(fcRnd, fcShare), step(fcRnd, 0.5), fcShopZ);
  let fcMix = fcHash2(vec2f(fcCell * 1.7 + fcSeed * 13.0, fcFloor * 2.3 + 5.0));
  var fcCol = vec3f(1.0, 0.7, 0.38);
  if (fcMix > 0.55) { fcCol = vec3f(1.0, 0.9, 0.72); }
  if (fcMix > 0.8) { fcCol = vec3f(0.62, 0.78, 1.0); }
  var fcInt = 1.1 + 2.2 * fcHash2(vec2f(fcFloor + fcSeed * 5.0, fcCell * 0.37 + 9.0));
  let fcTv = step(fcHash2(vec2f(fcCell * 2.9 + fcSeed * 5.0, fcFloor * 4.1 + 1.0)), 0.03) * (1.0 - fcShopZ);
  let fcFl = 0.5 + 0.5 * sin(uniforms.fcE.z * (5.0 + 9.0 * fcR3) + fcR2 * 40.0) * (0.6 + 0.4 * sin(uniforms.fcE.z * 1.7 + fcR3 * 17.0));
  fcCol = mix(fcCol, vec3f(0.2, 0.4, 1.0), fcTv);
  fcInt = mix(fcInt, 0.5 + 2.4 * fcFl, fcTv);
  fcCol = mix(fcCol, vec3f(1.0, 0.82, 0.55), fcShopZ * 0.6);
  fcInt = fcInt * 0.32 * (1.0 + 0.3 * fcShopZ);
  fcEmit = fcCol * fcInt * mix(fcWin * fcLit, fcCov * fcShare * 0.6, fcFar) * uniforms.fcB.x;
  let fcLs = textureSampleLevel(fcLamp, fcLampSampler, (fcWp + fcDir * 0.8 - uniforms.fcD.xy) * uniforms.fcD.zw, 0.0).rgb;
  fcEmit = fcEmit + fcBase * fcLs * fcLs * ${LAMP_MAP_RANGE.toFixed(1)} * uniforms.fcE.x * (1.0 - smoothstep(0.4, 7.5, fcH)) * fcWall * fcHas * (1.0 - 0.8 * fcWin) * 0.9;
#else
  let fcLit = step(fcRnd, fcSq.z);
  let fcMix = fcHash2(vec2f(fcCell * 1.7 + fcSeed * 13.0, fcFloor * 2.3 + 5.0));
  let fcCol = mix(vec3f(1.0, 0.7, 0.38), vec3f(0.62, 0.78, 1.0), step(0.72, fcMix));
  let fcInt = 1.1 + 2.2 * fcHash2(vec2f(fcFloor + fcSeed * 5.0, fcCell * 0.37 + 9.0));
  fcEmit = fcCol * fcInt * mix(fcWin * fcLit, fcCov * fcSq.z * 0.6, fcFar) * uniforms.fcB.x;
#endif
}
#endif
`;

export class CityFacadePlugin extends MaterialPluginBase {
  private textures: FacadeTextures | null = null;
  private idTexture: BaseTexture | null = null;
  /** xz origin and 1 / extent (metres) of the id raster. */
  private readonly frame = [0, 0, 1, 1];
  private step = 0.75;
  /** 0 = day, 1 = night: scales the lit windows' emissive. */
  night = 0;
  /** Night map: the shared lamp light map hub (null on day maps), and the theme's window lit share. */
  private hub: NightLightHub | null = null;
  private litScale = 1;
  /** Seconds, drives the flickering TV windows (set once per frame by CityRender). */
  time = 0;

  constructor(
    material: Material,
    private readonly options: FacadeOptions,
  ) {
    super(material, "CityFacade", 210, { CITY_FACADE: false, CITY_NIGHT: false });
    this._enable(true);
  }

  setTextures(
    t: FacadeTextures,
    id: BaseTexture,
    raster: { originX: number; originZ: number; width: number; height: number; texel: number },
  ): void {
    this.textures = t;
    this.idTexture = id;
    this.frame[0] = raster.originX;
    this.frame[1] = raster.originZ;
    this.frame[2] = 1 / (raster.width * raster.texel);
    this.frame[3] = 1 / (raster.height * raster.texel);
    this.step = 0.75 * raster.texel;
    this.markAllDefinesAsDirty();
  }

  /** Night map: windows follow `litShare` (0..1; the per-style shares are scaled so their mean equals it), and the walls
   *  catch the hub's lamp light. Call before the material first renders: it changes the shader. */
  attachNight(hub: NightLightHub, litShare: number): void {
    this.hub = hub;
    this.litScale = litShare / MEAN_STYLE_SHARE;
    this.markAllDefinesAsDirty();
  }

  override getClassName(): string {
    return "CityFacadePlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    const d = defines as unknown as Record<string, unknown>;
    d.CITY_FACADE = this.textures !== null;
    d.CITY_NIGHT = this.textures !== null && this.hub !== null;
  }

  private all(): BaseTexture[] {
    const t = this.textures;
    return t && this.idTexture
      ? [t.diffuse, t.normal, t.arm, this.idTexture, ...(this.hub ? [this.hub.texture] : [])]
      : [];
  }

  override isReadyForSubMesh(): boolean {
    return this.textures !== null && this.all().every((t) => t.isReady());
  }

  override hasTexture(texture: BaseTexture): boolean {
    return this.all().includes(texture);
  }

  override getActiveTextures(activeTextures: BaseTexture[]): void {
    activeTextures.push(...this.all());
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(...SAMPLERS);
    if (this.hub) samplers.push("fcLamp");
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; vertex: string; fragment: string } {
    const ubo = [
      { name: "fcA", size: 4, type: "vec4" },
      { name: "fcB", size: 4, type: "vec4" },
      { name: "fcC", size: 4, type: "vec4" },
    ];
    let fragment = "#ifdef CITY_FACADE\nuniform vec4 fcA;\nuniform vec4 fcB;\nuniform vec4 fcC;\n#endif";
    if (this.hub) {
      ubo.push({ name: "fcD", size: 4, type: "vec4" }, { name: "fcE", size: 4, type: "vec4" });
      fragment += "\n#ifdef CITY_NIGHT\nuniform vec4 fcD;\nuniform vec4 fcE;\n#endif";
    }
    return { ubo, vertex: "", fragment };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    if (!this.textures) return;
    const t = this.all();
    t.forEach((tex, i) => uniformBuffer.setTexture(i < SAMPLERS.length ? SAMPLERS[i]! : "fcLamp", tex));
    const hub = this.hub;
    if (hub) {
      uniformBuffer.updateFloat4("fcD", hub.frame.originX, hub.frame.originZ, hub.frame.invWidth, hub.frame.invHeight);
      uniformBuffer.updateFloat4("fcE", hub.level, this.litScale, this.time, 0);
    }
    uniformBuffer.updateFloat4("fcA", this.frame[0]!, this.frame[1]!, this.frame[2]!, this.frame[3]!);
    uniformBuffer.updateFloat4("fcB", this.night, this.step, this.options.stockholm ? 1 : 0, 0);
    uniformBuffer.updateFloat4(
      "fcC",
      this.options.tile,
      this.options.tint,
      this.options.palette ? 1 : 0,
      this.options.meanLum ?? 0.25,
    );
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFS : GLSL_DEFS,
      CUSTOM_FRAGMENT_UPDATE_ALPHA: wgsl ? WGSL_MAIN : GLSL_MAIN,
      CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS: `#ifdef CITY_FACADE\nmetallicRoughness.g = mix(metallicRoughness.g, 0.07, fcGlass);\n#endif`,
      CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: wgsl
        ? `#ifdef CITY_FACADE\nfinalEmissive = finalEmissive + fcEmit;\n#endif`
        : `#ifdef CITY_FACADE\nfinalEmissive += fcEmit;\n#endif`,
    };
  }
}

// ------------------------------------------------------------------------------------------------ landmark surfaces
// LandmarkSurfacePlugin: the texture look of the hand-modelled landmarks (src/scenery/Landmarks.ts). Like the facade
// plugin it needs no UVs and no vertex colours: walls sample the texture with (distance along the wall, height), roofs
// with world xz, and a tint multiplies it. mode 0 = the texture's own colour times `tint` (brick); mode 1 = the texture
// as greyscale detail (divided by its mean luminance) times `tint` (render, stone). Windows, trim and roofs are real
// geometry of other materials. No extra varyings. Samplers lmDiff, lmNor, lmArm; uniforms lmA (tile, mode, mean
// luminance), lmB (tint rgb).
const LM_GLSL_DEFS = `
#ifdef LM_SURF
uniform sampler2D lmDiff;
uniform sampler2D lmNor;
uniform sampler2D lmArm;
#endif
`;
const LM_WGSL_DEFS = `
#ifdef LM_SURF
var lmDiffSampler: sampler;
var lmDiff: texture_2d<f32>;
var lmNorSampler: sampler;
var lmNor: texture_2d<f32>;
var lmArmSampler: sampler;
var lmArm: texture_2d<f32>;
#endif
`;
const LM_GLSL_MAIN = `
#ifdef LM_SURF
{
  vec3 lmGn = normalize(normalW);
  float lmRoof = step(0.5, lmGn.y);
  vec2 lmDir = lmGn.xz / max(length(lmGn.xz), 1e-4);
  vec2 lmTan = vec2(-lmDir.y, lmDir.x);
  vec2 lmWp = vPositionW.xz;
  vec2 lmUv = mix(vec2(dot(lmWp, lmTan), vPositionW.y), lmWp, lmRoof) / lmA.x;
  vec3 lmC = pow(texture2D(lmDiff, lmUv).rgb, vec3(2.2));
  float lmAo = mix(1.0, texture2D(lmArm, lmUv).r, 0.8);
  vec2 lmNm = texture2D(lmNor, lmUv).xy * 2.0 - 1.0;
  float lmL = dot(lmC, vec3(0.2126, 0.7152, 0.0722));
  vec3 lmPlaster = lmB.rgb * clamp(mix(1.0, lmL / max(lmA.z, 0.01), 0.6), 0.5, 1.5);
  surfaceAlbedo = mix(lmC * lmB.rgb, lmPlaster, lmA.y) * lmAo;
  vec3 lmP = mix(vec3(lmTan.x * lmNm.x, lmNm.y, lmTan.y * lmNm.x), vec3(lmNm.x, 0.0, lmNm.y), lmRoof);
  normalW = normalize(normalW + lmP * 0.6);
}
#endif
`;
const LM_WGSL_MAIN = `
#ifdef LM_SURF
{
  let lmGn = normalize(normalW);
  let lmRoof = step(0.5, lmGn.y);
  let lmDir = lmGn.xz / max(length(lmGn.xz), 1e-4);
  let lmTan = vec2f(-lmDir.y, lmDir.x);
  let lmWp = fragmentInputs.vPositionW.xz;
  let lmUv = mix(vec2f(dot(lmWp, lmTan), fragmentInputs.vPositionW.y), lmWp, lmRoof) / uniforms.lmA.x;
  let lmC = pow(textureSample(lmDiff, lmDiffSampler, lmUv).rgb, vec3f(2.2));
  let lmAo = mix(1.0, textureSample(lmArm, lmArmSampler, lmUv).r, 0.8);
  let lmNm = textureSample(lmNor, lmNorSampler, lmUv).xy * 2.0 - 1.0;
  let lmL = dot(lmC, vec3f(0.2126, 0.7152, 0.0722));
  let lmPlaster = uniforms.lmB.rgb * clamp(mix(1.0, lmL / max(uniforms.lmA.z, 0.01), 0.6), 0.5, 1.5);
  surfaceAlbedo = mix(lmC * uniforms.lmB.rgb, lmPlaster, uniforms.lmA.y) * lmAo;
  let lmP = mix(vec3f(lmTan.x * lmNm.x, lmNm.y, lmTan.y * lmNm.x), vec3f(lmNm.x, 0.0, lmNm.y), lmRoof);
  normalW = normalize(normalW + lmP * 0.6);
}
#endif
`;

export interface LandmarkSurfaceOptions {
  /** Metres per texture repeat. */
  tile: number;
  /** 0: texture colour x tint (brick). 1: greyscale detail x tint (render, stone). */
  mode: 0 | 1;
  /** Mean linear luminance of the texture (mode 1). */
  meanLum: number;
  /** Linear tint. */
  tint: [number, number, number];
}

export class LandmarkSurfacePlugin extends MaterialPluginBase {
  private all: BaseTexture[] = [];

  constructor(
    material: Material,
    private readonly tex: FacadeTextures,
    private readonly opt: LandmarkSurfaceOptions,
  ) {
    super(material, "LandmarkSurface", 211, { LM_SURF: false });
    this.all = [tex.diffuse, tex.normal, tex.arm];
    this._enable(true);
  }

  override getClassName(): string {
    return "LandmarkSurfacePlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    (defines as unknown as Record<string, unknown>).LM_SURF = true;
  }

  override isReadyForSubMesh(): boolean {
    return this.all.every((t) => t.isReady());
  }

  override hasTexture(texture: BaseTexture): boolean {
    return this.all.includes(texture);
  }

  override getActiveTextures(activeTextures: BaseTexture[]): void {
    activeTextures.push(...this.all);
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("lmDiff", "lmNor", "lmArm");
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; vertex: string; fragment: string } {
    return {
      ubo: [
        { name: "lmA", size: 4, type: "vec4" },
        { name: "lmB", size: 4, type: "vec4" },
      ],
      vertex: "",
      fragment: "#ifdef LM_SURF\nuniform vec4 lmA;\nuniform vec4 lmB;\n#endif",
    };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    uniformBuffer.setTexture("lmDiff", this.tex.diffuse);
    uniformBuffer.setTexture("lmNor", this.tex.normal);
    uniformBuffer.setTexture("lmArm", this.tex.arm);
    uniformBuffer.updateFloat4("lmA", this.opt.tile, this.opt.mode, this.opt.meanLum, 0);
    uniformBuffer.updateFloat4("lmB", this.opt.tint[0], this.opt.tint[1], this.opt.tint[2], 0);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? LM_WGSL_DEFS : LM_GLSL_DEFS,
      CUSTOM_FRAGMENT_UPDATE_ALPHA: wgsl ? LM_WGSL_MAIN : LM_GLSL_MAIN,
    };
  }
}
