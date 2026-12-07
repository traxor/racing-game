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
//  - night (WP6b): setNight(level) drives the facade's lit-window emissive and the lamp lenses; day = 0.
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
import type { MapDefinition } from "../maps/types";
import type { CityBlockade, CityLayout, CityProp } from "../track/City";
import type { TrackLayout } from "../track/TrackLayout";
import { CityFacadePlugin } from "./CityFacadePlugin";
import {
  bollardTemplate,
  benchTemplate,
  buildBuilding,
  buildingIdRaster,
  facadeOf,
  fenceTemplate,
  fountainGeometry,
  jerseyTemplate,
  lampLensTemplate,
  lampTemplate,
  railingTemplate,
  Soup,
  trafficLightTemplate,
  treeGrateTemplate,
  truckTemplate,
  TRUCK_LENGTH,
  TRUCK_VARIANTS,
  writeInstance,
  yawOf,
} from "./CityGeometry";
import { FoliageWindPlugin, FoliageWindState } from "./FoliageWindPlugin";
import { buildBirch, buildBroadleaf } from "./TreeGeometry";
import { createSceneryMaterials } from "./SceneryMaterials";
import type { SceneryMaterials } from "./SceneryMaterials";
import { TrackShadingPlugin } from "./TrackShadingPlugin";
import type { TerrainLayerTextures } from "./TrackShadingPlugin";
import type { ReflectChunk } from "./Scenery";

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
} as const;

