// Per-map asset manifest for the prefetcher (src/assets/Prefetcher.ts): every file a race on a map fetches.
// Pure and DOM-free (type imports only), so the probe (scripts/probes/mapAssets.ts) and the unit suite can run it headless.
//
// The knowledge below is duplicated from the modules that load the files, which is the source of truth:
//   sky              effects/Environment.ts   (skyEnvUrl: x.hdr -> x.ibl, loaded with plain fetch; the .hdr is only the fallback)
//   ground / road    scenery/TrackMaterials.ts (SURFACES, set(): asphalt_02 + the terrain surface's two sets, via assets.preload)
//   city             scenery/CityRender.ts     (BRICK, PLASTER, ASPHALT, GRASS sets, via assets.preload)
//   trees            scenery/SceneryMaterials.ts (TREE_TEXTURES, decoded through assets.fetchBuffer)
//   models           scenery/Scenery.ts        (rock_09 for rock/boulder, shrub_03 for bush, dead_tree for deadTree)
// Water has no files (procedural ripple texture). Cars, weapons, particles and audio fetch no files (public/assets/audio is empty).
// Change a file list there and change it here; `checkMapAssets()` and the probe catch a manifest pointing at a missing file.
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { MapDefinition, SceneryKind } from "../maps/types";

const TEX = "/assets/textures/";
const MODELS = "/assets/models/";

const textureSet = (name: string): string[] => [
  `${TEX}${name}/${name}_diff_1k.jpg`,
  `${TEX}${name}/${name}_nor_gl_1k.jpg`,
  `${TEX}${name}/${name}_arm_1k.jpg`,
];

/** TrackMaterials.SURFACES: the two terrain texture sets per surface. */
const SURFACE_SETS: Record<MapDefinition["terrain"]["surface"], [string, string]> = {
  forest: ["forrest_ground_01", "aerial_grass_rock"],
  canyon: ["red_laterite_soil_stones", "rocky_terrain_02"],
  grassland: ["aerial_grass_rock", "aerial_grass_rock"],
  city: ["concrete_pavers_02", "concrete_floor_worn_001"],
  alpine: ["snow_02", "cliff_side"], // powdery snow + grey cliff face (docs/PLAN-v8-snow.md WP5)
};
/** CityRender: sets for a map with `city` (asphalt and grass are shared with the track materials). */
const CITY_SETS = ["red_brick_03", "grey_plaster_02", "asphalt_02", "aerial_grass_rock"];

const FIR = `${TEX}fir/fir_tree_01_`;
/** SceneryMaterials.TREE_TEXTURES. */
const TREE_FILES = ["twig_diff", "twig_alpha", "twig_nor_gl", "bark_diff", "bark_nor_gl"].map(
  (n) => `${FIR}${n}_1k.jpg`,
);

const MODEL_OF: Partial<Record<SceneryKind, string>> = {
  rock: "rock_09",
  boulder: "rock_09",
  bush: "shrub_03",
  deadTree: "dead_tree",
};

/** A status the server may answer differently in a moment (every other error status is a definite miss). Here, not in
 *  AssetLibrary: the Prefetcher is in the boot bundle and must not pull in the glTF loaders. */
export const isTransientStatus = (status: number): boolean => status >= 500 || status === 408 || status === 429;

/** x.hdr -> x.ibl (Environment.skyEnvUrl), null for another extension. */
const bakedSky = (hdr: string): string | null => (/\.hdr$/i.test(hdr) ? hdr.replace(/\.hdr$/i, ".ibl") : null);

/**
 * Every URL a race on `map` fetches, without duplicates, in the order the load needs them (sky, ground, scenery, city).
 * The sky is the baked `.ibl` when the theme's HDR has a baked name (the `.hdr` is a fallback the race fetches only when
 * the `.ibl` is missing, so it is not listed); a theme with a non-.hdr file lists that file. `g` is reserved for graphics
 * keys that change the file set (today every texture is a 1k file in all presets, so it has no effect).
 */
export function mapAssets(map: MapDefinition, g: GraphicsConfig): string[] {
  void g;
  const out = new Set<string>();
  const env = map.theme.envFile;
  if (env) out.add(bakedSky(env) ?? env);
  const [a, b] = SURFACE_SETS[map.terrain.surface];
  for (const n of ["asphalt_02", a, b]) for (const u of textureSet(n)) out.add(u);
  if (map.scenery.length > 0 || map.city) for (const u of TREE_FILES) out.add(u);
  for (const rule of map.scenery) {
    const m = MODEL_OF[rule.kind];
    if (m && rule.density > 0) out.add(`${MODELS}${m}.glb`);
  }
  if (map.city) for (const n of CITY_SETS) for (const u of textureSet(n)) out.add(u);
  return [...out];
}

/** Race-wide files (every map): none today, cars/weapons/effects are procedural. Kept so the prefetcher has one hook. */
export function commonAssets(): string[] {
  return [];
}

/**
 * How the prefetcher fetches a file. "buffer": the race reads the bytes itself (`AssetLibrary.fetchBuffer`: models, tree
 * textures, textures behind `assets.preload`), so they are kept in the library and the race never asks twice.
 * "http": the race re-requests the file through the browser (sky `.ibl` via fetch, `new Texture(url)` second request or
 * unknown), so only the HTTP cache is warmed and no bytes are kept in memory.
 */
export function prefetchMode(url: string): "buffer" | "http" {
  return /\.glb$/i.test(url) || url.startsWith(TEX) ? "buffer" : "http";
}

/** Self-check for the unit suite: manifests are non-empty, duplicate-free, same-origin paths; every map has a sky
 *  and its ground textures; rock/bush/dead-tree maps list their GLBs; city maps list the city sets. Returns problems. */
export function checkMapAssets(maps: readonly MapDefinition[], g: GraphicsConfig): string[] {
  const problems: string[] = [];
  for (const map of maps) {
    const list = mapAssets(map, g);
    if (list.length === 0) problems.push(`${map.id}: empty manifest`);
    if (new Set(list).size !== list.length) problems.push(`${map.id}: duplicate urls`);
    for (const u of list) if (!u.startsWith("/assets/")) problems.push(`${map.id}: ${u} is not under /assets/`);
    const env = map.theme.envFile;
    if (env && !list.includes(bakedSky(env) ?? env)) problems.push(`${map.id}: sky missing`);
    if (!list.includes(`${TEX}asphalt_02/asphalt_02_diff_1k.jpg`)) problems.push(`${map.id}: road texture missing`);
    if (map.city && !list.includes(`${TEX}red_brick_03/red_brick_03_diff_1k.jpg`))
      problems.push(`${map.id}: city textures missing`);
    for (const rule of map.scenery) {
      const m = MODEL_OF[rule.kind];
      if (m && rule.density > 0 && !list.includes(`${MODELS}${m}.glb`)) problems.push(`${map.id}: ${m}.glb missing`);
    }
  }
  return problems;
}
