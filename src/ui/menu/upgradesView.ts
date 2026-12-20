// Upgrades tab of the garage (v37 WP6c, docs/PLAN-v37-wp6-upgrades.md): four parts as rows with stage pips, the change the next
// stage brings, its cost and a Buy button, over the wallet. The view model is pure (`upgradesModel`, unit-tested); `upgradesPanel`
// is the DOM. Buying is instant and saved (`Progress.buyStage` through `App.buyStage`).
import { TUNING } from "../../config/tuning";
import type { CarClassId } from "../../vehicle/CarClass";
import { MAX_TUNE_STAGE, STOCK_TUNE, TUNE_PARTS, tuneMultipliers } from "../../vehicle/carTune";
import type { CarTune, TunePart, TuneStage } from "../../vehicle/carTune";
import { nextStageCost, stageTotal, tuneOf } from "../../app/Progress";
import type { Progress } from "../../app/Progress";
import { h } from "./dom";
import { formatCash } from "./cashPanel";

export const PART_LABELS: Record<TunePart, string> = {
  tyres: "Tyres",
  engine: "Engine",
  nitro: "Nitro",
  suspension: "Suspension",
};

/** "+1.4%" from a multiplier (one decimal at most, no trailing zero). */
const pct = (m: number): string => `+${String(Math.round((m - 1) * 1000) / 10)}%`;

/** What `part` at `stage` gives over stock, in words ("Grip +2%"). Stage 0 is "Stock". */
export function partEffect(part: TunePart, stage: number): string {
  if (stage <= 0) return "Stock";
  const t: CarTune = { ...STOCK_TUNE, [part]: Math.min(MAX_TUNE_STAGE, stage) as TuneStage };
  const m = tuneMultipliers(t);
  switch (part) {
    case "tyres":
      return `Grip ${pct(m.grip)}`;
    case "engine":
      return `Power ${pct(m.engine)} · top speed ${pct(m.topSpeed)}`;
    case "nitro":
      return `Boost fuel ${pct(m.boostFuel)} · boost force ${pct(m.boostForce)}`;
    case "suspension":
      return `Off-road grip ${pct(m.offRoadGrip)} · softer landings (+${m.landingGrace} m/s)`;
  }
}

export interface UpgradeRow {
  part: TunePart;
  label: string;
  stage: number;
  /** One flag per stage: true = bought. */
  pips: boolean[];
  maxed: boolean;
  /** Cost of the next stage (null when maxed). */
  cost: number | null;
  affordable: boolean;
  /** Cash still missing for the next stage (0 when affordable or maxed). */
  missing: number;
  /** What the part gives now / what the next stage gives. */
  now: string;
  next: string | null;
  /** Button text: "Buy 1 200", "Need 300 more", "Maxed". */
  action: string;
}

export interface UpgradesModel {
  classId: CarClassId;
  balance: number;
  rows: UpgradeRow[];
  /** Stages bought on this class / the most there are. */
  total: number;
  totalMax: number;
}

export function upgradesModel(p: Progress, classId: CarClassId): UpgradesModel {
  const tune = tuneOf(p, classId);
  const rows = TUNE_PARTS.map((part): UpgradeRow => {
    const stage = tune[part];
    const cost = nextStageCost(p, classId, part);
    const maxed = cost === null;
    const missing = cost === null ? 0 : Math.max(0, cost - p.cash);
    return {
      part,
      label: PART_LABELS[part],
      stage,
      pips: Array.from({ length: MAX_TUNE_STAGE }, (_, i) => i < stage),
      maxed,
      cost,
      affordable: !maxed && missing === 0,
      missing,
      now: partEffect(part, stage),
      next: maxed ? null : partEffect(part, stage + 1),
      action: maxed ? "Maxed" : missing > 0 ? `Need ${formatCash(missing)} more` : `Buy ${formatCash(cost)}`,
    };
  });
  return {
    classId,
    balance: p.cash,
    rows,
    total: stageTotal(p, classId),
    totalMax: MAX_TUNE_STAGE * TUNE_PARTS.length,
  };
}

export interface UpgradesOpts {
  progress: Progress;
  /** Buy the next stage of a part (the caller saves it and re-renders). */
  onBuy(part: TunePart): void;
  /** A line under the list: the last buy or why it failed. */
  note?: string | null;
}

/** Cost of one stage as shown in the intro line ("1 200 / 2 600 / 4 400"). */
const costLine = (): string => TUNING.cash.stageCost.map((c) => formatCash(c)).join(" / ");

export function upgradesPanel(classId: CarClassId, o: UpgradesOpts): HTMLElement {
  const m = upgradesModel(o.progress, classId);
  const rows = m.rows.map((r) => {
    const btn = h(
      "button",
      {
        class: `btn upgrade-buy${r.affordable ? " btn--primary" : ""}`,
        type: "button",
        "aria-disabled": String(r.maxed || !r.affordable),
        "data-fid": `upgrade:${r.part}`,
      },
      r.action,
    );
    if (r.maxed) btn.setAttribute("disabled", "");
    btn.addEventListener("click", () => o.onBuy(r.part));
    return h(
      "li",
      { class: `upgrade-row${r.maxed ? " upgrade-row--maxed" : ""}`, "data-part": r.part },
      h(
        "div",
        { class: "upgrade-head" },
        h("span", { class: "upgrade-name" }, r.label),
        h(
          "span",
          { class: "upgrade-pips", role: "img", "aria-label": `Stage ${r.stage} of ${MAX_TUNE_STAGE}` },
          ...r.pips.map((on) => h("span", { class: `upgrade-pip${on ? " upgrade-pip--on" : ""}` })),
        ),
      ),
      h("div", { class: "upgrade-effect" }, r.maxed ? r.now : `Next: ${r.next}`),
      btn,
    );
  });
  return h(
    "div",
    { class: "garage-upgrades" },
    h(
      "div",
      { class: "upgrade-wallet" },
      h("span", {}, "Balance"),
      h("span", { class: "num", "data-wallet": "" }, formatCash(m.balance)),
    ),
    h("p", { class: "hint" }, `Each stage costs ${costLine()}. Stages you buy stay on this class.`),
    h("ul", { class: "upgrade-list" }, ...rows),
    o.note ? h("p", { class: "upgrade-note", role: "status" }, o.note) : null,
  );
}
