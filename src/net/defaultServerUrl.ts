// Default multiplayer server address (pure helpers; browser wrapper at the bottom).
import { DEFAULT_PORT } from "./protocol";

const WS_URL = /^wss?:\/\/[^\s/?#]+(?:[/?#]\S*)?$/i;
const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i;

export function isWsUrl(s: string): boolean {
  return WS_URL.test(s.trim());
}

function hostOf(url: string): string {
  try {
    return new URL(url.trim()).hostname;
  } catch {
    return "";
  }
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOST.test(host.trim());
}

/** The build-time server (VITE_GAME_SERVER) when it is a valid ws(s) URL, else ws(s)://<page host>:8787. */
export function defaultServerUrl(env: string | undefined, page: { protocol: string; hostname: string }): string {
  const e = env?.trim();
  if (e && isWsUrl(e)) return e;
  return `${page.protocol === "https:" ? "wss" : "ws"}://${page.hostname || "localhost"}:${DEFAULT_PORT}`;
}

/** A saved URL wins when valid, except a loopback one on a page that is not itself on a loopback host. */
export function pickServerUrl(saved: string | undefined, fallback: string, pageHostname: string): string {
  const s = saved?.trim();
  if (!s || !isWsUrl(s)) return fallback;
  if (isLoopbackHost(hostOf(s)) && !isLoopbackHost(pageHostname || "localhost")) return fallback;
  return s;
}

/** Browser wrapper: reads import.meta.env.VITE_GAME_SERVER and location. */
export function browserDefaultServerUrl(): string {
  const env = import.meta.env.VITE_GAME_SERVER;
  if (env && env.trim() && !isWsUrl(env))
    console.warn(`[net] ignoring VITE_GAME_SERVER "${env}": not a ws:// or wss:// URL`);
  const page = typeof location !== "undefined" ? location : { protocol: "http:", hostname: "" };
  return defaultServerUrl(env, page);
}
