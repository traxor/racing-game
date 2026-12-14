// SkidMarks: dark rubber strips left by sliding tyres on the road, churned-soil ruts on grass and dirt
// (colour per map terrain surface). Visual only (never touches physics or the sim).
//
// One mesh for all cars: a ring buffer of quads (TUNING.skidMarks.maxSegments, oldest overwritten).
// Each wheel has a "strip": while the wheel slides on the road we append a quad from the wheel's last
// mark point to its current contact point (after it moved minSegmentLength). Each quad has its own colour,
// so a strip running from the road onto the grass changes from rubber to soil. The strip breaks when
// the wheel stops sliding, leaves the ground, or jumps (teleport). Quads follow the ray contact
// point and ground normal (lifted a little), so they lie on banked / hilly road. Fading is done on the GPU:
// each vertex stores (birth time, intensity, kind) in its colour attribute (session time, so marks freeze while
// paused) and MarkMultiplyPlugin's vertex code turns that into the tint (per kind, uniforms) and the faded alpha
// from a time uniform. Only the ring slots written in a frame are uploaded (ringRange.ts).
//
// Look: a small generated texture atlas (u: left half = tyre on asphalt, right half = rut in soil; v repeats
// along the strip) times the vertex colour gives a tint, which MULTIPLIES the ground underneath (multiply
// blending, faded towards "no change" by alpha in MarkMultiplyPlugin). So the marks take the ground's own
// lighting, shadows and texture: rubber darkens the asphalt; on grass/dirt the tint pulls the ground towards
// churned brown earth, with a darker trough, tread-block imprints and ragged edges.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Constants } from "@babylonjs/core/Engines/constants";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { Material } from "@babylonjs/core/Materials/material";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { TerrainSpec } from "../maps/types";
import type { Car } from "../vehicle/Car";
import { ringRanges } from "./ringRange";

interface WheelStrip {
  /** A mark point exists (the strip is open). */
  active: boolean;
  /** An edge pair exists (at least one quad was written in this strip). */
  hasEdge: boolean;
  last: Vector3; // last mark point (lifted)
  seen: Vector3; // contact point at the previous update (jump detection)
  seenValid: boolean;
  /** Session time the wheel last touched the ground. */
  groundedAt: number;
  edgeL: Vector3;
  edgeR: Vector3;
  /** Distance along the strip, metres (texture v). */
  dist: number;
}

const FRONT_WHEELS = 2; // wheel indices 0,1 are the front axle (RaycastVehicle)

function newStrip(): WheelStrip {
  return {
    active: false,
    hasEdge: false,
    last: new Vector3(),
    seen: new Vector3(),
    seenValid: false,
    groundedAt: -Infinity,
    edgeL: new Vector3(),
    edgeR: new Vector3(),
    dist: 0,
  };
}

// ------------------------------------------------------------------ multiply blending

/** Shared with the plugin: the session time the marks fade against. */
interface MarkState {
  time: number;
}

const KIND_RUBBER = 0;
const KIND_SOIL = 1;
const KIND_ICE = 2;
/** Rubber laid on wet asphalt (v31 WP5): the rubber tint, a shorter life (TUNING.weather.skidWetFadeScale, skRubber.w). */
const KIND_WET = 3;

const GLSL_VERTEX = `
{
  float skAge = skP.x - colorUpdated.r;
  float skLs = colorUpdated.b > 2.5 ? skRubber.w : (colorUpdated.b > 1.5 ? skP.w : 1.0);
  float skA = colorUpdated.r < 0.0 ? 0.0 : clamp(1.0 - (skAge - skP.y * skLs) / (skP.z * skLs), 0.0, 1.0);
  vec3 skTint = colorUpdated.b > 2.5 ? skRubber.rgb : (colorUpdated.b > 1.5 ? skIce.rgb : (colorUpdated.b > 0.5 ? skSoil.rgb : skRubber.rgb));
  vColor = vec4(skTint, skA * colorUpdated.g);
}
`;
const WGSL_VERTEX = `
{
  let skAge = uniforms.skP.x - colorUpdated.r;
  let skLs = select(select(1.0, uniforms.skP.w, colorUpdated.b > 1.5), uniforms.skRubber.w, colorUpdated.b > 2.5);
  let skA = select(clamp(1.0 - (skAge - uniforms.skP.y * skLs) / (uniforms.skP.z * skLs), 0.0, 1.0), 0.0, colorUpdated.r < 0.0);
  var skTint = uniforms.skRubber.rgb;
  if (colorUpdated.b > 2.5) { skTint = uniforms.skRubber.rgb; } else if (colorUpdated.b > 1.5) { skTint = uniforms.skIce.rgb; } else if (colorUpdated.b > 0.5) { skTint = uniforms.skSoil.rgb; }
  vertexOutputs.vColor = vec4f(skTint, skA * colorUpdated.g);
}
`;

