// LoadProfiler: named load phases (performance.mark/measure), long tasks during a load and the first frames after it,
// and the progress fraction of the loading screen (fixed phase weights). Browser tooling: every access to
// `performance` / `PerformanceObserver` is guarded, the headless sim never creates one (RaceSession only calls it when
// the caller passes a profiler), and nothing here feeds back into gameplay.

/** Load phases in order, with their share of the progress bar (from the measured costs, plan v4). */
export const LOAD_PHASES = [
  { id: "assets", label: "Fetching assets", weight: 3 },
  { id: "physics", label: "Starting physics", weight: 5 },
  { id: "environment", label: "Painting the sky", weight: 6 },
  { id: "track", label: "Laying the track", weight: 12 },
  { id: "cars", label: "Building cars", weight: 8 },
  { id: "materials", label: "Surfacing the road", weight: 14 },
  { id: "scenery", label: "Planting scenery", weight: 25 },
  { id: "hud", label: "Setting up the HUD", weight: 5 },
  { id: "audio", label: "Mixing sound", weight: 3 },
  { id: "warmup", label: "Compiling shaders", weight: 19 },
] as const;

export type LoadPhaseId = (typeof LOAD_PHASES)[number]["id"];

const TOTAL_WEIGHT = LOAD_PHASES.reduce((s, p) => s + p.weight, 0);

/** Progress 0..1 while `phase` is running and `within` (0..1) of it is done; unknown phases give 0. Pure. */
export function loadFraction(phase: string, within = 0): number {
  let before = 0;
  for (const p of LOAD_PHASES) {
    if (p.id === phase) return Math.min(1, (before + p.weight * Math.max(0, Math.min(1, within))) / TOTAL_WEIGHT);
    before += p.weight;
  }
  return 0;
}

/** Display label of a phase id (the id itself when unknown). */
export function loadPhaseLabel(phase: string): string {
  return LOAD_PHASES.find((p) => p.id === phase)?.label ?? phase;
}

/** What the loading screen shows. */
export interface LoadProgress {
  /** Phase id, "" before the first phase, "done" when finished, "waiting" for the online wait. */
  phase: string;
  label: string;
  /** 0..1 */
  fraction: number;
}

export interface PhaseRecord {
  name: string;
  /** ms since the load started */
  start: number;
  end: number | null;
  ms: number | null;
}

export interface LongTaskRecord {
  /** ms since the load started */
  start: number;
  duration: number;
  /** "load" until `finish()`, then "frames" (the first frames of the race). */
  during: "load" | "frames";
}

export interface LoadReport {
  label: string;
  /** Load time (start to finish), ms; null while loading. */
  totalMs: number | null;
  phases: PhaseRecord[];
  longTasks: LongTaskRecord[];
  longTaskTotalMs: number;
  longTaskMaxMs: number;
  /** Long tasks that started before `finish()` / after it (during the first frames). */
  loadLongTaskMaxMs: number;
  frameLongTaskMaxMs: number;
  /** Time between consecutive frame starts after `finish()`, ms (first FIRST_FRAMES frames). */
  frameIntervalMs: number[];
  /** CPU ms spent inside App.frame() for those frames. */
  frameWorkMs: number[];
  frameIntervalMaxMs: number;
  frameWorkMaxMs: number;
  /** Total of the intervals of the tracked frames, ms. */
  framesTotalMs: number;
}

/** Frames tracked after a load. */
export const FIRST_FRAMES = 60;

/** What a loading RaceSession needs from the profiler (App hands out a wrapper that ignores superseded loads). */
export type LoadSink = Pick<LoadProfiler, "begin" | "end" | "within">;

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

export class LoadProfiler {
  private label = "";
  private t0 = 0;
  private tEnd: number | null = null;
  private phases: PhaseRecord[] = [];
  private longTasks: LongTaskRecord[] = [];
  private frameIntervals: number[] = [];
  private frameWork: number[] = [];
  private lastFrameStart = -1;
  private tracking = false;
  private observer: PerformanceObserver | null = null;
  private readonly listeners = new Set<(p: LoadProgress) => void>();
  private frameDone: (() => void) | null = null;
  private stopping = false;
  private current: LoadProgress = { phase: "", label: "Loading", fraction: 0 };

  /** Latest progress (what a loading screen created late should start from). */
  get progress(): LoadProgress {
    return this.current;
  }

