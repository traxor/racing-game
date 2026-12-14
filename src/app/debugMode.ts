// Debug mode: one switch for every dev tool (sandbox, dev maps, window.__game, debug URL flags, readouts).
// Resolved once in main.ts and handed to the App as AppOptions.debug (`app.debug`); never a global.
//   - on in a dev build (npm run dev), off in a production build
//   - ?debug / ?debug=1: on in any build and remembered (localStorage rg.debug)
//   - ?debug=0: off, and the remembered value is cleared (a dev build previews the player view this way)
//   - otherwise the remembered value wins over the build default

export const DEBUG_STORAGE_KEY = "rg.debug";

export interface DebugModeInput {
  /** import.meta.env.DEV. */
  devBuild: boolean;
  /** The `debug` URL parameter: null = absent, "" = bare `?debug`. */
  urlFlag: string | null;
  /** The stored rg.debug value, null = none. */
  stored: string | null;
}

export interface DebugModeResult {
  debug: boolean;
  /** What to do with the stored value: remember it, clear it, or leave it. */
  store: "set" | "clear" | null;
}

export function resolveDebugMode(o: DebugModeInput): DebugModeResult {
  if (o.urlFlag !== null) {
    if (o.urlFlag === "0" || o.urlFlag === "false" || o.urlFlag === "off") return { debug: false, store: "clear" };
    return { debug: true, store: "set" };
  }
  if (o.stored === "1") return { debug: true, store: null };
  return { debug: o.devBuild, store: null };
}

/** Browser side: reads ?debug and localStorage, applies the storage action, returns the mode. */
export function readDebugMode(devBuild: boolean): boolean {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(DEBUG_STORAGE_KEY);
  } catch {
    /* storage can throw (privacy modes) */
  }
  const urlFlag = new URLSearchParams(location.search).get("debug");
  const r = resolveDebugMode({ devBuild, urlFlag, stored });
  try {
    if (r.store === "set") localStorage.setItem(DEBUG_STORAGE_KEY, "1");
    else if (r.store === "clear") localStorage.removeItem(DEBUG_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  return r.debug;
}

/** The debug-only URL flags: ignored (with one console.info each) when debug mode is off. */
export const DEBUG_URL_FLAGS = [
  "sandbox",
  "racers",
  "ai",
  "off",
  "pad",
  "gpufault",
  "lag",
  "jitter",
  "loss",
  "autodrive",
  "autostart",
  "netstats",
  "audiolab",
  "predict",
  "uifixture",
] as const;

/** Returns a copy of `params` without the debug-only flags unless debug is on; each dropped flag is logged once. */
export function publicParams(params: URLSearchParams, debug: boolean): URLSearchParams {
  if (debug) return params;
  const out = new URLSearchParams(params);
  for (const f of DEBUG_URL_FLAGS) {
    if (!out.has(f)) continue;
    console.info(`[debug] ?${f} ignored: add ?debug`);
    out.delete(f);
  }
  return out;
}
