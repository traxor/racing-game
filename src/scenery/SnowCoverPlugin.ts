// SnowCoverPlugin: PBR material plugin (GLSL + WGSL) that whitens the upward-facing parts of scenery on snow maps:
// conifers, rocks, boulders, logs and dead trees, bushes (and the barriers).
//  - fragment only, after the albedo is known (CUSTOM_FRAGMENT_UPDATE_ALPHA): the cover mask is the world normal's y
//    (`normalW`, so the normal map breaks it up on the bark and rock) plus a two octave value noise of the world
//    position, thresholded smoothly; `surfaceAlbedo` is mixed toward a cool snow white.
//  - NO new varyings, no attributes: it reads `vPositionW` and `normalW`, which every PBR material already has, and one
//    vec4 uniform. WebGPU allows 16 inter-stage varyings and the scenery materials (PBR + CSM + SSAO prepass) sit at the
//    limit: nothing here may add one.
// The shared state's `amount` (0..1) is the live graphics toggle (GraphicsConfig.snowCover); 0 leaves the albedo untouched.
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";

/** Per-scene cover amount shared by every snow-covered material of the scenery. */
export class SnowCoverState {
  constructor(public amount = 1) {}
}

export interface SnowCoverOptions {
  /** Cover strength multiplier for this material (rocks lower than needles, say). Default 1. */
  strength?: number;
  /** World normal y above which snow settles (0.3 = surfaces tilted up to ~72 degrees from vertical start to whiten). */
  threshold?: number;
}

const GLSL_DEFS = `
#ifdef SNOW_COVER
float scHash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float scNoise(vec2 p){ vec2 i=floor(p); vec2 f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(scHash(i),scHash(i+vec2(1.0,0.0)),f.x),mix(scHash(i+vec2(0.0,1.0)),scHash(i+vec2(1.0,1.0)),f.x),f.y); }
#endif
`;
const WGSL_DEFS = `
#ifdef SNOW_COVER
fn scHash(p0: vec2f) -> f32 { var p = fract(p0*vec2f(123.34,456.21)); p = p + dot(p,p+45.32); return fract(p.x*p.y); }
fn scNoise(p: vec2f) -> f32 { let i = floor(p); var f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(scHash(i),scHash(i+vec2f(1.0,0.0)),f.x),mix(scHash(i+vec2f(0.0,1.0)),scHash(i+vec2f(1.0,1.0)),f.x),f.y); }
#endif
`;

const GLSL_MAIN = `
#ifdef SNOW_COVER
if (fSnow.x > 0.001) {
  vec2 scP = vPositionW.xz + vec2(vPositionW.y * 0.9, vPositionW.y * 0.6);
  float scN = scNoise(scP * 1.7) * 0.65 + scNoise(scP * 6.3 + 17.0) * 0.35;
  float scM = smoothstep(0.0, 1.0, clamp((normalW.y + (scN - 0.5) * 0.5 - fSnow.y) / 0.28, 0.0, 1.0)) * fSnow.x;
  surfaceAlbedo = mix(surfaceAlbedo, vec3(0.78, 0.82, 0.9) * (0.92 + 0.08 * scN), scM);
}
#endif
`;
const WGSL_MAIN = `
#ifdef SNOW_COVER
if (uniforms.fSnow.x > 0.001) {
  let scP = fragmentInputs.vPositionW.xz + vec2f(fragmentInputs.vPositionW.y * 0.9, fragmentInputs.vPositionW.y * 0.6);
  let scN = scNoise(scP * 1.7) * 0.65 + scNoise(scP * 6.3 + 17.0) * 0.35;
  let scM = smoothstep(0.0, 1.0, clamp((normalW.y + (scN - 0.5) * 0.5 - uniforms.fSnow.y) / 0.28, 0.0, 1.0)) * uniforms.fSnow.x;
  surfaceAlbedo = mix(surfaceAlbedo, vec3f(0.78, 0.82, 0.9) * (0.92 + 0.08 * scN), scM);
}
#endif
`;

export class SnowCoverPlugin extends MaterialPluginBase {
  constructor(
    material: Material,
    private readonly state: SnowCoverState,
    private readonly options: SnowCoverOptions = {},
  ) {
    super(material, "SnowCover", 230, { SNOW_COVER: false });
    this._enable(true);
  }

  override getClassName(): string {
    return "SnowCoverPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    (defines as unknown as Record<string, unknown>).SNOW_COVER = true;
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; vertex: string; fragment: string } {
    return {
      ubo: [{ name: "fSnow", size: 4, type: "vec4" }],
      vertex: "",
      fragment: "#ifdef SNOW_COVER\nuniform vec4 fSnow;\n#endif",
    };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    uniformBuffer.updateFloat4(
      "fSnow",
      this.state.amount * (this.options.strength ?? 1),
      this.options.threshold ?? 0.3,
      0,
      0,
    );
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFS : GLSL_DEFS,
      CUSTOM_FRAGMENT_UPDATE_ALPHA: wgsl ? WGSL_MAIN : GLSL_MAIN,
    };
  }
}
