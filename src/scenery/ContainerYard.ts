// ContainerYard: draws the stacked shipping containers of a Container Port map (CitySpec.containers) and its harbour decor
// (quay gantry cranes, the gantries over the canyons, ships, parked straddle carriers). Browser only (never built headless).
// Called by CityRender's build with its `register` (bounds, visibility distance, shadow-caster queue, stats) and its PBR factory.
//  - containers: ONE merged mesh per 80 m chunk (vertex colours from the block palette, UVs for the corrugation normal map), one
//    PBR material with the rib normal map: 3 draw calls in a typical view, ~20k triangles in the camera's range;
//  - decor: one merged vertex-coloured mesh per chunk (steel paint, hulls, deck loads), a second material.
// No texture files: the rib normal map is generated in code (containerMesh.ribNormalMap).
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { Scene } from "@babylonjs/core/scene";
import type { CityContainers } from "../maps/types";
import type { ContainerBay } from "../track/containerYard";
import { containerChunks, ribNormalMap } from "./containerMesh";
import { Soup } from "./CityGeometry";
import { buildCanyonGantry, buildQuayCrane, buildShip, buildStraddleCarrier } from "./ContainerDecor";

/** Visible distance (m at drawDistance 1). */
const VISIBLE = { containers: 650, decor: 1100 } as const;
const CHUNK = 80;
const DECOR_CHUNK = 160;

export interface ContainerYardContext {
  scene: Scene;
  bays: readonly ContainerBay[];
  spec: CityContainers;
  /** Ground height under a point. */
  ground: (x: number, z: number) => number;
  /** Water level of the map (ships float on it), or undefined. */
  waterLevel: number | undefined;
  pause: () => Promise<void>;
  pbr: (name: string, color: [number, number, number], roughness: number, metallic?: number) => PBRMaterial;
  /** Registers a texture the caller disposes with the city. */
  ownTexture: (t: Texture) => void;
  register: (mesh: Mesh, visible: number, shadow: boolean, tris: number) => Mesh;
  /** Low texture preset: no rib normal map. */
  low: boolean;
  progress?: (f: number) => void;
}

export interface ContainerYardRender {
  stats(): { containers: number; meshes: number; triangles: number };
}

export async function buildContainerYard(ctx: ContainerYardContext): Promise<ContainerYardRender> {
  const { scene, bays, spec } = ctx;
  let meshes = 0;
  let triangles = 0;
  let containers = 0;

  // ---------------------------------------------------------------- containers
  const mat = ctx.pbr("containerMat", [1, 1, 1], 0.5, 0.3);
  mat.environmentIntensity = 0.9;
  if (!ctx.low) {
    const bump = RawTexture.CreateRGBATexture(
      ribNormalMap(),
      16,
      4,
      scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    bump.wrapU = Texture.WRAP_ADDRESSMODE;
    bump.wrapV = Texture.WRAP_ADDRESSMODE;
    bump.name = "containerRibs";
    ctx.ownTexture(bump);
    mat.bumpTexture = bump;
    mat.bumpTexture.level = 0.9;
  }
  const chunks = containerChunks(bays, CHUNK);
  let k = 0;
  for (const [id, d] of chunks) {
    if (k++ % 4 === 0) await ctx.pause();
    ctx.progress?.(0.5 * (k / chunks.size));
    const m = new Mesh(`containers_${id}`, scene);
    const vd = new VertexData();
    vd.positions = d.positions;
    vd.normals = d.normals;
    vd.uvs = d.uvs;
    vd.colors = d.colors;
    vd.indices = d.indices;
    vd.applyToMesh(m);
    m.material = mat;
    m.receiveShadows = true;
    m.freezeWorldMatrix();
    ctx.register(m, VISIBLE.containers, true, d.indices.length / 3);
    meshes++;
    triangles += d.indices.length / 3;
    containers += d.containers;
  }

  // ---------------------------------------------------------------- decor: cranes, ships, straddle carriers
  const soups = new Map<string, Soup>();
  const soupAt = (x: number, z: number): Soup => {
    const key = `${Math.floor(x / DECOR_CHUNK)},${Math.floor(z / DECOR_CHUNK)}`;
    let s = soups.get(key);
    if (!s) soups.set(key, (s = new Soup()));
    return s;
  };
  for (const c of spec.cranes ?? []) {
    const y = ctx.ground(c.x, c.z);
    if (c.kind === "quay") buildQuayCrane(soupAt(c.x, c.z), c.x, c.z, y, c.heading);
    else buildCanyonGantry(soupAt(c.x, c.z), c.x, c.z, y, c.heading, c.halfSpan ?? 10.5);
  }
  const water = ctx.waterLevel ?? 0;
  let shipNo = 0;
  for (const sh of spec.ships ?? []) {
    buildShip(soupAt(sh.x, sh.z), sh.x, sh.z, water, sh.heading, sh.length, sh.beam, sh.hull, 0x5eed + shipNo++ * 977);
  }
  for (const c of spec.carriers ?? []) {
    const y = ctx.ground(c.x, c.z);
    buildStraddleCarrier(soupAt(c.x, c.z), c.x, c.z, y, c.heading, c.loaded ? [0.18, 0.3, 0.5] : null);
  }
  if (soups.size > 0) {
    await ctx.pause();
    const steel = ctx.pbr("containerDecorMat", [1, 1, 1], 0.55, 0.35);
    steel.environmentIntensity = 0.9;
    for (const [id, s] of soups) {
      const m = new Mesh(`containerDecor_${id}`, scene);
      const vd = new VertexData();
      vd.positions = s.pos;
      vd.normals = s.nor;
      vd.colors = s.col;
      vd.indices = s.idx;
      vd.applyToMesh(m);
      m.material = steel;
      m.receiveShadows = true;
      m.freezeWorldMatrix();
      ctx.register(m, VISIBLE.decor, true, s.triangles);
      meshes++;
      triangles += s.triangles;
    }
  }
  return { stats: () => ({ containers, meshes, triangles }) };
}
