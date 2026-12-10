// HazardFx: the visuals of the rear deployables (browser only; the headless sim builds none).
//   * oil: a glossy dark decal draped over the ground (a blobby disc whose vertices follow the terrain height, soft vertex-alpha
//     rim), spreading in over the first 0.3 s and fading out at the end of its life;
//   * spikes: a hazard-yellow chevron base with tall steel cones and pulsing warning strips along both edges;
//   * barrier: a concrete jersey block with orange / white warning bands (also built by the offline Barrier body);
//   * mine: a red / black disc with a big blinking lamp (slow while arming, fast once armed) and a ground ring at the
//     trigger radius (faint while arming, pulsing red once armed).
// Only unlit-ish StandardMaterials with vertex colours: no PBR variants, no extra varyings (WebGPU 16-varying budget).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { FresnelParameters } from "@babylonjs/core/Materials/fresnelParameters";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { NetHazardKind } from "../net/protocol";

/** One hazard as the visuals see it (from the sim list or a snapshot). */
export interface HazardView {
  id: number;
  k: NetHazardKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  ttl: number;
  age: number;
  /** Barrier only: rotation quaternion x, y, z, w. */
  q?: [number, number, number, number];
}

interface SharedMats {
  base: StandardMaterial;
  steel: StandardMaterial;
  strip: StandardMaterial;
  mineBody: StandardMaterial;
  mineDark: StandardMaterial;
  lamp: StandardMaterial;
  ringArming: StandardMaterial;
  ringArmed: StandardMaterial;
  /** The oil slick (shared: every slick fades through its mesh's `visibility`). */
  oil: StandardMaterial;
}

interface Visual {
  node: TransformNode;
  dispose(): void;
  update(v: HazardView, time: number): void;
}

/** A pooled ground-hazard visual: built once, parked (disabled) in its kind's free list, bound to a hazard on use. */
interface Slot extends Visual {
  /** Called once when it is taken for hazard `v` (the oil slick lays itself over the terrain there). */
  bind(v: HazardView): void;
  /** Frees every resource (the pool is dropped with the HazardFx). */
  destroy(): void;
}

type SlotKind = "oil" | "spikes" | "mine";

/** Slots built ahead per kind (HazardFx.prefill): a normal race never builds one. */
const SLOT_PREFILL = 4;

/** Night maps: hazard materials built in these scenes carry a faint self-lit share (a reflector look) so they read on
 *  a dark road. Registered by the scene's HazardFx (per scene, so the menu or the next race never inherits it). */
const NIGHT_SCENES = new WeakSet<Scene>();
const NIGHT_REFLECT = 0.3;

function mat(
  scene: Scene,
  name: string,
  color: [number, number, number],
  emissive?: [number, number, number],
): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = new Color3(...color);
  m.specularColor = new Color3(0.15, 0.15, 0.15);
  const nightGlow = NIGHT_SCENES.has(scene);
  if (emissive || nightGlow) {
    const e = emissive ?? [0, 0, 0];
    const k = nightGlow ? NIGHT_REFLECT : 0;
    m.emissiveColor = new Color3(e[0] + color[0] * k, e[1] + color[1] * k, e[2] + color[2] * k);
  }
  return m;
}

interface BarrierPool {
  mats: StandardMaterial[];
  /** Parked visuals: a holder node with the nine boxes under it. */
  free: TransformNode[];
}

/** Per scene: the barrier materials (shared) and the parked barrier visuals (reused by Barrier and by HazardFx). Both go with the scene. */
const BARRIER_POOLS = new WeakMap<Scene, BarrierPool>();

function barrierPool(scene: Scene): BarrierPool {
  let pool = BARRIER_POOLS.get(scene);
  if (!pool) {
    pool = {
      mats: [
        mat(scene, "barrierConcrete", [0.52, 0.52, 0.5]),
        mat(scene, "barrierOrange", [0.85, 0.28, 0.04], [0.12, 0.03, 0]),
        mat(scene, "barrierWhite", [0.85, 0.85, 0.82], [0.1, 0.1, 0.09]),
      ],
      free: [],
    };
    BARRIER_POOLS.set(scene, pool);
    scene.onDisposeObservable.addOnce(() => BARRIER_POOLS.delete(scene));
  }
  return pool;
}

