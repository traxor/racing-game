// Scenery: trees, bushes, rocks, cacti, grass, flowers, ferns and scrub for one map, rendered with thin
// instances grouped in spatial chunks (CHUNK m cells) so frustum culling works. Browser only (never
// built headless).
//  - placement: see Placement.ts (seeded, deterministic)
//  - trees: procedural card trees (TreeGeometry.ts), one draw call per variant per chunk, with a
//    cheap far impostor beyond LOD_FAR; bushes/rocks/dead trees use simplified GLBs (AssetLibrary)
//    with procedural stand-ins when missing
//  - low plants (grass, tall grass, flowers, fern, scrub) share one atlas material; they fade out with a
//    dithered discard before their chunks switch off (FoliageWindPlugin)
//  - wind + colour variation: FoliageWindPlugin on tree, bush and plant materials
//  - draw distances scale with graphics.drawDistance (grass also with grassDensity)
//  - shadows: only chunks within SHADOW_SETTINGS[graphics.shadows].casterRange of the camera are
//    registered as shadow casters (their shadows do not sway: see FoliageWindPlugin)
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { OccluderFadePlugin, OccluderFadeState } from "./OccluderFadePlugin";
import { FoliageWindPlugin, FoliageWindState } from "./FoliageWindPlugin";
import { SnowCoverPlugin, SnowCoverState } from "./SnowCoverPlugin";
import type { FoliageOptions } from "./FoliageWindPlugin";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { SHADOW_SETTINGS } from "../app/GraphicsConfig";
import { getDeviceFormFactor, grandPhoneProfile } from "../app/mobilePerf";
import { TUNING } from "../config/tuning";
import { mapScale } from "../maps/scale";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { AssetLibrary } from "../assets/AssetLibrary";
import type { MapDefinition, SceneryKind } from "../maps/types";
import type { CityLayout } from "../track/City";
import type { CityRender } from "./CityRender";
import type { TrackLayout } from "../track/TrackLayout";
import type { MeshData } from "./MeshData";
import { makePause, SliceCancelled, subPacing } from "../core/slicing";
import type { BuildPacing } from "../core/slicing";
import { cachedPlacement, GRASS_KINDS, solidPlacement, VARIANTS } from "./Placement";
import type { SceneryInstance } from "./Placement";
import { cameraJumped, CASTER_OPS_PER_FRAME, JUMP_LIMIT, sliceRange } from "./roundRobin";
import { cloneForInstancing } from "./cloneMesh";
import { createSceneryMaterials } from "./SceneryMaterials";
import type { SceneryMaterials } from "./SceneryMaterials";
import {
  buildBirch,
  buildBroadleaf,
  buildBroadleafImpostor,
  buildCactus,
  buildConifer,
  buildConiferImpostor,
  buildDeadTreeProcedural,
  buildFern,
  buildLumpy,
  buildTuft,
  CONIFER_SHAPES,
  PLANT_CELL,
} from "./TreeGeometry";

const CHUNK = 100;
const CHUNK_RADIUS = CHUNK * 0.71;
/** Trees (kinds with variants and a far impostor) use bigger chunks: one draw call per variant per chunk, so 4x
 *  the area cuts the near draws to a quarter. Everything else (grass, bushes, rocks) keeps the fine chunks. */
const TREE_CHUNK = 200;
const TREE_KINDS: ReadonlySet<SceneryKind> = new Set<SceneryKind>(["conifer", "broadleaf", "birch", "cactus"]);
/** Far impostors of TREE_SUPER x TREE_SUPER tree chunks share one mesh per kind (a super cell). */
const TREE_SUPER = 3;
/** Big tree chunks switch to impostors this much earlier (m): a chunk is judged by its nearest edge, so the
 *  nearest impostor stays about as far as it was with the 100 m chunks. */
const FAR_BIAS = 80;
/** Beyond this horizontal distance (times graphics.drawDistance) a chunk's trees switch to the impostor mesh. */
export const LOD_FAR = 250;

/** Where a map's trees switch to the far impostor at drawDistance 1: LOD_FAR, except on a grand map (never later than
 *  TUNING.longMap.scenery.impostorFrom) and a grand map on a phone (from the reduced profile's distance, earlier). */
export function lodFarBase(
  map: Pick<MapDefinition, "scale" | "controlPoints">,
  formFactor = getDeviceFormFactor(),
): number {
  const scale = mapScale(map);
  if (scale !== "grand") return LOD_FAR;
  const phone = grandPhoneProfile(formFactor, scale);
  return Math.min(LOD_FAR, TUNING.longMap.scenery.impostorFrom, phone?.impostorFrom ?? Infinity);
}
/** Low plants (grass, flowers, ...) are visible out to this distance at drawDistance 1 / grassDensity 1. */
const GRASS_VISIBLE = 85;
const UPDATE_EVERY = 8; // frames
/** Instances seated between two pauses (a few tens of microseconds each: 12 terrain samples). */
const SETTLE_PAUSE = 256;

