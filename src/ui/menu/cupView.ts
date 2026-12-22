// Grand Prix screens (DOM): the cup picker and the results points panel. The numbers and labels come from cupModel.ts.
// The picker is a plain screen over the App's cup API; the results panel registers itself in the results side column at order 20.
import { avatarForName, avatarImg } from "../../race/avatars";
import type { CupRun } from "../../race/cup";
import type { CashReceipt } from "../../race/earnings";
import { CAR_CLASS_INFO } from "./menuLogic";
import type { CarClassId } from "../../vehicle/CarClass";
import { h } from "./dom";
import { segmented } from "./widgets";
import { cupCards, continueLabel, cupHintLines, podiumModel, standingsPanelModel } from "./cupModel";
import type { CupCardModel, StandingsPanelModel } from "./cupModel";
import { MAP_HAZARD_LABEL } from "./mapCard";
import { hazardIconSvg } from "./hazardIcons";
import "./cup.css";

function avatar(id: string, px: number): HTMLElement {
  const el = h("span", { class: "sb-dot", "aria-hidden": "true" });
  el.innerHTML = avatarImg(id, px);
  return el;
}

export interface CupPickerInput {
  /** The saved run a reload (or leaving the cup) left, if any. */
  saved: CupRun | null;
  carClass: CarClassId;
  botCount: number;
  difficulty: string;
  /** The first-time scoring hint was shown before (a cup was started once): no hint. */
  hintSeen?: boolean;
  /** Best result per cup id ("Best 41 pts · 1st"), absent when never finished. */
  bestText: (cupId: string) => string | null;
  /** The Upgrades choice of the next cup (On / Stock), null = the upgrades feature is not shown. */
  upgrades: boolean | null;
  onUpgrades: (on: boolean) => void;
  onStart: (cupId: string) => void;
  onContinue: () => void;
  onBack: () => void;
}

function btn(label: string, cls: string, fid: string, onClick: () => void): HTMLButtonElement {
  const b = h("button", { class: `btn ${cls}`.trim(), type: "button", "data-fid": fid }, label);
  b.addEventListener("click", onClick);
  return b;
}

function cardView(card: CupCardModel, input: CupPickerInput): HTMLElement {
  const best = input.bestText(card.id);
  const start = btn("Start cup", "btn--primary", `start-${card.id}`, () => undefined);
  // starting over a saved run loses it: the first press asks, the second starts
  let armed = false;
  start.addEventListener("click", () => {
    if (input.saved && !armed) {
      armed = true;
      start.textContent = "Start new (lose progress?)";
      start.classList.add("btn--danger");
      return;
    }
    input.onStart(card.id);
  });
  return h(
    "section",
    { class: "cup-card", "data-cup": card.id, "aria-label": card.name },
    h(
      "div",
      { class: "cup-card-head" },
      h("h3", { class: "cup-card-name" }, card.name),
      h("span", { class: "cup-card-meta" }, `${card.races.length} races · ${card.minutesText}`),
    ),
    h(
      "ol",
      { class: "cup-races" },
      ...card.races.map((r) =>
        h(
          "li",
          { class: "cup-race", "data-map": r.mapId },
          h("span", { class: "cup-race-name" }, r.name),
          h(
            "span",
            { class: "cup-race-facts" },
            `${r.laps} ${r.laps === 1 ? "lap" : "laps"} · ${r.sizeLabel} · ${r.lapText}`,
          ),
          h(
            "span",
            { class: "cup-race-hazards" },
            ...r.hazards.map((k) => {
              const i = h("span", {
                class: "hazard-icon",
                title: MAP_HAZARD_LABEL[k],
                role: "img",
                "aria-label": MAP_HAZARD_LABEL[k],
              });
              i.innerHTML = hazardIconSvg(k);
              return i;
            }),
          ),
        ),
      ),
    ),
    h("div", { class: "cup-card-foot" }, best ? h("span", { class: "cup-best" }, best) : h("span", {}), start),
  );
}

