// CarPaintPlugin: metallic-flake paint as a PBR material plugin (GLSL + WGSL).
// Flakes are cells of a 3D hash grid in the OBJECT space of the car mesh (so they stay on the body as the car
// moves). Each cell gets a random tangent-plane direction that jitters the BASE layer normal (`normalW`) and a
// random brightness. The clear coat reads `geometricNormalW`, which we leave alone, so the lacquer stays smooth
// over the glittering base: a real two-layer look. The flake amplitude fades out with the pixel footprint
// (fwidth of the cell coordinate) so far away paint averages to a plain metallic colour instead of shimmering.
// No new varyings: everything comes from vPositionW + two uniforms.
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { Scene } from "@babylonjs/core/scene";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";

export interface FlakeParams {
  size: number; // m, cell edge
  normal: number; // normal jitter amplitude
  sparkle: number; // albedo modulation
  fadeStart: number; // cells per pixel where the fade begins
  fadeEnd: number; // ... and where no flakes are left
}

const GLSL_DEFS = `
#ifdef CAR_FLAKE
vec3 cpHash(vec3 p){ p=fract(p*vec3(0.1031,0.1030,0.0973)); p+=dot(p,p.yxz+33.33); return fract((p.xxy+p.yxx)*p.zyx); }
#endif
`;
const WGSL_DEFS = `
#ifdef CAR_FLAKE
fn cpHash(p0: vec3f) -> vec3f { var p = fract(p0*vec3f(0.1031,0.1030,0.0973)); p = p + dot(p,p.yxz+33.33); return fract((p.xxy+p.yxx)*p.zyx); }
#endif
`;

// Spawn-protection shimmer (v28): a cool blue-white fresnel emissive added to the emissive term (before the final composition). One uniform (carShield.x
// = strength 0..1, 0 = off), no varyings, always compiled (CAR_SHIELD) so a value change never recompiles.
const GLSL_SHIELD = `
#ifdef CAR_SHIELD
if (carShield.x > 0.001) {
  float csF = pow(1.0 - clamp(abs(dot(normalize(vEyePosition.xyz - vPositionW), normalW)), 0.0, 1.0), 2.0);
  finalEmissive += vec3(0.35, 0.65, 1.0) * carShield.x * (0.25 + 0.75 * csF) * 0.7;
}
#endif
`;
const WGSL_SHIELD = `
#ifdef CAR_SHIELD
if (uniforms.carShield.x > 0.001) {
  let csF = pow(1.0 - clamp(abs(dot(normalize(scene.vEyePosition.xyz - fragmentInputs.vPositionW), normalW)), 0.0, 1.0), 2.0);
  finalEmissive = finalEmissive + vec3f(0.35, 0.65, 1.0) * uniforms.carShield.x * (0.25 + 0.75 * csF) * 0.7;
}
#endif
`;

const GLSL_BODY = `
#ifdef CAR_FLAKE
{
  vec3 cpP = (carFlakeInv * vec4(vPositionW, 1.0)).xyz / carFlake.x;
  vec3 cpFw = fwidth(cpP);
  float cpAmp = 1.0 - smoothstep(carFlake2.x, carFlake2.y, max(cpFw.x, max(cpFw.y, cpFw.z)));
  vec3 cpH = cpHash(floor(cpP));
  vec3 cpDirO = cpH * 2.0 - 1.0;
  vec3 cpDirW = cpDirO * mat3(carFlakeInv); // object -> world direction (rigid transform: transpose of the inverse)
  cpDirW -= normalW * dot(cpDirW, normalW);
  normalW = normalize(normalW + cpDirW * (carFlake.y * cpAmp));
  surfaceAlbedo *= 1.0 + carFlake.z * cpAmp * (cpH.z * 2.0 - 1.0);
}
#endif
`;
const WGSL_BODY = `
#ifdef CAR_FLAKE
{
  let cpP = (uniforms.carFlakeInv * vec4f(fragmentInputs.vPositionW, 1.0)).xyz / uniforms.carFlake.x;
  let cpFw = fwidth(cpP);
  let cpAmp = 1.0 - smoothstep(uniforms.carFlake2.x, uniforms.carFlake2.y, max(cpFw.x, max(cpFw.y, cpFw.z)));
  let cpH = cpHash(floor(cpP));
  let cpDirO = cpH * 2.0 - 1.0;
  let cpInv3 = mat3x3f(uniforms.carFlakeInv[0].xyz, uniforms.carFlakeInv[1].xyz, uniforms.carFlakeInv[2].xyz);
  var cpDirW = cpDirO * cpInv3;
  cpDirW = cpDirW - normalW * dot(cpDirW, normalW);
  normalW = normalize(normalW + cpDirW * (uniforms.carFlake.y * cpAmp));
  surfaceAlbedo = surfaceAlbedo * (1.0 + uniforms.carFlake.z * cpAmp * (cpH.z * 2.0 - 1.0));
}
#endif
`;

export class CarPaintPlugin extends MaterialPluginBase {
  private readonly inv = new Matrix();
  /** Spawn-protection shimmer strength 0..1 (uniform only: changing it never recompiles). */
  shield = 0;

  constructor(
    material: Material,
    private readonly params: FlakeParams,
  ) {
    super(material, "CarPaint", 220, { CAR_FLAKE: false, CAR_SHIELD: true });
    this.registerForExtraEvents = true; // hardBindForSubMesh
    this._enable(true);
  }

  override getClassName(): string {
    return "CarPaintPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    const d = defines as unknown as Record<string, unknown>;
    d.CAR_FLAKE = this.params.normal > 0 || this.params.sparkle > 0;
    d.CAR_SHIELD = true;
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return {
      ubo: [
        { name: "carFlakeInv", size: 16, type: "mat4" },
        { name: "carFlake", size: 4, type: "vec4" },
        { name: "carFlake2", size: 4, type: "vec4" },
        { name: "carShield", size: 4, type: "vec4" },
      ],
      fragment:
        "#ifdef CAR_FLAKE\nuniform mat4 carFlakeInv;\nuniform vec4 carFlake;\nuniform vec4 carFlake2;\n#endif\nuniform vec4 carShield;",
    };
  }

  /** Runs on every bind (the mesh moves every frame; the regular bindForSubMesh is skipped for a cached material). */
  override hardBindForSubMesh(
    uniformBuffer: UniformBuffer,
    _scene: Scene,
    _engine: AbstractEngine,
    subMesh: SubMesh,
  ): void {
    subMesh.getRenderingMesh().getWorldMatrix().invertToRef(this.inv);
    const p = this.params;
    uniformBuffer.updateMatrix("carFlakeInv", this.inv);
    uniformBuffer.updateFloat4("carFlake", p.size, p.normal, p.sparkle, 0);
    uniformBuffer.updateFloat4("carFlake2", p.fadeStart, p.fadeEnd, 0, 0);
    uniformBuffer.updateFloat4("carShield", this.shield, 0, 0, 0);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFS : GLSL_DEFS,
      CUSTOM_FRAGMENT_UPDATE_ALPHA: wgsl ? WGSL_BODY : GLSL_BODY,
      CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: wgsl ? WGSL_SHIELD : GLSL_SHIELD,
    };
  }
}
