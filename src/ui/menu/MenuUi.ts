// MenuUi: DOM overlay (menu, settings, pause, results, loading) as a thin view over App. It renders
// App.state and calls App methods; it owns no game state. Keyboard, mouse and gamepad navigation.
import { pingTier } from "../hud/scoreboardModel";
import type { App } from "../../app/App";
import type { AppState, MenuScreen, RaceResult, RaceSetup } from "../../app/AppState";
import { BOT_DIFFICULTIES } from "../../ai/types";
import { MAX_BOTS } from "../../race/botField";
import type { BotDifficulty } from "../../ai/types";
import { browserDefaultServerUrl, pickServerUrl } from "../../net/defaultServerUrl";
import { MAX_PLAYERS, MIN_PLAYERS_TO_START } from "../../net/protocol";
import { SLOW_CONNECT_HINT_MS } from "../../net/NetClient";
import type { LobbyInfo } from "../../net/protocol";
import { DEFAULT_MAP_ID, getMap, isDevMap, menuMaps } from "../../maps";
import { BUILD_INFO, formatBuildLabel } from "../../buildInfo";
import type { MapDefinition } from "../../maps/types";
import { isOnlineSetup } from "../../app/appStateMachine";
import type { ScenarioDef } from "../../sandbox/scenario";
import { buildSettings } from "./settingsView";
import { ITEM_NAMES } from "../../weapons/itemNames";
import type { ItemId } from "../../types";
import { h } from "./dom";
import {
  CAR_CLASS_INFO,
  PadNav,
  bestLapIndex,
  formatDelta,
  formatLength,
  formatTime,
  moveFocus,
  ordinal,
  trackLength,
} from "./menuLogic";
import type { Dir, PadAction } from "./menuLogic";
import { chapterMarks, newItemNames, newItemsDue } from "./menuLogic";
import { CHAPTER_TITLES, TUTORIAL_VERSION, tutorialStepsFor } from "../../tutorial/script";
import type { TutorialRun } from "../../tutorial/script";
import { TUTORIAL_MAP_ID } from "../../maps";
import { drawTrackPreview } from "./preview";
import { hintAt, hintsFor } from "./loadHints";
import { buildGarage, garagePicker, garageStage, garageStats, linearToCss } from "./garageView";
import type { CarClassId } from "../../vehicle/CarClass";
import { sameColor } from "../../vehicle/paintSwatches";
import { segmented, stepper } from "./widgets";
import "./menu.css";

/** Working title: change it here only. */
export const GAME_TITLE = "VELOCITY STRIKE";

const FOCUSABLE = "button:not([disabled]), input[type=range]:not([disabled]), input[type=text]:not([disabled])";
const ONLINE_STORAGE_KEY = "racing-game.online";
const MAX_NAME = 16;
/** Lobby: how long a car pick shows before the lobby echoes it; after that the server's value wins (a refused pick). */
const LOBBY_CAR_ECHO_MS = 3000;

interface OnlinePrefs {
  name: string;
  url: string;
}

function loadOnlinePrefs(): OnlinePrefs {
  const fallback = browserDefaultServerUrl();
  let saved: string | undefined;
  const prefs: OnlinePrefs = {
    name: `Driver${100 + Math.floor(Math.random() * 900)}`,
    url: fallback,
  };
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(ONLINE_STORAGE_KEY) ?? "null");
    if (raw && typeof raw === "object") {
      const r = raw as Partial<OnlinePrefs>;
      if (typeof r.name === "string" && r.name.trim()) prefs.name = r.name.slice(0, MAX_NAME);
      if (typeof r.url === "string" && r.url.trim()) saved = r.url;
    }
  } catch {
    /* storage unavailable or corrupt */
  }
  prefs.url = pickServerUrl(saved, fallback, typeof location !== "undefined" ? location.hostname : "");
  return prefs;
}

