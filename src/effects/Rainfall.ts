// Rainfall (v31 WP5, docs/PLAN-v31-maps.md section 5): a cheap full-screen rain overlay (render only: never in the sim or on
// the server; maps with theme.weather.rain). It is the design of effects/Snowfall.ts (read its header): one post-process pass at
// the END of the camera's chain, no meshes, no per-drop CPU work, depth layers in a starfield ring (the same ring maths:
// effects/snowMath.ts), streaks from the drop's motion over a shutter, occlusion by the scene's view-space depth map, fade
// by the camera's tunnel depth (Track.inTunnel). What differs:
//  - the drops are thin, fast and straight (fall speed 9 m/s: the shutter keeps them short at rest and stretches them at
//    speed), tinted by the fog colour and lit by a per-map brightness (night maps are dim),
//  - lens droplets (`GraphicsConfig.rainLens`, not on the low setting): a screen-space field of hashed droplets in two sizes.
//    A droplet refracts the image behind it (inverted, offset toward its centre), has a dark rim and a highlight. The field
//    shows `lensWet` of its droplets: rain builds it up at low speed and the airflow blows it off at speed (rainMath
//    `lensWetnessStep`), a tunnel dries it.
// GLSL + WGSL, generated per layer count (the layers are unrolled: no uniform arrays).
import { Constants } from "@babylonjs/core/Engines/constants";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { Scene } from "@babylonjs/core/scene";
import type { RainQuality } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import { RAINBOW_COS, lensWetnessStep, rainLayerCount, rainPresence, rainShutter, rainbowStrength } from "./rainMath";
import { sceneDepthTexture } from "./sceneDepth";
import {
  SNOW_CELL_PERIOD,
  SNOW_SEEDS,
  advancePhase,
  layerDepth,
  layerPhase0,
  tunnelFade,
  wrapPeriod,
} from "./snowMath";

const NAME = "racingRain";

// uP0 = (screen w, h px, tanX, tanY), uP1 = (cell m, drop radius m, shutter s, time s), uP2 = (zNear, zFar, fadeNear, fadeFar),
// uP3 = (fog colour (display space), fog density), uP4 = (a.x, a.y, b.x, b.y): lateral view velocity of a drop relative to the
// camera, qdot = a + b * z, uP5 = (approach m/s, global alpha, presence, max streak m), uP6 = (lens wetness, refraction,
// size min, size max: screen height fractions), uP7 = (brightness, aspect w/h, lens on 0/1, 0), uL<i> = (layer depth z,
// offset x, offset y, seed), uP8 = (the antisolar direction in camera space (right, up, forward), rainbow strength: 0 = none),
// uP9 = (world up in camera space, the bow's distance mask: 1 / (farM - nearM)), uPA = (nearM, peak alpha, secondary, inner glow)
const f4 = (x: number): string => x.toFixed(4);
const BOW = {
  in1: f4(RAINBOW_COS.primaryIn),
  w1: f4(RAINBOW_COS.primaryIn - RAINBOW_COS.primaryOut),
  out2: f4(RAINBOW_COS.secondaryOut),
  w2: f4(RAINBOW_COS.secondaryIn - RAINBOW_COS.secondaryOut),
};