/** The cup picker: a "Continue cup" strip when a run is saved, then the four cups with Start. */
export function cupPickerScreen(input: CupPickerInput): HTMLElement {
  const saved = input.saved;
  const car = CAR_CLASS_INFO[input.carClass].name;
  return h(
    "main",
    { class: "screen screen--panel screen--cups" },
    h(
      "header",
      { class: "screen-head" },
      btn("‹ Back", "btn--ghost", "back", input.onBack),
      h("h2", { class: "screen-title" }, "Grand Prix"),
    ),
    h(
      "div",
      { class: "cup-body" },
      h(
        "div",
        { class: "cup-top" },
        h(
          "p",
          { class: "cup-intro" },
          `Race four maps back to back against the same ${input.botCount} bots (${input.difficulty}). Points for every finish, plus bonuses for knock-outs, damage and the fastest lap. You race your ${car}: it is locked for the whole cup.`,
        ),
        input.upgrades === null
          ? null
          : h(
              "div",
              { class: "cup-upgrades" },
              h("span", { class: "opt-label" }, "Upgrades"),
              segmented({
                fid: "cup-upgrades",
                label: "Upgrades",
                options: [
                  { value: "on", label: "On" },
                  { value: "stock", label: "Stock" },
                ],
                value: input.upgrades ? "on" : "stock",
                onPick: (x) => input.onUpgrades(x === "on"),
              }),
              h(
                "span",
                { class: "cup-upgrades-note" },
                "Chosen per cup and locked for it. Stock cups keep their own records.",
              ),
            ),
        input.hintSeen
          ? null
          : h(
              "ul",
              { class: "cup-hint", role: "note", "aria-label": "How a cup scores" },
              ...cupHintLines().map((l) => h("li", {}, l)),
            ),
      ),
      saved
        ? h(
            "div",
            { class: "cup-continue", role: "region", "aria-label": "Continue cup" },
            h("span", { class: "cup-continue-text" }, `Cup in progress: ${continueLabel(saved)}`),
            btn("Continue cup", "btn--primary", "continue", input.onContinue),
          )
        : null,
      h("div", { class: "cup-grid" }, ...cupCards().map((c) => cardView(c, input))),
    ),
  );
}

/** The results points panel's element for a model (null model = nothing). */
export interface CupFinish {
  record?: { isBest: boolean; bestPoints: number; previousBestPoints: number | null };
  cash?: CashReceipt;
}

/** The podium block of a finished cup: the top three, the player's line, the record line and the cup's own pay. */
function podiumBlock(run: CupRun, fin: CupFinish): HTMLElement {
  const m = podiumModel(run, fin.record);
  const cash = fin.cash && !fin.cash.refused && fin.cash.total > 0 ? fin.cash : null;
  return h(
    "div",
    { class: "cup-podium", "data-podium": "" },
    h(
      "div",
      { class: "cup-podium-spots" },
      ...m.spots.map((p) =>
        h(
          "div",
          {
            class: `cup-podium-spot cup-podium-spot--${p.place}${p.isPlayer ? " is-you" : ""}`,
            "data-place": String(p.place),
          },
          avatar(p.avatar ?? avatarForName(p.name), p.place === 1 ? 52 : 40),
          h("div", { class: "cup-podium-name" }, p.name),
          h("div", { class: "cup-podium-pts" }, `${p.points} pts`),
          h("div", { class: "cup-podium-step" }, String(p.place)),
        ),
      ),
    ),
    m.playerLine ? h("div", { class: "cup-podium-line" }, m.playerLine) : null,
    m.recordLine ? h("div", { class: "cup-podium-record" }, m.recordLine) : null,
    cash ? h("div", { class: "cup-podium-cash" }, `Cup pay +${cash.total}`) : null,
  );
}

export function standingsPanel(m: StandingsPanelModel | null, run?: CupRun, fin: CupFinish = {}): HTMLElement | null {
  if (!m) return null;
  return h(
    "section",
    { class: "results-panel results-panel--cup", "aria-label": "Grand Prix points", "data-panel": "cup" },
    h("h3", { class: "results-panel-title" }, "Grand Prix"),
    m.done && run ? podiumBlock(run, fin) : null,
    h("div", { class: "cup-panel-sub" }, m.title),
    h(
      "table",
      { class: "cup-table" },
      h(
        "tbody",
        {},
        ...m.rows.map((r) =>
          h(
            "tr",
            { class: r.isPlayer ? "cup-row stand-you" : "cup-row", "data-name": r.name },
            h("td", { class: "num" }, String(r.place)),
            h("td", { class: `cup-move${r.change > 0 ? " up" : r.change < 0 ? " down" : ""}` }, r.changeText),
            h(
              "td",
              {},
              h("span", { class: "sb-driver" }, avatar(r.avatar ?? avatarForName(r.name), 20), h("span", {}, r.name)),
              r.parts ? h("div", { class: "cup-parts" }, `+${r.raceTotal} (${r.parts})`) : null,
            ),
            h("td", { class: "num cup-points" }, String(r.points)),
          ),
        ),
      ),
    ),
    m.nextText ? h("div", { class: "cup-next" }, m.nextText) : h("div", { class: "cup-next" }, "Cup complete"),
  );
}

export function cupPanelFor(run: CupRun, before: CupRun, fin: CupFinish = {}): HTMLElement | null {
  return standingsPanel(standingsPanelModel(run, before), run, fin);
}
