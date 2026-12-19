// Unit suites: the frame pacer "Steady frame rate" (app/framePacer.ts) on a simulated display, the dynamic resolution
// governor's CPU-bound rule, and the setting.
import { DEFAULT_SETTINGS } from "../app/AppState";
import { DynamicResolution } from "../app/dynamicResolution";
import { FrameClock } from "../app/FrameClock";
import { FramePacer } from "../app/framePacer";
import { FrameStamp } from "../app/frameStamp";
import { FpsMeter } from "../app/fpsMeter";
import { parseSettings } from "../app/Settings";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

interface Cfg {
  hz: number;
  /** Time a frame takes from start to done (the whole pipeline), s. */
  workS: number;
  /** What the app measures around the frame (CPU only), s. Default = workS. */
  cpuS?: number;
  /** rAF timestamp jitter, +- s. */
  jitterS?: number;
  /** Frames that may wait for presentation before rAF callbacks stop coming (back-pressure). */
  queue?: number;
}

/**
 * A display: a vsync every 1/hz. A rAF callback comes at each vsync unless `queue` frames are still waiting to be
 * presented. A frame starts at its callback (or when the previous one is done: one serial pipeline), takes the work
 * time, and is presented at the next refresh after it finishes. The pacer sees the intervals between the callbacks
 * that came, as the app does.
 */
class SimDisplay {
  t = 0;
  readonly period: number;
  active = true;
  /** Per-frame work override by time, s (a hitch, work that falls). */
  workAt: ((t: number) => number) | null = null;
  cpuAt: ((t: number) => number) | null = null;
  readonly presented: number[] = []; // presentation time in refreshes
  readonly dividers: number[] = []; // the pacer's divisor at each drawn frame
  private vsync = 0;
  private lastCb = 0;
  private free = 0;
  private seed = 12345;
  private pending: number[] = [];

  constructor(
    readonly pacer: FramePacer,
    readonly cfg: Cfg,
  ) {
    this.period = 1 / cfg.hz;
  }