function saveOnlinePrefs(p: OnlinePrefs): void {
  try {
    localStorage.setItem(ONLINE_STORAGE_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}
const ARROWS: Record<string, Dir> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

const PING_CLASS: Record<string, string> = { 4: "good", 3: "ok", 2: "poor", 1: "bad" };

export class MenuUi {
  private readonly root: HTMLDivElement;
  private readonly padNav = new PadNav();
  private screenKey = "";
  private settingsTab: "graphics" | "audio" | "controls" = "graphics";
  private spLaps: number;
  /** Host's bot difficulty choice while the lobby has no bots to read it from. */
  private lobbyBotDifficulty: BotDifficulty = "medium";
  /** Host: the bot count last asked for, until the lobby echoes it (clicks can outrun the server's reply). */
  private lobbyBotTarget: number | null = null;
  /** Lobby sounds: the player count and readiness of the last render (-1 outside a lobby). */
  private lobbyCount = -1;
  private lobbyEnough = false;
  /** Lobby: the car last picked here, shown until the lobby echoes it (or a few seconds pass: the server refused). */
  private lobbyCarPending: { classId: CarClassId; color: [number, number, number]; at: number } | null = null;
  /** Lobby: the car the showroom turntable shows (set by lobbyScreen; null while a race runs). */
  private lobbyShowroom: { classId: CarClassId; color: readonly [number, number, number] } | null = null;
  /** Sandbox code (debug only) is loaded on demand so it stays out of the player's main chunk. */
  private sbMods: {
    newScenario: typeof import("../../app/SandboxController").newScenario;
    scenarioLibrary: typeof import("../../sandbox/library").scenarioLibrary;
  } | null = null;
  private sbLoading = false;
  private readonly online = loadOnlinePrefs();
  private connecting = false;
  /** The pending connect has taken longer than SLOW_CONNECT_HINT_MS (a stopped server is waking up). */
  private connectSlow = false;
  private connectSlowTimer: ReturnType<typeof setTimeout> | null = null;
  private connectError = "";
  private visible = false;
  private shownAt = 0;
  private rafId = 0;
  /** The loading screen's live elements (updated directly from App.onLoadProgress, never through a re-render). */
  private loadRefs: { fill: HTMLElement; bar: HTMLElement; label: HTMLElement; hint: HTMLElement } | null = null;
  private hintTimer: ReturnType<typeof setInterval> | null = null;
  private hintIndex = 0;
  private readonly initialRenderer: string;
  private readonly initialTouchMode: string;
  private sbMap: string;
  private sbUrl = "";
  /** The main menu's Credits panel is open (a view-local panel over the main screen, not an App state). */
  private creditsOpen = false;
  /** Lobby: the player the host pressed "Make host" on, waiting for Yes / Cancel in that row (null: none). */
  private hostConfirmId: number | null = null;

  constructor(
    private readonly app: App,
    parent: HTMLElement,
  ) {
    this.root = h("div", { class: "menu-root", id: "menu-root" });
    this.root.hidden = true;
    parent.append(this.root);
    this.initialRenderer = app.settings.renderer;
    this.initialTouchMode = app.settings.touch.mode;
    this.sbMap = app.selectedMapId;
    this.sbUrl = browserDefaultServerUrl();
    const lastMap = getMap(app.selectedMapId);
    this.spLaps =
      lastMap && lastMap.id === app.settings.lastMapId ? app.settings.lastLaps : (lastMap?.defaultLaps ?? 3);
    document.title = GAME_TITLE.replace(/\b(\w)(\w*)/g, (_m, a: string, b: string) => a + b.toLowerCase());
    window.addEventListener("keydown", this.onKeyDown, true);
    this.root.addEventListener("focusin", this.onFocusIn);
    window.addEventListener("resize", this.onResize);
    this.root.addEventListener("pointermove", () => this.root.classList.remove("using-nav"));
    this.wireSounds();
    app.onStateChange((s) => {
      this.creditsOpen = false; // a state change (a disconnect notice, a race booting) replaces the credits panel
      if (s.kind !== "lobby") this.hostConfirmId = null;
      this.render(s, s.kind === "lobby" && this.screenKey === "lobby");
    });
    app.onLoadProgress((p) => this.showLoadProgress(p.label, p.fraction));
    this.render(app.state);
    this.rafId = requestAnimationFrame(this.padLoop);
  }

  /** Menu sounds: one delegated set of listeners on the root (hover, click, slider ticks); the garage and lobby call `sound` directly. */
  private wireSounds(): void {
    const audio = this.app.audio;
    if (!audio) return;
    let lastHover = 0;
    let lastTick = 0;
    const target = (e: Event): HTMLElement | null =>
      e.target instanceof Element ? e.target.closest<HTMLElement>("button, input[type=range]") : null;
    this.root.addEventListener("pointerover", (e) => {
      const el = target(e);
      const from = (e as PointerEvent).relatedTarget;
      if (!el || (from instanceof Node && el.contains(from)) || (el as HTMLButtonElement).disabled) return;
      const now = performance.now();
      if (now - lastHover < 45) return;
      lastHover = now;
      audio.ui("uiHover");
    });
    this.root.addEventListener("click", (e) => {
      const el = target(e);
      if (!el || el instanceof HTMLInputElement || (el as HTMLButtonElement).disabled) return;
      const fid = el.dataset.fid ?? "";
      if (fid.includes("car:") || fid.includes("paint:")) return; // the garage plays its own cues
      if (
        fid === "start" ||
        fid.startsWith("tutorial") ||
        fid === "sb-offline" ||
        fid === "sb-online" ||
        fid.startsWith("sb:")
      )
        audio.ui("startRace");
      else if (fid === "back" || fid === "cancel-load") audio.ui("uiBack");
      else audio.ui("uiSelect");
    });
    this.root.addEventListener("input", (e) => {
      if (!(e.target instanceof HTMLInputElement) || e.target.type !== "range") return;
      const now = performance.now();
      if (now - lastTick < 40) return;
      lastTick = now;
      audio.ui("uiTick");
    });
  }

  /** Garage sounds: a class change (with a rev blip of the idling engine) or a paint change. */
  private garageSound(prevClass: string, classId: string): void {
    const audio = this.app.audio;
    if (!audio) return;
    if (prevClass !== classId) {
      audio.ui("garageClass");
      if (this.screenKey === "menu:garage") audio.garage(classId as CarClassId);
    } else audio.ui("garagePaint");
  }

  dispose(): void {
    this.stopLoadingUi();
    window.removeEventListener("keydown", this.onKeyDown, true);
    this.root.removeEventListener("focusin", this.onFocusIn);
    window.removeEventListener("resize", this.onResize);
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
    // a rerender on the same screen keeps the scroll positions (settings list, swipeable map row)
    const scrolls = keepFocus ? this.readScrolls() : null;
    this.stopLoadingUi();
    this.lobbyShowroom = null;
    let screen: HTMLElement | null;
    switch (state.kind) {
      case "menu":
        screen = this.menuScreen(state.screen, state.notice);
        break;
      case "lobby":
        screen = this.lobbyScreen(state.lobby, state.playerId, state.error);
        break;
      case "loading":
        screen = this.loadingScreen(state.setup);
        break;
      case "paused":
        screen =
          state.screen === "pause"
            ? this.pauseScreen()
            : this.settingsScreen(() => this.app.closePauseSettings(), true);
        break;
      case "results":
        screen = this.resultsScreen(state.result, state.setup.mode === "multiplayer");
        break;
      case "tutorialDone":
        screen = this.tutorialDoneScreen(state.completed);
        break;
      default:
        screen = null;
    }
    if (state.kind !== "lobby") {
      this.lobbyCount = -1;
      this.lobbyCarPending = null;
    }
    const key = state.kind + ("screen" in state ? `:${state.screen}` : "");
    this.screenKey = key;
    // garage and lobby: the backdrop shows the chosen car on its turntable (idempotent: a paint change only repaints,
    // a class change rebuilds, the same car again does nothing, so the many lobby re-renders never restart it)
    const bd = this.app.menuBackdrop;
    const showroom = this.lobbyShowroom as MenuUi["lobbyShowroom"]; // set by lobbyScreen above
    if (state.kind === "menu" && state.screen === "garage") {
      bd?.frameCar?.(null);
      bd?.showCar?.(this.app.settings.carClass, this.app.settings.carColor);
      this.app.audio?.garage(this.app.settings.carClass);
    } else if (showroom) {
      bd?.showCar?.(showroom.classId, showroom.color);
      this.app.audio?.garage(null);
    } else {
      bd?.hideCar?.();
      this.app.audio?.garage(null);
    }
    const wasVisible = this.visible;
    this.visible = screen !== null;
    this.root.hidden = !this.visible;
    this.root.className = `menu-root menu-root--${state.kind}${"screen" in state ? ` menu-root--${state.screen}` : ""}${
      this.app.hasMenuBackdrop ? " menu-root--backdrop" : ""
    }${showroom ? " menu-root--showroom" : ""}${this.root.classList.contains("using-nav") ? " using-nav" : ""}`;
    this.root.replaceChildren(...(screen ? [screen] : []));
    if (showroom) this.frameShowroom();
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
    target?.focus({ preventScroll: scrolls !== null });
    if (scrolls && key === prevKey) this.writeScrolls(scrolls);
    else this.centerSelectedCard();
  }

  /** Lobby showroom: tells the backdrop where the stage between the panels is, so the turntable car fits into it. */
  private frameShowroom(): void {
    const stage = this.root.querySelector<HTMLElement>(".garage--lobby .garage-stage");
    const r = stage?.getBoundingClientRect();
    const w = window.innerWidth;
    this.app.menuBackdrop?.frameCar?.(
      r && r.width > 0 && w > 0 ? { centerX: (r.left + r.width / 2) / w, width: r.width / w } : null,
    );
  }

  private readonly onResize = (): void => {
    if (this.lobbyShowroom) this.frameShowroom();
  };

  private static readonly SCROLL_SELECTORS = [".panel--scroll", ".cards", ".garage-side", ".results-tables"];

  private readScrolls(): { sel: string; i: number; top: number; left: number }[] {
    const out: { sel: string; i: number; top: number; left: number }[] = [];
    for (const sel of MenuUi.SCROLL_SELECTORS)
      this.root
        .querySelectorAll<HTMLElement>(sel)
        .forEach((el, i) => out.push({ sel, i, top: el.scrollTop, left: el.scrollLeft }));
    return out;
  }

  private writeScrolls(list: { sel: string; i: number; top: number; left: number }[]): void {
    for (const e of list) {
      const el = this.root.querySelectorAll<HTMLElement>(e.sel)[e.i];
      if (el) {
        el.scrollTop = e.top;
        el.scrollLeft = e.left;
      }
    }
  }

  /** The swipeable map row opens on the selected map. */
  private centerSelectedCard(): void {
    for (const row of this.root.querySelectorAll<HTMLElement>(".cards")) {
      const sel = row.querySelector<HTMLElement>(".card--selected");
      if (sel && row.scrollWidth > row.clientWidth)
        row.scrollLeft = sel.offsetLeft - (row.clientWidth - sel.offsetWidth) / 2;
    }
  }

  /** On touch the on-screen keyboard covers the lower half: bring a focused text field to the middle of the panel. */
  private readonly onFocusIn = (e: FocusEvent): void => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement) || (t.type !== "text" && t.type !== "number")) return;
    if (!this.app.touchMode) return;
    for (const ms of [50, 350])
      setTimeout(() => t.isConnected && t.scrollIntoView({ block: "center", behavior: "smooth" }), ms);
  };

  private menuScreen(screen: MenuScreen, notice?: string): HTMLElement {
    switch (screen) {
      case "singlePlayer":
        return this.singlePlayerScreen();
      case "multiplayer":
        return this.multiplayerScreen();
      case "settings":
        return this.settingsScreen(() => this.app.showMenu("main"), false);
      case "sandbox":
        return this.app.debug ? this.sandboxScreen() : this.mainScreen(notice);
      case "garage":
        return this.garageScreen();
      default:
        return this.creditsOpen ? this.creditsScreen() : this.mainScreen(notice);
    }
  }

  private wordmark(): HTMLElement {
    const [a, ...rest] = GAME_TITLE.split(" ");
    return h(
      "h1",
      { class: "wordmark", "aria-label": GAME_TITLE },
      h("span", { class: "wordmark-a" }, a ?? ""),
      h("span", { class: "wordmark-b" }, rest.join(" ")),
    );
  }

  private bigButton(
    label: string,
    onClick: () => void,
    opts: { sub?: string; primary?: boolean; autofocus?: boolean; fid?: string } = {},
  ): HTMLButtonElement {
    const b = h(
      "button",
      {
        class: `big-btn${opts.primary ? " big-btn--primary" : ""}`,
        type: "button",
        "data-fid": opts.fid ?? label,
        "data-autofocus": opts.autofocus,
      },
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

  private mainScreen(notice?: string): HTMLElement {
    return h(
      "main",
      { class: "screen screen--main" },
      h(
        "div",
        { class: "main-left" },
        this.wordmark(),
        h("p", { class: "tagline" }, "Combat racing. Real speed. No mercy."),
        notice ? h("p", { class: "notice", role: "alert" }, notice) : null,
        this.newItemsCard(),
      ),
      h(
        "nav",
        { class: "main-nav", "aria-label": "Main menu" },
        this.bigButton("Single Player", () => this.app.showMenu("singlePlayer"), {
          sub: "Race the field",
          primary: true,
          autofocus: true,
        }),
        this.tutorialButton(),
        this.bigButton(
          "Multiplayer",
          () => {
            this.connectError = "";
            this.app.showMenu("multiplayer");
          },
          { sub: "Race friends online" },
        ),
        this.bigButton("Settings", () => this.app.showMenu("settings"), { sub: "Graphics, audio, controls" }),
        // the sandbox is a desktop dev tool (debug mode only)
        !this.app.debug || this.app.touchMode
          ? null
          : this.bigButton("Sandbox", () => this.app.showMenu("sandbox"), {
              sub: "Build, watch and save test scenarios",
            }),
      ),
      h(
        "div",
        { class: "build-label" },
        ...formatBuildLabel(BUILD_INFO, { debug: this.app.debug })
          .split(" · ")
          .flatMap((part, i) => [
            i > 0 ? " · " : "",
            part === "DEBUG" ? h("span", { class: "build-label-debug" }, part) : part,
          ]),
      ),
      h(
        "div",
        { class: "credit-label" },
        "Made with ❤️ by traxor using Claude",
        h("span", { "aria-hidden": "true" }, " · "),
        this.creditsLink(),
      ),
    );
  }

  /** The main menu footer's "Credits" link: opens the credits panel (focusable like every menu button). */
  private creditsLink(): HTMLButtonElement {
    const b = h("button", { class: "credits-link", type: "button", "data-fid": "credits" }, "Credits");
    b.addEventListener("click", () => {
      this.creditsOpen = true;
      this.render(this.app.state); // a new view: its Back button takes the focus
    });
    return b;
  }

  private closeCredits(): void {
    this.creditsOpen = false;
    this.render(this.app.state);
    this.root.querySelector<HTMLElement>('[data-fid="credits"]')?.focus();
  }

  /** Attribution the assets need: each menu map's own credit (MapDefinition.credit) and the CC0 asset source. */
  private creditsScreen(): HTMLElement {
    const lines = [
      ...menuMaps(this.app.debug)
        .filter((m) => m.credit)
        .map((m) => `${m.name}: ${m.credit}`),
      "Textures, skies and models: Poly Haven (CC0)",
    ];
    const back = this.button("‹ Back", () => this.closeCredits(), "btn--primary", "back");
    back.dataset.autofocus = "";
    return h(
      "main",
      { class: "screen screen--center" },
      h(
        "div",
        { class: "panel panel--narrow", role: "dialog", "aria-modal": "true", "aria-labelledby": "credits-title" },
        h("h2", { class: "dialog-title", id: "credits-title" }, "Credits"),
        h("ul", { class: "credits-list" }, ...lines.map((line) => h("li", {}, line))),
        h("div", { class: "row-actions" }, back),
      ),
    );
  }

  /** Main menu "Tutorial": hover / focus warms the Training Grounds like the map cards do. */
  /** The one-time card for a player who did the tutorial before its last update: starts it at the front chapter. */
  private newItemsCard(): HTMLElement | null {
    const st = this.app.settings;
    if (!newItemsDue(st.tutorialDone, st.tutorialSeenVersion)) return null;
    return h(
      "div",
      { class: "tut-card tut-card--new", role: "region", "aria-label": "New items" },
      h(
        "div",
        { class: "tut-card-text" },
        h("strong", {}, "New items:"),
        ` ${newItemNames(st.tutorialSeenVersion)} \u2014 try them`,
      ),
      h(
        "div",
        { class: "tut-card-actions" },
        this.button(
          "Try them",
          () => this.startTutorial("newItems", st.tutorialSeenVersion),
          "btn--primary",
          "new-items-try",
        ),
        this.button(
          "Not now",
          () => {
            this.app.updateSettings({ tutorialSeenVersion: TUTORIAL_VERSION });
            this.rerender();
          },
          "btn--ghost",
          "new-items-skip",
        ),
      ),
    );
  }

  private tutorialButton(): HTMLButtonElement {
    const b = this.bigButton("Tutorial", () => this.startTutorial(), {
      sub: "Learn to drive and fight \u00b7 10 min",
      fid: "tutorial",
    });
    const warm = (): void => this.app.prefetchMap(TUTORIAL_MAP_ID);
    b.addEventListener("pointerenter", warm);
    b.addEventListener("focus", warm);
    return b;
  }

  /** Pause / results / tutorial-done "Restart": a failed load already returned to the main menu (loadFailed). */
  private restart(): void {
    this.app.restart().catch((e) => console.error("[menu] restart failed", e));
  }

  private startTutorial(run?: TutorialRun, since?: number): void {
    this.app.startTutorial(run, since).catch((e) => console.error("[menu] tutorial failed to start", e));
  }

  private multiplayerScreen(): HTMLElement {
    return this.connectScreen();
  }

  private startSandbox(def: ScenarioDef): void {
    const url = this.sbUrl.trim() || this.online.url;
    this.app
      .startRace({
        mapId: def.map,
        laps: def.laps ?? 1,
        mode: "sandbox",
        sandbox: { def: structuredClone(def), serverUrl: url },
      })
      .catch((e) => console.error("[menu] sandbox failed to start", e));
  }

  private loadSandboxModules(): void {
    if (this.sbLoading) return;
    this.sbLoading = true;
    Promise.all([import("../../app/SandboxController"), import("../../sandbox/library")])
      .then(([ctl, lib]) => {
        this.sbMods = { newScenario: ctl.newScenario, scenarioLibrary: lib.scenarioLibrary };
      })
      .catch((e) => console.error("[menu] sandbox failed to load", e))
      .finally(() => {
        this.sbLoading = false;
        if (this.app.state.kind === "menu" && this.app.state.screen === "sandbox") this.rerender();
      });
  }

  private sandboxScreen(): HTMLElement {
    const mods = this.sbMods;
    if (!mods) {
      this.loadSandboxModules();
      return h(
        "main",
        { class: "screen screen--panel" },
        this.header("Sandbox", () => this.app.showMenu("main")),
        h("div", { class: "panel" }, h("p", { class: "hint", role: "status" }, "Loading…")),
      );
    }
    const { newScenario, scenarioLibrary } = mods;
    const mapPick = segmented({
      fid: "sb-map",
      label: "Map",
      options: menuMaps(this.app.debug).map((m) => ({ value: m.id, label: m.name })),
      value: this.sbMap,
      onPick: (id) => {
        this.sbMap = id;
        this.rerender();
      },
    });
    const urlInput = h("input", {
      class: "text-input text-input--wide",
      type: "text",
      value: this.sbUrl,
      "aria-label": "Debug server address",
      "data-fid": "sb-server",
      autocomplete: "off",
      spellcheck: "false",
    });
    urlInput.addEventListener("input", () => (this.sbUrl = urlInput.value));
    const lib = scenarioLibrary();
    const rows = lib.map((e) => {
      const d = e.def;
      const play = d ? this.button("Play", () => this.startSandbox(d), "btn--primary", `sb:${e.file}`) : null;
      return h(
        "li",
        { class: `player${d ? "" : " player--bad"}` },
        h("span", { class: "player-name" }, d?.name ?? e.file),
        d ? h("span", { class: "badge badge--you" }, d.mode) : h("span", { class: "badge badge--soon" }, "invalid"),
        d
          ? h("span", { class: "sb-meta" }, `${getMap(d.map)?.name ?? d.map} · ${d.racers.length} racers`)
          : h("span", { class: "sb-meta sb-meta--err" }, e.error ?? "invalid"),
        d?.description ? h("span", { class: "sb-desc" }, d.description) : null,
        play,
      );
    });
    return h(
      "main",
      { class: "screen screen--panel" },
      this.header("Sandbox", () => this.app.showMenu("main")),
      h(
        "div",
        { class: "panel panel--scroll" },
        h("div", { class: "section-label" }, "New scenario"),
        h(
          "div",
          { class: "options" },
          h("div", { class: "opt-row" }, h("span", { class: "opt-label" }, "Map"), mapPick),
          h(
            "div",
            { class: "opt-row" },
            h(
              "span",
              { class: "opt-label" },
              "Debug server",
              h("span", { class: "opt-note" }, "Online only: npm run server -- --debug"),
            ),
            urlInput,
          ),
        ),
        h(
          "div",
          { class: "row-actions row-actions--end" },
          this.button(
            "New offline",
            () => this.startSandbox(newScenario("offline", this.sbMap)),
            "btn--primary",
            "sb-offline",
          ),
          this.button("New online", () => this.startSandbox(newScenario("online", this.sbMap)), "", "sb-online"),
        ),
        h("div", { class: "section-label sb-saved" }, `Saved scenarios (${lib.length})`),
        lib.length
          ? h("ul", { class: "players" }, ...rows)
          : h("p", { class: "hint" }, "None yet. Build one in a sandbox and press Save."),
        h("p", { class: "hint" }, "In a sandbox, F2 toggles the panel."),
      ),
    );
  }

  private connectScreen(): HTMLElement {
    const nameInput = h("input", {
      class: "text-input",
      type: "text",
      maxlength: String(MAX_NAME),
      value: this.online.name,
      "aria-label": "Name",
      "data-fid": "name",
      autocomplete: "off",
      spellcheck: "false",
    });
    const urlInput = h("input", {
      class: "text-input text-input--wide",
      type: "text",
      value: this.online.url,
      "aria-label": "Server address",
      "data-fid": "server",
      autocomplete: "off",
      spellcheck: "false",
    });
    const connect = this.button(
      this.connecting ? "Connecting…" : "Connect",
      () => doConnect(),
      "btn--primary",
      "connect",
    );
    connect.disabled = this.connecting;
    const doConnect = (): void => {
      if (this.connecting) return;
      const name = nameInput.value.trim().slice(0, MAX_NAME);
      const url = urlInput.value.trim();
      this.online.name = name;
      this.online.url = url;
      if (!name) return this.failConnect("Enter a name.");
      if (!/^wss?:\/\/\S+$/i.test(url)) return this.failConnect("The server address must start with ws:// or wss://.");
      saveOnlinePrefs(this.online);
      this.connecting = true;
      this.connectSlow = false;
      this.connectError = "";
      this.connectSlowTimer = setTimeout(() => {
        this.connectSlowTimer = null;
        if (!this.connecting) return;
        this.connectSlow = true;
        this.rerender();
      }, SLOW_CONNECT_HINT_MS);
      this.rerender();
      const settled = (): void => {
        this.connecting = false;
        this.connectSlow = false;
        if (this.connectSlowTimer) clearTimeout(this.connectSlowTimer);
        this.connectSlowTimer = null;
      };
      this.app
        .connectOnline(url, name)
        .then(settled)
        .catch((e: unknown) => {
          settled();
          console.error("[menu] online connect failed", e);
          this.failConnect("Could not connect to the server. Check the address and your connection, then try again.");
        });
    };
    for (const input of [nameInput, urlInput]) {
      input.addEventListener("input", () => {
        this.online.name = nameInput.value;
        this.online.url = urlInput.value;
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") doConnect();
      });
    }
    nameInput.disabled = urlInput.disabled = this.connecting;
    return h(
      "main",
      { class: "screen screen--panel" },
      this.header("Online", () => this.app.showMenu("main")),
      h(
        "div",
        { class: "panel" },
        h(
          "div",
          { class: "options" },
          h("div", { class: "opt-row" }, h("span", { class: "opt-label" }, "Name"), nameInput),
          h(
            "div",
            { class: "opt-row" },
            h(
              "span",
              { class: "opt-label" },
              "Server",
              h("span", { class: "opt-note" }, "Address of a running game server"),
            ),
            urlInput,
          ),
        ),
        this.connectError ? h("p", { class: "notice", role: "alert" }, this.connectError) : null,
        this.connecting && this.connectSlow
          ? h(
              "p",
              { class: "notice notice--info", role: "status" },
              "Waking up the server… this can take up to 30 seconds after a quiet spell.",
            )
          : null,
        h("div", { class: "row-actions row-actions--end" }, connect),
      ),
    );
  }

  private failConnect(message: string): void {
    this.connectError = message;
    this.rerender();
  }

  /**
   * A player row's host hand-over: "Make host", then a confirmation in the same row (the role cannot be taken back, so
   * one stray click must not give it away). Cancel keeps the "Make host" fid, so the focus lands on it (the safe
   * answer) when the row redraws, and returns to "Make host" after it.
   */
  private hostGiveControls(id: number, name: string): HTMLElement[] {
    const fid = `givehost:${id}`;
    const redraw = (confirm: number | null): void => {
      this.hostConfirmId = confirm;
      this.render(this.app.state, true);
    };
    if (this.hostConfirmId !== id)
      return [this.button("Make host", () => redraw(id), "btn--ghost player-host-btn", fid)];
    return [
      h("span", { class: "player-host-ask", role: "alert" }, `Give host to ${name}?`),
      this.button(
        "Yes",
        () => {
          this.app.giveOnlineHost(id);
          redraw(null);
        },
        "btn--primary player-host-btn",
        `givehost-yes:${id}`,
      ),
      this.button("Cancel", () => redraw(null), "btn--ghost player-host-btn", fid),
    ];
  }

  private lobbyScreen(lobby: LobbyInfo, playerId: number, error?: string): HTMLElement {
    // a pending hand-over only stands while we are host, in the lobby, and the player is still there
    if (
      this.hostConfirmId !== null &&
      (lobby.hostId !== playerId || lobby.phase !== "lobby" || !lobby.players.some((p) => p.id === this.hostConfirmId))
    )
      this.hostConfirmId = null;
    const isHost = lobby.hostId === playerId;
    const racing = lobby.phase === "race";
    const map = getMap(lobby.mapId) ?? getMap(DEFAULT_MAP_ID)!;
    const me = lobby.players.find((p) => p.id === playerId);
    const rows = lobby.players.map((p) =>
      h(
        "li",
        { class: `player${p.id === playerId ? " player--you" : ""}` },
        h("span", { class: "player-dot", style: `background:${linearToCss(p.color)}`, "aria-hidden": "true" }),
        h("span", { class: "player-name" }, p.name),
        h("span", { class: "player-car" }, CAR_CLASS_INFO[p.carClass].name),
        p.rttMs !== undefined && !p.bot
          ? h(
              "span",
              {
                class: `player-ping player-ping--${PING_CLASS[pingTier(p.rttMs)] ?? "bad"}`,
                title: "Server-measured ping",
              },
              `${p.rttMs} ms`,
            )
          : null,
        p.id === lobby.hostId ? h("span", { class: "badge badge--host" }, "Host") : null,
        p.id === playerId ? h("span", { class: "badge badge--you" }, "You") : null,
        racing && !p.inRace ? h("span", { class: "badge badge--soon" }, p.spectating ? "Watching" : "Next race") : null,
        p.bot ? h("span", { class: `badge badge--bot badge--${p.bot}` }, `BOT \u00b7 ${p.bot}`) : null,
        ...(isHost && !racing && !p.bot && p.id !== playerId ? this.hostGiveControls(p.id, p.name) : []),
      ),
    );
    const humans = lobby.players.filter((p) => !p.bot).length;
    const botCount = lobby.players.length - humans;
    if (this.lobbyBotTarget === botCount) this.lobbyBotTarget = null;
    const botDifficulty = lobby.players.find((p) => p.bot)?.bot ?? this.lobbyBotDifficulty;
    const botRows: HTMLElement[] = [];
    if (!racing) {
      if (isHost)
        botRows.push(
          h(
            "div",
            { class: "options" },
            h(
              "div",
              { class: "opt-row" },
              h("span", { class: "opt-label" }, "Bots"),
              stepper({
                fid: "bots",
                label: "bots",
                min: 0,
                max: MAX_PLAYERS - humans,
                value: Math.min(this.lobbyBotTarget ?? botCount, MAX_PLAYERS - humans),
                onChange: (n) => {
                  this.lobbyBotTarget = n;
                  this.app.setOnlineBots(n, botDifficulty);
                },
              }),
            ),
            h(
              "div",
              { class: "opt-row" },
              h("span", { class: "opt-label" }, "Bot difficulty"),
              segmented({
                fid: "botdiff",
                label: "Bot difficulty",
                options: BOT_DIFFICULTIES.map((d) => ({ value: d, label: d.charAt(0).toUpperCase() + d.slice(1) })),
                value: botDifficulty,
                onPick: (d) => {
                  this.lobbyBotDifficulty = d;
                  this.app.setOnlineBots(this.lobbyBotTarget ?? botCount, d);
                  this.rerender();
                },
              }),
            ),
          ),
        );
    }
    const settings: (HTMLElement | null)[] = [];
    if (isHost) {
      settings.push(
        h(
          "div",
          { class: "cards", role: "radiogroup", "aria-label": "Track" },
          ...menuMaps(this.app.debug).map((m) =>
            this.mapCard(m, m.id === map.id, () => this.app.setOnlineLobby(m.id, m.defaultLaps)),
          ),
        ),
        h(
          "div",
          { class: "options" },
          h(
            "div",
            { class: "opt-row" },
            h("span", { class: "opt-label" }, "Laps"),
            segmented({
              fid: "laps",
              label: "Laps",
              options: [1, 2, 3, 4, 5].map((n) => ({ value: n, label: String(n) })),
              value: lobby.laps,
              onPick: (n) => this.app.setOnlineLobby(map.id, n),
            }),
          ),
        ),
      );
    } else {
      settings.push(
        h("div", { class: "cards cards--single" }, this.mapCard(map, true)),
        h(
          "div",
          { class: "options" },
          h(
            "div",
            { class: "opt-row" },
            h("span", { class: "opt-label" }, "Laps"),
            h("span", { class: "opt-value" }, String(lobby.laps)),
          ),
        ),
      );
    }
    const enough = lobby.players.length >= MIN_PLAYERS_TO_START;
    if (this.lobbyCount >= 0 && lobby.players.length > this.lobbyCount) this.app.audio?.ui("lobbyJoin");
    if (this.lobbyCount >= 0 && enough && !this.lobbyEnough) this.app.audio?.ui("lobbyReady");
    this.lobbyCount = lobby.players.length;
    this.lobbyEnough = enough;
    let foot: HTMLElement;
    if (racing && me && !me.inRace) {
      // a late joiner (host or not: the host role can pass to one) can watch the running race until the next one
      foot = this.bigButton("Spectate race", () => this.app.spectateOnline(), {
        primary: true,
        autofocus: true,
        fid: "spectate",
        sub: "Watch until the next race",
      });
      foot.classList.add("start-btn");
    } else if (isHost) {
      foot = this.bigButton("Start Race", () => this.app.startOnline(), {
        primary: true,
        autofocus: true,
        fid: "start",
        sub: !enough ? "Waiting for more players" : racing ? "A race is still running" : undefined,
      });
      foot.classList.add("start-btn");
      (foot as HTMLButtonElement).disabled = !enough || racing;
    } else {
      foot = h(
        "span",
        { class: "hint hint--foot" },
        racing ? "A race is in progress. You join the next one." : "Waiting for the host to start the race…",
      );
    }
    const footer = h(
      "footer",
      { class: "screen-foot screen-foot--split" },
      this.button("Leave", () => this.app.leaveOnline(), "", "leave"),
      foot,
    );
    const lobbyContent = [
      // the host's bot controls sit above the list: rows added below never move the + button
      ...botRows,
      h("div", { class: "section-label" }, `Players (${lobby.players.length})`),
      h("ul", { class: "players" }, ...rows),
      h("div", { class: "section-label" }, isHost ? "Choose a track" : "Track (chosen by the host)"),
      ...settings,
      racing && me && !me.inRace
        ? h("p", { class: "hint" }, "A race is in progress. You join the next one; until then you can watch it.")
        : racing && isHost
          ? h("p", { class: "hint" }, "A race is in progress. You can start the next one when it ends.")
          : null,
      error ? h("p", { class: "notice", role: "alert" }, error) : null,
    ];
    // while a race runs the car cannot change: the plain lobby panel, the backdrop flies over the track
    if (racing)
      return h(
        "main",
        { class: "screen screen--panel" },
        this.header("Online Lobby", () => this.app.leaveOnline()),
        h("div", { class: "panel panel--scroll" }, ...lobbyContent),
        footer,
      );
    // the showroom: lobby panel left, the turntable car in the middle (drag turns it), car picker + stats right
    const car = this.lobbyCar(me);
    this.lobbyShowroom = car;
    const carOpts = {
      classId: car.classId,
      color: car.color,
      onDrag: (rad: number) => this.app.menuBackdrop?.dragYaw?.(rad),
      onChange: (classId: CarClassId, color: [number, number, number]) => {
        this.garageSound(car.classId, classId);
        this.lobbyCarPending = { classId, color, at: performance.now() };
        this.app.setOnlineCar(classId, color);
        this.rerender(); // the pick shows at once; the lobby echo confirms it
      },
    };
    return h(
      "main",
      { class: "screen screen--lobby" },
      this.header("Online Lobby", () => this.app.leaveOnline()),
      h(
        "div",
        { class: "garage garage--lobby" },
        h("div", { class: "garage-side panel lobby-main" }, ...lobbyContent),
        garageStage(carOpts.onDrag),
        h(
          "div",
          { class: "garage-side garage-side--right panel lobby-car" },
          ...garagePicker(carOpts),
          h("div", { class: "lobby-car-stats" }, ...garageStats(car.classId)),
        ),
      ),
      footer,
    );
  }

  /** Lobby: the car to show for this player: a pick not yet echoed by the server, else the lobby's (server) value. */
  private lobbyCar(me: LobbyInfo["players"][number] | undefined): {
    classId: CarClassId;
    color: [number, number, number];
  } {
    const server = {
      classId: me?.carClass ?? this.app.settings.carClass,
      color: [...(me?.color ?? this.app.settings.carColor)] as [number, number, number],
    };
    const p = this.lobbyCarPending;
    if (!p) return server;
    const echoed = p.classId === server.classId && sameColor(p.color, server.color);
    if (echoed || performance.now() - p.at > LOBBY_CAR_ECHO_MS) {
      this.lobbyCarPending = null;
      return server;
    }
    return { classId: p.classId, color: [...p.color] };
  }

  private singlePlayerScreen(): HTMLElement {
    const selected = getMap(this.app.selectedMapId) ?? getMap(DEFAULT_MAP_ID)!;
    const cards = menuMaps(this.app.debug).map((m) => this.mapCard(m, m.id === selected.id));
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
    const start = this.bigButton("Choose Car", () => this.app.showMenu("garage"), {
      primary: true,
      autofocus: true,
      fid: "garage",
      sub: CAR_CLASS_INFO[this.app.settings.carClass].name,
    });
    start.classList.add("start-btn");
    return h(
      "main",
      { class: "screen screen--panel" },
      this.header("Single Player", () => this.app.showMenu("main")),
      h(
        "div",
        { class: "panel panel--scroll" },
        this.app.settings.tutorialDone
          ? null
          : h(
              "div",
              { class: "tut-card", role: "region", "aria-label": "Tutorial" },
              h("div", { class: "tut-card-text" }, h("strong", {}, "New here?"), " Take the 10-minute tutorial"),
              h(
                "div",
                { class: "tut-card-actions" },
                this.button("Tutorial", () => this.startTutorial(), "btn--primary", "tutorial-card"),
                this.button(
                  "Not now",
                  () => {
                    this.app.updateSettings({ tutorialDone: true, tutorialSeenVersion: TUTORIAL_VERSION });
                    this.rerender();
                  },
                  "btn--ghost",
                  "tutorial-skip",
                ),
              ),
            ),
        h("div", { class: "section-label" }, "Choose a track"),
        h("div", { class: "cards", role: "radiogroup", "aria-label": "Track" }, ...cards),
        h(
          "div",
          { class: "options" },
          h("div", { class: "opt-row" }, h("span", { class: "opt-label" }, "Laps"), lapBox),
          h(
            "div",
            { class: "opt-row" },
            h("span", { class: "opt-label" }, "Bots"),
            stepper({
              fid: "bots",
              label: "bots",
              min: 0,
              max: MAX_BOTS,
              value: this.app.settings.botCount,
              onChange: (n) => {
                this.app.updateSettings({ botCount: n });
                this.rerender();
              },
            }),
          ),
          h(
            "div",
            { class: "opt-row" },
            h("span", { class: "opt-label" }, "Difficulty"),
            segmented({
              fid: "botdiff",
              label: "Bot difficulty",
              options: BOT_DIFFICULTIES.map((d) => ({ value: d, label: d.charAt(0).toUpperCase() + d.slice(1) })),
              value: this.app.settings.botDifficulty,
              onPick: (d) => {
                this.app.updateSettings({ botDifficulty: d });
                this.rerender();
              },
            }),
          ),
        ),
      ),
      h("footer", { class: "screen-foot" }, start),
    );
  }

  /** `onPick` overrides the single player behaviour; without it and without `readOnly` the card selects the map. */
  private mapCard(map: MapDefinition, selected: boolean, onPick?: () => void): HTMLElement {
    const readOnly = onPick === undefined && this.app.state.kind === "lobby";
    const canvas = h("canvas", { class: "card-thumb", width: "480", height: "270", "aria-hidden": "true" });
    drawTrackPreview(canvas, map);
    const card = h(
      "button",
      {
        class: `card${selected ? " card--selected" : ""}`,
        type: "button",
        role: "radio",
        "aria-checked": String(selected),
        "data-fid": `map:${map.id}`,
        disabled: readOnly,
      },
      canvas,
      h(
        "span",
        { class: "card-body" },
        h(
          "span",
          { class: "card-top" },
          h("span", { class: "card-name" }, map.name),
          isDevMap(map.id)
            ? h("span", { class: "badge badge--dev" }, "DEV")
            : h("span", { class: `badge badge--${map.difficulty}` }, map.difficulty),
        ),
        h("span", { class: "card-blurb" }, map.blurb),
        h("span", { class: "card-meta" }, `≈ ${formatLength(trackLength(map.controlPoints))} per lap`),
        // the attribution the map's data needs (ODbL for OpenStreetMap): stays visible on every layout
        map.credit ? h("span", { class: "card-credit" }, map.credit) : null,
      ),
    );
    const warm = (): void => this.app.prefetchMap(map.id);
    card.addEventListener("pointerenter", warm);
    card.addEventListener("focus", warm);
    card.addEventListener("click", () => {
      if (onPick) return onPick();
      if (map.id !== this.app.selectedMapId) {
        this.spLaps = map.defaultLaps;
        this.app.selectMap(map.id);
      }
      this.rerender();
    });
    return card;
  }

  /** Single player step 2: pick the car (class + paint) with the 3D turntable behind, then start. */
  private garageScreen(): HTMLElement {
    const selected = getMap(this.app.selectedMapId) ?? getMap(DEFAULT_MAP_ID)!;
    const { carClass, carColor } = this.app.settings;
    const start = this.bigButton("Start Race", () => this.startSelected(selected), {
      primary: true,
      fid: "start",
      sub: `${selected.name} · ${this.spLaps} ${this.spLaps === 1 ? "lap" : "laps"}`,
    });
    start.classList.add("start-btn");
    return h(
      "main",
      { class: "screen screen--garage" },
      this.header("Choose your car", () => this.app.showMenu("singlePlayer")),
      buildGarage({
        classId: carClass,
        color: carColor,
        onDrag: (rad) => this.app.menuBackdrop?.dragYaw?.(rad),
        onChange: (classId, color) => {
          this.garageSound(this.app.settings.carClass, classId);
          this.app.updateSettings({ carClass: classId, carColor: color });
          this.rerender();
        },
      }),
      h("footer", { class: "screen-foot" }, start),
    );
  }

  private startSelected(map: MapDefinition): void {
    const { carClass, carColor, botCount, botDifficulty } = this.app.settings;
    const setup: RaceSetup = {
      mapId: map.id,
      laps: this.spLaps,
      mode: "singlePlayer",
      carClass,
      color: [...carColor],
      bots: { count: botCount, difficulty: botDifficulty },
    };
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
        initialTouchMode: this.initialTouchMode,
      }),
    );
  }

  private pauseScreen(): HTMLElement {
    const online = this.app.state.kind === "paused" && isOnlineSetup(this.app.state.setup);
    const tutorial = this.app.state.kind === "paused" && this.app.state.setup.mode === "tutorial";
    const playground = tutorial && this.app.tutorialPlayground;
    // a spectator leaves the race it watches for the lobby (still connected), never the server
    const watching = this.app.state.kind === "paused" && !!this.app.state.setup.spectator;
    return h(
      "main",
      { class: "screen screen--center" },
      h(
        "div",
        { class: "panel panel--narrow", role: "dialog", "aria-modal": "true", "aria-labelledby": "pause-title" },
        h("h2", { class: "dialog-title", id: "pause-title" }, online ? "Menu" : "Paused"),
        online
          ? h(
              "p",
              { class: "hint hint--top" },
              watching ? "You are watching this race." : "The race keeps running while this menu is open.",
            )
          : null,
        h(
          "div",
          { class: "stack" },
          this.bigButton("Resume", () => this.app.resume(), { primary: true, autofocus: true }),
          tutorial && !playground
            ? this.bigButton("Skip this step", () => this.app.skipTutorialStep(), { fid: "tutorial-skip-step" })
            : null,
          tutorial && !playground
            ? this.bigButton("Skip tutorial", () => this.app.skipTutorial(), { fid: "tutorial-skip-all" })
            : null,
          tutorial && playground
            ? this.bigButton("Finish tutorial", () => this.app.finishTutorial(), { fid: "tutorial-finish" })
            : null,
          online && this.app.state.kind === "paused" && this.app.state.setup.mode !== "sandbox"
            ? null
            : this.bigButton("Restart", () => this.restart()),
          this.bigButton("Settings", () => this.app.openPauseSettings()),
          watching
            ? this.bigButton("Back to Lobby", () => this.app.stopSpectating(), {
                fid: "lobby",
                sub: "Stop watching",
              })
            : this.bigButton(online ? "Leave Race" : "Quit to Menu", () => this.app.quitToMenu()),
        ),
      ),
    );
  }

  private resultsScreen(result: RaceResult, online: boolean): HTMLElement {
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
    const standRows = result.standings.map((s, row) =>
      h(
        "tr",
        { class: [s.isPlayer ? "stand-you" : "", s.finished ? "" : "stand-dnf"].join(" ").trim() },
        h("td", { class: "num" }, String(s.position)),
        h("td", {}, s.name, result.mostDamage === row ? h("span", { class: "badge badge--dmg" }, "Most damage") : ""),
        h("td", { class: "num" }, s.totalTime === null ? "-" : formatTime(s.totalTime)),
        h("td", { class: "num" }, s.bestLap === null ? "-" : formatTime(s.bestLap)),
        h("td", { class: "num" }, s.gap),
        h(
          "td",
          { class: "num col-dmg" },
          s.stats ? String(s.stats.dealt) : "\u2014",
          s.stats && s.stats.wrecks > 0 ? h("sup", { class: "ko-sup" }, String(s.stats.wrecks)) : "",
        ),
        h("td", { class: "num col-ko" }, s.stats ? String(s.stats.wrecks) : "\u2014"),
      ),
    );
    const my = result.myStats;
    let topWeapon: string | null = null;
    if (my) {
      const best = (Object.entries(my.byWeapon) as [ItemId, number][]).sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] > 0) topWeapon = `${ITEM_NAMES[best[0]] ?? best[0]} ${best[1]}`;
    }
    const myLine = my
      ? h(
          "div",
          { class: "result-damage" },
          `Damage taken ${my.taken}`,
          h("span", { class: "result-damage-sep" }, " \u00b7 "),
          topWeapon ? `Top weapon ${topWeapon}` : "No weapon damage dealt",
        )
      : null;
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
          // a spectator's result (no own row): the winner instead of a place
          h(
            "div",
            { class: result.spectator ? "result-pos result-pos--name" : "result-pos" },
            result.spectator ? (result.standings[0]?.name ?? "-") : ordinal(result.position),
          ),
          h(
            "div",
            { class: "result-time" },
            h(
              "span",
              { class: "result-time-label" },
              // nobody finished (everyone left or was retired): the car in front and the race time at the end
              result.spectator
                ? result.standings[0]?.finished
                  ? "Winner · you watched"
                  : "In front at the end · you watched"
                : "Total time",
            ),
            h("span", { class: "result-time-value" }, formatTime(result.totalTime)),
            h(
              "span",
              { class: "result-meta" },
              `${map?.name ?? result.mapId} · ${result.laps} ${result.laps === 1 ? "lap" : "laps"}${result.carClass ? ` · ${CAR_CLASS_INFO[result.carClass].name}` : ""}`,
            ),
            rec && !rec.isNewRecord && rec.previousBest !== null
              ? h(
                  "span",
                  { class: "result-meta" },
                  `Best ${formatTime(rec.previousBest)}${rec.previousBestClass ? ` · ${CAR_CLASS_INFO[rec.previousBestClass].name}` : ""}`,
                )
              : null,
          ),
          badges.length ? h("div", { class: "result-badges" }, ...badges) : "",
        ),
        h(
          "div",
          { class: "results-tables" },
          h(
            "table",
            { class: "standings" },
            h(
              "thead",
              {},
              h(
                "tr",
                {},
                h("th", {}, "Pos"),
                h("th", {}, "Driver"),
                h("th", {}, "Time"),
                h("th", {}, "Best lap"),
                h("th", {}, "Gap"),
                h("th", { class: "col-dmg" }, "DMG"),
                h("th", { class: "col-ko" }, "KO"),
              ),
            ),
            h("tbody", {}, ...standRows),
          ),
          myLine,
          lapRows.length ? h("div", { class: "section-label" }, "Your laps") : null,
          lapRows.length ? h("table", { class: "laps" }, h("tbody", {}, ...lapRows)) : null,
        ),
        h(
          "div",
          { class: "row-actions" },
          online
            ? this.button("Back to Lobby", () => this.app.backToLobby(), "btn--primary", "lobby")
            : this.button("Restart", () => this.restart(), "btn--primary", "restart"),
          this.button(online ? "Leave" : "Back to Menu", () => this.app.quitToMenu(), "", "menu"),
        ),
      ),
    );
  }

  /** The tutorial's completion screen: the chapters with a tick (all steps done) or a dot (some passed or skipped). */
  private tutorialDoneScreen(completed: readonly string[]): HTMLElement {
    // the short "New items" run plays only its own steps: the others are not listed as partly skipped
    const run = this.app.state.kind === "tutorialDone" ? this.app.state.setup.tutorialRun : undefined;
    const since = this.app.state.kind === "tutorialDone" ? this.app.state.setup.tutorialSince : undefined;
    const marks = chapterMarks(tutorialStepsFor(run, since), completed);
    const rows = [...marks.entries()].map(([chapter, mark]) =>
      h(
        "li",
        { class: `tut-chapter tut-chapter--${mark}` },
        h("span", { class: "tut-mark", "aria-hidden": "true" }, mark === "done" ? "\u2713" : "\u2022"),
        h(
          "span",
          { class: "tut-chapter-name" },
          CHAPTER_TITLES[chapter as keyof typeof CHAPTER_TITLES] ?? `Chapter ${chapter}`,
        ),
        h("span", { class: "sr-only" }, mark === "done" ? " (completed)" : " (partly skipped)"),
      ),
    );
    return h(
      "main",
      { class: "screen screen--center" },
      h(
        "div",
        {
          class: "panel panel--narrow panel--tutdone",
          role: "dialog",
          "aria-modal": "true",
          "aria-labelledby": "tutdone-title",
        },
        h("h2", { class: "dialog-title", id: "tutdone-title" }, "Tutorial complete"),
        h("ul", { class: "tut-chapters" }, ...rows),
        h(
          "div",
          { class: "stack tut-done-actions" },
          this.bigButton("Race now", () => this.app.showMenu("singlePlayer"), {
            primary: true,
            autofocus: true,
            fid: "tutorial-race",
          }),
          this.bigButton("Replay tutorial", () => this.restart(), { fid: "tutorial-replay" }),
          this.bigButton("Main menu", () => this.app.quitToMenu(), { fid: "menu" }),
        ),
      ),
    );
  }

  private loadingScreen(setup: RaceSetup): HTMLElement {
    const map = getMap(setup.mapId);
    const p = this.app.loadProgress;
    const fill = h("div", { class: "load-fill" });
    const bar = h(
      "div",
      {
        class: "load-bar",
        role: "progressbar",
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-label": "Loading progress",
      },
      fill,
    );
    const label = h("div", { class: "loading-label" }, p.label);
    const hint = h("div", { class: "load-hint" });
    this.loadRefs = { fill, bar, label, hint };
    this.showLoadProgress(p.label, p.fraction);
    const hints = hintsFor(this.app.touchMode);
    this.hintIndex = Math.floor(Math.random() * hints.length);
    hint.textContent = hintAt(this.hintIndex, hints);
    this.hintTimer = setInterval(() => {
      const refs = this.loadRefs;
      if (!refs) return;
      this.hintIndex++;
      refs.hint.classList.add("load-hint--out");
      setTimeout(() => {
        if (this.loadRefs !== refs) return;
        refs.hint.textContent = hintAt(this.hintIndex, hints);
        refs.hint.classList.remove("load-hint--out");
      }, 250);
    }, 4500);
    // Cancel (also Escape / pad Back): back to the main menu; online it leaves the server (App.cancelLoading)
    const cancel = this.button("Cancel", () => this.app.cancelLoading(), "btn--ghost load-cancel", "cancel-load");
    return h(
      "main",
      { class: "screen screen--center" },
      h(
        "div",
        { class: "loading-status", role: "status", "aria-live": "polite" },
        h("div", { class: "loading-map" }, map?.name ?? setup.mapId),
        bar,
        label,
        hint,
      ),
      cancel,
    );
  }

  /** Moves the loading bar and its phase label (no-op outside the loading screen). */
  private showLoadProgress(text: string, fraction: number): void {
    const r = this.loadRefs;
    if (!r) return;
    const f = Math.max(0, Math.min(1, fraction));
    r.fill.style.transform = `scaleX(${f})`;
    r.bar.setAttribute("aria-valuenow", String(Math.round(f * 100)));
    r.label.textContent = text;
  }

  private stopLoadingUi(): void {
    if (this.hintTimer !== null) clearInterval(this.hintTimer);
    this.hintTimer = null;
    this.loadRefs = null;
  }

  // ------------------------------------------------------------------ navigation

  private back(): void {
    const s = this.app.state;
    if (s.kind === "lobby" && this.hostConfirmId !== null) {
      this.hostConfirmId = null; // Escape / pad Back answers the hand-over question with Cancel, it does not leave
      this.render(s, true);
    } else if (s.kind === "lobby") this.app.leaveOnline();
    else if (s.kind === "loading") this.app.cancelLoading();
    else if (s.kind === "menu" && s.screen === "main" && this.creditsOpen) this.closeCredits();
    else if (s.kind === "menu" && s.screen === "multiplayer" && this.connecting) return;
    else if (s.kind === "menu" && s.screen === "garage") this.app.showMenu("singlePlayer");
    else if (s.kind === "menu" && s.screen !== "main") this.app.showMenu("main");
    else if (s.kind === "tutorialDone") this.app.quitToMenu();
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
    if (t?.closest?.(".sandbox-panel")) return; // the sandbox panel stays usable under the pause overlay
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) this.back();
      return;
    }
    // the Enter that started a race lands focus on the loading screen's Cancel: a held key's repeats must not press it
    if (e.repeat && (e.key === "Enter" || e.code === "Space") && this.app.state.kind === "loading") {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const dir = ARROWS[e.key];
    // text fields keep their own keys (typing, caret, Enter); only Up/Down/Tab navigate away
    if (t instanceof HTMLInputElement && t.type === "text" && e.key !== "Tab" && dir !== "up" && dir !== "down") return;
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
    const pad =
      typeof navigator.getGamepads === "function" ? [...navigator.getGamepads()].find((g) => g?.connected) : undefined;
    const snap = pad ? { buttons: pad.buttons.map((b) => b.pressed), axes: [...pad.axes] } : null;
    for (const a of this.padNav.update(snap, performance.now())) this.onPadAction(a);
  };

  private onPadAction(a: PadAction): void {
    this.root.classList.add("using-nav");
    // a race that just finished may still have the drift/throttle buttons held
    if (
      (this.app.state.kind === "results" || this.app.state.kind === "tutorialDone") &&
      performance.now() - this.shownAt < 800
    )
      return;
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
