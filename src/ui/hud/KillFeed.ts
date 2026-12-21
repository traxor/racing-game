// The kill feed's view: Counter-Strike style lines at the top right, under the lap / position block. "KILLER [icon] VICTIM"
// (names in their paint colour), or "[icon] VICTIM" when nobody is credited (a crash, a train, deep water ...). A line with
// the local player gets a red frame. DOM like the scoreboard and the hazard strip: nothing exists before the first wreck,
// rows are reused by line id, and the frame only rewrites what changed. The list itself is race/killFeed.ts (pure).
import type { KillCause, KillFeedLine } from "../../race/killFeed";
import { isWeaponCause } from "../../race/killFeed";
import { itemIconUrl } from "./iconCache";
import { killCauseIconUrl } from "./icons/killCauses";

const STYLE_ID = "kill-feed-style";
const CSS = `
.kill-feed{position:fixed;right:24px;top:220px;z-index:5;pointer-events:none;user-select:none;display:flex;
  flex-direction:column;align-items:flex-end;gap:4px;font:600 clamp(12px,1.6vh,20px)/1 var(--tf-font-ui,system-ui,sans-serif);
  -webkit-font-smoothing:antialiased}
.kill-feed[hidden]{display:none}
html[data-touch] .kill-line:nth-child(n+4){display:none}
.kill-line{display:flex;align-items:center;gap:.45em;padding:.22em .55em;border-radius:.3em;
  background:rgba(8,13,22,.62);border:1px solid rgba(255,255,255,.08);white-space:nowrap;
  text-shadow:0 1px 2px rgba(0,0,0,.8);animation:kill-line-in 160ms ease-out}
.kill-line[data-mine="1"]{border-color:var(--tf-bad,#ff5a6b);background:rgba(40,10,14,.7)}
.kill-line .kf-name{max-width:11em;overflow:hidden;text-overflow:ellipsis}
.kill-line .kf-out{color:var(--tf-bad,#ff5a6b);letter-spacing:.08em;font-size:.82em}
.kill-line img{height:1.55em;width:auto;display:block;filter:drop-shadow(0 1px 1px rgba(0,0,0,.7))}
.kill-line img[data-env="1"]{height:1.35em}
@keyframes kill-line-in{from{transform:translateX(.8em);opacity:0}to{transform:none;opacity:1}}
@media (prefers-reduced-motion:reduce){.kill-line{animation:none}}
`;

/** What the feed needs to know about a racer to draw its name. */
export interface KillFeedNames {
  name(car: number): string;
  /** CSS colour (the car's paint). */
  color(car: number): string;
}

interface Row {
  el: HTMLDivElement;
  sig: string;
}

function iconUrl(c: KillCause): string {
  return isWeaponCause(c) ? itemIconUrl(c) : killCauseIconUrl(c);
}

/** A readable cause for the icon's alt / title (screen readers, hover in the debug view). */
function causeLabel(c: KillCause): string {
  return c === "missile" ? "Seeker" : c.charAt(0).toUpperCase() + c.slice(1);
}

export class KillFeed {
  private root: HTMLDivElement | null = null;
  private readonly rows = new Map<number, Row>();
  private top = -1;
  private right = -1;
  private shown = false;

  /**
   * Draws `lines` (newest first) with their `alpha`. `anchor` = the lap / position block on screen (the feed sits under it,
   * right-aligned with it), null keeps the last place. `visible` false hides the whole feed (tutorial, hidden HUD).
   */
  render(
    lines: readonly KillFeedLine[],
    alpha: (l: KillFeedLine) => number,
    names: KillFeedNames,
    anchor: { x: number; y: number; w: number; h: number } | null,
    visible: boolean,
  ): void {
    const on = visible && lines.length > 0;
    if (!on) {
      if (this.root && this.shown) {
        this.root.hidden = true;
        this.shown = false;
      }
      if (lines.length === 0) this.dropRows(lines);
      return;
    }
    if (!this.root) this.build();
    const root = this.root!;
    if (!this.shown) {
      root.hidden = false;
      this.shown = true;
    }
    if (anchor && typeof window !== "undefined") {
      const top = Math.round(anchor.y + anchor.h + 6);
      const right = Math.round(Math.max(8, window.innerWidth - (anchor.x + anchor.w)));
      if (top !== this.top) root.style.top = `${(this.top = top)}px`;
      if (right !== this.right) root.style.right = `${(this.right = right)}px`;
    }
    this.dropRows(lines);
    let prev: HTMLElement | null = null;
    for (const l of lines) {
      let row = this.rows.get(l.id);
      if (!row) {
        row = { el: document.createElement("div"), sig: "" };
        row.el.className = "kill-line";
        this.rows.set(l.id, row);
      }
      const sig = `${l.killer}|${l.victim}|${l.cause}|${l.mine ? 1 : 0}|${l.out ? 1 : 0}|${names.name(l.killer)}|${names.name(l.victim)}`;
      if (sig !== row.sig) {
        row.sig = sig;
        this.fill(row.el, l, names);
      }
      const a = alpha(l).toFixed(2);
      if (row.el.style.opacity !== a) row.el.style.opacity = a;
      // newest first: each row right after the previous one
      const want: ChildNode | null = prev ? prev.nextSibling : root.firstChild;
      if (want !== row.el) root.insertBefore(row.el, want);
      prev = row.el;
    }
  }

  private fill(el: HTMLDivElement, l: KillFeedLine, names: KillFeedNames): void {
    el.dataset.mine = l.mine ? "1" : "0";
    el.textContent = "";
    if (l.killer >= 0) el.appendChild(this.name(l.killer, names));
    const img = document.createElement("img");
    img.src = iconUrl(l.cause);
    img.alt = causeLabel(l.cause);
    img.dataset.env = isWeaponCause(l.cause) ? "0" : "1";
    el.appendChild(img);
    el.appendChild(this.name(l.victim, names));
    if (l.out) {
      const o = document.createElement("span");
      o.className = "kf-out";
      o.textContent = "ELIMINATED";
      el.appendChild(o);
    }
  }

  private name(car: number, names: KillFeedNames): HTMLSpanElement {
    const s = document.createElement("span");
    s.className = "kf-name";
    s.textContent = names.name(car);
    s.style.color = `color-mix(in srgb, ${names.color(car)} 55%, #ffffff)`; // the paint, lifted: dark paints stay readable
    return s;
  }

  private dropRows(lines: readonly KillFeedLine[]): void {
    if (this.rows.size === 0) return;
    for (const [id, row] of this.rows) {
      if (lines.some((l) => l.id === id)) continue;
      row.el.remove();
      this.rows.delete(id);
    }
  }

  private build(): void {
    if (!document.getElementById(STYLE_ID)) {
      const st = document.createElement("style");
      st.id = STYLE_ID;
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    const el = document.createElement("div");
    el.className = "kill-feed";
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
    this.root = el;
  }

  /** The lines as text, newest first ("KILLER [cause] VICTIM"): tests and the debug API. */
  get text(): string[] {
    if (!this.root || !this.shown) return [];
    return [...this.root.children].map((r) =>
      [...r.children].map((c) => (c instanceof HTMLImageElement ? `[${c.alt}]` : c.textContent)).join(" "),
    );
  }

  dispose(): void {
    this.root?.remove();
    this.root = null;
    this.rows.clear();
    this.shown = false;
  }
}
