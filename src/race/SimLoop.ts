// SimLoop: fixed-step accumulator. The tick function itself (and its order) lives in RaceSession.
import { TUNING } from "../config/tuning";

/** Most ticks run per rendered frame; a larger backlog is dropped instead of spiralling. */
export const MAX_TICKS_PER_FRAME = 4;

export class SimLoop {
  /** false: update() never ticks; only explicit tick() calls (debug advance) move time. */
  realtime = true;
  private accumulator = 0;

  constructor(private readonly tick: () => void) {}

  /** Adds frame time and runs the due fixed steps. Returns the number of ticks run. */
  update(dt: number): number {
    if (!this.realtime) {
      this.accumulator = 0;
      return 0;
    }
    const step = TUNING.sim.fixedDt;
    this.accumulator += dt;
    let n = 0;
    while (this.accumulator >= step && n < MAX_TICKS_PER_FRAME) {
      this.tick();
      this.accumulator -= step;
      n++;
    }
    if (n === MAX_TICKS_PER_FRAME) this.accumulator %= step; // drop whole steps of backlog, keep the fraction
    return n;
  }

  /** Render interpolation factor: fraction of a fixed step left in the accumulator, in [0,1]. */
  get alpha(): number {
    return Math.min(1, Math.max(0, this.accumulator / TUNING.sim.fixedDt));
  }

  reset(): void {
    this.accumulator = 0;
  }
}
