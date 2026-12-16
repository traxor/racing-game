// loadProbe: in-page benchmark of the loading paths (window.__game.loadProbe()). Loads races (with bots),
// restarts once and returns a JSON-able report with long tasks per event. Debug tooling:
// it drives the real App (menu, race, restart), so run it from a visible tab (requestAnimationFrame must tick).
import { MAPS } from "../maps";
import type { App } from "./App";
import type { LoadReport } from "./LoadProfiler";

export interface LoadProbeOptions {
  /** Maps whose race load is measured (default: the 2nd to 4th menu map). */
  raceMaps?: readonly string[];
  /** AI bots per race (default 5). */
  bots?: number;
  /** Give up waiting for a backdrop after this long, ms (default 8000). */
  backdropTimeoutMs?: number;
}

export interface TaskStats {
  count: number;
  maxMs: number;
  totalMs: number;
}

export interface RaceLoadEvent {
  map: string;
  loadMs: number | null;
  /** Long tasks that started before the race was ready. */
  load: TaskStats;
  /** Long tasks during the first 60 frames of the race. */
  frames: TaskStats;
  frameIntervalMaxMs: number;
  frameWorkMaxMs: number;
  first3FrameIntervalsMs: number[];
  phases: { name: string; ms: number | null }[];
}

export interface RestartEvent {
  map: string;
  /** App.restart() until it resolved, ms. */
  restartMs: number;
  /** "reset" when the live session was reset in place, "rebuild" when the scene was rebuilt. */
  kind: "reset" | "rebuild";
  tasks: TaskStats;
  frameIntervalMaxMs: number;
  first3FrameIntervalsMs: number[];
}

export interface LoadProbeReport {
  engine: string;
  /** Memory estimate of the menu's backdrop scene (SceneMemory[]), when the backdrop reports it. */
  backdropMemory: unknown[];
  raceLoads: RaceLoadEvent[];
  restart: RestartEvent | null;
  /** Largest single long task over all events, ms. */
  worstLongTaskMs: number;
  notes: string[];
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const stats = (durations: readonly number[]): TaskStats => ({
  count: durations.length,
  maxMs: round(durations.reduce((m, d) => Math.max(m, d), 0)),
  totalMs: round(durations.reduce((s, d) => s + d, 0)),
});

const round = (v: number): number => Math.round(v * 10) / 10;

/** Collects long task durations until `stop()`. */
function watchLongTasks(): { stop: () => number[] } {
  const found: number[] = [];
  let obs: PerformanceObserver | null = null;
  try {
    obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) found.push(e.duration);
    });
    obs.observe({ type: "longtask" });
  } catch {
    obs = null;
  }
  return {
    stop: () => {
      if (obs) {
        for (const e of obs.takeRecords()) found.push(e.duration);
        obs.disconnect();
      }
      return found;
    },
  };
}

/** Intervals between the next `n + 1` animation frames (n intervals); gives up after `timeoutMs`. */
function frameIntervals(n: number, timeoutMs: number): Promise<number[]> {
  return new Promise((resolve) => {
    const out: number[] = [];
    let last = -1;
    const t0 = performance.now();
    const step = (now: number): void => {
      if (last >= 0) out.push(now - last);
      last = now;
      if (out.length >= n || performance.now() - t0 > timeoutMs) resolve(out);
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

async function waitBackdrop(app: App, timeoutMs: number): Promise<boolean> {
  const bd = app.menuBackdrop;
  const t0 = performance.now();
  while (bd && performance.now() - t0 < timeoutMs) {
    if (bd.readyMapId && !bd.busy) return true;
    await sleep(25);
  }
  return false;
}

async function settleProfiler(app: App, timeoutMs: number): Promise<void> {
  const t0 = performance.now();
  while (!app.loadProfiler.settled && performance.now() - t0 < timeoutMs) await sleep(50);
}

export async function runLoadProbe(app: App, opts: LoadProbeOptions = {}): Promise<LoadProbeReport> {
  const notes: string[] = [];
  const timeout = opts.backdropTimeoutMs ?? 8000;
  const raceMaps = opts.raceMaps ?? MAPS.slice(0, 3).map((m) => m.id);
  const bots = opts.bots ?? 5;
  const report: LoadProbeReport = {
    engine: app.engineName,
    backdropMemory: [],
    raceLoads: [],
    restart: null,
    worstLongTaskMs: 0,
    notes,
  };
  let worst = 0;
  const track = (d: readonly number[]): void => {
    for (const v of d) worst = Math.max(worst, v);
  };

  // (a) menu: the backdrop of this visit
  app.showMenu("singlePlayer");
  if (!app.menuBackdrop) notes.push("no menu backdrop installed");
  else if (!(await waitBackdrop(app, timeout))) notes.push("the menu backdrop was not ready in time");
  report.backdropMemory = [...(app.menuBackdrop?.memoryReport?.() ?? [])];

  // (b) race loads
  for (const id of raceMaps) {
    await app.startRace({ mapId: id, laps: 3, mode: "singlePlayer", bots: { count: bots, difficulty: "medium" } });
    await settleProfiler(app, 6000);
    const r: LoadReport = app.loadProfiler.report();
    track(r.longTasks.map((t) => t.duration));
    report.raceLoads.push({
      map: id,
      loadMs: r.totalMs === null ? null : round(r.totalMs),
      load: stats(r.longTasks.filter((t) => t.during === "load").map((t) => t.duration)),
      frames: stats(r.longTasks.filter((t) => t.during === "frames").map((t) => t.duration)),
      frameIntervalMaxMs: round(r.frameIntervalMaxMs),
      frameWorkMaxMs: round(r.frameWorkMaxMs),
      first3FrameIntervalsMs: r.frameIntervalMs.slice(0, 3).map(round),
      phases: r.phases.map((p) => ({ name: p.name, ms: p.ms === null ? null : round(p.ms) })),
    });
  }

  // (c) restart once
  const state = app.state;
  if (state.kind === "race" || state.kind === "paused") {
    const w = watchLongTasks();
    const sessionBefore = app.session;
    const t0 = performance.now();
    await app.restart();
    const restartMs = performance.now() - t0;
    const frames = await frameIntervals(60, 6000);
    await sleep(100);
    const tasks = w.stop();
    track(tasks);
    report.restart = {
      map: state.setup.mapId,
      restartMs: round(restartMs),
      kind: app.session === sessionBefore ? "reset" : "rebuild",
      tasks: stats(tasks),
      frameIntervalMaxMs: round(frames.reduce((m, v) => Math.max(m, v), 0)),
      first3FrameIntervalsMs: frames.slice(0, 3).map(round),
    };
  } else notes.push(`restart skipped (state ${state.kind})`);

  // (d) back to the menu
  app.showMenu("main");
  report.worstLongTaskMs = round(worst);
  return report;
}
