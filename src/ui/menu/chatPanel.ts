// The lobby chat panel's DOM (v30): header, scrolling list, "new messages" pill, quick chips and the input. One instance
// per view; the list is redrawn by `refresh()` (a chat line must never rebuild the whole menu: that would lose the
// input's focus and draft). The draft, scroll and mute state live in the ChatFeed the menu keeps.
import type { ChatLine } from "../../net/protocol";
import { CHAT_MAX_CHARS } from "../../net/protocol";
import { h } from "./dom";
import type { ChatFeed, ChatRow } from "./chatModel";

export const QUICK_CHAT = ["GG", "Ready!", "One more?", "Nice shot", "Wait for me"] as const;

/** Where the chat gets its lines and sends its text (App online, a fake in the UI fixtures). */
export interface ChatSource {
  /** False on a server too old for chat: no input, system lines only. */
  supported: boolean;
  myId: number;
  lines(): readonly ChatLine[];
  send(text: string): void;
  rateLimitedAt(): number;
  subscribe(cb: () => void): () => void;
}

export interface ChatPanelOpts {
  feed: ChatFeed;
  source: ChatSource;
  /** CSS colour of a player's name (their lobby colour, lightened to be readable), null = default ink. */
  colorOf(id: number): string | null;
  /** Humans in the lobby (header). */
  humans: number;
  /** Called after each redraw: all rows, and the rows that are new since the last one (not on the first draw). */
  onRows(rows: readonly ChatRow[], fresh: readonly ChatRow[]): void;
  /** A close button in the header (the drawer), null = none. */
  onClose?: () => void;
}

export class ChatPanel {
  readonly el: HTMLElement;
  readonly input: HTMLInputElement | null;
  private readonly list: HTMLElement;
  private readonly pill: HTMLButtonElement;
  private first = true;
  private rows: readonly ChatRow[] = [];
  private readonly off: () => void;

