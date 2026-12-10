// Input-to-display latency maths (pure, DOM-free): the estimate shown in ?netstats and the step-response detector the
// netsim `inputLatency` probe (net/testing/latencyProbe.ts) uses to time when the drawn own car reacts to a steering step.
import { TICK_RATE } from "./protocol";

/** What the own car's drawn delay is today (replica, no prediction): the input is stamped `lead` ticks into the
 *  future and the car is drawn `interpDelay` ticks behind the estimated server tick. Both in ticks; result in ms. */
export function estimatedInputDelayMs(leadTicks: number, interpDelayTicks: number): number {
  return ((leadTicks + interpDelayTicks) * 1000) / TICK_RATE;
}

/** Wraps an angle difference into (-PI, PI]. */
export function wrapAngle(a: number): number {
  const t = Math.PI * 2;
  let x = (((a + Math.PI) % t) + t) % t;
  x -= Math.PI;
  return x === -Math.PI ? Math.PI : x;
}

export interface StepDetectorOptions {
  /** Heading deviation (rad, in the step's direction) where the response is first counted (above the wobble). */
  loRad: number;
  /** A second, higher deviation: the line through the two crossings is traced back to zero deviation = the onset. */
  hiRad: number;
  /** Pre-step window (ms) the baseline drift rate is fitted over. */
  baselineMs: number;
}
export const DEFAULT_STEP_DETECTOR: StepDetectorOptions = { loRad: 0.03, hiRad: 0.09, baselineMs: 400 };

/**
 * Times the response of a heading signal to a step. Feed `sample(tMs, headingRad)` every frame (unwrapped
 * internally). `mark(tMs, dir)` records the moment the input stepped (dir +1 / -1: the heading is expected to turn that
 * way); the baseline is the straight line through the samples of the `baselineMs` before it. The deviation from that
 * line in the step's direction is followed: its last upward crossing of `loRad` (a wobble that falls back below it is
 * discarded) and its first crossing of `hiRad` define a line, traced back to zero deviation: that time is the onset of
 * the response. `latencyMs` is the onset minus the mark, or NaN while `hiRad` was not reached.
 */
export class StepDetector {
  private readonly samples: { t: number; h: number }[] = [];
  private lastRaw = NaN;
  private unwrapped = 0;
  private markAt = NaN;
  private dir = 1;
  private h0 = 0;
  private rate = 0;
  private result = NaN;
  private prev: { t: number; dev: number } | null = null;
  private tLo = NaN;

  constructor(private readonly opts: StepDetectorOptions = DEFAULT_STEP_DETECTOR) {}

  sample(tMs: number, headingRad: number): void {
    this.unwrapped = Number.isNaN(this.lastRaw) ? headingRad : this.unwrapped + wrapAngle(headingRad - this.lastRaw);
    this.lastRaw = headingRad;
    const h = this.unwrapped;
    if (Number.isNaN(this.markAt)) {
      this.samples.push({ t: tMs, h });
      while (this.samples.length > 2 && tMs - this.samples[0]!.t > this.opts.baselineMs * 2) this.samples.shift();
      return;
    }
    if (!Number.isNaN(this.result)) return;
    const dev = this.dir * (h - (this.h0 + this.rate * (tMs - this.markAt)));
    const p = this.prev ?? { t: this.markAt, dev: 0 };
    this.prev = { t: tMs, dev };
    const cross = (level: number): number => p.t + ((level - p.dev) / (dev - p.dev)) * (tMs - p.t);
    if (dev < this.opts.loRad) this.tLo = NaN;
    else if (Number.isNaN(this.tLo)) this.tLo = p.dev < this.opts.loRad ? cross(this.opts.loRad) : p.t;
    if (dev >= this.opts.hiRad && !Number.isNaN(this.tLo)) {
      const tHi = p.dev < this.opts.hiRad ? cross(this.opts.hiRad) : tMs;
      const slope = (this.opts.hiRad - this.opts.loRad) / Math.max(1e-6, tHi - this.tLo); // rad per ms
      this.result = this.tLo - this.opts.loRad / slope - this.markAt;
    }
  }

  /** The input stepped at `tMs`; the heading should turn in direction `dir` (+1 / -1). Needs samples before it. */
  mark(tMs: number, dir = 1): void {
    const win = this.samples.filter((s) => tMs - s.t <= this.opts.baselineMs);
    const last = this.samples[this.samples.length - 1];
    if (!last) throw new Error("StepDetector.mark: no samples yet");
    this.markAt = tMs;
    this.dir = dir < 0 ? -1 : 1;
    this.h0 = last.h;
    this.rate = 0;
    if (win.length >= 2) {
      const a = win[0]!;
      const b = win[win.length - 1]!;
      this.rate = b.t > a.t ? (b.h - a.h) / (b.t - a.t) : 0;
      this.h0 = b.h - this.rate * (b.t - tMs); // the line through the window's ends, evaluated at the mark
    }
    this.prev = null;
    this.tLo = NaN;
  }

  /** ms from the mark to the response's onset; NaN until the response reached `hiRad`. */
  get latencyMs(): number {
    return this.result;
  }
  get marked(): boolean {
    return !Number.isNaN(this.markAt);
  }
}
