// Carries a guest save from the game's old address to the new one (docs/PLAN-v42-accounts.md "Moving from pages.dev"): a browser
// keeps saves per address. The save travels after the "#" of a link, which no server sees. Anyone can write such a link, so
// every part goes through the game's own parsers and never replaces a save without a question. Pure, DOM-free.
import { parseOrigin } from "../accounts/config";
import { hasProgress } from "../accounts/saveModel";
import { CUP_RUN_STORAGE_KEY, loadCupRun, saveCupRun } from "./cupStore";
import { readSave } from "./localSave";
import { ONLINE_STORAGE_KEY, readNickname, writeOnlinePrefs } from "./onlinePrefs";
import { PROGRESS_STORAGE_KEY, readProgress, writeProgress } from "./Progress";
import {
  CUP_RECORDS_STORAGE_KEY,
  RECORDS_STORAGE_KEY,
  memoryStore,
  readCups,
  readRecords,
  writeCups,
  writeRecords,
} from "./Records";
import type { KeyValueStore } from "./Records";
import { SETTINGS_STORAGE_KEY, parseSettings } from "./Settings";
import { sanitizeName } from "../server/validate";

/** Exactly this host moves: not its previews. */
export const OLD_HOST = "racing-game-eft.pages.dev";
const PREFIX = "#transfer=";
/** Every browser we support takes a link this long. */
export const MAX_TRANSFER = 64_000;
const KEYS = [
  SETTINGS_STORAGE_KEY,
  PROGRESS_STORAGE_KEY,
  RECORDS_STORAGE_KEY,
  CUP_RECORDS_STORAGE_KEY,
  CUP_RUN_STORAGE_KEY,
  ONLINE_STORAGE_KEY,
];

/** The new address when this page is the old one, else null. */
export function movedTo(hostname: string, playUrl: string | undefined): string | null {
  return hostname === OLD_HOST && playUrl ? parseOrigin(playUrl) : null;
}

/** A copy of a guest save with every field checked; what is missing stays missing. */
function cleaned(from: KeyValueStore): KeyValueStore {
  const out = memoryStore();
  const settings = from.getItem(SETTINGS_STORAGE_KEY);
  if (settings) out.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(parseSettings(settings)));
  writeProgress(out, { ...readProgress(from), receipts: [] }); // the receipts only guard races already paid there
  writeRecords(out, readRecords(from));
  writeCups(out, readCups(from));
  const run = loadCupRun(from);
  if (run) saveCupRun(out, run);
  const name = readNickname(from);
  if (name) writeOnlinePrefs(out, { name: sanitizeName(name) }); // never the server address
  return out;
}

const toBase64Url = (s: string): string =>
  btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join(""))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const fromBase64Url = (s: string): string =>
  new TextDecoder().decode(Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0)));

/** The link that carries `guest` to `origin`; null when the save is too big for one. */
export function transferLink(guest: KeyValueStore, origin: string): string | null {
  const copy = cleaned(guest);
  const data: Record<string, string> = {};
  for (const k of KEYS) data[k] = copy.getItem(k) ?? "";
  const text = toBase64Url(JSON.stringify(data));
  return text.length > MAX_TRANSFER ? null : `${origin}/${PREFIX}${text}`;
}

export type Transfer = { kind: "none" } | { kind: "unreadable" } | { kind: "save"; save: KeyValueStore };

/** Reads the part of the address after (and with) the "#". */
export function readTransfer(hash: string): Transfer {
  if (!hash.startsWith(PREFIX)) return { kind: "none" };
  try {
    if (hash.length > MAX_TRANSFER + PREFIX.length) return { kind: "unreadable" };
    const data = JSON.parse(fromBase64Url(hash.slice(PREFIX.length))) as Record<string, unknown>;
    const raw = memoryStore();
    for (const k of KEYS) {
      const v = data[k];
      if (typeof v === "string") raw.setItem(k, v);
    }
    const save = cleaned(raw);
    return save.getItem(SETTINGS_STORAGE_KEY) || hasProgress(readSave(save))
      ? { kind: "save", save }
      : { kind: "unreadable" };
  } catch {
    return { kind: "unreadable" };
  }
}

/** Puts a carried save in place of the guest's. */
export function applyTransfer(save: KeyValueStore, guest: KeyValueStore): void {
  for (const k of KEYS) {
    const v = save.getItem(k);
    if (v !== null && k !== ONLINE_STORAGE_KEY) guest.setItem(k, v);
    else if (k === CUP_RUN_STORAGE_KEY) guest.setItem(k, "");
  }
  const name = readNickname(save);
  if (name) writeOnlinePrefs(guest, { name });
}
