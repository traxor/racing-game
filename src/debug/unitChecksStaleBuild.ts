// Unit suite: the page guard against build files that a deploy removed (app/staleBuild.ts), on a fake window.
import { installStaleBuildGuard } from "../app/staleBuild";
import type { GuardWindow } from "../app/staleBuild";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const SITE = "https://game.test";
const ENTRY = "/build/index-aaa.js";
const PART = `${SITE}/build/Race-aaa.js`;
type Answer = "js" | "page" | "gone" | "offline";

interface Rig {
  /** Fires an event the way the browser does and waits until the guard is done. */
  fire: (type: "error" | "vite:preloadError", detail: string) => Promise<void>;
  reloads: () => number;
  /** URLs fetched past the browser's cache (the page itself not counted). */
  refetched: string[];
  storage: Map<string, string>;
}

function rig(o: {
  /** The entry the live page names. */
  live?: string;
  page?: Answer;
  /** Per build file: the browser's copy, and what the host answers now. */
  files?: Record<string, { cached: Answer; host: Answer }>;
  entry?: string | null;
  racing?: boolean;
  noStorage?: boolean;
}): Rig {
  const on = new Map<string, (e: Event) => void>();
  const storage = new Map<string, string>();
  const refetched: string[] = [];
  let reloads = 0;
  const answer = (a: Answer, text = ""): ReturnType<GuardWindow["fetch"]> =>
    a === "offline"
      ? Promise.reject(new TypeError("Failed to fetch"))
      : Promise.resolve({
          ok: a !== "gone",
          headers: { get: () => (a === "js" ? "application/javascript" : "text/html; charset=utf-8") },
          text: () => Promise.resolve(text),
        });
  const win: GuardWindow = {
    document: {
      querySelector: () => (o.entry === null ? null : { getAttribute: () => o.entry ?? ENTRY }),
    },
    location: { origin: SITE, reload: () => void reloads++ },
    sessionStorage: {
      getItem: (k) => {
        if (o.noStorage) throw new Error("denied");
        return storage.get(k) ?? null;
      },
      setItem: (k, v) => void storage.set(k, v),
    },
    performance: {
      getEntriesByType: () => [...Object.keys(o.files ?? {}), `${SITE}/assets/a.webp`].map((name) => ({ name })),
    },
    fetch: (url, init) => {
      if (url === `${SITE}/`)
        return answer(o.page ?? "page", `<script type="module" src="${o.live ?? ENTRY}"></script>`);
      const f = o.files?.[url] ?? { cached: "js", host: "js" };
      if (init?.cache === "reload") refetched.push(url);
      return answer(init?.cache === "reload" ? f.host : f.cached);
    },
    addEventListener: (type, fn) => void on.set(type, fn),
    __raceRunning: () => o.racing ?? false,
  };
  installStaleBuildGuard(win);
  return {
    fire: async (type, detail) => {
      const e = type === "error" ? { target: { src: detail } } : { payload: { message: detail } };
      on.get(type)!(e as unknown as Event);
      await new Promise((res) => setTimeout(res, 5));
    },
    reloads: () => reloads,
    refetched,
    storage,
  };
}

async function guardChecks(r: UnitRecorder): Promise<void> {
  const failed = `Failed to fetch dynamically imported module: ${PART}`;
  const newer = "/build/index-bbb.js";

  const old = rig({ live: newer });
  await old.fire("vite:preloadError", failed);
  r.eq("a newer build is live: reload", old.reloads(), 1);
  await old.fire("vite:preloadError", failed);
  r.eq("... once, never a loop", old.reloads(), 1);
  old.storage.set("rg.buildReloadAt", String(Date.now() - 61_000));
  await old.fire("vite:preloadError", failed);
  r.eq("... and again for the next deploy", old.reloads(), 2);

  const entry = rig({ live: newer });
  await entry.fire("error", SITE + ENTRY);
  r.eq("the main file itself is missing: reload", entry.reloads(), 1);

  const wrong = rig({
    files: { [PART]: { cached: "page", host: "js" }, [SITE + ENTRY]: { cached: "js", host: "js" } },
  });
  await wrong.fire("vite:preloadError", "Importing a module script failed."); // Safari names no file
  r.eq("a page kept as a build file: fetched again, reload", [wrong.refetched, wrong.reloads()], [[PART], 1]);

  const same = rig({});
  await same.fire("vite:preloadError", failed);
  r.eq("same build, good copies (the network dropped): no reload", same.reloads(), 0);

  const broken = rig({ files: { [PART]: { cached: "gone", host: "gone" } } });
  await broken.fire("vite:preloadError", failed);
  r.eq("the host has no good copy either: no reload", broken.reloads(), 0);

  for (const [name, o] of [
    ["offline", { live: newer, page: "offline" }],
    ["the host in trouble", { live: newer, page: "gone" }],
    ["a race is running", { live: newer, racing: true }],
    ["no session storage (a loop could not be stopped)", { live: newer, noStorage: true }],
    ["the dev server (no build files)", { live: newer, entry: null }],
  ] as const) {
    const g = rig(o);
    await g.fire("vite:preloadError", failed);
    r.eq(`${name}: no reload`, g.reloads(), 0);
  }

  const other = rig({ live: newer });
  await other.fire("error", `${SITE}/assets/a.webp`);
  await other.fire("error", "https://elsewhere.test/build/x.js");
  r.eq("only this site's build files count", other.reloads(), 0);
}

export function staleBuildSuite(): UnitSuite {
  return { name: "unit: stale build guard", run: guardChecks };
}
