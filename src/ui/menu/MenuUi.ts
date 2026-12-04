// MenuUi: DOM overlay (menu, settings, pause, results, loading) as a thin view over App. It renders
// App.state and calls App methods; it owns no game state. Keyboard, mouse and gamepad navigation.
import type { App } from "../../app/App";
import type { AppState, MenuScreen, RaceResult, RaceSetup } from "../../app/AppState";
import { MAPS, getMap } from "../../maps";
import type { MapDefinition } from "../../maps/types";
import { buildSettings } from "./settingsView";
import { h } from "./dom";
import { PadNav, bestLapIndex, formatDelta, formatLength, formatTime, moveFocus, ordinal, trackLength } from "./menuLogic";
import type { Dir, PadAction } from "./menuLogic";
import { drawTrackPreview } from "./preview";
import { segmented } from "./widgets";
import "./menu.css";

/** Working title: change it here only. */
export const GAME_TITLE = "VELOCITY STRIKE";
export const BUILD_LABEL = `v0.2 · ${import.meta.env.MODE}`;

const FOCUSABLE = "button:not([disabled]), input[type=range]:not([disabled])";
const ARROWS: Record<string, Dir> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

export class MenuUi {
  private readonly root: HTMLDivElement;
  private readonly padNav = new PadNav();
  private screenKey = "";
  private settingsTab: "graphics" | "audio" | "controls" = "graphics";
  private spLaps: number;
  private visible = false;
  private shownAt = 0;
  private rafId = 0;
  private readonly initialRenderer: string;