  onProgress(cb: (p: LoadProgress) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Starts a new load: clears the records and begins collecting long tasks. */
  start(label: string): void {
    this.stopObserver();
    this.label = label;
    this.t0 = now();
    this.tEnd = null;
    this.phases = [];
    this.longTasks = [];
    this.frameIntervals = [];
    this.frameWork = [];
    this.lastFrameStart = -1;
    this.tracking = true;
    this.frameDone = null;
    this.stopping = false;
    this.emit("", "Loading", 0);
    if (typeof PerformanceObserver === "undefined") return;
    try {
      const obs = new PerformanceObserver((list) => {
        if (!this.tracking) return;
        for (const e of list.getEntries()) {
          this.longTasks.push({
            start: e.startTime - this.t0,
            duration: e.duration,
            during: this.tEnd === null || e.startTime < this.tEnd ? "load" : "frames",
          });
        }
      });
      obs.observe({ type: "longtask" });
      this.observer = obs;
    } catch {
      this.observer = null; // 'longtask' is not supported everywhere
    }
  }

  /** A phase starts; the bar jumps to its start. */
  begin(phase: string): void {
    if (!this.tracking || this.tEnd !== null) return;
    this.mark(`load:${phase}:start`);
    this.phases.push({ name: phase, start: now() - this.t0, end: null, ms: null });
    this.emit(phase, loadPhaseLabel(phase), loadFraction(phase, 0));
  }

  /** The running phase `phase` is `within` (0..1) done: moves the bar inside the phase. */
  within(phase: string, within: number): void {
    if (!this.tracking || this.tEnd !== null) return;
    this.emit(phase, loadPhaseLabel(phase), loadFraction(phase, within));
  }

  end(phase: string): void {
    if (!this.tracking) return;
    const rec = [...this.phases].reverse().find((p) => p.name === phase && p.end === null);
    if (!rec) return;
    rec.end = now() - this.t0;
    rec.ms = rec.end - rec.start;
    this.mark(`load:${phase}:end`);
    this.measure(`load:${phase}`, `load:${phase}:start`, `load:${phase}:end`);
    this.emit(phase, loadPhaseLabel(phase), loadFraction(phase, 1));
  }

  /** The load is over (scene ready): the next FIRST_FRAMES `frame()` calls are recorded, then the observer stops. */
  finish(): Promise<void> {
    if (!this.tracking || this.tEnd !== null) return Promise.resolve();
    this.tEnd = now();
    this.mark("load:done");
    this.emit("done", "Ready", 1);
    return new Promise<void>((resolve) => {
      this.frameDone = resolve;
    });
  }

  /** Loading failed or was superseded: stop collecting. */
  abort(): void {
    this.tracking = false;
    this.stopObserver();
    this.frameDone?.();
    this.frameDone = null;
  }

  /** Online: own load is complete, waiting for the other players (the bar stays full). */
  waiting(label = "Waiting for other players"): void {
    this.emit("waiting", label, 1);
  }

  /**
   * App calls this once per render-loop frame: `startMs` = performance.now() at the frame's start, `workMs` = its CPU
   * time. Frames before `finish()` are ignored.
   */
  frame(startMs: number, workMs: number): void {
    if (!this.tracking || this.tEnd === null || this.stopping) return;
    if (this.lastFrameStart >= 0) {
      this.frameIntervals.push(startMs - this.lastFrameStart);
      this.frameWork.push(workMs);
    }
    this.lastFrameStart = startMs;
    if (this.frameWork.length >= FIRST_FRAMES) {
      this.stopping = true;
      const done = this.frameDone;
      this.frameDone = null;
      // let the observer deliver entries still in flight (they arrive asynchronously), then stop
      setTimeout(() => {
        this.flushObserver();
        this.tracking = false;
        this.stopObserver();
        done?.();
      }, 150);
    }
  }

  report(): LoadReport {
    this.flushObserver();
    const max = (a: readonly number[]): number => a.reduce((m, v) => Math.max(m, v), 0);
    const sum = (a: readonly number[]): number => a.reduce((s, v) => s + v, 0);
    const load = this.longTasks.filter((t) => t.during === "load").map((t) => t.duration);
    const frames = this.longTasks.filter((t) => t.during === "frames").map((t) => t.duration);
    const intervals = this.frameIntervals.slice(0, FIRST_FRAMES);
    return {
      label: this.label,
      totalMs: this.tEnd === null ? null : this.tEnd - this.t0,
      phases: this.phases.map((p) => ({ ...p })),
      longTasks: this.longTasks.map((t) => ({ ...t })),
      longTaskTotalMs: sum(this.longTasks.map((t) => t.duration)),
      longTaskMaxMs: max(this.longTasks.map((t) => t.duration)),
      loadLongTaskMaxMs: max(load),
      frameLongTaskMaxMs: max(frames),
      frameIntervalMs: intervals,
      frameWorkMs: this.frameWork.slice(0, FIRST_FRAMES),
      frameIntervalMaxMs: max(intervals),
      frameWorkMaxMs: max(this.frameWork),
      framesTotalMs: sum(intervals),
    };
  }

  /** True once the first frames of the last load are recorded (or the load was aborted / never started). */
  get settled(): boolean {
    return !this.tracking;
  }

  private flushObserver(): void {
    if (!this.observer) return;
    for (const e of this.observer.takeRecords()) {
      this.longTasks.push({
        start: e.startTime - this.t0,
        duration: e.duration,
        during: this.tEnd === null || e.startTime < this.tEnd ? "load" : "frames",
      });
    }
  }

  private stopObserver(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  private emit(phase: string, label: string, fraction: number): void {
    // the bar never goes backwards within one load
    const f = phase === "" ? 0 : Math.max(this.current.fraction, fraction);
    this.current = { phase, label, fraction: f };
    for (const cb of [...this.listeners]) cb(this.current);
  }

  private mark(name: string): void {
    try {
      if (typeof performance !== "undefined" && performance.mark) performance.mark(name);
    } catch {
      /* marks are optional */
    }
  }

  private measure(name: string, a: string, b: string): void {
    try {
      if (typeof performance !== "undefined" && performance.measure) performance.measure(name, a, b);
    } catch {
      /* marks are optional */
    }
  }
}
