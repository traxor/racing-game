// A save between this device's stores and the shape the accounts service speaks (accounts/saveModel.ts).
import {
  cleanProfile,
  cleanSave,
  cleanSettings,
  parseEvent,
  settingsFromSave,
  syncedSettings,
  withChanges,
} from "../accounts/saveModel";
import type { PlayerSave, SaveChanges, SaveData, SaveEvent } from "../accounts/saveModel";
import { sanitizeCupRun } from "../race/cup";
import { sanitizeTune } from "../vehicle/carTune";
import { clearCupRun, loadCupRun, saveCupRun } from "./cupStore";
import { readNickname, writeOnlinePrefs } from "./onlinePrefs";
import { accountStore, guestStore } from "./playerStore";
import { readProgress, writeProgress } from "./Progress";
import { readCups, readRecords, writeCups, writeRecords } from "./Records";
import type { KeyValueStore } from "./Records";
import { SETTINGS_STORAGE_KEY, parseSettings } from "./Settings";

const OUTBOX_KEY = "racing-game.outbox";

/** The save in `store`. */
export function readSave(store: KeyValueStore): SaveData {
  const settings = parseSettings(store.getItem(SETTINGS_STORAGE_KEY));
  const { cash, lifetime, races, tunes } = readProgress(store);
  return cleanSave({
    profile: { nickname: readNickname(store), avatar: settings.avatar },
    progress: { cash, lifetime, races, tunes },
    settings: syncedSettings(settings),
    records: readRecords(store),
    cups: readCups(store),
    cupRun: loadCupRun(store),
  });
}

/** Writes an account's save, with its unsent changes on top, into its store on this device. */
export function writeSave(save: PlayerSave): void {
  const store = accountStore(save.id);
  const view = withChanges(save, readOutbox(store));
  const device = parseSettings(guestStore().getItem(SETTINGS_STORAGE_KEY));
  store.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settingsFromSave(view, device)));
  const { cash, lifetime, races } = view.progress;
  const tunes = Object.fromEntries(Object.entries(view.progress.tunes).map(([cls, t]) => [cls, sanitizeTune(t)]));
  // the receipts are this device's: they stop a race from paying twice here
  writeProgress(store, { ...readProgress(store), cash, lifetime, races, tunes });
  writeRecords(store, view.records);
  writeCups(store, view.cups);
  if (view.cupRun) saveCupRun(store, view.cupRun);
  else clearCupRun(store);
  writeOnlinePrefs(store, { name: view.profile.nickname });
}

// ------------------------------------------------------------------ the outbox: what the service has not confirmed

/** Read from the store each time: another tab may have changed it. */
export function readOutbox(store: KeyValueStore): SaveChanges {
  let raw: Record<string, unknown> = {};
  try {
    raw = (JSON.parse(store.getItem(OUTBOX_KEY) || "null") ?? {}) as Record<string, unknown>;
  } catch {
    /* damaged: nothing to send */
  }
  const events = (Array.isArray(raw.events) ? raw.events : [])
    .map(parseEvent)
    .filter((e): e is SaveEvent => e !== null);
  const profile = cleanProfile(raw.profile);
  const settings = cleanSettings(raw.settings);
  const run = sanitizeCupRun(raw.cupRun);
  return {
    ...(Object.keys(profile).length > 0 ? { profile } : {}),
    ...(Object.keys(settings).length > 0 ? { settings } : {}),
    ...(run || raw.cupRun === null ? { cupRun: run } : {}),
    ...(events.length > 0 ? { events } : {}),
  };
}

function writeOutbox(store: KeyValueStore, box: SaveChanges): void {
  try {
    store.setItem(OUTBOX_KEY, JSON.stringify(box));
  } catch (e) {
    console.warn("[account] could not keep a change", e);
  }
}

export function addToOutbox(store: KeyValueStore, changes: SaveChanges): void {
  const box = readOutbox(store);
  writeOutbox(store, {
    ...box,
    ...changes,
    ...(changes.profile ? { profile: { ...box.profile, ...changes.profile } } : {}),
    ...(changes.settings ? { settings: { ...box.settings, ...changes.settings } } : {}),
    ...(changes.events ? { events: [...(box.events ?? []), ...changes.events] } : {}),
  });
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const without = <T extends object>(from: T | undefined, sent: T | undefined): T =>
  Object.fromEntries(
    Object.entries(from ?? {}).filter(([k, v]) => !(sent && k in sent && same(v, sent[k as keyof T]))),
  ) as T;

/** Takes out what the service answered for. A value changed again since then stays. */
export function removeSent(store: KeyValueStore, sent: SaveChanges): void {
  const box = readOutbox(store);
  const done = new Set(sent.events?.map((e) => e.id));
  const keepRun = box.cupRun !== undefined && !(sent.cupRun !== undefined && same(box.cupRun, sent.cupRun));
  writeOutbox(store, {
    profile: without(box.profile, sent.profile),
    settings: without(box.settings, sent.settings),
    ...(keepRun ? { cupRun: box.cupRun! } : {}),
    events: (box.events ?? []).filter((e) => !done.has(e.id)),
  });
}

/** How many separate changes wait to be sent. */
export function outboxSize(store: KeyValueStore): number {
  const b = readOutbox(store);
  return (
    (b.events?.length ?? 0) +
    Object.keys(b.settings ?? {}).length +
    Object.keys(b.profile ?? {}).length +
    (b.cupRun === undefined ? 0 : 1)
  );
}
