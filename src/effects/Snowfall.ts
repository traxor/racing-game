// Snowfall: falling snow around the camera (render only: never in the sim or on the server; maps with
// theme.weather.snow). ONE draw call: a static mesh of flake quads (4 vertices each) whose vertex shader does all the
// work, so the CPU touches nothing per flake and per frame it only sets a handful of uniforms.
//  - positions: each flake has a seed in the unit cube; `fract(seed + drift)` wraps it inside a box (TUNING.weather.snow.box)
//    centred on the camera, `drift` = (wind + fall velocity * time - camera position) / box, reduced on the CPU in doubles.
//    The flakes are fixed in the world: driving past them is real parallax, no flake follows the car.
//  - streaks: the quad is built in screen space between the flake's projected position now and a moment earlier
//    (shutter time x velocity relative to the camera), so at speed flakes streak away from the vanishing point.
//    The shutter scales with the camera speed (fully stretched at TUNING.weather.snow.streakKmh).
//  - two layers: far fine flakes and a few near large soft ones; apparent width is floored at ~1.4 px and the alpha
//    reduced by the same ratio so distant flakes shimmer instead of aliasing.
//  - depth-tested against the scene, no depth write, no shadows, fogged by hand (scene fog colour / density), tinted
//    by the fog colour. A tunnel roof mask: on a map with tunnels the vertex shader samples the day light map (R sky
//    visibility, A road height, src/track/tunnelLightMap.ts) at each flake's world position and hides the flakes below the
//    tube's ceiling, so snow stops at the portals and still falls over the mountain and outside the mouth. Until that map
//    exists (or without it) the fallback is the whole effect fading out by the camera's tunnel depth (Track.inTunnel).
// GLSL + WGSL ShaderMaterial: the only varyings are one vec4, one vec2 and two floats; no scene lights are bound.
import { Engine } from "@babylonjs/core/Engines/engine";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { SnowfallQuality } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import type { WeatherSpec } from "../maps/types";
import { makeRng } from "../scenery/MeshData";
import type { TrackLayout } from "../track/TrackLayout";
import type { NightLightHub } from "../scenery/NightLightMap";
import { NEAR_LAYER_SHARE, flakeCount, streakStretch, tunnelFade, wrapUnits } from "./snowMath";

const NAME = "snowfall";
/** Seconds of motion a full-speed streak covers. */
const SHUTTER_S = 0.05;

