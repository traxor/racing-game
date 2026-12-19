// Offline tuner for the bots' powerslides (plan v25 WP2b). Finds, per menu map x car class x candidate drift zone, the
// slide parameters that beat the grip line robustly, and bakes them into src/ai/driftTable.ts.
//
//   node scripts/tune-drift.mjs [map] [class] [-j N] [--force] [--random N] [--rounds N]
//   node scripts/tune-drift.mjs --bake      only rewrite src/ai/driftTable.ts from the saved results
//
// Each work item (map|class|zone) runs in a worker process (scripts/workerPool.mjs) and saves its outcome in
// node_modules/.cache/tune-drift/<map>.<class>.<zone>.json; an item with a saved outcome is skipped unless --force
// (a restart resumes). The table is rewritten after every run from ALL saved outcomes. See docs/AI.md "Powerslides".
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { defaultJobs, runPool, serveWorker } from "./workerPool.mjs";

const MAPS = [
  "pinewood-ridge",
  "sunset-canyon",
  "canal-quarter",
  "skyline-loop",
  "frostline-pass",
  "stockholm",
  "meridian-international",
  "container-port",
  "iron-gorge",
  "five-boroughs",
];
let CLASSES = []; // every CAR_CLASSES id (filled in load()); --classes a,b or a class argument narrows the run and keeps the other classes' table entries as they are
const OUT = "node_modules/.cache/tune-drift";
const TABLE = "src/ai/driftTable.ts";

const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 ? Number(argv[i + 1]) : dflt;
};
const bare = argv.filter(
  (a, i) => !a.startsWith("-") && !(i > 0 && ["-j", "--random", "--rounds", "--classes"].includes(argv[i - 1])),
);
const classesArg = argv.indexOf("--classes") >= 0 ? argv[argv.indexOf("--classes") + 1].split(",") : null;
const force = argv.includes("--force");
const bakeOnly = argv.includes("--bake");
const jobs = flag("-j", undefined) ?? defaultJobs(1.5e9, 10);
const opts = { random: flag("--random", 24), rounds: flag("--rounds", 3) };

const realLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && a[0].startsWith("BJS - ")) return;
  realLog(...a);
};

async function load() {
  const server = await createServer({
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    logLevel: "error",
  });
  const wasm = readFileSync("node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm");
  const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
  const mod = await server.ssrLoadModule("/src/debug/driftTuner.ts");
  ASSIST = mod.expertAssistKey();
  CLASSES = (await server.ssrLoadModule("/src/vehicle/CarClass.ts")).CAR_CLASSES.slice();
  if (classesArg) CLASSES = classesArg;
  else if (bare[1]) CLASSES = [bare[1]];
  OLD_TABLE = classesArg || bare[1] ? (await server.ssrLoadModule("/src/ai/driftTable.ts")).DRIFT_TABLE : null;
  return { server, wasmBinary, mod, ctx: mod.tunerContext(wasmBinary) };
}

const file = (map, cls, start) => `${OUT}/${map}.${cls}.${start}.json`;

// A saved outcome counts only when it was tuned with the current expert assist (outcomes carry `assist`; none = stale).
let ASSIST = null;
let OLD_TABLE = null; // the current table when only some classes are re-tuned: the other classes keep their entries
const fresh = (path) => {
  if (!existsSync(path)) return false;
  try {
    return JSON.parse(readFileSync(path, "utf8")).assist === ASSIST;
  } catch {
    return false;
  }
};

const lapFile = (map, cls, tier) => `${OUT}/lap.${map}.${cls}.${tier}.json`;

function bake() {
  const files = readdirSync(OUT).filter((f) => f.endsWith(".json") && !f.startsWith("timings"));
  const load1 = (f) => JSON.parse(readFileSync(`${OUT}/${f}`, "utf8"));
  const staleN = files.filter((f) => load1(f).assist !== ASSIST).length;
  if (staleN) realLog(`ignoring ${staleN} saved outcomes tuned with another assist (rerun with --force)`);
  const all = files
    .filter((f) => !f.startsWith("lap."))
    .map(load1)
    .filter((o) => o.assist === ASSIST);
  const laps = files
    .filter((f) => f.startsWith("lap."))
    .map(load1)
    .filter((o) => o.assist === ASSIST);
  const lapOf = (map, cls, tier) => laps.find((l) => l.map === map && l.cls === cls && l.tier === tier);
  const table = {};
  if (OLD_TABLE)
    for (const [m, byClass] of Object.entries(OLD_TABLE))
      for (const [c, list] of Object.entries(byClass))
        if (!CLASSES.includes(c)) ((table[m] ??= {})[c] = list.map((z) => ({ ...z })));
  for (const o of all) {
    if (!o.kept) continue;
    if (OLD_TABLE && !CLASSES.includes(o.cls)) continue;
    // the whole-lap refinement (phase 2) has the last word where it ran: a zone it removed is out, its gains are the final ones
    const le = lapOf(o.map, o.cls, "expert");
    const lh = lapOf(o.map, o.cls, "hard");
    const e = le ? le.params[o.start] : o.expert.params;
    const h = lh ? lh.params[o.start] : o.hard?.params;
    if (!e && !h) continue;
    ((table[o.map] ??= {})[o.cls] ??= []).push({ s: o.start, t: o.turnDeg, ...(e ? { e } : {}), ...(h ? { h } : {}) });
  }
  const maps = Object.keys(table).sort();
  let out = "// Powerslide parameters per (map, class, zone), generated by scripts/tune-drift.mjs, do not edit.\n";
  out +=
    "// s = the zone's corner start waypoint, t = its turning (deg), e / h = expert / hard numbers (driftParams.ts PARAM_FIELDS).\n";
  out += 'import type { DriftTable } from "./driftParams";\n\n';
  out += `// The expert assist (topSpeed|engine|grip, driftParams.ts assistKey) the expert numbers were tuned with: a unit check fails when TUNING.ai.difficulty.expert.assist differs.\n`;
  out += `export const DRIFT_TABLE_ASSIST = ${JSON.stringify(ASSIST)};\n\nexport const DRIFT_TABLE: DriftTable = {\n`;
  for (const m of maps) {
    out += `  ${JSON.stringify(m)}: {\n`;
    for (const c of Object.keys(table[m]).sort()) {
      out += `    ${c}: [\n`;
      for (const e of table[m][c].sort((a, b) => a.s - b.s))
        out += `      ${JSON.stringify(e).replace(/"(\w+)":/g, "$1:")},\n`;
      out += "    ],\n";
    }
    out += "  },\n";
  }
  out += "};\n";
  writeFileSync(TABLE, out);
  return all;
}