/** Two jobs. Vertex: the colour attribute holds (birth, intensity, kind); this computes the vertex colour
 *  (tint per kind from uniforms, alpha = intensity x fade from the time uniform): no CPU fade and no per-frame
 *  colour upload. Fragment: turns the (tint, alpha) output into a multiply factor mix(1, tint, alpha) for
 *  ALPHA_MULTIPLY blending (dst * src), so alpha still fades the mark out. Adds no varyings. */
class MarkMultiplyPlugin extends MaterialPluginBase {
  constructor(
    material: Material,
    private readonly state: MarkState,
    private readonly soil: readonly number[],
  ) {
    super(material, "MarkMultiply", 220, {});
    this._enable(true);
  }

  override getClassName(): string {
    return "MarkMultiplyPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; vertex: string; fragment: string } {
    return {
      ubo: [
        { name: "skP", size: 4, type: "vec4" },
        { name: "skRubber", size: 4, type: "vec4" },
        { name: "skSoil", size: 4, type: "vec4" },
        { name: "skIce", size: 4, type: "vec4" },
      ],
      vertex: "uniform vec4 skP;\nuniform vec4 skRubber;\nuniform vec4 skSoil;\nuniform vec4 skIce;",
      fragment: "",
    };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    const t = TUNING.skidMarks;
    uniformBuffer.updateFloat4("skP", this.state.time, t.lifeSeconds, t.fadeSeconds, t.ice.lifeScale);
    uniformBuffer.updateFloat4("skRubber", t.color[0], t.color[1], t.color[2], TUNING.weather.skidWetFadeScale);
    uniformBuffer.updateFloat4("skSoil", this.soil[0]!, this.soil[1]!, this.soil[2]!, 0);
    uniformBuffer.updateFloat4("skIce", t.ice.color[0], t.ice.color[1], t.ice.color[2], 0);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    if (shaderType === "vertex") return { CUSTOM_VERTEX_MAIN_END: wgsl ? WGSL_VERTEX : GLSL_VERTEX };
    if (shaderType !== "fragment") return null;
    return {
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: wgsl
        ? "color = vec4f(mix(vec3f(1.0), color.rgb, clamp(color.a, 0.0, 1.0)), 1.0);"
        : "color = vec4(mix(vec3(1.0), color.rgb, clamp(color.a, 0.0, 1.0)), 1.0);",
    };
  }
}

// ------------------------------------------------------------------ texture atlas

const TEX_W = 128; // two halves of 64 px across the strip
const TEX_H = 64; // along the strip (repeats)
const HALF_U = 0.5;
const U_PAD = 1.5 / TEX_W; // keeps bilinear filtering inside each half