  private rnd(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** Runs `seconds` of display time. */
  run(seconds: number): void {
    const end = this.t + seconds;
    const cap = this.cfg.queue ?? 2;
    const jit = this.cfg.jitterS ?? 0;
    while (this.t < end) {
      this.vsync++;
      const tv = this.vsync * this.period;
      this.t = tv;
      while (this.pending.length > 0 && this.pending[0]! <= tv + 1e-9) this.pending.shift();
      if (this.pending.length >= cap) continue;
      const stamp = tv + (jit > 0 ? (this.rnd() * 2 - 1) * jit : 0);
      const raw = stamp - this.lastCb;
      this.lastCb = stamp;
      if (!this.pacer.shouldDraw(raw, this.active)) continue;
      const w = this.workAt ? this.workAt(tv) : this.cfg.workS;
      const cpu = this.cpuAt ? this.cpuAt(tv) : (this.cfg.cpuS ?? w);
      const start = Math.max(tv, this.free);
      const finish = start + w;
      this.free = finish;
      const present = Math.max(Math.ceil(finish / this.period - 1e-9), this.vsync + 1);
      this.pending.push(present * this.period);
      this.presented.push(present);
      this.dividers.push(this.pacer.divisor);
      this.pacer.frameDone(cpu);
    }
  }

  /** Presentation intervals (refreshes) of the frames presented after time `from`. */
  intervalsAfter(from: number): number[] {
    const out: number[] = [];
    const first = Math.ceil(from / this.period);
    for (let i = 1; i < this.presented.length; i++)
      if (this.presented[i - 1]! >= first) out.push(this.presented[i]! - this.presented[i - 1]!);
    return out;
  }
}

function sim(cfg: Cfg, opts: ConstructorParameters<typeof FramePacer>[0] = {}): SimDisplay {
  return new SimDisplay(new FramePacer(opts), cfg);
}

/** Runs until the divisor first reaches `n` (or `limit` s); returns the time, or -1. */
function timeToDivisor(d: SimDisplay, n: number, limit: number): number {
  const step = 0.05;
  while (d.t < limit) {
    d.run(step);
    if (d.pacer.divisor === n) return d.t;
  }
  return -1;
}

function lockChecks(r: UnitRecorder): void {
  // 120 Hz, 10 ms: locks to 60 within the warm-up + one window, then every frame is exactly 2 refreshes
  const a = sim({ hz: 120, workS: 0.01, jitterS: 0.0004 });
  const tLock = timeToDivisor(a, 2, 8);
  r.ok("120 Hz / 10 ms: locks to 2 within 4 s of a race start", tLock > 0 && tLock <= 4, tLock.toFixed(2), "0 .. 4");
  a.run(10);
  const iv = a.intervalsAfter(tLock + 0.5);
  r.ok(
    "120 Hz / 10 ms: locked frames are exactly 2 refreshes",
    iv.length > 500 && iv.every((v) => v === 2),
    `${iv.length}`,
  );
  r.eq("120 Hz / 10 ms: stays at 2 (CPU work too high to probe)", a.pacer.divisor, 2);
  r.near("refresh estimate: 120 Hz", 1 / a.pacer.refreshPeriod, 120, 1);

  // an easy load never locks
  const b = sim({ hz: 120, workS: 0.006, jitterS: 0.0004 });
  b.run(60);
  r.eq("120 Hz / 6 ms: stays at 120", Math.max(...b.dividers), 1);
  const c = sim({ hz: 60, workS: 0.01, jitterS: 0.0004 });
  c.run(60);
  r.eq("60 Hz / 10 ms: stays at 60", Math.max(...c.dividers), 1);

  // 60 Hz screen that cannot hold 60: 30
  const d = sim({ hz: 60, workS: 0.02, jitterS: 0.0004 });
  const t30 = timeToDivisor(d, 2, 10);
  r.ok("60 Hz / 20 ms: locks to 2 (30 fps)", t30 > 0 && t30 <= 5, t30.toFixed(2));
  d.run(30);
  r.eq("60 Hz / 20 ms: never past 30 fps", d.pacer.divisor, 2);
  // the lock never leaves under 30 fps: the largest divisor follows the refresh rate (a light load shows the screen)
  const caps: [number, number][] = [
    [60, 2],
    [75, 2],
    [100, 3],
    [120, 4],
    [144, 4],
  ];
  for (const [hz, want] of caps) {
    const x = sim({ hz, workS: 0.002, jitterS: 0.0002 });
    x.run(5);
    r.eq(`${hz} Hz: largest lock is ${want} (>= 30 fps)`, x.pacer.maxLock, want);
  }

  // 100 Hz and 144 Hz
  const e = sim({ hz: 100, workS: 0.012, jitterS: 0.0004 });
  r.ok("100 Hz / 12 ms: locks to 2", timeToDivisor(e, 2, 10) > 0);
  e.run(20);
  r.eq("100 Hz / 12 ms: stays at 2", e.pacer.divisor, 2);
  const f = sim({ hz: 144, workS: 0.01, jitterS: 0.0003 });
  r.ok("144 Hz / 10 ms: locks to 2", timeToDivisor(f, 2, 10) > 0);
  f.run(20);
  r.eq("144 Hz / 10 ms: stays at 2", f.pacer.divisor, 2);
  const g = sim({ hz: 144, workS: 0.016, jitterS: 0.0003 });
  g.run(30);
  r.eq("144 Hz / 16 ms: locks to 3", g.pacer.divisor, 3);
  const k = sim({ hz: 60, workS: 0.028, jitterS: 0.0003 });
  k.run(30);
  r.eq("60 Hz / 28 ms: locks to 2", k.pacer.divisor, 2);
}

function hitchChecks(r: UnitRecorder): void {
  // one 60 ms hitch, and a short burst, do not lock
  const a = sim({ hz: 120, workS: 0.005, jitterS: 0.0004 });
  a.workAt = (t) => (t > 10 && t < 10.02 ? 0.06 : 0.005);
  a.run(30);
  r.eq("a single 60 ms hitch does not lock", Math.max(...a.dividers), 1);
  const b = sim({ hz: 120, workS: 0.005, jitterS: 0.0004 });
  b.workAt = (t) => (t > 10 && t < 10.06 ? 0.014 : 0.005); // ~6 slow frames in a window of 180
  b.run(30);
  r.eq("a short burst of slow frames does not lock", Math.max(...b.dividers), 1);
  // sustained 20 % slow frames do
  const c = sim({ hz: 120, workS: 0.005, jitterS: 0.0004 });
  let n = 0;
  c.workAt = () => (n++ % 5 === 0 ? 0.03 : 0.005);
  c.run(30);
  r.ok("a steady stream of slow frames locks", c.pacer.divisor >= 2, String(c.pacer.divisor), ">= 2");
}

function probeChecks(r: UnitRecorder): void {
  // work falls from 10 to 5 ms: back to 120 after the probe wait
  const a = sim({ hz: 120, workS: 0.01, jitterS: 0.0004 });
  a.workAt = (t) => (t < 20 ? 0.01 : 0.005);
  const lock = timeToDivisor(a, 2, 8);
  a.run(20 - a.t);
  r.eq("falling work: locked at 2 before the drop", a.pacer.divisor, 2);
  const back = timeToDivisor(a, 1, 60);
  r.ok("falling work: returns to 120 within 8 s of the drop", back > 20 && back <= 28, back.toFixed(2), "20 .. 28");
  a.run(30);
  r.eq("falling work: stays at 120", a.pacer.divisor, 1);
  r.ok("falling work: locked first", lock > 0);
  r.near("a surviving probe leaves the wait at 8 s", a.pacer.probeWaitS, 8, 1e-9);

  // GPU-bound: the CPU measures 5 ms but the frame costs 10: probes fail and back off, little judder in 5 minutes
  const b = sim({ hz: 120, workS: 0.01, cpuS: 0.005, jitterS: 0.0004 });
  b.run(300);
  const iv = b.intervalsAfter(5); // after the warm-up and the first lock
  const judder = iv.filter((v) => v !== 2).length;
  r.ok(
    "constant 10 ms (cpu 5): judder frames over 5 minutes < 2%",
    judder / iv.length < 0.02,
    (judder / iv.length).toFixed(4),
    "< 0.02",
  );
  r.ok("failed probes back off (wait >= 64 s)", b.pacer.probeWaitS >= 64, String(b.pacer.probeWaitS), ">= 64");
  r.ok("failed probes: back at 2 at the end or probing", b.pacer.divisor <= 2);
  const probes = b.dividers.reduce((acc, v, i) => acc + (i > 0 && v < b.dividers[i - 1]! ? 1 : 0), 0);
  r.range("failed probes: a handful in 5 minutes", probes, 3, 7);
}

function guardChecks(r: UnitRecorder): void {
  // a measuring harness: vsync off, rAF at hundreds of Hz
  for (const hz of [1000, 500, 300]) {
    const a = sim({ hz, workS: 0.003, jitterS: 0.0001 });
    a.run(20);
    r.eq(`${hz} Hz rAF never locks`, Math.max(...a.dividers), 1);
  }
  // an unlucky harness: fast callbacks with occasional long frames
  const b = sim({ hz: 1000, workS: 0.004 });
  let i = 0;
  b.workAt = () => (i++ % 10 === 0 ? 0.03 : 0.0005);
  b.run(30);
  r.eq("fast callbacks with slow frames never lock", Math.max(...b.dividers), 1);

  // inactive frames: always drawn, never measured
  const c = sim({ hz: 120, workS: 0.01, jitterS: 0.0004 });
  c.active = false;
  c.run(30);
  r.eq("inactive: nothing locks", Math.max(...c.dividers), 1);
  r.ok("inactive: every callback draws", c.presented.length > 2900, String(c.presented.length));
  c.active = true;
  c.run(1.5);
  r.eq("after inactive frames the warm-up applies again", c.pacer.divisor, 1);
  r.ok("...then it locks", timeToDivisor(c, 2, c.t + 6) > 0);

  // reset keeps n, clears the windows
  const d = sim({ hz: 120, workS: 0.01 });
  d.run(10);
  const n = d.pacer.divisor;
  d.pacer.reset();
  r.eq("reset keeps the divisor", d.pacer.divisor, n);
  const e = sim({ hz: 120, workS: 0.01 });
  e.run(10);
  const carry = e.pacer.suspend();
  r.ok("suspend: n = 1 and the carried time is returned", e.pacer.divisor === 1 && carry >= 0);

  // hold: while the governor is fixing the miss the pacer waits
  const f = sim({ hz: 120, workS: 0.01, jitterS: 0.0004 });
  f.pacer.holdUp = true;
  f.run(15);
  r.eq("holdUp: no lock", f.pacer.divisor, 1);
  f.pacer.holdUp = false;
  r.ok("holdUp released: locks", timeToDivisor(f, 2, f.t + 6) > 0);
  r.near("budget = n refresh periods", f.pacer.budgetS(0), 2 / 120, 1e-4);
}

function stampChecks(r: UnitRecorder): void {
  const a = new FrameStamp();
  r.eq("first frame: no interval", a.next(1000, 1001), 0);
  // 12 ms of work on 120 Hz: callbacks 12 ms apart, the refreshes they belong to 8.3 / 16.7 ms apart
  r.near("follows the refresh, not the callback", a.next(1008.3, 1013), 0.0083, 1e-9);
  r.near("the long one too", a.next(1025, 1025), 0.0167, 1e-9);
  const t0 = a.next(1025, 1040);
  r.near("a frame outside the animation frame counts by the clock", t0, 0.015, 1e-9);
  r.eq("never negative afterwards", a.next(1033.3, 1041), 0);
  const b = new FrameStamp();
  b.next(null, 500);
  r.near("no timestamp: performance.now()", b.next(null, 516), 0.016, 1e-9);
  // a menu at 120 Hz teaches the pacer the refresh rate before a race whose every frame misses it
  const p = new FramePacer();
  for (let i = 0; i < 120; i++) p.observe(1 / 120);
  r.near("observe: refresh known from light frames", p.refreshPeriod, 1 / 120, 1e-5);
  for (let i = 0; i < 900; i++) {
    const dt = p.divisor >= 3 ? 1 / 120 : (i % 2 ? 2 : 3) / 120; // locked: no backlog, a callback every refresh
    if (p.shouldDraw(dt, true)) p.frameDone(0.018);
  }
  r.eq("a 20 ms race locks to 1/3 of 120 Hz", p.divisor, 3);
}

/** The display's period only gets longer on the word of menu callbacks: slow frames of a race look like a slower screen. */
function periodChecks(r: UnitRecorder): void {
  const P = 1 / 120;
  const menu = (p: FramePacer, dt: number, seconds: number): void => {
    for (let t = 0; t < seconds; t += dt) p.observe(dt, true);
  };
  // a race the pacer does not lock (the setting off, a frame cap the game cannot hold): every callback is a slow frame
  const slowRace = (p: FramePacer, seconds: number): void => {
    for (let t = 0, i = 0; t < seconds; i++) {
      const dt = (i % 4 === 3 ? 4 : 3) * P;
      p.suspend();
      p.observe(dt);
      t += dt;
    }
  };
  const a = new FramePacer();
  menu(a, P, 1);
  slowRace(a, 30);
  r.near("unpaced race, 30 s of slow frames: the period stays", a.refreshPeriod, P, 1e-5);
  // ...so the frame clock keeps a late frame's length (it was cut to 3 refreshes once the period had become 25 ms)
  const clock = new FrameClock();
  for (let i = 0; i < 200; i++) clock.next((i % 4 === 3 ? 4 : 3) * P, a.refreshPeriod);
  r.near("...and a late frame keeps its 4 refreshes", clock.next(4 * P, a.refreshPeriod) / P, 4, 0.05);

  // a screen that allows no lock (50 Hz), paced: the same slow frames, the same answer
  const b = new FramePacer();
  menu(b, 1 / 50, 1);
  for (let t = 0, i = 0; t < 30; i++) {
    const dt = (i % 4 === 3 ? 3 : 2) / 50; // 40 ms: within what the estimate samples
    if (b.shouldDraw(dt, true)) b.frameDone(dt * 0.9);
    t += dt;
  }
  r.eq("50 Hz, paced: no lock", b.divisor, 1);
  r.near("50 Hz, paced, 30 s of slow frames: the period stays", b.refreshPeriod, 1 / 50, 1e-5);

  // the loading screen's long slices and the pause menu over a slow race say nothing either
  const c = new FramePacer();
  menu(c, P, 1);
  for (let t = 0; t < 20; t += 0.042) c.observe(0.042);
  r.near("20 s of loading slices: the period stays", c.refreshPeriod, P, 1e-5);
  for (let t = 0; t < 20; t += 3 * P) c.shouldDraw(3 * P, false);
  r.near("20 s under the pause menu: the period stays", c.refreshPeriod, P, 1e-5);

  // the menu on a slower screen: believed after adoptS, not before
  const d = new FramePacer();
  menu(d, P, 1);
  menu(d, 2 * P, 8);
  r.near("menu at 60 Hz for 8 s: still 120", d.refreshPeriod, P, 1e-5);
  menu(d, 2 * P, 3);
  r.near("menu at 60 Hz for 11 s: 60", d.refreshPeriod, 2 * P, 1e-5);
  // race seconds in between do not count, menu seconds on both sides add up
  const e = new FramePacer();
  menu(e, P, 1);
  menu(e, 2 * P, 6);
  for (let t = 0; t < 30; t += 2 * P) e.observe(2 * P);
  r.near("6 s of menu and 30 s of race at 60: still 120", e.refreshPeriod, P, 1e-5);
  menu(e, 2 * P, 5);
  r.near("5 more menu seconds: 60", e.refreshPeriod, 2 * P, 1e-5);
  // a faster screen is followed at once, in a race too
  for (let i = 0; i < 120; i++) e.observe(P);
  r.near("a faster reading in a race is followed at once", e.refreshPeriod, P, 1e-4);
}

function dynResChecks(r: UnitRecorder): void {
  const B = 1 / 60;
  const feed = (g: DynamicResolution, frameS: number, cpuS: number, seconds: number): void => {
    for (let i = 0, n = Math.round(seconds / frameS); i < n; i++) g.update(frameS, B, true, cpuS);
  };
  const a = new DynamicResolution();
  feed(a, B, B * 0.5, 2);
  feed(a, B * 1.5, B * 1.4, 10);
  r.eq("CPU-bound (cpu 1.4 x budget): no step down", a.scale, 1);
  r.ok("CPU-bound flag is set", a.cpuBound);
  r.ok("CPU-bound: the governor is not 'adjusting'", !a.adjusting);
  const b = new DynamicResolution();
  feed(b, B, B * 0.5, 2);
  feed(b, B * 1.5, B * 0.5, 3);
  r.ok("GPU-bound (cpu 0.5 x budget): steps down", b.scale < 1, String(b.scale));
  r.ok("GPU-bound: 'adjusting' while it steps", b.adjusting);
  const c = new DynamicResolution();
  feed(c, B, 0, 2);
  feed(c, B * 1.5, 0, 3);
  r.ok("no CPU time given: as before, steps down", c.scale < 1, String(c.scale));
  const d = new DynamicResolution();
  feed(d, B, B * 0.5, 5);
  r.ok("fine frames: not adjusting", !d.adjusting);
}

function settingChecks(r: UnitRecorder): void {
  const D = DEFAULT_SETTINGS;
  const parse = (o: Record<string, unknown>) => parseSettings(JSON.stringify({ ...D, ...o }));
  r.eq("steadyFrames: default on", D.steadyFrames, true);
  r.eq("steadyFrames: off is kept", parse({ steadyFrames: false }).steadyFrames, false);
  r.eq("steadyFrames: missing -> on", parse({ steadyFrames: undefined }).steadyFrames, true);
  r.eq("steadyFrames: junk -> on", parse({ steadyFrames: "no" }).steadyFrames, true);
}

/** The FPS readout counts the frames drawn, with the real time between them, never the skipped callbacks. */
function fpsMeterChecks(r: UnitRecorder): void {
  const near = (a: number, b: number, tol = 0.5): boolean => Math.abs(a - b) <= tol;
  const m = new FpsMeter();
  r.ok("fps meter: 0 before any frame", m.fps === 0);
  m.frame(0);
  r.ok("fps meter: the first frame (no interval) counts nothing", m.fps === 0);
  // a 120 Hz screen, the pacer drawing every 4th refresh: 30 drawn frames a second
  for (let i = 0; i < 60; i++) m.frame(4 / 120);
  r.ok(`fps meter: every 4th refresh of 120 Hz reads 30 (${m.fps.toFixed(1)})`, near(m.fps, 30));
  // a capped 60 on a 120 Hz screen
  const cap = new FpsMeter();
  for (let i = 0; i < 120; i++) cap.frame(2 / 120);
  r.ok(`fps meter: a 60 cap on 120 Hz reads 60 (${cap.fps.toFixed(1)})`, near(cap.fps, 60));
  // judder: 8.3 / 16.7 ms alternating = 80 fps
  const j = new FpsMeter();
  for (let i = 0; i < 160; i++) j.frame((i % 2 === 0 ? 1 : 2) / 120);
  r.ok(`fps meter: alternating 1 and 2 refreshes of 120 Hz reads 80 (${j.fps.toFixed(1)})`, near(j.fps, 80));
  // the readout holds within a window, then follows a drop
  const h = new FpsMeter();
  for (let i = 0; i < 40; i++) h.frame(1 / 60); // one window published, ~0.17 s into the next
  const before = h.fps;
  for (let i = 0; i < 3; i++) h.frame(1 / 20);
  r.ok("fps meter: holds within a window", h.fps === before);
  for (let i = 0; i < 30; i++) h.frame(1 / 20);
  r.ok(`fps meter: follows a drop to 20 (${h.fps.toFixed(1)})`, near(h.fps, 20, 1));
  h.reset();
  r.ok("fps meter: reset clears the readout", h.fps === 0);
}

export function framePacerSuites(): UnitSuite[] {
  return [
    { name: "unit: frame pacer locks to an even fraction", run: lockChecks },
    { name: "unit: frame pacer hitches", run: hitchChecks },
    { name: "unit: frame pacer probes and back-off", run: probeChecks },
    { name: "unit: frame pacer guards", run: guardChecks },
    { name: "unit: frame stamps", run: stampChecks },
    { name: "unit: fps meter", run: fpsMeterChecks },
    { name: "unit: frame pacer display period", run: periodChecks },
    { name: "unit: dynamic resolution with CPU work", run: dynResChecks },
    { name: "unit: steady frame rate setting", run: settingChecks },
  ];
}
