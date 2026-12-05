// Weapon: base interface for weapons in flight. Game calls update(dt) each tick and disposes once done.
export interface Weapon {
  readonly done: boolean;
  update(dt: number): void;
  dispose(): void;
  /** Pose for network snapshots (position, rotation quaternion x,y,z,w), or null once it is gone. */
  netPose?(): { p: [number, number, number]; q: [number, number, number, number] } | null;
}
