// Keeps the signed-in player's save in step with the accounts service (docs/PLAN-v42-accounts.md "Client"). The game always reads
// and writes this device's store; changes also go into an outbox that is sent in the background. Nothing here blocks play.
import { MAX_EVENTS, changedSettings, hasProgress } from "../accounts/saveModel";
import type { EventResult, PlayerSave, SaveChanges, SaveData, SaveEvent } from "../accounts/saveModel";
import type { UserSettings } from "./AppState";
import { addToOutbox, outboxSize, readOutbox, readSave, removeSent, writeSave } from "./localSave";
import {
  accountStore,
  activeAccount,
  forgetAccount,
  guestMoved,
  guestStore,
  markGuestMoved,
  setActiveAccount,
} from "./playerStore";
import type { CupRun } from "../race/cup";

/**
 * checking: no answer yet. signedOut: playing as a guest. choose: signed in, but the guest save waits for "move it or not".
 * expired: still on the account's save, not syncing. offline: the service does not answer.
 */
export type AccountPhase = "checking" | "signedOut" | "choose" | "signedIn" | "expired" | "offline";

export interface LinkedProvider {
  /** The link's own id (for unlinking). */
  id: string;
  providerId: string;
}

export interface AccountSyncOptions {
  /** The accounts service's origin. */
  url: string;
  /** Where a sign-in comes back to. */
  home: string;
  /** The active save changed underneath the game: another store, or news from the service. */
  onSave(): void;
  fetch?: typeof fetch;
}

const EVENT_DELAY_MS = 50; // a finished race makes several events: one request
const SETTING_DELAY_MS = 2000;
const RETRY_MS = [5_000, 15_000, 60_000, 300_000];
const TIMEOUT_MS = 15_000;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`accounts service: ${status} ${code}`);
  }
}

export class AccountSync {
  phase: AccountPhase = "checking";
  /** The guest save the player may move into the new account (phase "choose"). */
  offer: SaveData | null = null;
  /** Purchases the service refused; shown until dismissed. */
  undone: SaveEvent[] = [];
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private busy: Promise<void> | null = null;
  private choosing: PlayerSave | null = null;

  constructor(private readonly o: AccountSyncOptions) {}

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** The save in use belongs to an account. */
  get active(): boolean {
    return activeAccount() !== null;
  }

  get unsent(): number {
    const id = activeAccount();
    return id === null ? 0 : outboxSize(accountStore(id));
  }

  // ---------------------------------------------------------------- what the game reports

  event(e: SaveEvent): void {
    this.add({ events: [e] }, EVENT_DELAY_MS);
  }

  cupRun(run: CupRun | null): void {
    this.add({ cupRun: run }, EVENT_DELAY_MS);
  }

  nickname(nickname: string): void {
    this.add({ profile: { nickname } }, EVENT_DELAY_MS);
  }

  settings(before: UserSettings, after: UserSettings): void {
    const settings = changedSettings(before, after);
    const profile = before.avatar === after.avatar ? null : { avatar: after.avatar };
    if (Object.keys(settings).length > 0 || profile)
      this.add({ settings, ...(profile ? { profile } : {}) }, SETTING_DELAY_MS);
  }

  private add(changes: SaveChanges, delayMs: number): void {
    const id = activeAccount();
    if (id === null) return; // a guest's save is only here
    addToOutbox(accountStore(id), changes);
    if (this.failures === 0) this.schedule(delayMs);
    this.emit();
  }

  // ---------------------------------------------------------------- syncing

  /** Asks the service who is signed in and sends what waits. Also after a failure, coming back online or to the tab. */
  sync(): Promise<void> {
    this.busy ??= this.run().finally(() => (this.busy = null));
    return this.busy;
  }

