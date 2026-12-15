// Set pieces (MapDefinition.setPieces): the hand-placed props of a map (a mining town, a station, a trestle, the stubs of a broken
// bridge, the rails). Browser only (never built headless). The geometry is pure (setPieceGeometry.ts): one merged triangle soup per
// surface look, so a map costs one mesh and one plain PBR material per look (no varyings added, no textures, no shadow casters:
// the pieces are lit by the sky and the sun like the terrain). The solid ones also exist as obstacles (track/setPieces.ts).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { MapDefinition, SetPieceMaterial } from "../maps/types";
import { buildSetPieceSoups } from "./setPieceGeometry";

/** Albedo, roughness and metalness of each look (late-afternoon friendly: warm and a little weathered). */
const LOOKS: Record<SetPieceMaterial, { color: [number, number, number]; rough: number; metal: number }> = {
  wood: { color: [0.46, 0.31, 0.19], rough: 0.9, metal: 0 },
  darkWood: { color: [0.2, 0.14, 0.1], rough: 0.92, metal: 0 },
  // a tunnel mouth's inside: the stone below in less and less daylight (a stepped fade into the dark)
  shade1: { color: [0.25, 0.225, 0.2], rough: 1, metal: 0 },
  shade2: { color: [0.13, 0.117, 0.104], rough: 1, metal: 0 },
  shade3: { color: [0.065, 0.059, 0.052], rough: 1, metal: 0 },
  shade4: { color: [0.032, 0.029, 0.026], rough: 1, metal: 0 },
  soot: { color: [0.012, 0.011, 0.01], rough: 1, metal: 0 },
  stone: { color: [0.5, 0.45, 0.4], rough: 0.95, metal: 0 },
  plaster: { color: [0.72, 0.62, 0.5], rough: 0.9, metal: 0 },
  roofRed: { color: [0.45, 0.16, 0.1], rough: 0.85, metal: 0 },
  roofTin: { color: [0.42, 0.44, 0.45], rough: 0.5, metal: 0.6 },
  steel: { color: [0.32, 0.34, 0.37], rough: 0.45, metal: 0.8 },
  rust: { color: [0.42, 0.2, 0.1], rough: 0.7, metal: 0.4 },
  concrete: { color: [0.55, 0.54, 0.51], rough: 0.92, metal: 0 },
  gravel: { color: [0.24, 0.22, 0.2], rough: 1, metal: 0 }, // ballast: darker than the ground, so the bed reads
  paint: { color: [0.75, 0.62, 0.15], rough: 0.6, metal: 0 },
  glass: { color: [0.06, 0.08, 0.1], rough: 0.08, metal: 0.6 },
  trim: { color: [0.82, 0.8, 0.74], rough: 0.7, metal: 0 },
};

export interface SetPieceRender {
  readonly meshes: readonly Mesh[];
  /** Triangles drawn (the sum of every look). */
  readonly triangles: number;
  dispose(): void;
}

/** Builds the meshes of a map's set pieces, or null when it has none. `ground`: the terrain / road height under a point. */
export function buildSetPieces(
  scene: Scene,
  map: Pick<MapDefinition, "id" | "setPieces">,
  ground: (x: number, z: number) => number,
): SetPieceRender | null {
  const specs = map.setPieces;
  if (!specs || specs.length === 0) return null;
  const soups = buildSetPieceSoups(specs, ground);
  const meshes: Mesh[] = [];
  const mats: PBRMaterial[] = [];
  let triangles = 0;
  for (const [look, soup] of soups) {
    if (soup.triangles === 0) continue;
    const v = LOOKS[look];
    const mat = new PBRMaterial(`setpiece-${map.id}-${look}`, scene);
    mat.albedoColor = new Color3(v.color[0], v.color[1], v.color[2]);
    mat.roughness = v.rough;
    mat.metallic = v.metal;
    mat.backFaceCulling = true;
    mats.push(mat);
    const mesh = new Mesh(`setpieces-${map.id}-${look}`, scene);
    const vd = new VertexData();
    vd.positions = soup.positions;
    vd.normals = soup.normals;
    vd.indices = soup.indices;
    vd.applyToMesh(mesh);
    mesh.material = mat;
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.alwaysSelectAsActiveMesh = false;
    mesh.freezeWorldMatrix();
    mesh.doNotSyncBoundingInfo = true;
    meshes.push(mesh);
    triangles += soup.triangles;
  }
  return {
    meshes,
    triangles,
    dispose(): void {
      for (const m of meshes) m.dispose();
      for (const m of mats) m.dispose();
    },
  };
}