mkdirSync(OUT, { recursive: true });

if (process.env.WORKER === "1") {
  const h = await load();
  serveWorker(
    async (name) => {
      const [map, cls, start] = name.split("|");
      let results;
      try {
        if (start.startsWith("lap-")) {
          const tier = start.slice(4);
          const zs = readdirSync(OUT)
            .filter((f) => f.startsWith(`${map}.${cls}.`) && f.endsWith(".json"))
            .map((f) => JSON.parse(readFileSync(`${OUT}/${f}`, "utf8")));
          const startSet = {};
          for (const z of zs) {
            const p = tier === "expert" ? z.expert?.params : z.hard?.params;
            if (z.kept && p) startSet[z.start] = p;
          }
          const o = await h.mod.refineLaps(h.ctx, map, cls, tier, startSet, { log: realLog });
          writeFileSync(lapFile(map, cls, tier), JSON.stringify(o));
        } else {
          const o = await h.mod.tuneZone(h.ctx, map, cls, Number(start), { ...opts, log: realLog });
          writeFileSync(file(map, cls, start), JSON.stringify(o));
        }
        results = [{ name, ok: true, checks: [] }];
      } catch (e) {
        results = [{ name, ok: false, checks: [], error: e instanceof Error ? (e.stack ?? e.message) : String(e) }];
        realLog(`${name} failed: ${results[0].error}`);
      }
      return { results, log: [] };
    },
    () => h.server.close(),
  );
} else if (bakeOnly) {
  const h = await load();
  await h.server.close();
  const all = bake();
  realLog(`baked ${all.filter((o) => o.kept).length} of ${all.length} saved outcomes into ${TABLE}`);
} else {
  const maps = bare[0] ? [bare[0]] : MAPS;
  const started = Date.now();
  const h = await load();
  const classes = CLASSES;
  const names = [];
  for (const m of maps) {
    const zs = await h.mod.listZones(h.ctx, m);
    for (const c of classes)
      for (const z of zs) if (force || !fresh(file(m, c, z.start))) names.push(`${m}|${c}|${z.start}`);
    realLog(`${m}: ${zs.length} candidate zones`);
  }
  await h.server.close();
  const run = async (list, label) => {
    if (!list.length) return;
    const pool = await runPool({
      script: fileURLToPath(import.meta.url),
      argv,
      names: list,
      jobs,
      timingsFile: `${OUT}/timings-${label}.json`,
      saveTimings: true,
      log: realLog,
      label,
    });
    if (pool.workerFailed) process.exitCode = 1;
    for (const d of pool.done.values()) if (d.results.some((r) => !r.ok)) process.exitCode = 1;
  };
  // phase 1: every zone on its own segment
  const rerun = new Set(names.map((n) => n.split("|").slice(0, 2).join("|")));
  await run(names, "tune-drift zones");
  // phase 2: the kept zones of a (map, class) pruned and re-fitted on whole laps
  const lapNames = [];
  for (const m of maps)
    for (const c of classes) {
      const zs = readdirSync(OUT)
        .filter((f) => f.startsWith(`${m}.${c}.`) && f.endsWith(".json"))
        .map((f) => JSON.parse(readFileSync(`${OUT}/${f}`, "utf8")))
        .filter((z) => z.assist === ASSIST);
      for (const tier of ["expert", "hard"]) {
        if (!zs.some((z) => z.kept && (tier === "expert" ? z.expert : z.hard))) continue;
        if (force || rerun.has(`${m}|${c}`) || !fresh(lapFile(m, c, tier))) lapNames.push(`${m}|${c}|lap-${tier}`);
      }
    }
  await run(lapNames, "tune-drift laps");
  const all = bake();
  realLog(
    `baked ${all.filter((o) => o.kept).length} of ${all.length} zone outcomes into ${TABLE} (${((Date.now() - started) / 60000).toFixed(1)} min)`,
  );
}