/** Base size (height, metres) that a rule scale of 1 gives, for model-based kinds. */
const BASE_HEIGHT: Partial<Record<SceneryKind, number>> = { rock: 1.6, pebbles: 1.6, boulder: 1.6, bush: 1.2 };
/** Dead trees are a fallen trunk model (about 10 x longer than tall): sized by their longest side instead. */
const BASE_LENGTH: Partial<Record<SceneryKind, number>> = { deadTree: 5 };
/** Procedural kinds: footprint half-extents (m at scale 1) used to seat instances on slopes. */
const PROC_FOOTPRINT: Partial<Record<SceneryKind, number>> = {
  conifer: 0.7,
  broadleaf: 0.8,
  birch: 0.4,
  cactus: 0.5,
  grass: 0.25,
  grassTall: 0.3,
  flowers: 0.25,
  fern: 0.5,
  scrub: 0.45,
};
/** How far an instance is sunk into the ground, as a fraction of its height (+ the tilt allowance). */
const SINK: Record<SceneryKind, number> = {
  conifer: 0.02,
  broadleaf: 0.02,
  deadTree: 0.15,
  bush: 0.08,
  rock: 0.14,
  grass: 0.04,
  cactus: 0.02,
  grassTall: 0.04,
  flowers: 0.04,
  fern: 0.05,
  scrub: 0.05,
  pebbles: 0.25,
  birch: 0.02,
  boulder: 0.2,
};
/** Low plants: no camera fade, no shadows, wind and the distance fade. */
const LOW_PLANTS: ReadonlySet<SceneryKind> = GRASS_KINDS;
/** Kinds whose colour variation comes from FoliageWindPlugin (no instance colour buffer). */
const PLUGIN_COLOUR: ReadonlySet<SceneryKind> = new Set<SceneryKind>(["conifer", "broadleaf", "birch", ...GRASS_KINDS]);
/** Kinds that must not overlap the road: their footprint is added to the rule's minRoadDistance. */
const BULKY: ReadonlySet<SceneryKind> = new Set<SceneryKind>(["rock", "deadTree"]);
/** [visible distance, casts shadows] per kind. Distances are measured to the chunk centre (+ chunk radius slack). */
const KIND_RULES: Record<SceneryKind, { visible: number; shadow: boolean }> = {
  conifer: { visible: 900, shadow: true },
  broadleaf: { visible: 900, shadow: true },
  deadTree: { visible: 320, shadow: true },
  bush: { visible: 160, shadow: false },
  rock: { visible: 420, shadow: true },
  grass: { visible: GRASS_VISIBLE, shadow: false },
  cactus: { visible: 380, shadow: true },
  grassTall: { visible: GRASS_VISIBLE, shadow: false },
  flowers: { visible: GRASS_VISIBLE, shadow: false },
  fern: { visible: GRASS_VISIBLE, shadow: false },
  scrub: { visible: GRASS_VISIBLE, shadow: false },
  pebbles: { visible: 120, shadow: false },
  birch: { visible: 900, shadow: true },
  boulder: { visible: 520, shadow: true },
};

export interface SceneryStats {
  instances: number;
  instancesByKind: Partial<Record<SceneryKind, number>>;
  chunks: number;
  meshes: number;
  /** Near-LOD triangles per kind if every instance were drawn (upper bound). */
  trianglesByKind: Partial<Record<SceneryKind, number>>;
  /** Triangles of all near meshes if every instance were drawn at full detail (upper bound). */
  fullDetailTriangles: number;
  /** Triangles actually queued last update (visible chunks, chosen LOD, ignoring frustum culling). */
  queuedTriangles: number;
}

export interface Scenery {
  /** Every mesh that may cast a shadow when near: for the warm-up. setShadowGenerator registers the near ones as the camera moves. */
  readonly casters: readonly AbstractMesh[];
  /** Registers/unregisters nearby chunks as casters on this generator as the camera moves. */
  setShadowGenerator(sg: ShadowGenerator | null, casterRange?: number): void;
  /** Camera-only fade of trees/rocks between `camera` and the car (`focus`, a point on the car); call every
   *  frame before rendering. null turns it off (menu backdrop). See OccluderFadePlugin. */
  setCameraFade(focus: { x: number; y: number; z: number } | null, camera?: { x: number; y: number; z: number }): void;
  /** Tree/rock chunks for the car reflection probe: chunk centre (xz) and its near-LOD meshes. Static. */
  readonly reflectChunks: readonly ReflectChunk[];
  /** Chunk bounding radius (m): chunk-centre distance minus this is the nearest edge. */
  readonly chunkRadius: number;
  /** City maps: 0 = day .. 1 = night (lit windows, lamp lenses). A no-op elsewhere. */
  setNight(level: number): void;
  /** Alpine maps: live toggle of the snow on trees, rocks and logs (GraphicsConfig.snowCover). A no-op elsewhere. */
  setSnowCover(on: boolean): void;
  stats(): SceneryStats;
  dispose(): void;
}

export interface ReflectChunk {
  x: number;
  z: number;
  /** Bounding radius of this chunk (m); defaults to Scenery.chunkRadius. */
  radius?: number;
  meshes: readonly AbstractMesh[];
}

/** Kinds worth reflecting in the cars: tall, solid silhouettes (no grass, plants, bushes, pebbles). */
const REFLECT_KINDS: ReadonlySet<SceneryKind> = new Set<SceneryKind>([
  "conifer",
  "broadleaf",
  "birch",
  "deadTree",
  "rock",
  "boulder",
  "cactus",
]);

interface Template {
  meshes: Mesh[];
  /** Scale applied to instance matrices (model normalisation). */
  norm: number;
  /** Footprint half-extents along the model's x and z (m, norm applied, rule scale 1) and height. */
  ex: number;
  ez: number;
  height: number;
}

/** The far impostors of a super cell for one kind: one mesh per template mesh holding the instances of every
 *  sub-chunk currently on far LOD (compacted in place when the set changes). */
interface FarSuper {
  meshes: Mesh[];
  master: Float32Array;
  work: Float32Array[];
  /** Per-group views of `master` (made once: no subarray allocation in the rebuild). */
  views: Float32Array[];
  groups: Group[];
  offsets: number[];
  counts: number[];
  dirty: boolean;
}

interface Group {
  near: Mesh[];
  far: FarSuper | null;
  farOn: boolean;
  kind: SceneryKind;
  nearTris: number;
  farTris: number;
  /** Registered with the shadow generator right now. */
  shadowOn: boolean;
  /** What the last visibility decision wants (applied through the caster queue). */
  shadowWant: boolean;
  shadowQueued: boolean;
  /** Triangles this group contributed to the queued-triangle stat at its last visit. */
  queuedTris: number;
}

