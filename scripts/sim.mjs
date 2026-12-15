// Headless acceptance run: npm run sim [-- <scenario filter>] [-- -v] [-- -j <workers>]
// Loads the TypeScript sources through Vite's SSR loader and runs the sections of src/debug/headless.ts (unit
// suites, map scenario groups, cars, ai, ...) against the real Game with a NullEngine and Havok WASM.
// The sections share nothing, so by default they are spread over worker processes (scripts/workerPool.mjs; one
// Vite loader + Havok each), longest first by the last run's times (node_modules/.cache/sim-timings.json), and
// reported in section order. `-j 1` (or SIM_JOBS=1) runs everything in this process, as does a filter that matches
// fewer than 4 sections for sure (unit suites, map groups, ai scenarios, files) unless -j is given. Exit code 0 = all pass.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import v8 from "node:v8";
import vm from "node:vm";
import { defaultJobs, parseArgs, runPool, serveWorker } from "./workerPool.mjs";

// --expose-gc without re-spawning node: the perf: allocation check forces a collection through globalThis.gc
if (typeof globalThis.gc !== "function") {
  v8.setFlagsFromString("--expose-gc");
  globalThis.gc = vm.runInNewContext("gc");
}

const argv = process.argv.slice(2);
const { filter, verbose, ...parsed } = parseArgs(argv, process.env.SIM_JOBS);
// ~0.6 GB per worker (Vite loader, Babylon, a Havok heap and the sessions of the largest section).
const jobs = parsed.jobs ?? defaultJobs(1.5e9, 10);
if (!Number.isInteger(jobs) || jobs < 1) {
  console.error(`bad job count "${jobs}"`);
  process.exit(2);
}

const realLog = console.log;
let capture = null; // worker: the current section's console output, sent with its results
console.log = (...a) => {
  if (typeof a[0] === "string" && a[0].startsWith("BJS - ")) return;
  if (capture) capture.push(a.map(String).join(" "));
  else realLog(...a);
};

async function load() {
  const server = await createServer({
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
  const mod = await server.ssrLoadModule("/src/debug/headless.ts");
  return { server, wasmBinary, mod };
}

if (process.env.WORKER === "1") {
  const h = await load();
  serveWorker(
    async (section) => {
      capture = [];
      let results;
      try {
        results = await h.mod.runHeadlessSection({ wasmBinary: h.wasmBinary, section, filter, verbose });
      } catch (e) {
        results = [
          { name: section, ok: false, checks: [], error: e instanceof Error ? (e.stack ?? e.message) : String(e) },
        ];
      }
      const log = capture;
      capture = null;
      return { results, log };
    },
    () => h.server.close(),
  );
} else {
  let server;
  try {
    const h = await load();
    server = h.server;
    const sections = h.mod.headlessSections(filter);
    // A narrow filter runs in this process: booting workers (~5 s each) would cost more than it saves.
    const inProcess =
      jobs === 1 || (parsed.jobs === undefined && filter && sections.filter((s) => s.matched).length < 4);
    if (inProcess) {
      process.exitCode = await h.mod.runHeadless({ wasmBinary: h.wasmBinary, filter, verbose });
    } else {
      const started = Date.now();
      const names = sections.map((s) => s.name);
      const pool = await runPool({
        script: fileURLToPath(import.meta.url),
        argv,
        names,
        jobs,
        timingsFile: "node_modules/.cache/sim-timings.json",
        saveTimings: !filter,
        log: realLog,
        label: "sim",
      });
      // Report in section order, as a single-process run does.
      const results = [];
      for (const name of names) {
        const d = pool.done.get(name);
        if (!d) {
          results.push({ name, ok: false, checks: [], error: "section did not finish (its worker died)" });
          continue;
        }
        for (const l of d.log) realLog(l);
        results.push(...d.results);
      }
      realLog(h.mod.formatResults(results, verbose));
      if (filter) realLog(`(filter "${filter}" given: lifecycle checks skipped)`);
      realLog(`(${((Date.now() - started) / 1000).toFixed(1)} s on ${pool.workers} workers)`);
      process.exitCode = !pool.workerFailed && results.length > 0 && results.every((r) => r.ok) ? 0 : 1;
    }
  } catch (e) {
    console.error(e);
    process.exitCode = 2;
  } finally {
    await server?.close();
  }
}
