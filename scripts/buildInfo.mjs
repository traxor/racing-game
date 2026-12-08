// Build-time version info, shared by vite.config.ts and scripts/build-server.mjs (-> __APP_VERSION__ etc. defines).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

function git(args) {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** @param {{ production: boolean }} opts production builds never get a -dirty suffix */
export function buildDefines({ production }) {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const env = (process.env.GIT_SHA ?? "").trim();
  let commit = env ? env.slice(0, 7) : git(["rev-parse", "--short", "HEAD"]) || "unknown";
  if (!production && !env && commit !== "unknown" && git(["status", "--porcelain"])) commit += "-dirty";
  return {
    __APP_VERSION__: JSON.stringify(String(pkg.version)),
    __APP_COMMIT__: JSON.stringify(commit),
    __APP_BUILT__: JSON.stringify(new Date().toISOString()),
  };
}
