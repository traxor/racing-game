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
// Samplers: fcDiff, fcNor, fcArm, fcId. Uniforms: 3 vec4 (fcA id raster frame, fcB night + step, fcC tile + tint).
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";

export interface FacadeTextures {
  diffuse: BaseTexture;
  normal: BaseTexture;
  arm: BaseTexture;
}

export interface FacadeOptions {
  /** Metres per texture repeat on the wall. */
  tile: number;
  /** Per-building colour variation amplitude (0.3 = about +-15%). */
  tint: number;
}

const SAMPLERS = ["fcDiff", "fcNor", "fcArm", "fcId"] as const;

const GLSL_DEFS = `
#ifdef CITY_FACADE
uniform sampler2D fcDiff;
uniform sampler2D fcNor;
uniform sampler2D fcArm;
uniform sampler2D fcId;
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

  // per-building tint (hue + brightness from the seed)
  vec3 fcTint = 1.0 + (vec3(fcHash2(vec2(fcSeed * 251.0, 3.0)), fcHash2(vec2(fcSeed * 251.0, 7.0)), fcHash2(vec2(fcSeed * 251.0, 11.0))) - 0.5) * fcC.y;
  fcTint *= 0.82 + 0.34 * fcHash2(vec2(fcSeed * 251.0, 17.0));
  vec3 fcBase = fcWallC * fcTint * fcAo;
  // roofs: dark, desaturated; a darker plinth on the ground floor
  float fcLum = dot(fcBase, vec3(0.3, 0.55, 0.15));
  fcBase = mix(fcBase, vec3(fcLum) * 0.55, fcRoof * 0.8);
  fcBase *= 1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.7, fcH)) * fcWall * fcHas;
  vec3 fcGlassC = vec3(0.012, 0.02, 0.03) + vec3(0.01, 0.015, 0.02) * fcRnd;
  fcBase = mix(fcBase, vec3(0.035), fcFrame);
  fcBase = mix(fcBase, fcGlassC, fcWin);
  surfaceAlbedo = fcBase;
  fcGlass = fcWin;
  vec3 fcPerturb = mix(vec3(fcTan.x * fcNm.x, fcNm.y, fcTan.y * fcNm.x), vec3(fcNm.x, 0.0, fcNm.y), fcRoof);
  normalW = normalize(normalW + fcPerturb * 0.7 * (1.0 - fcWin));

  // night: a seeded share of the windows is lit, warm or cool, never flat
  float fcLit = step(fcRnd, fcSq.z);
  float fcMix = fcHash2(vec2(fcCell * 1.7 + fcSeed * 13.0, fcFloor * 2.3 + 5.0));
  vec3 fcCol = mix(vec3(1.0, 0.7, 0.38), vec3(0.62, 0.78, 1.0), step(0.72, fcMix));
  float fcInt = 1.1 + 2.2 * fcHash2(vec2(fcFloor + fcSeed * 5.0, fcCell * 0.37 + 9.0));
  fcEmit = fcCol * fcInt * mix(fcWin * fcLit, fcCov * fcSq.z * 0.6, fcFar) * fcB.x;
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
  let fcGate = fcHas * fcWall * (1.0 - step(fcTop - 1.2, fcH));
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

  var fcTint = 1.0 + (vec3f(fcHash2(vec2f(fcSeed * 251.0, 3.0)), fcHash2(vec2f(fcSeed * 251.0, 7.0)), fcHash2(vec2f(fcSeed * 251.0, 11.0))) - 0.5) * uniforms.fcC.y;
  fcTint = fcTint * (0.82 + 0.34 * fcHash2(vec2f(fcSeed * 251.0, 17.0)));
  var fcBase = fcWallC * fcTint * fcAo;
  let fcLum = dot(fcBase, vec3f(0.3, 0.55, 0.15));
  fcBase = mix(fcBase, vec3f(fcLum) * 0.55, fcRoof * 0.8);
  fcBase = fcBase * (1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.7, fcH)) * fcWall * fcHas);
  let fcGlassC = vec3f(0.012, 0.02, 0.03) + vec3f(0.01, 0.015, 0.02) * fcRnd;
  fcBase = mix(fcBase, vec3f(0.035), fcFrame);
  fcBase = mix(fcBase, fcGlassC, fcWin);
  surfaceAlbedo = fcBase;
  fcGlass = fcWin;
  let fcPerturb = mix(vec3f(fcTan.x * fcNm.x, fcNm.y, fcTan.y * fcNm.x), vec3f(fcNm.x, 0.0, fcNm.y), fcRoof);
  normalW = normalize(normalW + fcPerturb * 0.7 * (1.0 - fcWin));

  let fcLit = step(fcRnd, fcSq.z);
  let fcMix = fcHash2(vec2f(fcCell * 1.7 + fcSeed * 13.0, fcFloor * 2.3 + 5.0));
  let fcCol = mix(vec3f(1.0, 0.7, 0.38), vec3f(0.62, 0.78, 1.0), step(0.72, fcMix));
  let fcInt = 1.1 + 2.2 * fcHash2(vec2f(fcFloor + fcSeed * 5.0, fcCell * 0.37 + 9.0));
  fcEmit = fcCol * fcInt * mix(fcWin * fcLit, fcCov * fcSq.z * 0.6, fcFar) * uniforms.fcB.x;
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

  constructor(
    material: Material,
    private readonly options: FacadeOptions,
  ) {
    super(material, "CityFacade", 210, { CITY_FACADE: false });
    this._enable(true);
  }

  setTextures(t: FacadeTextures, id: BaseTexture, raster: { originX: number; originZ: number; width: number; height: number; texel: number }): void {
    this.textures = t;
    this.idTexture = id;
    this.frame[0] = raster.originX;
    this.frame[1] = raster.originZ;
    this.frame[2] = 1 / (raster.width * raster.texel);
    this.frame[3] = 1 / (raster.height * raster.texel);
    this.step = 0.75 * raster.texel;
    this.markAllDefinesAsDirty();
  }

  override getClassName(): string {
    return "CityFacadePlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    (defines as unknown as Record<string, unknown>).CITY_FACADE = this.textures !== null;
  }

  private all(): BaseTexture[] {
    const t = this.textures;
    return t && this.idTexture ? [t.diffuse, t.normal, t.arm, this.idTexture] : [];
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
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; vertex: string; fragment: string } {
    return {
      ubo: [
        { name: "fcA", size: 4, type: "vec4" },
        { name: "fcB", size: 4, type: "vec4" },
        { name: "fcC", size: 4, type: "vec4" },
      ],
      vertex: "",
      fragment: "#ifdef CITY_FACADE\nuniform vec4 fcA;\nuniform vec4 fcB;\nuniform vec4 fcC;\n#endif",
    };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    if (!this.textures) return;
    const t = this.all();
    t.forEach((tex, i) => uniformBuffer.setTexture(SAMPLERS[i]!, tex));
    uniformBuffer.updateFloat4("fcA", this.frame[0]!, this.frame[1]!, this.frame[2]!, this.frame[3]!);
    uniformBuffer.updateFloat4("fcB", this.night, this.step, 0, 0);
    uniformBuffer.updateFloat4("fcC", this.options.tile, this.options.tint, 0, 0);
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
