// The Tab scoreboard: a translucent DOM overlay over the race (docs/PLAN-v15 section 6). DOM, not Babylon GUI: a table is
// simple there and costs nothing while hidden. Nothing exists until the first time it opens; while open, the rows are
// rebuilt at most `TUNING.hud.scoreboard.refreshHz` times a second and diffed by racer key (nodes are reused, only changed
// text is written); closed, it does nothing. The look shares the results table's classes (`.standings`, `.stand-you`).
import { TUNING } from "../../config/tuning";
import { avatarImg } from "../../race/avatars";
import type { ScoreboardRow } from "./scoreboardModel";
import { drawOverview } from "./overviewModel";
import type { OverviewFrame } from "./overviewModel";

interface RowView {
  tr: HTMLTableRowElement;
  pos: HTMLTableCellElement;
  dot: HTMLSpanElement;
  name: HTMLSpanElement;
  lap: HTMLTableCellElement;
  best: HTMLTableCellElement;
  dmg: HTMLTableCellElement;
  ko: HTMLTableCellElement;
  ping: HTMLTableCellElement;
  bars: HTMLSpanElement[];
  pingText: HTMLSpanElement;
  /** The avatar id drawn in `dot`. */
  av: string;
  /** What the row shows now (one string compare decides whether the DOM is touched). */
  sig: string;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export class Scoreboard {
  private root: HTMLDivElement | null = null;
  private table: HTMLTableElement | null = null;
  private body: HTMLTableSectionElement | null = null;
  private readonly rows = new Map<string, RowView>();
  private open = false;
  private lastBuild = Number.NEGATIVE_INFINITY;
  private order = "";

  /** `rows` returns the board's current rows (null: no race to show). */
  /** Grand maps: the full-map overview canvas under the table (built on first use). */
  private overview: HTMLCanvasElement | null = null;

  /** `rows` returns the board's current rows (null: no race to show); `overview` the grand-map frame (null / omitted: none). */
  constructor(
    private readonly rows_: () => ScoreboardRow[] | null,
    private readonly overview_?: () => OverviewFrame | null,
  ) {}

  get isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean, nowMs = performance.now()): void {
    if (open === this.open) return;
    this.open = open;
    if (open) {
      this.ensure();
      this.root!.hidden = false;
      this.lastBuild = Number.NEGATIVE_INFINITY;
      this.update(nowMs);
    } else if (this.root) this.root.hidden = true;
  }

  toggle(): void {
    this.setOpen(!this.open);
  }

  /** Call every frame: rebuilds the rows when the board is open and the refresh interval has passed. */
  update(nowMs: number): void {
    if (!this.open) return;
    if (nowMs - this.lastBuild < 1000 / TUNING.hud.scoreboard.refreshHz) return;
    this.lastBuild = nowMs;
    const rows = this.rows_();
    if (!rows) return;
    this.render(rows);
    this.renderOverview();
  }

  private renderOverview(): void {
    const frame = this.overview_?.() ?? null;
    // `display`, not the `hidden` attribute: the canvas's inline `display: block` would override `hidden`, and the board (App
    // scoped, kept across races) then still showed the last grand map's overview on a map without one
    if (!frame || !this.root) {
      if (this.overview) this.overview.style.display = "none";
      return;
    }
    if (!this.overview) {
      const size = TUNING.hud.scoreboard.overviewPx;
      const cv = el("canvas", "scoreboard-overview");
      cv.width = size;
      cv.height = size;
      cv.style.width = "100%";
      cv.style.maxWidth = `${size}px`;
      cv.style.display = "block";
      cv.style.margin = "12px auto 0";
      this.root.querySelector(".scoreboard-panel")?.appendChild(cv);
      this.overview = cv;
    }
    this.overview.style.display = "block";
    const c = this.overview.getContext("2d");
    if (c) drawOverview(c, this.overview.width, frame);
  }

  dispose(): void {
    this.root?.remove();
    this.root = null;
    this.table = null;
    this.body = null;
    this.overview = null;
    this.rows.clear();
    this.open = false;
  }

  // ------------------------------------------------------------------ DOM

  private ensure(): void {
    if (this.root || typeof document === "undefined") return;
    const root = el("div", "scoreboard");
    root.id = "scoreboard";
    root.hidden = true;
    root.setAttribute("aria-hidden", "true");
    const panel = el("div", "scoreboard-panel");
    const table = el("table", "standings scoreboard-table");
    const head = el("thead");
    const tr = el("tr");
    for (const [text, cls] of [
      ["Pos", ""],
      ["Driver", ""],
      ["Lap", ""],
      ["Best lap", "col-best"],
      ["DMG", "col-dmg"],
      ["KO", "col-ko"],
      ["Ping", "col-ping"],
    ] as const)
      tr.appendChild(el("th", cls, text));
    head.appendChild(tr);
    const body = el("tbody");
    table.append(head, body);
    panel.appendChild(table);
    root.appendChild(panel);
    document.body.appendChild(root);
    this.root = root;
    this.table = table;
    this.body = body;
  }

