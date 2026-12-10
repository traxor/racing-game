// Downloads the third-party CC0 assets (all from Poly Haven, https://polyhaven.com, licence CC0)
// into public/assets/ (the source models into assets-src/, which is not deployed). Re-runnable: existing files are
// skipped. Run: node scripts/fetch-assets.mjs
// The files are committed to the repo; this script documents where they came from. Downloaded sky HDRs
// are peak-clamped (scripts/clamp-hdr.mjs) so a fresh fetch matches the committed files.
import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { clampHdrFile } from "./clamp-hdr.mjs";

const API = "https://api.polyhaven.com/files/";
const OUT = "public/assets";
/** source-only files (never loaded by the game, so kept out of public/ and the deploy) */
const SRC_OUT = "assets-src";

/** [asset id, kind, maps or resolution, target folder (under OUT, or under SRC_OUT for kind "gltf")] */
const TEXTURE_MAPS = ["Diffuse", "nor_gl", "arm"];
const ASSETS = [
  // tree card textures (the fir model itself is millions of polygons; we only use its textures)
  {
    id: "fir_tree_01",
    kind: "modelMaps",
    maps: ["twig_diff", "twig_alpha", "twig_nor_gl", "bark_diff", "bark_nor_gl"],
    dir: "textures/fir",
  },
  // small models (simplified afterwards by scripts/simplify-models.mjs)
  { id: "rock_09", kind: "gltf", dir: "models/rock_09" },
  { id: "shrub_03", kind: "gltf", dir: "models/shrub_03" },
  { id: "dead_tree_trunk", kind: "gltf", dir: "models/dead_tree_trunk" },
  // ground / road PBR textures
  { id: "forrest_ground_01", kind: "texture", dir: "textures/forrest_ground_01" },
  { id: "aerial_grass_rock", kind: "texture", dir: "textures/aerial_grass_rock" },
  { id: "red_laterite_soil_stones", kind: "texture", dir: "textures/red_laterite_soil_stones" },
  { id: "rocky_terrain_02", kind: "texture", dir: "textures/rocky_terrain_02" },
  { id: "asphalt_02", kind: "texture", dir: "textures/asphalt_02" },
  // alpine (Frostline Pass, docs/PLAN-v8-snow.md WP5): powdery snow for flat ground, a grey cliff face for the steep slopes
  { id: "snow_02", kind: "texture", dir: "textures/snow_02" },
  { id: "cliff_side", kind: "texture", dir: "textures/cliff_side" },
  // city toolkit: paving slabs + worn concrete (sidewalks / plazas), facade walls (docs/PLAN-v3-maps.md WP4)
  { id: "concrete_pavers_02", kind: "texture", dir: "textures/concrete_pavers_02" },
  { id: "concrete_floor_worn_001", kind: "texture", dir: "textures/concrete_floor_worn_001" },
  { id: "red_brick_03", kind: "texture", dir: "textures/red_brick_03" },
  { id: "grey_plaster_02", kind: "texture", dir: "textures/grey_plaster_02" },
  // skies
  { id: "kloofendal_48d_partly_cloudy_puresky", kind: "hdri", res: "2k", dir: "env" },
  { id: "qwantani_dusk_2_puresky", kind: "hdri", res: "2k", dir: "env" },
  { id: "hilly_terrain_01_puresky", kind: "hdri", res: "2k", dir: "env" }, // Canal Quarter golden hour
  { id: "kloppenheim_07_puresky", kind: "hdri", res: "2k", dir: "env" }, // night (WP6b)
  { id: "snow_field", kind: "hdri", res: "2k", dir: "env" }, // Frostline Pass: soft overcast snow morning
];

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function download(url, path) {
  if (await exists(path)) return 0;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buf);
  return buf.length;
}

let total = 0;
for (const a of ASSETS) {
  const files = await (await fetch(API + a.id)).json();
  const jobs = [];
  if (a.kind === "texture" || a.kind === "modelMaps") {
    for (const m of a.kind === "texture" ? TEXTURE_MAPS : a.maps) {
      const f = files[m]?.["1k"]?.jpg;
      if (!f) throw new Error(`${a.id}: no 1k jpg for ${m}`);
      jobs.push([f.url, join(OUT, a.dir, f.url.split("/").pop())]);
    }
  } else if (a.kind === "gltf") {
    const g = files.gltf["1k"].gltf;
    jobs.push([g.url, join(SRC_OUT, a.dir, g.url.split("/").pop())]);
    for (const [rel, inc] of Object.entries(g.include)) jobs.push([inc.url, join(SRC_OUT, a.dir, rel)]);
  } else if (a.kind === "hdri") {
    const h = files.hdri[a.res].hdr;
    jobs.push([h.url, join(OUT, a.dir, h.url.split("/").pop())]);
  }
  for (const [url, path] of jobs) {
    const n = await download(url, path);
    total += n;
    // Sky HDRs: the sun disc reaches tens of thousands, which overflows half-float cubemaps (NaN IBL
    // on WebGPU). Clamp right after the download so a re-fetch reproduces the committed files.
    if (n && a.kind === "hdri") clampHdrFile(path);
    console.log(`${n ? "got " : "have"} ${path}${n ? ` (${(n / 1e6).toFixed(2)} MB)` : ""}`);
  }
}
console.log(`downloaded ${(total / 1e6).toFixed(1)} MB`);
