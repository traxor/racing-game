// Material of the checkpoint globe (race/CheckpointGates.ts): an unlit, alpha-blended unit sphere (diameter 2, scaled
// uniformly to the globe's radius). Nearly clear middle, a bright fresnel rim (slightly HDR so the bloom catches it), a
// glow band where the globe meets the road plane (local y = -lift), a few faint horizontal bands that rise slowly, a gentle
// pulse. Both faces draw. The whole globe fades as the camera comes within `fadeRadii` of its surface and while inside.
// Per-material uniforms: tint (rgb colour, a = opacity multiplier) and params (x = time in s). 4 varyings (WebGPU allows 16).
// GLSL for WebGL2 and WGSL for WebGPU, registered like effects/billboardShader.ts.
import { Constants } from "@babylonjs/core/Engines/constants";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Vector4 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";

const NAME = "checkpointGlobe";
const G = TUNING.race.checkpoints.globe;
const f = (v: number): string => v.toFixed(4);

const GLSL_VERTEX = `precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 view;
uniform mat4 viewProjection;
varying vec3 vWorld;
varying vec3 vLocal;
varying vec3 vN;
varying vec4 vEyeF;
void main(void) {
  vec4 wp = world * vec4(position, 1.0);
  gl_Position = viewProjection * wp;
  vec3 R0 = vec3(view[0][0], view[1][0], view[2][0]);
  vec3 U0 = vec3(view[0][1], view[1][1], view[2][1]);
  vec3 F0 = vec3(view[0][2], view[1][2], view[2][2]);
  vec3 t = view[3].xyz;
  vec3 eye = -(R0 * t.x + U0 * t.y + F0 * t.z);
  float radius = max(length(world[0].xyz), 0.001);
  float d = length(eye - world[3].xyz) / radius;
  float fade = smoothstep(1.0, 1.0 + ${f(G.fadeRadii)}, d);
  vWorld = wp.xyz;
  vLocal = position;
  vN = normalize(mat3(world) * position);
  vEyeF = vec4(eye, fade);
}
`;

const GLSL_FRAGMENT = `precision highp float;
uniform vec4 tint;
uniform vec4 params;
varying vec3 vWorld;
varying vec3 vLocal;
varying vec3 vN;
varying vec4 vEyeF;
void main(void) {
  vec3 V = normalize(vEyeF.xyz - vWorld);
  float ndv = abs(dot(normalize(vN), V));
  float fres = pow(1.0 - ndv, 4.0);
  float ly = vLocal.y;
  float band = exp(-abs(ly + ${f(G.lift)}) * 26.0) * step(-${f(G.lift)} - 0.02, ly);
  float rise = pow(max(0.0, sin((ly * 4.0 - params.x * 0.35) * 6.2832)), 14.0) * 0.04;
  float pulse = 0.92 + 0.08 * sin(params.x * 3.0);
  float a = (${f(G.bodyAlpha)} + fres * ${f(G.rimAlpha)} + band * ${f(G.bandAlpha)} + rise) * pulse * tint.a * vEyeF.w;
  vec3 col = tint.rgb * (1.0 + fres * ${f(G.rimGain)} + band * 0.8) + vec3(0.25) * fres;
  if (a < 0.003) discard;
  gl_FragColor = vec4(col, min(a, 0.95));
}
`;