function glsl(n: number): string {
  const decl = Array.from({ length: n }, (_, i) => `uniform vec4 uL${i};`).join("\n");
  const calls = Array.from(
    { length: n },
    (_, i) => `  r = rainLayer(uL${i}, ndcT, zs); col = mix(col, r.rgb, r.a);`,
  ).join("\n");
  return `precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D depthSampler;
uniform vec4 uP0; uniform vec4 uP1; uniform vec4 uP2; uniform vec4 uP3; uniform vec4 uP4; uniform vec4 uP5; uniform vec4 uP6; uniform vec4 uP7;
uniform vec4 uP8; uniform vec4 uP9; uniform vec4 uPA;
${decl}
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float u01(uint h) { return float(h >> 8u) * (1.0 / 16777216.0); }
vec4 rainLayer(vec4 L, vec2 ndcT, float zs) {
  float z = L.x;
  float fade = smoothstep(uP2.x, uP2.x + uP2.z, z) * (1.0 - smoothstep(uP2.y - uP2.w, uP2.y, z));
  fade *= clamp((zs - z) / 0.5, 0.0, 1.0);
  if (fade < 0.003) return vec4(0.0);
  vec2 q = ndcT * z;
  vec2 qdot = uP4.xy + uP4.zw * z;
  vec2 S = uP1.z * (qdot + q * (uP5.x / z));
  float sl = length(S);
  if (sl > uP5.w) { S *= uP5.w / sl; sl = uP5.w; }
  float cell = uP1.x;
  vec2 pw = q - L.yz;
  uint seed = uint(L.w);
  float pxM = z * 2.0 * uP0.w / uP0.y;
  float best = 0.0;
  float rcut = max(uP1.y * 1.4, 0.9 * pxM);
  int ns = sl > cell ? 3 : (sl > 0.03 * cell ? 2 : 1);
  for (int k = 0; k < ns; k++) {
    vec2 w = pw + S * (ns == 3 ? 0.5 * float(k) : float(k));
    vec2 cf = floor(w / cell);
    vec2 ci = mod(cf, ${SNOW_CELL_PERIOD}.0);
    uint h = pcg(uint(ci.x) + ${SNOW_CELL_PERIOD}u * uint(ci.y) + 4096u * seed);
    float h0 = float(h & 1023u) * (1.0 / 1024.0);
    if (h0 > uP5.z) continue;
    vec2 head = (cf + vec2(0.2 + 0.6 * float((h >> 10u) & 2047u) * (1.0 / 2048.0), 0.2 + 0.6 * float(h >> 21u) * (1.0 / 2048.0))) * cell;
    vec2 tail = head - S;
    float t = clamp(dot(pw - tail, S) / max(dot(S, S), 1e-8), 0.0, 1.0);
    vec2 dv = pw - (tail + S * t);
    float d2 = dot(dv, dv);
    if (d2 > rcut * rcut) continue;
    float d = sqrt(d2);
    float h3 = u01(pcg(h));
    float r = uP1.y * (0.7 + 0.6 * h3);
    float reff = max(r, 0.9 * pxM);
    float a = 1.0 - smoothstep(0.0, reff, d);
    a *= min(1.0, r / reff) * (0.5 + 0.5 * h0 / max(uP5.z, 1e-4));
    best = max(best, a);
  }
  float fogK = 1.0 - exp(-z * z * uP3.w * uP3.w);
  vec3 fc = mix(mix(vec3(0.78, 0.83, 0.9) * uP7.x, uP3.rgb, 0.3), uP3.rgb, fogK * 0.85);
  return vec4(fc, best * fade * uP5.y * (1.0 - 0.6 * fogK));
}
vec3 bowHue(float t) {
  // t 0 = violet .. 1 = red
  return clamp(abs(fract(0.78 * (1.0 - t) + vec3(0.0, 0.6667, 0.3333)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
}
// The rainbow: a ring 42 degrees round the antisolar point, hanging in the rain beyond the near scenery, above the horizon.
vec3 rainbow(vec2 ndcT, float zs) {
  vec3 d = normalize(vec3(ndcT, 1.0));
  float c = dot(d, uP8.xyz);
  if (c < ${BOW.out2} || c > 0.86) return vec3(0.0);
  float m = clamp((zs - uPA.x) * uP9.w, 0.0, 1.0) * smoothstep(0.0, 0.07, dot(d, uP9.xyz)) * uP8.w;
  if (m <= 0.0) return vec3(0.0);
  float t1 = (${BOW.in1} - c) / ${BOW.w1};
  float t2 = (c - ${BOW.out2}) / ${BOW.w2};
  vec3 bow = bowHue(t1) * smoothstep(0.0, 0.22, t1) * (1.0 - smoothstep(0.78, 1.0, t1));
  bow += bowHue(t2) * smoothstep(0.0, 0.25, t2) * (1.0 - smoothstep(0.75, 1.0, t2)) * uPA.z;
  return (bow * uPA.y + vec3(uPA.w) * smoothstep(${BOW.in1}, 0.86, c)) * m;
}
vec4 lensDrops(vec2 uv) {
  float asp = uP7.y;
  vec2 p = vec2(uv.x * asp, uv.y);
  vec2 off = vec2(0.0);
  float rim = 0.0;
  float hl = 0.0;
  for (int s = 0; s < 2; s++) {
    float g = s == 0 ? 9.0 : 21.0;
    vec2 cp = p * g;
    vec2 cf = floor(cp);
    uint h = pcg(uint(cf.x + 2048.0) + 8192u * uint(cf.y + 2048.0) + 977u * uint(s));
    float hv = u01(h);
    float a = clamp((uP6.x - hv * 0.9) / 0.1, 0.0, 1.0);
    a = a * a * (3.0 - 2.0 * a);
    if (a <= 0.0) continue;
    uint h2 = pcg(h);
    uint h3 = pcg(h2);
    float rs = s == 0 ? mix(uP6.w * 0.45, uP6.w, u01(h2)) : mix(uP6.z * 0.4, uP6.z, u01(h2));
    float r = min(rs * g, 0.46);
    vec2 c = cf + vec2(r + (1.0 - 2.0 * r) * u01(h3), r + (1.0 - 2.0 * r) * u01(pcg(h3)));
    vec2 d = (cp - c) / r;
    float dl = length(d);
    if (dl >= 1.0) continue;
    float fall = 1.0 - dl * dl;
    off += vec2(-d.x / asp, -d.y) * uP6.y * fall * a * 2.0;
    rim += smoothstep(0.72, 1.0, dl) * a;
    hl += smoothstep(0.5, 0.95, dl) * max(0.0, dot(d / max(dl, 1e-4), vec2(-0.55, 0.83))) * a;
  }
  vec4 c0 = texture2D(textureSampler, uv + off);
  c0.rgb = c0.rgb * (1.0 - 0.28 * min(rim, 1.0)) + vec3(0.1) * min(hl, 1.0) * uP7.x;
  return c0;
}
void main(void) {
  vec4 base = texture2D(textureSampler, vUV);
  if (uP7.z > 0.5 && uP6.x > 0.002) { base = lensDrops(vUV); }
  if (uP5.y <= 0.001) { gl_FragColor = base; return; }
  ivec2 dims = textureSize(depthSampler, 0);
  float zd = texelFetch(depthSampler, ivec2(vUV * vec2(dims)), 0).r;
  float zs = zd <= 0.0 ? 1e9 : zd;
  vec2 ndcT = (vUV * 2.0 - 1.0) * uP0.zw;
  vec3 col = base.rgb;
  if (uP8.w > 0.0) { col += rainbow(ndcT, zs) * (1.0 - 0.6 * col); }
  vec4 r;
${calls}
  gl_FragColor = vec4(col, base.a);
}
`;
}

