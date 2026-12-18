// Frame pacer, "Steady frame rate" (pure TS, DOM-free, allocation-free, presentation only: the sim never sees it).
//
// On a 120 Hz screen a frame that costs 9-13 ms misses every other refresh, so the frames come after 8.3 and 16.7 ms
// in turn: judder. Like a console the pacer then locks to an even fraction of the refresh rate (120 -> 60 -> 40 -> 30)
// and goes back up only when there is real headroom. Its state is a divisor n: draw every n-th display refresh.
//
// Per rAF callback the app calls `shouldDraw(rawDt, active)`; for a callback that drew, `frameDone(cpuS)` follows with
// the CPU work time of the frame. `elapsed` (valid after a `true`) is the real time since the last drawn frame: the
// frame dt, so the fixed-tick sim keeps advancing by real time.
//
// `rawDt` must come from the frame timestamps (frameStamp.ts): performance.now() intervals hide the judder.
//
// - Refresh estimate: a FrameClock fed every raw callback interval, also in the menu and while loading (`observe`) (skipped callbacks still arrive every refresh when
//   locked). The estimate collapses to the frame time when every callback is a miss behind a backlog, so the pacer
//   keeps a trusted period: it follows a lower estimate at once, a higher one (a slower screen) only after `adoptS` of menu
//   callbacks (`observe(dt, true)`), and `reset()` keeps it. In a race, on the loading screen and under the pause menu a longer interval proves nothing: every
//   callback may simply be slow (a race the pacer cannot lock: the setting off, a frame cap the game cannot hold, a
//   screen under 60 Hz), and the frame clock snaps the sim's dt to this period (FrameClock.ts). A window moved to a
//   slower screen in a race is noticed at the next menu visit. Unknown, under `minPeriodS`, or with many sub-4 ms callbacks (a measuring harness with vsync off) = never lock.
//   A lock must leave at least `minFps` (60 Hz: n <= 2, 75: 2, 100: 3, 120 / 144: 4).
// - Draw when the time since the last drawn frame >= (n - 0.5) periods (robust to rAF jitter, never skips a late callback).
// - Up: a drawn frame is "late" when it came later than (n + 0.5) periods after the previous one. Over a window of
//   `windowS` the late share above `upShare` raises n; a hitch or a short burst stays under it. When `jumpShare` of the
//   frames took longer than (n + 1.5) periods, n jumps to the one that fits the window's median.
// - Down is a probe: after `probeAfterS` at n without a window over `calmShare`, and a median CPU work under
//   `cpuProbeRatio` x (n - 1) periods, try n - 1 with a short fast window (`probeWindowS`, `probeShare`) for
//   `probeFastS`. Locking again within `probeFailS` doubles the wait (up to `probeMaxWaitS`); surviving resets it.
// - Frames while inactive (paused, hidden, menu, loading) are ignored and always drawn; after them and after a
//   `reset()` (new race) the first `warmupS` are ignored too. `reset()` keeps n: the machine did not get faster.

import { FrameClock } from "./FrameClock";

export interface FramePacerOptions {
  /** Largest divisor (120 Hz -> 4 = 30 fps). */
  maxDivisor: number;
  /** A lock never leaves fewer frames per second than this. */
  minFps: number;
  /** Seconds ignored after a reset and after inactive frames. */
  warmupS: number;
  /** Seconds ignored after a divisor change (the presentation queue drains). */
  settleS: number;
  /** Evaluation window in drawn-frame seconds, and the fewest frames it needs. */
  windowS: number;
  minFrames: number;
  /** Late share of a window that raises n. */
  upShare: number;
  /** Share of frames over (n + 1.5) periods that makes n jump straight to the fitting divisor. */
  jumpShare: number;
  /** A window over this late share is not calm (restarts the wait before a probe). */
  calmShare: number;
  /** Calm seconds at n before a probe to n - 1 (the first wait; doubles per failed probe). */
  probeAfterS: number;
  probeMaxWaitS: number;
  /** Median CPU work must be under this x (n - 1) periods to probe. */
  cpuProbeRatio: number;
  /** While probing (first `probeFastS` seconds): short window and its late share. */
  probeWindowS: number;
  probeShare: number;
  probeFastS: number;
  /** Raising n within this many seconds of a probe = the probe failed. */
  probeFailS: number;
  /** Estimated refresh period under this (over ~285 Hz) never locks. */
  minPeriodS: number;
  /** A raw callback interval under this counts as "fast"; more than `fastShareMax` of recent ones = no lock. */
  fastCallbackS: number;
  fastShareMax: number;
  /** An estimate over 1.2 x the trusted period is believed after this many seconds of menu callbacks. */
  adoptS: number;
}

