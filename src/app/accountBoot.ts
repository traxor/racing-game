// Browser side of accounts and the address move: reads the build's addresses and the page's own, before and after the App exists.
import { parseOrigin } from "../accounts/config";
import { hasProgress } from "../accounts/saveModel";
import { AccountSync, setAccountSync } from "./accountSync";
import type { App } from "./App";
import { featureVisible } from "./featurePreview";
import { readSave } from "./localSave";
import { enableAccounts, guestStore } from "./playerStore";
import type { KeyValueStore } from "./Records";
import { OLD_HOST, applyTransfer, movedTo, readTransfer, transferLink } from "./saveTransfer";

/** Coming back to the tab after this long asks for news from other devices. */
const REFRESH_AFTER_MS = 5 * 60_000;

/** What the page's address brought along; the menu shows it. */
export const arrival: {
  /** A failed sign-in, in the sign-in library's words. */
  signInError: string | null;
  transferFailed: boolean;
  /** A carried save that would replace the one here: the player decides. */
  transfer: KeyValueStore | null;
} = { signInError: null, transferFailed: false, transfer: null };

let url: string | null = null;

/** Before any setting is read: which store is in use, and what the address carries. */
export function prepareAccounts(debug: boolean): void {
  const wanted = import.meta.env.VITE_ACCOUNTS_URL;
  // the old address is another site: browsers would not send it the sign-in cookie
  if (wanted && location.hostname !== OLD_HOST && featureVisible("accounts", debug)) {
    url = parseOrigin(wanted);
    if (!url) console.warn("[account] ignoring VITE_ACCOUNTS_URL: not an https origin");
  }
  enableAccounts(url !== null);

  const here = new URL(location.href);
  const t = readTransfer(here.hash);
  if (t.kind === "unreadable") arrival.transferFailed = true;
  else if (t.kind === "save") {
    if (hasProgress(readSave(guestStore()))) arrival.transfer = t.save;
    else applyTransfer(t.save, guestStore());
  }
  const error = url ? here.searchParams.get("error") : null;
  if (error) arrival.signInError = error.slice(0, 80);
  if (t.kind === "none" && !error) return;
  // a reload or a shared link must not repeat it
  if (error) for (const p of ["error", "error_description", "state"]) here.searchParams.delete(p);
  if (t.kind !== "none") here.hash = "";
  history.replaceState(history.state, "", here);
}

/** Once the App exists. The game does not wait for the answer. */
export function startAccounts(app: App): void {
  if (!url) return;
  const sync = new AccountSync({ url, home: `${location.origin}/`, onSave: () => app.adoptSettings() });
  setAccountSync(sync);
  let last = Date.now();
  void sync.sync();
  window.addEventListener("online", () => void sync.sync());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || Date.now() - last < REFRESH_AFTER_MS) return;
    last = Date.now();
    void sync.sync();
  });
}

/** On the old address: the new one, and the link that takes the save there (null: too big). */
export function moveOffer(): { origin: string; link: string | null } | null {
  const origin = movedTo(location.hostname, import.meta.env.VITE_PLAY_URL);
  return origin === null ? null : { origin, link: transferLink(guestStore(), origin) };
}

/** The answer to a carried save. Taking it reloads the page: it also brings the graphics settings. */
export function answerTransfer(take: boolean): void {
  const save = arrival.transfer;
  arrival.transfer = null;
  if (!take || !save) return;
  applyTransfer(save, guestStore());
  location.reload();
}