/** One barrier visual (a jersey-profile concrete block with warning bands) under a new holder node, centred on it, parked (disabled). */
function buildBarrierHolder(scene: Scene, pool: BarrierPool): TransformNode {
  const B = TUNING.weapons.barrier;
  const [concrete, orange, white] = pool.mats as [StandardMaterial, StandardMaterial, StandardMaterial];
  const holder = new TransformNode("barrierVisual", scene);
  const add = (name: string, w: number, h: number, d: number, y: number, m: StandardMaterial, x = 0): void => {
    const b = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
    b.parent = holder;
    b.position.set(x, y, 0);
    b.material = m;
    b.isPickable = false;
  };
  const L = B.length;
  const H = B.height;
  const D = B.depth;
  // jersey profile: a wide foot, a sloped waist (two steps), a narrow top
  add("barrierFoot", L, H * 0.36, D, -H * 0.32, concrete);
  add("barrierWaist", L * 0.995, H * 0.3, D * 0.7, -H * 0.0, concrete);
  add("barrierTop", L, H * 0.34, D * 0.5, H * 0.33, concrete);
  // warning bands on the top slab: alternating orange and white segments on both faces and the top
  const n = 6;
  for (let i = 0; i < n; i++) {
    const w = L / n;
    const x = -L / 2 + w * (i + 0.5);
    add(`barrierBand${i}`, w * 0.98, H * 0.12, D * 0.52, H * 0.4, i % 2 === 0 ? orange : white, x);
  }
  holder.setEnabled(false);
  return holder;
}

/** Warm-up: builds `n` parked barrier visuals (and the shared materials) so a drop during a race builds nothing. */
export function prefillBarrierPool(scene: Scene, n = 2): void {
  const pool = barrierPool(scene);
  while (pool.free.length < n) pool.free.push(buildBarrierHolder(scene, pool));
}

/** The barrier block as children of `parent`, centred on it (a parked visual of the scene's pool, or a new one). The returned
 *  disposer parks it again. */
export function buildBarrierMesh(scene: Scene, parent: TransformNode): { dispose(): void } {
  const pool = barrierPool(scene);
  const holder = pool.free.pop() ?? buildBarrierHolder(scene, pool);
  holder.parent = parent;
  holder.position.set(0, 0, 0);
  holder.setEnabled(true);
  let live = true;
  return {
    dispose(): void {
      if (!live) return;
      live = false;
      holder.setEnabled(false);
      holder.parent = null;
      pool.free.push(holder);
    },
  };
}

