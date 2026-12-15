// Network acceptance run: npm run netsim [-- <scenario filter>] [-- -v] [-- -j <workers>]
// Each scenario starts the real server (WebSocket listener + GameServer) on an ephemeral port and drives it with bot
// clients behind a latency wrapper (src/debug/netScenarios.ts). Real time: the scenarios mostly wait on the clock, and
// they share nothing, so by default they are spread over worker processes (scripts/workerPool.mjs), longest first by
// the last run's times (node_modules/.cache/netsim-timings.json). `-j 1` (or NETSIM_JOBS=1) plays them one after the
// other in this process. Exit code 0 = all scenarios pass.
//
// Every section is played under a stall probe (debug/hostLoad.ts StallProbe: timer wake-ups that came late while the
// process used little CPU = the host did not run it). The checks judge real time, so a run the host starved can fail
// without the code being wrong. Policy: a section that FAILS on a run the host measurably disturbed (`hostDisturbed`: a
// stall the probe recorded: 20 ms+ late while not busy) is played again after the main run, alone (one worker, nothing else of
// netsim running), up to NETSIM_ATTEMPTS (default 3) plays in all, each again only on fresh evidence of a stall. A
// failure on an undisturbed run is final at once. A pass on a later play is reported with the earlier failures (checks
// and host record), so flakiness stays visible. NETSIM_ATTEMPTS=1 turns the replays off (raw flakiness).
// Every section's server is seeded from its name (same grid, item and bot draws every run; NETSIM_SEED=random|<n>).
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { parseArgs, runPool, serveWorker } from "./workerPool.mjs";

const argv = process.argv.slice(2);
const { filter, verbose, ...parsed } = parseArgs(argv, process.env.NETSIM_JOBS);
// The scenarios mostly wait on the clock (a full run averages ~1.5 busy cores), so two workers per core, at most 14
// (the longest scenario, ~140 s, is the floor of the run from about 12 workers on).
const jobs = parsed.jobs ?? Math.max(1, Math.min(2 * os.availableParallelism(), Math.floor(os.totalmem() / 1e9), 14));
if (!Number.isInteger(jobs) || jobs < 1) {
  console.error(`bad job count "${jobs}"`);
  process.exit(2);
}

const realLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && a[0].startsWith("BJS - ")) return;
  realLog(...a);
};

const attempts = Math.max(1, Number(process.env.NETSIM_ATTEMPTS ?? 3) || 1);

/** `mod` is netScenarios.ts (describeHost); `earlier` = the failed plays before this one. */
const printResult = (mod, r, earlier = []) => {
  const again = earlier.length ? `, play ${earlier.length + 1}` : "";
  realLog(`${r.ok ? "PASS" : "FAIL"} ${r.name} (${r.seconds.toFixed(1)} s${again})`);
  for (const c of r.checks) realLog(`  ${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
  if (r.error) realLog(`  ERROR ${r.error}`);
  if (!r.ok || earlier.length) realLog(`  host: ${mod.describeHost(r.host)}; seed ${r.seed}`);
  earlier.forEach((e, i) => {
    realLog(`  play ${i + 1} FAILED on a disturbed host (${mod.describeHost(e.host)}):`);
    for (const c of e.checks) if (!c.ok) realLog(`    FAIL ${c.name}: ${c.detail}`);
    if (e.error) realLog(`    ERROR ${e.error}`);
  });
};

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  logLevel: "error",
  // Headless runs load modules for Node only: never touch the browser dev server's dependency cache (node_modules/.vite),
  // or a running `npm run dev` page gets 504 "Outdated Optimize Dep" and draws a flat colour.
  cacheDir: "node_modules/.vite-headless",
  optimizeDeps: { noDiscovery: true, include: [] },
});
const wasm = readFileSync("node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm");
const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);

if (process.env.WORKER === "1") {
  const mod = await vite.ssrLoadModule("/src/debug/netScenarios.ts");
  serveWorker(
    async (section) => {
      let r;
      try {
        r = await mod.runNetSection({ wasmBinary, verbose }, section);
      } catch (e) {
        r = { name: section, ok: false, seconds: 0, checks: [], error: e instanceof Error ? e.message : String(e) };
      }
      return { results: [r] };
    },
    () => vite.close(),
  );
} else {
  let code = 2;
  try {
    const mod = await vite.ssrLoadModule("/src/debug/netScenarios.ts");
    const started = Date.now();
    const env = { wasmBinary, verbose };
    const names = mod.netSectionNames(filter);
    let workerFailed = false;
    let workers = 1;
    /** Plays `list` (section names) on `n` workers (`-j 1`: in this process): section -> result. */
    const play = async (list, n, label, first) => {
      const out = new Map();
      if (jobs === 1) {
        for (const name of list) {
          const r = await mod.runNetSection(env, name);
          realLog(`  [${out.size + 1}/${list.length}] ${name} (${r.seconds.toFixed(1)} s)${r.ok ? "" : "  FAILED"}`);
          out.set(name, r);
        }
        return out;
      }
      const pool = await runPool({
        script: fileURLToPath(import.meta.url),
        argv,
        names: list,
        jobs: n,
        timingsFile: "node_modules/.cache/netsim-timings.json",
        saveTimings: first && !filter,
        log: realLog,
        label,
      });
      workerFailed ||= pool.workerFailed;
      if (first) workers = pool.workers;
      for (const name of list)
        out.set(
          name,
          pool.done.get(name)?.results[0] ?? {
            name,
            ok: false,
            seconds: 0,
            checks: [],
            error: "scenario did not finish (its worker died)",
          },
        );
      return out;
    };
    const final = await play(names, jobs, "netsim", true);
    /** Failed plays before the final one, per section. */
    const earlier = new Map();
    for (let attempt = 2; attempt <= attempts; attempt++) {
      const again = names.filter((n) => !final.get(n).ok && mod.hostDisturbed(final.get(n).host));
      if (again.length === 0) break;
      for (const n of again) earlier.set(n, [...(earlier.get(n) ?? []), final.get(n)]);
      realLog(
        `netsim: playing ${again.length} section(s) again, alone, that failed on a disturbed host (play ${attempt} of at most ${attempts}): ${again.join(", ")}`,
      );
      for (const [n, r] of await play(again, 1, `netsim play ${attempt}`, false)) final.set(n, r);
    }
    // Full report in scenario order, as a single-process run prints it.
    const results = names.map((n) => final.get(n));
    names.forEach((n) => printResult(mod, final.get(n), earlier.get(n)));
    if (process.env.NETSIM_REPORT)
      writeFileSync(
        process.env.NETSIM_REPORT,
        JSON.stringify(names.map((n) => ({ section: n, final: final.get(n), earlier: earlier.get(n) ?? [] }))),
      );
    const failed = results.filter((r) => !r.ok);
    const replayed = names.filter((n) => earlier.has(n) && final.get(n).ok);
    realLog(
      `${results.length - failed.length}/${results.length} scenarios passed (${((Date.now() - started) / 1000).toFixed(1)} s${workers > 1 ? ` on ${workers} workers` : ""})`,
    );
    if (replayed.length)
      realLog(`passed when played again after failing on a disturbed host: ${replayed.map((n) => final.get(n).name).join(", ")}`);
    if (failed.length) realLog(`failed: ${failed.map((r) => r.name).join(", ")}`);
    code = results.length === 0 || workerFailed ? 2 : failed.length === 0 ? 0 : 1;
  } catch (e) {
    console.error(e);
  } finally {
    await vite.close();
  }
  process.exit(code);
}
