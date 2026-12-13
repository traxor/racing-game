// Helpers for checks that must not depend on how busy the host is (pure Node, no DOM).
//
// Two kinds of timing check fail on a loaded machine (other workers, CI runners) without the code being wrong:
//  - a COST budget ("this takes under N ms"): measure the work, not the waiting. `cpuMs()` is the CPU time the process
//    used (user + system), which a descheduled process does not accumulate; `bestOf()` takes the minimum of N repeated
//    measurements (a regression moves the minimum, scheduler noise only moves the tail).
//  - a KEEPING-UP check ("the loop never fell behind", "a correction under N cm"): a lateness the host caused (the process
//    was not running) is not the code's fault, but a probe in the same process cannot tell a slow step under CPU contention
//    from a stall reliably, so such checks stay strict and the HARNESS judges the host: `StallProbe` runs around every
//    netsim section (`HostHealth`), and a section that failed on a run `hostDisturbed` says the host stalled is played
//    again alone (scripts/netsim.mjs). A misread stall then costs one replay on a quiet host, never a hidden fault.
// Limits stay in `timeBudget()` (timeBudget.ts); these helpers only make the measurement honest.

/** CPU time used by the calling thread so far (user + system), in ms: `process.threadCpuUsage` (Node 23.9+), else the
 *  whole process's `cpuUsage` (which also counts V8's GC / JIT helper threads and so reads high). 0 without either. */
export function cpuMs(): number {
  const p = (
    globalThis as {
      process?: {
        threadCpuUsage?: () => { user: number; system: number };
        cpuUsage?: () => { user: number; system: number };
      };
    }
  ).process;
  const f = p?.threadCpuUsage ?? p?.cpuUsage;
  if (!p || !f) return 0;
  const u = f.call(p);
  return (u.user + u.system) / 1000;
}

/** A clock for timing work: the CPU time (`cpuMs`), or the wall clock where the process has none. Differences of two
 *  readings are the cost of what ran between them, without the time the host kept the process waiting. */
export function workMs(): number {
  return cpuMs() > 0 ? cpuMs() : performance.now();
}

/** Runs `fn` and returns its CPU time and wall time in ms (CPU is 0 where `cpuMs` is unavailable: use wall). */
export function measureCpu<T>(fn: () => T): { value: T; cpu: number; wall: number } {
  const c0 = cpuMs();
  const w0 = performance.now();
  const value = fn();
  const wall = performance.now() - w0;
  const cpu = cpuMs() - c0;
  return { value, cpu: cpu > 0 ? cpu : wall, wall };
}

/** The smaller of `n` measurements: the cost of the work with the scheduler noise removed. */
export function bestOf(n: number, measure: () => number): number {
  let best = Infinity;
  for (let i = 0; i < Math.max(1, n); i++) best = Math.min(best, measure());
  return best;
}

export async function bestOfAsync(n: number, measure: () => Promise<number>): Promise<number> {
  let best = Infinity;
  for (let i = 0; i < Math.max(1, n); i++) best = Math.min(best, await measure());
  return best;
}

export function median(v: readonly number[]): number {
  if (v.length === 0) return 0;
  const a = [...v].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
}

export interface WakeGap {
  /** Wall time between two wake-ups, ms. */
  wallMs: number;
  /** CPU time the process used in between, ms. */
  cpuMs: number;
  /** The interval that was asked for, ms. */
  intervalMs: number;
}

export interface StallRules {
  /** A wake-up later than this (beyond the interval) can be a stall, ms. */
  minLateMs: number;
  /** ... if the process used less than this share of the wall time as CPU. */
  maxCpuShare: number;
}

export const DEFAULT_STALL_RULES: StallRules = { minLateMs: 20, maxCpuShare: 0.5 };

/** "stall" = the host did not run the process (late, little CPU used); "busy" = late because the process itself was
 *  working (not the host's doing); "ok" = on time. */
export function classifyGap(g: WakeGap, rules: StallRules = DEFAULT_STALL_RULES): "ok" | "stall" | "busy" {
  const late = g.wallMs - g.intervalMs;
  if (late < rules.minLateMs) return "ok";
  return g.cpuMs < rules.maxCpuShare * g.wallMs ? "stall" : "busy";
}

/** A stretch of wall time (performance.now() ms) in which the host did not run the process. */
export interface Stall {
  from: number;
  to: number;
}

export interface StallReport {
  stalls: Stall[];
  /** Wall time watched, ms. */
  watchedMs: number;
  /** Sum of the stalls, ms. */
  stalledMs: number;
  /** Number of wake-ups that were late because the process itself was busy. */
  busyWakes: number;
}

/** Watches the event loop: an interval timer, each wake-up compared with the CPU the process used since the last. */
export class StallProbe {
  private timer: ReturnType<typeof setInterval> | null = null;
  private last = 0;
  private lastCpu = 0;
  private started = 0;
  private readonly stalls: Stall[] = [];
  private busyWakes = 0;

  constructor(
    private readonly intervalMs = 5,
    private readonly rules: StallRules = DEFAULT_STALL_RULES,
  ) {}

  start(): this {
    this.started = this.last = performance.now();
    this.lastCpu = cpuMs();
    this.timer = setInterval(() => this.wake(), this.intervalMs);
    return this;
  }

