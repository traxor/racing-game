// TrackMaterials: assigns PBR materials to the generic Track's visual meshes (browser only).
// Expected mesh shapes (see docs/PLAN-v2.md, package A): road UV u across 0..1, v = arc length / 8 m;
// terrain UVs are not needed (the terrain shader projects in world space); kerbs use v = arc length / 8 m.
import { SnowCoverPlugin, SnowCoverState } from "./SnowCoverPlugin";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Scene } from "@babylonjs/core/scene";
import { ANISOTROPY } from "../app/GraphicsConfig";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { AssetLibrary } from "../assets/AssetLibrary";
import type { MapDefinition, TerrainSpec } from "../maps/types";
import type { IceLaneSegment } from "../track/iceLane";
import type { TaperMark } from "../track/taperMarks";
import type { TunnelLightMap } from "../track/tunnelLightMap";
import { puddleShift } from "../effects/rainMath";
import { nightLightHub } from "./NightLightMap";
import { TrackShadingPlugin } from "./TrackShadingPlugin";
import { createWater } from "./Water";
import type { Water } from "./Water";
import type { TerrainLayerTextures, TerrainSurfaceId } from "./TrackShadingPlugin";

type MeshOrMeshes = AbstractMesh | readonly AbstractMesh[] | null | undefined;
/** The meshes package A's Track exposes as `track.visuals`: each entry may be one mesh, a list, or absent.
 *  Road UV: u across 0..1, v = arc length / 8 m. Kerb/start-line colours come from vertex colours. */
export interface TrackVisuals {
  road?: MeshOrMeshes;
  lines?: MeshOrMeshes;
  kerbs?: MeshOrMeshes;
  barriers?: MeshOrMeshes;
  bridges?: MeshOrMeshes;
  pads?: MeshOrMeshes;
  /** Jump ramp tops (src/track/Ramps.ts): asphalt like the road. */
  ramps?: MeshOrMeshes;
  terrain?: MeshOrMeshes;
  /** Long maps (TerrainSpec.tiles / TrackBuilder chunkM): the terrain tiles' meshes and the road ribbon's extra pieces. */
  terrainTiles?: MeshOrMeshes;
  roadChunks?: MeshOrMeshes;
  /** Tunnel caps and rock portal faces (src/track/TunnelBuilder.ts): the terrain's material, so the cap blends in. */
  tunnelRock?: MeshOrMeshes;
  water?: MeshOrMeshes;
  /** Width tapers that get chevron markings on the road (src/track/taperMarks.ts). */
  tapers?: readonly TaperMark[];
  /** A frozen lake's ice sheet (src/track/IceSheetBuilder.ts): snow over ice. */
  iceSheet?: MeshOrMeshes;
  /** Day maps with tunnels: the baked tunnel light map (src/track/tunnelLightMap.ts). The ground materials sample it. */
  tunnelLight?: TunnelLightMap | null;
  /** The ploughed ice lane as world-xz segments (src/track/iceLane.ts): the road shader draws clear ice over them. */
  iceLane?: readonly IceLaneSegment[];
  /** The `puddle` ranges (rain maps) as world-xz segments: the road shader draws pools over them. */
  puddleLane?: readonly IceLaneSegment[];
}

const list = (m: MeshOrMeshes): AbstractMesh[] =>
  !m ? [] : Array.isArray(m) ? [...(m as readonly AbstractMesh[])] : [m as AbstractMesh];
const apply = (m: MeshOrMeshes, material: Material, receiveShadows: boolean): boolean => {
  const meshes = list(m);
  for (const mesh of meshes) {
    mesh.material = material;
    // meshes that opt out (the tunnel tube: metadata.noSunShadow) never receive the sun's cascaded shadows
    mesh.receiveShadows = receiveShadows && (mesh.metadata as { noSunShadow?: boolean } | null)?.noSunShadow !== true;
  }
  return meshes.length > 0;
};

export interface TrackDressing {
  dispose(): void;
}

