// Billboard material for GunFx (and any small soft-sprite effect): one unit quad drawn as thin instances, each instance
// is 16 floats that Babylon binds as the world0..world3 attributes, used here as plain per-instance data:
//   world0 = (x, y, z, width)            centre of the sprite and its width (m)
//   world1 = (ax, ay, az, shape)         streak axis * length (zero = camera-facing round sprite); shape below
//   world2 = (r, g, b, alpha)            colour (HDR: not clamped) and opacity
//   world3 = (seed, 0, 0, 0)
// shape: 5 = wide halo that falls to nothing with no visible rim (muzzle flash); 4 = ragged tapered flame;
//        0 soft capsule streak with a hot core, 1 soft round glow, 2 noisy dust puff, 3 crisper dark chip, 4 muzzle flame
// (a tongue that starts blunt at the tail end of the axis, narrows to a point and fades; hot white at its root).
// The vertex shader expands the quad (a streak: long axis along the axis, width facing the camera; else the camera's
// right / up) from the view matrix alone, so the CPU needs no camera. Depth test on, depth write off, no fog or light.
// GLSL for WebGL2 and WGSL for WebGPU.
import { Constants } from "@babylonjs/core/Engines/constants";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import type { Scene } from "@babylonjs/core/scene";

const NAME = "billboardFx";
/** A sprite is never drawn thinner than this fraction of its distance (about 1.5 px), its opacity scaled down in step. */
const MIN_WIDTH_PER_M = 0.0028;

const GLSL_VERTEX = `precision highp float;
attribute vec3 position;
attribute vec4 world0;
attribute vec4 world1;
attribute vec4 world2;
attribute vec4 world3;
uniform mat4 view;
uniform mat4 viewProjection;
varying vec2 vUV;
varying vec4 vColor;
varying vec4 vP;
void main(void) {
  vec3 pos = world0.xyz;
  float w = world0.w;
  vec3 ax = world1.xyz;
  vec3 R0 = vec3(view[0][0], view[1][0], view[2][0]);
  vec3 U0 = vec3(view[0][1], view[1][1], view[2][1]);
  vec3 F0 = vec3(view[0][2], view[1][2], view[2][2]);
  vec3 t = view[3].xyz;
  vec3 eye = -(R0 * t.x + U0 * t.y + F0 * t.z);
  vec3 toP = pos - eye;
  float dist = max(length(toP), 0.001);
  float wE = max(w, dist * ${MIN_WIDTH_PER_M});
  float L = length(ax);
  vec3 dirv = R0;
  vec3 side = U0;
  if (L > 1e-4) {
    dirv = ax / L;
    vec3 s = cross(dirv, toP / dist);
    float sl = length(s);
    side = sl > 1e-4 ? s / sl : U0;
  } else {
    L = 0.0;
  }
  float ext = L + wE;
  vec3 wp = pos + dirv * (position.x * ext) + side * (position.y * wE);
  gl_Position = viewProjection * vec4(wp, 1.0);
  vUV = position.xy * 2.0;
  vColor = vec4(world2.rgb, world2.a * sqrt(clamp(w / wE, 0.0, 1.0)));
  vP = vec4(world1.w, ext / wE, L / wE, world3.x);
}
`;