interface Chunk {
  cx: number;
  cz: number;
  x: number;
  z: number;
  /** Bounding radius (m). */
  r: number;
  groups: Group[];
}

/**
 * Vegetation + rocks (map.scenery) and, on city maps (track.city), the city: buildings, blockades, side streets,
 * props, parks and quay walls (CityRender.ts). One Scenery handle covers both (shadows, reflection chunks, night,
 * stats, dispose), so RaceSession and the menu backdrop need no city code.
 */
export async function buildScenery(
  scene: Scene,
  track: TrackLayout,
  map: MapDefinition,
  graphics: GraphicsConfig,
  assets: AssetLibrary,
  terrainHeight?: (x: number, z: number) => number,
  pacing?: BuildPacing,
): Promise<Scenery> {
  const base = await buildSceneryBase(scene, track, map, graphics, assets, terrainHeight, pacing);
  if (!map.setPieces || map.setPieces.length === 0 || scene.isDisposed) return base;
  // hand-placed props (MapDefinition.setPieces): merged meshes, disposed with the scenery
  try {
    const { buildSetPieces } = await import("./SetPieces");
    const sp = buildSetPieces(scene, map, terrainHeight ?? ((x, z) => track.heightAt(x, z)));
    if (sp) {
      const dispose = base.dispose.bind(base);
      base.dispose = (): void => {
        sp.dispose();
        dispose();
      };
    }
  } catch (e) {
    console.error("[Scenery] set pieces failed; continuing without them", e);
  }
  return base;
}

async function buildSceneryBase(
  scene: Scene,
  track: TrackLayout,
  map: MapDefinition,
  graphics: GraphicsConfig,
  assets: AssetLibrary,
  terrainHeight?: (x: number, z: number) => number,
  pacing?: BuildPacing,
): Promise<Scenery> {
  const base = await buildCityAndVegetation(scene, track, map, graphics, assets, terrainHeight, pacing);
  if (!map.airport || scene.isDisposed) return base;
  // airport maps (Meridian): the terminal, hangars, aircraft, markings and lights (AirportRender.ts)
  const { buildAirport } = await import("./AirportRender");
  const airport = buildAirport(scene, track, map, graphics, terrainHeight);
  const airStats = airport.stats();
  return {
    casters: [...base.casters, ...airport.casters],
    reflectChunks: [...base.reflectChunks, ...airport.reflectChunks],
    chunkRadius: base.chunkRadius,
    setShadowGenerator(sg: ShadowGenerator | null, casterRange?: number): void {
      base.setShadowGenerator(sg, casterRange);
      airport.setShadowGenerator(sg, casterRange);
    },
    setCameraFade: (focus, camera) => base.setCameraFade(focus, camera),
    setNight: (level) => {
      base.setNight(level);
      airport.setNight(level);
    },
    setSnowCover: (on) => base.setSnowCover(on),
    stats: () => {
      const v = base.stats();
      return {
        ...v,
        chunks: v.chunks + airStats.chunks,
        meshes: v.meshes + airStats.meshes,
        fullDetailTriangles: v.fullDetailTriangles + airStats.triangles,
      };
    },
    dispose(): void {
      airport.dispose();
      base.dispose();
    },
  };
}

async function buildCityAndVegetation(
  scene: Scene,
  track: TrackLayout,
  map: MapDefinition,
  graphics: GraphicsConfig,
  assets: AssetLibrary,
  terrainHeight?: (x: number, z: number) => number,
  pacing?: BuildPacing,
): Promise<Scenery> {
  const layout = (track as { city?: CityLayout | null }).city ?? null;
  // city maps: the city is nearly all of the work (their vegetation rules place nothing)
  const veg = await buildVegetation(
    scene,
    track,
    map,
    graphics,
    assets,
    terrainHeight,
    subPacing(pacing, 0, layout ? 0.15 : 1),
  );
  if (!layout || scene.isDisposed) return veg;
  let city: CityRender;
  try {
    const { buildCity } = await import("./CityRender");
    city = await buildCity(
      scene,
      track as TrackLayout & { city: CityLayout },
      map,
      graphics,
      assets,
      terrainHeight,
      subPacing(pacing, 0.15, 1),
    );
  } catch (e) {
    if (e instanceof SliceCancelled) {
      veg.dispose();
      throw e;
    }
    console.error("[Scenery] city renderer failed; continuing without the city", e);
    return veg;
  }
  const cityStats = city.stats();
  return {
    casters: [...veg.casters, ...city.casters],
    reflectChunks: [...veg.reflectChunks, ...city.reflectChunks],
    chunkRadius: veg.chunkRadius,
    setShadowGenerator(sg: ShadowGenerator | null, casterRange?: number): void {
      veg.setShadowGenerator(sg, casterRange);
      city.setShadowGenerator(sg, casterRange);
    },
    setCameraFade: (focus, camera) => veg.setCameraFade(focus, camera),
    setNight: (level) => city.setNight(level),
    setSnowCover: (on) => veg.setSnowCover(on),
    stats: () => {
      const v = veg.stats();
      return {
        ...v,
        chunks: v.chunks + cityStats.chunks,
        meshes: v.meshes + cityStats.meshes,
        fullDetailTriangles: v.fullDetailTriangles + cityStats.triangles,
      };
    },
    dispose(): void {
      city.dispose();
      veg.dispose();
    },
  };
}