function wgsl(n: number): string {
  const decl = Array.from({ length: n }, (_, i) => `uniform uL${i}: vec4f;`).join("\n");
  const calls = Array.from(
    { length: n },
    (_, i) => `  r = rainLayer(uniforms.uL${i}, ndcT, zs); col = mix(col, r.rgb, r.a);`,
  ).join("\n");
  return `varying vUV: vec2f;
var textureSamplerSampler: sampler;
var textureSampler: texture_2d<f32>;
var depthSampler: texture_2d<f32>;
uniform uP0: vec4f;
uniform uP1: vec4f;
uniform uP2: vec4f;
uniform uP3: vec4f;
uniform uP4: vec4f;
uniform uP5: vec4f;
uniform uP6: vec4f;
uniform uP7: vec4f;
uniform uP8: vec4f;
uniform uP9: vec4f;
uniform uPA: vec4f;
${decl}
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn u01(h: u32) -> f32 { return f32(h >> 8u) * (1.0 / 16777216.0); }
fn rainLayer(L: vec4f, ndcT: vec2f, zs: f32) -> vec4f {
  let z = L.x;
  var fade = smoothstep(uniforms.uP2.x, uniforms.uP2.x + uniforms.uP2.z, z) * (1.0 - smoothstep(uniforms.uP2.y - uniforms.uP2.w, uniforms.uP2.y, z));
  fade = fade * clamp((zs - z) / 0.5, 0.0, 1.0);
  if (fade < 0.003) { return vec4f(0.0); }
  let q = ndcT * z;
  let qdot = uniforms.uP4.xy + uniforms.uP4.zw * z;
  var S = uniforms.uP1.z * (qdot + q * (uniforms.uP5.x / z));
  var sl = length(S);
  if (sl > uniforms.uP5.w) { S = S * (uniforms.uP5.w / sl); sl = uniforms.uP5.w; }
  let cell = uniforms.uP1.x;
  let pw = q - L.yz;
  let seed = u32(L.w);
  let pxM = z * 2.0 * uniforms.uP0.w / uniforms.uP0.y;
  var best = 0.0;
  let rcut = max(uniforms.uP1.y * 1.4, 0.9 * pxM);
  var ns = 1;
  if (sl > cell) { ns = 3; } else if (sl > 0.03 * cell) { ns = 2; }
  for (var k = 0; k < ns; k = k + 1) {
    let w = pw + S * select(f32(k), 0.5 * f32(k), ns == 3);
    let cf = floor(w / cell);
    let ci = cf - ${SNOW_CELL_PERIOD}.0 * floor(cf / ${SNOW_CELL_PERIOD}.0);
    let h = pcg(u32(ci.x) + ${SNOW_CELL_PERIOD}u * u32(ci.y) + 4096u * seed);
    let h0 = f32(h & 1023u) * (1.0 / 1024.0);
    if (h0 > uniforms.uP5.z) { continue; }
    let head = (cf + vec2f(0.2 + 0.6 * f32((h >> 10u) & 2047u) * (1.0 / 2048.0), 0.2 + 0.6 * f32(h >> 21u) * (1.0 / 2048.0))) * cell;
    let tail = head - S;
    let t = clamp(dot(pw - tail, S) / max(dot(S, S), 1e-8), 0.0, 1.0);
    let dv = pw - (tail + S * t);
    let d2 = dot(dv, dv);
    if (d2 > rcut * rcut) { continue; }
    let d = sqrt(d2);
    let h3 = u01(pcg(h));
    let r = uniforms.uP1.y * (0.7 + 0.6 * h3);
    let reff = max(r, 0.9 * pxM);
    var a = 1.0 - smoothstep(0.0, reff, d);
    a = a * min(1.0, r / reff) * (0.5 + 0.5 * h0 / max(uniforms.uP5.z, 1e-4));
    best = max(best, a);
  }
  let fogK = 1.0 - exp(-z * z * uniforms.uP3.w * uniforms.uP3.w);
  let fc = mix(mix(vec3f(0.78, 0.83, 0.9) * uniforms.uP7.x, uniforms.uP3.rgb, 0.3), uniforms.uP3.rgb, fogK * 0.85);
  return vec4f(fc, best * fade * uniforms.uP5.y * (1.0 - 0.6 * fogK));
}
fn bowHue(t: f32) -> vec3f {
  return clamp(abs(fract(0.78 * (1.0 - t) + vec3f(0.0, 0.6667, 0.3333)) * 6.0 - 3.0) - 1.0, vec3f(0.0), vec3f(1.0));
}
fn rainbow(ndcT: vec2f, zs: f32) -> vec3f {
  let d = normalize(vec3f(ndcT, 1.0));
  let c = dot(d, uniforms.uP8.xyz);
  if (c < ${BOW.out2} || c > 0.86) { return vec3f(0.0); }
  let m = clamp((zs - uniforms.uPA.x) * uniforms.uP9.w, 0.0, 1.0) * smoothstep(0.0, 0.07, dot(d, uniforms.uP9.xyz)) * uniforms.uP8.w;
  if (m <= 0.0) { return vec3f(0.0); }
  let t1 = (${BOW.in1} - c) / ${BOW.w1};
  let t2 = (c - ${BOW.out2}) / ${BOW.w2};
  var bow = bowHue(t1) * smoothstep(0.0, 0.22, t1) * (1.0 - smoothstep(0.78, 1.0, t1));
  bow = bow + bowHue(t2) * smoothstep(0.0, 0.25, t2) * (1.0 - smoothstep(0.75, 1.0, t2)) * uniforms.uPA.z;
  return (bow * uniforms.uPA.y + vec3f(uniforms.uPA.w) * smoothstep(${BOW.in1}, 0.86, c)) * m;
}
fn lensDrops(uv: vec2f) -> vec4f {
  let asp = uniforms.uP7.y;
  let p = vec2f(uv.x * asp, uv.y);
  var off = vec2f(0.0);
  var rim = 0.0;
  var hl = 0.0;
  for (var s = 0; s < 2; s = s + 1) {
    let g = select(21.0, 9.0, s == 0);
    let cp = p * g;
    let cf = floor(cp);
    let h = pcg(u32(cf.x + 2048.0) + 8192u * u32(cf.y + 2048.0) + 977u * u32(s));
    let hv = u01(h);
    var a = clamp((uniforms.uP6.x - hv * 0.9) / 0.1, 0.0, 1.0);
    a = a * a * (3.0 - 2.0 * a);
    if (a <= 0.0) { continue; }
    let h2 = pcg(h);
    let h3 = pcg(h2);
    let rs = select(mix(uniforms.uP6.z * 0.4, uniforms.uP6.z, u01(h2)), mix(uniforms.uP6.w * 0.45, uniforms.uP6.w, u01(h2)), s == 0);
    let r = min(rs * g, 0.46);
    let c = cf + vec2f(r + (1.0 - 2.0 * r) * u01(h3), r + (1.0 - 2.0 * r) * u01(pcg(h3)));
    let d = (cp - c) / r;
    let dl = length(d);
    if (dl >= 1.0) { continue; }
    let fall = 1.0 - dl * dl;
    off = off + vec2f(-d.x / asp, -d.y) * uniforms.uP6.y * fall * a * 2.0;
    rim = rim + smoothstep(0.72, 1.0, dl) * a;
    hl = hl + smoothstep(0.5, 0.95, dl) * max(0.0, dot(d / max(dl, 1e-4), vec2f(-0.55, 0.83))) * a;
  }
  var c0 = textureSample(textureSampler, textureSamplerSampler, uv + off);
  c0 = vec4f(c0.rgb * (1.0 - 0.28 * min(rim, 1.0)) + vec3f(0.1) * min(hl, 1.0) * uniforms.uP7.x, c0.a);
  return c0;
}
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  var base = textureSample(textureSampler, textureSamplerSampler, input.vUV);
  if (uniforms.uP7.z > 0.5 && uniforms.uP6.x > 0.002) { base = lensDrops(input.vUV); }
  if (uniforms.uP5.y <= 0.001) { fragmentOutputs.color = base; return fragmentOutputs; }
  let dims = vec2f(textureDimensions(depthSampler, 0));
  let zd = textureLoad(depthSampler, vec2i(input.vUV * dims), 0).r;
  let zs = select(zd, 1e9, zd <= 0.0);
  let ndcT = (input.vUV * 2.0 - 1.0) * uniforms.uP0.zw;
  var col = base.rgb;
  if (uniforms.uP8.w > 0.0) { col = col + rainbow(ndcT, zs) * (1.0 - 0.6 * col); }
  var r: vec4f;
${calls}
  fragmentOutputs.color = vec4f(col, base.a);
}
`;
}

