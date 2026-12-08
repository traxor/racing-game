// Browser-only perf sweep (window.__game.perfSweep(opts)): loads each map in MAPS in turn with a fixed setup (3 laps, 7
// medium bots), runs the frame benchmark and the per-pass CPU timing, reads the load profile and the first-use counters,
// and compares the /assets/ files the load fetched with the prefetch manifest. Returns the rows and a markdown table
// like docs/PLAN-v9-performance.md section 0. The Browser pane must be visible (a hidden page throttles rAF).
import type { App } from "../app/App";
import type { LoadReport } from "../app/LoadProfiler";
import { resolveGraphics } from "../app/Settings";
import { mapAssets } from "../assets/mapAssets";
import { MAPS, getMap } from "../maps";
import { ITEMS } from "../pickups/ItemTypes";
import type { DebugApi, ItemId } from "../types";
import { ITEM_IDS } from "../types";
import type { BenchmarkResult, PassTiming } from "./benchmark";
import type { PerfCounterReport } from "./perfCounters";

export interface PerfSweepOptions {
  /** Map ids; default every map in the menu (MAPS). */
  maps?: string[];
  /** Benchmark seconds per map (default 15). */
  seconds?: number;
  /** AI bots per race (default 7, medium). */
  bots?: number;
  /** Also give the player every item in turn and fire it, then read the counters again (default false). */
  weapons?: boolean;
}

export interface PerfSweepRow {
  map: string;
  mapId: string;
  benchmark: BenchmarkResult;
  passes: PassTiming[];
  /** CPU ms per frame of the pass groups (sums of the matching passes). */
  mainRenderMs: number;
  mirrorMs: number | null;
  probeMs: number;
  shadowMs: number;
  atmoDepthMs: number;
  loadMs: number | null;
  longestLoadTaskMs: number;
  longestFrameTaskMs: number;
  /** Counters read after the benchmark (reset at raceReady). */
  counters: PerfCounterReport;
  /** Counters after the weapon pass (only with opts.weapons). */
  weaponCounters: PerfCounterReport | null;
  /** /assets/ files fetched during the load that the manifest (mapAssets) does not list. */
  manifestMisses: string[];
  fetchedAssets: number;
}

export interface PerfSweepResult {
  rows: PerfSweepRow[];
  markdown: string;
}

type Game = Partial<DebugApi> & {
  app: App;
  benchmark?: (seconds?: number) => Promise<BenchmarkResult>;
  passTimes?: (seconds?: number) => Promise<PassTiming[]>;
  loadProfile?: () => LoadReport;
  perfCounters?: (action?: "reset") => PerfCounterReport | null;
};

const game = (): Game => (window as unknown as { __game: Game }).__game;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const r1 = (v: number): number => Math.round(v * 10) / 10;

/** Sum of the CPU ms of the passes whose name matches. */
function sumPasses(passes: readonly PassTiming[], re: RegExp): number {
  return passes.filter((p) => re.test(p.name)).reduce((a, p) => a + p.msPerFrame, 0);
}

async function waitUntil(cond: () => boolean, what: string, timeoutMs = 90000): Promise<void> {
  const t0 = performance.now();
  while (!cond()) {
    if (performance.now() - t0 > timeoutMs) throw new Error(`perfSweep: timed out waiting for ${what}`);
    await sleep(50);
  }
}

/** Gives the player every item in turn and fires it (the roof / rear ones; the front plate is passive). */
async function weaponPass(): Promise<void> {
  const g = game();
  g.setAutopilot?.(true);
  for (const id of ITEM_IDS as readonly ItemId[]) {
    const def = ITEMS[id];
    g.giveItem?.(id);
    if (def.button !== "none") g.pressUseItem?.(0, def.button);
    await sleep(500);
  }
  g.giveItem?.(null);
  g.setAutopilot?.(false);
}

