// OccluderFadePlugin: fades scenery (trees, rocks) that sits between the chase camera and the car, for the
// camera only. Screen-door (dithered) discard in the main view's fragment shader: the objects keep their
// colliders, and their shadows stay (the shadow map uses its own depth shader, not this material code).
//
// Pure world-space test against a capsule from the car (focus) to the camera: no extra varyings or vertex
// attributes (PBR + CSM + the SSAO prepass are at WebGPU's 16 inter-stage varying limit), only two vec4
// uniforms. GLSL + WGSL.
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";

/** Shared per-scene state: written once per frame (Scenery.setCameraFade), read by every plugin when binding. */
export class OccluderFadeState {
  /** Focus point on the car (x, y, z) and the capsule radius (w), metres. */
  readonly a = new Float32Array([0, 0, 0, 2.6]);
  /** Camera position (x, y, z) and enabled flag (w: 1 on, 0 off). */
  readonly b = new Float32Array([0, 0, 0, 0]);
}

/** Max share of the fragments discarded at the capsule core: a faint ghost of the object stays visible. */
const MAX_FADE = "0.85";

const GLSL = `
#ifdef OCC_FADE
if (occB.w > 0.5) {
  vec3 occAB = occB.xyz - occA.xyz;
  float occT = clamp(dot(vPositionW - occA.xyz, occAB) / max(dot(occAB, occAB), 1e-4), 0.0, 1.0);
  float occD = length(vPositionW - (occA.xyz + occAB * occT));
  // full strength along the line of sight, tapered right at the car so nothing just behind it fades
  float occF = (1.0 - smoothstep(occA.w * 0.55, occA.w, occD)) * smoothstep(0.06, 0.25, occT);
  float occN = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (occN < occF * ${MAX_FADE}) { discard; }
}
#endif
`;

const WGSL = `
#ifdef OCC_FADE
if (uniforms.occB.w > 0.5) {
  let occAB = uniforms.occB.xyz - uniforms.occA.xyz;
  let occT = clamp(dot(fragmentInputs.vPositionW - uniforms.occA.xyz, occAB) / max(dot(occAB, occAB), 1e-4), 0.0, 1.0);
  let occD = length(fragmentInputs.vPositionW - (uniforms.occA.xyz + occAB * occT));
  let occF = (1.0 - smoothstep(uniforms.occA.w * 0.55, uniforms.occA.w, occD)) * smoothstep(0.06, 0.25, occT);
  let occN = fract(52.9829189 * fract(dot(fragmentInputs.position.xy, vec2f(0.06711056, 0.00583715))));
  if (occN < occF * ${MAX_FADE}) { discard; }
}
#endif
`;

export class OccluderFadePlugin extends MaterialPluginBase {
  constructor(
    material: Material,
    private readonly state: OccluderFadeState,
  ) {
    super(material, "OccluderFade", 210, { OCC_FADE: false });
    this._enable(true);
  }

  override getClassName(): string {
    return "OccluderFadePlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    (defines as unknown as Record<string, unknown>).OCC_FADE = true;
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return {
      ubo: [
        { name: "occA", size: 4, type: "vec4" },
        { name: "occB", size: 4, type: "vec4" },
      ],
      fragment: "#ifdef OCC_FADE\nuniform vec4 occA;\nuniform vec4 occB;\n#endif",
    };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    const { a, b } = this.state;
    uniformBuffer.updateFloat4("occA", a[0]!, a[1]!, a[2]!, a[3]!);
    uniformBuffer.updateFloat4("occB", b[0]!, b[1]!, b[2]!, b[3]!);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    return { CUSTOM_FRAGMENT_MAIN_BEGIN: shaderLanguage === ShaderLanguage.WGSL ? WGSL : GLSL };
  }
}
