// CityRender: draws a city map's CityLayout (src/track/City.ts): buildings, blockades, side-street stubs, street
// props, park ground and canal quay walls. Browser only (never built headless). Everything is organised in 100 m
// chunks and each part is a few draw calls per chunk:
//  - buildings: ONE merged mesh per chunk per facade material (brick: old town / warehouses, plaster: towers /
//    mid-rise). No UVs and no vertex colours: CityFacadePlugin derives the look from the world position, the face
//    normal and a per-building id texture (see that file), so the material stays under WebGPU's 16 varyings.
//  - props and blockades: thin instances of small templates (streetlight pole + lens, traffic light, bollard, bench,
//    tree grate, jersey barrier, fence panel, railing, box trucks, trees), vertex-coloured, one PBR material.
//  - stubs / park ground / quay walls: merged flat meshes per chunk (road, grassland terrain and variation shading
//    through TrackShadingPlugin, world space, no UVs).
//  - shadows: only chunks within the quality's caster range are registered (the same pattern as Scenery); every mesh
//    is frustum culled by its own bounds and switched off beyond its visible distance (x graphics.drawDistance).
//  - night (WP6b): setNight(level) drives the facade's lit-window emissive and the lamp lenses; day = 0. On a night map
//    (map.theme.night) the build also bakes the street-lamp light map (src/track/lampLightMap.ts) into the scene's
//    NightLightHub, which the track materials and the facades sample, and adds: lamp lens emissive per district colour
//    (sodium / LED) with a soft additive halo round each head (fades out with distance), lit traffic-signal lenses, neon
//    signs near intersections and blinking red aviation lights on masts over buildings >= 45 m. Setting up nothing of
//    this on day maps.
import { Constants } from "@babylonjs/core/Engines/constants";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import type { Scene } from "@babylonjs/core/scene";
import { ANISOTROPY, SHADOW_SETTINGS } from "../app/GraphicsConfig";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { AssetLibrary } from "../assets/AssetLibrary";
import { makePause } from "../core/slicing";
import { cloneForInstancing } from "./cloneMesh";
import { cameraJumped, CASTER_OPS_PER_FRAME, JUMP_LIMIT, sliceRange } from "./roundRobin";
import type { BuildPacing } from "../core/slicing";
import type { MapDefinition } from "../maps/types";
import type { CityBlockade, CityLayout, CityProp } from "../track/City";
import { cityLampLightMap, lampSources, LED_LAMP_COLOR } from "../track/lampLightMap";
import type { TrackLayout } from "../track/TrackLayout";
import { CityFacadePlugin } from "./CityFacadePlugin";
import { buildContainerYard } from "./ContainerYard";
import { buildLandmarks } from "./Landmarks";
import type { LandmarkRender } from "./Landmarks";
import {
  aviationLightTemplate,
  aviationMastTemplate,
  bollardTemplate,
  benchTemplate,
  carriageTemplate,
  hotdogCartTemplate,
  busTemplate,
  blackCabTemplate,
  phoneBoxTemplate,
  pillarBoxTemplate,
  dolphinLampTemplate,
  belishaTemplate,
  hydrantTemplate,
  steamStackTemplate,
  streetSignTemplate,
  subwayGlobeTemplate,
  taxiTemplate,
  buildBuilding,
  buildingIdRaster,
  facadeOf,
  fenceTemplate,
  fountainGeometry,
  jerseyTemplate,
  lampGlowTemplate,
  lampLensTemplate,
  NEON_COLORS,
  NEON_SHAPES,
  neonSign,
  lampTemplate,
  railingTemplate,
  Soup,
  trafficLensTemplate,
  trafficLightTemplate,
  treeGrateTemplate,
  truckTemplate,
  TRUCK_LENGTH,
  TRUCK_VARIANTS,
  writeInstance,
  yawOf,
} from "./CityGeometry";
import { FoliageWindPlugin, FoliageWindState } from "./FoliageWindPlugin";
import { nightLightHub } from "./NightLightMap";
import { buildBirch, buildBroadleaf } from "./TreeGeometry";
import { createSceneryMaterials } from "./SceneryMaterials";
import type { SceneryMaterials } from "./SceneryMaterials";
import { TrackShadingPlugin } from "./TrackShadingPlugin";
import type { TerrainLayerTextures } from "./TrackShadingPlugin";
import type { ReflectChunk } from "./Scenery";
import { devLog } from "../app/devLog";

const CHUNK = 100;
const UPDATE_EVERY = 8; // frames
const TEX = "/assets/textures/";
const setUrls = (name: string): { d: string; n: string; a: string } => ({
  d: `${TEX}${name}/${name}_diff_1k.jpg`,
  n: `${TEX}${name}/${name}_nor_gl_1k.jpg`,
  a: `${TEX}${name}/${name}_arm_1k.jpg`,
});
const BRICK = "red_brick_03";
const PLASTER = "grey_plaster_02";
const ASPHALT = "asphalt_02";
const GRASS = "aerial_grass_rock";

/** Visible distance (m at drawDistance 1) per part. */
const VISIBLE = {
  buildings: 800,
  lamp: 240,
  trafficLight: 220,
  small: 100,
  trees: 320,
  blockade: 230,
  truck: 260,
  stubs: 450,
  park: 700,
  quay: 450,
  /** Night extras: the lamp glow halos fade out between `glowFade` and `glow`; neon and aviation lights carry far (bloom). */
  glow: 190,
  neon: 340,
  aviation: 900,
} as const;
const GLOW_FADE_FROM = 90;

export interface CityRender {
  /** Every mesh that may cast a shadow when near (the warm-up compiles their shadow variants). */
  readonly casters: readonly Mesh[];
  /** Registers/unregisters nearby buildings and trees as shadow casters as the camera moves. */
  setShadowGenerator(sg: ShadowGenerator | null, casterRange?: number): void;
  /** 0 = day .. 1 = night: lit windows (a seeded share, warm / cool) and the streetlight lenses. */
  setNight(level: number): void;
  /** Building chunks for the car reflection probe (centre xz + their meshes). */
  readonly reflectChunks: readonly ReflectChunk[];
  stats(): { meshes: number; chunks: number; triangles: number };
  dispose(): void;
}

type CityTrack = TrackLayout & { readonly city?: CityLayout | null };

/** One drawable thing (a mesh) with its bounds and visibility rule. */
interface Item {
  mesh: Mesh;
  x: number;
  z: number;
  radius: number;
  visible: number;
  shadow: boolean;
  shadowOn: boolean;
  shadowWant?: boolean;
  shadowQueued?: boolean;
  /** Fade the mesh out between `visible - fade` and `visible` (night glow halos). */
  fade?: number;
  fadeValue?: number;
}

interface Inst {
  x: number;
  y: number;
  z: number;
  yaw: number;
  sx: number;
  sy: number;
  sz: number;
}

/** Coastline quay walls are built along polygon edges within this many metres of the road. */
const COAST_QUAY_REACH = 60;