export const FRAME_PACER_DEFAULTS: FramePacerOptions = {
  maxDivisor: 4,
  minFps: 30,
  warmupS: 2,
  settleS: 0.15,
  windowS: 1.5,
  minFrames: 6,
  upShare: 0.12,
  jumpShare: 0.3,
  calmShare: 0.05,
  probeAfterS: 8,
  probeMaxWaitS: 120,
  cpuProbeRatio: 0.8,
  probeWindowS: 0.4,
  probeShare: 0.15,
  probeFastS: 2,
  probeFailS: 6,
  minPeriodS: 0.0035,
  fastCallbackS: 0.0035,
  fastShareMax: 0.05,
  adoptS: 10,
};

const IV_RING = 512;
const CPU_RING = 128;
const FAST_ALPHA = 0.02;

/** Median of the first `n` entries of `ring`, using `scratch` (insertion sort: n is small, runs rarely). */
function medianOf(ring: Float64Array, n: number, scratch: Float64Array): number {
  if (n <= 0) return 0;
  for (let i = 0; i < n; i++) {
    const v = ring[i]!;
    let j = i;
    while (j > 0 && scratch[j - 1]! > v) {
      scratch[j] = scratch[j - 1]!;
      j--;
    }
    scratch[j] = v;
  }
  return scratch[n >> 1]!;
}

export class FramePacer {
  readonly opts: FramePacerOptions;
  /** Real seconds since the last drawn frame, as of the last `shouldDraw` that returned true. */
  elapsed = 0;
  /** Set by the app each frame: raising n is postponed (the dynamic resolution governor is still fixing the miss). */
  holdUp = false;
  /** Late share of the last evaluated window (debug). */
  missShare = 0;
  /** Current wait before the next probe, seconds (debug). */
  probeWaitS: number;

  private readonly clock = new FrameClock();
  private n = 1;
  private trusted = 0;
  private highS = 0;
  private acc = 0;
  private fastEma = 0;
  private wasActive = false;
  private engaged = false;
  private drawActive = false;
  private graceS: number;
  private settleS = 0;
  private windowPeriod = 0;
  // window
  private winT = 0;
  private winN = 0;
  private winLate = 0;
  private winBig = 0;
  private readonly ivRing = new Float64Array(IV_RING);
  private readonly ivScratch = new Float64Array(IV_RING);
  private calmS = 0;
  // cpu work ring (survives windows, not resets)
  private readonly cpuRing = new Float64Array(CPU_RING);
  private readonly cpuScratch = new Float64Array(CPU_RING);
  private cpuN = 0;
  private cpuHead = 0;
  // probe
  private probing = false;
  private sinceProbeS = 0;

  constructor(opts: Partial<FramePacerOptions> = {}) {
    this.opts = { ...FRAME_PACER_DEFAULTS, ...opts };
    this.probeWaitS = this.opts.probeAfterS;
    this.graceS = this.opts.warmupS;
  }

  /** Draw every `divisor`-th refresh. 1 = no pacing. */
  get divisor(): number {
    return this.n;
  }

  /** Estimated display refresh period in seconds (0 until known). */
  get refreshPeriod(): number {
    return this.trusted;
  }

  /** The dynamic resolution budget: n refresh periods, or `fallback` while the period is unknown. */
  budgetS(fallback: number): number {
    const p = this.trusted;
    return p > 0 ? this.n * p : fallback;
  }

  /** The largest divisor the current estimate allows (1 = never lock). */
  get maxLock(): number {
    return this.maxN();
  }

  /** A new race: windows and the warm-up start over, n and the probe wait stay. */
  reset(): void {
    this.acc = 0;
    this.wasActive = false;
    this.clearWindow();
    this.cpuN = 0;
    this.cpuHead = 0;
    this.calmS = 0;
    this.probing = false;
    this.sinceProbeS = 0;
    this.graceS = this.opts.warmupS;
    this.settleS = 0;
    this.holdUp = false;
    this.missShare = 0;
  }

  /** Pacing is off (frame cap, setting, no race): n = 1 and everything cleared. Returns the time still carried. */
  suspend(): number {
    const carry = this.acc;
    this.acc = 0;
    if (this.engaged) {
      this.engaged = false;
      this.n = 1;
      this.probeWaitS = this.opts.probeAfterS;
      this.reset();
    }
    return carry;
  }

  /**
   * One rAF callback. `rawDt` the interval since the previous callback (s); `active` false while paused, hidden, in a
   * menu or loading. True = draw this callback (then `elapsed` is the frame dt).
   */
  shouldDraw(rawDt: number, active: boolean): boolean {
    const o = this.opts;
    const dt = rawDt > 0 ? rawDt : 0;
    this.engaged = true;
    this.acc += dt;
    this.observe(dt);
    if (!active) {
      this.wasActive = false;
      this.drawActive = false;
      return this.draw();
    }
    if (!this.wasActive) {
      // coming back from inactive frames: nothing measured so far describes the pace of the race
      this.wasActive = true;
      this.clearWindow();
      this.graceS = o.warmupS;
      this.settleS = 0;
    }
    this.fastEma += ((dt < o.fastCallbackS ? 1 : 0) - this.fastEma) * FAST_ALPHA;
    const p = this.trusted;
    const maxN = this.maxN();
    if (this.n > maxN) this.setDivisor(maxN);
    if (p > 0 && Math.abs(p - this.windowPeriod) > 0.15 * this.windowPeriod) {
      // another refresh rate (the window moved screens): old windows are meaningless
      this.clearWindow();
      this.windowPeriod = p;
    }
    this.drawActive = true;
    if (this.n > 1 && this.acc < (this.n - 0.5) * p) return false;
    return this.draw();
  }

