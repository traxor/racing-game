// HazardFx: the visuals of the rear deployables (browser only; the headless sim builds none).
//   * oil: a glossy dark decal draped over the ground (a blobby disc whose vertices follow the terrain height, soft vertex-alpha
//     rim), spreading in over the first 0.3 s and fading out at the end of its life;
//   * spikes: a hazard-yellow chevron base with tall steel cones and pulsing warning strips along both edges;
//   * barrier: a concrete jersey block with orange / white warning bands (also built by the offline Barrier body);
//   * mine: a red dome (the weapon model of the car's mine rack) with a big blinking lamp (slow while arming, fast once
//     armed) and a ground ring at the trigger radius (faint while arming, pulsing red once armed).
// The bodies are ONE mesh each on shared geometry (weapons/models) with the scene's vertex-coloured StandardMaterial; the
// lamp, the strips and the rings are emissive StandardMaterials (gameplay information). No PBR variants, no extra
// varyings (WebGPU 16-varying budget).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { FresnelParameters } from "@babylonjs/core/Materials/fresnelParameters";
import { hazardGeometry, meshOn, sceneWeaponMaterial } from "../weapons/models/weaponMesh";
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
  strip: StandardMaterial;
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

interface BarrierPool {
  /** The scene's shared hazard material. */
  mat: StandardMaterial;
  /** Parked visuals: a holder node with the one-mesh block under it. */
  free: TransformNode[];
}

/** The hazard bodies' material: shared vertex-coloured, with a faint self-lit share on night maps (a reflector look). */
function hazardMaterial(scene: Scene): StandardMaterial {
  return sceneWeaponMaterial(scene, "hazard", NIGHT_SCENES.has(scene) ? 0.14 : 0.06);
}

/** Per scene: the barrier material and the parked barrier visuals (reused by Barrier and by HazardFx). Both go with the scene. */
const BARRIER_POOLS = new WeakMap<Scene, BarrierPool>();

function barrierPool(scene: Scene): BarrierPool {
  let pool = BARRIER_POOLS.get(scene);
  if (!pool) {
    pool = { mat: hazardMaterial(scene), free: [] };
    BARRIER_POOLS.set(scene, pool);
    scene.onDisposeObservable.addOnce(() => BARRIER_POOLS.delete(scene));
  }
  return pool;
}

/** One barrier visual (a jersey-profile concrete block with warning bands: ONE mesh) under a new holder node, centred on it, parked (disabled). */
function buildBarrierHolder(scene: Scene, pool: BarrierPool): TransformNode {
  const B = TUNING.weapons.barrier;
  const holder = new TransformNode("barrierVisual", scene);
  // the model stands on the ground; the holder is centred on the body, so lift it by half the height
  const part = hazardGeometry(scene, "barrier", { length: B.length, width: B.depth, height: B.height });
  const m = meshOn(scene, "barrierBlock", part, pool.mat);
  m.parent = holder;
  m.position.y = -B.height / 2;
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
      const { strip, lamp, ringArming, ringArmed, oil } = this.mats;
      for (const m of [strip, lamp, ringArming, ringArmed, oil]) m.dispose();
    }
    this.mats = null;
    this.ringTex?.dispose();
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
    const strip = new StandardMaterial("spikeStripMat", scene);
    strip.diffuseColor = Color3.Black();
    strip.emissiveColor = new Color3(1, 0.5, 0);
    strip.disableLighting = true;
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
      strip,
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
    // one mesh: the plate, the chevron blocks and the steel cones (shared geometry); the lit warning strips stay separate
    const body = meshOn(
      scene,
      "spikeBody",
      hazardGeometry(scene, "spikes", { length: S.length, width: S.width, height: 0 }),
      hazardMaterial(scene),
    );
    body.parent = node;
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
        body.dispose();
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
    const body = meshOn(
      scene,
      "mineBody",
      hazardGeometry(scene, "mine", { length: 0, width: 0, height: 0 }),
      hazardMaterial(scene),
    );
    body.parent = node;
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
        body.dispose();
        lamp.dispose();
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