/** Registers the shaders of an `n` layer variant once; returns its shader name. */
function shaderName(n: number): string {
  const name = `${NAME}${n}`;
  if (!ShaderStore.ShadersStore[`${name}FragmentShader`]) ShaderStore.ShadersStore[`${name}FragmentShader`] = glsl(n);
  if (!ShaderStore.ShadersStoreWGSL[`${name}PixelShader`]) ShaderStore.ShadersStoreWGSL[`${name}PixelShader`] = wgsl(n);
  return name;
}

export interface RainfallOptions {
  /** Wind m/s (x, z). */
  wind: readonly [number, number];
  /** 0..1 brightness of the streaks (1 by day, dim at night). */
  brightness: number;
  /** 0..1: the map's rainbow (`weather.rain.rainbow`), 0 = none. */
  rainbow?: number;
  /** The direction the sunlight travels now (the sun light's; it may move over the race). Needed for the rainbow. */
  sun?: () => { x: number; y: number; z: number } | null | undefined;
}

export class Rainfall {
  private pp: PostProcess | null = null;
  private quality: RainQuality;
  private lens: boolean;
  private n = 0;
  private readonly phase: number[] = [];
  private readonly z: number[] = [];
  private readonly wrap: number[] = [];
  private readonly offX: number[] = [];
  private readonly offY: number[] = [];
  private presenceNow = 0;
  private time = 0;
  private fade = 1;
  /** Current rain intensity 0..1 (set by the session each frame). */
  intensity = 0;
  /** Droplets on the lens, 0..1. */
  private lensWet = 0;
  // camera state
  private readonly lastCam = new Vector3();
  private readonly lastFwd = new Vector3();
  private readonly camVel = new Vector3();
  private yawRate = 0;
  private pitchRate = 0;
  private hasLast = false;
  private nearHint: number | undefined;
  private readonly right = new Vector3();
  private readonly up = new Vector3();
  private readonly fwd = new Vector3();
  // uniforms for the next apply
  private approach = 0;
  private shutter = 0;
  private ax = 0;
  private ay = 0;
  private bx = 0;
  private by = 0;
  private dummyDepth: RawTexture | null = null;
  /** The rainbow: the antisolar direction and world up in camera space, and its strength now (0 = not drawn). */
  private readonly bowDir = new Vector3(0, 0, 1);
  private readonly bowUp = new Vector3(0, 1, 0);
  private bow = 0;