const TEX = "/assets/textures/";
const set = (name: string): { d: string; n: string; a: string } => ({
  d: `${TEX}${name}/${name}_diff_1k.jpg`,
  n: `${TEX}${name}/${name}_nor_gl_1k.jpg`,
  a: `${TEX}${name}/${name}_arm_1k.jpg`,
});
const SURFACES: Record<
  TerrainSpec["surface"],
  { id: TerrainSurfaceId; a: string; b: string; fallback: [number, number, number] }
> = {
  forest: { id: 0, a: "forrest_ground_01", b: "aerial_grass_rock", fallback: [0.12, 0.17, 0.07] },
  canyon: { id: 1, a: "red_laterite_soil_stones", b: "rocky_terrain_02", fallback: [0.36, 0.14, 0.07] },
  grassland: { id: 2, a: "aerial_grass_rock", b: "aerial_grass_rock", fallback: [0.18, 0.28, 0.1] },
  // paving slabs + worn concrete, shader id 3 (city toolkit, docs/PLAN-v3-maps.md WP4)
  city: { id: 3, a: "concrete_pavers_02", b: "concrete_floor_worn_001", fallback: [0.42, 0.41, 0.4] },
  // powdery snow on flat ground, a grey cliff face on the steep slopes, shader id 4 (docs/PLAN-v8-snow.md WP5)
  alpine: { id: 4, a: "snow_02", b: "cliff_side", fallback: [0.85, 0.87, 0.9] },
};

