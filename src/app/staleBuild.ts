// A page whose build files are gone. Every deploy renames the hashed files under /build/ and the old ones disappear, so a page
// that was open across a deploy (a phone keeps tabs for days) cannot load the parts it has not fetched yet: no race, or no start
// at all. A browser can also hold a wrong copy of such a file (hosts that answer a missing file with the page itself). The guard
// gets the page onto the current build: it repairs wrong copies in the browser's cache and reloads, once.
//
// `installStaleBuildGuard` is put INLINE into index.html as its source text (vite.config.ts `staleBuildGuard`), before the
// bundle, because the bundle may be the file that is missing. So it must stay self-contained: no imports, no names from this
// module in its body.

/** What the guard uses of the browser's `window` (the unit suite passes a fake). */
export interface GuardWindow {
  document: {
    querySelector(selector: string): { getAttribute(name: string): string | null } | null;
  };
  location: { origin: string; reload(): void };
  sessionStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  performance: { getEntriesByType(type: string): readonly { name: string }[] };
  fetch(
    url: string,
    init?: { cache?: "no-store" | "reload" },
  ): Promise<{ ok: boolean; headers: { get(name: string): string | null }; text(): Promise<string> }>;
  addEventListener(type: string, listener: (e: Event) => void, capture?: boolean): void;
  /** Set by main.ts: true while a reload would throw away a race. */
  __raceRunning?: () => boolean;
}

export function installStaleBuildGuard(win: GuardWindow): void {
  const KEY = "rg.buildReloadAt";
  const AGAIN_AFTER_MS = 60_000; // never a reload loop: at most one per minute
  let busy = false;

  const isBuildFile = (url: string | null | undefined): url is string =>
    typeof url === "string" && url.startsWith(`${win.location.origin}/build/`);

  /** True when the browser's copy of a build file was a page or an error and has been fetched again. */
  const repair = async (url: string): Promise<boolean> => {
    const good = (r: { ok: boolean; headers: { get(name: string): string | null } }): boolean =>
      r.ok && !(r.headers.get("content-type") ?? "").includes("text/html");
    try {
      if (good(await win.fetch(url))) return false;
      return good(await win.fetch(url, { cache: "reload" }));
    } catch {
      return false;
    }
  };

  const recover = async (failed: string | null): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      const last = Number(win.sessionStorage.getItem(KEY)) || 0;
      if (Date.now() - last < AGAIN_AFTER_MS) return;
      // offline or a host in trouble: a reload would only lose the page (the menu says that the race could not be loaded)
      const page = await win.fetch(`${win.location.origin}/`, { cache: "no-store" });
      if (!page.ok) return;
      const entry = win.document.querySelector('script[type="module"][src^="/build/"]')?.getAttribute("src");
      if (!entry) return; // the dev server: no build files
      let reload = !(await page.text()).includes(`"${entry}"`); // a newer build is live
      const urls = new Set(win.performance.getEntriesByType("resource").map((r) => r.name));
      if (failed) urls.add(failed);
      const repaired = await Promise.all([...urls].filter(isBuildFile).map(repair));
      reload ||= repaired.includes(true);
      if (!reload || win.__raceRunning?.()) return;
      win.sessionStorage.setItem(KEY, String(Date.now()));
      win.location.reload();
    } catch {
      // no network or no storage: leave the page as it is
    } finally {
      busy = false;
    }
  };

  // a <script> or <link> of the page itself (these events do not bubble: capture)
  win.addEventListener(
    "error",
    (e) => {
      const el = e.target as { src?: string; href?: string } | null;
      const url = el?.src || el?.href;
      if (isBuildFile(url)) void recover(url);
    },
    true,
  );
  // a part loaded later with import(): Vite reports it here, the caller still gets its error
  win.addEventListener("vite:preloadError", (e) => {
    const message = (e as Event & { payload?: { message?: string } }).payload?.message ?? "";
    void recover(/https?:\/\/[^\s"')]+/.exec(message)?.[0] ?? null);
  });
}