  private schedule(ms: number): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), ms);
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
  }

  private async run(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    try {
      // a session that works needs no question first: the outbox's answer carries the whole save
      if (this.phase !== "signedIn" || this.unsent === 0) await this.load();
      while (this.phase === "signedIn" && this.unsent > 0) await this.send();
      this.failures = 0;
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) {
        this.failures = 0;
        this.phase = this.active ? "expired" : "signedOut";
      } else {
        // "someone else is signed in now" is answered by asking again, like any failure
        if (e instanceof HttpError && e.status === 409) this.phase = "checking";
        else this.phase = "offline";
        this.schedule(RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)]!);
      }
    }
    this.emit();
  }

  private async load(): Promise<void> {
    const save = await this.call<PlayerSave>("/v1/me");
    if (save.id !== activeAccount() && save.canImport) {
      const guest = readSave(guestStore());
      if (!guestMoved() && hasProgress(guest)) {
        this.offer = guest;
        this.choosing = save;
        this.phase = "choose"; // still the guest's save, until the player answers
        return;
      }
      // nothing to ask about: the name and settings simply come along, unless they went to another account
      await this.fill(save.id, guestMoved() ? {} : guest);
      return;
    }
    this.use(save);
  }

  private async send(): Promise<void> {
    const id = activeAccount()!;
    const store = accountStore(id);
    const box = readOutbox(store);
    const sent: SaveChanges = { ...box, ...(box.events ? { events: box.events.slice(0, MAX_EVENTS) } : {}) };
    const answer = await this.call<{ save: PlayerSave; results: EventResult[] }>("/v1/sync", { account: id, ...sent });
    removeSent(store, sent);
    const refused = new Set(answer.results.filter((r) => !r.ok).map((r) => r.id));
    this.undone.push(...(sent.events ?? []).filter((e) => e.kind === "buy" && refused.has(e.id)));
    if (activeAccount() === id) this.use(answer.save);
  }

  /** The account's save becomes the one in use, with this device's unsent changes on top. */
  private use(save: PlayerSave): void {
    writeSave(save);
    setActiveAccount(save.id);
    this.offer = this.choosing = null;
    this.phase = "signedIn";
    this.o.onSave();
  }

  private async fill(id: string, guest: Partial<SaveData>): Promise<void> {
    const { save } = await this.call<{ save: PlayerSave }>("/v1/import", { account: id, save: guest });
    this.use(save);
  }

  /** The answer to "Move your progress to this account?" (phase "choose"). False = it did not work, ask again. */
  async answerOffer(move: boolean): Promise<boolean> {
    const choosing = this.choosing;
    if (!choosing) return true;
    const offer = readSave(guestStore()); // as it is now: a race may have finished since the question came up
    try {
      await this.fill(choosing.id, move ? offer : { profile: offer.profile, settings: offer.settings });
      if (move) markGuestMoved();
    } catch (e) {
      if (!(e instanceof HttpError) || (e.status !== 409 && e.status !== 401)) return false;
      this.offer = this.choosing = null;
      await this.sync(); // answered on another device, or signed out meanwhile
    }
    this.emit();
    return true;
  }

  dismissUndone(): void {
    this.undone = [];
    this.emit();
  }

  // ---------------------------------------------------------------- the account

  /** The providers the service offers. Throws when it does not answer. */
  providers(): Promise<string[]> {
    return this.call<string[]>("/v1/providers");
  }

  linked(): Promise<LinkedProvider[]> {
    return this.call<LinkedProvider[]>("/api/auth/list-accounts");
  }

  /** Where to send the browser to sign in (or, signed in, to add a second provider). */
  async signInUrl(provider: string, link = false): Promise<string> {
    const { url } = await this.call<{ url: string }>(`/api/auth/${link ? "link-social" : "sign-in/social"}`, {
      provider,
      callbackURL: this.o.home,
      errorCallbackURL: this.o.home,
    });
    if (!url.startsWith("https://")) throw new Error("not a sign-in address");
    return url;
  }

  async unlink(id: string): Promise<void> {
    await this.call("/api/auth/unlink-account", { accountId: id });
  }

  /** Back to the guest save. The account's copy leaves this device, unless it holds changes the service has not seen. */
  async signOut(): Promise<void> {
    if (this.phase === "signedIn" && this.unsent > 0) await this.sync();
    if (this.phase !== "expired") await this.call("/api/auth/sign-out", {});
    this.leave(this.unsent === 0);
  }

  /** Deletes the account for good. Throws `needsSignIn` when the last sign-in was too long ago. */
  async deleteAccount(): Promise<void> {
    const id = activeAccount();
    const now = await this.call<PlayerSave>("/v1/me");
    if (now.id !== id) throw new Error("another account is signed in");
    try {
      await this.call("/api/auth/delete-user", {});
    } catch (e) {
      throw e instanceof HttpError && e.status === 400 ? new Error("needsSignIn") : e;
    }
    this.leave(true);
  }

  private leave(forget: boolean): void {
    const id = activeAccount();
    if (id !== null && forget) forgetAccount(id);
    setActiveAccount(null);
    this.offer = this.choosing = null;
    this.undone = [];
    this.phase = "signedOut";
    this.o.onSave();
    this.emit();
  }

  private async call<T>(path: string, body?: unknown): Promise<T> {
    const r = await (this.o.fetch ?? fetch)(this.o.url + path, {
      credentials: "include",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(body === undefined
        ? {}
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = (await r.json().catch(() => null)) as T & { error?: string; code?: string };
    if (!r.ok) throw new HttpError(r.status, String(answer?.error ?? answer?.code ?? ""));
    return answer;
  }

  private emit(): void {
    for (const cb of [...this.listeners]) cb();
  }
}

let shared: AccountSync | null = null;

/** The page's sync, or null when this build has no accounts service. */
export const accountSync = (): AccountSync | null => shared;

export function setAccountSync(sync: AccountSync | null): void {
  shared = sync;
}