export async function perfSweep(app: App, opts: PerfSweepOptions = {}): Promise<PerfSweepResult> {
  const ids = opts.maps ?? MAPS.map((m) => m.id);
  const rows: PerfSweepRow[] = [];
  performance.setResourceTimingBufferSize(2000);
  for (const id of ids) {
    const map = getMap(id);
    if (!map) throw new Error(`perfSweep: unknown map "${id}"`);
    performance.clearResourceTimings();
    await app.startRace({
      mode: "singlePlayer",
      mapId: id,
      laps: 3,
      bots: { count: opts.bots ?? 7, difficulty: "medium" },
    });
    await waitUntil(() => app.state.kind === "race" && !!game().perfCounters?.(), `${id} raceReady`);
    const fetched = performance
      .getEntriesByType("resource")
      .map((e) => {
        try {
          return new URL(e.name, location.href).pathname;
        } catch {
          return e.name;
        }
      })
      .filter((p) => p.startsWith("/assets/"));
    const listed = new Set(mapAssets(map, resolveGraphics(app.settings)));
    const manifestMisses = [...new Set(fetched)].filter((p) => !listed.has(p)).sort();
    const load = game().loadProfile!();
    game().perfCounters!("reset");
    const bench = await game().benchmark!(opts.seconds ?? 15);
    const passes = await game().passTimes!(3);
    const counters = game().perfCounters!()!;
    let weaponCounters: PerfCounterReport | null = null;
    if (opts.weapons) {
      game().perfCounters!("reset");
      await weaponPass();
      await sleep(1500);
      weaponCounters = game().perfCounters!()!;
    }
    const mirror = sumPasses(passes, /mirror|reflection|water/i);
    rows.push({
      map: map.name,
      mapId: id,
      benchmark: bench,
      passes,
      mainRenderMs: r1(passes.find((p) => p.name.startsWith("frame"))?.msPerFrame ?? 0),
      mirrorMs: mirror > 0 ? r1(mirror) : null,
      probeMs: r1(sumPasses(passes, /probe/i)),
      shadowMs: r1(sumPasses(passes, /shadow/i)),
      atmoDepthMs: r1(sumPasses(passes, /depth/i)),
      loadMs: load.totalMs === null ? null : Math.round(load.totalMs),
      longestLoadTaskMs: Math.round(load.loadLongTaskMaxMs),
      longestFrameTaskMs: Math.round(Math.max(load.frameLongTaskMaxMs, counters.longTasks.maxMs)),
      counters,
      weaponCounters,
      manifestMisses,
      fetchedAssets: new Set(fetched).size,
    });
  }
  const markdown = toMarkdown(rows, !!opts.weapons);
  console.info(markdown);
  return { rows, markdown };
}

function toMarkdown(rows: readonly PerfSweepRow[], weapons: boolean): string {
  const head = [
    "Map",
    "Main render (ms)",
    "Draw calls",
    "Triangles",
    "Mirror (ms)",
    "Probe (ms)",
    "Shadow (ms)",
    "Atmo depth (ms)",
    "Avg fps",
    "1% low fps",
    "p95 frame (ms)",
    "Load (ms)",
    "Longest load task (ms)",
    "Longest frame task (ms)",
    "Compiles after ready",
    "New materials after ready",
    "Cue renders",
    "light-dirty/s",
    "dirty prepares/s",
    "Manifest misses",
  ];
  const lines = [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`];
  for (const r of rows) {
    const cells: (string | number)[] = [
      r.map,
      r.mainRenderMs,
      r.benchmark.avgDrawCalls,
      `${(r.benchmark.avgTriangles / 1e6).toFixed(2)} M`,
      r.mirrorMs ?? "none",
      r.probeMs,
      r.shadowMs,
      r.atmoDepthMs,
      r.benchmark.avgFps,
      r.benchmark.low1Fps,
      r.benchmark.p95FrameMs,
      r.loadMs ?? "n/a",
      r.longestLoadTaskMs,
      r.longestFrameTaskMs,
      r.counters.compiles + (weapons && r.weaponCounters ? r.weaponCounters.compiles : 0),
      r.counters.newMaterials + (weapons && r.weaponCounters ? r.weaponCounters.newMaterials : 0),
      r.counters.cueRenders + (weapons && r.weaponCounters ? r.weaponCounters.cueRenders : 0),
      r.counters.lightDirtyPerSec,
      r.counters.dirtyPreparesPerSec,
      r.manifestMisses.length === 0 ? 0 : `${r.manifestMisses.length}: ${r.manifestMisses.slice(0, 3).join(", ")}`,
    ];
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}
