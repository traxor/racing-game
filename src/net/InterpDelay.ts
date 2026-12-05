// Adaptive interpolation delay for replica rendering (a jitter buffer; DOM-free).
//
// Remote state is shown `delay` ticks behind the estimated server tick. A snapshot of tick s that arrives when the
// client estimates the server at tick e is `lateness = e - s` ticks old (link latency + jitter + stalls). Snapshots
// are only usable for interpolation while the delay covers that age, so the target delay is a high percentile of the
// recent lateness plus a margin, never below the base (INTERP_DELAY_TICKS) and capped at MAX_DELAY_TICKS.
// The applied delay follows the target at a limited rate: rising slower than the clock (9 ticks/s for small shortfalls, 24 for
// big ones; the render tick slows but never goes backwards) and falling very slowly (the render tick speeds up by a few percent at most).

export const INTERP_BASE_TICKS = 6;
export const INTERP_MAX_TICKS = 30;
/** Lateness history length (ms) and percentile used for the target. */
export const INTERP_WINDOW_MS = 3000;
export const INTERP_PERCENTILE = 0.95;
/** Ticks added on top of the measured lateness (snapshot spacing + interpolation slack). */
export const INTERP_MARGIN_TICKS = 3;
/** Rise of the applied delay in ticks per second while the shortfall (target - delay) is small: remote cars play at
 *  (60 - rise)/60 = 85% speed meanwhile. Must stay < the 60 ticks/s clock so the render tick never rewinds. */
export const INTERP_RISE_PER_SEC = 9;
/** Faster rise (60% speed) for a big shortfall (a stall), where freezing the cars would be worse than slow motion. */
export const INTERP_RISE_FAST_PER_SEC = 24;
/** Shortfall (ticks) above which the fast rise is used. */
export const INTERP_FAST_RISE_SHORTFALL = 6;
/** Max fall in ticks per second: remote cars play ~7% fast while it falls, and one hiccup (a 3 s stall drives the
 *  delay to the cap) is back near the base about 9 s later. */
export const INTERP_FALL_PER_SEC = 4;

export class InterpDelay {
  private hist: { at: number; late: number }[] = [];
  private delay: number;
  private lastAt = -1;

  constructor(
    private readonly base = INTERP_BASE_TICKS,
    private readonly max = INTERP_MAX_TICKS,
  ) {
    this.delay = base;
  }

  /** A snapshot of tick `tick` arrived at local time `now` (ms) while the estimated server tick was `estTick`. */
  onSnapshot(tick: number, estTick: number, now: number): void {
    this.hist.push({ at: now, late: Math.max(0, estTick - tick) });
    while (this.hist.length > 1 && now - this.hist[0]!.at > INTERP_WINDOW_MS) this.hist.shift();
  }

  /** Target delay from the history (no rate limit). */
  target(now: number): number {
    const v: number[] = [];
    for (const h of this.hist) if (now - h.at <= INTERP_WINDOW_MS) v.push(h.late);
    if (!v.length) return this.base;
    v.sort((a, b) => a - b);
    const p = v[Math.min(v.length - 1, Math.floor(v.length * INTERP_PERCENTILE))]!;
    return Math.max(this.base, Math.min(this.max, Math.ceil(p) + INTERP_MARGIN_TICKS));
  }

  /** The applied (smoothed) delay in ticks, fractional; call once per frame with the local time in ms. */
  current(now: number): number {
    const dt = this.lastAt < 0 ? 0 : Math.max(0, Math.min(1, (now - this.lastAt) / 1000));
    this.lastAt = now;
    const t = this.target(now);
    if (t > this.delay) {
      const rise = t - this.delay > INTERP_FAST_RISE_SHORTFALL ? INTERP_RISE_FAST_PER_SEC : INTERP_RISE_PER_SEC;
      this.delay = Math.min(t, this.delay + rise * dt);
    } else this.delay = Math.max(t, this.delay - INTERP_FALL_PER_SEC * dt);
    return this.delay;
  }

  reset(): void {
    this.hist = [];
    this.delay = this.base;
    this.lastAt = -1;
  }
}
