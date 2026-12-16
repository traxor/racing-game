// CarLensPlugin (v35 WP4, docs/PLAN-v35-car-damage.md): the lights and the glass of a damaged car, as a PBR material plugin
// (GLSL + WGSL), one kind per material:
//  * "glass": cracked panes. A procedural crack (radial lines with kinks, a few partial rings, a crushed centre) drawn from the
//    object-space position round a centre per pane; no texture, no varying. Pane = which of the four windows the pixel is on
//    (side panes by the normal's x and the sign of x, front / rear screen by the normal's z).
//  * "lamp": the head lights, the tail lights and their smoked lenses. A lamp's output scales the emissive of its side (x < 0 left,
//    x > 0 right): a cracked lamp is dimmer (and flickers: the CPU moves the number), an out lamp has no emissive at all and a dead,
//    dark lens. A cracked lens shows the same crack, small.
// Everything is uniforms of one array (`carLens`) plus the object-from-world matrix: damage never recompiles. The plugin is built
// for every race car with damage geometry; an undamaged car skips the block through a uniform branch.
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { Scene } from "@babylonjs/core/scene";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";

export type LensKind = "glass" | "lamp";

/** vec4 slots of `carLens`. Glass: [0].x = any crack, [1..4] = (centre xyz, 1 when that pane is cracked) of left, right, windscreen, rear screen.
 *  Lamp: [0] = (output L, output R, cracked L, cracked R), [1] = (centre L xyz, active), [2] = (centre R xyz, crack radius). */
export const LENS_COUNT = 5;

const CRACK_GLSL = `
float lcH(vec2 p){ vec3 q=fract(vec3(p.xyx)*0.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
// Cracks round an impact: d = metres from the centre in the pane's plane, R = reach, fw = pixel footprint (m). 0..1 coverage.
float lcCrack(vec2 d,float R,float seed,float fw){
  float r=length(d);
  if(r>R) return 0.0;
  float th=atan(d.y,d.x);
  float k=th*(13.0/6.2831853);
  float hh=lcH(vec2(mod(floor(k)+13.0,13.0),seed));
  k+=0.22*sin(r/R*(7.0+hh*14.0)+hh*6.28);
  float ci=mod(floor(k)+13.0,13.0);
  float h=lcH(vec2(ci,seed+1.0));
  float dm=abs(fract(k)-(0.2+0.6*h))*(6.2831853*r/13.0);
  float t=0.0008+0.0007*h;
  float aa=max(fw,0.0005);
  float cov=(1.0-smoothstep(t,t+aa,dm))*min(1.0,t/aa);
  float reach=R*(0.3+0.7*lcH(vec2(ci,seed+2.0)));
  cov*=1.0-smoothstep(reach*0.6,reach,r);
  float rr=r/(R*0.11); float ki=floor(rr); float hk=lcH(vec2(ki,seed+4.0));
  float dr=abs(fract(rr)-(0.3+0.4*hk))*R*0.11;
  float gate=step(0.5,lcH(vec2(floor(th*2.2+hk*7.0),ki+seed*3.0)));
  float ring=(1.0-smoothstep(t,t+aa,dr))*min(1.0,t/aa)*gate*step(ki,5.0)*(1.0-smoothstep(R*0.4,R*0.65,r));
  float star=1.0-smoothstep(0.012,0.05,r);
  return clamp(max(max(cov,ring*0.85),star)+0.1*(1.0-smoothstep(0.0,R*0.55,r)),0.0,1.0);
}`;
const CRACK_WGSL = `
fn lcH(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx)*0.1031); q = q + dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
fn lcCrack(d: vec2f, R: f32, seed: f32, fw: f32) -> f32 {
  let r = length(d);
  if (r > R) { return 0.0; }
  let th = atan2(d.y, d.x);
  var k = th*(13.0/6.2831853);
  let fk = floor(k) + 13.0;
  let hh = lcH(vec2f(fk - floor(fk/13.0)*13.0, seed));
  k = k + 0.22*sin(r/R*(7.0+hh*14.0)+hh*6.28);
  let fc = floor(k) + 13.0;
  let ci = fc - floor(fc/13.0)*13.0;
  let h = lcH(vec2f(ci, seed+1.0));
  let dm = abs(fract(k)-(0.2+0.6*h))*(6.2831853*r/13.0);
  let t = 0.0008+0.0007*h;
  let aa = max(fw, 0.0005);
  var cov = (1.0-smoothstep(t,t+aa,dm))*min(1.0,t/aa);
  let reach = R*(0.3+0.7*lcH(vec2f(ci, seed+2.0)));
  cov = cov*(1.0-smoothstep(reach*0.6,reach,r));
  let rr = r/(R*0.11); let ki = floor(rr); let hk = lcH(vec2f(ki, seed+4.0));
  let dr = abs(fract(rr)-(0.3+0.4*hk))*R*0.11;
  let gate = step(0.5, lcH(vec2f(floor(th*2.2+hk*7.0), ki+seed*3.0)));
  let ring = (1.0-smoothstep(t,t+aa,dr))*min(1.0,t/aa)*gate*step(ki,5.0)*(1.0-smoothstep(R*0.4,R*0.65,r));
  let star = 1.0-smoothstep(0.012,0.05,r);
  return clamp(max(max(cov,ring*0.85),star)+0.1*(1.0-smoothstep(0.0,R*0.55,r)),0.0,1.0);
}`;

