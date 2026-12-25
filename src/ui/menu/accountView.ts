// The account parts of the menu (docs/PLAN-v42-accounts.md): the main menu's button and cards, and the account screen.
import { answerTransfer, arrival, moveOffer } from "../../app/accountBoot";
import type { App } from "../../app/App";
import type { AccountSync, LinkedProvider } from "../../app/accountSync";
import { readSave } from "../../app/localSave";
import { MAX_NICKNAME, loadOnlinePrefs, saveOnlinePrefs } from "../../app/onlinePrefs";
import { guestStore } from "../../app/playerStore";
import type { SaveData } from "../../accounts/saveModel";
import { avatarImg } from "../../race/avatars";
import { sanitizeName } from "../../server/validate";
import { CAR_CLASS_INFO } from "./menuLogic";
import { formatCash } from "./cashPanel";
import { h } from "./dom";
import { PART_LABELS } from "./upgradesView";

const PROVIDER_NAMES: Record<string, string> = { google: "Google", discord: "Discord" };
const providerName = (id: string): string => PROVIDER_NAMES[id] ?? id;

/** What the player reads for a sign-in that failed (Better Auth's error codes). */
export function signInErrorText(code: string): string {
  if (code === "access_denied") return "Sign-in was cancelled.";
  if (code === "account_already_linked_to_different_user") return "That sign-in already belongs to another account.";
  return "Sign-in did not work. Please try again.";
}

export function saveSummary(s: SaveData): string {
  const stages = Object.values(s.progress.tunes)
    .flatMap((t) => Object.values(t))
    .reduce((a, n) => a + n, 0);
  const records = Object.keys(s.records).length;
  return [
    `${formatCash(s.progress.cash)} cash`,
    ...(stages > 0 ? [`${stages} upgrade${stages === 1 ? "" : "s"}`] : []),
    ...(records > 0 ? [`${records} best time${records === 1 ? "" : "s"}`] : []),
  ].join(" · ");
}

function button(label: string, onClick: () => void, cls = "", fid = label): HTMLButtonElement {
  const b = h("button", { class: `btn ${cls}`.trim(), type: "button", "data-fid": fid }, label);
  b.addEventListener("click", onClick);
  return b;
}

const note = (text: string, kind: "error" | "info" = "error"): HTMLElement =>
  h(
    "p",
    { class: `notice${kind === "info" ? " notice--info" : ""}`, role: kind === "info" ? "status" : "alert" },
    text,
  );

const card = (label: string, text: string, ...actions: HTMLElement[]): HTMLElement =>
  h(
    "div",
    { class: "tut-card", role: "region", "aria-label": label },
    h("div", { class: "tut-card-text" }, h("strong", {}, label), ` ${text}`),
    h("div", { class: "tut-card-actions" }, ...actions),
  );

export class AccountView {
  private providers: string[] | "failed" | null = null;
  private linked: LinkedProvider[] | "failed" | null = null;
  private loading = false;
  private busy = false;
  private confirming: "signOut" | "delete" | null = null;
  private message: { text: string; kind: "error" | "info" } | null = null;

  constructor(
    private readonly app: App,
    private readonly sync: AccountSync | null,
    private readonly rerender: () => void,
  ) {}

  // ---------------------------------------------------------------- main menu

  /** "Sign in", or who is signed in. Null without an accounts service. */
  menuButton(): HTMLElement | null {
    const { sync } = this;
    if (!sync) return null;
    const open = (): void => this.app.showMenu("account");
    if (!sync.active) {
      const b = button("Sign in", open, "account-btn", "account");
      b.append(h("span", { class: "account-btn-sub" }, "Keep your progress on every device"));
      return b;
    }
    const b = button("", open, "account-btn", "account");
    const face = h("span", { class: "account-face", "aria-hidden": "true" });
    face.innerHTML = avatarImg(this.app.settings.avatar, 28);
    b.append(face, loadOnlinePrefs().name, h("span", { class: "account-btn-sub" }, this.status()));
    return b;
  }

