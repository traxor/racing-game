// Scenery: trees, bushes, rocks, cacti and grass for one map, rendered with thin instances grouped
// in spatial chunks (CHUNK m cells) so frustum culling works. Browser only (never built headless).
//  - placement: see Placement.ts (seeded, deterministic)
//  - trees: procedural card trees (TreeGeometry.ts), one draw call per variant per chunk, with a
//    cheap far impostor beyond LOD_FAR; bushes/rocks/dead trees use simplified GLBs (AssetLibrary)
//    with procedural stand-ins when missing
//  - shadows: only chunks within SHADOW_RANGE of the camera are registered as shadow casters
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { OccluderFadePlugin, OccluderFadeState } from "./OccluderFadePlugin";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { AssetLibrary } from "../assets/AssetLibrary";
import type { MapDefinition, SceneryKind } from "../maps/types";
import type { TrackLayout } from "../track/TrackLayout";
import type { MeshData } from "./MeshData";
import { placeScenery, solidPlacement, VARIANTS } from "./Placement";
import type { SceneryInstance } from "./Placement";
import { createSceneryMaterials } from "./SceneryMaterials";
import type { SceneryMaterials } from "./SceneryMaterials";
import {
  buildBroadleaf,
  buildBroadleafImpostor,
  buildCactus,
  buildConifer,
  buildConiferImpostor,
  buildDeadTreeProcedural,
  buildGrassTuft,
  buildLumpy,
} from "./TreeGeometry";

const CHUNK = 100;
const CHUNK_RADIUS = CHUNK * 0.71;
/** Beyond this horizontal distance a chunk's trees switch to the impostor mesh. */
export const LOD_FAR = 250;
/** Chunks closer than this register their meshes as shadow casters (measured: each extra 60 m of range
 *  adds roughly 25% more shadow-pass draw calls on Pinewood). Matches Environment's shadowMaxZ. */
export const SHADOW_RANGE = 110;
const UPDATE_EVERY = 8; // frames

/** Base size (height, metres) that a rule scale of 1 gives, for model-based kinds. */
const BASE_HEIGHT: Partial<Record<SceneryKind, number>> = { rock: 1.6, bush: 1.2 };
/** Dead trees are a fallen trunk model (about 10 x longer than tall): sized by their longest side instead. */
const BASE_LENGTH: Partial<Record<SceneryKind, number>> = { deadTree: 5 };
/** Procedural kinds: footprint half-extents (m at scale 1) used to seat instances on slopes. */
const PROC_FOOTPRINT: Partial<Record<SceneryKind, number>> = { conifer: 0.7, broadleaf: 0.8, cactus: 0.5, grass: 0.25 };
/** How far an instance is sunk into the ground, as a fraction of its height (+ the tilt allowance). */
const SINK: Record<SceneryKind, number> = { conifer: 0.02, broadleaf: 0.02, deadTree: 0.15, bush: 0.08, rock: 0.14, grass: 0.04, cactus: 0.02 };
/** Kinds that must not overlap the road: their footprint is added to the rule's minRoadDistance. */
const BULKY: ReadonlySet<SceneryKind> = new Set<SceneryKind>(["rock", "deadTree"]);
/** [visible distance, casts shadows] per kind. Distances are measured to the chunk centre (+ chunk radius slack). */
const KIND_RULES: Record<SceneryKind, { visible: number; shadow: boolean }> = {
  conifer: { visible: 900, shadow: true },
  broadleaf: { visible: 900, shadow: true },
  deadTree: { visible: 320, shadow: true },
  bush: { visible: 160, shadow: false },
  rock: { visible: 420, shadow: true },
  grass: { visible: 85, shadow: false },
  cactus: { visible: 380, shadow: true },
};

export interface SceneryStats {
  instances: number;
  instancesByKind: Partial<Record<SceneryKind, number>>;
  chunks: number;
  meshes: number;
  /** Triangles of all near meshes if every instance were drawn at full detail (upper bound). */
  fullDetailTriangles: number;
  /** Triangles actually queued last update (visible chunks, chosen LOD, ignoring frustum culling). */
  queuedTriangles: number;
}

