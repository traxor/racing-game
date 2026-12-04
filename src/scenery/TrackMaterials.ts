// TrackMaterials: assigns PBR materials to the generic Track's visual meshes (browser only).
// Expected mesh shapes (see docs/PLAN-v2.md, package A): road UV u across 0..1, v = arc length / 8 m;
// terrain UVs are not needed (the terrain shader projects in world space); kerbs use v = arc length / 8 m.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { AssetLibrary } from "../assets/AssetLibrary";
import type { MapDefinition, TerrainSpec } from "../maps/types";
import { makeRng } from "./MeshData";
import { TrackShadingPlugin } from "./TrackShadingPlugin";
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
  terrain?: MeshOrMeshes;
  water?: MeshOrMeshes;
}

const list = (m: MeshOrMeshes): AbstractMesh[] => (!m ? [] : Array.isArray(m) ? [...(m as readonly AbstractMesh[])] : [m as AbstractMesh]);
const apply = (m: MeshOrMeshes, material: Material, receiveShadows: boolean): boolean => {
  const meshes = list(m);
  for (const mesh of meshes) {
    mesh.material = material;
    mesh.receiveShadows = receiveShadows;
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
const SURFACES: Record<TerrainSpec["surface"], { id: TerrainSurfaceId; a: string; b: string; fallback: [number, number, number] }> = {
  forest: { id: 0, a: "forrest_ground_01", b: "aerial_grass_rock", fallback: [0.12, 0.17, 0.07] },
  canyon: { id: 1, a: "red_laterite_soil_stones", b: "rocky_terrain_02", fallback: [0.36, 0.14, 0.07] },
  grassland: { id: 2, a: "aerial_grass_rock", b: "aerial_grass_rock", fallback: [0.18, 0.28, 0.1] },
};

/** Tileable ripple normal map for the water (sum of a few sines + noise), 256x256 RGBA. */
function buildRipplePixels(): Uint8Array {
  const S = 256;
  const rnd = makeRng(777);
  // many waves of mixed direction and wavelength (integer wave numbers keep the tile seamless); the
  // amplitude falls off with wave number so the swell is broad and the ripples are fine. A handful of
  // equal sines made a visible regular grid at grazing angles.
  const waves = Array.from({ length: 18 }, () => {
    const kx = Math.round((rnd() - 0.5) * 16);
    const kz = Math.round((rnd() - 0.5) * 16);
    return { kx, kz, amp: (0.4 + rnd() * 0.6) / (1 + 0.35 * Math.hypot(kx, kz)), ph: rnd() * 6.28 };
  }).filter((w) => w.kx !== 0 || w.kz !== 0);
  const h = new Float32Array(S * S);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      let v = 0;
      for (const w of waves) v += w.amp * Math.sin(((w.kx * x + w.kz * y) / S) * Math.PI * 2 + w.ph);
      h[y * S + x] = v;
    }
  const out = new Uint8Array(S * S * 4);
  const k = 2.0; // normal strength (amplitudes fall off with wave number)
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const dx = h[y * S + ((x + 1) % S)]! - h[y * S + ((x + S - 1) % S)]!;
      const dy = h[((y + 1) % S) * S + x]! - h[((y + S - 1) % S) * S + x]!;
      let nx = -dx * k;
      let ny = -dy * k;
      let nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l;
      ny /= l;
      nz /= l;
      const i = (y * S + x) * 4;
      out[i] = Math.round((nx * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[i + 3] = 255;
    }
  return out;
}

export async function dressTrack(
  scene: Scene,
  visuals: TrackVisuals,
  map: MapDefinition,
  graphics: GraphicsConfig,
  assets: AssetLibrary,
): Promise<TrackDressing> {
  const materials: Material[] = [];
  const observers: Observer<Scene>[] = [];
  const aniso = graphics.preset === "low" ? 4 : 8;
  const surface = SURFACES[map.terrain.surface];

  const want = [...Object.values(set("asphalt_02")), ...Object.values(set(surface.a)), ...Object.values(set(surface.b))];
  const missing = await assets.preload(want);
  if (scene.isDisposed) return { dispose: () => undefined };
  const tex = (url: string): Texture | null => (missing.has(url) ? null : assets.texture(scene, url, { anisotropy: aniso }));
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
  if (list(visuals.road).length || list(visuals.pads).length) {
    const m = pbr("roadMat", [1, 1, 1], 0.9);
    const d = tex(set("asphalt_02").d);
    const n = tex(set("asphalt_02").n);
    const a = tex(set("asphalt_02").a);
    if (d && n && a) {
      // Textures are sampled in world space by the plugin: no texture UV varyings (PBR + CSM + prepass
      // is already at WebGPU's 16 inter-stage variable limit).
      new TrackShadingPlugin(m, "road").setRoad({ diffuse: d, normal: n, arm: a });
      m.roughness = 0.88;
    } else {
      m.albedoColor = new Color3(0.07, 0.07, 0.075);
      new TrackShadingPlugin(m, "variation");
    }
    m.environmentIntensity = 0.8;
    apply(visuals.road, m, true);
    apply(visuals.pads, m, true);
  }

  if (list(visuals.lines).length) {
    // white paint; the start line's black/white squares come from its vertex colours
    const m = pbr("linesMat", [0.85, 0.85, 0.82], 0.75);
    m.zOffset = -2;
    apply(visuals.lines, m, true);
  }

  if (list(visuals.kerbs).length) {
    // red/white comes from the kerb pieces' vertex colours (white albedo lets them through)
    const m = pbr("kerbMat", [1, 1, 1], 0.7);
    m.zOffset = -1;
    new TrackShadingPlugin(m, "variation");
    apply(visuals.kerbs, m, true);
  }

  if (list(visuals.barriers).length) {
    const m = pbr("barrierMat", [0.55, 0.55, 0.53], 0.88);
    new TrackShadingPlugin(m, "variation");
    apply(visuals.barriers, m, true);
  }
  if (list(visuals.bridges).length) {
    const m = pbr("bridgeMat", [0.5, 0.5, 0.48], 0.9);
    new TrackShadingPlugin(m, "variation");
    apply(visuals.bridges, m, true);
  }

  // ---------------------------------------------------------------- terrain
  if (list(visuals.terrain).length) {
    const m = pbr("terrainMat", surface.fallback, 0.92);
    const a = set(surface.a);
    const b = set(surface.b);
    const ta = [tex(a.d), tex(a.n), tex(a.a)];
    const tb = [tex(b.d), tex(b.n), tex(b.a)];
    if (ta.every(Boolean) && tb.every(Boolean)) {
      const plugin = new TrackShadingPlugin(m, "terrain");
      plugin.setTerrain(surface.id, { diffuse: ta[0]!, normal: ta[1]!, arm: ta[2]! } as TerrainLayerTextures, { diffuse: tb[0]!, normal: tb[1]!, arm: tb[2]! } as TerrainLayerTextures);
    } else {
      console.warn(`[TrackMaterials] terrain textures for "${map.terrain.surface}" missing; flat colour used`);
    }
    m.environmentIntensity = 0.9;
    apply(visuals.terrain, m, true);
  }

  // ---------------------------------------------------------------- water
  if (list(visuals.water).length) {
    const m = pbr("waterMat", [0.012, 0.045, 0.06], 0.03); // dark body, the look comes from the sky reflection
    m.alpha = 0.82;
    m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    m.backFaceCulling = false;
    m.environmentIntensity = 1.2;
    const rt = RawTexture.CreateRGBATexture(buildRippleCache(assets), 256, 256, scene, true, true, Texture.TRILINEAR_SAMPLINGMODE);
    rt.wrapU = Texture.WRAP_ADDRESSMODE;
    rt.wrapV = Texture.WRAP_ADDRESSMODE;
    // the water plane is a ground mesh with UVs 0..1 across the terrain: one ripple tile per ~14 m
    rt.uScale = map.terrain.size / 14;
    rt.vScale = map.terrain.size / 14;
    m.bumpTexture = rt;
    m.bumpTexture.level = 0.3;
    let t = 0;
    observers.push(
      scene.onBeforeRenderObservable.add(() => {
        t += scene.getEngine().getDeltaTime() * 0.001;
        rt.uOffset = t * 0.004;
        rt.vOffset = t * 0.0025;
      }),
    );
    apply(visuals.water, m, false);
  }

  return {
    dispose(): void {
      for (const o of observers) scene.onBeforeRenderObservable.remove(o);
      for (const m of materials) m.dispose(false, true);
      materials.length = 0;
    },
  };
}

let rippleCache: Uint8Array | null = null;
function buildRippleCache(_assets: AssetLibrary): Uint8Array {
  rippleCache ??= buildRipplePixels();
  return rippleCache;
}
