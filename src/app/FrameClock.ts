// FrameClock: turns noisy per-frame timestamps into vsync-aligned frame times (pure TS, DOM-free).
//
// `engine.getDeltaTime()` is performance.now based, so it jitters by milliseconds around the real refresh
// period even though frames are presented on exact vsync boundaries. Feeding that jitter into the sim
// accumulator and the camera springs shakes the whole view. FrameClock estimates the display's refresh period and snaps each dt to the nearest whole number of periods; the snapping error accumulates
// as "debt" which is repaid slowly (2% of the debt per frame), so the long-run sum of the output equals the
// raw sum within ~2 periods. A real hitch (raw far from any multiple of the period) passes through unchanged.
// The period is the display's base interval, not the typical frame time: a GPU-bound game on a 100 Hz display
// presents frames after 10, 20 or 30 ms, and the median of those (~20-30 ms) would turn every 10/20 ms frame into a
// wrong multiple. So the estimate is the median of the low cluster (dts below 1.5x the 10th percentile).

const WINDOW = 60;
const MIN_SAMPLES = 5;
const MIN_DT = 0.004;
const MAX_DT = 0.05;

export class FrameClock {
  private samples: number[] = [];
  private debt = 0;
  private period = 0;

  /** Smoothed frame time in seconds for a raw frame time in seconds. Always > 0. */
  next(rawDt: number): number {
    if (rawDt >= MIN_DT && rawDt <= MAX_DT) {
      this.samples.push(rawDt);
      if (this.samples.length > WINDOW) this.samples.shift();
    }
    if (this.samples.length < MIN_SAMPLES) return Math.max(rawDt, 1e-6);
    const sorted = [...this.samples].sort((a, b) => a - b);
    const low = sorted[Math.floor(sorted.length * 0.1)]!;
    let n = 0;
    while (n < sorted.length && sorted[n]! < low * 1.5) n++;
    const median = sorted[n >> 1]!; // median of the low cluster = one refresh interval
    // Low-pass the estimate so its own sampling noise does not leak into the output.
    this.period =
      this.period === 0 || Math.abs(median - this.period) > 0.2 * this.period
        ? median
        : this.period + (median - this.period) * 0.01;
    const period = this.period;

    const k = Math.max(1, Math.round(rawDt / period));
    let out = rawDt;
    if (Math.abs(rawDt - k * period) <= 0.4 * period) {
      out = k * period;
      this.debt += rawDt - out;
    }
    const r = this.debt * 0.02;
    out += r;
    this.debt -= r;
    if (Math.abs(this.debt) > 2 * period) {
      // pay it off in one visible step, but never shrink a frame below half its length (no zero-length frames)
      const flush = Math.max(this.debt, -0.5 * out);
      out += flush;
      this.debt -= flush;
    }
    return Math.max(out, 1e-6);
  }

  reset(): void {
    this.samples.length = 0;
    this.debt = 0;
    this.period = 0;
  }
}
