// Weapon: base interface for weapons in flight. Game calls update(dt) each tick and disposes once done.
export interface Weapon {
  readonly done: boolean;
  update(dt: number): void;
  dispose(): void;
}
