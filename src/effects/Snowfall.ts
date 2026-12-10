// Snowfall: a cheap full-screen snow overlay (render only: never in the sim or on the server; maps with
// theme.weather.snow). One post-process pass at the END of the camera's chain (after the tone mapper, SSAO and motion
// blur, so the flakes are neither blurred nor graded; the HUD is a GUI layer outside the chain). No meshes and no
// per-flake CPU work: per frame the CPU updates a few uniforms and a handful of per-layer numbers.
//  - layers in depth, starfield style: 4 / 7 planes facing the camera at view depth z_i in [zNear, zFar]. Each plane
//    holds a hashed grid of flakes in its own metric coordinates (metres on the plane), so a flake's size on screen is
//    size / z: near layers are big and soft, far ones fine.
//  - forward motion: every frame each layer's depth decreases by the camera's speed toward it (the camera velocity
//    minus the flakes' own, along the view axis) and wraps from zNear back to zFar with a new hash seed; the alpha
//    fades in at the far end and out at the near end, so nothing pops. Driving makes flakes stream out of the vanishing
//    point; standing still they only fall.
//  - lateral / vertical / turning: per layer a 2D offset accumulates (in doubles, wrapped by the hash period) minus the
//    camera's view-space x / y velocity, plus gravity and wind in view space, minus yaw / pitch rate * z_i (a turning
//    camera sweeps near flakes faster than far ones).
//  - streaks: each flake is a capsule from where it was one shutter ago to where it is, the shutter growing with the
//    camera speed. The flake's screen motion is d(q/z)/dt = qdot/z + q*approach/z^2 (snowMath.streakVector); the
//    fragment shader samples 3 cells along the streak and takes the best capsule.
//  - occlusion: the scene's view-space depth (Atmosphere's DepthRenderer, or Water's own; found in scene._depthRenderer)
//    hides every flake behind geometry (a wall, the car). Without any depth map the flakes are drawn unoccluded.
//  - tinted by the fog colour, far layers fade into the fog; the whole effect fades by the camera's tunnel depth
//    (Track.inTunnel), so there is no snow under a roof; it comes back over the portal ramp when driving out.
// GLSL + WGSL, generated per layer count (the layers are unrolled: no uniform arrays).
import { Constants } from "@babylonjs/core/Engines/constants";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { DepthRenderer } from "@babylonjs/core/Rendering/depthRenderer";
import type { Scene } from "@babylonjs/core/scene";
import type { SnowfallQuality } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import type { WeatherSpec } from "../maps/types";
import type { TrackLayout } from "../track/TrackLayout";
import {
  SNOW_CELL_PERIOD,
  SNOW_SEEDS,
  advancePhase,
  layerCount,
  layerDepth,
  layerPhase0,
  presence,
  streakStretch,
  tunnelFade,
  wrapPeriod,
} from "./snowMath";

const NAME = "racingSnow";

