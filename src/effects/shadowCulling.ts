// Per-cascade caster culling for the CascadedShadowGenerator (presentation only, the picture stays identical).
//
// Babylon draws every mesh of the shadow map's render list into every cascade layer. Most casters (scenery, buildings) lie
// outside the small ortho box of the near cascades, so each layer gets its own filtered list here.
//
// Order in Babylon (verified in node_modules/@babylonjs/core): RenderTargetTexture._render (renderTargetTexture.pure.js ~790)
// notifies onBeforeBindObservable (CSM `_computeMatrices`: view matrices and min / max extents of THIS frame, z already
// tightened) and only then loops over the layers, `_renderToTarget` -> ObjectRenderer.render -> `_prepareRenderingManager`
// (objectRenderer.js ~721) -> `getCustomRenderList(layer, list, length)`. Scene `_evaluateActiveMeshes` runs before the render
// targets (scene.pure.js ~4237). `_checkReadiness` (objectRenderer.js ~638) also asks for the lists, with matrices that may be
// stale: keep the culling disabled during the warm-up so every shader variant compiles.
import type { Nullable } from "@babylonjs/core/types";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator";

/** Extra metres on every sphere: damaged car panels (vertex buffers rewritten in place) and moving parts may reach past stale bounds. */
export const CASTER_SLACK_M = 1;

/** The margin in metres for a cascade: about `texels` shadow texels of the box (PCF kernel and the texel-snapping offset). */
export function cascadeMarginM(boxWidthM: number, mapSize: number, texels = 4): number {
  return (boxWidthM / mapSize) * texels;
}

/**
 * Does a bounding sphere touch a cascade's orthographic box?
 *
 * `view` is the cascade's light view matrix as 16 numbers (Babylon `Matrix.m`, row-vector convention: x' = x*m0 + y*m4 + z*m8 + m12,
 * y' = x*m1 + y*m5 + z*m9 + m13, z' = x*m2 + y*m6 + z*m10 + m14; a look-at matrix, so the radius is unchanged).
 * The box is [minX, maxX] x [minY, maxY] in light view space and ends at `maxZ`. There is NO near side test: with depth clamping a
 * caster before the near plane still casts, so only x, y and the far side (z beyond maxZ, farther from the light than everything the
 * cascade covers) can reject. `margin` (metres) widens the box on those sides. Returns true when the sphere is kept.
 */
export function sphereTouchesCascade(
  view: ArrayLike<number>,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  maxZ: number,
  margin: number,
): boolean {
  const lx = cx * view[0]! + cy * view[4]! + cz * view[8]! + view[12]!;
  const ly = cx * view[1]! + cy * view[5]! + cz * view[9]! + view[13]!;
  const lz = cx * view[2]! + cy * view[6]! + cz * view[10]! + view[14]!;
  const reach = radius + margin;
  if (lx + reach < minX || lx - reach > maxX) return false;
  if (ly + reach < minY || ly - reach > maxY) return false;
  if (lz - reach > maxZ) return false;
  return true;
}

export interface CascadeCulling {
  setEnabled(on: boolean): void;
  /** Casters handed to the shadow pass per cascade layer in the last frame (debug; a disabled pass leaves the last values). */
  readonly counts: Int32Array;
}

/** True when the mesh's bounding sphere can be trusted to cover everything it draws. */
function boundsTrusted(m: AbstractMesh): boolean {
  if (m.alwaysSelectAsActiveMesh || m.skeleton) return false;
  const thin = m as AbstractMesh & { hasThinInstances?: boolean; morphTargetManager?: unknown };
  if (thin.morphTargetManager) return false;
  // thin instances: only code that refreshed the bounds by hand (doNotSyncBoundingInfo, set after thinInstanceRefreshBoundingInfo)
  // is known to cover its instances; any other instanced mesh is never culled
  if (thin.hasThinInstances && !m.doNotSyncBoundingInfo) return false;
  return true;
}

/**
 * Gives the CSM's shadow map one filtered, reused render list per cascade layer. Starts DISABLED (the full list: warm-up, shader
 * compilation). Never pushes onto or rebuilds the shadow map's `renderList`.
 */
export function installCascadeCulling(csm: CascadedShadowGenerator, mapSize: number): CascadeCulling {
  const map = csm.getShadowMap();
  const layers = csm.numCascades;
  const counts = new Int32Array(layers);
  const lists: AbstractMesh[][] = [];
  for (let i = 0; i < layers; i++) lists.push([]);
  let enabled = false;
  if (!map) return { setEnabled: () => undefined, counts };
  map.getCustomRenderList = (
    layer: number,
    renderList: Nullable<readonly AbstractMesh[]>,
    length: number,
  ): Nullable<AbstractMesh[]> => {
    if (!enabled || layer < 0 || layer >= layers) return null;
    const view = csm.getCascadeViewMatrix(layer);
    const mn = csm.getCascadeMinExtents(layer);
    const mx = csm.getCascadeMaxExtents(layer);
    if (!view || !mn || !mx) return null;
    const boxW = mx.x - mn.x;
    if (!(boxW > 0) || !(mx.y - mn.y > 0)) return null; // matrices not computed yet
    const margin = cascadeMarginM(boxW, mapSize);
    if (!renderList) return null;
    const out = lists[layer]!;
    out.length = 0;
    const vm = view.m;
    for (let i = 0; i < length; i++) {
      const mesh = renderList[i] as AbstractMesh | undefined;
      if (!mesh) continue;
      if (!boundsTrusted(mesh)) {
        out.push(mesh);
        continue;
      }
      if (layer === 0) mesh.computeWorldMatrix(); // cheap when synchronized; meshes outside the camera frustum are not evaluated by the scene
      const s = mesh.getBoundingInfo().boundingSphere;
      const c = s.centerWorld;
      if (sphereTouchesCascade(vm, c.x, c.y, c.z, s.radiusWorld + CASTER_SLACK_M, mn.x, mx.x, mn.y, mx.y, mx.z, margin))
        out.push(mesh);
    }
    counts[layer] = out.length;
    return out;
  };
  return {
    setEnabled(on: boolean): void {
      enabled = on;
    },
    counts,
  };
}
