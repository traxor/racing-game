// Results "Cash" panel and the balance chip (v37 WP6b). The view model is pure (`cashPanelModel`, unit-tested); the panel
// registers itself in the results side column at order 30 (resultsPanels.ts).
import type { RaceResult } from "../../app/AppState";
import type { CashReceipt } from "../../race/earnings";
import { h } from "./dom";
import { registerResultsPanel } from "./resultsPanels";
import type { ResultsPanelContext } from "./resultsPanels";

export interface CashPanelModel {
  lines: { id: string; label: string; text: string }[];
  total: number;
  totalText: string;
  balanceText: string;
  /** Nothing was earned (every line zero): the panel says so. */
  empty: boolean;
}

/** "12 340": thin-space free, locale free (the sim and the browser must agree). */
export const formatCash = (n: number): string =>
  String(Math.max(0, Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** The panel's rows from a receipt; null when the result was not paid (no receipt, or refused). */
export function cashPanelModel(receipt: CashReceipt | undefined): CashPanelModel | null {
  if (!receipt || receipt.refused) return null;
  return {
    lines: receipt.lines.map((l) => ({ id: l.id, label: l.label, text: `+${formatCash(l.amount)}` })),
    total: receipt.total,
    totalText: `+${formatCash(receipt.total)}`,
    balanceText: formatCash(receipt.balance),
    empty: receipt.total <= 0,
  };
}

const COUNT_UP_MS = 900;

/** Counts `el`'s text from 0 up to the total (not with reduced motion; stops when the element leaves the page). */
function countUp(el: HTMLElement, total: number): void {
  if (total <= 0 || typeof requestAnimationFrame === "undefined") return;
  if (typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const t0 = performance.now();
  const step = (now: number): void => {
    const f = Math.min(1, (now - t0) / COUNT_UP_MS);
    el.textContent = `+${formatCash(total * (1 - Math.pow(1 - f, 3)))}`;
    if (f < 1 && el.isConnected) requestAnimationFrame(step);
    else el.textContent = `+${formatCash(total)}`;
  };
  el.textContent = "+0";
  requestAnimationFrame(step);
}

function upgradesButton(open: () => void): HTMLElement {
  const b = h("button", { class: "btn cash-upgrades", type: "button", "data-fid": "cash-upgrades" }, "Upgrades");
  b.addEventListener("click", open);
  return b;
}

export function cashPanel(result: RaceResult, ctx?: ResultsPanelContext): HTMLElement | null {
  const m = cashPanelModel(result.earnings);
  if (!m) return null;
  const total = h("span", { class: "cash-total-value" }, m.totalText);
  const el = h(
    "section",
    { class: "results-panel results-panel--cash", "aria-label": "Cash earned", "data-panel": "cash" },
    h("h3", { class: "results-panel-title" }, "Cash"),
    m.empty
      ? h("p", { class: "cash-none" }, "Nothing earned this race")
      : h(
          "ul",
          { class: "cash-lines" },
          ...m.lines.map((l) =>
            h(
              "li",
              { class: "cash-line", "data-line": l.id },
              h("span", {}, l.label),
              h("span", { class: "num" }, l.text),
            ),
          ),
        ),
    h("div", { class: "cash-total" }, h("span", {}, "Earned"), total),
    h("div", { class: "cash-balance" }, h("span", {}, "Balance"), h("span", { class: "num" }, m.balanceText)),
    ctx?.openUpgrades ? upgradesButton(ctx.openUpgrades) : null,
  );
  // the count-up starts once the panel is on the page
  queueMicrotask(() => countUp(total, m.total));
  return el;
}

registerResultsPanel({ id: "cash", order: 30, render: (result, ctx) => cashPanel(result, ctx) });

/** The wallet as a small coin chip (main menu, garage). */
export function balanceChip(cash: number): HTMLElement {
  return h(
    "span",
    { class: "cash-chip", title: "Your cash", "aria-label": `Cash ${formatCash(cash)}`, "data-testid": "cash-chip" },
    h("span", { class: "cash-coin", "aria-hidden": "true" }),
    h("span", { class: "cash-chip-value" }, formatCash(cash)),
  );
}