// uA = (box, far size, near size, time), uB = (flake velocity xyz, streak shutter s), uC = (camera velocity xyz, alpha),
// uD = (screen height px, 0, 0, 0), uE = (fog colour, fog density), uF = (flake colour, 0), drift = box-relative wrap offset
const GLSL_VERTEX = `precision highp float;
attribute vec3 position;
attribute vec2 uv;
attribute vec2 uv2;
uniform mat4 view;
uniform mat4 projection;
uniform vec4 uA; uniform vec4 uB; uniform vec4 uC; uniform vec4 uD; uniform vec4 uE; uniform vec4 uF;
uniform vec3 drift;
uniform vec4 uG; uniform vec4 uH; uniform vec4 uI;
uniform sampler2D tLight;
varying vec4 vCol;
varying vec2 vSeg;
varying float vL;
varying float vSoft;
void main() {
  float box = uA.x;
  float r = uv2.y;
  float near = uv2.x;
  vec3 u = fract(position + drift);
  vec3 rel = (u - 0.5) * box;
  rel.x += 0.35 * sin(uA.w * (0.6 + r) + r * 40.0);
  rel.z += 0.35 * cos(uA.w * (0.5 + r * 0.8) + r * 23.0);
  vec3 vcA = (view * vec4(rel, 0.0)).xyz;
  vec3 vrel = (view * vec4(uB.xyz - uC.xyz, 0.0)).xyz;
  vec3 vcB = vcA - vrel * uB.w;
  vcB.z = max(vcB.z, 0.05);
  vec4 cA = projection * vec4(vcA, 1.0);
  vec4 cB = projection * vec4(vcB, 1.0);
  float aspect = projection[1][1] / projection[0][0];
  vec2 nA = cA.xy / max(cA.w, 0.05);
  vec2 nB = cB.xy / max(cB.w, 0.05);
  vec2 d = (nB - nA) * vec2(aspect, 1.0);
  float dl = length(d);
  vec2 dir = dl > 1e-6 ? d / dl : vec2(0.0, 1.0);
  float size = mix(uA.y * (0.7 + 0.6 * r), uA.z * (0.8 + 0.5 * r), near);
  float w = size * projection[1][1] / max(vcA.z, 0.05);
  float halfMin = 1.4 / uD.x;
  float wc = max(w, halfMin);
  vec2 perp = vec2(-dir.y, dir.x);
  vec2 off = perp * uv.x * wc + dir * uv.y * wc;
  bool tail = uv.y > 0.0;
  vec4 cE = tail ? cB : cA;
  vec2 nE = (tail ? nB : nA) + vec2(off.x / aspect, off.y);
  gl_Position = vec4(nE * cE.w, cE.z, cE.w);
  float L = dl / wc;
  vSeg = vec2(uv.x, (uv.y * 0.5 + 0.5) * (L + 2.0) - 1.0);
  vL = L;
  vSoft = near;
  float edge = min(min(u.x, 1.0 - u.x), min(u.y, 1.0 - u.y));
  edge = min(edge, min(u.z, 1.0 - u.z));
  vec3 wpos = uG.xyz + rel;
  vec4 tl = texture2D(tLight, (wpos.xz - uH.xy) * uH.zw);
  float under = 1.0 - smoothstep(uI.x + tl.a * uI.y + 7.0, uI.x + tl.a * uI.y + 8.5, wpos.y);
  float roof = mix(1.0, smoothstep(0.3, 0.8, tl.r), under * uG.w);
  float fade = smoothstep(0.0, 0.1, edge) * (1.0 - smoothstep(0.34 * box, 0.5 * box, length(rel.xz))) * smoothstep(0.3, 1.6, vcA.z) * roof;
  float dist = length(rel);
  float fog = 1.0 - exp(-dist * dist * uE.w * uE.w);
  float a = mix(1.0, 0.7, near) * (0.55 + 0.45 * r) * min(1.0, w / halfMin) / (1.0 + 0.35 * max(L - 1.0, 0.0));
  vCol = vec4(mix(uF.xyz, uE.xyz, fog * 0.85), a * fade * uC.w * (1.0 - 0.7 * fog));
}
`;

const GLSL_FRAGMENT = `precision highp float;
varying vec4 vCol;
varying vec2 vSeg;
varying float vL;
varying float vSoft;
void main() {
  float along = vSeg.y - clamp(vSeg.y, 0.0, vL);
  float d = length(vec2(vSeg.x, along));
  float a = 1.0 - smoothstep(mix(0.45, 0.0, vSoft), 1.0, d);
  gl_FragColor = vec4(vCol.rgb, vCol.a * a);
}
`;

