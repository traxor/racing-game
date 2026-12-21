// The results screen's side column (docs/PLAN-top5-roadmap.md 3.2): an ordered list of small panels beside the standings.
//
// HOW TO ADD A PANEL (Grand Prix points, ...):
//   1. In your own file, `registerResultsPanel({ id: "reel", order: 10, render: (result, ctx) => element | null })`.
//   2. Add one `import "./yourPanel";` line to `resultsPanelsAll.ts` (the only shared file; it is just imports).
// `order` sorts the column top to bottom: Grand Prix cup points 20, Cash 30. `render` returns the panel's root
// element (give it class `results-panel` for the common frame) or null for "nothing to show for this result"; it runs on every
// render of the results screen, so keep it cheap and put timers / animations inside the element it returns. The screen shows
// no column at all when every panel returns null. Panels are plain DOM (no framework); never throw from `render`.
import type { RaceResult } from "../../app/AppState";
import type { CarClassId } from "../../vehicle/CarClass";

export interface ResultsPanelContext {
  /** An online results screen (the lobby return countdown runs). */
  online: boolean;
  /** Opens the garage on the Upgrades tab; absent while the upgrades feature is hidden (the Cash panel then has no button). */
  openUpgrades?: () => void;
}

/**
 * The car the results screen's Upgrades button opens the garage on: the one just raced (a cup locks its run's class).
 * Null = no button: the feature is hidden, or the results are online (upgrades do not apply there, and opening the garage
 * would leave the lobby).
 */
export function resultsUpgradesCar(
  result: Pick<RaceResult, "cup">,
  o: { online: boolean; featureOn: boolean; sessionCar: CarClassId },
): CarClassId | null {
  if (o.online || !o.featureOn) return null;
  return result.cup?.run.carClass ?? o.sessionCar;
}

export interface ResultsPanel {
  /** Unique: registering the same id again replaces the panel. */
  id: string;
  /** Sort key, ascending (top first). */
  order: number;
  render(result: RaceResult, ctx: ResultsPanelContext): HTMLElement | null;
}

const panels = new Map<string, ResultsPanel>();

export function registerResultsPanel(p: ResultsPanel): void {
  panels.set(p.id, p);
}

/** The registered panels, top to bottom (ties by id). */
export function resultsPanels(): ResultsPanel[] {
  return [...panels.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/** The elements of every panel with something to show, in order. A panel that throws is skipped (the screen must open). */
export function renderResultsPanels(result: RaceResult, ctx: ResultsPanelContext): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const p of resultsPanels()) {
    try {
      const el = p.render(result, ctx);
      if (el) out.push(el);
    } catch (e) {
      console.warn(`[results] panel "${p.id}" failed`, e);
    }
  }
  return out;
}