  /**
   * Feeds the refresh estimate one callback interval (`shouldDraw` does it itself): call it while nothing is paced.
   * `menu`: the callback belongs to a menu screen (no race is drawn, loaded or paused): only these may show that the
   * display got slower.
   */
  observe(rawDt: number, menu = false): void {
    if (!(rawDt > 0)) return;
    this.clock.next(rawDt);
    this.trust(rawDt, menu);
  }

  /** The drawn frame's CPU work time (s). Call after every `shouldDraw` that returned true. */
  frameDone(cpuS: number): void {
    if (!this.drawActive) return;
    const o = this.opts;
    const iv = this.elapsed;
    this.cpuRing[this.cpuHead] = cpuS > 0 ? cpuS : 0;
    this.cpuHead = (this.cpuHead + 1) % CPU_RING;
    if (this.cpuN < CPU_RING) this.cpuN++;
    if (this.graceS > 0) {
      this.graceS -= iv;
      return;
    }
    if (this.settleS > 0) {
      this.settleS -= iv;
      return;
    }
    const p = this.trusted;
    if (!(p > 0)) return;
    if (this.probing) {
      this.sinceProbeS += iv;
      if (this.sinceProbeS >= o.probeFailS) {
        this.probing = false;
        this.probeWaitS = o.probeAfterS; // survived
      }
    }
    this.ivRing[this.winN % IV_RING] = iv;
    this.winN++;
    this.winT += iv;
    if (iv > (this.n + 0.5) * p) this.winLate++;
    if (iv > (this.n + 1.5) * p) this.winBig++;
    const fast = this.probing && this.sinceProbeS < o.probeFastS;
    if (this.winT >= (fast ? o.probeWindowS : o.windowS) && this.winN >= o.minFrames) this.evaluate(p, fast);
  }

  private evaluate(p: number, fast: boolean): void {
    const o = this.opts;
    const share = this.winLate / this.winN;
    this.missShare = share;
    const maxN = this.maxN();
    if (share > (fast ? o.probeShare : o.upShare)) {
      if (this.n < maxN && !this.holdUp) {
        let target = this.n + 1;
        if (this.winBig / this.winN >= o.jumpShare) {
          const m = medianOf(this.ivRing, Math.min(this.winN, IV_RING), this.ivScratch);
          target = Math.max(target, Math.ceil(m / p - 0.2));
        }
        if (this.probing) this.probeWaitS = Math.min(this.probeWaitS * 2, o.probeMaxWaitS); // the probe failed
        this.probing = false;
        this.setDivisor(Math.min(target, maxN));
        return;
      }
      this.calmS = 0;
      this.clearWindow();
      return;
    }
    if (share > o.calmShare) this.calmS = 0;
    else this.calmS += this.winT;
    this.clearWindow();
    if (this.n > 1 && !this.probing && this.calmS >= this.probeWaitS) {
      const cpu = medianOf(this.cpuRing, this.cpuN, this.cpuScratch);
      if (cpu < o.cpuProbeRatio * (this.n - 1) * p) {
        this.probing = true;
        this.sinceProbeS = 0;
        this.setDivisor(this.n - 1);
      }
    }
  }

  /** Updates the trusted period from the clock's estimate (see the header). */
  private trust(dt: number, menu: boolean): void {
    const est = this.clock.refreshPeriod;
    if (!(est > 0)) return;
    const t = this.trusted;
    if (t === 0 || est < t * 0.85) {
      this.trusted = est;
      this.highS = 0;
    } else if (est > t * 1.2) {
      if (menu) this.highS += dt; // a race's long intervals are no evidence: its own frames may be what is slow
      if (this.highS >= this.opts.adoptS) {
        this.trusted = est;
        this.highS = 0;
      }
    } else {
      this.highS = 0;
      this.trusted = t + (est - t) * 0.01;
    }
  }

  private draw(): boolean {
    this.elapsed = this.acc;
    this.acc = 0;
    return true;
  }

  private setDivisor(n: number): void {
    if (n === this.n) return;
    this.n = n;
    this.calmS = 0;
    this.settleS = this.opts.settleS;
    this.clearWindow();
  }

  private clearWindow(): void {
    this.winT = 0;
    this.winN = 0;
    this.winLate = 0;
    this.winBig = 0;
  }

  /** Largest divisor the refresh estimate allows; 1 = no locking at all. */
  private maxN(): number {
    const o = this.opts;
    const p = this.trusted;
    if (!(p > 0) || p < o.minPeriodS || this.fastEma > o.fastShareMax) return 1;
    return Math.max(1, Math.min(o.maxDivisor, Math.floor(1 / (o.minFps * p) + 0.05)));
  }
}
