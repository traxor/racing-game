// Materials and generated textures for the scenery (browser only).
//  - tree atlas: fir twig sheet (RGB from twig_diff, alpha from twig_alpha) in the left half and the
//    bark in the right half of one RGBA texture, so a whole tree (trunk + needle cards) is ONE draw
//    call with alpha testing. A matching normal-map atlas goes with it.
//  - grass tuft: drawn on a canvas.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import type { AssetLibrary } from "../assets/AssetLibrary";
import { makeRng } from "./MeshData";

const FIR = "/assets/textures/fir/fir_tree_01_";
export const TREE_TEXTURES = [`${FIR}twig_diff_1k.jpg`, `${FIR}twig_alpha_1k.jpg`, `${FIR}twig_nor_gl_1k.jpg`, `${FIR}bark_diff_1k.jpg`, `${FIR}bark_nor_gl_1k.jpg`];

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

async function buildAtlas(assets: AssetLibrary): Promise<Atlas | null> {
  const S = 1024;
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

/** Procedural grass tuft: ~30 tapered curved blades, RGBA with the colour dilated into transparent texels. */
function buildGrassPixels(): Uint8Array {
  const S = 256;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const rnd = makeRng(4242);
  ctx.clearRect(0, 0, S, S);
  for (let i = 0; i < 34; i++) {
    const x0 = S * (0.12 + 0.76 * rnd());
    const h = S * (0.45 + 0.5 * rnd());
    const lean = (rnd() - 0.5) * S * 0.45;
    const w = 5 + rnd() * 6;
    const g = 90 + Math.floor(rnd() * 90);
    const grad = ctx.createLinearGradient(0, S, 0, S - h);
    grad.addColorStop(0, `rgb(${Math.floor(g * 0.35)},${Math.floor(g * 0.55)},${Math.floor(g * 0.15)})`);
    grad.addColorStop(1, `rgb(${Math.floor(g * 0.85)},${Math.floor(g * 1.05)},${Math.floor(g * 0.35)})`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(x0 - w, S);
    ctx.quadraticCurveTo(x0 - w * 0.4 + lean * 0.3, S - h * 0.55, x0 + lean, S - h);
    ctx.quadraticCurveTo(x0 + w * 0.4 + lean * 0.3, S - h * 0.55, x0 + w, S);
    ctx.closePath();
    ctx.fill();
  }
  const img = ctx.getImageData(0, 0, S, S).data;
  const out = new Uint8Array(S * S * 4);
  for (let i = 0; i < img.length; i += 4) {
    const a = img[i + 3]!;
    // alpha is binarised-ish for alpha testing; transparent texels get the average blade colour so mips don't go dark
    out[i] = a > 8 ? img[i]! : 70;
    out[i + 1] = a > 8 ? img[i + 1]! : 105;
    out[i + 2] = a > 8 ? img[i + 2]! : 35;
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
  grass: PBRMaterial;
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

export async function createSceneryMaterials(scene: Scene, assets: AssetLibrary): Promise<SceneryMaterials> {
  const atlas = await assets.memo("treeAtlas", () => buildAtlas(assets));
  const grassPixels = await assets.memo("grassPixels", () => Promise.resolve(buildGrassPixels()));
  if (scene.isDisposed) throw new Error("scene disposed");

  let colorTex: RawTexture | null = null;
  let normalTex: RawTexture | null = null;
  if (atlas) {
    colorTex = RawTexture.CreateRGBATexture(atlas.color, atlas.width, atlas.height, scene, true, true, Texture.TRILINEAR_SAMPLINGMODE);
    normalTex = RawTexture.CreateRGBATexture(atlas.normal, atlas.width, atlas.height, scene, true, true, Texture.TRILINEAR_SAMPLINGMODE);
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

  const cactus = pbr(scene, "cactusMat", [0.18, 0.34, 0.14], 0.65);
  cactus.backFaceCulling = true;

  const grass = pbr(scene, "grassMat", [1, 1, 1], 0.95);
  const gt = RawTexture.CreateRGBATexture(grassPixels, 256, 256, scene, true, true, Texture.TRILINEAR_SAMPLINGMODE);
  gt.hasAlpha = true;
  gt.wrapU = Texture.CLAMP_ADDRESSMODE;
  gt.wrapV = Texture.CLAMP_ADDRESSMODE;
  gt.anisotropicFilteringLevel = 4;
  grass.albedoTexture = gt;
  grass.useAlphaFromAlbedoTexture = true;
  grass.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
  grass.alphaCutOff = 0.4;
  grass.twoSidedLighting = false;

  const rockFallback = pbr(scene, "rockFallbackMat", [0.38, 0.35, 0.32], 0.9);
  rockFallback.backFaceCulling = true;
  const bushFallback = pbr(scene, "bushFallbackMat", [0.12, 0.28, 0.1], 0.9);
  bushFallback.backFaceCulling = true;

  return { conifer, broadleaf, deadTree, coniferFar, broadleafFar, cactus, grass, rockFallback, bushFallback, atlasMissing: !atlas };
}