const GLSL_DEFS = `
#if defined(CAR_LENS_GLASS) || defined(CAR_LENS_LAMP)
${CRACK_GLSL}
#endif
`;
const WGSL_DEFS = `
#if defined(CAR_LENS_GLASS) || defined(CAR_LENS_LAMP)
${CRACK_WGSL}
#endif
`;

const GLSL_BODY = `
#ifdef CAR_LENS_GLASS
if (carLens[0].x > 0.5) {
  vec3 lcP = (carLensInv * vec4(vPositionW, 1.0)).xyz;
  vec3 lcN = normalize(mat3(carLensInv) * normalW);
  float lcFp = max(fwidth(lcP.x), max(fwidth(lcP.y), fwidth(lcP.z)));
  int lcPane = abs(lcN.x) > 0.6 ? (lcP.x > 0.0 ? 1 : 0) : (lcN.z > 0.0 ? 2 : 3);
  vec4 lcC = carLens[1 + lcPane];
  if (lcC.w > 0.5) {
    vec3 dd = lcP - lcC.xyz;
    vec2 d2 = lcPane < 2 ? vec2(dd.z, dd.y) : vec2(dd.x, dd.y / max(abs(lcN.z), 0.3));
    float lcCr = lcCrack(d2, 0.6, float(lcPane) * 3.7 + 1.0, lcFp);
    float lcAmp = 1.0 - smoothstep(0.006, 0.03, lcFp);
    lcCr = mix(length(d2) < 0.6 ? 0.07 : 0.0, lcCr, lcAmp);
    surfaceAlbedo = mix(surfaceAlbedo, vec3(0.8, 0.84, 0.88), lcCr * 0.85);
  }
}
#endif
#ifdef CAR_LENS_LAMP
float lcK = 1.0;
if (carLens[1].w > 0.5) {
  vec3 lcP = (carLensInv * vec4(vPositionW, 1.0)).xyz;
  float lcFp = max(fwidth(lcP.x), max(fwidth(lcP.y), fwidth(lcP.z)));
  bool lcR = lcP.x > 0.0;
  lcK = lcR ? carLens[0].y : carLens[0].x;
  float lcCk = lcR ? carLens[0].w : carLens[0].z;
  if (lcK < 0.02) surfaceAlbedo *= 0.3;
  if (lcCk > 0.5) {
    vec4 lcCen = lcR ? carLens[2] : carLens[1];
    float lcAmp = 1.0 - smoothstep(0.004, 0.02, lcFp);
    float lcCr = lcCrack(lcP.xy - lcCen.xy, carLens[2].w, lcR ? 16.0 : 11.0, lcFp) * lcAmp;
    surfaceAlbedo = mix(surfaceAlbedo, vec3(0.9), lcCr * 0.8);
    lcK *= 1.0 - 0.4 * lcCr;
  }
}
#endif
`;
const WGSL_BODY = `
#ifdef CAR_LENS_GLASS
if (uniforms.carLens[0].x > 0.5) {
  let lcInv3 = mat3x3f(uniforms.carLensInv[0].xyz, uniforms.carLensInv[1].xyz, uniforms.carLensInv[2].xyz);
  let lcP = (uniforms.carLensInv * vec4f(fragmentInputs.vPositionW, 1.0)).xyz;
  let lcN = normalize(lcInv3 * normalW);
  let lcFp = max(fwidth(lcP.x), max(fwidth(lcP.y), fwidth(lcP.z)));
  var lcPane = 3;
  if (abs(lcN.x) > 0.6) { lcPane = select(0, 1, lcP.x > 0.0); } else if (lcN.z > 0.0) { lcPane = 2; }
  let lcC = uniforms.carLens[1 + lcPane];
  if (lcC.w > 0.5) {
    let dd = lcP - lcC.xyz;
    let d2 = select(vec2f(dd.x, dd.y / max(abs(lcN.z), 0.3)), vec2f(dd.z, dd.y), lcPane < 2);
    var lcCr = lcCrack(d2, 0.6, f32(lcPane) * 3.7 + 1.0, lcFp);
    let lcAmp = 1.0 - smoothstep(0.006, 0.03, lcFp);
    lcCr = mix(select(0.0, 0.07, length(d2) < 0.6), lcCr, lcAmp);
    surfaceAlbedo = mix(surfaceAlbedo, vec3f(0.8, 0.84, 0.88), lcCr * 0.85);
  }
}
#endif
#ifdef CAR_LENS_LAMP
var lcK: f32 = 1.0;
if (uniforms.carLens[1].w > 0.5) {
  let lcP = (uniforms.carLensInv * vec4f(fragmentInputs.vPositionW, 1.0)).xyz;
  let lcFp = max(fwidth(lcP.x), max(fwidth(lcP.y), fwidth(lcP.z)));
  let lcR = lcP.x > 0.0;
  lcK = select(uniforms.carLens[0].x, uniforms.carLens[0].y, lcR);
  let lcCk = select(uniforms.carLens[0].z, uniforms.carLens[0].w, lcR);
  if (lcK < 0.02) { surfaceAlbedo = surfaceAlbedo * 0.3; }
  if (lcCk > 0.5) {
    let lcCen = select(uniforms.carLens[1], uniforms.carLens[2], lcR);
    let lcAmp = 1.0 - smoothstep(0.004, 0.02, lcFp);
    let lcCr = lcCrack(lcP.xy - lcCen.xy, uniforms.carLens[2].w, select(11.0, 16.0, lcR), lcFp) * lcAmp;
    surfaceAlbedo = mix(surfaceAlbedo, vec3f(0.9), lcCr * 0.8);
    lcK = lcK * (1.0 - 0.4 * lcCr);
  }
}
#endif
`;
const GLSL_FINAL = `
#ifdef CAR_LENS_LAMP
finalEmissive *= lcK;
#endif
`;
const WGSL_FINAL = `
#ifdef CAR_LENS_LAMP
finalEmissive = finalEmissive * lcK;
#endif
`;

