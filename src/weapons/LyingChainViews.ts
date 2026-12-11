// LyingChainViews: the chains lying on the road as an online client draws them (v23 WP5): one pooled "chainshot" visual per entry of
// the snapshot's `chains` list (the same mesh `LyingChain` uses offline), added and removed as the list changes. Visual only: the
// server wraps the car that drives over one.
import type { Scene } from "@babylonjs/core/scene";
import type { ReplicaChain } from "../net/chainNet";
import { acquireMissileMeshes, releaseMissileMeshes } from "./MissileVisual";
import type { MissileMeshes } from "./MissileVisual";

export class LyingChainViews {
  private readonly views = new Map<number, MissileMeshes>();

  constructor(private readonly scene: Scene) {}

  /** Makes the drawn chains the list's (complete each snapshot): new ids appear, ids that are gone leave. */
  sync(list: readonly ReplicaChain[]): void {
    for (const c of list) {
      if (this.views.has(c.id)) continue;
      const m = acquireMissileMeshes(this.scene, "chainshot");
      m.node.position.set(c.x, c.y + 0.17, c.z);
      m.node.rotation.y = c.yaw + Math.PI / 2; // lies across the road, as LyingChain does
      if (m.spinner) m.spinner.rotation.y = 0;
      this.views.set(c.id, m);
    }
    if (this.views.size === list.length) return;
    for (const [id, m] of this.views) {
      if (list.some((c) => c.id === id)) continue;
      releaseMissileMeshes(this.scene, m);
      this.views.delete(id);
    }
  }

  get count(): number {
    return this.views.size;
  }

  dispose(): void {
    for (const m of this.views.values()) releaseMissileMeshes(this.scene, m);
    this.views.clear();
  }
}