  private wake(): void {
    const now = performance.now();
    const c = cpuMs();
    const kind = classifyGap(
      { wallMs: now - this.last, cpuMs: c - this.lastCpu, intervalMs: this.intervalMs },
      this.rules,
    );
    if (kind === "stall") this.stalls.push({ from: this.last, to: now });
    else if (kind === "busy") this.busyWakes++;
    this.last = now;
    this.lastCpu = c;
  }

  /** Stalls so far (the live list). */
  get list(): readonly Stall[] {
    return this.stalls;
  }

  stop(): StallReport {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    return {
      stalls: this.stalls,
      watchedMs: performance.now() - this.started,
      stalledMs: this.stalls.reduce((s, x) => s + (x.to - x.from), 0),
      busyWakes: this.busyWakes,
    };
  }
}

/** A measurement taken at a time: seconds into the run and its value (a correction's size, a lateness ...). */
export interface TimedValue {
  atS: number;
  value: number;
}

/** A stretch of the run (seconds) a disturbance from outside the code under test covers: a host stall, a late input. */
export interface Disturbance {
  fromS: number;
  toS: number;
}

/**
 * Splits timed measurements into the ones a disturbance explains and the clean rest. A measurement at `t` is explained when
 * some disturbance `[fromS, toS]` covers it: the effect shows up to `afterS` seconds after the disturbance ends, and
 * `beforeS` seconds before it starts (two clocks read a frame apart).
 */
export function splitByDisturbance(
  events: readonly TimedValue[],
  disturbances: readonly Disturbance[],
  afterS: number,
  beforeS = 0,
): { clean: TimedValue[]; explained: TimedValue[] } {
  const clean: TimedValue[] = [];
  const explained: TimedValue[] = [];
  for (const e of events) {
    const hit = disturbances.some((d) => e.atS >= d.fromS - beforeS && e.atS <= d.toS + afterS);
    (hit ? explained : clean).push(e);
  }
  return { clean, explained };
}

export function maxValue(v: readonly TimedValue[]): number {
  let m = 0;
  for (const e of v) if (e.value > m) m = e.value;
  return m;
}

/** The share (0..1) of `[0, totalS]` that `splitByDisturbance`'s windows cover: how much of the run was disturbed, so a run
 *  in which everything is "explained" can be told from one that was observed. */
export function disturbedShare(
  disturbances: readonly Disturbance[],
  afterS: number,
  beforeS: number,
  totalS: number,
): number {
  if (totalS <= 0) return 0;
  const w = disturbances
    .map((d) => [Math.max(0, d.fromS - beforeS), Math.min(totalS, d.toS + afterS)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let covered = 0;
  let end = 0;
  for (const [a, b] of w) {
    const from = Math.max(a, end);
    if (b > from) covered += b - from;
    end = Math.max(end, b);
  }
  return covered / totalS;
}

/** How the host treated one whole netsim / sim section: what the harness (scripts/netsim.mjs) judges a failure's retry by. */
export interface HostHealth {
  /** Wall time watched, ms. */
  watchedMs: number;
  /** Sum of the stalls (`StallProbe`), ms. */
  stalledMs: number;
  /** Number of stalls. */
  stalls: number;
  /** The longest stall, ms. */
  maxStallMs: number;
  /** CPU time the process used over the section (whole process: GC and helper threads included), ms. */
  cpuMs: number;
}

export function hostHealthOf(rep: StallReport, cpuMs: number): HostHealth {
  let maxStallMs = 0;
  for (const s of rep.stalls) maxStallMs = Math.max(maxStallMs, s.to - s.from);
  return { watchedMs: rep.watchedMs, stalledMs: rep.stalledMs, stalls: rep.stalls.length, maxStallMs, cpuMs };
}

/** When a failed section's run counts as disturbed by the host (and may be played again): a stall of at least `maxStallMs`,
 *  or stalls adding up to `stalledShare` of the run. Below both, the host ran the process on time: a failure is the code's. */
export interface RetryRules {
  maxStallMs: number;
  stalledShare: number;
}

// any stall the probe records (20 ms+ late while the process was not busy): the netcode's own adaptive buffers (interpolation
// delay, input lead) react to a gap of about a tick, so even a 26 ms stall can move a check under CPU contention (measured:
// missile-hit-replicated's interpolation delay 6 -> 7 ticks with a single 26 ms stall, 12 busy loops on 12 cores). A quiet host
// records none (0 stalls in 550 sections of 10 CI-like runs), so this costs nothing there; a slow tick or a stalled server loop
// keeps the process busy or asleep on purpose and is never a stall
export const RETRY_RULES: RetryRules = { maxStallMs: DEFAULT_STALL_RULES.minLateMs, stalledShare: 0.01 };

/** True when `h` shows the host kept the process from running long enough to explain a wall-clock failure. */
export function hostDisturbed(h: HostHealth | undefined, rules: RetryRules = RETRY_RULES): boolean {
  if (!h || !(h.watchedMs > 0)) return false;
  return h.maxStallMs >= rules.maxStallMs || h.stalledMs >= rules.stalledShare * h.watchedMs;
}

/** One line for a report: how much the host stalled a run. */
export function describeHost(h: HostHealth | undefined): string {
  if (!h) return "no host record";
  const share = h.watchedMs > 0 ? (100 * h.stalledMs) / h.watchedMs : 0;
  return `host stalled the process ${h.stalls} times, ${h.stalledMs.toFixed(0)} ms of ${(h.watchedMs / 1000).toFixed(1)} s (${share.toFixed(1)}%), longest ${h.maxStallMs.toFixed(0)} ms; CPU ${(h.cpuMs / 1000).toFixed(1)} s`;
}
