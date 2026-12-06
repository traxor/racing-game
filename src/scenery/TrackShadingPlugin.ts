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
// Roughness and metalness stay the material's constants (ARM's red channel gives AO, folded into albedo).
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { MAX_TAPER_MARKS, packTaperMarks } from "../track/taperMarks";
import type { TaperMark } from "../track/taperMarks";

export type TerrainSurfaceId = 0 | 1 | 2 | 3; // forest, canyon, grassland, city (paving slabs + worn concrete)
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
  ];
  const decl = (name: string, v: string, type: string): string => (lang === "glsl" ? `const ${type} ${name} = ${v};` : `const ${name}: ${type === "float" ? "f32" : "vec3f"} = ${v};`);
  const vec3 = (t: number[]): string => (lang === "glsl" ? `vec3(${f(t[0]!)},${f(t[1]!)},${f(t[2]!)})` : `vec3f(${f(t[0]!)},${f(t[1]!)},${f(t[2]!)})`);
  return sets
    .map((s, i) => `#if TERRAIN_SURFACE == ${i}\n${decl("TILE_A", f(s.tileA), "float")}\n${decl("TILE_B", f(s.tileB), "float")}\n${decl("SLOPE_LO", f(s.lo), "float")}\n${decl("SLOPE_HI", f(s.hi), "float")}\n${decl("PATCH_T", f(s.patch), "float")}\n${decl("TINT_B", vec3(s.tint), "vec3")}\n#endif`)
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

const SAMPLERS = ["tA_d", "tA_n", "tA_a", "tB_d", "tB_n", "tB_a"] as const;

export class TrackShadingPlugin extends MaterialPluginBase {
  private layers: { a: TerrainLayerTextures; b: TerrainLayerTextures } | null = null;
  private surface: TerrainSurfaceId = 0;
  private chevrons: Float32Array | null = null;

  constructor(material: Material, readonly mode: "terrain" | "variation" | "road") {
    super(material, "TrackShading", 200, {
      TRACK_TERRAIN: false,
      TRACK_VARIATION: false,
      TRACK_ROAD: false,
      TRACK_CHEVRONS: false,
      TERRAIN_SURFACE: 0,
    });
    this._enable(true);
  }

  /** Road mode: chevron markings over these width tapers (none: the shader skips the loop). */
  setTaperMarks(marks: readonly TaperMark[]): void {
    this.chevrons = marks.length ? packTaperMarks(marks) : null;
    this.markAllDefinesAsDirty();
  }

  setRoad(a: TerrainLayerTextures): void {
    this.layers = { a, b: a };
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
    d.TERRAIN_SURFACE = this.surface;
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string; arraySize: number }[]; fragment: string } {
    if (this.mode !== "road") return { ubo: [], fragment: "" };
    return {
      ubo: [{ name: "trackChev", size: 4, type: "vec4", arraySize: MAX_TAPER_MARKS * 3 }],
      fragment: `#ifdef TRACK_CHEVRONS\nuniform vec4 trackChev[${MAX_TAPER_MARKS * 3}];\n#endif`,
    };
  }

  private all(): BaseTexture[] {
    if (this.mode === "road") return this.layers ? [this.layers.a.diffuse, this.layers.a.normal, this.layers.a.arm] : [];
    return this.layers ? [this.layers.a.diffuse, this.layers.a.normal, this.layers.a.arm, this.layers.b.diffuse, this.layers.b.normal, this.layers.b.arm] : [];
  }

  override isReadyForSubMesh(): boolean {
    return this.mode === "variation" || (this.layers !== null && this.all().every((t) => t.isReady()));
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
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    if (this.mode === "variation" || !this.layers) return;
    if (this.mode === "road" && this.chevrons) uniformBuffer.updateFloatArray("trackChev", this.chevrons);
    const t = this.all();
    t.forEach((tex, i) => uniformBuffer.setTexture(SAMPLERS[i]!, tex));
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    const lang = wgsl ? "wgsl" : "glsl";
    const noise = wgsl ? WGSL_NOISE : GLSL_NOISE;
    if (this.mode === "variation") {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef TRACK_VARIATION\n${noise}\n#endif`,
        CUSTOM_FRAGMENT_UPDATE_ALPHA: `#ifdef TRACK_VARIATION\n${wgsl ? WGSL_VARIATION : GLSL_VARIATION}\n#endif`,
      };
    }
    if (this.mode === "road") {
      const names = SAMPLERS.slice(0, 3);
      const decl = wgsl ? names.map((n) => `var ${n}Sampler: sampler;\nvar ${n}: texture_2d<f32>;`).join("\n") : names.map((n) => `uniform sampler2D ${n};`).join("\n");
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef TRACK_ROAD\n${decl}\n${noise}\n#endif`,
        CUSTOM_FRAGMENT_UPDATE_ALPHA: `#ifdef TRACK_ROAD\n${wgsl ? WGSL_ROAD : GLSL_ROAD}\n${wgsl ? WGSL_CHEVRONS : GLSL_CHEVRONS}\n#endif`,
      };
    }
    const samplerDecl = wgsl
      ? SAMPLERS.map((n) => `var ${n}Sampler: sampler;\nvar ${n}: texture_2d<f32>;`).join("\n")
      : SAMPLERS.map((n) => `uniform sampler2D ${n};`).join("\n");
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef TRACK_TERRAIN\n${samplerDecl}\n${noise}\n${CONSTS(lang)}\n#endif`,
      CUSTOM_FRAGMENT_UPDATE_ALPHA: `#ifdef TRACK_TERRAIN\n#if TERRAIN_SURFACE == 3\n${wgsl ? WGSL_CITY : GLSL_CITY}\n#else\n${wgsl ? WGSL_TERRAIN : GLSL_TERRAIN}\n#endif\n#endif`,
    };
  }
}