  constructor(
    private readonly scene: Scene,
    private readonly opts: RainfallOptions,
    quality: RainQuality,
    lens: boolean,
    private readonly track: TrackLayout & { readonly length: number },
    private readonly camera: Camera,
  ) {
    this.quality = quality;
    this.lens = lens;
    this.build();
  }

  /** Depth layers currently drawn (0 when off). */
  get layers(): number {
    return this.pp ? this.n : 0;
  }

  /** Lens wetness 0..1 (debug / tests). */
  get lensWetness(): number {
    return this.lensWet;
  }

  /** Live graphics change: a different layer count is a different shader, so the pass is rebuilt. */
  setQuality(quality: RainQuality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    this.build();
  }

  setLens(on: boolean): void {
    this.lens = on;
  }

  /** Re-creates the pass so it is the last stage of the camera's chain again (after PostProcessing was rebuilt). */
  reattach(): void {
    this.build();
  }

  private build(): void {
    this.disposePass();
    const R = TUNING.weather.rain;
    const n = rainLayerCount(this.quality);
    this.n = n;
    if (n === 0) return;
    const range = R.zFar - R.zNear;
    if (this.phase.length !== n) {
      this.phase.length = this.z.length = this.wrap.length = this.offX.length = this.offY.length = 0;
      for (let i = 0; i < n; i++) {
        const p = layerPhase0(i, n, range);
        this.phase.push(p);
        const d = layerDepth(p, R.zNear, R.zFar);
        this.z.push(d.z);
        this.wrap.push(d.wrap);
        this.offX.push(i * 5.13);
        this.offY.push(i * 2.71);
      }
    }
    const engine = this.scene.getEngine();
    const name = shaderName(n);
    if (!this.dummyDepth) {
      // a 1x1 depth of 0 (= sky): no occlusion when there is no depth map
      this.dummyDepth = RawTexture.CreateRTexture(
        new Float32Array([0]),
        1,
        1,
        this.scene,
        false,
        false,
        Texture.NEAREST_SAMPLINGMODE,
        Constants.TEXTURETYPE_FLOAT,
      );
    }
    const pp = new PostProcess(name, name, {
      uniforms: [
        "uP0",
        "uP1",
        "uP2",
        "uP3",
        "uP4",
        "uP5",
        "uP6",
        "uP7",
        "uP8",
        "uP9",
        "uPA",
        ...Array.from({ length: n }, (_, i) => `uL${i}`),
      ],
      samplers: ["depthSampler"],
      size: 1,
      camera: this.camera,
      engine,
      textureType: Constants.TEXTURETYPE_UNSIGNED_BYTE,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    });
    pp.onApplyObservable.add((effect) => {
      const cam = this.camera;
      const tanY = Math.tan(cam.fov * 0.5);
      const fog = this.scene.fogColor;
      const gamma = (c: number): number => Math.pow(Math.min(1, Math.max(0, c)), 1 / 2.2);
      const aspect = engine.getAspectRatio(cam);
      const lensOn = this.lens && this.quality !== "low" && this.quality !== "off";
      effect.setFloat4("uP0", engine.getRenderWidth(), engine.getRenderHeight(), tanY * aspect, tanY);
      effect.setFloat4("uP1", R.cell, R.dropRadius, this.shutter, this.time % 1000);
      effect.setFloat4("uP2", R.zNear, R.zFar, R.fadeNear, R.fadeFar);
      effect.setFloat4("uP3", gamma(fog.r), gamma(fog.g), gamma(fog.b), this.scene.fogDensity);
      effect.setFloat4("uP4", this.ax, this.ay, this.bx, this.by);
      effect.setFloat4("uP5", this.approach, this.fade * R.alpha, this.presenceNow, R.maxStreakCells * R.cell * 0.98);
      effect.setFloat4("uP6", this.lensWet, R.lens.refract, R.lens.sizeMin, R.lens.sizeMax);
      effect.setFloat4("uP7", this.opts.brightness, aspect, lensOn ? 1 : 0, 0);
      const B = R.rainbow;
      effect.setFloat4("uP8", this.bowDir.x, this.bowDir.y, this.bowDir.z, this.bow);
      effect.setFloat4("uP9", this.bowUp.x, this.bowUp.y, this.bowUp.z, 1 / Math.max(1, B.farM - B.nearM));
      effect.setFloat4("uPA", B.nearM, B.alpha * this.opts.brightness, B.secondary, B.inner * this.opts.brightness);
      for (let i = 0; i < this.n; i++)
        effect.setFloat4(`uL${i}`, this.z[i]!, this.offX[i]!, this.offY[i]!, this.wrap[i]! + i * SNOW_SEEDS);
      const depth = sceneDepthTexture(this.scene, cam);
      effect.setTexture("depthSampler", depth ?? this.dummyDepth);
    });
    this.pp = pp;
  }