  /** Things the player has to know or decide, on the main menu. */
  menuCards(): HTMLElement[] {
    const out: HTMLElement[] = [];
    const move = moveOffer();
    if (move)
      out.push(
        move.link
          ? card(
              "The game has moved.",
              `It now lives at ${new URL(move.origin).host}. Your progress comes along.`,
              button("Continue", () => location.assign(move.link!), "btn--primary", "move-go"),
            )
          : card(
              "The game has moved.",
              `It now lives at ${new URL(move.origin).host}, but this save is too big to take along. You can keep playing here.`,
            ),
      );
    if (arrival.transferFailed)
      out.push(
        card(
          "Your progress did not come along.",
          "The link was damaged. Nothing is lost: open the old address and press Continue again.",
          button("OK", () => this.set(() => (arrival.transferFailed = false)), "btn--ghost", "transfer-ok"),
        ),
      );
    if (arrival.transfer)
      out.push(
        card(
          "Replace the save on this device?",
          `Here: ${saveSummary(readSave(guestStore()))}. In the link: ${saveSummary(readSave(arrival.transfer))}.`,
          button("Keep this one", () => this.set(() => answerTransfer(false)), "btn--primary", "transfer-keep"),
          button("Replace it", () => this.set(() => answerTransfer(true)), "btn--ghost", "transfer-take"),
        ),
      );
    if (this.sync && this.sync.undone.length > 0) {
      const names = this.sync.undone.map((e) =>
        e.kind === "buy" ? `${CAR_CLASS_INFO[e.carClass].name} ${PART_LABELS[e.part]} stage ${e.toStage}` : "",
      );
      out.push(
        card(
          "Purchase undone:",
          `${names.join(", ")}. The part or the cash was already used on another device.`,
          button("OK", () => this.sync!.dismissUndone(), "btn--ghost", "undone-ok"),
        ),
      );
    }
    return out;
  }

  private status(): string {
    const { phase, unsent } = this.sync!;
    if (phase === "expired") return "Sign in to sync";
    if (phase === "offline") return unsent > 0 ? "Offline, saved on this device" : "Offline";
    if (phase === "checking") return "Connecting…";
    return unsent > 0 ? "Saving…" : "Saved";
  }

  // ---------------------------------------------------------------- the account screen

  /** The screen was opened: forget old messages, ask the service what it offers. */
  opened(): void {
    this.confirming = null;
    this.message = arrival.signInError ? { text: signInErrorText(arrival.signInError), kind: "error" } : null;
    arrival.signInError = null;
    this.providers = this.linked = null;
  }

  private async load(): Promise<void> {
    if (this.loading || !this.sync) return;
    this.loading = true;
    try {
      this.providers = await this.sync.providers();
      if (this.sync.phase === "signedIn") this.linked = await this.sync.linked();
    } catch {
      this.providers ??= "failed";
      this.linked = "failed"; // asked again when the screen is opened again
    }
    this.loading = false;
    this.rerender();
  }

  private set(change: () => void): void {
    change();
    this.rerender();
  }

  /** One action at a time; a failure becomes a message. */
  private act(run: () => Promise<void>, failed: string): void {
    if (this.busy) return;
    this.busy = true;
    this.message = null;
    this.rerender();
    run()
      .catch((e: unknown) => {
        const again = e instanceof Error && e.message === "needsSignIn";
        this.message = {
          text: again ? "To be safe, sign out, sign in again and then delete the account." : failed,
          kind: "error",
        };
      })
      .finally(() => this.set(() => (this.busy = false)));
  }

  private leaveFor(provider: string, link: boolean): void {
    this.act(
      async () => location.assign(await this.sync!.signInUrl(provider, link)),
      "The accounts service does not answer. Please try again later.",
    );
  }

  /** The body of the account screen (MenuUi adds the header). */
  screen(): HTMLElement[] {
    const { sync } = this;
    if (!sync) return [];
    if (this.providers === null || (sync.phase === "signedIn" && this.linked === null)) void this.load();
    const message = this.message ? note(this.message.text, this.message.kind) : null;
    const body =
      sync.phase === "choose"
        ? this.choose(sync)
        : sync.phase === "expired" || !sync.active
          ? this.signIn(sync)
          : this.account(sync);
    const all = [...body, message].filter((x): x is HTMLElement => x !== null);
    if (this.busy) for (const el of all) for (const b of el.querySelectorAll("button")) b.disabled = true;
    return all;
  }

  private choose(sync: AccountSync): (HTMLElement | null)[] {
    const answer = (move: boolean): void =>
      this.act(async () => {
        if (!(await sync.answerOffer(move))) throw new Error("no answer");
      }, "That did not work. Your progress is still on this device; please try again.");
    const yes = button("Move my progress", () => answer(true), "btn--primary", "offer-yes");
    yes.dataset.autofocus = "";
    return [
      h("h3", { class: "account-title" }, "Move your progress to this account?"),
      h("p", {}, `On this device: ${saveSummary(sync.offer!)}.`),
      h(
        "p",
        { class: "opt-note" },
        "A save can be moved once. If you start fresh, it stays on this device for playing without an account.",
      ),
      h(
        "div",
        { class: "row-actions" },
        yes,
        button("Start fresh", () => answer(false), "btn--ghost", "offer-no"),
      ),
    ];
  }