const WGSL_VERTEX = `attribute position : vec3f;
uniform world : mat4x4f;
uniform view : mat4x4f;
uniform viewProjection : mat4x4f;
varying vWorld : vec3f;
varying vLocal : vec3f;
varying vN : vec3f;
varying vEyeF : vec4f;
@vertex
fn main(input : VertexInputs) -> FragmentInputs {
  let w = uniforms.world;
  let wp = w * vec4f(input.position, 1.0);
  vertexOutputs.position = uniforms.viewProjection * wp;
  let v = uniforms.view;
  let R0 = vec3f(v[0][0], v[1][0], v[2][0]);
  let U0 = vec3f(v[0][1], v[1][1], v[2][1]);
  let F0 = vec3f(v[0][2], v[1][2], v[2][2]);
  let t = v[3].xyz;
  let eye = -(R0 * t.x + U0 * t.y + F0 * t.z);
  let radius = max(length(w[0].xyz), 0.001);
  let d = length(eye - w[3].xyz) / radius;
  let fade = smoothstep(1.0, 1.0 + ${f(G.fadeRadii)}, d);
  vertexOutputs.vWorld = wp.xyz;
  vertexOutputs.vLocal = input.position;
  vertexOutputs.vN = normalize(mat3x3f(w[0].xyz, w[1].xyz, w[2].xyz) * input.position);
  vertexOutputs.vEyeF = vec4f(eye, fade);
}
`;

const WGSL_FRAGMENT = `uniform tint : vec4f;
uniform params : vec4f;
varying vWorld : vec3f;
varying vLocal : vec3f;
varying vN : vec3f;
varying vEyeF : vec4f;
@fragment
fn main(input : FragmentInputs) -> FragmentOutputs {
  let V = normalize(input.vEyeF.xyz - input.vWorld);
  let ndv = abs(dot(normalize(input.vN), V));
  let fres = pow(1.0 - ndv, 4.0);
  let ly = input.vLocal.y;
  let band = exp(-abs(ly + ${f(G.lift)}) * 26.0) * step(-${f(G.lift)} - 0.02, ly);
  let rise = pow(max(0.0, sin((ly * 4.0 - uniforms.params.x * 0.35) * 6.2832)), 14.0) * 0.04;
  let pulse = 0.92 + 0.08 * sin(uniforms.params.x * 3.0);
  let a = (${f(G.bodyAlpha)} + fres * ${f(G.rimAlpha)} + band * ${f(G.bandAlpha)} + rise) * pulse * uniforms.tint.a * input.vEyeF.w;
  let col = uniforms.tint.rgb * (1.0 + fres * ${f(G.rimGain)} + band * 0.8) + vec3f(0.25) * fres;
  if (a < 0.003) { discard; }
  fragmentOutputs.color = vec4f(col, min(a, 0.95));
}
`;

function registerShaders(): void {
  const gl = ShaderStore.ShadersStore;
  const wg = ShaderStore.ShadersStoreWGSL;
  if (!gl[`${NAME}VertexShader`]) gl[`${NAME}VertexShader`] = GLSL_VERTEX;
  if (!wg[`${NAME}VertexShader`]) wg[`${NAME}VertexShader`] = WGSL_VERTEX;
  for (const key of [`${NAME}FragmentShader`, `${NAME}PixelShader`]) {
    if (!gl[key]) gl[key] = GLSL_FRAGMENT;
    if (!wg[key]) wg[key] = WGSL_FRAGMENT;
  }
}

export interface GlobeMaterial {
  mat: ShaderMaterial;
  /** rgb colour, a = opacity multiplier: mutate in place. */
  readonly tint: Vector4;
  /** x = time, seconds: mutate in place. */
  readonly params: Vector4;
}

export function createGlobeMaterial(scene: Scene, name: string): GlobeMaterial {
  registerShaders();
  const mat = new ShaderMaterial(
    name,
    scene,
    { vertex: NAME, fragment: NAME },
    {
      attributes: ["position"],
      uniforms: ["world", "view", "viewProjection", "tint", "params"],
      needAlphaBlending: true,
      shaderLanguage: scene.getEngine().isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    },
  );
  const tint = new Vector4(0.25, 0.8, 1, 1);
  const params = new Vector4(0, 0, 0, 0);
  mat.setVector4("tint", tint);
  mat.setVector4("params", params);
  mat.backFaceCulling = false;
  mat.disableDepthWrite = true;
  mat.alphaMode = Constants.ALPHA_COMBINE;
  return { mat, tint, params };
}
