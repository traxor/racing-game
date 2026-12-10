// Materials and generated textures for the scenery (browser only).
//  - tree atlas: fir twig sheet (RGB from twig_diff, alpha from twig_alpha) in the left half and the
//    bark in the right half of one RGBA texture, so a whole tree (trunk + needle cards) is ONE draw
//    call with alpha testing. A matching normal-map atlas goes with it.
//  - plants atlas: grass (short / tall / flowered), fern fronds and dry scrub drawn on one canvas, one
//    material for all low plants.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import type { AssetLibrary } from "../assets/AssetLibrary";
import type { MapDefinition } from "../maps/types";
import type { TextureQuality } from "../app/GraphicsConfig";
import { makeRng } from "./MeshData";

const FIR = "/assets/textures/fir/fir_tree_01_";
export const TREE_TEXTURES = [
  `${FIR}twig_diff_1k.jpg`,
  `${FIR}twig_alpha_1k.jpg`,
  `${FIR}twig_nor_gl_1k.jpg`,
  `${FIR}bark_diff_1k.jpg`,
  `${FIR}bark_nor_gl_1k.jpg`,
];

async function decode(assets: AssetLibrary, url: string, size: number): Promise<Uint8ClampedArray | null> {
  const buf = await assets.fetchBuffer(url);
  if (!buf) return null;
  const bmp = await createImageBitmap(new Blob([buf]));
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(bmp, 0, 0, size, size);
  bmp.close();
  return ctx.getImageData(0, 0, size, size).data;
}

interface Atlas {
  color: Uint8Array;
  normal: Uint8Array;
  width: number;
  height: number;
}

async function buildAtlas(assets: AssetLibrary, S: number): Promise<Atlas | null> {
  const [twig, alpha, twigN, bark, barkN] = await Promise.all(TREE_TEXTURES.map((u) => decode(assets, u, S)));
  if (!twig || !alpha || !twigN || !bark || !barkN) return null;
  const W = S * 2;
  const color = new Uint8Array(W * S * 4);
  const normal = new Uint8Array(W * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const src = (y * S + x) * 4;
      const l = (y * W + x) * 4;
      const r = (y * W + S + x) * 4;
      color[l] = twig[src]!;
      color[l + 1] = twig[src + 1]!;
      color[l + 2] = twig[src + 2]!;
      color[l + 3] = alpha[src]!;
      normal[l] = twigN[src]!;
      normal[l + 1] = twigN[src + 1]!;
      normal[l + 2] = twigN[src + 2]!;
      normal[l + 3] = 255;
      color[r] = bark[src]!;
      color[r + 1] = bark[src + 1]!;
      color[r + 2] = bark[src + 2]!;
      color[r + 3] = 255;
      normal[r] = barkN[src]!;
      normal[r + 1] = barkN[src + 1]!;
      normal[r + 2] = barkN[src + 2]!;
      normal[r + 3] = 255;
    }
  }
  return { color, normal, width: W, height: S };
}

type RGB = [number, number, number];

/** Tapered curved blades drawn into a 256 x 256 cell (origin bottom centre of the cell). */
function drawBlades(
  ctx: CanvasRenderingContext2D,
  rnd: () => number,
  o: { count: number; h: [number, number]; w: [number, number]; lean: number; dark: RGB; light: RGB; vary: number },
): void {
  const S = 256;
  for (let i = 0; i < o.count; i++) {
    const x0 = S * (0.12 + 0.76 * rnd());
    const h = S * (o.h[0] + (o.h[1] - o.h[0]) * rnd());
    const lean = (rnd() - 0.5) * S * o.lean;
    const w = o.w[0] + rnd() * (o.w[1] - o.w[0]);
    const k = 1 - o.vary + o.vary * 2 * rnd();
    const c = (rgb: RGB): string =>
      `rgb(${Math.min(255, Math.floor(rgb[0] * k))},${Math.min(255, Math.floor(rgb[1] * k))},${Math.min(255, Math.floor(rgb[2] * k))})`;
    const grad = ctx.createLinearGradient(0, S, 0, S - h);
    grad.addColorStop(0, c(o.dark));
    grad.addColorStop(1, c(o.light));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(x0 - w, S);
    ctx.quadraticCurveTo(x0 - w * 0.4 + lean * 0.3, S - h * 0.55, x0 + lean, S - h);
    ctx.quadraticCurveTo(x0 + w * 0.4 + lean * 0.3, S - h * 0.55, x0 + w, S);
    ctx.closePath();
    ctx.fill();
  }
}

