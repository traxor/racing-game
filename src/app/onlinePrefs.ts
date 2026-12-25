// The nickname (follows the account) and the game server's address (stays on the device).
import { browserDefaultServerUrl, pickServerUrl } from "../net/defaultServerUrl";
import { guestStore, playerStore } from "./playerStore";
import type { KeyValueStore } from "./Records";

export const ONLINE_STORAGE_KEY = "racing-game.online";
export const MAX_NICKNAME = 16;

export interface OnlinePrefs {
  name: string;
  url: string;
}

function read(store: KeyValueStore): Partial<OnlinePrefs> {
  try {
    const r = JSON.parse(store.getItem(ONLINE_STORAGE_KEY) ?? "null") as Record<string, unknown> | null;
    return {
      ...(typeof r?.name === "string" && r.name.trim() ? { name: r.name.slice(0, MAX_NICKNAME) } : {}),
      ...(typeof r?.url === "string" && r.url.trim() ? { url: r.url } : {}),
    };
  } catch {
    return {}; // storage unavailable or corrupt
  }
}

export const readNickname = (store: KeyValueStore): string | undefined => read(store).name;

export function writeOnlinePrefs(store: KeyValueStore, prefs: Partial<OnlinePrefs>): void {
  try {
    store.setItem(ONLINE_STORAGE_KEY, JSON.stringify({ ...read(store), ...prefs }));
  } catch {
    /* ignore */
  }
}

export function loadOnlinePrefs(): OnlinePrefs {
  const host = typeof location !== "undefined" ? location.hostname : "";
  let name = readNickname(playerStore());
  if (!name) {
    name = `Driver${100 + Math.floor(Math.random() * 900)}`;
    writeOnlinePrefs(playerStore(), { name }); // the same name next time, and the one an account starts with
  }
  return {
    name,
    url: pickServerUrl(read(guestStore()).url, browserDefaultServerUrl(), host),
  };
}

export function saveOnlinePrefs(p: OnlinePrefs): void {
  writeOnlinePrefs(playerStore(), { name: p.name });
  writeOnlinePrefs(guestStore(), { url: p.url });
}
