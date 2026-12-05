// Outlier-robust round-trip estimate from pongs (DOM-free, pure; used by NetClient).
//
// A stalled link releases the pongs it held in one burst, with huge RTTs; an EWMA turns that into seconds of an
// inflated RTT (and input lead). Instead: the estimate is the minimum RTT of the pongs received in the last
// WINDOW_MS (the best sample is the one least touched by queueing). It falls immediately, but rises only when the
// window holds samples spread over at least MIN_SPAN_MS, i.e. a sustained change; a burst of delayed pongs arrives
// all at once and is ignored while the previous estimate stays. A real step up is adopted after about WINDOW_MS.

/** Pongs older than this (by receipt time) no longer count. About three ping intervals. */
export const RTT_WINDOW_MS = 1600;
/** The estimate may rise only if the window's samples were received over at least this span (rules out bursts). */
export const RTT_MIN_SPAN_MS = 450;

export class RttFilter {
  private samples: { at: number; rtt: number }[] = [];
  private est = -1;

  /** Current estimate in ms, or `fallback` before the first sample. */
  value(fallback = 100): number {
    return this.est < 0 ? fallback : this.est;
  }
  get ready(): boolean {
    return this.est >= 0;
  }

  /** Feeds one pong round trip received at local time `now` (ms); returns the new estimate. */
  add(rtt: number, now: number): number {
    this.samples.push({ at: now, rtt });
    while (this.samples.length > 1 && now - this.samples[0]!.at > RTT_WINDOW_MS) this.samples.shift();
    if (this.est < 0) {
      this.est = rtt;
      return this.est;
    }
    let min = Infinity;
    for (const s of this.samples) if (s.rtt < min) min = s.rtt;
    if (min <= this.est) this.est = min;
    else if (this.samples.length >= 2 && now - this.samples[0]!.at >= RTT_MIN_SPAN_MS) this.est = min;
    return this.est;
  }

  reset(): void {
    this.samples = [];
    this.est = -1;
  }
}
