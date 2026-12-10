// Unit suite: loading progress maths (phase weights), the profiler's records and progress events, the loading hints.
import { LOAD_PHASES, LoadProfiler, loadFraction, loadPhaseLabel } from "../app/LoadProfiler";
import { LOAD_HINTS, hintAt } from "../ui/menu/loadHints";
import { GRAPHICS_PRESETS } from "../app/GraphicsConfig";
import { checkMapAssets } from "../assets/mapAssets";
import { ALL_MAPS } from "../maps";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function loadChecks(r: UnitRecorder): void {
  // prefetch manifests (src/assets/mapAssets.ts): every preset, every map
  for (const preset of ["low", "high"] as const)
    r.eq(`map asset manifests (${preset})`, checkMapAssets(ALL_MAPS, GRAPHICS_PRESETS[preset]), []);
  const total = LOAD_PHASES.reduce((s, p) => s + p.weight, 0);
  r.eq("weights add up to 100", total, 100);
  r.near("first phase starts at 0", loadFraction(LOAD_PHASES[0]!.id, 0), 0);
  r.near("last phase ends at 1", loadFraction(LOAD_PHASES[LOAD_PHASES.length - 1]!.id, 1), 1);
  let prev = 0;
  let mono = true;
  for (const p of LOAD_PHASES) {
    const a = loadFraction(p.id, 0);
    const m = loadFraction(p.id, 0.5);
    const b = loadFraction(p.id, 1);
    if (!(a >= prev - 1e-9 && m >= a && b >= m)) mono = false;
    prev = b;
  }
  r.ok("progress grows through the phases", mono);
  r.near("a phase ends where the next begins", loadFraction("track", 1), loadFraction("cars", 0));
  r.near("within is clamped", loadFraction("track", 7), loadFraction("track", 1));
  r.near("negative within is clamped", loadFraction("track", -3), loadFraction("track", 0));
  r.eq("unknown phase -> 0", loadFraction("nope", 0.5), 0);
  r.eq("labels", [loadPhaseLabel("scenery"), loadPhaseLabel("zzz")], ["Planting scenery", "zzz"]);

  // profiler: progress events never go backwards, phases are recorded, a late `end` of an unknown phase is ignored
  const p = new LoadProfiler();
  const seen: number[] = [];
  const labels: string[] = [];
  const off = p.onProgress((e) => {
    seen.push(e.fraction);
    labels.push(e.phase);
  });
  p.start("unit");
  p.begin("physics");
  p.end("physics");
  p.begin("track");
  p.within("track", 0.5);
  p.end("track");
  p.end("never-started");
  p.begin("scenery");
  p.within("scenery", 0.1);
  p.begin("scenery"); // a stray repeat must not push the bar back
  p.end("scenery");
  r.ok(
    "fractions never decrease",
    seen.every((v, i) => i === 0 || v >= seen[i - 1]!),
  );
  r.eq("start resets to 0", [seen[0], labels[0]], [0, ""]);
  const rep = p.report();
  r.eq(
    "phases recorded in order",
    rep.phases.map((x) => x.name),
    ["physics", "track", "scenery", "scenery"],
  );
  r.ok(
    "finished phases have a duration",
    rep.phases.slice(0, 2).every((x) => x.ms !== null && x.ms >= 0),
  );
  r.eq("not finished: no total", rep.totalMs, null);
  off();
  p.abort();
  p.start("again");
  r.eq("start clears the records", p.report().phases.length, 0);
  p.abort();
  r.ok("aborted profiler is settled", p.settled);

  // hints: wrap-around and never empty
  r.ok(
    "hints are non-empty and distinct",
    LOAD_HINTS.length >= 8 && new Set(LOAD_HINTS).size === LOAD_HINTS.length && LOAD_HINTS.every((h) => h.length > 10),
  );
  r.eq(
    "hintAt wraps",
    [hintAt(0), hintAt(LOAD_HINTS.length), hintAt(-1)],
    [LOAD_HINTS[0], LOAD_HINTS[0], LOAD_HINTS[LOAD_HINTS.length - 1]],
  );
}

export function loadSuite(): UnitSuite {
  return { name: "unit: load progress, profiler and asset manifests", run: loadChecks };
}