const WGSL_VERTEX = `
attribute position: vec3f;
attribute uv: vec2f;
attribute uv2: vec2f;
uniform view: mat4x4f;
uniform projection: mat4x4f;
uniform uA: vec4f;
uniform uB: vec4f;
uniform uC: vec4f;
uniform uD: vec4f;
uniform uE: vec4f;
uniform uF: vec4f;
uniform drift: vec3f;
uniform uG: vec4f;
uniform uH: vec4f;
uniform uI: vec4f;
var tLightSampler: sampler;
var tLight: texture_2d<f32>;
varying vCol: vec4f;
varying vSeg: vec2f;
varying vL: f32;
varying vSoft: f32;
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  let box = uniforms.uA.x;
  let r = vertexInputs.uv2.y;
  let near = vertexInputs.uv2.x;
  let u = fract(vertexInputs.position + uniforms.drift);
  var rel = (u - vec3f(0.5)) * box;
  rel.x = rel.x + 0.35 * sin(uniforms.uA.w * (0.6 + r) + r * 40.0);
  rel.z = rel.z + 0.35 * cos(uniforms.uA.w * (0.5 + r * 0.8) + r * 23.0);
  let vcA = (uniforms.view * vec4f(rel, 0.0)).xyz;
  let vrel = (uniforms.view * vec4f(uniforms.uB.xyz - uniforms.uC.xyz, 0.0)).xyz;
  var vcB = vcA - vrel * uniforms.uB.w;
  vcB.z = max(vcB.z, 0.05);
  let cA = uniforms.projection * vec4f(vcA, 1.0);
  let cB = uniforms.projection * vec4f(vcB, 1.0);
  let aspect = uniforms.projection[1][1] / uniforms.projection[0][0];
  let nA = cA.xy / max(cA.w, 0.05);
  let nB = cB.xy / max(cB.w, 0.05);
  let d = (nB - nA) * vec2f(aspect, 1.0);
  let dl = length(d);
  let dir = select(vec2f(0.0, 1.0), d / max(dl, 1e-6), dl > 1e-6);
  let size = mix(uniforms.uA.y * (0.7 + 0.6 * r), uniforms.uA.z * (0.8 + 0.5 * r), near);
  let w = size * uniforms.projection[1][1] / max(vcA.z, 0.05);
  let halfMin = 1.4 / uniforms.uD.x;
  let wc = max(w, halfMin);
  let perp = vec2f(-dir.y, dir.x);
  let off = perp * vertexInputs.uv.x * wc + dir * vertexInputs.uv.y * wc;
  let tail = vertexInputs.uv.y > 0.0;
  let cE = select(cA, cB, tail);
  let nE = select(nA, nB, tail) + vec2f(off.x / aspect, off.y);
  vertexOutputs.position = vec4f(nE * cE.w, cE.z, cE.w);
  let L = dl / wc;
  vertexOutputs.vSeg = vec2f(vertexInputs.uv.x, (vertexInputs.uv.y * 0.5 + 0.5) * (L + 2.0) - 1.0);
  vertexOutputs.vL = L;
  vertexOutputs.vSoft = near;
  var edge = min(min(u.x, 1.0 - u.x), min(u.y, 1.0 - u.y));
  edge = min(edge, min(u.z, 1.0 - u.z));
  let wpos = uniforms.uG.xyz + rel;
  let tl = textureSampleLevel(tLight, tLightSampler, (wpos.xz - uniforms.uH.xy) * uniforms.uH.zw, 0.0);
  let roofY = uniforms.uI.x + tl.a * uniforms.uI.y;
  let under = 1.0 - smoothstep(roofY + 7.0, roofY + 8.5, wpos.y);
  let roof = mix(1.0, smoothstep(0.3, 0.8, tl.r), under * uniforms.uG.w);
  let fade = smoothstep(0.0, 0.1, edge) * (1.0 - smoothstep(0.34 * box, 0.5 * box, length(rel.xz))) * smoothstep(0.3, 1.6, vcA.z) * roof;
  let dist = length(rel);
  let fog = 1.0 - exp(-dist * dist * uniforms.uE.w * uniforms.uE.w);
  let a = mix(1.0, 0.7, near) * (0.55 + 0.45 * r) * min(1.0, w / halfMin) / (1.0 + 0.35 * max(L - 1.0, 0.0));
  vertexOutputs.vCol = vec4f(mix(uniforms.uF.xyz, uniforms.uE.xyz, fog * 0.85), a * fade * uniforms.uC.w * (1.0 - 0.7 * fog));
}
`;

const WGSL_FRAGMENT = `
varying vCol: vec4f;
varying vSeg: vec2f;
varying vL: f32;
varying vSoft: f32;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let along = input.vSeg.y - clamp(input.vSeg.y, 0.0, input.vL);
  let d = length(vec2f(input.vSeg.x, along));
  let a = 1.0 - smoothstep(mix(0.45, 0.0, input.vSoft), 1.0, d);
  fragmentOutputs.color = vec4f(input.vCol.rgb, input.vCol.a * a);
}
`;

