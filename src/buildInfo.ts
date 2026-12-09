// Build identity, generated at build time (vite.config.ts / scripts/build-server.mjs define the globals).
// Code that Vite does not process (plain node / ts runners) gets the fallbacks.

export interface BuildInfo {
  readonly version: string;
  readonly commit: string;
  readonly built: string;
  readonly mode: string;
}

export const BUILD_INFO: BuildInfo = {
  version: typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.0.0-dev",
  commit: typeof __APP_COMMIT__ !== "undefined" ? __APP_COMMIT__ : "unknown",
  built: typeof __APP_BUILT__ !== "undefined" ? __APP_BUILT__ : "unknown",
  mode: (import.meta as { env?: { MODE?: string } }).env?.MODE ?? "unknown",
};

/** Players: `v0.12.0`. Debug: `v0.12.0+<commit> · <mode> · DEBUG` (+ ` · server v<x>`). Split on " · " to style parts. */
export function formatBuildLabel(info: BuildInfo, opts: { debug: boolean; serverVersion?: string }): string {
  if (!opts.debug) return `v${info.version}`;
  const parts = [`v${info.version}+${info.commit}`, info.mode, "DEBUG"];
  if (opts.serverVersion) parts.push(`server v${opts.serverVersion}`);
  return parts.join(" · ");
}