  private signIn(sync: AccountSync): (HTMLElement | null)[] {
    const { providers } = this;
    const expired = sync.phase === "expired";
    const list =
      providers === null
        ? [note("Connecting…", "info")]
        : providers === "failed"
          ? [
              note(
                "The accounts service does not answer. You can keep playing; your progress is saved on this device.",
              ),
              button("Try again", () => this.set(() => (this.providers = this.linked = null)), "", "account-retry"),
            ]
          : providers.map((p, i) => {
              const b = button(
                `Continue with ${providerName(p)}`,
                () => this.leaveFor(p, false),
                "btn--primary",
                `sign-in-${p}`,
              );
              if (i === 0) b.dataset.autofocus = "";
              return b;
            });
    return [
      h(
        "p",
        {},
        expired
          ? `Your sign-in has ended. Sign in again to sync${sync.unsent > 0 ? ": some of your progress is only on this device so far" : ""}.`
          : "Sign in to keep your cash, upgrades, cars, best times and settings, and to find them on your other devices.",
      ),
      h("div", { class: "account-providers" }, ...list),
      h(
        "p",
        { class: "opt-note" },
        "We store the ID of your sign-in and your progress. We do not ask for your email address. ",
        h("a", { href: "/privacy", target: "_blank", rel: "noopener" }, "Privacy"),
      ),
      expired
        ? h(
            "div",
            { class: "row-actions" },
            button("Play without the account", () => this.signOutNow(), "btn--ghost", "sign-out"),
          )
        : null,
    ];
  }

  private account(sync: AccountSync): (HTMLElement | null)[] {
    const face = h("span", { class: "account-face", "aria-hidden": "true" });
    face.innerHTML = avatarImg(this.app.settings.avatar, 64);
    const name = h("input", {
      class: "text-input",
      type: "text",
      maxlength: String(MAX_NICKNAME),
      value: loadOnlinePrefs().name,
      "aria-label": "Nickname",
      "data-fid": "nickname",
      autocomplete: "off",
      spellcheck: "false",
    });
    const rename = (): void => {
      const next = sanitizeName(name.value);
      const prefs = loadOnlinePrefs();
      if (next !== prefs.name) {
        saveOnlinePrefs({ ...prefs, name: next });
        sync.nickname(next);
      }
      this.rerender();
    };
    name.addEventListener("change", rename);
    const row = (label: string, value: HTMLElement | string, hint?: string): HTMLElement =>
      h(
        "div",
        { class: "opt-row" },
        h("span", { class: "opt-label" }, label, hint ? h("span", { class: "opt-note" }, hint) : null),
        value,
      );
    const offered = Array.isArray(this.providers) ? this.providers : [];
    const links = Array.isArray(this.linked) ? this.linked : null;
    return [
      h("div", { class: "account-head" }, face, name),
      h(
        "div",
        { class: "options" },
        row("Sync", this.status(), sync.unsent > 0 ? "Your latest changes are safe on this device" : undefined),
        ...(links
          ? offered.map((p) => {
              const mine = links.find((l) => l.providerId === p);
              return row(
                providerName(p),
                !mine
                  ? button("Add", () => this.leaveFor(p, true), "", `link-${p}`)
                  : links.length > 1
                    ? button(
                        "Remove",
                        () =>
                          this.act(async () => {
                            await sync.unlink(mine.id);
                            this.providers = this.linked = null;
                          }, "That did not work. Sign out, sign in again and retry."),
                        "btn--ghost",
                        `unlink-${p}`,
                      )
                    : "Your sign-in",
              );
            })
          : []),
      ),
      this.confirming ? this.confirm(sync) : this.actions(sync),
    ];
  }

  private actions(sync: AccountSync): HTMLElement {
    const signOut = (): void => {
      if (sync.unsent > 0) this.set(() => (this.confirming = "signOut"));
      else this.signOutNow();
    };
    return h(
      "div",
      { class: "row-actions" },
      button("Sign out", signOut, "", "sign-out"),
      button("Delete account", () => this.set(() => (this.confirming = "delete")), "btn--ghost", "delete"),
    );
  }

  private confirm(sync: AccountSync): HTMLElement {
    const remove = this.confirming === "delete";
    const cancel = button("Cancel", () => this.set(() => (this.confirming = null)), "btn--primary", "confirm-no");
    cancel.dataset.autofocus = "";
    return h(
      "div",
      { role: "alertdialog", "aria-label": remove ? "Delete account" : "Sign out" },
      note(
        remove
          ? "Delete the account with its cash, upgrades, cars, best times and settings? This cannot be undone."
          : "Some changes have not been sent yet. They stay on this device and are sent when you sign in here again.",
      ),
      h(
        "div",
        { class: "row-actions" },
        cancel,
        remove
          ? button(
              "Delete for good",
              () =>
                this.act(async () => {
                  this.confirming = null;
                  await sync.deleteAccount();
                  this.message = { text: "Your account and its data are deleted.", kind: "info" };
                }, "The account was not deleted. Please try again later."),
              "",
              "confirm-delete",
            )
          : button("Sign out anyway", () => this.signOutNow(), "", "confirm-sign-out"),
      ),
    );
  }

  private signOutNow(): void {
    this.confirming = null;
    this.act(() => this.sync!.signOut(), "You are still signed in: the accounts service does not answer.");
  }
}
