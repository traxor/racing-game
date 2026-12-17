// viewCulling: which meshes the main pass looks at each frame.
//
// 1. Babylon's active-mesh loop runs its ready check on every mesh of the scene before it asks whether the mesh is enabled,
//    and more than half of a race's meshes are disabled (far scenery chunks, pooled missiles and debris: 1300-3200 of
//    1600-4800). `ViewCulling` hands the loop the enabled meshes only.
// 2. Contribution culling (the usual "small object culling"): a mesh that opted in with `cullSmall` is left out while its
//    bounding sphere is smaller than about a pixel, and one with `viewRange` beyond that distance (long, flat pieces
//    such as curbs, whose sphere says nothing about their height on the screen).
//
// 3. `warmDraw` makes the next render draw the given meshes and nothing else, whether they are enabled, visible or in view: the
//    GPU builds a render pipeline at the first draw of a variant, a stall of 40-250 ms when that happens in a race.
//
// Only opted-in meshes are culled by size: a mesh left out gets no world matrix update, so its bounds must not depend on
// one, i.e. it stands still (spinning in place is fine). Off until the warm-up has compiled everything.
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Node } from "@babylonjs/core/node";
import type { Scene } from "@babylonjs/core/scene";

/** Smallest bounding-sphere radius drawn, as a share of half the view height (0.0014 = 1.3 px at 1890 lines). */
export const MIN_SCREEN_RADIUS = 0.0014;

interface CullMeta {
  cullSmall?: boolean;
  viewRange?: number;
}

/** Marks a mesh that stands still for contribution culling; keeps the metadata it has. */
export function setViewCull(mesh: AbstractMesh, rule: CullMeta): void {
  mesh.metadata = { ...((mesh.metadata as object | null) ?? {}), ...rule };
}

/**
 * Pure: is a sphere (squared distance `d2` from the camera, radius `r`) worth a draw? `perMetre` = 1 / tan(half fov) at the
 * smallest fov the camera may have. Always true with the camera inside the sphere.
 */
export function bigEnough(d2: number, r: number, perMetre: number, min = MIN_SCREEN_RADIUS): boolean {
  const k = (r * perMetre) / min;
  return d2 <= k * k;
}

/** Pure: is any part of the sphere within `range` metres? */
export function inRange(d2: number, r: number, range: number): boolean {
  const k = range + r;
  return d2 <= k * k;
}

export class ViewCulling {
  private readonly list: { data: AbstractMesh[]; length: number } = { data: [], length: 0 };
  private readonly original: Scene["getActiveMeshCandidates"];
  private culling = false;
  private warm: readonly AbstractMesh[] | null = null;
  private readonly undo: (() => void)[] = [];

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
  ) {
    this.original = scene.getActiveMeshCandidates;
    scene.getActiveMeshCandidates = () => this.candidates();
  }

  /** The size and range rules (the enabled filter always runs): on once the warm-up has drawn every mesh. */
  setEnabled(on: boolean): void {
    if (on && !this.culling) {
      for (const m of this.scene.meshes) {
        const meta = m.metadata as CullMeta | null;
        if (meta?.cullSmall === true || meta?.viewRange !== undefined) m.computeWorldMatrix(true); // its bounds stay these
      }
    }
    this.culling = on;
  }

  /** The next render draws exactly `meshes` in the main pass. Call `warmDone` after it. */
  warmDraw(meshes: readonly AbstractMesh[]): void {
    this.warm = meshes;
  }

  /** Puts every flag `warmDraw` changed back. */
  warmDone(): void {
    this.warm = null;
    for (let i = this.undo.length - 1; i >= 0; i--) this.undo[i]!();
    this.undo.length = 0;
  }

  /** Here and not in `warmDraw`: the scenery's own visibility pass runs earlier in the frame and would switch them off again. */
  private forceWarm(meshes: readonly AbstractMesh[]): void {
    for (const m of meshes) {
      for (let n: Node | null = m; n; n = n.parent) {
        if (n.isEnabled(false)) continue;
        const node = n;
        node.setEnabled(true);
        this.undo.push(() => node.setEnabled(false));
      }
      const { isVisible, alwaysSelectAsActiveMesh } = m;
      m.isVisible = true;
      m.alwaysSelectAsActiveMesh = true;
      this.undo.push(() => {
        m.isVisible = isVisible;
        m.alwaysSelectAsActiveMesh = alwaysSelectAsActiveMesh;
      });
    }
  }

  private candidates(): { data: AbstractMesh[]; length: number } {
    const out = this.list.data;
    if (this.warm) {
      if (this.undo.length === 0) this.forceWarm(this.warm);
      for (let i = 0; i < Math.max(this.warm.length, this.list.length); i++) out[i] = this.warm[i]!;
      this.list.length = this.warm.length;
      return this.list;
    }
    const cull = this.culling && this.scene.activeCamera === this.camera;
    const cam = this.camera.globalPosition;
    const perMetre = 1 / Math.tan(this.camera.fov * 0.5);
    let n = 0;
    for (const m of this.scene.meshes) {
      if (!m.isEnabled()) continue;
      if (cull) {
        const meta = m.metadata as CullMeta | null;
        if (meta && (meta.cullSmall === true || meta.viewRange !== undefined)) {
          const s = m.getBoundingInfo().boundingSphere;
          const dx = s.centerWorld.x - cam.x;
          const dy = s.centerWorld.y - cam.y;
          const dz = s.centerWorld.z - cam.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (meta.cullSmall === true && !bigEnough(d2, s.radiusWorld, perMetre)) continue;
          if (meta.viewRange !== undefined && !inRange(d2, s.radiusWorld, meta.viewRange)) continue;
        }
      }
      out[n++] = m;
    }
    for (let i = n; i < this.list.length; i++) out[i] = undefined as unknown as AbstractMesh; // keep no disposed mesh alive
    this.list.length = n;
    return this.list;
  }

  dispose(): void {
    this.scene.getActiveMeshCandidates = this.original;
    this.list.data.length = 0;
    this.list.length = 0;
  }
}