// uP0 = (screen w, h px, tanX, tanY), uP1 = (cell m, flake radius m, shutter s, time s), uP2 = (zNear, zFar, fadeNear,
// fadeFar), uP3 = (fog colour (display space), fog density), uP4 = (a.x, a.y, b.x, b.y): lateral view velocity of a flake
// relative to the camera, qdot = a + b * z, uP5 = (approach m/s, global alpha, presence, max streak m),
// uL<i> = (layer depth z, offset x, offset y, seed)
function glsl(n: number): string {
  const decl = Array.from({ length: n }, (_, i) => `uniform vec4 uL${i};`).join("\n");
  const calls = Array.from(
    { length: n },
    (_, i) => `  r = snowLayer(uL${i}, ndcT, zs); col = mix(col, r.rgb, r.a);`,
  ).join("\n");
  return `precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D depthSampler;
uniform vec4 uP0; uniform vec4 uP1; uniform vec4 uP2; uniform vec4 uP3; uniform vec4 uP4; uniform vec4 uP5;
${decl}
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float u01(uint h) { return float(h >> 8u) * (1.0 / 16777216.0); }
vec4 snowLayer(vec4 L, vec2 ndcT, float zs) {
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
  float soft = 1.0 - smoothstep(2.0, 10.0, z);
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
    float r = uP1.y * (0.6 + 0.8 * h3);
    float reff = max(r, 0.9 * pxM);
    float a = 1.0 - smoothstep(mix(0.45, 0.0, soft) * reff, reff, d);
    a *= min(1.0, r / reff) * (0.55 + 0.45 * h0 / uP5.z) / (1.0 + 0.35 * max(sl / reff - 1.0, 0.0));
    best = max(best, a);
  }
  float fogK = 1.0 - exp(-z * z * uP3.w * uP3.w);
  vec3 fc = mix(mix(vec3(0.97, 0.98, 1.0), uP3.rgb, 0.25), uP3.rgb, fogK * 0.85);
  return vec4(fc, best * fade * uP5.y * (1.0 - 0.7 * fogK));
}
void main(void) {
  vec4 base = texture2D(textureSampler, vUV);
  if (uP5.y <= 0.001) { gl_FragColor = base; return; }
  ivec2 dims = textureSize(depthSampler, 0);
  float zd = texelFetch(depthSampler, ivec2(vUV * vec2(dims)), 0).r;
  float zs = zd <= 0.0 ? 1e9 : zd;
  vec2 ndcT = (vUV * 2.0 - 1.0) * uP0.zw;
  vec3 col = base.rgb;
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
    (_, i) => `  r = snowLayer(uniforms.uL${i}, ndcT, zs); col = mix(col, r.rgb, r.a);`,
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
${decl}
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn u01(h: u32) -> f32 { return f32(h >> 8u) * (1.0 / 16777216.0); }
fn snowLayer(L: vec4f, ndcT: vec2f, zs: f32) -> vec4f {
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
  let soft = 1.0 - smoothstep(2.0, 10.0, z);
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
    let r = uniforms.uP1.y * (0.6 + 0.8 * h3);
    let reff = max(r, 0.9 * pxM);
    var a = 1.0 - smoothstep(mix(0.45, 0.0, soft) * reff, reff, d);
    a = a * min(1.0, r / reff) * (0.55 + 0.45 * h0 / uniforms.uP5.z) / (1.0 + 0.35 * max(sl / reff - 1.0, 0.0));
    best = max(best, a);
  }
  let fogK = 1.0 - exp(-z * z * uniforms.uP3.w * uniforms.uP3.w);
  let fc = mix(mix(vec3f(0.97, 0.98, 1.0), uniforms.uP3.rgb, 0.25), uniforms.uP3.rgb, fogK * 0.85);
  return vec4f(fc, best * fade * uniforms.uP5.y * (1.0 - 0.7 * fogK));
}
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let base = textureSample(textureSampler, textureSamplerSampler, input.vUV);
  if (uniforms.uP5.y <= 0.001) { fragmentOutputs.color = base; return fragmentOutputs; }
  let dims = vec2f(textureDimensions(depthSampler, 0));
  let zd = textureLoad(depthSampler, vec2i(input.vUV * dims), 0).r;
  let zs = select(zd, 1e9, zd <= 0.0);
  let ndcT = (input.vUV * 2.0 - 1.0) * uniforms.uP0.zw;
  var col = base.rgb;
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

type Snow = NonNullable<WeatherSpec["snow"]>;

/** The scene's view-space depth renderer: Atmosphere's, else Water's own (null on the low preset: no occlusion). */
function findDepth(scene: Scene, camera: Camera): DepthRenderer | null {
  const reg = (scene as unknown as { _depthRenderer?: Record<string, DepthRenderer> })._depthRenderer;
  return reg?.[`atmosphere_${camera.uniqueId}`] ?? reg?.[String(camera.uniqueId)] ?? null;
}

export class Snowfall {
  private pp: PostProcess | null = null;
  private quality: SnowfallQuality;
  private n = 0;
  private readonly phase: number[] = [];
  private readonly z: number[] = [];
  private readonly wrap: number[] = [];
  private readonly offX: number[] = [];
  private readonly offY: number[] = [];
  private presenceNow = 0;
  private time = 0;
  private fade = 1;
  // camera state
  private readonly lastCam = new Vector3();
  private readonly lastFwd = new Vector3();
  private readonly camVel = new Vector3();
  private yawRate = 0;
  private pitchRate = 0;
  private hasLast = false;
  /** Hint for the camera's `track.nearest` (waypoint index). */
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

  constructor(
    private readonly scene: Scene,
    private readonly snow: Snow,
    quality: SnowfallQuality,
    private readonly track: TrackLayout & { readonly length: number },
    private readonly camera: Camera,
  ) {
    this.quality = quality;
    this.build();
  }

  /** Depth layers currently drawn (0 when off). */
  get layers(): number {
    return this.pp ? this.n : 0;
  }

  /** Live graphics change: a different layer count is a different shader, so the pass is rebuilt. */
  setQuality(quality: SnowfallQuality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    this.build();
  }

  /** Re-creates the pass so it is the last stage of the camera's chain again (after PostProcessing was rebuilt). */
  reattach(): void {
    this.build();
  }

  private build(): void {
    this.disposePass();
    const S = TUNING.weather.snow;
    const n = layerCount(this.quality);
    this.n = n;
    if (n === 0) return;
    const range = S.zFar - S.zNear;
    this.presenceNow = presence(this.snow.density, n);
    if (this.phase.length !== n) {
      this.phase.length = this.z.length = this.wrap.length = this.offX.length = this.offY.length = 0;
      for (let i = 0; i < n; i++) {
        const p = layerPhase0(i, n, range);
        this.phase.push(p);
        const d = layerDepth(p, S.zNear, S.zFar);
        this.z.push(d.z);
        this.wrap.push(d.wrap);
        this.offX.push(i * 7.31);
        this.offY.push(i * 3.17);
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
      uniforms: ["uP0", "uP1", "uP2", "uP3", "uP4", "uP5", ...Array.from({ length: n }, (_, i) => `uL${i}`)],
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
      effect.setFloat4(
        "uP0",
        engine.getRenderWidth(),
        engine.getRenderHeight(),
        tanY * engine.getAspectRatio(cam),
        tanY,
      );
      effect.setFloat4("uP1", S.cell, this.snow.flakeSize, this.shutter, this.time % 1000);
      effect.setFloat4("uP2", S.zNear, S.zFar, S.fadeNear, S.fadeFar);
      effect.setFloat4("uP3", gamma(fog.r), gamma(fog.g), gamma(fog.b), this.scene.fogDensity);
      effect.setFloat4("uP4", this.ax, this.ay, this.bx, this.by);
      effect.setFloat4("uP5", this.approach, this.fade, this.presenceNow, S.maxStreakCells * S.cell * 0.98);
      for (let i = 0; i < this.n; i++)
        effect.setFloat4(`uL${i}`, this.z[i]!, this.offX[i]!, this.offY[i]!, this.wrap[i]! + i * SNOW_SEEDS);
      const depth = findDepth(this.scene, cam)?.getDepthMap();
      effect.setTexture("depthSampler", depth ?? this.dummyDepth);
    });
    this.pp = pp;
  }

  /** Once per frame before rendering. `dt` is the frame time (s). */
  update(dt: number, camera: Camera): void {
    if (!this.pp) return;
    const S = TUNING.weather.snow;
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
        // turning: how fast the view axis moves along the camera's own right / up (rad/s, small angles)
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
    // tunnel: no snow under the roof (the camera's nearest road point; only when it is near the road at all)
    let depth = 0;
    const near = this.track.nearest(pos, this.nearHint);
    this.nearHint = near.index;
    if (near.distance < 25) depth = this.track.inTunnel(near.progress * this.track.length);
    this.fade += (tunnelFade(depth) - this.fade) * (1 - Math.exp(-dt * 6));

    // the flakes' velocity relative to the camera, in view axes (x right, y up, z forward)
    const [wx, wz] = this.snow.wind;
    const vx = wx - this.camVel.x;
    const vy = -S.fallSpeed - this.camVel.y;
    const vz = wz - this.camVel.z;
    const r = this.right;
    const u = this.up;
    const f = this.fwd;
    // the flake velocity in view axes (what `toView` gives, without its arrays)
    const rel0 = vx * r.x + vy * r.y + vz * r.z;
    const rel1 = vx * u.x + vy * u.y + vz * u.z;
    const rel2 = vx * f.x + vy * f.y + vz * f.z;
    this.approach = -rel2;
    this.ax = rel0;
    this.ay = rel1;
    this.bx = -this.yawRate;
    this.by = -this.pitchRate;
    this.shutter = S.shutterS * (0.25 + 0.75 * streakStretch(this.camVel.length()));
    const range = S.zFar - S.zNear;
    const period = SNOW_CELL_PERIOD * S.cell;
    for (let i = 0; i < this.n; i++) {
      this.phase[i] = advancePhase(this.phase[i]!, this.approach, dt, range);
      const d = layerDepth(this.phase[i]!, S.zNear, S.zFar);
      this.z[i] = d.z;
      this.wrap[i] = d.wrap;
      // a gentle sway per layer (gusts): flakes drift side to side instead of falling in straight lines
      const sway = S.swayMps * Math.sin(this.time * (0.5 + 0.13 * i) + i * 2.1);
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
