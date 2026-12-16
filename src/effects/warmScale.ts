// Meshes that a race scales non-uniformly (ground rings: scaling (r, 1, r)) need the NONUNIFORMSCALING shader variant, and the
// warm-up compiles the variant the mesh has at that moment: a ring built at (1, 1, 1) is warmed without it and the first one in a
// race compiles a shader mid-frame. Give such a mesh this scale when it is built; the race overwrites it every time it is shown.
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";

/** Any scale with x != y. The warm-up reads `nonUniformScaling`, which only a world matrix computation sets, and `Mesh.isReady`
 *  reuses the cached matrix until the scene renders: so the matrix is recomputed here, after the scale is set. */
export const WARM_RING_SCALE = 2;

export function primeNonUniformScale(node: TransformNode): void {
  node.scaling.set(WARM_RING_SCALE, 1, WARM_RING_SCALE);
  node.computeWorldMatrix(true);
}