const FLOWER_COLOURS: RGB[] = [
  [242, 240, 232],
  [248, 212, 64],
  [236, 112, 160],
  [156, 112, 224],
  [232, 92, 52],
];

function drawFlowers(ctx: CanvasRenderingContext2D, rnd: () => number, count: number): void {
  const S = 256;
  for (let i = 0; i < count; i++) {
    const x = S * (0.15 + 0.7 * rnd());
    const y = S * (0.12 + 0.35 * rnd());
    ctx.strokeStyle = "rgb(60,110,35)";
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(x + (rnd() - 0.5) * 20, S);
    ctx.quadraticCurveTo(x, S - (S - y) * 0.5, x, y);
    ctx.stroke();
    const col = FLOWER_COLOURS[Math.floor(rnd() * FLOWER_COLOURS.length)]!;
    const r = 7 + rnd() * 4;
    ctx.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
    for (let p = 0; p < 6; p++) {
      const a = (p / 6) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * r * 0.9, y + Math.sin(a) * r * 0.9, r * 0.62, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = col[1] > 200 && col[2] < 100 ? "rgb(200,120,30)" : "rgb(250,205,60)";
    ctx.beginPath();
    ctx.arc(x, y, r * 0.45, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawFern(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  const S = 256;
  const rib = (t: number): [number, number] => [S * (0.5 + 0.04 * Math.sin(t * 3)), S * (0.985 - 0.95 * t)];
  ctx.strokeStyle = "rgb(40,85,28)";
  ctx.lineWidth = 5;
  ctx.beginPath();
  for (let i = 0; i <= 20; i++) {
    const [x, y] = rib(i / 20);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  const leaflets = 17;
  for (let i = 1; i < leaflets; i++) {
    const t = i / leaflets;
    const [x, y] = rib(t);
    const len = S * 0.46 * Math.sin(Math.min(1, 0.2 + t * 1.3) * Math.PI * 0.5) * (1 - t * 0.55);
    const g = 70 + rnd() * 50 + t * 40;
    ctx.fillStyle = `rgb(${Math.floor(g * 0.45)},${Math.floor(g * 1.05)},${Math.floor(g * 0.3)})`;
    for (const sgn of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(x, y + 4);
      ctx.quadraticCurveTo(x + sgn * len * 0.55, y - len * 0.1, x + sgn * len, y - len * 0.42);
      ctx.quadraticCurveTo(x + sgn * len * 0.5, y - len * 0.18, x, y - 7);
      ctx.closePath();
      ctx.fill();
    }
  }
}

/** The plants atlas: 4 x 2 cells of `cell` pixels (see PLANT_CELL in TreeGeometry). RGBA, colour dilated into
 *  transparent texels (per cell average) so mips and filtering do not darken the edges. */
function buildPlantPixels(cell: number): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = cell * 4;
  canvas.height = cell * 2;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const rnd = makeRng(4242);
  const paint = (idx: number, draw: () => void): void => {
    ctx.save();
    ctx.setTransform(cell / 256, 0, 0, cell / 256, (idx % 4) * cell, Math.floor(idx / 4) * cell);
    ctx.beginPath();
    ctx.rect(0, 0, 256, 256);
    ctx.clip();
    draw();
    ctx.restore();
  };
  paint(0, () =>
    drawBlades(ctx, rnd, {
      count: 40,
      h: [0.32, 0.62],
      w: [5, 9],
      lean: 0.4,
      dark: [34, 56, 14],
      light: [98, 128, 40],
      vary: 0.3,
    }),
  );
  paint(1, () =>
    drawBlades(ctx, rnd, {
      count: 34,
      h: [0.55, 0.97],
      w: [3.5, 6.5],
      lean: 0.55,
      dark: [44, 66, 18],
      light: [150, 170, 62],
      vary: 0.28,
    }),
  );
  paint(2, () => {
    drawBlades(ctx, rnd, {
      count: 22,
      h: [0.28, 0.5],
      w: [5, 8],
      lean: 0.35,
      dark: [34, 58, 16],
      light: [96, 128, 42],
      vary: 0.25,
    });
    drawFlowers(ctx, rnd, 9);
  });
  paint(3, () => drawFern(ctx, rnd));
  paint(4, () => {
    drawBlades(ctx, rnd, {
      count: 46,
      h: [0.35, 0.95],
      w: [2.6, 5],
      lean: 0.7,
      dark: [88, 72, 40],
      light: [214, 188, 118],
      vary: 0.3,
    });
    ctx.strokeStyle = "rgb(96,74,46)";
    ctx.lineWidth = 3;
    for (let i = 0; i < 5; i++) {
      const x = 256 * (0.2 + 0.6 * rnd());
      const top = 256 * (0.25 + 0.4 * rnd());
      ctx.beginPath();
      ctx.moveTo(x, 256);
      ctx.quadraticCurveTo(x + (rnd() - 0.5) * 50, 256 - (256 - top) * 0.5, x + (rnd() - 0.5) * 70, top);
      ctx.stroke();
    }
  });
  const W = canvas.width;
  const H = canvas.height;
  const img = ctx.getImageData(0, 0, W, H).data;
  const out = new Uint8Array(W * H * 4);
  const avg = new Float64Array(8 * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (img[i + 3]! < 128) continue;
      const c = Math.floor(x / cell) + 4 * Math.floor(y / cell);
      avg[c * 4]! += img[i]!;
      avg[c * 4 + 1]! += img[i + 1]!;
      avg[c * 4 + 2]! += img[i + 2]!;
      avg[c * 4 + 3]! += 1;
    }
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const a = img[i + 3]!;
      const c = Math.floor(x / cell) + 4 * Math.floor(y / cell);
      const n = Math.max(avg[c * 4 + 3]!, 1);
      out[i] = a > 8 ? img[i]! : avg[c * 4]! / n;
      out[i + 1] = a > 8 ? img[i + 1]! : avg[c * 4 + 1]! / n;
      out[i + 2] = a > 8 ? img[i + 2]! : avg[c * 4 + 2]! / n;
      out[i + 3] = a;
    }
  return out;
}

export interface SceneryMaterials {
  conifer: PBRMaterial;
  broadleaf: PBRMaterial;
  deadTree: PBRMaterial;
  coniferFar: PBRMaterial;
  broadleafFar: PBRMaterial;
  cactus: PBRMaterial;
  /** White: trunk and leaves are coloured by vertex colours. */
  birch: PBRMaterial;
  birchFar: PBRMaterial;
  /** Every low plant (grass, tall grass, flowers, fern, scrub): one atlas, one draw call per chunk and kind. */
  plants: PBRMaterial;
  /** Fallbacks used when the GLB models are missing. */
  rockFallback: PBRMaterial;
  bushFallback: PBRMaterial;
  /** True when the tree atlas could not be built (cards fall back to flat-coloured materials). */
  atlasMissing: boolean;
}

function pbr(scene: Scene, name: string, color: [number, number, number], roughness: number): PBRMaterial {
  const m = new PBRMaterial(name, scene);
  m.albedoColor = new Color3(...color);
  m.metallic = 0;
  m.roughness = roughness;
  m.environmentIntensity = 1;
  m.backFaceCulling = false;
  return m;
}

export interface SceneryMaterialOptions {
  surface: MapDefinition["terrain"]["surface"];
  textureQuality: TextureQuality;
}

export async function createSceneryMaterials(
  scene: Scene,
  assets: AssetLibrary,
  options: SceneryMaterialOptions,
): Promise<SceneryMaterials> {
  const low = options.textureQuality === "low";
  const atlasSize = low ? 512 : 1024;
  const plantCell = low ? 128 : 256;
  const atlas = await assets.memo(`treeAtlas${atlasSize}`, () => buildAtlas(assets, atlasSize));
  const plantPixels = await assets.memo(`plantPixels${plantCell}`, () => Promise.resolve(buildPlantPixels(plantCell)));
  if (scene.isDisposed) throw new Error("scene disposed");

  let colorTex: RawTexture | null = null;
  let normalTex: RawTexture | null = null;
  if (atlas) {
    colorTex = RawTexture.CreateRGBATexture(
      atlas.color,
      atlas.width,
      atlas.height,
      scene,
      true,
      true,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    normalTex = RawTexture.CreateRGBATexture(
      atlas.normal,
      atlas.width,
      atlas.height,
      scene,
      true,
      true,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    for (const t of [colorTex, normalTex]) {
      t.wrapU = Texture.CLAMP_ADDRESSMODE;
      t.wrapV = Texture.CLAMP_ADDRESSMODE;
      t.anisotropicFilteringLevel = 4;
    }
    colorTex.hasAlpha = true;
    colorTex.name = "treeAtlas";
  } else {
    console.warn("[Scenery] fir textures missing: trees use flat colour cards");
  }

  const foliage = (name: string, tint: [number, number, number], rough: number): PBRMaterial => {
    const m = pbr(scene, name, tint, rough);
    if (colorTex && normalTex) {
      m.albedoTexture = colorTex;
      m.bumpTexture = normalTex;
      m.bumpTexture.level = 0.7;
      m.useAlphaFromAlbedoTexture = true;
      m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
      m.alphaCutOff = 0.45;
    }
    m.twoSidedLighting = false;
    return m;
  };
  const conifer = foliage("coniferMat", [0.8, 0.92, 0.78], 0.85);
  const broadleaf = foliage("broadleafMat", [1.15, 1.1, 0.55], 0.85);
  const deadTree = foliage("deadTreeMat", [0.7, 0.65, 0.6], 0.95);
  const birch = foliage("birchMat", [1, 1, 1], 0.8);

  const twigDiff = assets.texture(scene, TREE_TEXTURES[0]!);
  const far = (name: string, tint: [number, number, number], tile: number): PBRMaterial => {
    const m = pbr(scene, name, tint, 0.9);
    if (twigDiff) {
      const t = twigDiff.clone();
      t.uScale = tile;
      t.vScale = tile;
      m.albedoTexture = t;
    }
    return m;
  };
  const coniferFar = far("coniferFarMat", [0.5, 0.62, 0.5], 1);
  const broadleafFar = far("broadleafFarMat", [0.95, 0.95, 0.5], 1);
  const birchFar = far("birchFarMat", [1.0, 1.05, 0.62], 1);

  const cactus = pbr(scene, "cactusMat", [0.18, 0.34, 0.14], 0.65);
  cactus.backFaceCulling = true;

  const tint: Record<MapDefinition["terrain"]["surface"], [number, number, number]> = {
    forest: [0.92, 1, 0.82],
    canyon: [1.2, 1, 0.74],
    grassland: [1, 1.02, 0.85],
    city: [1, 1.02, 0.85],
    alpine: [1.32, 1.28, 1.1],
  }; // alpine: frosted, pale straw tufts
  const plants = pbr(scene, "plantsMat", tint[options.surface], 0.95);
  const pt = RawTexture.CreateRGBATexture(
    plantPixels,
    plantCell * 4,
    plantCell * 2,
    scene,
    true,
    true,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  pt.hasAlpha = true;
  pt.name = "plantsAtlas";
  pt.wrapU = Texture.CLAMP_ADDRESSMODE;
  pt.wrapV = Texture.CLAMP_ADDRESSMODE;
  pt.anisotropicFilteringLevel = low ? 2 : 4;
  plants.albedoTexture = pt;
  plants.useAlphaFromAlbedoTexture = true;
  plants.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
  plants.alphaCutOff = 0.4;
  plants.twoSidedLighting = false;

  const rockFallback = pbr(scene, "rockFallbackMat", [0.38, 0.35, 0.32], 0.9);
  rockFallback.backFaceCulling = true;
  const bushFallback = pbr(scene, "bushFallbackMat", [0.12, 0.28, 0.1], 0.9);
  bushFallback.backFaceCulling = true;

  if (options.surface === "alpine") {
    // winter palette: cold dark-green needles, bare-ish brown-grey broadleaf and birch crowns, grey bark
    const wintry = (m: PBRMaterial, c: [number, number, number]): void => {
      m.albedoColor = new Color3(...c);
    };
    wintry(conifer, [0.55, 0.7, 0.66]);
    wintry(coniferFar, [0.4, 0.5, 0.48]);
    wintry(broadleaf, [0.85, 0.74, 0.62]);
    wintry(broadleafFar, [0.7, 0.64, 0.56]);
    wintry(birch, [0.85, 0.78, 0.68]);
    wintry(birchFar, [0.72, 0.68, 0.6]);
    wintry(deadTree, [0.62, 0.6, 0.6]);
    wintry(rockFallback, [0.46, 0.47, 0.5]);
    wintry(bushFallback, [0.3, 0.36, 0.3]);
  }

  return {
    conifer,
    broadleaf,
    deadTree,
    coniferFar,
    broadleafFar,
    cactus,
    birch,
    birchFar,
    plants,
    rockFallback,
    bushFallback,
    atlasMissing: !atlas,
  };
}