  constructor(
    private readonly app: App,
    parent: HTMLElement,
  ) {
    this.root = h("div", { class: "menu-root", id: "menu-root" });
    this.root.hidden = true;
    parent.append(this.root);
    this.initialRenderer = app.settings.renderer;
    const lastMap = getMap(app.selectedMapId);
    this.spLaps = lastMap && lastMap.id === app.settings.lastMapId ? app.settings.lastLaps : (lastMap?.defaultLaps ?? 3);
    document.title = GAME_TITLE.replace(/\b(\w)(\w*)/g, (_m, a: string, b: string) => a + b.toLowerCase());
    window.addEventListener("keydown", this.onKeyDown, true);
    this.root.addEventListener("pointermove", () => this.root.classList.remove("using-nav"));
    app.onStateChange((s) => this.render(s));
    this.render(app.state);
    this.rafId = requestAnimationFrame(this.padLoop);
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKeyDown, true);
    cancelAnimationFrame(this.rafId);
    this.root.remove();
  }

  // ------------------------------------------------------------------ rendering

  private rerender(): void {
    this.render(this.app.state, true);
  }

  private render(state: AppState, keepFocus = false): void {
    const prevKey = this.screenKey;
    const focusId = keepFocus ? (document.activeElement as HTMLElement | null)?.dataset?.fid : undefined;
    let screen: HTMLElement | null;
    switch (state.kind) {
      case "menu":
        screen = this.menuScreen(state.screen);
        break;
      case "loading":
        screen = this.loadingScreen(state.setup);
        break;
      case "paused":
        screen = state.screen === "pause" ? this.pauseScreen() : this.settingsScreen(() => this.app.closePauseSettings(), true);
        break;
      case "results":
        screen = this.resultsScreen(state.result);
        break;
      default:
        screen = null;
    }
    const key = state.kind + ("screen" in state ? `:${state.screen}` : "");
    this.screenKey = key;
    const wasVisible = this.visible;
    this.visible = screen !== null;
    this.root.hidden = !this.visible;
    this.root.className = `menu-root menu-root--${state.kind}${"screen" in state ? ` menu-root--${state.screen}` : ""}${
      this.app.hasMenuBackdrop ? " menu-root--backdrop" : ""
    }${this.root.classList.contains("using-nav") ? " using-nav" : ""}`;
    this.root.replaceChildren(...(screen ? [screen] : []));
    if (!this.visible) {
      this.padNav.reset();
      return;
    }
    if (!wasVisible) {
      this.shownAt = performance.now();
      this.padNav.blockUntilRelease();
    }
    // focus: same screen -> restore the focused control; new screen -> its primary control
    const target =
      (focusId && this.root.querySelector<HTMLElement>(`[data-fid="${CSS.escape(focusId)}"]`)) ||
      (key !== prevKey || !keepFocus ? this.root.querySelector<HTMLElement>("[data-autofocus]") : null) ||
      this.root.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus({ preventScroll: false });
  }

  private menuScreen(screen: MenuScreen): HTMLElement {
    switch (screen) {
      case "singlePlayer":
        return this.singlePlayerScreen();
      case "multiplayer":
        return this.multiplayerScreen();
      case "settings":
        return this.settingsScreen(() => this.app.showMenu("main"), false);
      default:
        return this.mainScreen();
    }
  }

  private wordmark(): HTMLElement {
    const [a, ...rest] = GAME_TITLE.split(" ");
    return h("h1", { class: "wordmark", "aria-label": GAME_TITLE }, h("span", { class: "wordmark-a" }, a ?? ""), h("span", { class: "wordmark-b" }, rest.join(" ")));
  }

  private bigButton(label: string, onClick: () => void, opts: { sub?: string; primary?: boolean; autofocus?: boolean; fid?: string } = {}): HTMLButtonElement {
    const b = h(
      "button",
      { class: `big-btn${opts.primary ? " big-btn--primary" : ""}`, type: "button", "data-fid": opts.fid ?? label, "data-autofocus": opts.autofocus },
      h("span", { class: "big-btn-label" }, label),
      opts.sub ? h("span", { class: "big-btn-sub" }, opts.sub) : null,
    );
    b.addEventListener("click", onClick);
    return b;
  }

  private button(label: string, onClick: () => void, cls = "", fid = label): HTMLButtonElement {
    const b = h("button", { class: `btn ${cls}`.trim(), type: "button", "data-fid": fid }, label);
    b.addEventListener("click", onClick);
    return b;
  }

  private header(title: string, onBack?: () => void): HTMLElement {
    return h(
      "header",
      { class: "screen-head" },
      onBack ? this.button("‹ Back", onBack, "btn--ghost", "back") : null,
      h("h2", { class: "screen-title" }, title),
    );
  }

  private mainScreen(): HTMLElement {
    return h(
      "main",
      { class: "screen screen--main" },
      h("div", { class: "main-left" }, this.wordmark(), h("p", { class: "tagline" }, "Combat racing. Real speed. No mercy.")),
      h(
        "nav",
        { class: "main-nav", "aria-label": "Main menu" },
        this.bigButton("Single Player", () => this.app.showMenu("singlePlayer"), { sub: "Race a map against the clock", primary: true, autofocus: true }),
        this.bigButton("Multiplayer", () => this.app.showMenu("multiplayer"), { sub: "Split-screen and online" }),
        this.bigButton("Settings", () => this.app.showMenu("settings"), { sub: "Graphics, audio, controls" }),
      ),
      h("div", { class: "build-label" }, BUILD_LABEL),
    );
  }

  private multiplayerScreen(): HTMLElement {
    const tile = (title: string, text: string): HTMLElement =>
      h(
        "button",
        { class: "tile", type: "button", disabled: true, "aria-disabled": "true" },
        h("span", { class: "tile-title" }, title),
        h("span", { class: "tile-text" }, text),
        h("span", { class: "badge badge--soon" }, "Coming soon"),
      );
    return h(
      "main",
      { class: "screen screen--panel" },
      this.header("Multiplayer", () => this.app.showMenu("main")),
      h(
        "div",
        { class: "panel" },
        h("div", { class: "tiles" }, tile("Local split-screen", "Two players, one screen."), tile("Online", "Race friends over the internet.")),
        h("p", { class: "hint" }, "Multiplayer is not available yet."),
      ),
    );
  }

  private singlePlayerScreen(): HTMLElement {
    const selected = getMap(this.app.selectedMapId) ?? MAPS[0]!;
    const cards = MAPS.map((m) => this.mapCard(m, m.id === selected.id));
    const lapBox = segmented({
      fid: "laps",
      label: "Laps",
      options: [1, 2, 3, 4, 5].map((n) => ({ value: n, label: String(n) })),
      value: this.spLaps,
      onPick: (n) => {
        this.spLaps = n;
        this.rerender();
      },
    });
    const start = this.bigButton("Start Race", () => this.startSelected(selected), { primary: true, autofocus: true, fid: "start" });
    start.classList.add("start-btn");
    return h(
      "main",
      { class: "screen screen--panel" },
      this.header("Single Player", () => this.app.showMenu("main")),
      h(
        "div",
        { class: "panel panel--scroll" },
        h("div", { class: "section-label" }, "Choose a track"),
        h("div", { class: "cards", role: "radiogroup", "aria-label": "Track" }, ...cards),
        h(
          "div",
          { class: "options" },
          h("div", { class: "opt-row" }, h("span", { class: "opt-label" }, "Laps"), lapBox),
          h(
            "div",
            { class: "opt-row opt-row--disabled" },
            h("span", { class: "opt-label" }, "Opponents"),
            h("span", { class: "opt-value" }, "AI opponents — coming soon", h("span", { class: "badge badge--soon" }, "Soon")),
          ),
        ),
      ),
      h("footer", { class: "screen-foot" }, start),
    );
  }

  private mapCard(map: MapDefinition, selected: boolean): HTMLElement {
    const canvas = h("canvas", { class: "card-thumb", width: "480", height: "270", "aria-hidden": "true" });
    drawTrackPreview(canvas, map);
    const card = h(
      "button",
      { class: `card${selected ? " card--selected" : ""}`, type: "button", role: "radio", "aria-checked": String(selected), "data-fid": `map:${map.id}` },
      canvas,
      h(
        "span",
        { class: "card-body" },
        h("span", { class: "card-top" }, h("span", { class: "card-name" }, map.name), h("span", { class: `badge badge--${map.difficulty}` }, map.difficulty)),
        h("span", { class: "card-blurb" }, map.blurb),
        h("span", { class: "card-meta" }, `≈ ${formatLength(trackLength(map.controlPoints))} per lap`),
      ),
    );
    card.addEventListener("click", () => {
      if (map.id !== this.app.selectedMapId) {
        this.spLaps = map.defaultLaps;
        this.app.selectMap(map.id);
      }
      this.rerender();
    });
    return card;
  }

  private startSelected(map: MapDefinition): void {
    const setup: RaceSetup = { mapId: map.id, laps: this.spLaps, mode: "singlePlayer" };
    this.app.startRace(setup).catch((e) => console.error("[menu] race failed to start", e));
  }

  private settingsScreen(onBack: () => void, inRace: boolean): HTMLElement {
    return h(
      "main",
      { class: "screen screen--panel" },
      this.header("Settings", onBack),
      buildSettings({
        app: this.app,
        tab: this.settingsTab,
        setTab: (t) => {
          this.settingsTab = t;
          this.rerender();
        },
        rerender: () => this.rerender(),
        inRace,
        initialRenderer: this.initialRenderer,
      }),
    );
  }

  private pauseScreen(): HTMLElement {
    return h(
      "main",
      { class: "screen screen--center" },
      h(
        "div",
        { class: "panel panel--narrow", role: "dialog", "aria-modal": "true", "aria-labelledby": "pause-title" },
        h("h2", { class: "dialog-title", id: "pause-title" }, "Paused"),
        h(
          "div",
          { class: "stack" },
          this.bigButton("Resume", () => this.app.resume(), { primary: true, autofocus: true }),
          this.bigButton("Restart", () => void this.app.restart()),
          this.bigButton("Settings", () => this.app.openPauseSettings()),
          this.bigButton("Quit to Menu", () => this.app.quitToMenu()),
        ),
      ),
    );
  }

  private resultsScreen(result: RaceResult): HTMLElement {
    const best = bestLapIndex(result.lapTimes);
    const rec = result.record;
    const lapRows = result.lapTimes.map((t, i) =>
      h(
        "tr",
        { class: i === best ? "lap-best" : "" },
        h("td", {}, `Lap ${i + 1}`),
        h("td", { class: "num" }, formatTime(t)),
        h("td", { class: "tag" }, i === best ? h("span", { class: "badge badge--best" }, "Best lap") : ""),
      ),
    );
    const standRows = result.standings.map((s) =>
      h(
        "tr",
        { class: [s.isPlayer ? "stand-you" : "", s.finished ? "" : "stand-dnf"].join(" ").trim() },
        h("td", { class: "num" }, String(s.position)),
        h("td", {}, s.name),
        h("td", { class: "num" }, s.totalTime === null ? "-" : formatTime(s.totalTime)),
        h("td", { class: "num" }, s.bestLap === null ? "-" : formatTime(s.bestLap)),
        h("td", { class: "num" }, s.gap),
      ),
    );
    const badges: (HTMLElement | string)[] = [];
    if (rec?.isNewRecord) badges.push(h("span", { class: "badge badge--record" }, "New record"));
    else if (rec && rec.previousBest !== null)
      badges.push(h("span", { class: "result-delta" }, `${formatDelta(result.totalTime - rec.previousBest)} vs best`));
    if (rec?.isNewBestLap) badges.push(h("span", { class: "badge badge--record" }, "Best lap record"));
    const map = getMap(result.mapId);
    return h(
      "main",
      { class: "screen screen--center" },
      h(
        "div",
        { class: "panel panel--results", role: "dialog", "aria-modal": "true", "aria-labelledby": "results-title" },
        h("h2", { class: "dialog-title", id: "results-title" }, "Race complete"),
        h(
          "div",
          { class: "result-hero" },
          h("div", { class: "result-pos" }, ordinal(result.position)),
          h(
            "div",
            { class: "result-time" },
            h("span", { class: "result-time-label" }, "Total time"),
            h("span", { class: "result-time-value" }, formatTime(result.totalTime)),
            h("span", { class: "result-meta" }, `${map?.name ?? result.mapId} · ${result.laps} ${result.laps === 1 ? "lap" : "laps"}`),
          ),
          badges.length ? h("div", { class: "result-badges" }, ...badges) : "",
        ),
        h(
          "table",
          { class: "standings" },
          h("thead", {}, h("tr", {}, h("th", {}, "Pos"), h("th", {}, "Driver"), h("th", {}, "Time"), h("th", {}, "Best lap"), h("th", {}, "Gap"))),
          h("tbody", {}, ...standRows),
        ),
        h("div", { class: "section-label" }, "Your laps"),
        h("table", { class: "laps" }, h("tbody", {}, ...lapRows)),
        h(
          "div",
          { class: "row-actions" },
          this.button("Restart", () => void this.app.restart(), "btn--primary", "restart"),
          this.button("Back to Menu", () => this.app.quitToMenu(), "", "menu"),
        ),
      ),
    );
  }

  private loadingScreen(setup: RaceSetup): HTMLElement {
    const map = getMap(setup.mapId);
    return h(
      "main",
      { class: "screen screen--center", role: "status", "aria-live": "polite" },
      h("div", { class: "spinner", "aria-hidden": "true" }),
      h("div", { class: "loading-label" }, "Loading"),
      h("div", { class: "loading-map" }, map?.name ?? setup.mapId),
    );
  }

  // ------------------------------------------------------------------ navigation

  private back(): void {
    const s = this.app.state;
    if (s.kind === "menu" && s.screen !== "main") this.app.showMenu("main");
    else if (s.kind === "paused") {
      if (s.screen === "settings") this.app.closePauseSettings();
      else this.app.resume();
    }
  }

  private focusables(): HTMLElement[] {
    return [...this.root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
  }

  private move(dir: Dir): void {
    const items = this.focusables();
    if (!items.length) return;
    const cur = items.indexOf(document.activeElement as HTMLElement);
    const boxes = items.map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    const next = moveFocus(boxes, cur, dir);
    if (next >= 0) {
      this.root.classList.add("using-nav");
      items[next]!.focus();
    }
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.visible) return; // in a race the game (and App's Esc handler) own the keyboard
    const t = e.target as HTMLElement | null;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) this.back();
      return;
    }
    const dir = ARROWS[e.key];
    if (dir) {
      this.root.classList.add("using-nav");
      // sliders use left/right for their value
      if (t instanceof HTMLInputElement && t.type === "range" && (dir === "left" || dir === "right")) {
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      this.move(dir);
      return;
    }
    if (e.key === "Tab") {
      this.root.classList.add("using-nav");
      // keep Tab inside the overlay
      const items = this.focusables();
      if (items.length) {
        const i = items.indexOf(t as HTMLElement);
        if (i < 0 || (e.shiftKey && i === 0) || (!e.shiftKey && i === items.length - 1)) {
          e.preventDefault();
          items[e.shiftKey ? items.length - 1 : 0]!.focus();
        }
      }
      return;
    }
    // stop the race input from swallowing Space/Enter while a menu is up
    if (e.code === "Space" || e.key === "Enter") e.stopPropagation();
  };

  // ------------------------------------------------------------------ gamepad

  private readonly padLoop = (): void => {
    this.rafId = requestAnimationFrame(this.padLoop);
    if (!this.visible) return;
    const pad = typeof navigator.getGamepads === "function" ? [...navigator.getGamepads()].find((g) => g?.connected) : undefined;
    const snap = pad ? { buttons: pad.buttons.map((b) => b.pressed), axes: [...pad.axes] } : null;
    for (const a of this.padNav.update(snap, performance.now())) this.onPadAction(a);
  };

  private onPadAction(a: PadAction): void {
    this.root.classList.add("using-nav");
    // a race that just finished may still have the drift/throttle buttons held
    if (this.app.state.kind === "results" && performance.now() - this.shownAt < 800) return;
    if (a === "back") return this.back();
    const active = document.activeElement as HTMLElement | null;
    const inside = !!active && this.root.contains(active) && active !== this.root;
    if (a === "confirm") {
      if (inside && active.tagName === "BUTTON") active.click();
      else this.focusables()[0]?.focus();
      return;
    }
    if (inside && active instanceof HTMLInputElement && active.type === "range" && (a === "left" || a === "right")) {
      active.stepUp(a === "right" ? 1 : -1);
      active.dispatchEvent(new Event("input", { bubbles: true }));
      active.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    if (!inside) this.focusables()[0]?.focus();
    else this.move(a);
  }
}