if (!ShaderStore.ShadersStore[`${NAME}VertexShader`]) ShaderStore.ShadersStore[`${NAME}VertexShader`] = GLSL_VERTEX;
if (!ShaderStore.ShadersStore[`${NAME}FragmentShader`]) ShaderStore.ShadersStore[`${NAME}FragmentShader`] = GLSL_FRAGMENT;
if (!ShaderStore.ShadersStoreWGSL[`${NAME}VertexShader`]) ShaderStore.ShadersStoreWGSL[`${NAME}VertexShader`] = WGSL_VERTEX;
if (!ShaderStore.ShadersStoreWGSL[`${NAME}PixelShader`]) ShaderStore.ShadersStoreWGSL[`${NAME}PixelShader`] = WGSL_FRAGMENT;

type Snow = NonNullable<WeatherSpec["snow"]>;

export class Snowfall {
  private mesh: Mesh | null = null;
  private mat: ShaderMaterial | null = null;
  private time = 0;
  private fade = 1;
  private readonly lastCam = new Vector3();
  private readonly camVel = new Vector3();
  private hasLast = false;
  private count = 0;
  private quality: SnowfallQuality;
  private readonly drift = new Vector3();
  private readonly uA = new Vector4();
  private readonly uB = new Vector4();
  private readonly uC = new Vector4();
  private readonly uD = new Vector4();
  private readonly uE = new Vector4();
  private readonly uF = new Vector4();
  private readonly uG = new Vector4();
  private readonly uH = new Vector4();
  private readonly uI = new Vector4();

  constructor(
    private readonly scene: Scene,
    private readonly snow: Snow,
    quality: SnowfallQuality,
    private readonly track: TrackLayout & { readonly length: number },
    private readonly lightHub: NightLightHub,
  ) {
    this.quality = quality;
    this.build();
  }

  /** Flake quads currently drawn (0 when off). */
  get flakes(): number {
    return this.count;
  }

  /** Live graphics change: rebuilds the mesh for the new flake count (the material is kept). */
  setQuality(quality: SnowfallQuality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    this.build();
  }

  private build(): void {
    this.mesh?.dispose(false, false);
    this.mesh = null;
    const n = flakeCount(this.quality, this.snow.density);
    this.count = n;
    if (n === 0) return;
    const scene = this.scene;
    if (!this.mat) {
      const m = new ShaderMaterial(
        NAME,
        scene,
        { vertex: NAME, fragment: NAME },
        {
          attributes: ["position", "uv", "uv2"],
          uniforms: ["view", "projection", "uA", "uB", "uC", "uD", "uE", "uF", "uG", "uH", "uI", "drift"],
          samplers: ["tLight"],
          needAlphaBlending: true,
          shaderLanguage: scene.getEngine().isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
        },
      );
      m.backFaceCulling = false;
      m.alphaMode = Engine.ALPHA_COMBINE;
      m.disableDepthWrite = true;
      m.fogEnabled = false;
      m.setTexture("tLight", this.lightHub.texture); // bound before the first draw (the warm-up renders before update())
      this.mat = m;
    }
    const rnd = makeRng(8118);
    const positions = new Float32Array(n * 12);
    const uvs = new Float32Array(n * 8);
    const uvs2 = new Float32Array(n * 8);
    const indices = new Uint32Array(n * 6);
    const corners = [-1, -1, 1, -1, 1, 1, -1, 1];
    for (let i = 0; i < n; i++) {
      const sx = rnd();
      const sy = rnd();
      const sz = rnd();
      const near = rnd() < NEAR_LAYER_SHARE ? 1 : 0;
      const r = rnd();
      for (let c = 0; c < 4; c++) {
        const v = i * 4 + c;
        positions[v * 3] = sx;
        positions[v * 3 + 1] = sy;
        positions[v * 3 + 2] = sz;
        uvs[v * 2] = corners[c * 2]!;
        uvs[v * 2 + 1] = corners[c * 2 + 1]!;
        uvs2[v * 2] = near;
        uvs2[v * 2 + 1] = r;
      }
      indices.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    }
    const mesh = new Mesh("snowfall", scene);
    const vd = new VertexData();
    vd.positions = positions;
    vd.uvs = uvs;
    vd.uvs2 = uvs2;
    vd.indices = indices;
    vd.applyToMesh(mesh, false);
    mesh.material = this.mat;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.isPickable = false;
    mesh.doNotSyncBoundingInfo = true;
    mesh.receiveShadows = false;
    mesh.setEnabled(this.fade > 0.01);
    this.mesh = mesh;
  }