/** Pseudo-random 0..1 from an integer (a stable blob outline per slick). */
function hash(n: number): number {
  let h = (n * 374761393) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

const OIL_RINGS = 4;
const OIL_SEGS = 28;

export class HazardFx {
  private readonly visuals = new Map<number, Visual>();
  /** Scratch of sync(): the ids shown this frame. */
  private readonly seen = new Set<number>();
  private time = 0;
  private readonly free: Record<SlotKind, Slot[]> = { oil: [], spikes: [], mine: [] };
  private readonly allSlots: Slot[] = [];
  private mats: SharedMats | null = null;
  private chevronTex: DynamicTexture | null = null;
  private chevronGlowTex: DynamicTexture | null = null;
  private ringTex: DynamicTexture | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly heightAt: (x: number, z: number, nearY?: number) => number,
    night = false,
  ) {
    if (night) NIGHT_SCENES.add(scene);
  }

  /** Creates, updates and removes the visuals so that exactly `views` are shown. `dt` advances the blink clock. */
  sync(views: readonly HazardView[], dt: number): void {
    this.time += dt;
    this.pulse();
    const seen = this.seen;
    seen.clear();
    for (const v of views) {
      seen.add(v.id);
      let vis = this.visuals.get(v.id);
      if (!vis) {
        vis = this.build(v);
        this.visuals.set(v.id, vis);
      }
      vis.update(v, this.time);
    }
    for (const [id, vis] of this.visuals) {
      if (seen.has(id)) continue;
      vis.dispose();
      this.visuals.delete(id);
    }
  }

  dispose(): void {
    NIGHT_SCENES.delete(this.scene);
    for (const vis of this.visuals.values()) vis.dispose();
    this.visuals.clear();
    for (const slot of this.allSlots) slot.destroy();
    this.allSlots.length = 0;
    for (const k of ["oil", "spikes", "mine"] as const) this.free[k].length = 0;
    if (this.mats) {
      const { base, steel, strip, mineBody, mineDark, lamp, ringArming, ringArmed, oil } = this.mats;
      for (const m of [base, steel, strip, mineBody, mineDark, lamp, ringArming, ringArmed, oil]) m.dispose();
    }
    this.mats = null;
    this.chevronTex?.dispose();
    this.chevronGlowTex?.dispose();
    this.chevronGlowTex = null;
    this.ringTex?.dispose();
    this.chevronTex = null;
    this.ringTex = null;
  }

  private build(v: HazardView): Visual {
    switch (v.k) {
      case "oil":
        return this.takeSlot("oil", v);
      case "spikes":
        return this.takeSlot("spikes", v);
      case "mine":
        return this.takeSlot("mine", v);
      default:
        return this.buildBarrier();
    }
  }

  /** Warm-up: builds the shared materials, the textures and `SLOT_PREFILL` parked visuals of every kind (nothing is built when a hazard appears). */
  prefill(): void {
    this.shared();
    for (const k of ["oil", "spikes", "mine"] as const) {
      while (this.free[k].length < SLOT_PREFILL) this.free[k].push(this.makeSlot(k));
    }
  }

  private makeSlot(kind: SlotKind): Slot {
    const slot = kind === "oil" ? this.buildOil() : kind === "spikes" ? this.buildSpikes() : this.buildMine();
    slot.node.setEnabled(false);
    this.allSlots.push(slot);
    return slot;
  }

  /** A parked slot of `kind` (or a new one) bound to hazard `v` and shown. */
  private takeSlot(kind: SlotKind, v: HazardView): Visual {
    const slot = this.free[kind].pop() ?? this.makeSlot(kind);
    slot.bind(v);
    slot.node.setEnabled(true);
    return slot;
  }

  /** Writes the oil slick's vertex positions (relative to its centre, draped over the terrain at (v.x, v.z)). */
  private oilPositions(out: Float32Array, v: HazardView): void {
    const R = TUNING.weapons.oil.radius;
    const lift = 0.035;
    const y0 = v.y;
    let n = 0;
    const point = (r: number, a: number): void => {
      const wx = v.x + Math.cos(a) * r;
      const wz = v.z + Math.sin(a) * r;
      out[n++] = wx - v.x;
      out[n++] = this.heightAt(wx, wz, v.y) - y0 + lift;
      out[n++] = wz - v.z;
    };
    point(0, 0);
    const seed = v.id * 17;
    for (let ring = 1; ring <= OIL_RINGS; ring++) {
      const f = ring / OIL_RINGS;
      for (let s = 0; s < OIL_SEGS; s++) {
        const a = (s / OIL_SEGS) * Math.PI * 2;
        const wob =
          1 +
          0.1 * Math.sin(3 * a + hash(seed) * 6.28) +
          0.06 * Math.sin(5 * a + hash(seed + 1) * 6.28) +
          0.03 * Math.sin(9 * a + hash(seed + 2) * 6.28);
        point(R * f * (f > 0.5 ? wob : 1), a);
      }
    }
  }

  private buildOil(): Slot {
    const scene = this.scene;
    const node = new TransformNode("oilSlick", scene);
    const mesh = new Mesh("oilDecal", scene);
    mesh.parent = node;
    mesh.isPickable = false;
    // vertices relative to the centre: ring 0 = the centre, then OIL_RINGS rings of OIL_SEGS points on a blobby outline
    // (the positions are rewritten for every slick; indices and colours never change)
    const verts = 1 + OIL_RINGS * OIL_SEGS;
    const pos = new Float32Array(verts * 3);
    this.oilPositions(pos, { id: 0, k: "oil", x: 0, y: 0, z: 0, yaw: 0, ttl: 0, age: 0 });
    const col: number[] = [];
    const idx: number[] = [];
    col.push(0.02, 0.02, 0.03, 0.96);
    for (let ring = 1; ring <= OIL_RINGS; ring++) {
      for (let s = 0; s < OIL_SEGS; s++) {
        // opaque core, a soft rim
        const alpha = ring === OIL_RINGS ? 0 : ring === OIL_RINGS - 1 ? 0.55 : 0.96;
        col.push(0.02, 0.02, 0.03, alpha);
      }
    }
    for (let s = 0; s < OIL_SEGS; s++) idx.push(0, 1 + ((s + 1) % OIL_SEGS), 1 + s);
    for (let ring = 1; ring < OIL_RINGS; ring++) {
      const a = 1 + (ring - 1) * OIL_SEGS;
      const b = 1 + ring * OIL_SEGS;
      for (let s = 0; s < OIL_SEGS; s++) {
        const s1 = (s + 1) % OIL_SEGS;
        idx.push(a + s, a + s1, b + s, a + s1, b + s1, b + s);
      }
    }
    const nor: number[] = [];
    for (let i = 0; i < verts; i++) nor.push(0, 1, 0);
    const vd = new VertexData();
    vd.positions = pos;
    vd.indices = idx;
    vd.normals = nor;
    vd.colors = col;
    vd.applyToMesh(mesh, true);
    mesh.hasVertexAlpha = true;
    mesh.material = this.shared().oil;
    const O = TUNING.weapons.oil;
    const slot: Slot = {
      node,
      bind: (v: HazardView): void => {
        this.oilPositions(pos, v);
        mesh.updateVerticesData("position", pos, true);
        node.position.set(v.x, v.y, v.z);
      },
      update(h: HazardView): void {
        node.position.set(h.x, h.y, h.z);
        const spread = Math.min(1, Math.max(0.02, h.age / O.spreadS));
        mesh.scaling.set(spread, 1, spread);
        mesh.visibility = Math.max(0, Math.min(1, h.ttl / O.fadeS));
      },
      dispose: (): void => this.release("oil", slot),
      destroy(): void {
        mesh.dispose();
        node.dispose();
      },
    };
    return slot;
  }

  private release(kind: SlotKind, slot: Slot): void {
    slot.node.setEnabled(false);
    this.free[kind].push(slot);
  }

  /** Chevron texture for the spike base (hazard yellow with black stripes), built once per scene. */
  private chevronTexture(glow = false): DynamicTexture {
    if (!glow && this.chevronTex) return this.chevronTex;
    if (glow && this.chevronGlowTex) return this.chevronGlowTex;
    const W = 256;
    const H = 64;
    const t = new DynamicTexture(
      glow ? "spikeChevronsGlow" : "spikeChevrons",
      { width: W, height: H },
      this.scene,
      true,
    );
    const g = t.getContext() as unknown as CanvasRenderingContext2D;
    g.fillStyle = "#f2c200";
    g.fillRect(0, 0, W, H);
    g.fillStyle = "#101010";
    const step = 32;
    for (let x = -H; x < W + H; x += step) {
      // a chevron "<": two slanted bars meeting at the middle row
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x + step / 2, 0);
      g.lineTo(x + step / 2 - H / 2, H / 2);
      g.lineTo(x + step / 2, H);
      g.lineTo(x, H);
      g.lineTo(x - H / 2, H / 2);
      g.closePath();
      g.fill();
    }
    t.update();
    if (glow) this.chevronGlowTex = t;
    else this.chevronTex = t;
    return t;
  }

  /** Flat ring texture (white, soft edge) tinted by the ring materials' emissive colour. */
  private ringTexture(): DynamicTexture {
    if (this.ringTex) return this.ringTex;
    const N = 256;
    const t = new DynamicTexture("mineRingTex", { width: N, height: N }, this.scene, true);
    const g = t.getContext() as unknown as CanvasRenderingContext2D;
    g.clearRect(0, 0, N, N);
    g.lineWidth = 14;
    g.strokeStyle = "#ffffff";
    g.beginPath();
    g.arc(N / 2, N / 2, N / 2 - 10, 0, Math.PI * 2);
    g.stroke();
    // inner dashed ring and a faint fill so the footprint reads as an area
    g.lineWidth = 6;
    g.setLineDash([10, 10]);
    g.beginPath();
    g.arc(N / 2, N / 2, N / 2 - 34, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = "rgba(255,255,255,0.12)";
    g.beginPath();
    g.arc(N / 2, N / 2, N / 2 - 10, 0, Math.PI * 2);
    g.fill();
    t.hasAlpha = true;
    t.update();
    this.ringTex = t;
    return t;
  }

  /** Materials shared by every spike strip / mine of this scene (created on first use, disposed with the HazardFx). */
  private shared(): SharedMats {
    if (this.mats) return this.mats;
    const scene = this.scene;
    const night = NIGHT_SCENES.has(scene);
    const base = new StandardMaterial("spikeBaseMat", scene);
    base.diffuseTexture = this.chevronTexture();
    const glow = this.chevronTexture(true);
    glow.level = night ? 0.6 : 0.3; // the self-lit share of the chevron pattern
    base.emissiveTexture = glow;
    base.specularColor = new Color3(0.1, 0.1, 0.1);
    const steel = new StandardMaterial("spikeSteelMat", scene);
    steel.diffuseColor = new Color3(0.85, 0.87, 0.92);
    steel.specularColor = new Color3(1, 1, 1);
    steel.specularPower = 48;
    steel.emissiveColor = new Color3(night ? 0.34 : 0.16, night ? 0.35 : 0.17, night ? 0.38 : 0.19);
    const strip = new StandardMaterial("spikeStripMat", scene);
    strip.diffuseColor = Color3.Black();
    strip.emissiveColor = new Color3(1, 0.5, 0);
    strip.disableLighting = true;
    const mineBody = new StandardMaterial("mineBodyMat", scene);
    mineBody.diffuseColor = new Color3(0.55, 0.04, 0.03);
    mineBody.specularColor = new Color3(0.3, 0.3, 0.3);
    mineBody.emissiveColor = new Color3(night ? 0.2 : 0.07, 0.01, 0.01);
    const mineDark = new StandardMaterial("mineDarkMat", scene);
    mineDark.diffuseColor = new Color3(0.06, 0.06, 0.07);
    mineDark.specularColor = new Color3(0.2, 0.2, 0.2);
    const lamp = new StandardMaterial("mineLampMat", scene);
    lamp.diffuseColor = Color3.Black();
    lamp.emissiveColor = new Color3(1, 0.1, 0.05);
    lamp.disableLighting = true;
    const mkRing = (name: string): StandardMaterial => {
      const m = new StandardMaterial(name, scene);
      m.diffuseColor = Color3.Black();
      m.specularColor = Color3.Black();
      m.opacityTexture = this.ringTexture();
      m.disableLighting = true;
      m.backFaceCulling = false;
      m.zOffset = -4;
      return m;
    };
    const oil = new StandardMaterial("oilMat", scene);
    oil.diffuseColor = new Color3(0.03, 0.03, 0.04);
    oil.specularColor = new Color3(0.9, 0.92, 1);
    oil.specularPower = 90;
    // a sheen of the sky at grazing angles (fresnel), so the slick reads as wet oil, not as a shadow
    if (scene.environmentTexture) {
      oil.reflectionTexture = scene.environmentTexture;
      oil.reflectionFresnelParameters = new FresnelParameters({
        bias: 0.02,
        power: 4,
        leftColor: new Color3(0.3, 0.27, 0.32),
        rightColor: new Color3(0.01, 0.01, 0.012),
      });
    }
    if (night) oil.emissiveColor = new Color3(0.02, 0.028, 0.045); // a faint sheen so the slick reads on a dark road
    oil.alpha = 1;
    oil.zOffset = -3;
    oil.backFaceCulling = false;
    this.mats = {
      base,
      steel,
      strip,
      mineBody,
      mineDark,
      lamp,
      ringArming: mkRing("mineRingArming"),
      ringArmed: mkRing("mineRingArmed"),
      oil,
    };
    this.mats.ringArming.emissiveColor = new Color3(0.9, 0.55, 0.1);
    this.mats.ringArming.alpha = 0.3;
    return this.mats;
  }

  /** Slow pulses of the shared warning materials (once per sync, not per hazard). */
  private pulse(): void {
    const m = this.mats;
    if (!m) return;
    const s = 0.5 + 0.5 * Math.sin(this.time * 2.4); // ~2.6 s period
    const k = 0.45 + 0.55 * s;
    m.strip.emissiveColor.set(1 * k, 0.5 * k, 0);
    const r = 0.5 + 0.5 * Math.sin(this.time * 7);
    m.ringArmed.emissiveColor.set(1, 0.12 + 0.1 * r, 0.06);
    m.ringArmed.alpha = 0.45 + 0.4 * r;
  }

  private buildSpikes(): Slot {
    const scene = this.scene;
    const S = TUNING.weapons.spikes;
    const m = this.shared();
    const node = new TransformNode("spikeStrip", scene);
    const BASE_H = 0.08;
    const bar = MeshBuilder.CreateBox("spikeBar", { width: S.length, height: BASE_H, depth: S.width * 0.9 }, scene);
    bar.parent = node;
    bar.position.y = BASE_H / 2;
    bar.material = m.base;
    bar.isPickable = false;
    // stretch the chevron texture along the length (about one chevron per 25 cm)
    const uv = bar.getVerticesData("uv");
    if (uv) {
      const reps = S.length / 1.6;
      for (let i = 0; i < uv.length; i += 2) uv[i] = (uv[i] as number) * reps;
      bar.setVerticesData("uv", uv);
    }
    const parts: Mesh[] = [];
    const n = 20;
    for (let i = 0; i < n; i++) {
      const c = MeshBuilder.CreateCylinder(
        `spike${i}`,
        { height: 0.33, diameterTop: 0, diameterBottom: 0.1, tessellation: 6 },
        scene,
      );
      c.position.set(
        -S.length / 2 + (S.length / n) * (i + 0.5),
        BASE_H + 0.165,
        (i % 2 === 0 ? 1 : -1) * S.width * 0.12,
      );
      parts.push(c);
    }
    const merged = Mesh.MergeMeshes(parts, true, true) as Mesh;
    merged.parent = node;
    merged.material = m.steel;
    merged.isPickable = false;
    // warning strips along both long edges
    const strips: Mesh[] = [];
    for (const side of [-1, 1]) {
      const st = MeshBuilder.CreateBox("spikeStrip" + side, { width: S.length, height: 0.02, depth: 0.05 }, scene);
      st.parent = node;
      st.position.set(0, BASE_H + 0.01, side * (S.width * 0.45 - 0.025));
      st.material = m.strip;
      st.isPickable = false;
      strips.push(st);
    }
    const q = new Quaternion();
    node.rotationQuaternion = q;
    const slot: Slot = {
      node,
      bind(): void {},
      update(h: HazardView): void {
        node.position.set(h.x, h.y, h.z);
        Quaternion.RotationAxisToRef(Vector3.UpReadOnly, h.yaw, q);
      },
      dispose: (): void => this.release("spikes", slot),
      destroy(): void {
        bar.dispose();
        merged.dispose();
        for (const st of strips) st.dispose();
        node.dispose();
      },
    };
    return slot;
  }

  private buildMine(): Slot {
    const scene = this.scene;
    const M = TUNING.weapons.mine;
    const m = this.shared();
    const node = new TransformNode("mine", scene);
    const disc = MeshBuilder.CreateCylinder("mineDisc", { height: 0.14, diameter: 0.9, tessellation: 24 }, scene);
    disc.parent = node;
    disc.position.y = 0.08;
    disc.material = m.mineBody;
    disc.isPickable = false;
    const ring = MeshBuilder.CreateTorus("mineBand", { diameter: 0.72, thickness: 0.05, tessellation: 24 }, scene);
    ring.parent = node;
    ring.position.y = 0.155;
    ring.material = m.mineDark;
    ring.isPickable = false;
    const lamp = MeshBuilder.CreateSphere("mineLamp", { diameter: 0.25, segments: 8 }, scene);
    lamp.parent = node;
    lamp.position.y = 0.2;
    lamp.material = m.lamp;
    lamp.isPickable = false;
    const zone = MeshBuilder.CreateDisc("mineZone", { radius: M.triggerRadius, tessellation: 48 }, scene);
    zone.parent = node;
    zone.rotation.x = Math.PI / 2;
    zone.position.y = 0.04;
    zone.material = m.ringArming;
    zone.isPickable = false;
    const slot: Slot = {
      node,
      bind(): void {},
      update(h: HazardView, time: number): void {
        node.position.set(h.x, h.y, h.z);
        const armed = h.age >= M.armS;
        const period = armed ? M.blinkFastS : M.blinkSlowS;
        lamp.isVisible = Math.floor(time / period) % 2 === 0;
        zone.material = armed ? m.ringArmed : m.ringArming;
      },
      dispose: (): void => this.release("mine", slot),
      destroy(): void {
        disc.dispose();
        lamp.dispose();
        ring.dispose();
        zone.dispose();
        node.dispose();
      },
    };
    return slot;
  }

  private buildBarrier(): Visual {
    const node = new TransformNode("barrierNode", this.scene);
    node.rotationQuaternion = new Quaternion();
    const built = buildBarrierMesh(this.scene, node);
    return {
      node,
      update(h: HazardView): void {
        node.position.set(h.x, h.y, h.z);
        if (h.q) (node.rotationQuaternion as Quaternion).set(h.q[0], h.q[1], h.q[2], h.q[3]);
      },
      dispose(): void {
        built.dispose();
        node.dispose();
      },
    };
  }
}