const GLSL_FRAGMENT = `precision highp float;
varying vec2 vUV;
varying vec4 vColor;
varying vec4 vP;
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main(void) {
  float shape = vP.x;
  vec2 q = vec2(vUV.x * vP.y, vUV.y);
  float d = length(vec2(max(abs(q.x) - vP.z, 0.0), q.y));
  vec3 col = vColor.rgb;
  float a;
  if (shape < 0.5) {
    a = exp(-d * d * 4.5) * (1.0 - smoothstep(0.75, 1.0, d));
    col += vec3(1.2, 1.1, 0.9) * exp(-d * d * 16.0) * 0.5;
  } else if (shape < 1.5) {
    a = exp(-d * d * 3.0) * (1.0 - smoothstep(0.8, 1.0, d));
  } else if (shape < 2.5) {
    float n = vnoise(vUV * 2.0 + vP.w * 17.0);
    float n2 = vnoise(vUV * 4.5 + vP.w * 5.3);
    float r = d * (1.0 + (n - 0.5) * 0.6 + (n2 - 0.5) * 0.25);
    a = 1.0 - smoothstep(0.1, 0.95, r);
    a *= a;
    col *= 0.8 + 0.4 * n;
  } else if (shape < 3.5) {
    a = 1.0 - smoothstep(0.5, 0.85, d);
  } else if (shape < 4.5) {
    float s = clamp(vUV.x * 0.5 + 0.5, 0.0, 1.0);
    float tp = 1.0 - s;
    float n = vnoise(vec2(s * 5.0 + vP.w * 13.0, vUV.y * 2.2 + vP.w * 7.0));
    float dd = abs(vUV.y) / (0.3 + 0.7 * sqrt(tp)) * (1.0 + (n - 0.5) * 0.9 * s);
    a = exp(-dd * dd * 4.0) * (1.0 - smoothstep(0.55, 1.0, dd)) * smoothstep(0.0, 0.18, s) * pow(tp, 1.3) * (1.0 - 0.6 * n * s);
    col = col * (0.55 + 0.9 * tp) + vec3(1.1, 0.95, 0.7) * exp(-s * 6.0) * 0.6;
  } else {
    float h = max(1.0 - d, 0.0);
    a = h * h * h;
  }
  a *= vColor.a;
  if (a < 0.004) discard;
  gl_FragColor = vec4(col, a);
}
`;

const WGSL_VERTEX = `attribute position : vec3f;
attribute world0 : vec4f;
attribute world1 : vec4f;
attribute world2 : vec4f;
attribute world3 : vec4f;
uniform view : mat4x4f;
uniform viewProjection : mat4x4f;
varying vUV : vec2f;
varying vColor : vec4f;
varying vP : vec4f;
@vertex
fn main(input : VertexInputs) -> FragmentInputs {
  let pos = input.world0.xyz;
  let w = input.world0.w;
  let ax = input.world1.xyz;
  let v = uniforms.view;
  let R0 = vec3f(v[0][0], v[1][0], v[2][0]);
  let U0 = vec3f(v[0][1], v[1][1], v[2][1]);
  let F0 = vec3f(v[0][2], v[1][2], v[2][2]);
  let t = v[3].xyz;
  let eye = -(R0 * t.x + U0 * t.y + F0 * t.z);
  let toP = pos - eye;
  let dist = max(length(toP), 0.001);
  let wE = max(w, dist * ${MIN_WIDTH_PER_M});
  var L = length(ax);
  var dirv = R0;
  var side = U0;
  if (L > 1e-4) {
    dirv = ax / L;
    let s = cross(dirv, toP / dist);
    let sl = length(s);
    if (sl > 1e-4) { side = s / sl; }
  } else {
    L = 0.0;
  }
  let ext = L + wE;
  let wp = pos + dirv * (input.position.x * ext) + side * (input.position.y * wE);
  vertexOutputs.position = uniforms.viewProjection * vec4f(wp, 1.0);
  vertexOutputs.vUV = input.position.xy * 2.0;
  vertexOutputs.vColor = vec4f(input.world2.rgb, input.world2.a * sqrt(clamp(w / wE, 0.0, 1.0)));
  vertexOutputs.vP = vec4f(input.world1.w, ext / wE, L / wE, input.world3.x);
}
`;