  /** Once per frame before rendering. `dt` is the frame time (s). */
  update(dt: number, camera: Camera): void {
    const mat = this.mat;
    const mesh = this.mesh;
    if (!mat || !mesh) return;
    const S = TUNING.weather.snow;
    const pos = camera.globalPosition;
    this.time += dt;
    if (dt > 1e-4) {
      if (this.hasLast) {
        if (Vector3.Distance(pos, this.lastCam) < 30) {
          const k = 1 - Math.exp(-dt * 12);
          this.camVel.x += ((pos.x - this.lastCam.x) / dt - this.camVel.x) * k;
          this.camVel.y += ((pos.y - this.lastCam.y) / dt - this.camVel.y) * k;
          this.camVel.z += ((pos.z - this.lastCam.z) / dt - this.camVel.z) * k;
        } else this.camVel.set(0, 0, 0); // teleport / respawn / camera cut
      }
      this.lastCam.copyFrom(pos);
      this.hasLast = true;
    }
    // tunnel: no snow under the roof (the camera's nearest road point; only when it is near the road at all)
    const hub = this.lightHub;
    const masked = hub.tunnelReady;
    let depth = 0;
    if (!masked) {
      const near = this.track.nearest(pos);
      if (near.distance < 25) depth = this.track.inTunnel(near.progress * this.track.length);
    }
    this.fade += (tunnelFade(depth) - this.fade) * (1 - Math.exp(-dt * 6));
    mesh.setEnabled(this.fade > 0.01);
    if (this.fade <= 0.01) return;

    const [wx, wz] = this.snow.wind;
    const box = S.box;
    const t = this.time;
    const fog = this.scene.fogColor;
    mat.setVector3("drift", this.drift.set(wrapUnits(wx * t - pos.x, box), wrapUnits(-S.fallSpeed * t - pos.y, box), wrapUnits(wz * t - pos.z, box)));
    mat.setVector4("uA", this.uA.set(box, this.snow.flakeSize, this.snow.flakeSize * 3.0, t % 1000));
    mat.setVector4("uB", this.uB.set(wx, -S.fallSpeed, wz, SHUTTER_S * (0.25 + 0.75 * streakStretch(this.camVel.length()))));
    mat.setVector4("uC", this.uC.set(this.camVel.x, this.camVel.y, this.camVel.z, this.fade));
    mat.setVector4("uD", this.uD.set(this.scene.getEngine().getRenderHeight(), 0, 0, 0));
    mat.setVector4("uE", this.uE.set(fog.r, fog.g, fog.b, this.scene.fogDensity));
    mat.setVector4("uF", this.uF.set(0.55 + 0.45 * fog.r, 0.57 + 0.43 * fog.g, 0.6 + 0.4 * fog.b, 0));
    // the roof mask's light map (a 1x1 placeholder with the mask switched off until a tunnel map is installed)
    mat.setTexture("tLight", hub.texture);
    mat.setVector4("uG", this.uG.set(pos.x, pos.y, pos.z, masked ? 1 : 0));
    mat.setVector4("uH", this.uH.set(hub.frame.originX, hub.frame.originZ, hub.frame.invWidth, hub.frame.invHeight));
    mat.setVector4("uI", this.uI.set(hub.heightMin, hub.heightRange, 0, 0));
  }

  dispose(): void {
    this.mesh?.dispose(false, false);
    this.mesh = null;
    this.mat?.dispose(false, true);
    this.mat = null;
  }
}
