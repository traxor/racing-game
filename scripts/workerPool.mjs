// Shared by sim.mjs and netsim.mjs: runs named, independent sections in worker processes (child_process.fork of the
// calling script with WORKER=1), longest first by the times of the last run, and collects their answers.
//
// Protocol: the worker sends {type:"ready"}, then answers each {type:"run", section} with
// {type:"done", section, seconds, ...payload}; {type:"exit"} ends it.
import { execFileSync, fork } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";

/** `-j N` / `-jN` / `--jobs N` / `--jobs=N` and the first bare argument (the filter). */
export function parseArgs(argv, envJobs) {
  let jobs;
  let filter;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-j" || a === "--jobs") jobs = Number(argv[++i]);
    else if (a.startsWith("-j") && a.length > 2) jobs = Number(a.slice(2));
    else if (a.startsWith("--jobs=")) jobs = Number(a.slice(7));
    else if (!a.startsWith("-") && filter === undefined) filter = a;
  }
  if (jobs === undefined && envJobs) jobs = Number(envJobs);
  return { jobs, filter, verbose: argv.includes("-v") };
}

/** Cores a worker can count on for full speed: on Apple silicon the performance cores only (a timing check on an
 *  efficiency core runs 2-3x slower), elsewhere every core. */
function fastCores() {
  if (process.platform === "darwin") {
    try {
      const p = Number(execFileSync("sysctl", ["-n", "hw.perflevel0.physicalcpu"], { encoding: "utf8" }).trim());
      if (Number.isInteger(p) && p > 0) return p;
    } catch {
      // older macOS / Intel: fall through
    }
  }
  return os.availableParallelism();
}

/** Default worker count: the fast cores (one left for the parent and the OS when there is no core split), at most
 *  `max`, and ~`perWorkerBytes` of memory each. */
export function defaultJobs(perWorkerBytes, max) {
  const memCap = Math.max(1, Math.floor(os.totalmem() / perWorkerBytes));
  const fast = fastCores();
  const cores = fast < os.availableParallelism() ? fast : fast - 1;
  return Math.max(1, Math.min(cores, memCap, max));
}

/** Wall-clock limits in checks (src/debug/timeBudget.ts) are tuned for one process on an idle machine; with every
 *  fast core busy each runs ~10-20% slower (shared caches, memory bandwidth, clocks), so workers get the same kind of
 *  allowance CI gets (3x there): 1.5x, unless RACING_TIME_SCALE or CI already sets one. `-j 1` keeps the strict limits. */
function timeScaleEnv() {
  const env = process.env;
  if (env.RACING_TIME_SCALE || env.CI === "true" || env.CI === "1") return {};
  return { RACING_TIME_SCALE: "1.5" };
}

function readTimings(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

/**
 * Runs `names` on up to `jobs` workers. Returns { done: Map<name, msg>, workerFailed }.
 * `timingsFile` keeps each section's last time for the next run's order (an unfiltered run only: a filter shrinks
 * sections).
 */
export async function runPool({ script, argv, names, jobs, timingsFile, saveTimings, log, label }) {
  const n = Math.min(jobs, names.length);
  const timings = readTimings(timingsFile);
  const order = names.map((name, i) => ({ name, est: timings[name] ?? 1e6 - i }));
  order.sort((a, b) => b.est - a.est);
  const queue = order.map((o) => o.name);
  const done = new Map();
  let workerFailed = false;
  log(`${label}: ${names.length} sections on ${n} workers`);
  const workers = [];
  for (let i = 0; i < n; i++)
    workers.push(
      fork(script, argv, {
        env: { ...process.env, ...timeScaleEnv(), WORKER: "1" },
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      }),
    );
  await Promise.all(
    workers.map(
      (w) =>
        new Promise((resolve) => {
          let current;
          const next = () => {
            current = queue.shift();
            if (current === undefined) w.send({ type: "exit" });
            else w.send({ type: "run", section: current });
          };
          w.on("message", (msg) => {
            if (msg.type === "ready") next();
            else if (msg.type === "done") {
              done.set(msg.section, msg);
              const bad = msg.results.filter((r) => !r.ok).length;
              log(
                `  [${done.size}/${names.length}] ${msg.section} (${msg.seconds.toFixed(1)} s)${bad ? "  FAILED" : ""}`,
              );
              next();
            }
          });
          w.on("exit", (code) => {
            if (code !== 0) {
              workerFailed = true;
              console.error(`${label} worker exited with code ${code}${current ? ` while running ${current}` : ""}`);
            }
            resolve();
          });
        }),
    ),
  );
  if (saveTimings) {
    const t = {};
    for (const d of done.values()) t[d.section] = Math.round(d.seconds * 10) / 10;
    try {
      mkdirSync(timingsFile.slice(0, timingsFile.lastIndexOf("/")), { recursive: true });
      writeFileSync(timingsFile, JSON.stringify(t, null, 1));
    } catch {
      // ordering hints only
    }
  }
  const slowest = [...done.values()].sort((a, b) => b.seconds - a.seconds).slice(0, 5);
  log(`slowest: ${slowest.map((d) => `${d.section} ${d.seconds.toFixed(0)} s`).join(", ")}`);
  return { done, workerFailed, workers: n };
}

/** Worker side: `runSection(name)` -> payload ({results, ...}); answers the parent until it says exit. */
export function serveWorker(runSection, onExit) {
  process.on("message", async (msg) => {
    if (msg.type === "exit") {
      await onExit?.();
      process.exit(0);
    }
    if (msg.type !== "run") return;
    const t0 = Date.now();
    const payload = await runSection(msg.section);
    process.send({ type: "done", section: msg.section, seconds: (Date.now() - t0) / 1000, ...payload });
  });
  process.send({ type: "ready" });
}