const WGSL_FRAGMENT = `varying vUV : vec2f;
varying vColor : vec4f;
varying vP : vec4f;
fn hash(p0 : vec2f) -> f32 {
  var p = fract(p0 * vec2f(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
fn vnoise(p : vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), f.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), f.x), f.y);
}
@fragment
fn main(input : FragmentInputs) -> FragmentOutputs {
  let shape = input.vP.x;
  let q = vec2f(input.vUV.x * input.vP.y, input.vUV.y);
  let d = length(vec2f(max(abs(q.x) - input.vP.z, 0.0), q.y));
  var col = input.vColor.rgb;
  var a = 0.0;
  if (shape < 0.5) {
    a = exp(-d * d * 4.5) * (1.0 - smoothstep(0.75, 1.0, d));
    col += vec3f(1.2, 1.1, 0.9) * exp(-d * d * 16.0) * 0.5;
  } else if (shape < 1.5) {
    a = exp(-d * d * 3.0) * (1.0 - smoothstep(0.8, 1.0, d));
  } else if (shape < 2.5) {
    let n = vnoise(input.vUV * 2.0 + input.vP.w * 17.0);
    let n2 = vnoise(input.vUV * 4.5 + input.vP.w * 5.3);
    let r = d * (1.0 + (n - 0.5) * 0.6 + (n2 - 0.5) * 0.25);
    a = 1.0 - smoothstep(0.1, 0.95, r);
    a = a * a;
    col = col * (0.8 + 0.4 * n);
  } else if (shape < 3.5) {
    a = 1.0 - smoothstep(0.5, 0.85, d);
  } else if (shape < 4.5) {
    let s = clamp(input.vUV.x * 0.5 + 0.5, 0.0, 1.0);
    let tp = 1.0 - s;
    let n = vnoise(vec2f(s * 5.0 + input.vP.w * 13.0, input.vUV.y * 2.2 + input.vP.w * 7.0));
    let dd = abs(input.vUV.y) / (0.3 + 0.7 * sqrt(tp)) * (1.0 + (n - 0.5) * 0.9 * s);
    a = exp(-dd * dd * 4.0) * (1.0 - smoothstep(0.55, 1.0, dd)) * smoothstep(0.0, 0.18, s) * pow(tp, 1.3) * (1.0 - 0.6 * n * s);
    col = col * (0.55 + 0.9 * tp) + vec3f(1.1, 0.95, 0.7) * exp(-s * 6.0) * 0.6;
  } else {
    let h = max(1.0 - d, 0.0);
    a = h * h * h;
  }
  a = a * input.vColor.a;
  if (a < 0.004) { discard; }
  fragmentOutputs.color = vec4f(col, a);
}
`;

function registerShaders(): void {
  const s = ShaderStore;
  if (!s.ShadersStore[`${NAME}VertexShader`]) s.ShadersStore[`${NAME}VertexShader`] = GLSL_VERTEX;
  if (!s.ShadersStore[`${NAME}FragmentShader`]) s.ShadersStore[`${NAME}FragmentShader`] = GLSL_FRAGMENT;
  if (!s.ShadersStoreWGSL[`${NAME}VertexShader`]) s.ShadersStoreWGSL[`${NAME}VertexShader`] = WGSL_VERTEX;
  if (!s.ShadersStoreWGSL[`${NAME}PixelShader`]) s.ShadersStoreWGSL[`${NAME}PixelShader`] = WGSL_FRAGMENT;
}

/** The billboard material: `additive` blends ALPHA_ADD (flashes, sparks, tracers), else ALPHA_COMBINE (dust, chips). */
export function createBillboardMaterial(scene: Scene, name: string, additive: boolean): ShaderMaterial {
  registerShaders();
  const mat = new ShaderMaterial(
    name,
    scene,
    { vertex: NAME, fragment: NAME },
    {
      attributes: ["position"],
      uniforms: ["view", "viewProjection"],
      needAlphaBlending: true,
      shaderLanguage: scene.getEngine().isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    },
  );
  mat.backFaceCulling = false;
  mat.disableDepthWrite = true;
  mat.alphaMode = additive ? Constants.ALPHA_ADD : Constants.ALPHA_COMBINE;
  return mat;
}
