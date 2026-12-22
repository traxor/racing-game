// Unit suite: loading progress maths (phase weights), the profiler's records and progress events, the loading hints, and
// failed loads: asset fetch retries, what stays cached, the menu message.
import { transition } from "../app/appStateMachine";
import { AssetLibrary } from "../assets/AssetLibrary";
import { Prefetcher } from "../assets/Prefetcher";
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

/** What the stubbed fetch does for one request: a status, an html fallback page, a network error or a broken body. */
type Reply = number | "html" | "throw" | "abort" | "badBody";

/** Runs `body` with `fetch` answering from `script` (the last reply repeats); `asked` counts requests per url. */
async function withFetch(
  script: Record<string, Reply[]>,
  body: (asked: (url: string) => number) => Promise<void>,
): Promise<void> {
  const real = globalThis.fetch;
  const asked = new Map<string, number>();
  globalThis.fetch = ((url: string) => {
    const n = asked.get(url) ?? 0;
    asked.set(url, n + 1);
    const replies = script[url] ?? [200];
    const reply = replies[Math.min(n, replies.length - 1)]!;
    if (reply === "throw") return Promise.reject(new TypeError("Failed to fetch"));
    if (reply === "abort") return Promise.reject(new DOMException("aborted", "AbortError"));
    const status = typeof reply === "number" ? reply : 200;
    const type = reply === "html" ? "text/html" : "application/octet-stream";
    const res = new Response(new Uint8Array(4), { status, headers: { "content-type": type } });
    if (reply === "badBody") res.arrayBuffer = () => Promise.reject(new TypeError("connection reset"));
    return Promise.resolve(res);
  }) as typeof fetch;
  try {
    await body((url) => asked.get(url) ?? 0);
  } finally {
    globalThis.fetch = real;
  }
}

const library = (): AssetLibrary => new AssetLibrary({ retryDelaysMs: [0, 0] });

async function fetchChecks(r: UnitRecorder): Promise<void> {
  await withFetch(
    {
      gone: [404],
      removed: [410],
      page: ["html"],
      blip: ["throw", 200],
      busy: [503, 429, 200],
      down: ["throw", "throw", "throw", 200],
      slow: [408, 408, 408, 200],
      cut: ["badBody", "badBody", "badBody", 200],
      stop: ["abort", 200],
    },
    async (asked) => {
      const lib = library();
      for (const url of ["gone", "removed", "page"]) {
        await lib.fetchBuffer(url);
        await lib.fetchBuffer(url);
        r.eq(`${url}: a definite miss is asked once and stays missing`, [asked(url), lib.isMissing(url)], [1, true]);
      }
      for (const [url, n] of [
        ["blip", 2],
        ["busy", 3],
      ] as const) {
        const got = await lib.fetchBuffer(url);
        r.eq(`${url}: retried within the load`, [got?.byteLength, asked(url), lib.isMissing(url)], [4, n, false]);
      }
      for (const url of ["down", "slow", "cut"]) {
        const first = await lib.fetchBuffer(url);
        r.eq(
          `${url}: gives up after two retries, missing for this load`,
          [first, asked(url), lib.isMissing(url)],
          [null, 3, true],
        );
        const next = await lib.fetchBuffer(url);
        r.eq(`${url}: the next load asks again`, [next?.byteLength, lib.isMissing(url)], [4, false]);
      }
      const aborted = await lib.fetchBuffer("stop");
      r.eq("an abort is not retried", [aborted, asked("stop")], [null, 1]);
      r.eq("... and not cached", (await lib.fetchBuffer("stop"))?.byteLength, 4);
    },
  );

  await withFetch({ a: ["throw", "throw", "throw", 200] }, async () => {
    const lib = library();
    let made = 0;
    // what the tree atlas does: a memo built around a fetch
    const make = async (): Promise<string> => `${++made}:${(await lib.fetchBuffer("a")) ? "ok" : "standin"}`;
    const first = await lib.memo("atlas", make);
    const second = await lib.memo("atlas", make);
    const third = await lib.memo("atlas", make);
    r.eq(
      "a memo built round a stand-in is made again, then kept",
      [first, second, third],
      ["1:standin", "2:ok", "2:ok"],
    );
    let failed = 0;
    const bad = (): Promise<number> => (++failed === 1 ? Promise.reject(new Error("x")) : Promise.resolve(failed));
    await lib.memo("bad", bad).catch(() => undefined);
    r.eq("a rejected memo is not cached", await lib.memo("bad", bad).catch(() => -1), 2);
  });
}

async function prefetchChecks(r: UnitRecorder): Promise<void> {
  const g = globalThis as { window?: unknown };
  const had = "window" in g;
  const sky = "sky.ibl"; // fetched by the prefetcher itself (the HTTP cache)
  const model = "model.glb"; // fetched through the library
  if (!had) g.window = {};
  try {
    await withFetch(
      { [sky]: ["throw", 503, 200], [model]: ["throw", "throw", "throw", 200], "gone.ibl": [404] },
      async (asked) => {
        const lib = library();
        const p = new Prefetcher({ getAssets: () => Promise.resolve(lib) });
        const run = async (urls: string[]): Promise<void> => {
          p.enqueue(urls, "high");
          for (let i = 0; i < 200 && p.stats().active + p.stats().queued > 0; i++)
            await new Promise((res) => setTimeout(res, 1));
        };
        const urls = [sky, model, "gone.ibl"];
        await run(urls);
        r.eq("prefetch: transient failures are not done", [p.stats().done, p.stats().failed], [1, 3]);
        await run(urls);
        await run(urls);
        r.eq("prefetch: asked again until it works", [p.stats().done, p.stats().failed], [3, 1]);
        r.eq("prefetch: a definite miss is not", [asked("gone.ibl"), asked(sky), asked(model)], [1, 3, 4]);
      },
    );
  } finally {
    if (!had) delete g.window;
  }
}

function loadFailedChecks(r: UnitRecorder): void {
  const loading = transition(
    { kind: "boot" },
    { type: "startRace", setup: { mapId: "test-oval", laps: 1, mode: "singlePlayer" } },
  );
  r.eq("loadFailed shows its message on the main menu", transition(loading, { type: "loadFailed", message: "no" }), {
    kind: "menu",
    screen: "main",
    notice: "no",
  });
  r.eq("... and none without one", transition(loading, { type: "loadFailed" }), { kind: "menu", screen: "main" });
}

export function loadSuite(): UnitSuite {
  return {
    name: "unit: load progress, profiler and asset manifests",
    run: async (r) => {
      loadChecks(r);
      loadFailedChecks(r);
      await fetchChecks(r);
      await prefetchChecks(r);
    },
  };
}