export interface CityRender {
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

const chunkId = (x: number, z: number): string => `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;

export async function buildCity(
  scene: Scene,
  track: CityTrack,
  map: MapDefinition,
  graphics: GraphicsConfig,
  assets: AssetLibrary,
  terrainHeight?: (x: number, z: number) => number,
): Promise<CityRender> {
  const layout = track.city ?? null;
  const channels = map.terrain.channels ?? [];
  const noop: CityRender = {
    setShadowGenerator: () => undefined,
    setNight: () => undefined,
    reflectChunks: [],
    stats: () => ({ meshes: 0, chunks: 0, triangles: 0 }),
    dispose: () => undefined,
  };
  if (!layout || (layout.buildings.length + layout.blockades.length + layout.streets.length + layout.props.length + layout.parks.length + layout.fountains.length === 0 && channels.length === 0)) return noop;

  const ground = terrainHeight ?? ((x: number, z: number): number => track.heightAt(x, z));
  const dd = graphics.drawDistance;
  const low = graphics.textureQuality === "low";
  const aniso = ANISOTROPY[graphics.textureQuality];

  // ---------------------------------------------------------------- textures (own instances: disposed with the city)
  const owned: Mesh[] = [];
  const materials: Material[] = [];
  const textures: Texture[] = [];
  let sceneryMats: SceneryMaterials | null = null;
  let disposed = false;
  let observer: Observer<Scene> | null = null;

  const wanted = [BRICK, PLASTER, ASPHALT, GRASS].flatMap((n) => Object.values(setUrls(n)));
  const missing = await assets.preload(wanted);
  if (scene.isDisposed) return noop;
  const tex = (url: string, noMips = false): Texture | null => {
    if (missing.has(url)) return null;
    const t = new Texture(url, scene, noMips, true, Texture.TRILINEAR_SAMPLINGMODE);
    t.anisotropicFilteringLevel = aniso;
    textures.push(t);
    return t;
  };
  const triple = (name: string): TerrainLayerTextures | null => {
    const u = setUrls(name);
    const d = tex(u.d);
    const n = tex(u.n);
    const a = tex(u.a);
    return d && n && a ? { diffuse: d, normal: n, arm: a } : null;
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
  const raster = buildingIdRaster(layout.buildings, low ? 1024 : 2048);
  let idTexture: RawTexture | null = null;
  if (raster) {
    idTexture = RawTexture.CreateRGBATexture(raster.data, raster.width, raster.height, scene, false, false, Texture.NEAREST_SAMPLINGMODE);
    idTexture.wrapU = Texture.CLAMP_ADDRESSMODE;
    idTexture.wrapV = Texture.CLAMP_ADDRESSMODE;
    idTexture.name = "cityBuildingIds";
  }
  const facadePlugins: CityFacadePlugin[] = [];
  const facadeMat = (name: string, set: string, tile: number, opts: { tint: number; palette?: boolean; meanLum?: number }, rough: number): PBRMaterial => {
    const m = pbr(name, [1, 1, 1], rough);
    m.environmentIntensity = 0.9;
    const t = triple(set);
    if (t && idTexture && raster) {
      const plugin = new CityFacadePlugin(m, { tile, ...opts });
      plugin.setTextures(t, idTexture, raster);
      facadePlugins.push(plugin);
    } else {
      console.warn(`[CityRender] facade textures "${set}" missing; flat colour used`);
      m.albedoColor = new Color3(0.5, 0.45, 0.4);
    }
    return m;
  };
  const facade = {
    brick: facadeMat("cityBrickMat", BRICK, 3.2, { tint: 0.25 }, 0.88),
    // grey_plaster_02 is a warm beige (mean linear luminance 0.232): used as greyscale detail under a palette colour
    plaster: facadeMat("cityPlasterMat", PLASTER, 4.2, { tint: 0, palette: true, meanLum: 0.232 }, 0.8),
  };

  // ---------------------------------------------------------------- the other materials
  const propMat = pbr("cityPropMat", [1, 1, 1], 0.55, 0.2);
  propMat.environmentIntensity = 1;
  const lensMat = pbr("cityLampLensMat", [0.9, 0.9, 0.85], 0.3);
  lensMat.emissiveColor = new Color3(1, 0.82, 0.55);
  lensMat.emissiveIntensity = 0.15;
  const stubTex = layout.streets.length ? triple(ASPHALT) : null;
  const stubMat = pbr("cityStubMat", [1, 1, 1], 0.88);
  stubMat.environmentIntensity = 0.8;
  if (stubTex) new TrackShadingPlugin(stubMat, "road").setRoad(stubTex);
  else {
    stubMat.albedoColor = new Color3(0.07, 0.07, 0.075);
    new TrackShadingPlugin(stubMat, "variation");
  }
  const paintMat = pbr("cityStubPaintMat", [0.85, 0.85, 0.8], 0.75);
  paintMat.zOffset = -3;
  const parkTex = layout.parks.length ? triple(GRASS) : null;
  const parkMat = pbr("cityParkMat", [0.18, 0.28, 0.1], 0.92);
  parkMat.environmentIntensity = 0.9;
  parkMat.zOffset = -2;
  if (parkTex) new TrackShadingPlugin(parkMat, "terrain").setTerrain(2, parkTex, parkTex);
  const quayMat = pbr("cityQuayMat", [0.5, 0.5, 0.48], 0.9);
  new TrackShadingPlugin(quayMat, "variation");

  // ---------------------------------------------------------------- trees (scenery materials, only when needed)
  const treeKinds = layout.props.some((p) => p.kind === "parkTree" || p.kind === "treePit");
  if (treeKinds) {
    try {
      sceneryMats = await createSceneryMaterials(scene, assets, { surface: map.terrain.surface, textureQuality: graphics.textureQuality });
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
  const addMerged = (name: string, s: Soup, material: Material, visible: number, o: { shadow?: boolean; colors?: boolean; receive?: boolean }): Mesh | null => {
    if (s.triangles === 0) return null;
    const m = soupMesh(name, s, material, o.colors ?? false);
    m.receiveShadows = o.receive ?? true;
    m.freezeWorldMatrix();
    return register(m, visible, o.shadow ?? false, s.triangles);
  };

  /** Thin-instanced copies of `template` (disabled source mesh). */
  const addInstanced = (name: string, template: Mesh, insts: readonly Inst[], visible: number, shadow: boolean): Mesh | null => {
    if (insts.length === 0) return null;
    const m = template.clone(name);
    // a clone shares the template's Geometry, and thin-instance buffers live on the geometry: without this every
    // chunk's clone would draw from the last chunk's instance buffer (WebGPU: "Instance range ... larger buffer")
    m.makeGeometryUnique();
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
  for (const b of layout.buildings) {
    const id = chunkId(b.x, b.z);
    chunkSet.add(id);
    let g = buildingBuckets.get(id);
    if (!g) {
      g = { brick: new Soup(), plaster: new Soup() };
      buildingBuckets.set(id, g);
    }
    buildBuilding(facadeOf(b.style) === "brick" ? g.brick : g.plaster, b, !low);
  }
  const reflectChunks: ReflectChunk[] = [];
  for (const [id, g] of buildingBuckets) {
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

  // ---------------------------------------------------------------- props
  const propBuckets = new Map<CityProp["kind"], Map<string, Inst[]>>();
  const lensBuckets = new Map<string, Inst[]>();
  const treeBuckets = [bucket<Inst>(), bucket<Inst>(), bucket<Inst>()];
  const hash01 = (seed: number, k: number): number => {
    let h = (seed ^ Math.imul(k, 0x9e3779b1)) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  for (const p of layout.props) {
    const id = chunkId(p.x, p.z);
    if (p.kind === "parkTree" || p.kind === "treePit") {
      if (!sceneryMats) continue;
      const v = Math.floor(hash01(p.seed, 1) * 3) % 3;
      const r = hash01(p.seed, 2);
      const s = p.kind === "treePit" ? 0.55 + 0.25 * r : 0.85 + 0.5 * r;
      push(treeBuckets[v]!, id, { x: p.x, y: p.y - 0.03, z: p.z, yaw: hash01(p.seed, 3) * Math.PI * 2, sx: s, sy: s, sz: s });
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
    if (p.kind === "lamp") push(lensBuckets, id, { x: p.x, y: p.y, z: p.z, yaw: p.heading, sx: 1, sy: 1, sz: 1 });
  }
  const propTemplates: Record<string, { soup: () => Soup; visible: number }> = {
    lamp: { soup: lampTemplate, visible: VISIBLE.lamp },
    trafficLight: { soup: trafficLightTemplate, visible: VISIBLE.trafficLight },
    bollard: { soup: bollardTemplate, visible: VISIBLE.small },
    bench: { soup: benchTemplate, visible: VISIBLE.small },
    treePit: { soup: treeGrateTemplate, visible: VISIBLE.small },
  };
  for (const [kind, per] of propBuckets) {
    const def = propTemplates[kind];
    if (!def) continue;
    const t = template(`cityProp_${kind}`, def.soup(), propMat);
    for (const [id, insts] of per) addInstanced(`city_${kind}_${id}`, t, insts, def.visible, false);
  }
  if (lensBuckets.size) {
    const t = template("cityLampLens", lampLensTemplate(), lensMat);
    for (const [id, insts] of lensBuckets) addInstanced(`city_lampLens_${id}`, t, insts, VISIBLE.lamp, false);
  }

  // trees: three variants (two broadleaf, one birch), wind + colour jitter from FoliageWindPlugin
  const windState = new FoliageWindState();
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
    treeSrc.forEach(([m, mat], v) => {
      m.material = mat;
      m.setEnabled(false);
      owned.push(m);
      for (const [id, insts] of treeBuckets[v]!) addInstanced(`city_tree${v}_${id}`, m, insts, VISIBLE.trees, true);
    });
  }

  // ---------------------------------------------------------------- blockades
  const runTemplates = {
    jersey: template("cityJersey", jerseyTemplate(2, false), propMat),
    jerseyStriped: template("cityJerseyStriped", jerseyTemplate(2, true), propMat),
    fence: template("cityFence", fenceTemplate(2.5), propMat),
    railing: template("cityRailing", railingTemplate(2), propMat),
  };
  const truckTemplates = Array.from({ length: TRUCK_VARIANTS }, (_, v) => template(`cityTruck${v}`, truckTemplate(v), propMat));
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
        push(truckBuckets[b.seed % TRUCK_VARIANTS]!, chunkId(mx, mz), { x: mx, y: ground(mx, mz) - 0.02, z: mz, yaw: yawOf(ux, uz) + flip, sx: 1, sy: 1, sz: 1 });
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
  for (const b of layout.blockades) blockade(b);
  for (const [part, per] of runBuckets) {
    const t = runTemplates[part as keyof typeof runTemplates];
    for (const [id, insts] of per) addInstanced(`city_${part}_${id}`, t, insts, VISIBLE.blockade, false);
  }
  truckBuckets.forEach((per, v) => {
    for (const [id, insts] of per) addInstanced(`city_truck${v}_${id}`, truckTemplates[v]!, insts, VISIBLE.truck, false);
  });

  // ---------------------------------------------------------------- side-street stubs (asphalt + centre dashes)
  const stubSoups = new Map<string, { asphalt: Soup; paint: Soup }>();
  const UP: [number, number, number] = [0, 1, 0];
  for (const st of layout.streets) {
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
      g.asphalt.quad(pt(-st.halfWidth, v0, 0.04), pt(-st.halfWidth, v1, 0.04), pt(st.halfWidth, v1, 0.04), pt(st.halfWidth, v0, 0.04), UP);
    }
    // dashed centre line: 3 m dashes every 8 m, kept 3 m clear of both ends
    for (let v = -st.halfLength + 3; v + 3 <= st.halfLength - 3; v += 8) {
      g.paint.quad(pt(-0.08, v, 0.05), pt(-0.08, v + 3, 0.05), pt(0.08, v + 3, 0.05), pt(0.08, v, 0.05), UP);
    }
  }
  for (const [id, g] of stubSoups) {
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
    for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) s.quad(at(ix, iz), at(ix, iz + 1), at(ix + 1, iz + 1), at(ix + 1, iz), UP);
    addMerged(`cityPark_${i}`, s, parkMat, VISIBLE.park, {});
  });

  // ---------------------------------------------------------------- canal quay walls
  const quay = new Map<string, Soup>();
  const waterLevel = map.terrain.waterLevel;
  const cell = map.terrain.size / (map.terrain.resolution - 1);
  for (const ch of channels) {
    // the terrain bank is about one cell wide outside the half-width: the wall stands at the middle of it
    const off = ch.halfWidth + cell * 0.55;
    const pts = ch.points;
    for (let k = 0; k + 1 < pts.length; k++) {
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
          s.quad([x0 - out[0] * lf, g0 + 0.16, z0 - out[2] * lf], [x1 - out[0] * lf, g1 + 0.16, z1 - out[2] * lf], [cx1, g1 + 0.16, cz1], [cx0, g0 + 0.16, cz0], UP, [1.1, 1.1, 1.05]);
          s.quad([x0 - out[0] * lf, g0 + 0.02, z0 - out[2] * lf], [x1 - out[0] * lf, g1 + 0.02, z1 - out[2] * lf], [x1 - out[0] * lf, g1 + 0.16, z1 - out[2] * lf], [x0 - out[0] * lf, g0 + 0.16, z0 - out[2] * lf], facing, [1.1, 1.1, 1.05]);
        }
      }
    }
  }
  for (const [id, s] of quay) addMerged(`cityQuay_${id}`, s, quayMat, VISIBLE.quay, { colors: true });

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
  const setCaster = (it: Item, on: boolean): void => {
    if (!shadowGen || it.shadowOn === on || !it.shadow) return;
    it.shadowOn = on;
    if (on) shadowGen.addShadowCaster(it.mesh, false);
    else shadowGen.removeShadowCaster(it.mesh, false);
  };
  const update = (): void => {
    const cam = scene.activeCamera;
    if (!cam) return;
    camPos.copyFrom(cam.globalPosition);
    for (const it of items) {
      const d = Math.hypot(it.x - camPos.x, it.z - camPos.z) - it.radius;
      const on = d < it.visible;
      if (it.mesh.isEnabled() !== on) it.mesh.setEnabled(on);
      if (shadowGen && it.shadow) {
        if (on && d < shadowRange) setCaster(it, true);
        else if (!on || d > shadowRange + 40) setCaster(it, false);
      }
    }
  };
  let frame = 0;
  observer = scene.onBeforeRenderObservable.add(() => {
    windState.time += Math.min(scene.getEngine().getDeltaTime(), 100) / 1000;
    if (frame++ % UPDATE_EVERY === 0) update();
  });
  update();

  return {
    reflectChunks,
    setShadowGenerator(sg: ShadowGenerator | null, casterRange?: number): void {
      if (shadowGen) for (const it of items) setCaster(it, false);
      shadowGen = sg;
      if (casterRange !== undefined) shadowRange = casterRange;
      update();
    },
    setNight(level: number): void {
      const n = Math.min(1, Math.max(0, level));
      for (const p of facadePlugins) p.night = n;
      lensMat.emissiveIntensity = 0.15 + 5.5 * n;
    },
    stats: () => stat,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (shadowGen) for (const it of items) setCaster(it, false);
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
      for (const t of textures) t.dispose();
      items.length = 0;
      owned.length = 0;
      materials.length = 0;
      textures.length = 0;
    },
  };
}
