// Summary of the saved tuner outcomes: node scripts/probes/tuneReport.mjs [map]
import { readdirSync, readFileSync } from "node:fs";
const dir = "node_modules/.cache/tune-drift";
const all = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("timings") && !f.startsWith("lap.")).map((f) => JSON.parse(readFileSync(`${dir}/${f}`, "utf8")));
const only = process.argv[2];
all.sort((a, b) => a.map.localeCompare(b.map) || a.cls.localeCompare(b.cls) || a.start - b.start);
for (const o of all) {
  if (only && o.map !== only) continue;
  const e = o.expert;
  console.log(`${o.map.padEnd(15)} ${o.cls.padEnd(8)} wp ${String(o.start).padStart(3)} ${String(o.turnDeg).padStart(3)} deg r ${String(o.radiusM).padStart(3)} v ${String(o.vGripKmh).padStart(3)}  ${o.kept ? `KEPT exp ${e.gainS.toFixed(2)}s hard ${o.hard ? o.hard.gainS.toFixed(2) + "s" : "-"} gain ${e.params[0]}` : o.why}  (${o.seconds.toFixed(0)} s)`);
}
const kept = all.filter((o) => o.kept);
console.log(`${kept.length} of ${all.length} kept; CPU ${all.reduce((s, o) => s + o.seconds, 0).toFixed(0)} s`);