export interface Scenery {
  /** All near-LOD meshes (shadow casters). setShadowGenerator manages them dynamically instead. */
  readonly casters: readonly AbstractMesh[];
  /** Registers/unregisters nearby chunks as casters on this generator as the camera moves. */
  setShadowGenerator(sg: ShadowGenerator | null): void;
  /** Camera-only fade of trees/rocks between `camera` and the car (`focus`, a point on the car); call every
   *  frame before rendering. null turns it off (menu backdrop). See OccluderFadePlugin. */
  setCameraFade(focus: { x: number; y: number; z: number } | null, camera?: { x: number; y: number; z: number }): void;
  stats(): SceneryStats;
  dispose(): void;
}

interface Template {
  meshes: Mesh[];
  /** Scale applied to instance matrices (model normalisation). */
  norm: number;
  /** Footprint half-extents along the model's x and z (m, norm applied, rule scale 1) and height. */
  ex: number;
  ez: number;
  height: number;
}

interface Group {
  near: Mesh[];
  far: Mesh[];
  kind: SceneryKind;
  nearTris: number;
  farTris: number;
  shadowOn: boolean;
}

interface Chunk {
  cx: number;
  cz: number;
  x: number;
  z: number;
  groups: Group[];
}

export async function buildScenery(
  scene: Scene,
  track: TrackLayout,
  map: MapDefinition,
  graphics: GraphicsConfig,
  assets: AssetLibrary,
  terrainHeight?: (x: number, z: number) => number,
): Promise<Scenery> {
  const placed = placeScenery(track, map, graphics, terrainHeight);
  // solid instances (they have colliders): exactly as placed, never culled by the road-overlap check below
  const solidSet = new Set<SceneryInstance>(placed.size > 0 ? solidPlacement(track, map, terrainHeight).instances : []);
  const owned: Mesh[] = [];
  const casters: Mesh[] = [];
  const chunks: Chunk[] = [];
  const stat: SceneryStats = { instances: 0, instancesByKind: {}, chunks: 0, meshes: 0, fullDetailTriangles: 0, queuedTriangles: 0 };
  let disposed = false;
  let shadowGen: ShadowGenerator | null = null;
  let observer: Observer<Scene> | null = null;

  const empty: Scenery = {
    casters,
    setShadowGenerator: () => undefined,
    setCameraFade: () => undefined,
    stats: () => stat,
    dispose: () => undefined,
  };
  if (placed.size === 0) return empty;

  const mats = await createSceneryMaterials(scene, assets);
  const [rockModel, bushModel, deadModel] = await Promise.all([
    placed.has("rock") ? assets.loadModel(scene, "rock_09") : null,
    placed.has("bush") ? assets.loadModel(scene, "shrub_03") : null,
    placed.has("deadTree") ? assets.loadModel(scene, "dead_tree") : null,
  ]);
  if (disposed || scene.isDisposed) return empty;

  // ---------------------------------------------------------------- template meshes per kind/variant
  const hold = (m: Mesh): Mesh => {
    m.setEnabled(false);
    owned.push(m);
    return m;
  };
  const fromData = (name: string, data: MeshData, mat: Material): Mesh => {
    const m = data.toMesh(name, scene);
    m.material = mat;
    return hold(m);
  };
  const modelTemplate = (model: Awaited<ReturnType<AssetLibrary["loadModel"]>>, kind: SceneryKind): Template | null => {
    if (!model) return null;
    const w = model.max.x - model.min.x;
    const d = model.max.z - model.min.z;
    const len = BASE_LENGTH[kind];
    const norm = len !== undefined ? len / Math.max(w, d, 0.01) : (BASE_HEIGHT[kind] ?? 1) / Math.max(model.height, 0.01);
    return { meshes: model.meshes, norm, ex: (w / 2) * norm, ez: (d / 2) * norm, height: model.height * norm };
  };
  const proc = (kind: SceneryKind, meshes: Mesh[], norm = 1, height = 1): Template => {
    const r = (PROC_FOOTPRINT[kind] ?? 0.5) * norm;
    return { meshes, norm, ex: r, ez: r, height: height * norm };
  };
  const templates = new Map<SceneryKind, Template[]>();
  const far = new Map<SceneryKind, Template>();
  const need = (k: SceneryKind): boolean => placed.has(k);
  const variantsOf = (k: SceneryKind, make: (v: number) => Template): Template[] => Array.from({ length: VARIANTS[k] }, (_, v) => make(v));

  if (need("conifer")) {
    templates.set(
      "conifer",
      variantsOf("conifer", (v) => proc("conifer", [fromData(`conifer${v}`, buildConifer(v + 1).data, mats.conifer)], 1, 12)),
    );
    far.set("conifer", proc("conifer", [fromData("coniferFar", buildConiferImpostor(12.5, 2.9), mats.coniferFar)], 1, 12));
  }
  if (need("broadleaf")) {
    templates.set(
      "broadleaf",
      variantsOf("broadleaf", (v) => proc("broadleaf", [fromData(`broadleaf${v}`, buildBroadleaf(v + 11).data, mats.broadleaf)], 1, 9)),
    );
    far.set("broadleaf", proc("broadleaf", [fromData("broadleafFar", buildBroadleafImpostor(9, 3.2), mats.broadleafFar)], 1, 9));
  }
  if (need("cactus")) {
    templates.set(
      "cactus",
      variantsOf("cactus", (v) => proc("cactus", [fromData(`cactus${v}`, buildCactus(v + 1).data, mats.cactus)], 1, 4)),
    );
  }
  if (need("grass")) templates.set("grass", [proc("grass", [fromData("grassTuft", buildGrassTuft(), mats.grass)], 1, 0.5)]);
  if (need("rock")) {
    const t = modelTemplate(rockModel, "rock");
    templates.set("rock", t ? [t] : [proc("rock", [fromData("rockFallback", buildLumpy(3, 0.7, 0.45, 0.9), mats.rockFallback)], 1.1, 1)]);
  }
  if (need("bush")) {
    const t = modelTemplate(bushModel, "bush");
    templates.set("bush", t ? [t] : [proc("bush", [fromData("bushFallback", buildLumpy(5, 0.8, 0.5, 1), mats.bushFallback)], 0.7, 1)]);
  }
  if (need("deadTree")) {
    const t = modelTemplate(deadModel, "deadTree");
    templates.set(
      "deadTree",
      t ? [t] : variantsOf("deadTree", (v) => proc("deadTree", [fromData(`deadTree${v}`, buildDeadTreeProcedural(v + 1).data, mats.deadTree)], 1, 6)),
    );
  }
  // WebGPU allows 16 inter-stage varyings: PBR + CSM + prepass (SSAO/motion blur) + instance colours
  // + double-sided front_facing is one over. Computing irradiance per fragment frees one varying.
  const sceneryMats = new Set<Material>();
  for (const list of [...templates.values(), ...far.values()].flat()) for (const m of list.meshes) if (m.material) sceneryMats.add(m.material);
  sceneryMats.forEach((m) => {
    if ("forceIrradianceInFragment" in m) (m as { forceIrradianceInFragment: boolean }).forceIrradianceInFragment = true;
  });
  // Camera-only fade of everything tall enough to block the view (not grass tufts).
  const fade = new OccluderFadeState();
  const fadeMats = new Set<Material>();
  for (const [kind, list] of [...templates.entries(), ...far.entries()]) {
    if (kind === "grass") continue;
    for (const t of [list].flat()) for (const m of t.meshes) if (m.material) fadeMats.add(m.material);
  }
  fadeMats.forEach((m) => {
    if (!m.pluginManager?.getPlugin("OccluderFade")) new OccluderFadePlugin(m, fade);
  });
  const triOf = (m: Mesh): number => m.getTotalIndices() / 3;

  // ---------------------------------------------------------------- bucket instances into chunks
  const ground = terrainHeight ?? ((x: number, z: number): number => track.heightAt(x, z));
  /**
   * Seats an instance on the ground: the placement height is the terrain under its centre, which
   * leaves wide objects (boulders, logs) hovering on slopes. The footprint ellipse is sampled and the
   * instance rests on the lowest sample, then sinks a little (more for tilted rocks).
   */
  const settle = (inst: SceneryInstance, kind: SceneryKind, t: Template): void => {
    const ex = t.ex * inst.scale;
    const ez = t.ez * inst.scale;
    const c = Math.cos(inst.yaw);
    const s = Math.sin(inst.yaw);
    let low = ground(inst.x, inst.z);
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      const lx = Math.cos(a) * ex;
      const lz = Math.sin(a) * ez;
      // model x/z -> world through the yaw rotation (RotationY: x' = x cos + z sin, z' = -x sin + z cos)
      low = Math.min(low, ground(inst.x + lx * c + lz * s, inst.z - lx * s + lz * c));
    }
    const tilt = Math.max(Math.abs(inst.tiltX), Math.abs(inst.tiltZ));
    inst.y = low - SINK[kind] * t.height * inst.scale - Math.max(ex, ez) * tilt * 0.6;
  };
  type Bucket = Map<SceneryKind, SceneryInstance[][]>; // kind -> per-variant lists (plus all)
  const buckets = new Map<string, { cx: number; cz: number; kinds: Bucket }>();
  for (const [kind, list] of placed) {
    if (!templates.has(kind)) continue;
    const nVar = templates.get(kind)!.length;
    stat.instancesByKind[kind] = list.length;
    stat.instances += list.length;
    const tp = templates.get(kind)![0]!;
    const kept: SceneryInstance[] = [];
    for (const inst of list) {
      if (BULKY.has(kind) && !solidSet.has(inst) && track.distanceToRoad(inst.x, inst.z) < Math.max(tp.ex, tp.ez) * inst.scale * 0.7) continue; // would overlap the road
      settle(inst, kind, templates.get(kind)![Math.min(inst.variant, nVar - 1)]!);
      kept.push(inst);
    }
    stat.instancesByKind[kind] = kept.length;
    stat.instances += kept.length - list.length;
    for (const inst of kept) {
      const cx = Math.floor(inst.x / CHUNK);
      const cz = Math.floor(inst.z / CHUNK);
      const id = `${cx},${cz}`;
      let b = buckets.get(id);
      if (!b) {
        b = { cx, cz, kinds: new Map() };
        buckets.set(id, b);
      }
      let per = b.kinds.get(kind);
      if (!per) {
        per = Array.from({ length: nVar }, () => []);
        b.kinds.set(kind, per);
      }
      per[Math.min(inst.variant, nVar - 1)]!.push(inst);
    }
  }

  const mat = new Matrix();
  const rotY = new Matrix();
  const rotX = new Matrix();
  const rotZ = new Matrix();
  const tmp = new Matrix();
  const writeMatrix = (arr: Float32Array, o: number, inst: SceneryInstance, norm: number): void => {
    const s = inst.scale * norm;
    Matrix.ScalingToRef(s, s, s, mat);
    Matrix.RotationXToRef(inst.tiltX, rotX);
    Matrix.RotationZToRef(inst.tiltZ, rotZ);
    Matrix.RotationYToRef(inst.yaw, rotY);
    mat.multiplyToRef(rotX, tmp).multiplyToRef(rotZ, mat).multiplyToRef(rotY, tmp);
    tmp.setTranslationFromFloats(inst.x, inst.y, inst.z);
    tmp.copyToArray(arr, o);
  };

  const makeInstanced = (src: Mesh, name: string, insts: SceneryInstance[], norm: number, _castsShadow: boolean): Mesh => {
    const m = src.clone(name);
    // Thin-instance colours are registered as a vertex buffer on the (shared) Geometry, so every
    // instanced mesh needs its own copy or they overwrite each other's instance buffers.
    m.makeGeometryUnique();
    m.setEnabled(true);
    m.isPickable = false;
    const mats16 = new Float32Array(insts.length * 16);
    const cols = new Float32Array(insts.length * 4);
    for (let i = 0; i < insts.length; i++) {
      const inst = insts[i]!;
      writeMatrix(mats16, i * 16, inst, norm);
      cols[i * 4] = inst.r;
      cols[i * 4 + 1] = inst.g;
      cols[i * 4 + 2] = inst.b;
      cols[i * 4 + 3] = 1;
    }
    m.thinInstanceSetBuffer("matrix", mats16, 16, true);
    m.thinInstanceSetBuffer("color", cols, 4, true);
    m.thinInstanceRefreshBoundingInfo(true);
    m.doNotSyncBoundingInfo = true;
    m.alwaysSelectAsActiveMesh = false;
    // Instanced scenery does not receive CSM shadows: 4 cascades x 2 varyings pushes the prepass
    // (SSAO/motion blur) pipeline past WebGPU's 16 inter-stage variables. Vertex AO stands in.
    m.receiveShadows = false;
    m.freezeWorldMatrix();
    owned.push(m);
    stat.meshes++;
    return m;
  };

  const sortedBuckets = [...buckets.values()].sort((a, b) => a.cx - b.cx || a.cz - b.cz);
  for (const b of sortedBuckets) {
    const chunk: Chunk = { cx: b.cx, cz: b.cz, x: (b.cx + 0.5) * CHUNK, z: (b.cz + 0.5) * CHUNK, groups: [] };
    for (const [kind, per] of b.kinds) {
      const tpl = templates.get(kind)!;
      const rule = KIND_RULES[kind];
      const g: Group = { near: [], far: [], kind, nearTris: 0, farTris: 0, shadowOn: false };
      const all: SceneryInstance[] = [];
      per.forEach((insts, v) => {
        if (insts.length === 0) return;
        all.push(...insts);
        const t = tpl[v]!;
        t.meshes.forEach((src, mi) => {
          const m = makeInstanced(src, `${kind}_${b.cx}_${b.cz}_${v}_${mi}`, insts, t.norm, rule.shadow);
          g.near.push(m);
          g.nearTris += triOf(src) * insts.length;
          if (rule.shadow) casters.push(m);
        });
      });
      const farT = far.get(kind);
      if (farT) {
        farT.meshes.forEach((src, mi) => {
          const m = makeInstanced(src, `${kind}_far_${b.cx}_${b.cz}_${mi}`, all, farT.norm, false);
          m.setEnabled(false);
          g.far.push(m);
          g.farTris += triOf(src) * all.length;
        });
      }
      stat.fullDetailTriangles += g.nearTris;
      chunk.groups.push(g);
    }
    chunks.push(chunk);
  }
  stat.chunks = chunks.length;

  // ---------------------------------------------------------------- per-frame LOD / visibility / shadows
  const setCaster = (g: Group, on: boolean): void => {
    if (!shadowGen || g.shadowOn === on || !KIND_RULES[g.kind].shadow) return;
    g.shadowOn = on;
    for (const m of g.near) {
      if (on) shadowGen.addShadowCaster(m, false);
      else shadowGen.removeShadowCaster(m, false);
    }
  };

  const shadowRange = SHADOW_RANGE * (graphics.shadows === "low" ? 0.65 : 1); // Low: only the nearest trees cast
  const camPos = new Vector3();
  const update = (): void => {
    const cam = scene.activeCamera;
    if (!cam) return;
    camPos.copyFrom(cam.globalPosition);
    let queued = 0;
    for (const c of chunks) {
      const d = Math.hypot(c.x - camPos.x, c.z - camPos.z);
      for (const g of c.groups) {
        const rule = KIND_RULES[g.kind];
        const visible = d - CHUNK_RADIUS < rule.visible;
        const useFar = g.far.length > 0 && d > LOD_FAR;
        const nearOn = visible && !useFar;
        const farOn = visible && useFar;
        if (g.near.length && g.near[0]!.isEnabled() !== nearOn) for (const m of g.near) m.setEnabled(nearOn);
        if (g.far.length && g.far[0]!.isEnabled() !== farOn) for (const m of g.far) m.setEnabled(farOn);
        if (nearOn) queued += g.nearTris;
        else if (farOn) queued += g.farTris;
        if (shadowGen && rule.shadow) {
          const want = nearOn && d - CHUNK_RADIUS < shadowRange;
          // hysteresis: stay registered until clearly out of range
          if (want) setCaster(g, true);
          else if (!nearOn || d - CHUNK_RADIUS > shadowRange + 40) setCaster(g, false);
        }
      }
    }
    stat.queuedTriangles = queued;
  };

  let frame = 0;
  observer = scene.onBeforeRenderObservable.add(() => {
    if (frame++ % UPDATE_EVERY === 0) update();
  });
  update();

  return {
    casters,
    setShadowGenerator(sg: ShadowGenerator | null): void {
      if (shadowGen) for (const c of chunks) for (const g of c.groups) setCaster(g, false);
      shadowGen = sg;
      update();
    },
    setCameraFade(focus, camera): void {
      if (!focus || !camera) {
        fade.b[3] = 0;
        return;
      }
      fade.a[0] = focus.x;
      fade.a[1] = focus.y;
      fade.a[2] = focus.z;
      fade.b[0] = camera.x;
      fade.b[1] = camera.y;
      fade.b[2] = camera.z;
      fade.b[3] = 1;
    },
    stats: () => stat,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (shadowGen) for (const c of chunks) for (const g of c.groups) setCaster(g, false);
      shadowGen = null;
      if (observer) scene.onBeforeRenderObservable.remove(observer);
      for (const m of owned) m.dispose(false, false);
      for (const mat of Object.values(mats) as unknown[]) {
        if (typeof mat === "object" && mat !== null && "dispose" in mat) (mat as Material).dispose(false, true);
      }
      owned.length = 0;
      chunks.length = 0;
      casters.length = 0;
    },
  };
}

export type { SceneryMaterials };