  /** Once per frame before rendering. `dt` is the frame time (s), `speedMps` the viewed car's speed. */
  update(dt: number, camera: Camera, speedMps: number): void {
    if (!this.pp) return;
    const R = TUNING.weather.rain;
    dt = Math.min(dt, 0.1);
    camera.getViewMatrix();
    const pos = camera.globalPosition;
    const w = camera.getWorldMatrix().m;
    this.right.set(w[0]!, w[1]!, w[2]!).normalize();
    this.up.set(w[4]!, w[5]!, w[6]!).normalize();
    this.fwd.set(w[8]!, w[9]!, w[10]!).normalize();
    this.time += dt;
    if (dt > 1e-4) {
      if (this.hasLast && Vector3.Distance(pos, this.lastCam) < 30) {
        const k = 1 - Math.exp(-dt * 20);
        this.camVel.x += ((pos.x - this.lastCam.x) / dt - this.camVel.x) * k;
        this.camVel.y += ((pos.y - this.lastCam.y) / dt - this.camVel.y) * k;
        this.camVel.z += ((pos.z - this.lastCam.z) / dt - this.camVel.z) * k;
        const dx = this.fwd.x - this.lastFwd.x;
        const dy = this.fwd.y - this.lastFwd.y;
        const dz = this.fwd.z - this.lastFwd.z;
        const yaw = (dx * this.right.x + dy * this.right.y + dz * this.right.z) / dt;
        const pitch = (dx * this.up.x + dy * this.up.y + dz * this.up.z) / dt;
        this.yawRate += (yaw - this.yawRate) * k;
        this.pitchRate += (pitch - this.pitchRate) * k;
      } else {
        this.camVel.set(0, 0, 0); // teleport / respawn / camera cut
        this.yawRate = this.pitchRate = 0;
      }
      this.lastCam.copyFrom(pos);
      this.lastFwd.copyFrom(this.fwd);
      this.hasLast = true;
    }
    // tunnel: no rain under the roof (and the lens dries)
    let depth = 0;
    const near = this.track.nearest(pos, this.nearHint);
    this.nearHint = near.index;
    if (near.distance < 25) depth = this.track.inTunnel(near.progress * this.track.length, near.piece);
    this.fade += (tunnelFade(depth) - this.fade) * (1 - Math.exp(-dt * 6));
    this.lensWet = lensWetnessStep(this.lensWet, this.intensity, speedMps, depth, dt);
    this.presenceNow = rainPresence(this.intensity, this.n);
    // the rainbow: opposite the sun, so along the way its light travels
    const sun = this.opts.rainbow ? this.opts.sun?.() : null;
    this.bow = 0;
    if (sun) {
      const l = Math.hypot(sun.x, sun.y, sun.z) || 1;
      const sx = sun.x / l;
      const sy = sun.y / l;
      const sz = sun.z / l;
      this.bow = rainbowStrength(this.opts.rainbow ?? 0, sy, this.intensity, this.fade);
      this.bowDir.set(
        sx * this.right.x + sy * this.right.y + sz * this.right.z,
        sx * this.up.x + sy * this.up.y + sz * this.up.z,
        sx * this.fwd.x + sy * this.fwd.y + sz * this.fwd.z,
      );
      this.bowUp.set(this.right.y, this.up.y, this.fwd.y);
    }

    const [wx, wz] = this.opts.wind;
    const vx = wx - this.camVel.x;
    const vy = -R.fallSpeed - this.camVel.y;
    const vz = wz - this.camVel.z;
    const r = this.right;
    const u = this.up;
    const f = this.fwd;
    const rel0 = vx * r.x + vy * r.y + vz * r.z;
    const rel1 = vx * u.x + vy * u.y + vz * u.z;
    const rel2 = vx * f.x + vy * f.y + vz * f.z;
    this.approach = -rel2;
    this.ax = rel0;
    this.ay = rel1;
    this.bx = -this.yawRate;
    this.by = -this.pitchRate;
    this.shutter = rainShutter(this.camVel.length());
    const range = R.zFar - R.zNear;
    const period = SNOW_CELL_PERIOD * R.cell;
    for (let i = 0; i < this.n; i++) {
      this.phase[i] = advancePhase(this.phase[i]!, this.approach, dt, range);
      const d = layerDepth(this.phase[i]!, R.zNear, R.zFar);
      this.z[i] = d.z;
      this.wrap[i] = d.wrap;
      const sway = R.swayMps * Math.sin(this.time * (0.7 + 0.17 * i) + i * 1.7);
      this.offX[i] = wrapPeriod(this.offX[i]! + (this.ax + this.bx * d.z + sway) * dt, period);
      this.offY[i] = wrapPeriod(this.offY[i]! + (this.ay + this.by * d.z) * dt, period);
    }
  }

  private disposePass(): void {
    this.pp?.dispose(this.camera);
    this.pp = null;
  }

  dispose(): void {
    this.disposePass();
    this.dummyDepth?.dispose();
    this.dummyDepth = null;
  }
}