  constructor(private readonly o: ChatPanelOpts) {
    const { feed, source } = o;
    this.list = h("div", {
      class: "rs-chat-list",
      role: "log",
      "aria-live": "polite",
      "aria-label": "Chat",
      "data-own-scroll": "", // follows the newest line itself (syncScroll); MenuUi leaves it alone
    });
    this.pill = h(
      "button",
      { class: "rs-chat-pill", type: "button", hidden: true, "data-fid": "chat-new" },
      "↓ New messages",
    );
    this.pill.hidden = true;
    this.pill.addEventListener("click", () => {
      feed.stickToBottom = true;
      this.pill.hidden = true;
      this.list.scrollTop = this.list.scrollHeight;
      this.input?.focus();
    });
    this.list.addEventListener("scroll", () => {
      const atBottom = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 6;
      feed.stickToBottom = atBottom;
      feed.scrollTop = this.list.scrollTop;
      if (atBottom) this.pill.hidden = true;
    });

    const head = h(
      "div",
      { class: "rs-chat-head" },
      h("span", { class: "section-label" }, "Chat"),
      h("span", { class: "rs-chat-count" }, `${o.humans} in lobby`),
    );
    if (o.onClose) {
      const close = h(
        "button",
        { class: "btn btn--ghost rs-chat-close", type: "button", "aria-label": "Close chat", "data-fid": "chat-close" },
        "×",
      );
      close.addEventListener("click", () => o.onClose?.());
      head.append(close);
    }

    let chips: HTMLElement | null = null;
    let form: HTMLElement;
    if (source.supported) {
      chips = h(
        "div",
        { class: "rs-chips" },
        ...QUICK_CHAT.map((q) => {
          const b = h("button", { class: "rs-chip", type: "button", "data-fid": `chip:${q}` }, q);
          b.addEventListener("click", () => this.send(q));
          return b;
        }),
      );
      const input = h("input", {
        class: "rs-chat-input",
        type: "text",
        maxlength: String(CHAT_MAX_CHARS),
        placeholder: "Say something…",
        "aria-label": "Chat message",
        autocomplete: "off",
        spellcheck: "false",
        enterkeyhint: "send",
        "data-fid": "chat-input",
      });
      input.value = feed.draft;
      const keepSel = (): void => {
        feed.draftSel = [input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length];
      };
      input.addEventListener("input", () => {
        feed.draft = input.value;
        keepSel();
      });
      input.addEventListener("keyup", keepSel);
      input.addEventListener("click", keepSel);
      input.addEventListener("blur", keepSel);
      input.addEventListener("compositionstart", () => (feed.composing = true));
      input.addEventListener("compositionend", () => {
        feed.composing = false;
        feed.draft = input.value;
        feed.onComposeEnd?.();
      });
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Tab") e.stopPropagation(); // typing belongs to the field: no menu navigation, no game input
        if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        this.send(input.value);
      });
      const send = h(
        "button",
        { class: "btn rs-chat-send", type: "button", "aria-label": "Send", "data-fid": "chat-send" },
        "↵",
      );
      send.addEventListener("click", () => {
        this.send(input.value);
        input.focus();
      });
      form = h("div", { class: "rs-chat-form" }, input, send);
      this.input = input;
    } else {
      form = h("p", { class: "rs-chat-off" }, "Chat unavailable on this server");
      this.input = null;
    }

    this.el = h(
      "section",
      { class: "panel rs-chat", "aria-label": "Lobby chat" },
      head,
      h("div", { class: "rs-chat-body" }, this.list, this.pill),
      chips,
      form,
    );
    this.off = source.subscribe(() => this.refresh());
    this.refresh();
  }

  dispose(): void {
    this.off();
  }

  /** Puts the caret back where the draft had it (after the input was rebuilt or moved). */
  restoreCaret(): void {
    const i = this.input;
    if (!i) return;
    const [a, b] = this.o.feed.draftSel;
    try {
      i.setSelectionRange(Math.min(a, i.value.length), Math.min(b, i.value.length));
    } catch {
      /* not focusable yet */
    }
  }

  private send(text: string): void {
    const t = text.trim();
    if (!t || !this.o.source.supported) return;
    this.o.source.send(t);
    if (this.input) {
      this.input.value = "";
      this.o.feed.draft = "";
      this.o.feed.draftSel = [0, 0];
    }
    this.o.feed.stickToBottom = true; // follow the answer
  }

  /** Redraws the list (keeps the reader's place unless they are at the bottom). */
  refresh(): void {
    const { feed, source } = this.o;
    const net = source.lines();
    feed.noteRateLimit(source.rateLimitedAt(), net.length ? net[net.length - 1]!.id : 0);
    const rows = feed.rows(net, source.myId);
    let fresh: ChatRow[];
    if (feed.renderedKey === null) fresh = [...rows];
    else {
      const at = rows.findIndex((r) => r.key === feed.renderedKey);
      fresh = at >= 0 ? rows.slice(at + 1) : [...rows];
    }
    this.rows = rows;
    const nodes: Node[] = [];
    for (const r of rows) {
      nodes.push(this.rowEl(r));
    }
    const keepTop = this.list.scrollTop;
    this.list.replaceChildren(...nodes);
    if (feed.stickToBottom) this.list.scrollTop = this.list.scrollHeight;
    else {
      this.list.scrollTop = keepTop || feed.scrollTop;
      if (fresh.length > 0 && !this.first) this.pill.hidden = false;
    }
    feed.renderedKey = rows.length ? rows[rows.length - 1]!.key : null;
    const wasFirst = this.first;
    this.first = false;
    this.o.onRows(rows, wasFirst ? [] : fresh);
  }

  /** After the panel is attached or moved: the list keeps its place (a detached list loses its scroll position). */
  syncScroll(): void {
    const { feed } = this.o;
    if (feed.stickToBottom) this.list.scrollTop = this.list.scrollHeight;
    else this.list.scrollTop = feed.scrollTop;
  }

  get allRows(): readonly ChatRow[] {
    return this.rows;
  }

  private rowEl(r: ChatRow): HTMLElement {
    if (r.type === "sys")
      return h("div", { class: `rs-sys${r.kind === "note" ? " rs-sys--note" : ""}` }, `› ${r.text}`);
    const color = this.o.colorOf(r.line.from);
    const name = h("span", { class: "rs-msg-name" }, r.mine ? "You" : r.line.name);
    if (color) name.style.color = color;
    return h(
      "div",
      { class: `rs-msg${r.mine ? " rs-msg--mine" : ""}` },
      name,
      " ",
      h("span", { class: "rs-msg-text", dir: "auto" }, r.line.t),
    );
  }
}
