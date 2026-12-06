// Weapon: base interface for weapons in flight. Game calls update(dt) each tick and disposes once done.
export interface Weapon {
  readonly done: boolean;
  /** Network kind tag for snapshots (NetProjectile.k); default "missile". */
  readonly kind?: string;
  update(dt: number): void;
  dispose(): void;
  /** Render only: shows the weapon between the previous and current tick; restoreNode() undoes it after the render. */
  applyRenderPose?(alpha: number): void;
  restoreNode?(): void;
  /** Pose for network snapshots (position, rotation quaternion x,y,z,w), or null once it is gone. */
  netPose?(): { p: [number, number, number]; q: [number, number, number, number] } | null;
}