function hash2(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Smooth value noise, tiling with period (px, py) cells. */
function vnoise(x: number, y: number, px: number, py: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const h = (a: number, b: number): number => hash2(((a % px) + px) % px, ((b % py) + py) % py);
  const a = h(ix, iy);
  const b = h(ix + 1, iy);
  const c = h(ix, iy + 1);
  const d = h(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
}

/** RGBA8 atlas: rgb multiplies the vertex colour, a multiplies the vertex alpha. */
function buildAtlas(): Uint8Array {
  const data = new Uint8Array(TEX_W * TEX_H * 4);
  const half = TEX_W / 2;
  for (let y = 0; y < TEX_H; y++) {
    const v = y / TEX_H;
    for (let x = 0; x < TEX_W; x++) {
      const soil = x >= half;
      const u = ((x % half) + 0.5) / half; // 0..1 across the strip
      let r = 1;
      let a: number;
      if (!soil) {
        // rubber: soft edges, four faint longitudinal grooves, slight smearing along the strip
        const edge = smooth(0, 0.12, u) * smooth(0, 0.12, 1 - u);
        const groove = Math.abs(Math.sin(u * Math.PI * 4.5)) < 0.18 ? 0.6 : 1;
        a = edge * groove * (0.82 + 0.18 * vnoise(u * 6, v * 24, 6, 24));
      } else {
        const n1 = vnoise(u * 8, v * 16, 8, 16);
        const n2 = vnoise(u * 20, v * 40, 20, 40);
        const across = Math.abs(u - 0.5) * 2; // 0 centre .. 1 edge
        // ragged outline: the berm edge wanders along the strip
        const outline = 0.88 + 0.12 * vnoise(1.5 + u * 0.01, v * 12, 4, 12) - 0.1 * n2;
        a = 1 - smooth(outline - 0.12, outline, across);
        // tread-block imprints in the trough: offset blocks repeating along the strip
        const row = Math.floor(v * 10);
        const blockU = (u * 4 + (row % 2) * 0.5) % 1;
        const blockV = (v * 10) % 1;
        const block = blockU > 0.15 && blockU < 0.85 && blockV > 0.2 && blockV < 0.8;
        const trough = 1 - smooth(0.45, 0.7, across);
        // dark churned centre, imprints darker still; lighter pushed-up berms towards the edges
        r = 0.78 + 0.2 * (1 - trough) + 0.1 * (n1 - 0.5);
        if (block && trough > 0.5) r -= 0.1;
        // clods: a few bright lumps on the berms, holes of grass showing through in the trough
        if (across > 0.6 && n2 > 0.72) r = Math.min(1, r + 0.18);
        if (trough > 0.5 && n2 < 0.2) a *= 0.55;
      }
      const o = (y * TEX_W + x) * 4;
      const c = Math.round(Math.min(Math.max(r, 0), 1) * 255);
      data[o] = c;
      data[o + 1] = c;
      data[o + 2] = c;
      data[o + 3] = Math.round(Math.min(Math.max(a, 0), 1) * 255);
    }
  }
  return data;
}

export class SkidMarks {
  readonly mesh: Mesh;
  private readonly material: StandardMaterial;
  private readonly cars: readonly Car[];
  private readonly strips: WheelStrip[][];
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly uvs: Float32Array;
  private readonly texture: RawTexture;
  private readonly markState: MarkState = { time: 0 };
  private readonly ranges = new Int32Array(4);
  private readonly max: number;
  /** Rut colour off the asphalt for this map's terrain. */
  private readonly soil: readonly number[];
  private head = 0;
  /** Wall-clock ms of the previous update() (jump detection), or -1. */
  private lastWall = -1;
  /** Ring head at the start of this frame's update (the slots from here to `head` were written). */
  private frameStart = 0;
  private disposed = false;

  // scratch
  private readonly d = new Vector3();
  private readonly side = new Vector3();
  private readonly cur = new Vector3();

  constructor(scene: Scene, cars: readonly Car[], surface: TerrainSpec["surface"]) {
    const t = TUNING.skidMarks;
    this.cars = cars;
    this.soil = t.offRoad.color[surface];
    this.max = t.maxSegments;
    this.strips = cars.map(() => [newStrip(), newStrip(), newStrip(), newStrip()]);
    this.positions = new Float32Array(this.max * 12);
    this.colors = new Float32Array(this.max * 16);
    this.uvs = new Float32Array(this.max * 8);
    const indices = new Uint32Array(this.max * 6);
    for (let i = 0; i < this.max; i++) {
      const v = i * 4;
      indices.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], i * 6);
    }
    for (let i = 0; i < this.max * 4; i++) {
      this.colors[i * 4] = -1; // birth < 0: not drawn
    }

    const mesh = new Mesh("skidMarks", scene);
    const vd = new VertexData();
    vd.positions = this.positions;
    vd.colors = this.colors;
    vd.uvs = this.uvs;
    vd.indices = indices;
    vd.applyToMesh(mesh, true);
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true; // positions change every frame; skip bounds-based culling
    mesh.hasVertexAlpha = true;
    mesh.useVertexColors = true;
    mesh.receiveShadows = false;
    mesh.doNotSyncBoundingInfo = true;
    mesh.renderingGroupId = 0;

    const mat = new StandardMaterial("skidMarksMat", scene);
    mat.disableLighting = true;
    mat.diffuseColor = Color3.White(); // the colour comes from the vertex colours x the atlas
    const tex = new RawTexture(
      buildAtlas(),
      TEX_W,
      TEX_H,
      Constants.TEXTUREFORMAT_RGBA,
      scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    tex.name = "skidMarksAtlas";
    tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    tex.hasAlpha = true;
    mat.diffuseTexture = tex;
    mat.useAlphaFromDiffuseTexture = true;
    this.texture = tex;
    new MarkMultiplyPlugin(mat, this.markState, this.soil);
    mat.specularColor = Color3.Black();
    // disableLighting: the output is (emissive + ambient) x texture x vertex colour, so white emissive = unlit
    mat.emissiveColor = Color3.White();
    mat.ambientColor = Color3.Black();
    mat.fogEnabled = false; // a multiply factor must not be fogged (fog already sits in the ground below)
    mat.backFaceCulling = false;
    mat.needDepthPrePass = false;
    mat.disableDepthWrite = true;
    mat.alphaMode = Constants.ALPHA_MULTIPLY;
    mat.zOffset = t.depthBias;
    mat.zOffsetUnits = t.depthBias;
    mesh.material = mat;
    this.mesh = mesh;
    this.material = mat;
    mesh.isVisible = true;
  }

  /** Per frame: extends the strips from the cars' current wheel contacts and fades old segments. */
  update(now: number): void {
    if (this.disposed) return;
    const t = TUNING.skidMarks;
    this.markState.time = now;
    this.frameStart = this.head;
    // Wall-clock time since the previous update: replica cars move with the server's real time while the session's
    // frame dt is capped, and a slow frame moves a fast car metres, so the jump test must allow for it.
    const wall = performance.now();
    const elapsed = this.lastWall < 0 ? 0 : Math.min(1, (wall - this.lastWall) / 1000);
    this.lastWall = wall;
    for (let ci = 0; ci < this.cars.length; ci++) {
      const car = this.cars[ci]!;
      const strips = this.strips[ci]!;
      const slip = Math.abs(car.lateralSpeed);
      // farther than the car could have travelled since the last update (with margin) = a teleport / respawn
      // a hitch (a frame longer than maxFrameGap) leaves a gap rather than a long straight chord across a curve
      const jump = elapsed > t.maxFrameGap ? 0 : t.breakDistance + (car.speedKmh / 3.6) * elapsed * t.breakSpeedFactor;
      const states = car.wheelStates;
      for (let wi = 0; wi < 4; wi++) {
        const s = strips[wi]!;
        const w = states[wi]!;
        const front = wi < FRONT_WHEELS;
        const off = w.offRoad;
        const onIce = w.surface === "ice";
        // hysteresis: a strip that is already open keeps going down to `keep` x the threshold, so a slip
        // hovering around the threshold gives one continuous mark instead of dashes
        const k = s.active ? t.keep : 1;
        const sliding = car.drifting || slip > t.lateralSpeed * k;
        const frontMin = (off ? t.offRoad.frontLateralSpeed : t.frontLateralSpeed) * k;
        const marks = w.grounded && !car.wrecked && sliding && (!front || slip > frontMin);
        const p = w.grounded ? car.wheelContact(wi) : null;
        // a wheel skipping over a bump for a moment keeps its strip open (no gap in the rut)
        if (!p && s.active && !car.wrecked && now - s.groundedAt < t.airGrace) continue;
        if (p) s.groundedAt = now;
        // a jump since the previous update (teleport / respawn) breaks the strip
        if (p && s.seenValid && Vector3.DistanceSquared(p, s.seen) > jump * jump) this.breakStrip(s);
        if (p) {
          s.seen.copyFrom(p);
          s.seenValid = true;
        } else s.seenValid = false;
        if (!marks || !p) {
          this.breakStrip(s);
          continue;
        }
        const n = car.wheelNormal(wi);
        this.cur.copyFrom(n).scaleInPlace(t.lift).addInPlace(p);
        if (!s.active) {
          s.active = true;
          s.hasEdge = false;
          s.last.copyFrom(this.cur);
          continue;
        }
        this.cur.subtractToRef(s.last, this.d);
        const len = this.d.length();
        if (len < t.minSegmentLength) continue;
        // lateral direction of the strip on the ground plane
        Vector3.CrossToRef(n, this.d, this.side);
        const sl = this.side.length();
        if (sl < 1e-6) continue;
        const width = onIce ? t.width * t.ice.widthScale : off ? t.width * t.offRoad.widthScale : t.width;
        this.side.scaleInPlace((width * 0.5) / sl);
        const slipFactor = Math.min(1, Math.max(0, (slip - t.lateralSpeed) / (t.fullSlipSpeed - t.lateralSpeed)));
        // ice (the ploughed lane): pale scratches that BRIGHTEN the dark ice (a multiply factor above 1), short-lived
        const minA = onIce ? t.ice.minAlpha : off ? t.offRoad.minAlpha : t.minAlpha;
        const inten =
          (minA + (1 - minA) * slipFactor) * (onIce ? t.ice.maxAlpha : off ? t.offRoad.maxAlpha : t.maxAlpha);
        const kind = onIce ? KIND_ICE : off ? KIND_SOIL : w.wet > 0.3 ? KIND_WET : KIND_RUBBER;
        this.writeSegment(s, inten, now, kind, len, width);
      }
    }
    this.upload();
  }

  /** Removes all marks and breaks every strip (race reset). */
  clear(): void {
    if (this.disposed) return;
    this.positions.fill(0);
    for (let i = 0; i < this.max * 4; i++) this.colors[i * 4] = -1;
    this.head = 0;
    this.frameStart = 0;
    for (const strips of this.strips)
      for (const s of strips) {
        this.breakStrip(s);
        s.seenValid = false;
      }
    this.mesh.getVertexBuffer(VertexBuffer.PositionKind)?.updateDirectly(this.positions, 0); // in place: never Geometry.updateVerticesData (marks attributes dirty)
    this.mesh.getVertexBuffer(VertexBuffer.ColorKind)?.updateDirectly(this.colors, 0);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh.dispose(false, true);
    this.material.dispose();
    this.texture.dispose();
  }

  private breakStrip(s: WheelStrip): void {
    s.active = false;
    s.hasEdge = false;
    s.dist = 0;
  }

  /** Writes the quad prevEdge -> (cur +- side) into the ring buffer; uses this.cur / this.side.
   *  `inten` is the segment's full alpha (before fading), `kind` the tint and atlas half. */
  private writeSegment(s: WheelStrip, inten: number, now: number, kind: number, len: number, width: number): void {
    const soil = kind === KIND_SOIL;
    const cur = this.cur;
    const side = this.side;
    if (!s.hasEdge) {
      // first quad of a strip: start edge perpendicular to the same direction at the last point
      s.edgeL.copyFrom(s.last).subtractInPlace(side);
      s.edgeR.copyFrom(s.last).addInPlace(side);
      s.hasEdge = true;
    }
    const i = this.head;
    this.head = (this.head + 1) % this.max;
    const o = i * 12;
    const P = this.positions;
    P[o] = s.edgeL.x;
    P[o + 1] = s.edgeL.y;
    P[o + 2] = s.edgeL.z;
    P[o + 3] = s.edgeR.x;
    P[o + 4] = s.edgeR.y;
    P[o + 5] = s.edgeR.z;
    P[o + 6] = cur.x - side.x;
    P[o + 7] = cur.y - side.y;
    P[o + 8] = cur.z - side.z;
    P[o + 9] = cur.x + side.x;
    P[o + 10] = cur.y + side.y;
    P[o + 11] = cur.z + side.z;
    s.edgeL.set(P[o + 6]!, P[o + 7]!, P[o + 8]!);
    s.edgeR.set(P[o + 9]!, P[o + 10]!, P[o + 11]!);
    s.last.copyFrom(cur);
    // texture: u across (atlas half), v along the strip, one repeat per `textureLength` x width
    const u0 = (soil ? HALF_U : 0) + U_PAD;
    const u1 = (soil ? 1 : HALF_U) - U_PAD;
    const tile = TUNING.skidMarks.textureLength * width;
    const v0 = s.dist / tile;
    s.dist += len;
    const v1 = s.dist / tile;
    const U = this.uvs;
    const q = i * 8;
    U[q] = u0;
    U[q + 1] = v0;
    U[q + 2] = u1;
    U[q + 3] = v0;
    U[q + 4] = u0;
    U[q + 5] = v1;
    U[q + 6] = u1;
    U[q + 7] = v1;
    if (s.dist > tile * 1000) s.dist -= tile * 1000; // keep v small (precision); the texture repeats
    const C = this.colors;
    for (let k = 0; k < 4; k++) {
      C[i * 16 + k * 4] = now; // birth
      C[i * 16 + k * 4 + 1] = inten; // full alpha before fading
      C[i * 16 + k * 4 + 2] = kind;
      C[i * 16 + k * 4 + 3] = 1;
    }
  }

  /** Uploads only the ring slots written this frame (one range, or two when the ring wrapped). */
  private upload(): void {
    const count = (this.head - this.frameStart + this.max) % this.max;
    const n = ringRanges(this.frameStart, count, this.max, this.ranges);
    if (n === 0) return;
    const mesh = this.mesh;
    const pos = mesh.getVertexBuffer(VertexBuffer.PositionKind);
    const uv = mesh.getVertexBuffer(VertexBuffer.UVKind);
    const col = mesh.getVertexBuffer(VertexBuffer.ColorKind);
    for (let r = 0; r < n; r++) {
      const a = this.ranges[r * 2]!;
      const b = a + this.ranges[r * 2 + 1]!;
      // the data starts at the destination offset (floats): a subarray of the CPU copy
      pos?.updateDirectly(this.positions.subarray(a * 12, b * 12), a * 12);
      uv?.updateDirectly(this.uvs.subarray(a * 8, b * 8), a * 8);
      col?.updateDirectly(this.colors.subarray(a * 16, b * 16), a * 16);
    }
  }
}
