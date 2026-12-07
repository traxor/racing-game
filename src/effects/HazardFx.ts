// HazardFx: the visuals of the rear deployables (browser only; the headless sim builds none).
//   * oil: a glossy dark decal draped over the ground (a blobby disc whose vertices follow the terrain height, soft vertex-alpha
//     rim), spreading in over the first 0.3 s and fading out at the end of its life;
//   * spikes: a base bar with a chain of small cones;
//   * barrier: a concrete jersey block with orange / white warning bands (also built by the offline Barrier body);
//   * mine: a low dark disc with a blinking light (slow while arming, fast once armed).
// Only unlit-ish StandardMaterials with vertex colours: no PBR variants, no extra varyings (WebGPU 16-varying budget).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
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

interface Visual {
  node: TransformNode;
  dispose(): void;
  update(v: HazardView, time: number): void;
}

/** Night maps: hazard materials built in these scenes carry a faint self-lit share (a reflector look) so they read on
 *  a dark road. Registered by the scene's HazardFx (per scene, so the menu or the next race never inherits it). */
const NIGHT_SCENES = new WeakSet<Scene>();
const NIGHT_REFLECT = 0.3;

function mat(scene: Scene, name: string, color: [number, number, number], emissive?: [number, number, number]): StandardMaterial {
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

/** The barrier block (a jersey-profile concrete barrier with warning bands) as children of `parent`, centred on it. Returns a disposer. */
export function buildBarrierMesh(scene: Scene, parent: TransformNode): { dispose(): void } {
  const B = TUNING.weapons.barrier;
  const concrete = mat(scene, "barrierConcrete", [0.52, 0.52, 0.5]);
  const orange = mat(scene, "barrierOrange", [0.85, 0.28, 0.04], [0.12, 0.03, 0]);
  const white = mat(scene, "barrierWhite", [0.85, 0.85, 0.82], [0.1, 0.1, 0.09]);
  const meshes: Mesh[] = [];
  const add = (name: string, w: number, h: number, d: number, y: number, m: StandardMaterial, x = 0): void => {
    const b = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
    b.parent = parent;
    b.position.set(x, y, 0);
    b.material = m;
    b.isPickable = false;
    meshes.push(b);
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
  return {
    dispose(): void {
      for (const m of meshes) m.dispose();
      concrete.dispose();
      orange.dispose();
      white.dispose();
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
  private time = 0;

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
    const seen = new Set<number>();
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
  }

  private build(v: HazardView): Visual {
    switch (v.k) {
      case "oil":
        return this.buildOil(v);
      case "spikes":
        return this.buildSpikes();
      case "mine":
        return this.buildMine(v);
      default:
        return this.buildBarrier();
    }
  }

  private buildOil(v: HazardView): Visual {
    const scene = this.scene;
    const R = TUNING.weapons.oil.radius;
    const node = new TransformNode("oilSlick", scene);
    const mesh = new Mesh("oilDecal", scene);
    mesh.parent = node;
    mesh.isPickable = false;
    // vertices relative to the centre: ring 0 = the centre, then OIL_RINGS rings of OIL_SEGS points on a blobby outline
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const lift = 0.035;
    const y0 = v.y;
    const point = (r: number, a: number): void => {
      const wx = v.x + Math.cos(a) * r;
      const wz = v.z + Math.sin(a) * r;
      pos.push(wx - v.x, this.heightAt(wx, wz, v.y) - y0 + lift, wz - v.z);
    };
    point(0, 0);
    col.push(0.02, 0.02, 0.03, 0.96);
    const seed = v.id * 17;
    for (let ring = 1; ring <= OIL_RINGS; ring++) {
      const f = ring / OIL_RINGS;
      for (let s = 0; s < OIL_SEGS; s++) {
        const a = (s / OIL_SEGS) * Math.PI * 2;
        const wob = 1 + 0.1 * Math.sin(3 * a + hash(seed) * 6.28) + 0.06 * Math.sin(5 * a + hash(seed + 1) * 6.28) + 0.03 * Math.sin(9 * a + hash(seed + 2) * 6.28);
        point(R * f * (f > 0.5 ? wob : 1), a);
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
    for (let i = 0; i < pos.length / 3; i++) nor.push(0, 1, 0);
    const vd = new VertexData();
    vd.positions = pos;
    vd.indices = idx;
    vd.normals = nor;
    vd.colors = col;
    vd.applyToMesh(mesh, true);
    mesh.hasVertexAlpha = true;
    const m = new StandardMaterial("oilMat", scene);
    m.diffuseColor = new Color3(0.03, 0.03, 0.04);
    m.specularColor = new Color3(0.9, 0.92, 1);
    m.specularPower = 90;
    // a sheen of the sky at grazing angles (fresnel), so the slick reads as wet oil, not as a shadow
    if (scene.environmentTexture) {
      m.reflectionTexture = scene.environmentTexture;
      m.reflectionFresnelParameters = new FresnelParameters({
        bias: 0.02,
        power: 4,
        leftColor: new Color3(0.3, 0.27, 0.32),
        rightColor: new Color3(0.01, 0.01, 0.012),
      });
    }
    if (NIGHT_SCENES.has(scene)) m.emissiveColor = new Color3(0.02, 0.028, 0.045); // a faint sheen so the slick reads on a dark road
    m.alpha = 1;
    m.zOffset = -3;
    m.backFaceCulling = false;
    mesh.material = m;
    node.position.set(v.x, v.y, v.z);
    const O = TUNING.weapons.oil;
    return {
      node,
      update(h: HazardView): void {
        node.position.set(h.x, h.y, h.z);
        const spread = Math.min(1, Math.max(0.02, h.age / O.spreadS));
        mesh.scaling.set(spread, 1, spread);
        m.alpha = Math.max(0, Math.min(1, h.ttl / O.fadeS));
      },
      dispose(): void {
        mesh.dispose();
        m.dispose();
        node.dispose();
      },
    };
  }

  private buildSpikes(): Visual {
    const scene = this.scene;
    const S = TUNING.weapons.spikes;
    const node = new TransformNode("spikeStrip", scene);
    const dark = mat(scene, "spikeBase", [0.08, 0.08, 0.09]);
    const steel = mat(scene, "spikeSteel", [0.62, 0.64, 0.68]);
    steel.specularColor = new Color3(0.8, 0.8, 0.85);
    const bar = MeshBuilder.CreateBox("spikeBar", { width: S.length, height: 0.04, depth: S.width * 0.55 }, scene);
    bar.parent = node;
    bar.position.y = 0.03;
    bar.material = dark;
    bar.isPickable = false;
    const cones: Mesh[] = [];
    const n = 20;
    for (let i = 0; i < n; i++) {
      const c = MeshBuilder.CreateCylinder(`spike${i}`, { height: 0.22, diameterTop: 0, diameterBottom: 0.1, tessellation: 6 }, scene);
      c.position.set(-S.length / 2 + (S.length / n) * (i + 0.5), 0.14, (i % 2 === 0 ? 1 : -1) * S.width * 0.12);
      cones.push(c);
    }
    const merged = Mesh.MergeMeshes(cones, true, true) as Mesh;
    merged.parent = node;
    merged.material = steel;
    merged.isPickable = false;
    return {
      node,
      update(h: HazardView): void {
        node.position.set(h.x, h.y, h.z);
        node.rotationQuaternion = Quaternion.RotationAxis(Vector3.Up(), h.yaw);
      },
      dispose(): void {
        bar.dispose();
        merged.dispose();
        dark.dispose();
        steel.dispose();
        node.dispose();
      },
    };
  }

  private buildMine(v: HazardView): Visual {
    const scene = this.scene;
    const M = TUNING.weapons.mine;
    const node = new TransformNode("mine", scene);
    const body = mat(scene, "mineBody", [0.1, 0.12, 0.09]);
    const disc = MeshBuilder.CreateCylinder("mineDisc", { height: 0.12, diameter: 0.62, tessellation: 20 }, scene);
    disc.parent = node;
    disc.position.y = 0.07;
    disc.material = body;
    disc.isPickable = false;
    const lightMat = new StandardMaterial("mineLight", scene);
    lightMat.diffuseColor = Color3.Black();
    lightMat.emissiveColor = new Color3(1, 0.1, 0.05);
    const lamp = MeshBuilder.CreateSphere("mineLamp", { diameter: 0.14, segments: 6 }, scene);
    lamp.parent = node;
    lamp.position.y = 0.17;
    lamp.material = lightMat;
    lamp.isPickable = false;
    const ring = MeshBuilder.CreateTorus("mineRing", { diameter: 0.5, thickness: 0.04, tessellation: 20 }, scene);
    ring.parent = node;
    ring.position.y = 0.13;
    ring.material = body;
    ring.isPickable = false;
    node.position.set(v.x, v.y, v.z);
    return {
      node,
      update(h: HazardView, time: number): void {
        node.position.set(h.x, h.y, h.z);
        const period = h.age < M.armS ? M.blinkSlowS : M.blinkFastS;
        const on = Math.floor(time / period) % 2 === 0;
        lamp.isVisible = on;
        lightMat.emissiveColor.set(on ? 1 : 0.2, on ? 0.12 : 0.02, on ? 0.05 : 0.01);
      },
      dispose(): void {
        disc.dispose();
        lamp.dispose();
        ring.dispose();
        body.dispose();
        lightMat.dispose();
        node.dispose();
      },
    };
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
