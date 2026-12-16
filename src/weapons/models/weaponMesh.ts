// Babylon side of the weapon models: one Geometry per model part and detail level, built once per scene and shared by
// every car's mount, every pooled projectile and every hazard (meshes share it; nothing is copied). A car's mount mesh
// is a cheap Mesh on that geometry whose sub-mesh `indexCount` is cut to show fewer loaded rounds.
//
// Browser only: the headless sim and the server never import this (the car builds mounts only with a rendering canvas).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Geometry } from "@babylonjs/core/Meshes/geometry";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { MeshBuf } from "../../core/geo/GeoSet";
import type { ModelBuf } from "../../core/geo/flatten";
import type { Detail } from "./shapes";
import { buildHazardModel, buildProjectileModel, buildWeaponModel } from "./weaponModels";
import type {
  HazardDims,
  HazardModelKind,
  ModelPart,
  ProjectileModelKind,
  WeaponModel,
  WeaponModelId,
} from "./weaponModels";

export function vertexDataOf(b: MeshBuf): VertexData {
  const vd = new VertexData();
  vd.positions = new Float32Array(b.pos);
  vd.normals = new Float32Array(b.nor);
  vd.uvs = new Float32Array(b.uv);
  vd.colors = new Float32Array(b.col);
  vd.indices = b.vertexCount > 65535 ? new Uint32Array(b.idx) : new Uint16Array(b.idx);
  return vd;
}

/** A car's weapon material: PBR, no textures, vertex colours carry the tint (metal and paint share it). */
export function createMountMaterial(scene: Scene, name: string): PBRMaterial {
  const m = new PBRMaterial(name, scene);
  m.albedoColor = new Color3(1, 1, 1);
  m.metallic = 0.4;
  m.roughness = 0.46;
  return m;
}

/** The scene's material for projectiles and hazards: lit, vertex colours, a little shine (no env texture, no PBR variant). */
export function createSceneWeaponMaterial(scene: Scene, name: string): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = new Color3(1, 1, 1);
  m.specularColor = new Color3(0.28, 0.28, 0.3);
  m.specularPower = 40;
  return m;
}

export interface GeometryPart {
  readonly node: ModelPart["node"];
  readonly geometry: Geometry;
  readonly roundEnd: readonly number[];
  readonly triangles: number;
}

interface Entry {
  readonly model: WeaponModel;
  readonly parts: GeometryPart[];
  /** Hidden meshes that keep each geometry alive when the last car that used it is disposed (Geometry frees itself then). */
  readonly anchors: Mesh[];
}

const CACHE = new WeakMap<Scene, Map<string, Entry>>();

function sceneCache(scene: Scene): Map<string, Entry> {
  let c = CACHE.get(scene);
  if (!c) {
    c = new Map();
    CACHE.set(scene, c);
    scene.onDisposeObservable.addOnce(() => CACHE.delete(scene));
  }
  return c;
}

/** Makes the geometry of one buffer, kept alive by a disabled anchor mesh. */
export function makeGeometry(scene: Scene, name: string, data: ModelBuf, anchors: Mesh[]): Geometry {
  const g = new Geometry(name, scene, undefined, false);
  vertexDataOf(data.buf).applyToGeometry(g);
  const anchor = new Mesh(`${name}_anchor`, scene);
  g.applyToMesh(anchor);
  anchor.isPickable = false;
  anchor.setEnabled(false);
  anchors.push(anchor);
  return g;
}

/** The geometry of a car-mounted model (built on first use; warm-up builds all of them). */
export function mountGeometry(scene: Scene, id: WeaponModelId, detail: Detail): Entry {
  const cache = sceneCache(scene);
  const key = `${id}/${detail}`;
  let e = cache.get(key);
  if (e) return e;
  const model = buildWeaponModel(id, detail);
  const anchors: Mesh[] = [];
  const parts = model.parts.map((p, i) => ({
    node: p.node,
    geometry: makeGeometry(scene, `wm_${id}_${detail}_${i}`, p.data, anchors),
    roundEnd: p.data.roundEnd,
    triangles: p.data.buf.triangleCount,
  }));
  e = { model, parts, anchors };
  cache.set(key, e);
  return e;
}

/** A mesh on a shared geometry part (not parented, material set by the caller). */
export function meshOn(scene: Scene, name: string, part: GeometryPart, material: PBRMaterial | StandardMaterial): Mesh {
  const m = new Mesh(name, scene);
  part.geometry.applyToMesh(m);
  m.material = material;
  m.isPickable = false;
  m.hasVertexAlpha = false;
  return m;
}

/** Shows the first `n` rounds of a mesh made by meshOn (index range cut; no rebuild, no extra draw). */
export function showRounds(mesh: Mesh, part: GeometryPart, n: number): void {
  const sm = mesh.subMeshes?.[0];
  if (!sm) return;
  const end = part.roundEnd[Math.max(0, Math.min(part.roundEnd.length - 1, n))]!;
  if (sm.indexCount !== end) sm.indexCount = end;
}

/** The scene's shared geometry of a flying projectile kind (built once; MissileVisual pools borrow it). */
export function projectileGeometry(scene: Scene, kind: ProjectileModelKind): GeometryPart {
  const cache = sceneCache(scene);
  const key = `proj/${kind}`;
  let e = cache.get(key);
  if (!e) {
    const data = buildProjectileModel(kind, "near");
    const anchors: Mesh[] = [];
    e = {
      model: { id: key, detail: "near", parts: [], rounds: 0 },
      parts: [
        {
          node: "root",
          geometry: makeGeometry(scene, `wm_${key}`, data, anchors),
          roundEnd: data.roundEnd,
          triangles: data.buf.triangleCount,
        },
      ],
      anchors,
    };
    cache.set(key, e);
  }
  return e.parts[0]!;
}

const SCENE_MATS = new WeakMap<Scene, Map<string, StandardMaterial>>();

/** One vertex-coloured material per scene for a family of weapon visuals ("projectile", "hazard"); disposed with the scene. */
export function sceneWeaponMaterial(scene: Scene, family: string, emissive = 0.04): StandardMaterial {
  let m = SCENE_MATS.get(scene);
  if (!m) {
    m = new Map();
    SCENE_MATS.set(scene, m);
    scene.onDisposeObservable.addOnce(() => SCENE_MATS.delete(scene));
  }
  let mat = m.get(family);
  if (!mat) {
    mat = createSceneWeaponMaterial(scene, `weapon_${family}`);
    mat.emissiveColor = new Color3(emissive, emissive, emissive);
    m.set(family, mat);
  }
  return mat;
}

/** The scene's shared geometry of a hazard body (mine, spike strip, barrier block). */
export function hazardGeometry(scene: Scene, kind: HazardModelKind, dims: HazardDims): GeometryPart {
  const cache = sceneCache(scene);
  const key = `hazard/${kind}`;
  let e = cache.get(key);
  if (!e) {
    const data = buildHazardModel(kind, dims);
    const anchors: Mesh[] = [];
    e = {
      model: { id: key, detail: "near", parts: [], rounds: 0 },
      parts: [
        {
          node: "root",
          geometry: makeGeometry(scene, `wm_${key}`, data, anchors),
          roundEnd: data.roundEnd,
          triangles: data.buf.triangleCount,
        },
      ],
      anchors,
    };
    cache.set(key, e);
  }
  return e.parts[0]!;
}