export class CarLensPlugin extends MaterialPluginBase {
  private readonly inv = new Matrix();
  /** The uniform array: written by the model when the drawn levels (or a flicker step) change. */
  readonly data = new Float32Array(LENS_COUNT * 4);
  private set = false;

  constructor(
    material: Material,
    readonly kind: LensKind,
  ) {
    super(material, kind === "glass" ? "CarGlass" : "CarLamp", kind === "glass" ? 221 : 222, {
      CAR_LENS_GLASS: false,
      CAR_LENS_LAMP: false,
    });
    this.registerForExtraEvents = true; // hardBindForSubMesh
    this._enable(true);
  }

  override getClassName(): string {
    return "CarLensPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    const d = defines as unknown as Record<string, unknown>;
    d.CAR_LENS_GLASS = this.kind === "glass";
    d.CAR_LENS_LAMP = this.kind === "lamp";
  }

  /** Marks the data as written (the array is uploaded from the next bind on). */
  touch(): void {
    this.set = true;
  }

  override getUniforms(): {
    ubo: { name: string; size: number; type: string; arraySize?: number }[];
    fragment: string;
  } {
    return {
      ubo: [
        { name: "carLensInv", size: 16, type: "mat4" },
        { name: "carLens", size: 4, type: "vec4", arraySize: LENS_COUNT },
      ],
      fragment: `#if defined(CAR_LENS_GLASS) || defined(CAR_LENS_LAMP)\nuniform mat4 carLensInv;\nuniform vec4 carLens[${LENS_COUNT}];\n#endif`,
    };
  }

  override hardBindForSubMesh(
    uniformBuffer: UniformBuffer,
    _scene: Scene,
    _engine: AbstractEngine,
    subMesh: SubMesh,
  ): void {
    if (!this.set) return; // never touched: the buffer's zeros switch the block off
    subMesh.getRenderingMesh().getWorldMatrix().invertToRef(this.inv);
    uniformBuffer.updateMatrix("carLensInv", this.inv);
    uniformBuffer.updateFloatArray("carLens", this.data);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFS : GLSL_DEFS,
      CUSTOM_FRAGMENT_UPDATE_ALPHA: wgsl ? WGSL_BODY : GLSL_BODY,
      CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: wgsl ? WGSL_FINAL : GLSL_FINAL,
    };
  }
}