export async function dressTrack(
  scene: Scene,
  trackVisuals: TrackVisuals,
  map: MapDefinition,
  graphics: GraphicsConfig,
  assets: AssetLibrary,
): Promise<TrackDressing> {
  // long maps (v31 WP7): the road in pieces and the terrain tiles are dressed like the single road / terrain mesh
  const visuals: TrackVisuals =
    list(trackVisuals.roadChunks).length || list(trackVisuals.terrainTiles).length
      ? {
          ...trackVisuals,
          road: [...list(trackVisuals.road), ...list(trackVisuals.roadChunks)],
          terrain: [...list(trackVisuals.terrain), ...list(trackVisuals.terrainTiles)],
        }
      : trackVisuals;
  const materials: Material[] = [];
  let water: Water | null = null;
  const aniso = ANISOTROPY[graphics.textureQuality];
  const surface = SURFACES[map.terrain.surface];
  // night maps (theme.night): every ground material samples the baked lamp light map (NightLightMap.ts); the city's own
  // scenery bakes and installs it later. Wet look (darker, glossier asphalt with puddles) when the preset has reflections.
  const night = map.theme?.night ? nightLightHub(scene) : null;
  if (night) night.level = 1;
  // rain maps (theme.weather.rain, v31 WP5): the same hub carries the wet look (a day map keeps level 0: no lamp light),
  // driven by hub.rain from effects/RainWorld.ts. A day map with rain AND tunnels (The Long Haul) keeps its tunnel light map in the hub and the wet look rides on it (TrackShadingPlugin attachTunnel wet).
  const rain = map.theme?.weather?.rain ?? null;
  const rainHub = !night && rain ? nightLightHub(scene) : null;
  const wetHub = night ?? rainHub;
  if (wetHub && rain) wetHub.puddle = puddleShift(rain);
  const wet = (night !== null && graphics.reflections !== "low") || rainHub !== null;
  // day maps with tunnels: the same hub carries the tunnel light map (sky visibility, ceiling lamps); the track meshes
  // then leave the scene's hemispheric fill to the shader, which scales it inside the tunnel (TrackShadingPlugin header)
  const tunnelHub = !night && visuals.tunnelLight ? nightLightHub(scene) : null;
  const fillLight = tunnelHub ? scene.getLightByName("fill") : null;
  if (tunnelHub && visuals.tunnelLight && !tunnelHub.tunnelReady) tunnelHub.setTunnelMap(visuals.tunnelLight, scene);
  if (tunnelHub && fillLight) {
    const f = fillLight as unknown as { diffuse: Color3; groundColor: Color3; intensity: number };
    tunnelHub.fillSky.splice(0, 3, f.diffuse.r * f.intensity, f.diffuse.g * f.intensity, f.diffuse.b * f.intensity);
    tunnelHub.fillGround.splice(
      0,
      3,
      f.groundColor.r * f.intensity,
      f.groundColor.g * f.intensity,
      f.groundColor.b * f.intensity,
    );
  }
  const tunnelMats = new Set<Material>();
  const lamps = <P extends TrackShadingPlugin>(p: P, wetLook = false): P => {
    if (tunnelHub && fillLight) {
      // a day map with tunnels (and maybe rain: the same hub also carries the wet look)
      p.attachTunnel(tunnelHub, wetLook && wet && rainHub !== null);
      tunnelMats.add(p.owner);
    } else if (wetHub) p.attachNight(wetHub, wetLook && wet);
    return p;
  };
  const fillExcluded: AbstractMesh[] = [];

  const want = [
    ...Object.values(set("asphalt_02")),
    ...Object.values(set(surface.a)),
    ...Object.values(set(surface.b)),
  ];
  const missing = await assets.preload(want);
  if (scene.isDisposed) return { dispose: () => undefined };
  const tex = (url: string): Texture | null =>
    missing.has(url) ? null : assets.texture(scene, url, { anisotropy: aniso });
  const track = (m: Material): void => {
    materials.push(m);
  };
  const pbr = (name: string, color: [number, number, number], roughness: number): PBRMaterial => {
    const m = new PBRMaterial(name, scene);
    m.albedoColor = new Color3(...color);
    m.metallic = 0;
    m.roughness = roughness;
    track(m);
    return m;
  };

  // ---------------------------------------------------------------- road
  if (list(visuals.road).length || list(visuals.pads).length || list(visuals.ramps).length) {
    const m = pbr("roadMat", [1, 1, 1], 0.9);
    const d = tex(set("asphalt_02").d);
    const n = tex(set("asphalt_02").n);
    const a = tex(set("asphalt_02").a);
    if (d && n && a) {
      // Textures are sampled in world space by the plugin: no texture UV varyings (PBR + CSM + prepass
      // is already at WebGPU's 16 inter-stage variable limit).
      const plugin = lamps(new TrackShadingPlugin(m, "road"), true);
      plugin.setRoad({ diffuse: d, normal: n, arm: a });
      plugin.setTaperMarks(visuals.tapers ?? []);
      plugin.setIceLane(visuals.iceLane ?? []);
      if (wetHub && rain) plugin.setPuddleLanes(visuals.puddleLane ?? []);
      m.roughness = 0.88;
    } else {
      m.albedoColor = new Color3(0.07, 0.07, 0.075);
      lamps(new TrackShadingPlugin(m, "variation"));
    }
    m.environmentIntensity = 0.8;
    apply(visuals.road, m, true);
    apply(visuals.pads, m, true);
    apply(visuals.ramps, m, true);
  }

  if (list(visuals.lines).length) {
    // white paint; the start line's black/white squares come from its vertex colours
    const m = pbr("linesMat", [0.85, 0.85, 0.82], 0.75);
    m.zOffset = -2;
    if (night) lamps(new TrackShadingPlugin(m, "lit"));
    apply(visuals.lines, m, true);
  }

  if (list(visuals.kerbs).length) {
    // red/white comes from the kerb pieces' vertex colours (white albedo lets them through)
    const m = pbr("kerbMat", [1, 1, 1], 0.7);
    m.zOffset = -1;
    lamps(new TrackShadingPlugin(m, "variation"));
    apply(visuals.kerbs, m, true);
  }

  if (list(visuals.barriers).length) {
    const m = pbr("barrierMat", [0.55, 0.55, 0.53], 0.88);
    lamps(new TrackShadingPlugin(m, "variation"));
    // alpine maps: snow settles on the barrier tops (rebuilt with the dressing when the snowCover setting changes)
    if (map.terrain.surface === "alpine")
      new SnowCoverPlugin(m, new SnowCoverState(graphics.snowCover ? 1 : 0), { threshold: 0.12 });
    apply(visuals.barriers, m, true);
  }
  if (list(visuals.bridges).length) {
    const m = pbr("bridgeMat", [0.5, 0.5, 0.48], 0.9);
    lamps(new TrackShadingPlugin(m, "variation"));
    apply(visuals.bridges, m, true);
  }

  // ---------------------------------------------------------------- terrain
  if (list(visuals.terrain).length) {
    const m = pbr("terrainMat", surface.fallback, 0.92);
    // pushed back a few depth units: within the road's flat margin the terrain is only ~6 cm under the road and kerbs (and
    // between its grid points it can come closer), so far away the two would z-fight; render only, the physics is unchanged
    m.zOffsetUnits = 4;
    const a = set(surface.a);
    const b = set(surface.b);
    const ta = [tex(a.d), tex(a.n), tex(a.a)];
    const tb = [tex(b.d), tex(b.n), tex(b.a)];
    if (ta.every(Boolean) && tb.every(Boolean)) {
      const plugin = lamps(new TrackShadingPlugin(m, "terrain"), true);
      plugin.setTerrain(
        surface.id,
        { diffuse: ta[0]!, normal: ta[1]!, arm: ta[2]! } as TerrainLayerTextures,
        { diffuse: tb[0]!, normal: tb[1]!, arm: tb[2]! } as TerrainLayerTextures,
      );
      plugin.setAltBlend(map.terrain.altBlend);
    } else {
      console.warn(`[TrackMaterials] terrain textures for "${map.terrain.surface}" missing; flat colour used`);
    }
    m.environmentIntensity = 0.9;
    apply(visuals.terrain, m, true);
    apply(visuals.tunnelRock, m, true);
  }

  // ---------------------------------------------------------------- frozen lake: wind-packed snow with scoured ice patches
  if (list(visuals.iceSheet).length) {
    const m = pbr("iceSheetMat", [0.84, 0.87, 0.92], 0.8);
    lamps(new TrackShadingPlugin(m, "sheet"));
    m.environmentIntensity = 0.9;
    apply(visuals.iceSheet, m, true);
  }

  // the meshes whose material takes the fill from the shader no longer receive the scene's fill light
  if (fillLight && tunnelMats.size > 0) {
    const all = [
      visuals.road,
      visuals.lines,
      visuals.kerbs,
      visuals.barriers,
      visuals.bridges,
      visuals.pads,
      visuals.ramps,
      visuals.terrain,
      visuals.tunnelRock,
      visuals.iceSheet,
    ].flatMap(list);
    for (const m of all) if (m.material && tunnelMats.has(m.material)) fillExcluded.push(m);
    // (a rebuilt dressing finds them listed already; the list dies with the light)
    fillLight.excludedMeshes = [
      ...fillLight.excludedMeshes,
      ...fillExcluded.filter((m) => !fillLight.excludedMeshes.includes(m)),
    ];
  }

  // ---------------------------------------------------------------- water
  const waterMeshes = list(visuals.water);
  if (waterMeshes.length) {
    try {
      const reflectable = [
        visuals.road,
        visuals.lines,
        visuals.kerbs,
        visuals.barriers,
        visuals.bridges,
        visuals.pads,
        visuals.ramps,
      ].flatMap(list);
      const level = map.terrain.waterLevel ?? waterMeshes[0]!.position.y;
      // frozen lake: the water only shows through ice holes; a mirror would reflect the ice sheet just above it (white)
      // and costs a pass for nothing, so frozen maps get the mirror-free, darker under-ice water
      water = createWater(
        scene,
        waterMeshes,
        reflectable,
        list(visuals.terrain),
        level,
        graphics,
        scene.activeCamera,
        !!map.terrain.frozen,
        map.terrain.waterMirror === false,
      );
    } catch (e) {
      console.warn("[TrackMaterials] water shader failed; placeholder water kept", e);
    }
  }

  return {
    dispose(): void {
      water?.dispose();
      water = null;
      // textures belong to the AssetLibrary's per-scene cache (shared across rebuilds), not to the materials
      for (const m of materials) m.dispose(false, false);
      materials.length = 0;
    },
  };
}
