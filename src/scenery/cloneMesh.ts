// A cheap stand-in for `template.clone(name)` + `makeGeometryUnique()` for thin-instanced scenery / city meshes.
// Babylon's clone walks DeepCopier over every property of the mesh (hundreds of reads, array / vector clones) and then
// makeGeometryUnique copies every vertex array again; with hundreds of chunk meshes per map that was ~0.4-0.8 s of
// main-thread time. The templates here are plain meshes (vertex data + a material, disabled), so only what a clone
// carries over AND a template can hold is copied below; anything outside that falls back to the real clone.
//
// The new mesh gets its own Geometry (thin-instance buffers are registered on the geometry, so a shared one made every
// clone draw from the last one's instance buffer) with its own GPU buffers, but built from the template's CPU arrays
// as they are: no per-clone copy of the positions / normals / uvs / colours / indices (nothing ever writes into them;
// only instance data is added, as separate buffers). Sharing the GPU buffers too would save the uploads, but Babylon's
// reference count of a buffer whose first owner was made by VertexData is off by one (disposing the last clone frees
// the template's positions), so it is not done.
import { Geometry } from "@babylonjs/core/Meshes/geometry";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Tags } from "@babylonjs/core/Misc/tags";

/** Plain properties `Mesh.clone` copies (DeepCopier) that a template can hold, copied when they differ from the new mesh's. */
export const CLONED_FLAGS = [
  "visibility",
  "isVisible",
  "receiveShadows",
  "renderingGroupId",
  "alphaIndex",
  "layerMask",
  "billboardMode",
  "hasVertexAlpha",
  "useVertexColors",
  "overrideMaterialSideOrientation",
  "sideOrientation",
  "isPickable",
  "applyFog",
  "cullingStrategy",
  "alwaysSelectAsActiveMesh",
  "doNotSyncBoundingInfo",
  "infiniteDistance",
  "ignoreCameraMaxZ",
  "checkCollisions",
  "renderOutline",
  "renderOverlay",
  "showBoundingBox",
  "showSubMeshesBoundingBox",
  "scalingDeterminant",
  "isUnIndexed",
  "enablePointerMoveEvents",
  "useOctreeForRenderingSelection",
  "outlineWidth",
  "overlayAlpha",
] as const;

/** Tightly packed float data (what `VertexData` makes): the clone can read the same array. */
function sharableData(vb: VertexBuffer): boolean {
  const data = vb.getData();
  return (
    (data instanceof Float32Array || Array.isArray(data)) &&
    vb.type === VertexBuffer.FLOAT &&
    vb.byteOffset === 0 &&
    vb.byteStride === vb.getSize() * 4
  );
}

/** Whether `src` is a plain template the fast path reproduces exactly (no children, skeleton, morphs, LODs, instances ...). */
function isPlain(src: Mesh): boolean {
  const g = src.geometry;
  if (!g || !src.isVerticesDataPresent(VertexBuffer.PositionKind)) return false;
  if (src.skeleton || src.morphTargetManager || src.hasInstances || src.hasThinInstances) return false;
  if (src.getChildren().length > 0 || src.animations.length > 0 || src.getLODLevels().length > 0) return false;
  for (const kind of g.getVerticesDataKinds()) {
    const vb = g.getVertexBuffer(kind);
    if (!vb || vb.getIsInstanced() || vb.isUpdatable() || !sharableData(vb)) return false;
  }
  return true;
}

/**
 * `src.clone(name)` followed by `makeGeometryUnique()`: the same mesh state (see CLONED_FLAGS plus material, metadata,
 * id, tags, enabled state, parent, transform, pivot, sub-meshes, geometry), a geometry of its own.
 * Not carried over (a clone would): the `source` link / cloned-mesh map, `onClonedObservable`, builder creation data,
 * physics bodies, particle emitters and everything the plain-template test above sends to the real clone.
 */
export function cloneForInstancing(src: Mesh, name: string): Mesh {
  if (!isPlain(src)) {
    const m = src.clone(name);
    m.makeGeometryUnique();
    return m;
  }
  const scene = src.getScene();
  const engine = scene.getEngine();
  const sg = src.geometry!;
  const m = new Mesh(name, scene);

  const g = new Geometry(Geometry.RandomId(), scene);
  const indices = sg.getIndices(undefined, false);
  if (indices) g.setIndices(indices);
  const total = sg.getTotalVertices();
  for (const kind of sg.getVerticesDataKinds()) {
    const vb = sg.getVertexBuffer(kind)!;
    g.setVerticesBuffer(
      new VertexBuffer(engine, vb.getData()!, kind, {
        stride: vb.getSize(),
        size: vb.getSize(),
        type: VertexBuffer.FLOAT,
        normalized: vb.normalized,
      }),
      total,
    );
  }
  g.applyToMesh(m);

  // sub-meshes: applyToMesh made the one global sub-mesh; a template with its own (multi-material) split gets copies
  const subs = src.subMeshes;
  if (subs && (subs.length !== 1 || !subs[0]!.IsGlobal)) {
    m.subMeshes = [];
    for (const s of subs) s.clone(m, m);
  }

  const dst = m as unknown as Record<string, unknown>;
  const from = src as unknown as Record<string, unknown>;
  for (const k of CLONED_FLAGS) if (dst[k] !== from[k]) dst[k] = from[k];
  const meta = src.metadata as { clone?: () => unknown } | null;
  m.metadata = typeof meta?.clone === "function" ? meta.clone() : (src.metadata as unknown);
  if (Tags.HasTags(src)) Tags.AddTagsTo(m, Tags.GetTags(src, true) as string);
  m.setEnabled(src.isEnabled(false));
  m.parent = src.parent;
  m.position.copyFrom(src.position);
  m.scaling.copyFrom(src.scaling);
  m.rotation.copyFrom(src.rotation);
  if (src.rotationQuaternion) m.rotationQuaternion = src.rotationQuaternion.clone();
  const pivot = src.getPivotMatrix();
  if (!pivot.isIdentity()) m.setPivotMatrix(pivot, false);
  m.id = m.name + "." + src.id;
  m.material = src.material;
  return m;
}
