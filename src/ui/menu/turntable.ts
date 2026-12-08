// Garage turntable yaw: auto-spin plus drag-to-rotate. Pure, so the idle hold and the accumulation are unit-checked.

/** Seconds the auto-spin stays paused after the last drag. */
export const TURNTABLE_IDLE_RESUME_S = 2.5;
/** Radians of car yaw per css pixel of horizontal drag. */
export const TURNTABLE_DRAG_RAD_PER_PX = 0.012;

export class TurntableSpin {
  yaw = 0;
  private hold = 0;

  /** A drag by `deltaRad` (also called with 0 on pointer down): turns the car and pauses the auto-spin. */
  drag(deltaRad: number): void {
    this.yaw += deltaRad;
    this.hold = TURNTABLE_IDLE_RESUME_S;
  }

  /** Whether the auto-spin is currently paused. */
  get held(): boolean {
    return this.hold > 0;
  }

  /** Advances by `dt` seconds: counts down the hold, spins at `rate` rad/s once it is over. */
  advance(dt: number, rate: number): void {
    if (this.hold > 0) {
      const over = dt - this.hold;
      this.hold = Math.max(0, this.hold - dt);
      if (over > 0) this.yaw += rate * over;
    } else this.yaw += rate * dt;
  }
}