  /** v40: the Lap / Best lap heads read Lives / Deaths in an arena (a KO race: Deaths, no second column). */
  private setArenaHeads(mode: "lastStanding" | "koRace" | null): void {
    const ths = this.table?.querySelectorAll("th");
    if (!ths || ths.length < 4) return;
    ths[2]!.textContent = mode === null ? "Lap" : mode === "lastStanding" ? "Lives" : "Deaths";
    ths[3]!.textContent = mode === "lastStanding" ? "Deaths" : "Best lap";
    this.table?.classList.toggle("sb-arena-ko", mode === "koRace");
    this.table?.classList.toggle("sb-arena-ls", mode === "lastStanding");
  }

  private makeRow(): RowView {
    const tr = el("tr");
    const pos = el("td", "num");
    const driver = el("td");
    const inner = el("div", "sb-driver");
    const dot = el("span", "sb-dot");
    const name = el("span", "sb-name");
    inner.append(dot, name);
    driver.appendChild(inner);
    const lap = el("td", "num col-lap");
    const best = el("td", "num col-best");
    const dmg = el("td", "num col-dmg");
    const ko = el("td", "num col-ko");
    const ping = el("td", "num col-ping");
    const wrap = el("span", "sb-ping");
    const bars: HTMLSpanElement[] = [];
    const barBox = el("span", "sb-bars");
    for (let i = 0; i < 4; i++) {
      const b = el("i");
      bars.push(b);
      barBox.appendChild(b);
    }
    const pingText = el("span", "sb-ms");
    wrap.append(barBox, pingText);
    ping.appendChild(wrap);
    tr.append(pos, driver, lap, best, dmg, ko, ping);
    return { tr, pos, dot, name, lap, best, dmg, ko, ping, bars, pingText, av: "", sig: "" };
  }

  private render(list: readonly ScoreboardRow[]): void {
    const body = this.body;
    if (!body || !this.table) return;
    const online = list.some((r) => r.ping !== null);
    this.table.classList.toggle("sb-no-ping", !online);
    this.setArenaHeads(list[0]?.arenaMode ?? null);
    const seen = new Set<string>();
    for (const r of list) {
      seen.add(r.key);
      let v = this.rows.get(r.key);
      if (!v) {
        v = this.makeRow();
        this.rows.set(r.key, v);
      }
      const sig = [
        r.pos,
        r.name,
        r.color,
        r.avatar,
        r.lap,
        r.best,
        r.arenaMode ?? "",
        r.dealt,
        r.ko,
        r.you ? 1 : 0,
        r.view ? 1 : 0,
        r.wrecked ? 1 : 0,
        r.finished ? 1 : 0,
        r.ping ? `${r.ping.tier}|${r.ping.label}` : "-",
      ].join("\u0001");
      if (sig === v.sig) continue;
      v.sig = sig;
      v.tr.className = [
        r.you ? "stand-you" : "",
        r.view ? "stand-view" : "",
        r.wrecked ? "sb-wrecked" : "",
        r.finished ? "sb-finished" : "",
      ]
        .filter(Boolean)
        .join(" ");
      v.pos.textContent = String(r.pos);
      v.dot.style.borderColor = r.color;
      if (v.av !== r.avatar) {
        v.av = r.avatar;
        v.dot.innerHTML = avatarImg(r.avatar, 24);
      }
      v.name.textContent = r.name;
      v.lap.textContent = r.lap;
      v.best.textContent = r.best;
      v.dmg.textContent = String(r.dealt);
      v.ko.textContent = String(r.ko);
      const p = r.ping;
      if (p) {
        v.ping.className = `num col-ping sb-tier-${p.tier}`;
        for (let i = 0; i < 4; i++) v.bars[i]!.className = i < p.bars ? "on" : "";
        v.pingText.textContent = p.label;
      } else {
        v.ping.className = "num col-ping";
        v.pingText.textContent = "";
      }
    }
    for (const [key, v] of this.rows) {
      if (seen.has(key)) continue;
      v.tr.remove();
      this.rows.delete(key);
    }
    const order = list.map((r) => r.key).join(",");
    if (order !== this.order || body.childElementCount !== list.length) {
      this.order = order;
      for (const r of list) body.appendChild(this.rows.get(r.key)!.tr);
    }
  }
}
