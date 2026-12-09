// Turns the Poly Haven source models in assets-src/models/* (kept out of public/, so they are never deployed) into
// game-ready GLBs in public/assets/models/. Reproducible: node scripts/simplify-models.mjs
// Steps per model: (optional) keep one node, flatten, weld, meshopt simplify to a triangle budget,
// resize textures, prune, write .glb. Source licence: CC0 (Poly Haven).
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, flatten, join, prune, simplify, textureCompress, weld } from "@gltf-transform/functions";
import { MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";

const SRC = "assets-src/models";
const OUT = "public/assets/models";

/** target = triangle budget, texture = max texture side in px, keep = node names to keep (all if absent) */
const MODELS = [
  { src: "rock_09/rock_09_1k.gltf", out: "rock_09.glb", target: 2200, texture: 512 },
  { src: "shrub_03/shrub_03_1k.gltf", out: "shrub_03.glb", target: 2800, texture: 512, keep: ["shrub_03_a"] },
  { src: "dead_tree_trunk/dead_tree_trunk_1k.gltf", out: "dead_tree.glb", target: 3000, texture: 512 },
];

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
await MeshoptSimplifier.ready;

function triCount(doc) {
  let n = 0;
  for (const mesh of doc.getRoot().listMeshes())
    for (const p of mesh.listPrimitives()) n += (p.getIndices()?.getCount() ?? p.getAttribute("POSITION").getCount()) / 3;
  return n;
}

for (const m of MODELS) {
  const doc = await io.read(`${SRC}/${m.src}`);
  const before = triCount(doc);
  if (m.keep) {
    for (const node of doc.getRoot().listNodes()) if (!m.keep.includes(node.getName())) node.dispose();
    for (const node of doc.getRoot().listNodes()) if (m.keep.includes(node.getName())) node.setTranslation([0, 0, 0]);
  }
  for (const mat of doc.getRoot().listMaterials()) mat.setAlphaMode("OPAQUE"); // sources are JPEG: no alpha channel
  await doc.transform(
    prune(),
    flatten(),
    join(),
    weld(),
  );
  const now = triCount(doc);
  const ratio = Math.min(1, m.target / now);
  await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.02, lockBorder: false }));
  await doc.transform(
    textureCompress({ encoder: sharp, resize: [m.texture, m.texture], quality: 82 }),
    dedup(),
    prune(),
  );
  await io.write(`${OUT}/${m.out}`, doc);
  console.log(`${m.out}: ${before} -> ${triCount(doc)} tris`);
}
