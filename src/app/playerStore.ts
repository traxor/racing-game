// Where the player's game is saved on this device: the guest's store (the plain keys) or the signed-in account's own (the same
// keys under a prefix), so two people on one browser never mix. Everything that saves goes through here. DOM-free.
import { memoryStore } from "./Records";
import type { KeyValueStore } from "./Records";

export interface DeviceStore extends KeyValueStore {
  removeItem(key: string): void;
}

const ACCOUNT_KEY = "racing-game.account";
const MOVED_KEY = "racing-game.moved";
const prefix = (id: string): string => `racing-game.account.${id}.`;
/** Every key an account's store may hold. */
export const ACCOUNT_KEYS = ["settings", "progress", "records", "cups", "cup-run", "online", "outbox"].map(
  (k) => `racing-game.${k}`,
);

const fallback = memoryStore();
let replaced: DeviceStore | null = null;
let enabled = false;

/** The browser's storage, or null when there is none (the sim, a privacy mode). */
export function deviceStore(): DeviceStore | null {
  if (replaced) return replaced;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // access can throw
  }
}

/** Checks only: another device. */
export function useDeviceStore(store: DeviceStore | null): void {
  replaced = store;
}

/** This build has an accounts service (main.ts, before anything loads). Without it every save is the guest's. */
export function enableAccounts(on: boolean): void {
  enabled = on;
}

export const guestStore = (): KeyValueStore => deviceStore() ?? fallback;

export function accountStore(id: string): KeyValueStore {
  const store = guestStore();
  return {
    getItem: (k) => store.getItem(prefix(id) + k),
    setItem: (k, v) => store.setItem(prefix(id) + k, v),
  };
}

/** The account whose save is in use, also while its session has expired; null = guest. */
export function activeAccount(): string | null {
  if (!enabled) return null;
  try {
    const id = deviceStore()?.getItem(ACCOUNT_KEY) ?? "";
    return /^[\w-]{1,64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function setActiveAccount(id: string | null): void {
  if (id === null) deviceStore()?.removeItem(ACCOUNT_KEY);
  else deviceStore()?.setItem(ACCOUNT_KEY, id);
}

/** Removes an account's copy from this device. */
export function forgetAccount(id: string): void {
  for (const k of ACCOUNT_KEYS) deviceStore()?.removeItem(prefix(id) + k);
}

/** The store of whoever plays right now. */
export function playerStore(): KeyValueStore {
  const id = activeAccount();
  return id === null ? guestStore() : accountStore(id);
}

/** The guest save was moved into an account: it is not offered to a second one. */
export const guestMoved = (): boolean => guestStore().getItem(MOVED_KEY) === "1";
export const markGuestMoved = (): void => guestStore().setItem(MOVED_KEY, "1");
