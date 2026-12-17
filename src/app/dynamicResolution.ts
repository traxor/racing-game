// Dynamic resolution governor (pure TS, DOM-free, purely visual: the sim never sees it).
//
// Fed one frame time per displayed frame, it returns a factor in [minScale, 1] to multiply the user's renderScale
// with. Over budget (median of the last 30 frames >= 1.15 x the vsync interval) it steps down 0.05 at most every
// 0.5 s; with headroom for 3 s it steps up 0.05; a step up is blocked for 3 s after any step down. Time is the sum of
// the fed frame times, so it is deterministic and testable.
//
// Headroom caveat: frames presented on vsync can never be shorter than the interval, so a ratio of 0.8 x budget is
// only reachable when frame times are measured as work time. The app feeds the presented interval and sets
// `upRatio` to 1.05 ("hitting vsync"); to stop that probe from oscillating, a step down soon after a step up doubles
// the wait for the next step up (3 s, 6 s, ... 24 s).

export interface DynResOptions {
  minScale: number;
  step: number;
  window: number;
  downRatio: number;
  upRatio: number;
  downIntervalS: number;
  upAfterS: number;
  blockUpAfterDownS: number;
  warmupS: number;
  /** Median CPU work over this share of the budget = CPU-bound: fewer pixels cannot help, so no step down. */
  cpuBoundRatio: number;
  /** A step this recent (s) still counts as the governor working on a miss (`adjusting`). */
  adjustingS: number;
}

export const DYN_RES_DEFAULTS: DynResOptions = {
  minScale: 0.7,
  step: 0.05,
  window: 30,
  downRatio: 1.15,
  upRatio: 0.8,
  downIntervalS: 0.5,
  upAfterS: 3,
  blockUpAfterDownS: 3,
  warmupS: 2,
  cpuBoundRatio: 0.85,
  adjustingS: 4,
};

const MAX_UP_WAIT_S = 24;

export class DynamicResolution {
  readonly opts: DynResOptions;
  /** Current factor in [minScale, 1]. */
  scale = 1;
  /** Median of the window at the last evaluation, seconds (0 before the window is full). */
  medianS = 0;
  /** Seconds (governor time) of the last step, or -1. */
  lastChangeT = -1;
  /** The window's median CPU work was over `cpuBoundRatio` x budget at the last evaluation (needs `cpuS` fed). */
  cpuBound = false;
  private readonly ring: Float64Array;
  private readonly scratch: Float64Array;
  private readonly cpuRing: Float64Array;
  private cpuN = 0;
  private lastBudgetS = 0;
  private n = 0;
  private head = 0;
  private t = 0;
  private lastDownT = -1e9;
  private lastUpT = -1e9;
  private headroomS = 0;
  private upWaitS: number;

  constructor(opts: Partial<DynResOptions> = {}) {
    this.opts = { ...DYN_RES_DEFAULTS, ...opts };
    this.ring = new Float64Array(this.opts.window);
    this.scratch = new Float64Array(this.opts.window);
    this.cpuRing = new Float64Array(this.opts.window);
    this.upWaitS = this.opts.upAfterS;
  }

  /** Back to full scale with an empty window (new race / restart). */
  reset(): void {
    this.scale = 1;
    this.medianS = 0;
    this.lastChangeT = -1;
    this.cpuBound = false;
    this.cpuN = 0;
    this.n = 0;
    this.head = 0;
    this.t = 0;
    this.lastDownT = -1e9;
    this.lastUpT = -1e9;
    this.headroomS = 0;
    this.upWaitS = this.opts.upAfterS;
  }

  /** Time the governor has run (excludes paused / hidden frames), seconds. */
  get time(): number {
    return this.t;
  }

  /**
   * True while the governor is working on a miss: above its floor, not CPU-bound, and the window is over budget or a
   * step was taken within `adjustingS`. The frame pacer waits for it before it locks to a lower rate.
   */
  get adjusting(): boolean {
    const o = this.opts;
    if (this.cpuBound || this.scale <= o.minScale + 1e-9) return false;
    return (
      (this.medianS > 0 && this.medianS >= o.downRatio * this.lastBudgetS) ||
      (this.lastChangeT >= 0 && this.t - this.lastChangeT < o.adjustingS)
    );
  }

  /**
   * One displayed frame: `frameS` its duration, `budgetS` the vsync interval (the frame pacer: divisor x refresh).
   * Frames while paused or hidden are ignored entirely (`active` false). `cpuS` (optional) is the frame's CPU work
   * time: while its window median is over `cpuBoundRatio` x budget the frame is CPU-bound and the governor does not
   * step down. Returns the (possibly new) scale.
   */
  update(frameS: number, budgetS: number, active = true, cpuS = 0): number {
    if (!active || !(budgetS > 0) || !(frameS > 0)) return this.scale;
    const o = this.opts;
    this.t += frameS;
    if (this.t < o.warmupS) return this.scale;
    this.lastBudgetS = budgetS;
    this.ring[this.head] = frameS;
    this.cpuRing[this.head] = cpuS > 0 ? cpuS : 0;
    if (cpuS > 0 && this.cpuN < o.window) this.cpuN++;
    this.head = (this.head + 1) % o.window;
    if (this.n < o.window) this.n++;
    if (this.n < o.window) return this.scale;

    this.medianS = this.median();
    this.cpuBound = this.cpuN >= o.window && this.cpuMedian() > o.cpuBoundRatio * budgetS;
    if (this.medianS >= o.downRatio * budgetS) {
      this.headroomS = 0;
      if (!this.cpuBound && this.scale > o.minScale + 1e-9 && this.t - this.lastDownT >= o.downIntervalS) {
        if (this.t - this.lastUpT < 2 * this.upWaitS) this.upWaitS = Math.min(this.upWaitS * 2, MAX_UP_WAIT_S);
        this.setScale(this.scale - o.step);
        this.lastDownT = this.t;
        this.restartWindow();
      }
    } else if (this.medianS <= o.upRatio * budgetS) {
      this.headroomS += frameS;
      if (this.scale < 1 - 1e-9 && this.headroomS >= this.upWaitS && this.t - this.lastDownT >= o.blockUpAfterDownS) {
        this.setScale(this.scale + o.step);
        this.lastUpT = this.t;
        this.headroomS = 0;
        this.restartWindow();
      }
    } else {
      this.headroomS = 0;
    }
    return this.scale;
  }

  private setScale(v: number): void {
    this.scale = Math.round(Math.min(1, Math.max(this.opts.minScale, v)) * 1e4) / 1e4;
    this.lastChangeT = this.t;
  }

  /** After a step the old samples describe the old resolution: measure afresh. */
  private restartWindow(): void {
    this.n = 0;
    this.cpuN = 0;
    this.head = 0;
  }

  private median(): number {
    return this.sortedMiddle(this.ring);
  }

  private cpuMedian(): number {
    return this.sortedMiddle(this.cpuRing);
  }

  private sortedMiddle(ring: Float64Array): number {
    const s = this.scratch;
    const w = this.opts.window;
    for (let i = 0; i < w; i++) {
      const v = ring[i]!;
      let j = i;
      while (j > 0 && s[j - 1]! > v) {
        s[j] = s[j - 1]!;
        j--;
      }
      s[j] = v;
    }
    return s[w >> 1]!;
  }
}

/** Absolute render scale: the user's renderScale times the governor factor, never below the floor. */
export function effectiveRenderScale(renderScale: number, factor: number, floor: number): number {
  return Math.max(floor, renderScale * factor);
}