const chunkId = (x: number, z: number): string => `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;

export async function buildCity(
  scene: Scene,
  track: CityTrack,
  map: MapDefinition,
  graphics: GraphicsConfig,
  assets: AssetLibrary,
  terrainHeight?: (x: number, z: number) => number,
  pacing?: BuildPacing,
): Promise<CityRender> {
  const layout = track.city ?? null;
  const channels = map.terrain.channels ?? [];
  const noop: CityRender = {
    casters: [],
    setShadowGenerator: () => undefined,
    setNight: () => undefined,
    reflectChunks: [],
    stats: () => ({ meshes: 0, chunks: 0, triangles: 0 }),
    dispose: () => undefined,
  };
  if (
    !layout ||
    (layout.buildings.length +
      layout.blockades.length +
      layout.streets.length +
      layout.props.length +
      layout.parks.length +
      layout.fountains.length +
      (layout.containers?.length ?? 0) ===
      0 &&
      channels.length === 0 &&
      !map.terrain.land)
  )
    return noop;

  const ground = terrainHeight ?? ((x: number, z: number): number => track.heightAt(x, z));
  const dd = graphics.drawDistance;
  const low = graphics.textureQuality === "low";
  const aniso = ANISOTROPY[graphics.textureQuality];
  // night map: the shared hub the track materials sample (their plugins attach in dressTrack), baked below
  const nightTheme = map.theme?.night ?? null;
  const hub = nightTheme ? nightLightHub(scene) : null;
  const wetLook = nightTheme !== null && graphics.reflections !== "low";
  const warmLamp = nightTheme?.lampColor ?? [1, 0.62, 0.3];

  // ---------------------------------------------------------------- textures (own instances: disposed with the city)
  const owned: Mesh[] = [];
  const materials: Material[] = [];
  const textures: Texture[] = [];
  let sceneryMats: SceneryMaterials | null = null;
  let disposed = false;
  let observer: Observer<Scene> | null = null;
  /** The hub's token for this build's lamp map (undefined until it installs one). */
  let lampMap: number | undefined;

  // time slicing: a superseded build (SliceCancelled from a pause) frees what it created so far
  const basePause = makePause(pacing);
  const progress = (f: number): void => pacing?.onProgress?.(f);
  const pause = async (): Promise<void> => {
    try {
      await basePause();
    } catch (e) {
      disposed = true;
      for (const m of owned) m.dispose(false, false);
      for (const m of materials) m.dispose(false, false);
      if (sceneryMats) {
        for (const mat of Object.values(sceneryMats) as unknown[]) {
          if (typeof mat === "object" && mat !== null && "dispose" in mat) (mat as Material).dispose(false, true);
        }
      }
      idTexture?.dispose();
      hub?.clear(lampMap);
      for (const t of textures) t.dispose();
      owned.length = 0;
      materials.length = 0;
      textures.length = 0;
      throw e;
    }
  };
  /** Pause every `n`-th call of a loop (each iteration is only microseconds). */
  const every = (n: number): (() => Promise<void>) => {
    let k = 0;
    return () => (++k % n === 0 ? pause() : Promise.resolve());
  };

  /** Instanced-mesh loops: a mesh (own geometry, buffers, bounds) costs far more than a loop step, so pause every few. */
  const meshTick = every(6);

  const wanted = [BRICK, PLASTER, ASPHALT, GRASS].flatMap((n) => Object.values(setUrls(n)));
  const missing = await assets.preload(wanted);
  if (scene.isDisposed) return noop;
  const tex = (url: string, noMips = false): Texture | null => {
    if (missing.has(url)) return null;
    const t = assets.createTexture(scene, url, noMips);
    t.anisotropicFilteringLevel = aniso;
    textures.push(t);
    return t;
  };
  const tripleCache = new Map<string, TerrainLayerTextures | null>();
  const triple = (name: string): TerrainLayerTextures | null => {
    // cached per set: the facade materials and the landmark materials share the brick / plaster textures
    if (tripleCache.has(name)) return tripleCache.get(name)!;
    const u = setUrls(name);
    const d = tex(u.d);
    const n = tex(u.n);
    const a = tex(u.a);
    const t = d && n && a ? { diffuse: d, normal: n, arm: a } : null;
    tripleCache.set(name, t);
    return t;
  };

  const pbr = (name: string, color: [number, number, number], roughness: number, metallic = 0): PBRMaterial => {
    const m = new PBRMaterial(name, scene);
    m.albedoColor = new Color3(...color);
    m.metallic = metallic;
    m.roughness = roughness;
    m.forceIrradianceInFragment = true; // frees one varying (WebGPU limit)
    materials.push(m);
    return m;
  };

  // ---------------------------------------------------------------- facade materials + building id raster
  const stockholm = map.city?.palette === "stockholm";
  const newyork = map.city?.palette === "newyork";
  const london = map.city?.palette === "london";
  await pause();
  const raster = buildingIdRaster(layout.buildings, low ? 1024 : 2048);
  await pause();
  let idTexture: RawTexture | null = null;
  if (raster) {
    idTexture = RawTexture.CreateRGBATexture(
      raster.data,
      raster.width,
      raster.height,
      scene,
      false,
      false,
      Texture.NEAREST_SAMPLINGMODE,
    );
    idTexture.wrapU = Texture.CLAMP_ADDRESSMODE;
    idTexture.wrapV = Texture.CLAMP_ADDRESSMODE;
    idTexture.name = "cityBuildingIds";
  }
  const facadePlugins: CityFacadePlugin[] = [];
  const facadeMat = (
    name: string,
    set: string,
    tile: number,
    opts: { tint: number; palette?: boolean; meanLum?: number; stockholm?: boolean },
    rough: number,
  ): PBRMaterial => {
    const m = pbr(name, [1, 1, 1], rough);
    m.environmentIntensity = 0.9;
    const t = triple(set);
    if (t && idTexture && raster) {
      const plugin = new CityFacadePlugin(m, { tile, ...opts });
      if (hub && nightTheme) plugin.attachNight(hub, nightTheme.windowLitShare);
      plugin.setTextures(t, idTexture, raster);
      facadePlugins.push(plugin);
    } else {
      console.warn(`[CityRender] facade textures "${set}" missing; flat colour used`);
      m.albedoColor = new Color3(0.5, 0.45, 0.4);
    }
    return m;
  };
  const facade = {
    brick: facadeMat("cityBrickMat", BRICK, 3.2, { tint: 0.25, stockholm }, 0.88),
    // grey_plaster_02 is a warm beige (mean linear luminance 0.232): used as greyscale detail under a palette colour
    plaster: facadeMat("cityPlasterMat", PLASTER, 4.2, { tint: 0, palette: true, meanLum: 0.232, stockholm }, 0.8),
  };

  // ---------------------------------------------------------------- the other materials
  const propMat = pbr("cityPropMat", [1, 1, 1], 0.55, 0.2);
  propMat.environmentIntensity = 1;
  const lensMat = pbr("cityLampLensMat", [0.9, 0.9, 0.85], 0.3);
  lensMat.emissiveColor = hub ? new Color3(warmLamp[0], warmLamp[1], warmLamp[2]) : new Color3(1, 0.82, 0.55);
  lensMat.emissiveIntensity = 0.15;
  const lensCoolMat = hub ? pbr("cityLampLensCoolMat", [0.9, 0.9, 0.85], 0.3) : null;
  if (lensCoolMat) {
    lensCoolMat.emissiveColor = new Color3(...LED_LAMP_COLOR);
    lensCoolMat.emissiveIntensity = 0.15;
  }
  const stubTex = layout.streets.length ? triple(ASPHALT) : null;
  const stubMat = pbr("cityStubMat", [1, 1, 1], 0.88);
  stubMat.environmentIntensity = 0.8;
  // rain on a day map (v31 WP5): the side-street stubs share the track's wet look (the hub stays at level 0: no lamp light)
  const rainHub = !hub && map.theme?.weather?.rain ? nightLightHub(scene) : null;
  const night = <P extends TrackShadingPlugin>(p: P, wet = false): P => {
    if (hub) p.attachNight(hub, wet && wetLook);
    else if (rainHub && wet) p.attachNight(rainHub, true);
    return p;
  };
  if (stubTex) night(new TrackShadingPlugin(stubMat, "road"), true).setRoad(stubTex);
  else {
    stubMat.albedoColor = new Color3(0.07, 0.07, 0.075);
    night(new TrackShadingPlugin(stubMat, "variation"));
  }
  const paintMat = pbr("cityStubPaintMat", [0.85, 0.85, 0.8], 0.75);
  paintMat.zOffset = -3;
  if (hub) night(new TrackShadingPlugin(paintMat, "lit"));
  const parkTex = layout.parks.length ? triple(GRASS) : null;
  const parkMat = pbr("cityParkMat", [0.18, 0.28, 0.1], 0.92);
  parkMat.environmentIntensity = 0.9;
  parkMat.zOffset = -2;
  if (parkTex) night(new TrackShadingPlugin(parkMat, "terrain")).setTerrain(2, parkTex, parkTex);
  const quayMat = pbr("cityQuayMat", [0.5, 0.5, 0.48], 0.9);
  night(new TrackShadingPlugin(quayMat, "variation"));

  // ---------------------------------------------------------------- night: bake the lamp light map into the hub
  // 0.5 m per texel (1 m on the low texture preset), at most 2048 (1024 low) texels a side, RGBA8
  if (hub) {
    await pause();
    const t0 = performance.now();
    const lm = cityLampLightMap(map, layout, { texel: low ? 1 : 0.5, maxSize: low ? 1024 : 2048 });
    const t1 = performance.now();
    if (lm) {
      lampMap = hub.setMap(lm, scene);
      devLog(
        `[CityRender] night lamp light map: ${lm.lamps} lamps, ${lm.width}x${lm.height} texels at ${lm.texel} m (${((lm.width * lm.height * 4) / 1048576).toFixed(1)} MB), bake ${(t1 - t0).toFixed(0)} ms (cached after the first build), texture ${(performance.now() - t1).toFixed(0)} ms`,
      );
    }
    hub.level = 1;
  }
  await pause();
  const nightSources = hub ? lampSources(layout, map) : [];
  await pause();

  // ---------------------------------------------------------------- trees (scenery materials, only when needed)
  const treeKinds = layout.props.some((p) => p.kind === "parkTree" || p.kind === "treePit");
  if (treeKinds) {
    try {
      sceneryMats = await createSceneryMaterials(scene, assets, {
        surface: map.terrain.surface,
        textureQuality: graphics.textureQuality,
      });
    } catch (e) {
      console.warn("[CityRender] tree materials unavailable; no trees", e);
    }
  }
  if (disposed || scene.isDisposed) {
    for (const t of textures) t.dispose();
    return noop;
  }

  // ---------------------------------------------------------------- helpers
  const items: Item[] = [];
  const stat = { meshes: 0, chunks: 0, triangles: 0 };
  const chunkSet = new Set<string>();

  const register = (mesh: Mesh, visible: number, shadow: boolean, tris: number): Mesh => {
    mesh.isPickable = false;
    mesh.computeWorldMatrix(true);
    const bb = mesh.getBoundingInfo().boundingBox;
    const c = bb.centerWorld;
    const e = bb.extendSizeWorld;
    items.push({ mesh, x: c.x, z: c.z, radius: Math.hypot(e.x, e.z), visible: visible * dd, shadow, shadowOn: false });
    owned.push(mesh);
    stat.meshes++;
    stat.triangles += tris;
    return mesh;
  };

  const soupMesh = (name: string, s: Soup, material: Material, withColors: boolean): Mesh => {
    const m = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = s.pos;
    vd.normals = s.nor;
    vd.indices = s.idx;
    if (withColors) vd.colors = s.col;
    vd.applyToMesh(m);
    m.material = material;
    return m;
  };

  /** Static merged mesh (frozen). */
  const addMerged = (
    name: string,
    s: Soup,
    material: Material,
    visible: number,
    o: { shadow?: boolean; colors?: boolean; receive?: boolean },
  ): Mesh | null => {
    if (s.triangles === 0) return null;
    const m = soupMesh(name, s, material, o.colors ?? false);
    m.receiveShadows = o.receive ?? true;
    m.freezeWorldMatrix();
    return register(m, visible, o.shadow ?? false, s.triangles);
  };

  /** Thin-instanced copies of `template` (disabled source mesh). */
  const addInstanced = (
    name: string,
    template: Mesh,
    insts: readonly Inst[],
    visible: number,
    shadow: boolean,
  ): Mesh | null => {
    if (insts.length === 0) return null;
    // a plain clone shares the template's Geometry, and thin-instance buffers live on the geometry: without its own
    // every chunk's clone would draw from the last chunk's instance buffer (WebGPU: "Instance range ... larger buffer")
    const m = cloneForInstancing(template, name);
    m.setEnabled(true);
    const arr = new Float32Array(insts.length * 16);
    insts.forEach((i, k) => writeInstance(arr, k * 16, i.x, i.y, i.z, i.yaw, i.sx, i.sy, i.sz));
    m.thinInstanceSetBuffer("matrix", arr, 16, true);
    m.thinInstanceRefreshBoundingInfo(true);
    m.doNotSyncBoundingInfo = true;
    m.alwaysSelectAsActiveMesh = false;
    // instanced meshes do not receive CSM shadows (4 cascades x 2 varyings + the prepass is past WebGPU's 16 limit)
    m.receiveShadows = false;
    m.freezeWorldMatrix();
    return register(m, visible, shadow, (template.getTotalIndices() / 3) * insts.length);
  };

  /** A template mesh, hidden, kept for cloning. */
  const template = (name: string, s: Soup, material: Material): Mesh => {
    const m = soupMesh(name, s, material, true);
    m.setEnabled(false);
    owned.push(m);
    return m;
  };

  const bucket = <T>(): Map<string, T[]> => new Map();
  const push = <T>(map: Map<string, T[]>, id: string, v: T): void => {
    let a = map.get(id);
    if (!a) {
      a = [];
      map.set(id, a);
    }
    a.push(v);
    chunkSet.add(id);
  };

  // ---------------------------------------------------------------- buildings
  const buildingBuckets = new Map<string, { brick: Soup; plaster: Soup }>();
  const buildingTick = every(6);
  let buildingNo = 0;
  for (const b of layout.buildings) {
    await buildingTick();
    if (buildingNo++ % 32 === 0) progress(0.5 * (buildingNo / layout.buildings.length));
    const id = chunkId(b.x, b.z);
    chunkSet.add(id);
    let g = buildingBuckets.get(id);
    if (!g) {
      g = { brick: new Soup(), plaster: new Soup() };
      buildingBuckets.set(id, g);
    }
    buildBuilding(
      facadeOf(b.style, stockholm, b.seed, newyork, london) === "brick" ? g.brick : g.plaster,
      b,
      !low,
      newyork,
    );
  }
  const reflectChunks: ReflectChunk[] = [];
  progress(0.5);
  for (const [id, g] of buildingBuckets) {
    await pause();
    const meshes: Mesh[] = [];
    const a = addMerged(`cityBrick_${id}`, g.brick, facade.brick, VISIBLE.buildings, { shadow: true });
    const b = addMerged(`cityPlaster_${id}`, g.plaster, facade.plaster, VISIBLE.buildings, { shadow: true });
    if (a) meshes.push(a);
    if (b) meshes.push(b);
    if (meshes.length) {
      const first = items.find((i) => i.mesh === meshes[0])!;
      reflectChunks.push({ x: first.x, z: first.z, meshes });
    }
  }

  // ---------------------------------------------------------------- landmarks (CitySpec.landmarks, scenery/Landmarks.ts)
  let landmarks: LandmarkRender | null = null;
  if (layout.landmarks.length > 0) {
    await pause();
    landmarks = await buildLandmarks({
      scene,
      specs: layout.landmarks,
      ground,
      roadHeight: (x, z) => track.heightAt(x, z),
      pause,
      pbr,
      textures: { brick: triple(BRICK), plaster: triple(PLASTER) },
      low,
      register,
    });
    progress(0.55);
  }

  // ---------------------------------------------------------------- container yard (CitySpec.containers, scenery/ContainerYard.ts)
  if (map.city?.containers && (layout.containers?.length ?? 0) > 0) {
    await pause();
    await buildContainerYard({
      scene,
      bays: layout.containers!,
      spec: map.city.containers,
      ground,
      waterLevel: map.terrain.waterLevel,
      pause,
      pbr,
      ownTexture: (t) => textures.push(t),
      register,
      low,
      progress: (f) => progress(0.55 * f),
    });
  }

  const nightMats = {
    glow: [] as StandardMaterial[],
    signals: [] as PBRMaterial[],
    neon: [] as PBRMaterial[],
    aviation: [] as PBRMaterial[],
  };
  const emissivePbr = (name: string, c: readonly number[]): PBRMaterial => {
    const m = pbr(name, [0, 0, 0], 0.6);
    m.emissiveColor = new Color3(c[0]!, c[1]!, c[2]!);
    m.emissiveIntensity = 0;
    return m;
  };
  // ---------------------------------------------------------------- night: neon signs and aviation lights
  // Neon: a few invented emissive signs on route-facing walls of corner lots (within 36 m of a street grid crossing),
  // merged per chunk and colour. Aviation lights: a mast + a blinking red light on every building >= 45 m, three blink
  // phases (three materials, animated in the frame observer), thin-instanced per chunk.
  const aviationBuckets = [bucket<Inst>(), bucket<Inst>(), bucket<Inst>()];
  const hashB = (seed: number, k: number): number => {
    let h = (seed ^ Math.imul(k, 0x9e3779b1)) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  let neonCount = 0;
  if (hub && map.city) {
    const grid = map.city.grid;
    const gc = Math.cos(grid.angle);
    const gs = Math.sin(grid.angle);
    const toGrid = (x: number, z: number): [number, number] => [
      (x - grid.originX) * gc - (z - grid.originZ) * gs,
      (x - grid.originX) * gs + (z - grid.originZ) * gc,
    ];
    const toLine = (a: number): number => {
      const m = ((a % grid.cell) + grid.cell) % grid.cell;
      return Math.min(m, grid.cell - m);
    };
    const GROUND_FLOOR: Record<string, number> = { oldtown: 5.5, midrise: 4.5, towers: 3.8, warehouse: 99 };
    const neonSoups = new Map<string, Soup>();
    const neonTick = every(48);
    for (const b of layout.buildings) {
      await neonTick();
      if (b.height >= 45) {
        push(aviationBuckets[Math.floor(hashB(b.seed, 61) * 3) % 3]!, chunkId(b.x, b.z), {
          x: b.x,
          y: b.y + b.height,
          z: b.z,
          yaw: 0,
          sx: 1,
          sy: 1,
          sz: 1,
        });
      }
      const gf = GROUND_FLOOR[b.style] ?? 99;
      if (gf > 50 || hashB(b.seed, 41) > 0.6) continue;
      const [gu, gv] = toGrid(b.x, b.z);
      if (toLine(gu) > 36 || toLine(gv) > 36) continue;
      const c = Math.cos(b.heading);
      const sn = Math.sin(b.heading);
      // the four faces: +V, -V (facade runs along U, half-length halfWidth), +U, -U (half-length halfDepth)
      const faces: { n: [number, number]; hn: number; hl: number }[] = [
        { n: [sn, c], hn: b.halfDepth, hl: b.halfWidth },
        { n: [-sn, -c], hn: b.halfDepth, hl: b.halfWidth },
        { n: [c, -sn], hn: b.halfWidth, hl: b.halfDepth },
        { n: [-c, sn], hn: b.halfWidth, hl: b.halfDepth },
      ];
      let best = -1;
      let bestD = 9;
      faces.forEach((f, i) => {
        const d = track.distanceToRoad(b.x + f.n[0] * (f.hn + 3), b.z + f.n[1] * (f.hn + 3));
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      if (best < 0) continue;
      const f = faces[best]!;
      const towers = b.style === "towers";
      const shapeI = Math.floor(hashB(b.seed, 43) * (towers ? 4 : 5));
      const shape = NEON_SHAPES[towers && shapeI >= 1 ? shapeI + 1 : shapeI]!;
      const rel = gf + 0.9 + hashB(b.seed, 47) * (towers ? 0.3 : 2.0);
      if (b.height < rel + 5.5) continue;
      const along = f.hl > 6 ? (hashB(b.seed, 53) * 2 - 1) * (f.hl - 3.5) : 0;
      const tx = -f.n[1];
      const tz = f.n[0];
      const sx = b.x + f.n[0] * f.hn + tx * along;
      const sz = b.z + f.n[1] * f.hn + tz * along;
      const ci = Math.floor(hashB(b.seed, 59) * NEON_COLORS.length) % NEON_COLORS.length;
      const key = `${chunkId(sx, sz)}|${ci}`;
      let soup = neonSoups.get(key);
      if (!soup) neonSoups.set(key, (soup = new Soup()));
      neonSign(soup, shape, sx, b.y + rel, sz, f.n, hashB(b.seed, 67));
      neonCount++;
    }
    const neonMats = NEON_COLORS.map((c, i) => {
      const m = emissivePbr(`cityNeon${i}Mat`, c);
      nightMats.neon.push(m);
      return m;
    });
    for (const [key, soup] of neonSoups) {
      await pause();
      const [id, ci] = key.split("|") as [string, string];
      chunkSet.add(id);
      addMerged(`cityNeon_${id}_${ci}`, soup, neonMats[Number(ci)]!, VISIBLE.neon, { receive: false });
    }
    if (aviationBuckets.some((m) => m.size)) {
      const mastT = template("cityAviationMast", aviationMastTemplate(), propMat);
      const lightT = soupMesh("cityAviationLight", aviationLightTemplate(), propMat, true);
      lightT.setEnabled(false);
      owned.push(lightT);
      for (const [ph, per] of aviationBuckets.entries()) {
        const mat = emissivePbr(`cityAviation${ph}Mat`, [1, 0.04, 0.02]);
        // the blink scales emissiveColor IN PLACE (see the frame observer): the emissiveIntensity / emissiveColor setters
        // flag the material's textures dirty and its effect is re-prepared; a uniform written through the object is not.
        mat.emissiveIntensity = 1;
        mat.emissiveColor.set(0, 0, 0);
        nightMats.aviation.push(mat);
        for (const [id, insts] of per) {
          await meshTick();
          addInstanced(`city_aviationMast${ph}_${id}`, mastT, insts, VISIBLE.aviation, false);
          const m = addInstanced(`city_aviationLight${ph}_${id}`, lightT, insts, VISIBLE.aviation, false);
          if (m) m.material = mat;
        }
      }
    }
  }

  // ---------------------------------------------------------------- props
  const propBuckets = new Map<CityProp["kind"], Map<string, Inst[]>>();
  const lensBuckets = new Map<string, Inst[]>();
  const lensCoolBuckets = new Map<string, Inst[]>();
  const glowBuckets = new Map<string, Inst[]>();
  const glowCoolBuckets = new Map<string, Inst[]>();
  const signalBuckets = [new Map<string, Inst[]>(), new Map<string, Inst[]>(), new Map<string, Inst[]>()];
  let lampIndex = 0;
  const treeBuckets = [bucket<Inst>(), bucket<Inst>(), bucket<Inst>()];
  const hash01 = (seed: number, k: number): number => {
    let h = (seed ^ Math.imul(k, 0x9e3779b1)) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  progress(0.6);
  const propTick = every(96);
  for (const p of layout.props) {
    await propTick();
    const id = chunkId(p.x, p.z);
    if (p.kind === "parkTree" || p.kind === "treePit") {
      if (!sceneryMats) continue;
      const v = Math.floor(hash01(p.seed, 1) * 3) % 3;
      const r = hash01(p.seed, 2);
      const s = p.kind === "treePit" ? 0.55 + 0.25 * r : 0.85 + 0.5 * r;
      push(treeBuckets[v]!, id, {
        x: p.x,
        y: p.y - 0.03,
        z: p.z,
        yaw: hash01(p.seed, 3) * Math.PI * 2,
        sx: s,
        sy: s,
        sz: s,
      });
      if (p.kind === "treePit") {
        let m = propBuckets.get("treePit");
        if (!m) propBuckets.set("treePit", (m = new Map<string, Inst[]>()));
        push(m, id, { x: p.x, y: p.y, z: p.z, yaw: p.heading, sx: 1, sy: 1, sz: 1 });
      }
      continue;
    }
    let m = propBuckets.get(p.kind);
    if (!m) propBuckets.set(p.kind, (m = new Map<string, Inst[]>()));
    push(m, id, { x: p.x, y: p.y, z: p.z, yaw: p.heading, sx: 1, sy: 1, sz: 1 });
    if (p.kind === "lamp") {
      const inst = { x: p.x, y: p.y, z: p.z, yaw: p.heading, sx: 1, sy: 1, sz: 1 };
      const cool = hub !== null && nightSources[lampIndex++]?.color === LED_LAMP_COLOR;
      push(cool ? lensCoolBuckets : lensBuckets, id, inst);
      if (hub) push(cool ? glowCoolBuckets : glowBuckets, id, inst);
    } else if (p.kind === "trafficLight" && hub) {
      // static lit signal colour per light, seeded: 45% red, 40% green, 15% amber
      const r = hash01(p.seed, 7);
      push(signalBuckets[r < 0.45 ? 0 : r < 0.85 ? 2 : 1]!, id, {
        x: p.x,
        y: p.y,
        z: p.z,
        yaw: p.heading,
        sx: 1,
        sy: 1,
        sz: 1,
      });
    }
  }
  const propTemplates: Record<string, { soup: () => Soup; visible: number }> = {
    lamp: { soup: lampTemplate, visible: VISIBLE.lamp },
    trafficLight: { soup: trafficLightTemplate, visible: VISIBLE.trafficLight },
    bollard: { soup: bollardTemplate, visible: VISIBLE.small },
    bench: { soup: benchTemplate, visible: VISIBLE.small },
    treePit: { soup: treeGrateTemplate, visible: VISIBLE.small },
    taxi: { soup: taxiTemplate, visible: VISIBLE.small },
    steamStack: { soup: steamStackTemplate, visible: VISIBLE.small },
    subwayGlobe: { soup: subwayGlobeTemplate, visible: VISIBLE.small },
    streetSign: { soup: streetSignTemplate, visible: VISIBLE.small },
    hydrant: { soup: hydrantTemplate, visible: VISIBLE.small },
    hotdogCart: { soup: hotdogCartTemplate, visible: VISIBLE.small },
    carriage: { soup: carriageTemplate, visible: VISIBLE.small },
    bus: { soup: busTemplate, visible: VISIBLE.small },
    blackCab: { soup: blackCabTemplate, visible: VISIBLE.small },
    phoneBox: { soup: phoneBoxTemplate, visible: VISIBLE.small },
    pillarBox: { soup: pillarBoxTemplate, visible: VISIBLE.small },
    dolphinLamp: { soup: dolphinLampTemplate, visible: VISIBLE.small },
    belisha: { soup: belishaTemplate, visible: VISIBLE.small },
  };
  progress(0.7);
  for (const [kind, per] of propBuckets) {
    const def = propTemplates[kind];
    if (!def) continue;
    await pause();
    const t = template(`cityProp_${kind}`, def.soup(), propMat);
    const instTick = every(24);
    for (const [id, insts] of per) {
      await instTick();
      addInstanced(`city_${kind}_${id}`, t, insts, def.visible, false);
    }
  }
  if (lensBuckets.size) {
    await pause();
    const t = template("cityLampLens", lampLensTemplate(), lensMat);
    for (const [id, insts] of lensBuckets) {
      await meshTick();
      addInstanced(`city_lampLens_${id}`, t, insts, VISIBLE.lamp, false);
    }
  }
  // ---- night extras: cool LED lenses, glow halos, lit signal lenses (all empty on day maps)
  if (lensCoolMat && lensCoolBuckets.size) {
    const t = template("cityLampLensCool", lampLensTemplate(), lensCoolMat);
    for (const [id, insts] of lensCoolBuckets) {
      await meshTick();
      addInstanced(`city_lampLensCool_${id}`, t, insts, VISIBLE.lamp, false);
    }
  }
  if (hub) {
    // soft additive halo round every lamp head: vertex alpha fades out radially, the whole chunk fades with distance
    const glowTemplate = soupMesh("cityLampGlow", lampGlowTemplate(), propMat, true);
    glowTemplate.hasVertexAlpha = true;
    glowTemplate.setEnabled(false);
    owned.push(glowTemplate);
    const glowOf = (name: string, c: readonly number[]): StandardMaterial => {
      const m = new StandardMaterial(name, scene);
      m.disableLighting = true;
      m.diffuseColor = Color3.Black();
      m.specularColor = Color3.Black();
      m.emissiveColor = new Color3(c[0]!, c[1]!, c[2]!);
      m.alphaMode = Constants.ALPHA_ADD;
      m.backFaceCulling = false;
      m.disableDepthWrite = true;
      m.fogEnabled = false;
      m.alpha = 0;
      materials.push(m);
      nightMats.glow.push(m);
      return m;
    };
    const glows: [Map<string, Inst[]>, StandardMaterial][] = [
      [glowBuckets, glowOf("cityLampGlowWarm", warmLamp)],
      [glowCoolBuckets, glowOf("cityLampGlowCool", LED_LAMP_COLOR)],
    ];
    for (const [buckets, mat] of glows) {
      if (!buckets.size) continue;
      await pause();
      const t = glowTemplate.clone(`cityLampGlow_${mat.name}`);
      t.material = mat;
      t.hasVertexAlpha = true;
      t.setEnabled(false);
      owned.push(t);
      for (const [id, insts] of buckets) {
        await meshTick();
        const m = addInstanced(`city_lampGlow_${mat.name}_${id}`, t, insts, VISIBLE.glow, false);
        if (m) {
          m.hasVertexAlpha = true;
          m.material = mat;
          const it = items[items.length - 1]!;
          it.fade = (VISIBLE.glow - GLOW_FADE_FROM) * dd;
        }
      }
    }
    // traffic signal lenses: one lit colour per light
    const signalDefs: [number, readonly number[], string][] = [
      [0, [1, 0.07, 0.03], "Red"],
      [1, [1, 0.5, 0.04], "Amber"],
      [2, [0.08, 1, 0.28], "Green"],
    ];
    for (const [which, col, label] of signalDefs) {
      const per = signalBuckets[which]!;
      if (!per.size) continue;
      await pause();
      const mat = emissivePbr(`citySignal${label}Mat`, col);
      nightMats.signals.push(mat);
      const t = template(`citySignal${label}`, trafficLensTemplate(which as 0 | 1 | 2), mat);
      for (const [id, insts] of per) {
        await meshTick();
        addInstanced(`city_signal${label}_${id}`, t, insts, VISIBLE.trafficLight, false);
      }
    }
  }

  // trees: three variants (two broadleaf, one birch), wind + colour jitter from FoliageWindPlugin
  const windState = new FoliageWindState();
  await pause();
  if (sceneryMats && treeBuckets.some((b) => b.size)) {
    const sm = sceneryMats;
    const treeSrc: [Mesh, Material][] = [
      [buildBroadleaf(11).data.toMesh("cityTree0", scene), sm.broadleaf],
      [buildBroadleaf(12).data.toMesh("cityTree1", scene), sm.broadleaf],
      [buildBirch(21).data.toMesh("cityTree2", scene), sm.birch],
    ];
    for (const m of [sm.broadleaf, sm.birch]) {
      m.forceIrradianceInFragment = true;
      m.twoSidedLighting = false;
    }
    try {
      new FoliageWindPlugin(sm.broadleaf, windState, { wind: { strength: 0.0011, speed: 1.1 }, jitter: 0.35 });
      new FoliageWindPlugin(sm.birch, windState, { wind: { strength: 0.0013, speed: 1.2 }, jitter: 0.25 });
    } catch (e) {
      console.warn("[CityRender] foliage plugin unavailable:", e);
    }
    for (const [v, [m, mat]] of treeSrc.entries()) {
      m.material = mat;
      m.setEnabled(false);
      owned.push(m);
      for (const [id, insts] of treeBuckets[v]!) {
        await meshTick();
        addInstanced(`city_tree${v}_${id}`, m, insts, VISIBLE.trees, true);
      }
    }
  }

  // ---------------------------------------------------------------- blockades
  progress(0.8);
  await pause();
  const runTemplates = {
    jersey: template("cityJersey", jerseyTemplate(2, false), propMat),
    jerseyStriped: template("cityJerseyStriped", jerseyTemplate(2, true), propMat),
    fence: template("cityFence", fenceTemplate(2.5), propMat),
    railing: template("cityRailing", railingTemplate(2), propMat),
  };
  const truckTemplates = Array.from({ length: TRUCK_VARIANTS }, (_, v) =>
    template(`cityTruck${v}`, truckTemplate(v), propMat),
  );
  const runBuckets = new Map<string, Map<string, Inst[]>>();
  const truckBuckets = Array.from({ length: TRUCK_VARIANTS }, () => bucket<Inst>());
  const runPush = (part: string, x: number, z: number, yaw: number, sz: number): void => {
    let m = runBuckets.get(part);
    if (!m) runBuckets.set(part, (m = new Map<string, Inst[]>()));
    push(m, chunkId(x, z), { x, y: ground(x, z) - 0.02, z, yaw, sx: 1, sy: 1, sz });
  };
  /** Pieces of `piece` metres from (x0, z0) to (x1, z1). */
  const along = (x0: number, z0: number, x1: number, z1: number, piece: number, part: (i: number) => string): void => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.3) return;
    const n = Math.max(1, Math.round(len / piece));
    const yaw = yawOf(x1 - x0, z1 - z0);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      runPush(part(i), x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, yaw, len / n / piece);
    }
  };
  const blockade = (b: CityBlockade): void => {
    const striped = (b.seed & 1) === 1;
    const jersey = (): string => (striped ? "jerseyStriped" : "jersey");
    switch (b.kind) {
      case "jersey":
        along(b.x0, b.z0, b.x1, b.z1, 2, jersey);
        break;
      case "fence":
        along(b.x0, b.z0, b.x1, b.z1, 2.5, () => "fence");
        break;
      case "railing":
        along(b.x0, b.z0, b.x1, b.z1, 2, () => "railing");
        break;
      case "truck": {
        const len = Math.hypot(b.x1 - b.x0, b.z1 - b.z0);
        const mx = (b.x0 + b.x1) / 2;
        const mz = (b.z0 + b.z1) / 2;
        const ux = (b.x1 - b.x0) / (len || 1);
        const uz = (b.z1 - b.z0) / (len || 1);
        const flip = (b.seed & 2) === 2 ? Math.PI : 0;
        push(truckBuckets[b.seed % TRUCK_VARIANTS]!, chunkId(mx, mz), {
          x: mx,
          y: ground(mx, mz) - 0.02,
          z: mz,
          yaw: yawOf(ux, uz) + flip,
          sx: 1,
          sy: 1,
          sz: 1,
        });
        // jersey barriers close the rest of the street on both sides of the truck
        const rest = (len - TRUCK_LENGTH) / 2;
        if (rest > 0.8) {
          const a = TRUCK_LENGTH / 2;
          along(mx - ux * a, mz - uz * a, b.x0, b.z0, 2, () => "jersey");
          along(mx + ux * a, mz + uz * a, b.x1, b.z1, 2, () => "jersey");
        }
        break;
      }
    }
  };
  const blockTick = every(24);
  for (const b of layout.blockades) {
    await blockTick();
    blockade(b);
  }
  for (const [part, per] of runBuckets) {
    await pause();
    const t = runTemplates[part as keyof typeof runTemplates];
    for (const [id, insts] of per) {
      await meshTick();
      addInstanced(`city_${part}_${id}`, t, insts, VISIBLE.blockade, false);
    }
  }
  for (const [v, per] of truckBuckets.entries()) {
    for (const [id, insts] of per) {
      await meshTick();
      addInstanced(`city_truck${v}_${id}`, truckTemplates[v]!, insts, VISIBLE.truck, false);
    }
  }

  // ---------------------------------------------------------------- side-street stubs (asphalt + centre dashes)
  const stubSoups = new Map<string, { asphalt: Soup; paint: Soup }>();
  const UP: [number, number, number] = [0, 1, 0];
  progress(0.9);
  const streetTick = every(12);
  for (const st of layout.streets) {
    await streetTick();
    const id = chunkId(st.x, st.z);
    chunkSet.add(id);
    let g = stubSoups.get(id);
    if (!g) stubSoups.set(id, (g = { asphalt: new Soup(), paint: new Soup() }));
    const c = Math.cos(st.heading);
    const s = Math.sin(st.heading);
    const rows = Math.max(1, Math.ceil((st.halfLength * 2) / 8));
    const pt = (u: number, v: number, lift: number): [number, number, number] => {
      const x = st.x + c * u + s * v;
      const z = st.z - s * u + c * v;
      return [x, ground(x, z) + lift, z];
    };
    for (let r = 0; r < rows; r++) {
      const v0 = -st.halfLength + (st.halfLength * 2 * r) / rows;
      const v1 = -st.halfLength + (st.halfLength * 2 * (r + 1)) / rows;
      g.asphalt.quad(
        pt(-st.halfWidth, v0, 0.04),
        pt(-st.halfWidth, v1, 0.04),
        pt(st.halfWidth, v1, 0.04),
        pt(st.halfWidth, v0, 0.04),
        UP,
      );
    }
    // dashed centre line: 3 m dashes every 8 m, kept 3 m clear of both ends
    for (let v = -st.halfLength + 3; v + 3 <= st.halfLength - 3; v += 8) {
      g.paint.quad(pt(-0.08, v, 0.05), pt(-0.08, v + 3, 0.05), pt(0.08, v + 3, 0.05), pt(0.08, v, 0.05), UP);
    }
  }
  for (const [id, g] of stubSoups) {
    await pause();
    addMerged(`cityStub_${id}`, g.asphalt, stubMat, VISIBLE.stubs, {});
    addMerged(`cityStubPaint_${id}`, g.paint, paintMat, VISIBLE.stubs / 2, {});
  }

  // ---------------------------------------------------------------- parks: grass over the paved ground
  layout.parks.forEach((r, i) => {
    const [minX, minZ, maxX, maxZ] = r;
    const nx = Math.max(1, Math.ceil((maxX - minX) / 10));
    const nz = Math.max(1, Math.ceil((maxZ - minZ) / 10));
    const s = new Soup();
    const at = (ix: number, iz: number): [number, number, number] => {
      const x = minX + ((maxX - minX) * ix) / nx;
      const z = minZ + ((maxZ - minZ) * iz) / nz;
      return [x, ground(x, z) + 0.07, z];
    };
    for (let iz = 0; iz < nz; iz++)
      for (let ix = 0; ix < nx; ix++) s.quad(at(ix, iz), at(ix, iz + 1), at(ix + 1, iz + 1), at(ix + 1, iz), UP);
    addMerged(`cityPark_${i}`, s, parkMat, VISIBLE.park, {});
  });

  // ---------------------------------------------------------------- canal quay walls
  const quay = new Map<string, Soup>();
  const waterLevel = map.terrain.waterLevel;
  const cell = map.terrain.size / (map.terrain.resolution - 1);
  for (const ch of channels) {
    await pause();
    // the terrain bank is about one cell wide outside the half-width: the wall stands at the middle of it
    const off = ch.halfWidth + cell * 0.55;
    const pts = ch.points;
    for (let k = 0; k + 1 < pts.length; k++) {
      if (k % 4 === 3) await pause();
      const a = pts[k]!;
      const b = pts[k + 1]!;
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.1) continue;
      const nx = -dz / len;
      const nz = dx / len;
      const pieces = Math.max(1, Math.ceil(len / 8));
      for (let p = 0; p < pieces; p++) {
        const t0 = p / pieces;
        const t1 = (p + 1) / pieces;
        for (const side of [-1, 1]) {
          const x0 = a[0] + dx * t0 + nx * off * side;
          const z0 = a[1] + dz * t0 + nz * off * side;
          const x1 = a[0] + dx * t1 + nx * off * side;
          const z1 = a[1] + dz * t1 + nz * off * side;
          // wall top: the ground a little beyond the bank
          const g0 = ground(x0 + nx * cell * 0.8 * side, z0 + nz * cell * 0.8 * side);
          const g1 = ground(x1 + nx * cell * 0.8 * side, z1 + nz * cell * 0.8 * side);
          const floor0 = Math.min(g0 - ch.depth - 0.3, (waterLevel ?? g0) - 1.2);
          const floor1 = Math.min(g1 - ch.depth - 0.3, (waterLevel ?? g1) - 1.2);
          const facing: [number, number, number] = [-nx * side, 0, -nz * side];
          const out: [number, number, number] = [nx * side, 0, nz * side];
          const id = chunkId((x0 + x1) / 2, (z0 + z1) / 2);
          chunkSet.add(id);
          let s = quay.get(id);
          if (!s) quay.set(id, (s = new Soup()));
          s.quad([x0, g0 + 0.02, z0], [x1, g1 + 0.02, z1], [x1, floor1, z1], [x0, floor0, z0], facing, [1, 1, 1]);
          // coping: a slab over the wall top reaching to the real ground, and its front lip
          const reach = cell * 0.45 + 0.4;
          const cx0 = x0 + out[0] * reach;
          const cz0 = z0 + out[2] * reach;
          const cx1 = x1 + out[0] * reach;
          const cz1 = z1 + out[2] * reach;
          const lf = 0.05;
          s.quad(
            [x0 - out[0] * lf, g0 + 0.16, z0 - out[2] * lf],
            [x1 - out[0] * lf, g1 + 0.16, z1 - out[2] * lf],
            [cx1, g1 + 0.16, cz1],
            [cx0, g0 + 0.16, cz0],
            UP,
            [1.1, 1.1, 1.05],
          );
          s.quad(
            [x0 - out[0] * lf, g0 + 0.02, z0 - out[2] * lf],
            [x1 - out[0] * lf, g1 + 0.02, z1 - out[2] * lf],
            [x1 - out[0] * lf, g1 + 0.16, z1 - out[2] * lf],
            [x0 - out[0] * lf, g0 + 0.16, z0 - out[2] * lf],
            facing,
            [1.1, 1.1, 1.05],
          );
        }
      }
    }
  }
  // coastline quay walls (TerrainSpec.land): along the land polygon edges that lie within COAST_QUAY_REACH of the road
  // (further out the steep terrain edge is all that shows); the wall stands on the polygon edge, facing the water
  const land = map.terrain.land;
  if (land && waterLevel !== undefined) {
    const floorY = waterLevel - Math.min(land.bedDepth, 4);
    let edges = 0;
    for (const poly of land.polygons) {
      await pause();
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        if (++edges % 64 === 0) await pause();
        const [ax, az] = poly[j]!;
        const [bx, bz] = poly[i]!;
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.1) continue;
        const mx = (ax + bx) / 2;
        const mz = (az + bz) / 2;
        if (track.distanceToRoad(mx, mz) > COAST_QUAY_REACH + len / 2) continue;
        // the land side: the ground above the water level (the terrain edge is within 1 m of the polygon edge)
        const nx = -(bz - az) / len;
        const nz = (bx - ax) / len;
        const probe = 2;
        const side = ground(mx + nx * probe, mz + nz * probe) >= ground(mx - nx * probe, mz - nz * probe) ? 1 : -1;
        const out: [number, number, number] = [nx * side, 0, nz * side]; // toward the land
        const facing: [number, number, number] = [-out[0], 0, -out[2]]; // toward the water
        const pieces = Math.max(1, Math.ceil(len / 8));
        for (let pc = 0; pc < pieces; pc++) {
          const t0 = pc / pieces;
          const t1 = (pc + 1) / pieces;
          const x0 = ax + (bx - ax) * t0;
          const z0 = az + (bz - az) * t0;
          const x1 = ax + (bx - ax) * t1;
          const z1 = az + (bz - az) * t1;
          const g0 = ground(x0 + out[0] * 1.5, z0 + out[2] * 1.5);
          const g1 = ground(x1 + out[0] * 1.5, z1 + out[2] * 1.5);
          if (g0 < waterLevel && g1 < waterLevel) continue; // no land behind it (a sliver polygon)
          // no water in front of it: the terrain keeps a quayside sidewalk of land along every road edge (QUAY_SETBACK),
          // so where the raw coastline runs under or along the road the wall stood on the asphalt as a white zigzag
          const w0 = ground(x0 - out[0] * 1.5, z0 - out[2] * 1.5);
          const w1 = ground(x1 - out[0] * 1.5, z1 - out[2] * 1.5);
          if (w0 >= waterLevel && w1 >= waterLevel) continue;
          if (track.distanceToRoad((x0 + x1) / 2, (z0 + z1) / 2) < 0.5) continue;
          const id = chunkId((x0 + x1) / 2, (z0 + z1) / 2);
          chunkSet.add(id);
          let q = quay.get(id);
          if (!q) quay.set(id, (q = new Soup()));
          q.quad([x0, g0 + 0.02, z0], [x1, g1 + 0.02, z1], [x1, floorY, z1], [x0, floorY, z0], facing, [1, 1, 1]);
          // coping slab over the wall top and its front lip, like the canal quays
          const lf = 0.05;
          const reach = 0.9;
          q.quad(
            [x0 - out[0] * lf, g0 + 0.16, z0 - out[2] * lf],
            [x1 - out[0] * lf, g1 + 0.16, z1 - out[2] * lf],
            [x1 + out[0] * reach, g1 + 0.16, z1 + out[2] * reach],
            [x0 + out[0] * reach, g0 + 0.16, z0 + out[2] * reach],
            UP,
            [1.1, 1.1, 1.05],
          );
          q.quad(
            [x0 - out[0] * lf, g0 + 0.02, z0 - out[2] * lf],
            [x1 - out[0] * lf, g1 + 0.02, z1 - out[2] * lf],
            [x1 - out[0] * lf, g1 + 0.16, z1 - out[2] * lf],
            [x0 - out[0] * lf, g0 + 0.16, z0 - out[2] * lf],
            facing,
            [1.1, 1.1, 1.05],
          );
        }
      }
    }
  }
  for (const [id, s] of quay) {
    await pause();
    addMerged(`cityQuay_${id}`, s, quayMat, VISIBLE.quay, { colors: true });
  }

  // ---------------------------------------------------------------- fountains: stone basin and two-tier centre
  if (layout.fountains.length > 0) {
    // the water: a plain, slightly emissive blue-grey StandardMaterial (not the Water shader)
    const fountainWater = new StandardMaterial("cityFountainWaterMat", scene);
    fountainWater.diffuseColor = new Color3(0.2, 0.29, 0.33);
    fountainWater.specularColor = new Color3(0.7, 0.72, 0.75);
    fountainWater.specularPower = 96;
    fountainWater.emissiveColor = new Color3(0.04, 0.07, 0.09);
    materials.push(fountainWater);
    layout.fountains.forEach((f, i) => {
      chunkSet.add(chunkId(f.x, f.z));
      const g = fountainGeometry(f);
      addMerged(`cityFountain_${i}`, g.stone, quayMat, VISIBLE.quay, { colors: true, shadow: true });
      addMerged(`cityFountainWater_${i}`, g.water, fountainWater, VISIBLE.quay, {});
    });
  }
  stat.chunks = chunkSet.size;

  // ---------------------------------------------------------------- per-frame visibility and shadow casters
  let shadowGen: ShadowGenerator | null = null;
  let shadowRange = graphics.shadows === "off" ? 0 : SHADOW_SETTINGS[graphics.shadows].casterRange;
  const camPos = new Vector3();
  // casters go through a queue with a per-frame limit; visibility is a round-robin slice per frame (docs/PLAN-v9-performance.md WP2.4)
  const casterQueue: Item[] = [];
  let casterHead = 0;
  const applyCaster = (it: Item, on: boolean): void => {
    if (!shadowGen || it.shadowOn === on || !it.shadow) return;
    it.shadowOn = on;
    if (on) shadowGen.addShadowCaster(it.mesh, false);
    else shadowGen.removeShadowCaster(it.mesh, false);
  };
  const wantCaster = (it: Item, on: boolean): void => {
    if (!shadowGen || !it.shadow) return;
    it.shadowWant = on;
    if (it.shadowOn !== on && !it.shadowQueued) {
      it.shadowQueued = true;
      casterQueue.push(it);
    }
  };
  const drainCasters = (): void => {
    let ops = 0;
    while (casterHead < casterQueue.length && ops < CASTER_OPS_PER_FRAME) {
      const it = casterQueue[casterHead++]!;
      it.shadowQueued = false;
      if ((it.shadowWant ?? false) !== it.shadowOn) {
        applyCaster(it, it.shadowWant ?? false);
        ops++;
      }
    }
    if (casterHead >= casterQueue.length) {
      casterQueue.length = 0;
      casterHead = 0;
    }
  };
  const clearCasters = (): void => {
    for (const it of casterQueue) it.shadowQueued = false;
    casterQueue.length = 0;
    casterHead = 0;
    for (const it of items) {
      applyCaster(it, false);
      it.shadowWant = false;
    }
  };
  const updateRange = (start: number, end: number): void => {
    for (let i = start; i < end; i++) {
      const it = items[i]!;
      const d = Math.hypot(it.x - camPos.x, it.z - camPos.z) - it.radius;
      const on = d < it.visible;
      if (it.mesh.isEnabled() !== on) it.mesh.setEnabled(on);
      if (it.fade && on) {
        const v = Math.min(1, Math.max(0, (it.visible - d) / it.fade));
        if (Math.abs(v - (it.fadeValue ?? -1)) > 0.02) {
          it.mesh.visibility = v * v * (3 - 2 * v);
          it.fadeValue = v;
        }
      }
      if (shadowGen && it.shadow) {
        if (on && d < shadowRange) wantCaster(it, true);
        else if (!on || d > shadowRange + 40) wantCaster(it, false);
      }
    }
  };
  const update = (): void => {
    const cam = scene.activeCamera;
    if (!cam) return;
    camPos.copyFrom(cam.globalPosition);
    updateRange(0, items.length);
    drainCasters();
  };
  const aviationK: number[] = [];
  const AVIATION_RGB = [1, 0.04, 0.02] as const;
  let frame = 0;
  let lastX = Number.NaN;
  let lastZ = Number.NaN;
  observer = scene.onBeforeRenderObservable.add(() => {
    windState.time += Math.min(scene.getEngine().getDeltaTime(), 100) / 1000;
    if (hub) {
      for (const p of facadePlugins) p.time = windState.time;
      // aviation lights: about 1 Hz, on for 0.35 s, three phases
      for (let ph = 0; ph < nightMats.aviation.length; ph++) {
        const on = (windState.time + ph / 3) % 1.05 < 0.35;
        const k = (on ? 7 : 0.15) * hub.level;
        if (k !== aviationK[ph]) {
          aviationK[ph] = k;
          nightMats.aviation[ph]!.emissiveColor.set(AVIATION_RGB[0] * k, AVIATION_RGB[1] * k, AVIATION_RGB[2] * k);
        }
      }
    }
    const cam = scene.activeCamera;
    if (!cam) return;
    camPos.copyFrom(cam.globalPosition);
    if (Number.isNaN(lastX) || cameraJumped(lastX, lastZ, camPos.x, camPos.z, JUMP_LIMIT)) updateRange(0, items.length);
    else {
      const r = sliceRange(items.length, frame, UPDATE_EVERY);
      updateRange(r.start, r.end);
    }
    frame++;
    lastX = camPos.x;
    lastZ = camPos.z;
    drainCasters();
  });
  update();

  const api: CityRender = {
    casters: items.filter((it) => it.shadow).map((it) => it.mesh),
    reflectChunks,
    setShadowGenerator(sg: ShadowGenerator | null, casterRange?: number): void {
      clearCasters();
      shadowGen = sg;
      if (casterRange !== undefined) shadowRange = casterRange;
      update();
    },
    setNight(level: number): void {
      const n = Math.min(1, Math.max(0, level));
      for (const p of facadePlugins) p.night = n;
      landmarks?.setNight(n);
      lensMat.emissiveIntensity = 0.15 + 5.5 * n;
      if (hub) {
        hub.level = n;
        if (lensCoolMat) lensCoolMat.emissiveIntensity = 0.15 + 5.5 * n;
        for (const m of nightMats.glow) m.alpha = 0.3 * n; // soft: brighter halos read as smoke puffs under bloom (WP7: 0.45 looked heavy)
        for (const m of nightMats.signals) m.emissiveIntensity = 4 * n;
        for (const m of nightMats.neon) m.emissiveIntensity = 6 * n;
      }
    },
    stats: () => stat,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      clearCasters();
      shadowGen = null;
      if (observer) scene.onBeforeRenderObservable.remove(observer);
      for (const m of owned) m.dispose(false, false);
      for (const m of materials) m.dispose(false, false);
      if (sceneryMats) {
        for (const mat of Object.values(sceneryMats) as unknown[]) {
          if (typeof mat === "object" && mat !== null && "dispose" in mat) (mat as Material).dispose(false, true);
        }
      }
      idTexture?.dispose();
      hub?.clear(lampMap);
      for (const t of textures) t.dispose();
      items.length = 0;
      owned.length = 0;
      materials.length = 0;
      textures.length = 0;
    },
  };
  // night maps start at night (the menu backdrop and races both build through here); day maps keep the 0 default
  if (nightTheme) api.setNight(1);
  if (neonCount > 0)
    devLog(
      `[CityRender] night: ${neonCount} neon signs, ${aviationBuckets.reduce((a, m) => a + [...m.values()].reduce((q, v) => q + v.length, 0), 0)} aviation lights`,
    );
  return api;
}