async function buildVegetation(
  scene: Scene,
  track: TrackLayout,
  map: MapDefinition,
  graphics: GraphicsConfig,
  assets: AssetLibrary,
  terrainHeight?: (x: number, z: number) => number,
  pacing?: BuildPacing,
): Promise<Scenery> {
  const basePause = makePause(pacing);
  const progress = (f: number): void => pacing?.onProgress?.(f);
  const placed = await cachedPlacement(assets, track, map, graphics, terrainHeight, subPacing(pacing, 0, 0.4));
  progress(0.4);
  // solid instances (they have colliders): exactly as placed, never culled by the road-overlap check below
  const solidSet = new Set<SceneryInstance>(placed.size > 0 ? solidPlacement(track, map, terrainHeight).instances : []);
  const owned: Mesh[] = [];
  const casters: Mesh[] = [];
  const chunks: Chunk[] = [];
  let matsRef: SceneryMaterials | null = null;
  // a superseded build (SliceCancelled from a pause) frees what it created so far
  const pause = async (): Promise<void> => {
    try {
      await basePause();
    } catch (e) {
      disposed = true;
      for (const m of owned) m.dispose(false, false);
      owned.length = 0;
      disposeMaterials();
      throw e;
    }
  };
  const disposeMaterials = (): void => {
    if (matsRef) {
      for (const mat of Object.values(matsRef) as unknown[]) {
        if (typeof mat === "object" && mat !== null && "dispose" in mat) (mat as Material).dispose(false, true);
      }
    }
    matsRef = null;
  };
  const stat: SceneryStats = {
    instances: 0,
    instancesByKind: {},
    trianglesByKind: {},
    chunks: 0,
    meshes: 0,
    fullDetailTriangles: 0,
    queuedTriangles: 0,
  };
  let disposed = false;
  let shadowGen: ShadowGenerator | null = null;
  let observer: Observer<Scene> | null = null;

  const empty: Scenery = {
    casters,
    reflectChunks: [],
    chunkRadius: CHUNK_RADIUS,
    setShadowGenerator: () => undefined,
    setCameraFade: () => undefined,
    setNight: () => undefined,
    setSnowCover: () => undefined,
    stats: () => stat,
    dispose: () => undefined,
  };
  if (placed.size === 0) return empty;

  const mats = await createSceneryMaterials(scene, assets, {
    surface: map.terrain.surface,
    textureQuality: graphics.textureQuality,
  });
  matsRef = mats;
  const [rockModel, bushModel, deadModel] = await Promise.all([
    placed.has("rock") || placed.has("boulder") ? assets.loadModel(scene, "rock_09") : null,
    placed.has("bush") ? assets.loadModel(scene, "shrub_03") : null,
    placed.has("deadTree") ? assets.loadModel(scene, "dead_tree") : null,
  ]);
  if (disposed || scene.isDisposed) return empty;
  await pause();
  progress(0.45);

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
    const norm =
      len !== undefined ? len / Math.max(w, d, 0.01) : (BASE_HEIGHT[kind] ?? 1) / Math.max(model.height, 0.01);
    return { meshes: model.meshes, norm, ex: (w / 2) * norm, ez: (d / 2) * norm, height: model.height * norm };
  };
  const proc = (kind: SceneryKind, meshes: Mesh[], norm = 1, height = 1): Template => {
    const r = (PROC_FOOTPRINT[kind] ?? 0.5) * norm;
    return { meshes, norm, ex: r, ez: r, height: height * norm };
  };
  const templates = new Map<SceneryKind, Template[]>();
  const far = new Map<SceneryKind, Template>();
  const need = (k: SceneryKind): boolean => placed.has(k);
  const variantsOf = (k: SceneryKind, make: (v: number) => Template): Template[] =>
    Array.from({ length: VARIANTS[k] }, (_, v) => make(v));

  if (need("conifer")) {
    templates.set(
      "conifer",
      variantsOf("conifer", (v) =>
        proc("conifer", [fromData(`conifer${v}`, buildConifer(v + 1, CONIFER_SHAPES[v]).data, mats.conifer)], 1, 12),
      ),
    );
    far.set(
      "conifer",
      proc("conifer", [fromData("coniferFar", buildConiferImpostor(12.5, 2.9), mats.coniferFar)], 1, 12),
    );
  }
  await pause();
  if (need("broadleaf")) {
    templates.set(
      "broadleaf",
      variantsOf("broadleaf", (v) =>
        proc("broadleaf", [fromData(`broadleaf${v}`, buildBroadleaf(v + 11).data, mats.broadleaf)], 1, 9),
      ),
    );
    far.set(
      "broadleaf",
      proc("broadleaf", [fromData("broadleafFar", buildBroadleafImpostor(9, 3.2), mats.broadleafFar)], 1, 9),
    );
  }
  await pause();
  if (need("birch")) {
    templates.set(
      "birch",
      variantsOf("birch", (v) => proc("birch", [fromData(`birch${v}`, buildBirch(v + 21).data, mats.birch)], 1, 9)),
    );
    far.set("birch", proc("birch", [fromData("birchFar", buildBroadleafImpostor(9, 2.1), mats.birchFar)], 1, 9));
  }
  await pause();
  if (need("cactus")) {
    templates.set(
      "cactus",
      variantsOf("cactus", (v) => proc("cactus", [fromData(`cactus${v}`, buildCactus(v + 1).data, mats.cactus)], 1, 4)),
    );
  }
  await pause();
  if (need("grass"))
    templates.set("grass", [
      proc("grass", [fromData("grassShort", buildTuft(PLANT_CELL.grassShort, 0.8, 0.5, 3), mats.plants)], 1, 0.5),
    ]);
  if (need("grassTall"))
    templates.set("grassTall", [
      proc("grassTall", [fromData("grassTall", buildTuft(PLANT_CELL.grassTall, 0.9, 1.0, 3), mats.plants)], 1, 1),
    ]);
  if (need("flowers"))
    templates.set("flowers", [
      proc("flowers", [fromData("flowers", buildTuft(PLANT_CELL.flowers, 0.8, 0.62, 3), mats.plants)], 1, 0.6),
    ]);
  if (need("scrub"))
    templates.set("scrub", [
      proc("scrub", [fromData("scrub", buildTuft(PLANT_CELL.scrub, 1.1, 0.85, 4), mats.plants)], 1, 0.85),
    ]);
  if (need("fern")) templates.set("fern", [proc("fern", [fromData("fern", buildFern(7), mats.plants)], 1, 0.6)]);
  await pause();
  // Pebbles are tiny and many: a ~100 triangle lumpy stone, not the 2000 triangle rock model.
  if (need("pebbles"))
    templates.set("pebbles", [
      proc("pebbles", [fromData("pebble", buildLumpy(7, 0.6, 0.5, 0.9), mats.rockFallback)], 1.1, 1),
    ]);
  for (const kind of ["rock", "boulder"] as const) {
    if (!need(kind)) continue;
    const t = modelTemplate(rockModel, kind);
    templates.set(
      kind,
      t ? [t] : [proc(kind, [fromData(`${kind}Fallback`, buildLumpy(3, 0.7, 0.45, 0.9), mats.rockFallback)], 1.1, 1)],
    );
  }
  if (need("bush")) {
    const t = modelTemplate(bushModel, "bush");
    templates.set(
      "bush",
      t ? [t] : [proc("bush", [fromData("bushFallback", buildLumpy(5, 0.8, 0.5, 1), mats.bushFallback)], 0.7, 1)],
    );
  }
  if (need("deadTree")) {
    const t = modelTemplate(deadModel, "deadTree");
    templates.set(
      "deadTree",
      t
        ? [t]
        : variantsOf("deadTree", (v) =>
            proc("deadTree", [fromData(`deadTree${v}`, buildDeadTreeProcedural(v + 1).data, mats.deadTree)], 1, 6),
          ),
    );
  }
  // WebGPU allows 16 inter-stage varyings: PBR + CSM + prepass (SSAO/motion blur) + instance colours
  // + double-sided front_facing is one over. Computing irradiance per fragment frees one varying.
  const sceneryMats = new Set<Material>();
  for (const list of [...templates.values(), ...far.values()].flat())
    for (const m of list.meshes) if (m.material) sceneryMats.add(m.material);
  sceneryMats.forEach((m) => {
    if ("forceIrradianceInFragment" in m)
      (m as { forceIrradianceInFragment: boolean }).forceIrradianceInFragment = true;
    // glTF materials are double-sided with two-sided lighting, which adds a front_facing input: with the water
    // mirror's clip plane that is the 17th fragment input on WebGPU (limit 16). Lit the same from both sides.
    if ("twoSidedLighting" in m) (m as { twoSidedLighting: boolean }).twoSidedLighting = false;
  });
  // Closed models (rocks, boulders, the fallen trunk): cull back faces. Double-sided without two-sided
  // lighting would light their inner faces with flipped normals (bright rims on the silhouettes).
  for (const kind of ["rock", "boulder", "deadTree"] as const) {
    for (const t of templates.get(kind) ?? [])
      for (const m of t.meshes)
        if (m.material && m.material.name !== "rockFallbackMat") m.material.backFaceCulling = true;
  }
  // Camera-only fade of everything tall enough to block the view (not grass tufts).
  const fade = new OccluderFadeState();
  const fadeMats = new Set<Material>();
  for (const [kind, list] of [...templates.entries(), ...far.entries()]) {
    if (LOW_PLANTS.has(kind) || kind === "pebbles") continue;
    for (const t of [list].flat()) for (const m of t.meshes) if (m.material) fadeMats.add(m.material);
  }
  fadeMats.forEach((m) => {
    if (!m.pluginManager?.getPlugin("OccluderFade")) new OccluderFadePlugin(m, fade);
  });
  // Wind, colour variation and the grass distance fade (FoliageWindPlugin): vertex/fragment code only,
  // no new varyings. Guarded: scenery still renders (static) if a plugin cannot be created.
  const windState = new FoliageWindState();
  const dd = graphics.drawDistance;
  const grassVisible = GRASS_VISIBLE * dd * Math.min(1.15, 0.7 + 0.3 * graphics.grassDensity);
  const plugin = (m: Material | null | undefined, o: FoliageOptions): void => {
    if (!m || m.pluginManager?.getPlugin("FoliageWind")) return;
    try {
      new FoliageWindPlugin(m, windState, o);
    } catch (e) {
      console.warn("[Scenery] foliage plugin unavailable:", e);
    }
  };
  // Snow cover (alpine maps): every tree / rock / log / bush material whitens on its upward faces; the grass atlas does not.
  const snowState = new SnowCoverState(graphics.snowCover ? 1 : 0);
  if (map.terrain.surface === "alpine") {
    for (const m of sceneryMats) {
      if (m === mats.plants || m === mats.cactus || m.pluginManager?.getPlugin("SnowCover")) continue;
      try {
        new SnowCoverPlugin(m, snowState, { strength: 0.9, threshold: 0.22 });
      } catch (e) {
        console.warn("[Scenery] snow cover plugin unavailable:", e);
      }
    }
  }
  if (templates.has("conifer")) plugin(mats.conifer, { wind: { strength: 0.0007, speed: 0.9 }, jitter: 0.3 });
  if (templates.has("broadleaf")) plugin(mats.broadleaf, { wind: { strength: 0.0011, speed: 1.1 }, jitter: 0.35 });
  if (templates.has("birch")) plugin(mats.birch, { wind: { strength: 0.0013, speed: 1.2 }, jitter: 0.25 });
  if (far.has("conifer")) plugin(mats.coniferFar, { jitter: 0.3 });
  if (far.has("broadleaf")) plugin(mats.broadleafFar, { jitter: 0.35 });
  if (far.has("birch")) plugin(mats.birchFar, { jitter: 0.25 });
  if ([...templates.keys()].some((k) => LOW_PLANTS.has(k)))
    plugin(mats.plants, {
      wind: { strength: 0.07, speed: 2.2 },
      fade: { start: grassVisible * 0.55, end: grassVisible * 0.97 },
      jitter: 0.3,
    });
  if (templates.has("bush") && bushModel)
    for (const m of bushModel.meshes) plugin(m.material, { wind: { strength: 0.02, speed: 1.8 } });
  const triOf = (m: Mesh): number => m.getTotalIndices() / 3;

  // ---------------------------------------------------------------- bucket instances into chunks
  const ground = terrainHeight ?? ((x: number, z: number): number => track.heightAt(x, z));
  /**
   * Seats an instance on the ground: the placement height is the terrain under its centre, which
   * leaves wide objects (boulders, logs) hovering on slopes. The footprint ellipse is sampled and the
   * instance rests on the lowest sample, then sinks a little (more for tilted rocks).
   */
  const settle = (inst: SceneryInstance, kind: SceneryKind, t: Template): SceneryInstance => {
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
    return inst;
  };
  type Bucket = Map<SceneryKind, SceneryInstance[][]>; // kind -> per-variant lists (plus all)
  const buckets = new Map<string, { cx: number; cz: number; size: number; kinds: Bucket }>();
  let total = 1;
  for (const [kind, list] of placed) if (templates.has(kind)) total += list.length;
  let done = 0;
  for (const [kind, list] of placed) {
    if (!templates.has(kind)) continue;
    const nVar = templates.get(kind)!.length;
    stat.instancesByKind[kind] = list.length;
    stat.instances += list.length;
    const tp = templates.get(kind)![0]!;
    const kept: SceneryInstance[] = [];
    for (let li = 0; li < list.length; li++) {
      if (li % SETTLE_PAUSE === SETTLE_PAUSE - 1) {
        await pause();
        progress(0.45 + 0.25 * (li / list.length) * (done / total));
      }
      const inst = list[li]!;
      if (
        BULKY.has(kind) &&
        !solidSet.has(inst) &&
        track.distanceToRoad(inst.x, inst.z) < Math.max(tp.ex, tp.ez) * inst.scale * 0.7
      )
        continue; // would overlap the road
      // the placement is shared (cached) and read-only: seat a copy
      kept.push(settle({ ...inst }, kind, templates.get(kind)![Math.min(inst.variant, nVar - 1)]!));
    }
    done += list.length;
    stat.instancesByKind[kind] = kept.length;
    stat.instances += kept.length - list.length;
    for (const inst of kept) {
      const size = TREE_KINDS.has(kind) ? TREE_CHUNK : CHUNK;
      const cx = Math.floor(inst.x / size);
      const cz = Math.floor(inst.z / size);
      const id = `${size}:${cx},${cz}`;
      let b = buckets.get(id);
      if (!b) {
        b = { cx, cz, size, kinds: new Map() };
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

  const makeInstanced = (
    src: Mesh,
    name: string,
    insts: SceneryInstance[],
    norm: number,
    colours: boolean,
    keep?: { mats?: Float32Array },
    /** Updatable matrix buffer (far impostors are compacted in place): a static buffer ignores thinInstanceBufferUpdated. */
    dynamic = false,
  ): Mesh => {
    // Thin-instance colours are registered as a vertex buffer on the (shared) Geometry, so every
    // instanced mesh needs its own Geometry or they overwrite each other's instance buffers (cloneForInstancing).
    const m = cloneForInstancing(src, name);
    m.setEnabled(true);
    m.isPickable = false;
    const mats16 = new Float32Array(insts.length * 16);
    const cols = colours ? new Float32Array(insts.length * 4) : null;
    for (let i = 0; i < insts.length; i++) {
      const inst = insts[i]!;
      writeMatrix(mats16, i * 16, inst, norm);
      if (cols) {
        cols[i * 4] = inst.r;
        cols[i * 4 + 1] = inst.g;
        cols[i * 4 + 2] = inst.b;
        cols[i * 4 + 3] = 1;
      }
    }
    m.thinInstanceSetBuffer("matrix", mats16, 16, !dynamic);
    if (keep) keep.mats = mats16;
    if (cols) m.thinInstanceSetBuffer("color", cols, 4, true);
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

  const sortedBuckets = [...buckets.values()].sort((a, b) => a.size - b.size || a.cx - b.cx || a.cz - b.cz);
  // far impostors per (super cell, kind): sub-chunk groups and their instances, in chunk order
  const farBuild = new Map<
    string,
    { kind: SceneryKind; sx: number; sz: number; entries: { g: Group; insts: SceneryInstance[] }[] }
  >();
  let bucketNo = 0;
  for (const b of sortedBuckets) {
    await pause();
    progress(0.7 + 0.25 * (bucketNo++ / sortedBuckets.length));
    const chunk: Chunk = {
      cx: b.cx,
      cz: b.cz,
      x: (b.cx + 0.5) * b.size,
      z: (b.cz + 0.5) * b.size,
      r: b.size * 0.71,
      groups: [],
    };
    for (const [kind, per] of b.kinds) {
      const tpl = templates.get(kind)!;
      const rule = KIND_RULES[kind];
      const g: Group = {
        near: [],
        far: null,
        farOn: false,
        kind,
        nearTris: 0,
        farTris: 0,
        shadowOn: false,
        shadowWant: false,
        shadowQueued: false,
        queuedTris: 0,
      };
      const all: SceneryInstance[] = [];
      per.forEach((insts, v) => {
        if (insts.length === 0) return;
        all.push(...insts);
        const t = tpl[v]!;
        t.meshes.forEach((src, mi) => {
          const m = makeInstanced(src, `${kind}_${b.cx}_${b.cz}_${v}_${mi}`, insts, t.norm, !PLUGIN_COLOUR.has(kind));
          g.near.push(m);
          g.nearTris += triOf(src) * insts.length;
          stat.trianglesByKind[kind] = (stat.trianglesByKind[kind] ?? 0) + triOf(src) * insts.length;
          if (rule.shadow) casters.push(m);
        });
      });
      const farT = far.get(kind);
      if (farT) {
        const sx = Math.floor(b.cx / TREE_SUPER);
        const sz = Math.floor(b.cz / TREE_SUPER);
        const key = `${kind}:${sx},${sz}`;
        let fb = farBuild.get(key);
        if (!fb) {
          fb = { kind, sx, sz, entries: [] };
          farBuild.set(key, fb);
        }
        fb.entries.push({ g, insts: all });
        for (const src of farT.meshes) g.farTris += triOf(src) * all.length;
      }
      stat.fullDetailTriangles += g.nearTris;
      chunk.groups.push(g);
    }
    chunks.push(chunk);
  }
  // one far mesh per template mesh per (super cell, kind); starts empty (disabled), update() fills it
  for (const fb of farBuild.values()) {
    await pause();
    const farT = far.get(fb.kind)!;
    const all: SceneryInstance[] = [];
    const offsets: number[] = [];
    const counts: number[] = [];
    for (const e of fb.entries) {
      offsets.push(all.length);
      counts.push(e.insts.length);
      all.push(...e.insts);
    }
    const sup: FarSuper = {
      meshes: [],
      master: new Float32Array(0),
      work: [],
      views: [],
      groups: fb.entries.map((e) => e.g),
      offsets,
      counts,
      dirty: false,
    };
    farT.meshes.forEach((src, mi) => {
      const keep: { mats?: Float32Array } = {};
      const m = makeInstanced(src, `${fb.kind}_far_${fb.sx}_${fb.sz}_${mi}`, all, farT.norm, false, keep, true);
      m.thinInstanceCount = 0;
      m.setEnabled(false);
      sup.meshes.push(m);
      if (mi === 0) sup.master = new Float32Array(keep.mats!);
      sup.work.push(keep.mats!);
    });
    sup.views = sup.groups.map((_, i) =>
      sup.master.subarray(sup.offsets[i]! * 16, (sup.offsets[i]! + sup.counts[i]!) * 16),
    );
    for (const g of sup.groups) g.far = sup;
  }
  const rebuildFar = (sup: FarSuper): void => {
    sup.dirty = false;
    let n = 0;
    sup.groups.forEach((g, i) => {
      if (!g.farOn) return;
      const view = sup.views[i]!;
      for (const w of sup.work) w.set(view, n * 16);
      n += sup.counts[i]!;
    });
    for (const m of sup.meshes) {
      if (n > 0) m.thinInstanceBufferUpdated("matrix");
      m.thinInstanceCount = n;
      m.setEnabled(n > 0);
    }
  };
  progress(0.97);
  stat.chunks = chunks.length;
  const reflectChunks: ReflectChunk[] = [];
  for (const c of chunks) {
    const ms = c.groups.filter((g) => REFLECT_KINDS.has(g.kind)).flatMap((g) => g.near);
    if (ms.length) reflectChunks.push({ x: c.x, z: c.z, radius: c.r, meshes: ms });
  }

  // ---------------------------------------------------------------- per-frame LOD / visibility / shadows
  // Shadow casters are added / removed through a queue with a per-frame limit (each op touches every near mesh of a
  // group and rebuilds the shadow map's render list), so a fast camera does not make one frame pay for dozens.
  const casterQueue: Group[] = [];
  const applyCaster = (g: Group, on: boolean): void => {
    if (!shadowGen || g.shadowOn === on) return;
    g.shadowOn = on;
    for (const m of g.near) {
      if (on) shadowGen.addShadowCaster(m, false);
      else shadowGen.removeShadowCaster(m, false);
    }
  };
  const wantCaster = (g: Group, on: boolean): void => {
    if (!shadowGen || !KIND_RULES[g.kind].shadow) return;
    g.shadowWant = on;
    if (g.shadowOn !== on && !g.shadowQueued) {
      g.shadowQueued = true;
      casterQueue.push(g);
    }
  };
  let casterHead = 0;
  const drainCasters = (): void => {
    let ops = 0;
    while (casterHead < casterQueue.length && ops < CASTER_OPS_PER_FRAME) {
      const g = casterQueue[casterHead++]!;
      g.shadowQueued = false;
      if (g.shadowWant !== g.shadowOn) {
        applyCaster(g, g.shadowWant);
        ops++;
      }
    }
    if (casterHead >= casterQueue.length) {
      casterQueue.length = 0;
      casterHead = 0;
    }
  };
  /** Immediate removal of everything (shadow generator swapped / disposed). */
  const clearCasters = (): void => {
    for (const g of casterQueue) g.shadowQueued = false;
    casterQueue.length = 0;
    casterHead = 0;
    for (const c of chunks) {
      for (const g of c.groups) {
        applyCaster(g, false);
        g.shadowWant = false;
      }
    }
  };

  let shadowRange = graphics.shadows === "off" ? 0 : SHADOW_SETTINGS[graphics.shadows].casterRange;
  const lodFar = lodFarBase(map) * dd;
  const visibleOf = (kind: SceneryKind): number =>
    LOW_PLANTS.has(kind) ? grassVisible : KIND_RULES[kind].visible * dd;
  const camPos = new Vector3();
  const dirtyFar: FarSuper[] = [];
  let queuedTotal = 0;
  /** Visibility pass over chunks [start, end): the same decisions as ever, a slice per frame. */
  const updateRange = (start: number, end: number): void => {
    for (let ci = start; ci < end; ci++) {
      const c = chunks[ci]!;
      const d = Math.hypot(c.x - camPos.x, c.z - camPos.z);
      for (const g of c.groups) {
        const rule = KIND_RULES[g.kind];
        const visible = d - c.r < visibleOf(g.kind);
        // small chunks: switch by the centre; big tree chunks: by the nearest edge (see FAR_BIAS)
        const useFar = g.far !== null && (c.r > CHUNK_RADIUS ? d - c.r > lodFar - FAR_BIAS : d > lodFar);
        const nearOn = visible && !useFar;
        const farOn = visible && useFar;
        if (g.near.length && g.near[0]!.isEnabled() !== nearOn) for (const m of g.near) m.setEnabled(nearOn);
        if (g.far && g.farOn !== farOn) {
          g.farOn = farOn;
          g.far.dirty = true;
          dirtyFar.push(g.far);
        }
        const q = nearOn ? g.nearTris : farOn ? g.farTris : 0;
        queuedTotal += q - g.queuedTris;
        g.queuedTris = q;
        if (shadowGen && rule.shadow) {
          const want = nearOn && d - c.r < shadowRange;
          // hysteresis: stay registered until clearly out of range
          if (want) wantCaster(g, true);
          else if (!nearOn || d - c.r > shadowRange + 40) wantCaster(g, false);
        }
      }
    }
    for (const sup of dirtyFar) if (sup.dirty) rebuildFar(sup);
    dirtyFar.length = 0;
    stat.queuedTriangles = queuedTotal;
  };
  const update = (): void => {
    const cam = scene.activeCamera;
    if (!cam) return;
    camPos.copyFrom(cam.globalPosition);
    updateRange(0, chunks.length);
    drainCasters();
  };

  let frame = 0;
  let lastX = Number.NaN;
  let lastZ = Number.NaN;
  observer = scene.onBeforeRenderObservable.add(() => {
    windState.time += Math.min(scene.getEngine().getDeltaTime(), 100) / 1000;
    const cam = scene.activeCamera;
    if (!cam) return;
    camPos.copyFrom(cam.globalPosition);
    // a teleport / reset / camera cut does a full pass at once; otherwise 1/UPDATE_EVERY of the chunks per frame
    if (Number.isNaN(lastX) || cameraJumped(lastX, lastZ, camPos.x, camPos.z, JUMP_LIMIT))
      updateRange(0, chunks.length);
    else {
      const r = sliceRange(chunks.length, frame, UPDATE_EVERY);
      updateRange(r.start, r.end);
    }
    frame++;
    lastX = camPos.x;
    lastZ = camPos.z;
    drainCasters();
  });
  update();

  return {
    casters,
    reflectChunks,
    chunkRadius: CHUNK_RADIUS,
    setShadowGenerator(sg: ShadowGenerator | null, casterRange?: number): void {
      clearCasters();
      shadowGen = sg;
      if (casterRange !== undefined) shadowRange = casterRange;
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
    setNight: () => undefined,
    setSnowCover: (on) => {
      snowState.amount = on ? 1 : 0;
    },
    stats: () => stat,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      clearCasters();
      shadowGen = null;
      if (observer) scene.onBeforeRenderObservable.remove(observer);
      for (const m of owned) m.dispose(false, false);
      disposeMaterials();
      owned.length = 0;
      chunks.length = 0;
      casters.length = 0;
      reflectChunks.length = 0;
    },
  };
}

// ------------------------------------------------------------------ headless visibility model (budget: checks)
// Pure: the same chunking and visibility rules as buildScenery / update() above, over a placement, with no meshes.

/** One chunk x kind draw group of a placement (what buildScenery makes one group of). */
export interface SceneryGroupInfo {
  kind: SceneryKind;
  /** Chunk centre and radius (m). */
  x: number;
  z: number;
  r: number;
  instances: number;
}

/** Buckets a placement into chunk x kind groups (tree kinds in TREE_CHUNK cells, the rest in CHUNK cells). */
export function sceneryGroups(
  placed: ReadonlyMap<SceneryKind, readonly { x: number; z: number }[]>,
): SceneryGroupInfo[] {
  const groups = new Map<string, SceneryGroupInfo>();
  for (const [kind, list] of placed) {
    const size = TREE_KINDS.has(kind) ? TREE_CHUNK : CHUNK;
    for (const inst of list) {
      const cx = Math.floor(inst.x / size);
      const cz = Math.floor(inst.z / size);
      const id = `${kind}:${size}:${cx},${cz}`;
      let g = groups.get(id);
      if (!g) {
        g = { kind, x: (cx + 0.5) * size, z: (cz + 0.5) * size, r: size * 0.71, instances: 0 };
        groups.set(id, g);
      }
      g.instances++;
    }
  }
  return [...groups.values()];
}

/** What one camera position sees: instances and draw groups drawn, and shadow casters registered. */
export interface SceneryView {
  instances: number;
  groups: number;
  casterInstances: number;
  casterGroups: number;
}

/** The distance rules of update(): visible (near or far impostor) by kind distance x drawDistance, casters when drawn
 *  near and within the shadow caster range. Frustum culling is not modelled (every direction counts). */
export function scenerySample(
  groups: readonly SceneryGroupInfo[],
  camX: number,
  camZ: number,
  graphics: Pick<GraphicsConfig, "drawDistance" | "grassDensity" | "shadows">,
  lodFarM = LOD_FAR,
): SceneryView {
  const dd = graphics.drawDistance;
  const grassVisible = GRASS_VISIBLE * dd * Math.min(1.15, 0.7 + 0.3 * graphics.grassDensity);
  const lodFar = lodFarM * dd;
  const shadowRange = graphics.shadows === "off" ? 0 : SHADOW_SETTINGS[graphics.shadows].casterRange;
  const v: SceneryView = { instances: 0, groups: 0, casterInstances: 0, casterGroups: 0 };
  for (const g of groups) {
    const d = Math.hypot(g.x - camX, g.z - camZ);
    const visibleDist = LOW_PLANTS.has(g.kind) ? grassVisible : KIND_RULES[g.kind].visible * dd;
    if (!(d - g.r < visibleDist)) continue;
    v.instances += g.instances;
    v.groups++;
    const hasFar = TREE_KINDS.has(g.kind);
    const useFar = hasFar && (g.r > CHUNK_RADIUS ? d - g.r > lodFar - FAR_BIAS : d > lodFar);
    if (graphics.shadows !== "off" && KIND_RULES[g.kind].shadow && !useFar && d - g.r < shadowRange) {
      v.casterInstances += g.instances;
      v.casterGroups++;
    }
  }
  return v;
}

export type { SceneryMaterials };
