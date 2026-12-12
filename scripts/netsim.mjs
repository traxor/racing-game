// Network acceptance run: npm run netsim [-- <scenario filter>] [-- -v] [-- -j <workers>]
// Each scenario starts the real server (WebSocket listener + GameServer) on an ephemeral port and drives it with bot
// clients behind a latency wrapper (src/debug/netScenarios.ts). Real time: the scenarios mostly wait on the clock, and
// they share nothing, so by default they are spread over worker processes (scripts/workerPool.mjs), longest first by
// the last run's times (node_modules/.cache/netsim-timings.json). `-j 1` (or NETSIM_JOBS=1) plays them one after the
// other in this process. Exit code 0 = all scenarios pass.
import { readFileSync } from "node:fs";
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

const printResult = (r) => {
  realLog(`${r.ok ? "PASS" : "FAIL"} ${r.name} (${r.seconds.toFixed(1)} s)`);
  for (const c of r.checks) realLog(`  ${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
  if (r.error) realLog(`  ERROR ${r.error}`);
};

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  logLevel: "error",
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
    let results;
    let workerFailed = false;
    let workers = 1;
    if (jobs === 1) {
      results = await mod.runNetScenarios({ wasmBinary, verbose }, filter, printResult);
    } else {
      const names = mod.netSectionNames(filter);
      const pool = await runPool({
        script: fileURLToPath(import.meta.url),
        argv,
        names,
        jobs,
        timingsFile: "node_modules/.cache/netsim-timings.json",
        saveTimings: !filter,
        log: realLog,
        label: "netsim",
      });
      workerFailed = pool.workerFailed;
      workers = pool.workers;
      // Full report in scenario order, as a single-process run prints it.
      results = names.map(
        (name) =>
          pool.done.get(name)?.results[0] ?? {
            name,
            ok: false,
            seconds: 0,
            checks: [],
            error: "scenario did not finish (its worker died)",
          },
      );
      for (const r of results) printResult(r);
    }
    const failed = results.filter((r) => !r.ok);
    realLog(
      `${results.length - failed.length}/${results.length} scenarios passed (${((Date.now() - started) / 1000).toFixed(1)} s${workers > 1 ? ` on ${workers} workers` : ""})`,
    );
    if (failed.length) realLog(`failed: ${failed.map((r) => r.name).join(", ")}`);
    code = results.length === 0 || workerFailed ? 2 : failed.length === 0 ? 0 : 1;
  } catch (e) {
    console.error(e);
  } finally {
    await vite.close();
  }
  process.exit(code);
}
