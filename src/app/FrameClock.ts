// FrameClock: turns noisy per-frame timestamps into vsync-aligned frame times (pure TS, DOM-free).
//
// `engine.getDeltaTime()` is performance.now based, so it jitters by milliseconds around the real refresh
// period even though frames are presented on exact vsync boundaries. Feeding that jitter into the sim
// accumulator and the camera springs shakes the whole view. FrameClock estimates the display's refresh period and snaps each dt to the nearest whole number of periods; the snapping error accumulates
// as "debt" which is repaid slowly (2% of the debt per refresh), so the long-run sum of the output equals the
// raw sum within ~2 periods. A real hitch (raw far from any multiple of the period) passes through unchanged.
// The period is the display's base interval, not the typical frame time: a GPU-bound game on a 100 Hz display
// presents frames after 10, 20 or 30 ms, and the median of those (~20-30 ms) would turn every 10/20 ms frame into a
// wrong multiple. So the estimate is the median of the low cluster (dts below 1.5x the 10th percentile).
//
// That estimate only sees the frames it is fed. A game locked to every 3rd or 4th refresh (frame pacer, frame cap, or
// simply slow) feeds it no single-refresh frame, so the estimate becomes the lock's interval (25 ms at 40 fps on 120 Hz)
// and a frame that came one refresh late (33.3 ms) is inside the snap tolerance of it: the late frame would be cut to
// 25 ms, the camera moves 25% too little for the time the frame is on screen, and the debt comes back in a jump. A
// caller that knows the display's refresh period (the pacer learns it from every callback, drawn or not) passes it to
// `next`: the dt is then snapped to whole refreshes of the display, and a late frame keeps its length.

const WINDOW = 60;
const MIN_SAMPLES = 5;
const MIN_DT = 0.004;
const MAX_DT = 0.05;

export class FrameClock {
  // Window of the last WINDOW samples: `ring` in arrival order (to know which one leaves), `sorted` ascending
  // (maintained by insertion / removal, so no per-frame allocation or sort).
  private readonly ring = new Float64Array(WINDOW);
  private readonly sorted = new Float64Array(WINDOW);
  private count = 0;
  private head = 0;
  private debt = 0;
  private period = 0;

  /**
   * Smoothed frame time in seconds for a raw frame time in seconds. Always > 0.
   * `displayPeriod` (s, optional): the display's refresh period when the caller knows it; the dt is snapped to whole
   * multiples of it instead of the clock's own estimate (see the header). 0 / omitted = the own estimate.
   */
  next(rawDt: number, displayPeriod = 0): number {
    if (rawDt >= MIN_DT && rawDt <= MAX_DT) {
      this.addSample(rawDt);
    }
    if (this.count >= MIN_SAMPLES) {
      const sorted = this.sorted;
      const low = sorted[Math.floor(this.count * 0.1)]!;
      let n = 0;
      while (n < this.count && sorted[n]! < low * 1.5) n++;
      const median = sorted[n >> 1]!; // median of the low cluster = one refresh interval
      // Low-pass the estimate so its own sampling noise does not leak into the output.
      this.period =
        this.period === 0 || Math.abs(median - this.period) > 0.2 * this.period
          ? median
          : this.period + (median - this.period) * 0.01;
    }
    const period = displayPeriod > 0 ? displayPeriod : this.period;
    if (!(period > 0)) return Math.max(rawDt, 1e-6);

    const k = Math.max(1, Math.round(rawDt / period));
    let out = rawDt;
    if (Math.abs(rawDt - k * period) <= 0.4 * period) {
      out = k * period;
      this.debt += rawDt - out;
    }
    // Repaid per refresh, not per frame: a period that is a little off (the estimate is the median of timestamps rounded
    // to 0.1 ms: 8.3 for 8.33) adds its error once per refresh, so a frame of k refreshes must pay k shares back or the
    // debt of a slow game settles k times higher and reaches the flush below.
    const r = this.debt * Math.min(0.5, 0.02 * k);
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

  /**
   * The clock's own estimate in seconds (0 until enough samples): the shortest interval that keeps recurring among the
   * frames it was fed. The display's refresh interval while some frames take one refresh, the lock's interval under a
   * frame cap or a pacer lock (what the dynamic resolution budget wants).
   */
  get refreshPeriod(): number {
    return this.period;
  }

  private addSample(v: number): void {
    const sorted = this.sorted;
    if (this.count === WINDOW) {
      // drop the oldest sample from the sorted copy
      const old = this.ring[this.head]!;
      let lo = 0;
      let hi = this.count - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid]! < old) lo = mid + 1;
        else hi = mid;
      }
      sorted.copyWithin(lo, lo + 1, this.count);
      this.count--;
    }
    this.ring[this.head] = v;
    this.head = (this.head + 1) % WINDOW;
    let i = this.count;
    while (i > 0 && sorted[i - 1]! > v) {
      sorted[i] = sorted[i - 1]!;
      i--;
    }
    sorted[i] = v;
    this.count++;
  }

  reset(): void {
    this.count = 0;
    this.head = 0;
    this.debt = 0;
    this.period = 0;
  }
}
