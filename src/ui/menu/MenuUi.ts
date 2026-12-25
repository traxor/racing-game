// MenuUi: DOM overlay (menu, settings, pause, results, loading) as a thin view over App. It renders
// App.state and calls App methods; it owns no game state. Keyboard, mouse and gamepad navigation.
import { keyCaptureActive } from "./keyCapture";
import { avatarForName, avatarImg } from "../../race/avatars";
import type { App } from "../../app/App";
import type { AppState, MenuScreen, RaceResult, RaceSetup } from "../../app/AppState";
import { MAX_BOTS } from "../../race/botField";
import type { BotDifficulty } from "../../ai/types";
import { MAX_NICKNAME, loadOnlinePrefs, saveOnlinePrefs } from "../../app/onlinePrefs";
import { accountSync } from "../../app/accountSync";
import { arrival } from "../../app/accountBoot";
import { AccountView } from "./accountView";
import { browserDefaultServerUrl } from "../../net/defaultServerUrl";
import { MIN_PLAYERS_TO_START } from "../../net/protocol";
import { SLOW_CONNECT_HINT_MS } from "../../net/NetClient";
import type { LobbyInfo } from "../../net/protocol";
import { isConnectCancelled } from "../../net/NetClient";
import { sharedPadGate } from "../../input/padGate";
import { lapsForMap } from "../../app/mapSelection";
import { DEFAULT_MAP_ID, getMap, menuMaps } from "../../maps";
import { BUILD_INFO, formatBuildLabel } from "../../buildInfo";
import type { MapDefinition } from "../../maps/types";
import { isOnlineSetup } from "../../app/appStateMachine";
import type { ScenarioDef } from "../../sandbox/scenario";
import { buildSettings } from "./settingsView";
import { ITEM_NAMES } from "../../weapons/itemNames";
import type { ItemId } from "../../types";
import { h } from "./dom";
import { featureVisible } from "../../app/featurePreview";
import type { GameMode } from "../../arena/arenaSetup";
import { arenaHeadline, arenaResultCells, arenaResultColumns } from "./arenaResultsModel";
import { TUNING } from "../../config/tuning";
import { balanceChip, formatCash } from "./cashPanel";
import { PART_LABELS } from "./upgradesView";
import type { UpgradesOpts } from "./upgradesView";
import { renderResultsPanels, resultsUpgradesCar } from "./resultsPanels";
import { cupPickerScreen } from "./cupView";
import { continueLabel, cupBestText, cupResultsActions } from "./cupModel";
import { cupBotCount, cupReplayArgs } from "../../race/cup";
import "./resultsPanelsAll";
import { CAR_CLASS_INFO, PadNav, bestLapIndex, formatDelta, formatTime, moveFocus, ordinal } from "./menuLogic";
import type { Dir, PadAction, PadSnapshot } from "./menuLogic";
import { chapterMarks, newItemNames, newItemsDue } from "./menuLogic";
import { CHAPTER_TITLES, TUTORIAL_VERSION, tutorialStepsFor } from "../../tutorial/script";
import type { TutorialRun } from "../../tutorial/script";
import { TUTORIAL_MAP_ID } from "../../maps";
import { trackOutline } from "./preview";
import { hintAt, hintsFor } from "./loadHints";
import { buildGarage, setGarageTab } from "./garageView";
import { buildRaceSetup, SetupViewState } from "./raceSetupView";
import type { SetupActions, SetupHandle, SetupParams } from "./raceSetupView";
import { layoutTier } from "./layoutTier";
import { buildSetupModel, setupMapOf } from "./raceSetupModel";
import type { SetupMap } from "./raceSetupModel";
import { ChatFeed } from "./chatModel";
import type { ChatSource } from "./chatPanel";
import { installScrollCues, refreshScrollCues } from "./scrollCue";
import type { UiFixture } from "./uiFixtures";
import type { CarClassId } from "../../vehicle/CarClass";
import { cloneLook, lookFromWire, lookToWire, sameLook } from "../../vehicle/carLook";
import { sameSetupVisit, screenKeyFor } from "./screenKey";
import type { CarLook } from "../../vehicle/carLook";
import { segmented } from "./widgets";
import { GAME_FULL_TITLE, GAME_NAME, GAME_TAGLINE } from "../theme";
import { RELEASE_NOTES, formatNoteDate } from "./releaseNotes";
import { ConfirmGuard, RESULTS_GUARD_MS, resultsPrimary } from "./resultsActions";
import type { ResultsButton } from "./resultsActions";
import "../theme.css";
import "./menu.css";

/** The game's name (ui/theme.ts GAME_NAME), upper case for the wordmark. */
export const GAME_TITLE = GAME_NAME.toUpperCase();

const FOCUSABLE = "button:not([disabled]), input[type=range]:not([disabled]), input[type=text]:not([disabled])";
/** Lobby: how long a car pick shows before the lobby echoes it; after that the server's value wins (a refused pick). */
const LOBBY_CAR_ECHO_MS = 3000;

const ARROWS: Record<string, Dir> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

/** A round avatar for a results row. */
function avatarDot(id: string, px: number): HTMLElement {
  const el = h("span", { class: "sb-dot", "aria-hidden": "true" });
  el.innerHTML = avatarImg(id, px);
  return el;
}

export class MenuUi {
  private readonly root: HTMLDivElement;
  private readonly padNav = new PadNav();
  private screenKey = "";
  private settingsTab: "graphics" | "audio" | "controls" = "graphics";
  private spLaps: number;
  /** v40 battle arena (the preview, offline): the game mode and its options of the single player setup. Kept until the page closes. */
  private spMode: GameMode = "race";
  private spLives: number = TUNING.arena.defaultLives;
  private spDurationS: number = TUNING.arena.defaultDurationS;
  /** The map `spLaps` belongs to: the selection can change behind the screen (a race started elsewhere). */
  private spLapsMapId: string;
  /** Host's bot difficulty choice while the lobby has no bots to read it from. */
  private lobbyBotDifficulty: BotDifficulty = "medium";
  /** Host: the bot count last asked for, until the lobby echoes it (clicks can outrun the server's reply). */
  private lobbyBotTarget: number | null = null;
  /** Lobby sounds: the player count and readiness of the last render (-1 outside a lobby). */
  private lobbyCount = -1;
  private lobbyEnough = false;
  /** Lobby: the car last picked here, shown until the lobby echoes it (or a few seconds pass: the server refused). */
  private lobbyCarPending: { classId: CarClassId; look: CarLook; at: number } | null = null;
  /** Lobby: the car the showroom turntable shows (set by lobbyScreen; null while a race runs). */
  private lobbyShowroom: { classId: CarClassId; look: CarLook } | null = null;
  /** Sandbox code (debug only) is loaded on demand so it stays out of the player's main chunk. */
  private sbMods: {
    newScenario: typeof import("../../app/SandboxController").newScenario;
    scenarioLibrary: typeof import("../../sandbox/library").scenarioLibrary;
  } | null = null;
  private sbLoading = false;
  private online = loadOnlinePrefs();
  private readonly account: AccountView;
  /** The "move your progress?" question was brought up by itself (once per page). */
  private offerShown = false;
  private connecting = false;
  /** Counts Connect presses: an attempt that was cancelled or replaced settles without touching the screen. */
  private connectAttempt = 0;
  /** The pending connect has taken longer than SLOW_CONNECT_HINT_MS (a stopped server is waking up). */
  private connectSlow = false;
  private connectSlowTimer: ReturnType<typeof setTimeout> | null = null;
  private connectError = "";
  private visible = false;
  private shownAt = 0;
  private readonly confirmGuard = new ConfirmGuard();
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
  /** The cup picker's Upgrades choice; null = follow the setting. */
  private cupUpgradesPick: boolean | null = null;
  /** The main menu's What's new panel is open (view-local like the credits). */
  private releaseNotesOpen = false;
  /** Lobby: the player the host pressed "Make host" on, waiting for Yes / Cancel in that row (null: none). */
  private hostConfirmId: number | null = null;
  /** The race setup screen (single player and the lobby): the live view, and what must outlive a re-render. */
  private setup: SetupHandle | null = null;
  private setupState = new SetupViewState();
  /** The online session's chat state (system lines, mutes, draft); null outside an online session. */
  private chatFeed: ChatFeed | null = null;
  /** A lobby update arrived while an IME composition ran in the chat input: the redraw waits for it to end. */
  private renderHeld = false;
  /** Garage: the car being picked (saved only by "Save as default"); null outside the garage. */
  private garageDraft: { classId: CarClassId; look: CarLook } | null = null;
  /** Debug mode `?uifixture=<name>`: the setup screen over fake data replaces every menu screen. */
  private fixture: UiFixture | null = null;

  constructor(
    private readonly app: App,
    parent: HTMLElement,
    opts: { fixture?: UiFixture } = {},
  ) {
    this.fixture = opts.fixture ?? null;
    this.account = new AccountView(app, accountSync(), () => this.accountChanged());
    accountSync()?.onChange(() => this.accountChanged());
    this.root = h("div", { class: "menu-root", id: "menu-root" });
    this.root.hidden = true;
    parent.append(this.root);
    this.initialRenderer = app.settings.renderer;
    this.initialTouchMode = app.settings.touch.mode;
    this.sbMap = app.selectedMapId;
    this.sbUrl = browserDefaultServerUrl();
    const lastMap = getMap(app.selectedMapId);
    this.spLaps = lapsForMap(lastMap, app.settings.lastMapId, app.settings.lastLaps);
    this.spLapsMapId = app.selectedMapId;
    document.title = GAME_FULL_TITLE;
    window.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("keyup", this.onKeyUp, true);
    this.root.addEventListener("focusin", this.onFocusIn);
    window.addEventListener("resize", this.onResize);
    window.visualViewport?.addEventListener("resize", this.onResize);
    this.root.addEventListener("pointermove", () => this.root.classList.remove("using-nav"));
    installScrollCues(this.root);
    this.wireSounds();
    app.onStateChange((s) => {
      this.creditsOpen = false; // a state change (a disconnect notice, a race booting) replaces the credits panel
      this.releaseNotesOpen = false;
      if (s.kind !== "lobby") this.hostConfirmId = null;
      // customizing in the lobby: nothing on the garage screen depends on the lobby, and a rebuild would drop a slider that is
      // being dragged; a race start, a kick or a disconnect still changes the state and ends it (render)
      if (this.customizing && s.kind === "lobby" && this.canCustomize(s)) return;
      if (s.kind === "lobby" && this.chatFeed?.composing) {
        this.renderHeld = true; // an IME composition would break if its input were rebuilt under it
        return;
      }
      this.render(s, s.kind === "lobby" && this.screenKey === "lobby");
    });
    app.onLoadProgress((p) => this.showLoadProgress(p.label, p.fraction));
    if (arrival.signInError && app.state.kind === "menu") app.showMenu("account");
    else this.render(app.state);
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
      if (this.isGarageKey(this.screenKey)) audio.garage(classId as CarClassId);
    } else audio.ui("garagePaint");
  }

  dispose(): void {
    this.stopLoadingUi();
    window.removeEventListener("keydown", this.onKeyDown, true);
    window.removeEventListener("keyup", this.onKeyUp, true);
    this.root.removeEventListener("focusin", this.onFocusIn);
    window.removeEventListener("resize", this.onResize);
    window.visualViewport?.removeEventListener("resize", this.onResize);
    cancelAnimationFrame(this.rafId);
    this.root.remove();
  }

  // ------------------------------------------------------------------ rendering

  private rerender(): void {
    this.render(this.app.state, true);
  }

  /** News about the account or its save: redraws the screens that show it, unless the player is typing. */
  private accountChanged(): void {
    const s = this.app.state;
    if (s.kind !== "menu" || this.fixture) return;
    if (s.screen !== "multiplayer") this.online = loadOnlinePrefs();
    if (s.screen === "main" && accountSync()?.phase === "choose" && !this.offerShown) {
      this.offerShown = true;
      this.app.showMenu("account");
      return;
    }
    const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.type === "text";
    if (s.screen === "main" || (s.screen === "account" && !typing)) this.rerender();
  }

  /** The garage view in place of the setup screen (single player or the lobby), reached from "Customize". The app state stays as it is. */
  private customizing = false;
  /** A car pick made while customizing online that the server has not been sent yet (sent after a short pause, and on Done). */
  private onlineCarTimer: ReturnType<typeof setTimeout> | null = null;

  private canCustomize(state: AppState): boolean {
    if (this.fixture) return false;
    return (
      (state.kind === "menu" && state.screen === "singlePlayer") ||
      (state.kind === "lobby" && state.lobby.phase === "lobby")
    );
  }

  private isGarageKey(key: string): boolean {
    return key === "menu:garage" || key.endsWith(":customize");
  }

  /** "Customize" in a setup screen: the garage opens on the Style tab for the session car. */
  private openCustomize(): void {
    const s = this.app.state;
    if (!this.canCustomize(s)) return;
    this.customizing = true;
    this.garageDraft = null;
    setGarageTab("style");
    this.render(s);
  }

  /** Back / Done / Escape while customizing: the looks are saved already; the setup screen comes back. */
  private closeCustomize(): void {
    if (!this.customizing) return;
    this.saveDraft();
    this.flushOnlineCar();
    this.customizing = false;
    this.garageDraft = null;
    this.render(this.app.state);
  }

  /** Saves a draft that differs from its class's saved look (a live-only edit must never be lost). */
  private saveDraft(): void {
    const d = this.garageDraft;
    if (d && !sameLook(d.look, this.app.lookFor(d.classId))) {
      this.app.saveLook(d.classId, d.look);
      if (this.customizing && this.app.state.kind === "lobby") this.queueOnlineCar();
    }
  }

  private queueOnlineCar(): void {
    if (this.onlineCarTimer !== null) clearTimeout(this.onlineCarTimer);
    // the server allows 5 car changes a second: chip clicks in a row are sent as the last one
    this.onlineCarTimer = setTimeout(() => this.flushOnlineCar(), 250);
  }

  private flushOnlineCar(): void {
    if (this.onlineCarTimer === null) return;
    clearTimeout(this.onlineCarTimer);
    this.onlineCarTimer = null;
    if (this.app.state.kind !== "lobby") return;
    const c = this.app.sessionCar;
    this.lobbyCarPending = { classId: c.carClass, look: cloneLook(c.look), at: performance.now() };
    this.app.setOnlineCar(c.carClass, c.look);
  }

  private render(state: AppState, keepFocus = false): void {
    if (this.customizing && !this.canCustomize(state)) {
      // the race started, the player was kicked or left: the setup screen is gone, so is the customize view
      this.customizing = false;
      this.saveDraft();
      this.garageDraft = null;
      if (state.kind === "lobby") this.flushOnlineCar();
      else {
        if (this.onlineCarTimer !== null) clearTimeout(this.onlineCarTimer);
        this.onlineCarTimer = null;
      }
    }
    const prevKey = this.screenKey;
    const focusId = keepFocus ? (document.activeElement as HTMLElement | null)?.dataset?.fid : undefined;
    const chatCaret = keepFocus && document.activeElement?.classList.contains("rs-chat-input");
    // a rerender on the same screen keeps every scroll position (settings list, results tables, the garage's car and
    // style lists, the field list, ...); a list that is not shown (the garage's other tab) keeps its place for when it is
    if (keepFocus) this.readScrolls();
    this.stopLoadingUi();
    this.setup?.dispose();
    this.setup = null;
    this.lobbyShowroom = null;
    const base = this.fixture ? "fixture" : state.kind + ("screen" in state ? `:${state.screen}` : "");
    const key = screenKeyFor(base, this.customizing);
    if (key === "menu:account" && key !== prevKey) this.account.opened();
    // the setup view's own state (rail scroll, open drawer) starts fresh on each entry; a visit to Customize keeps it
    if (key !== prevKey) {
      if (!sameSetupVisit(key, prevKey)) this.setupState = new SetupViewState();
      this.scrollMemory.clear();
    }
    if (!this.isGarageKey(key)) this.garageDraft = null;
    // the online session's chat state: made with the lobby, told when our race runs, dropped once online is left
    if (state.kind === "lobby") this.chatFeed ??= this.newChatFeed();
    else if ("setup" in state && state.setup.mode === "multiplayer") {
      const net = this.app.chatLines;
      this.chatFeed?.noteRaceStarted(net.length ? net[net.length - 1]!.id : 0, Date.now());
    } else this.chatFeed = null;
    let screen: HTMLElement | null;
    if (this.fixture) screen = this.fixtureScreen(this.fixture);
    else if (this.customizing) screen = this.garageScreen();
    else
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
    this.screenKey = key;
    // setup screens and the garage: the backdrop shows the chosen car on its turntable (idempotent: a paint change only
    // repaints, a class change rebuilds, the same car again does nothing, so the many lobby re-renders never restart it)
    const bd = this.app.menuBackdrop;
    const showroom = this.lobbyShowroom as MenuUi["lobbyShowroom"]; // set by the setup screens above
    if (!this.fixture && this.isGarageKey(key)) {
      const g = this.garageDraft ?? {
        classId: this.app.settings.carClass,
        look: this.app.lookFor(this.app.settings.carClass),
      };
      bd?.showCar?.(g.classId, g.look);
      this.app.audio?.garage(g.classId);
    } else if (showroom) {
      bd?.showCar?.(showroom.classId, showroom.look);
      this.app.audio?.garage(null);
    } else {
      bd?.hideCar?.();
      this.app.audio?.garage(null);
    }
    const wasVisible = this.visible;
    this.visible = screen !== null;
    this.root.hidden = !this.visible;
    this.root.className = `menu-root menu-root--${state.kind}${"screen" in state ? ` menu-root--${state.screen}` : ""}${this.customizing ? " menu-root--garage" : ""}${
      this.app.hasMenuBackdrop ? " menu-root--backdrop" : ""
    }${showroom ? " menu-root--showroom" : ""}${this.root.classList.contains("using-nav") ? " using-nav" : ""}`;
    this.root.replaceChildren(...(screen ? [screen] : []));
    this.updateTier();
    requestAnimationFrame(() => refreshScrollCues(this.root)); // after the scroll positions are restored and the layout settled
    (this.setup as SetupHandle | null)?.mounted();
    if (showroom) this.frameShowroom();
    else this.frameGarage();
    if (!this.visible) {
      this.padNav.reset();
      return;
    }
    if (!wasVisible) {
      this.shownAt = performance.now();
      this.padNav.blockUntilRelease();
      this.confirmGuard.opened(this.shownAt);
    }
    // focus: same screen -> restore the focused control; new screen -> its primary control
    const target =
      (focusId && this.root.querySelector<HTMLElement>(`[data-fid="${CSS.escape(focusId)}"]`)) ||
      (key !== prevKey || !keepFocus ? this.root.querySelector<HTMLElement>("[data-autofocus]") : null) ||
      this.root.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus({ preventScroll: true });
    if (chatCaret && target?.classList.contains("rs-chat-input"))
      (this.setup as SetupHandle | null)?.restoreChatCaret();
    if (keepFocus && key === prevKey) this.writeScrolls();
    // a list shown for the first time on this screen (a new screen, or the garage's Car tab) brings its selection into view
    this.revealSelectedCar();
  }

  /** A screen with the scrolling car list opens with the selected car in view (it may be below the fold). */
  private revealSelectedCar(): void {
    const list = this.root.querySelector<HTMLElement>(".garage-cars");
    const on = list?.querySelector<HTMLElement>(".garage-car--on");
    if (!list || !on || list.scrollHeight <= list.clientHeight) return;
    if (this.scrollMemory.has("garage-cars#0")) return; // the player scrolled it before: keep that
    const offset = on.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    list.scrollTop = Math.max(0, offset - (list.clientHeight - on.offsetHeight) / 2);
  }

  /** The garage screen: the car fits between the two panels. */
  private frameGarage(): void {
    const r = this.root.querySelector<HTMLElement>(".garage-stage")?.getBoundingClientRect();
    const w = window.innerWidth;
    if (r && r.width > 0 && w > 0)
      this.app.menuBackdrop?.frameCar?.({ centerX: (r.left + r.width / 2) / w, width: r.width / w });
  }

  /** The setup screens: tells the backdrop where the centre column is, so the turntable car sits in it. */
  /** The stage framing last measured (frameShowroom) and the layout it belongs to. */
  private stageFrameKey = "";
  private stageCenterY: number | undefined = undefined;

  private frameShowroom(): void {
    const r = this.setup?.centerRect() ?? null;
    const w = window.innerWidth;
    const hgt = window.innerHeight;
    // vertical: the free stage above the car panel (the car would otherwise sit behind it). Measured once per layout
    // (window size, tier, column position) and kept: the car panel's height changes with its content (Set as default
    // vs the Default tag) and the camera must not move when the player switches cars.
    const layoutKey = r
      ? `${w}x${hgt}:${this.root.dataset.tier ?? ""}:${Math.round(r.left)}:${Math.round(r.width)}`
      : "";
    if (layoutKey !== this.stageFrameKey) {
      const st = r ? this.root.querySelector<HTMLElement>(".rs-stage")?.getBoundingClientRect() : null;
      this.stageCenterY = st && st.height > 0 && hgt > 0 ? (st.top + st.height / 2) / hgt : undefined;
      this.stageFrameKey = layoutKey;
    }
    const centerY = this.stageCenterY;
    this.app.menuBackdrop?.frameCar?.(
      r && r.width > 0 && w > 0 ? { centerX: (r.left + r.width / 2) / w, width: r.width / w, centerY } : null,
    );
  }

  /** The window-size tier (compact / short / narrow / wide / ultrawide) as `data-tier` on the menu root; CSS does the rest. */
  private updateTier(): void {
    this.root.dataset.tier = layoutTier(window.innerWidth, window.innerHeight, this.app.touchMode);
  }

  private readonly onResize = (): void => {
    this.updateTier();
    refreshScrollCues(this.root);
    if (this.lobbyShowroom && this.setup) this.frameShowroom();
    else this.frameGarage();
  };

  /** Scroll positions of the current screen's scrolling elements by `scrollKeys` key (cleared on a new screen). */
  private readonly scrollMemory = new Map<string, { top: number; left: number }>();

  /**
   * Every element under the menu root that scrolls, by a key that survives a rerender: its first class and its index
   * among the scrolling elements with that class. Elements marked `data-own-scroll` (the race setup's track rail, the
   * chat) manage their own position and are skipped.
   */
  private scrollKeys(): [string, HTMLElement][] {
    const out: [string, HTMLElement][] = [];
    const seen = new Map<string, number>();
    for (const el of this.root.querySelectorAll<HTMLElement>("*")) {
      if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) continue;
      if (el.hasAttribute("data-own-scroll")) continue;
      const cls = el.classList[0] ?? el.tagName.toLowerCase();
      const i = seen.get(cls) ?? 0;
      seen.set(cls, i + 1);
      out.push([`${cls}#${i}`, el]);
    }
    return out;
  }

  private readScrolls(): void {
    for (const [k, el] of this.scrollKeys()) this.scrollMemory.set(k, { top: el.scrollTop, left: el.scrollLeft });
  }

  private writeScrolls(): void {
    for (const [k, el] of this.scrollKeys()) {
      const m = this.scrollMemory.get(k);
      if (!m) continue;
      el.scrollTop = m.top;
      el.scrollLeft = m.left;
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
      case "cups":
        return featureVisible("grandPrix", this.app.debug) ? this.cupsScreen() : this.mainScreen(notice);
      case "account":
        return accountSync() ? this.accountScreen() : this.mainScreen(notice);
      default:
        if (this.creditsOpen) return this.creditsScreen();
        return this.releaseNotesOpen ? this.releaseNotesScreen() : this.mainScreen(notice);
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

  private button(
    label: string,
    onClick: () => void,
    cls = "",
    fid = label,
    opts: { autofocus?: boolean } = {},
  ): HTMLButtonElement {
    const b = h(
      "button",
      { class: `btn ${cls}`.trim(), type: "button", "data-fid": fid, "data-autofocus": opts.autofocus },
      label,
    );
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

  /** Main menu entries of the Grand Prix (debug-only until WP5, featurePreview.ts): Continue cup when a run is saved, then the cup picker. */
  private grandPrixButtons(): HTMLButtonElement[] {
    if (!featureVisible("grandPrix", this.app.debug)) return [];
    const saved = this.app.savedCupRun();
    const out: HTMLButtonElement[] = [];
    if (saved)
      out.push(
        this.bigButton(
          "Continue cup",
          () => void this.app.continueCup().catch((e) => console.error("[menu] continue cup failed", e)),
          { sub: continueLabel(saved), fid: "continue-cup" },
        ),
      );
    out.push(this.bigButton("Grand Prix", () => this.app.showMenu("cups"), { sub: "Four races, one points table" }));
    return out;
  }

  /** The Grand Prix cup picker. */
  private cupsScreen(): HTMLElement {
    const sc = this.app.sessionCar;
    const { botDifficulty } = this.app.settings;
    const botCount = cupBotCount(this.app.settings.botCount);
    // the Upgrades choice of a new cup: the picker's own pick, else the setting; stock while the upgrades feature is hidden
    const showUp = featureVisible("upgrades", this.app.debug);
    const up = showUp ? (this.cupUpgradesPick ?? this.app.settings.upgrades) : false;
    return cupPickerScreen({
      saved: this.app.savedCupRun(),
      carClass: sc.carClass,
      botCount,
      difficulty: botDifficulty,
      hintSeen: this.app.cupHintSeen(),
      upgrades: showUp ? up : null,
      onUpgrades: (on) => {
        this.cupUpgradesPick = on;
        this.rerender();
      },
      bestText: (id) => cupBestText(this.app.cupRecord(id, up), showUp ? up : undefined),
      onStart: (id) => void this.app.startCup(id, up).catch((e) => console.error("[menu] start cup failed", e)),
      onContinue: () => void this.app.continueCup().catch((e) => console.error("[menu] continue cup failed", e)),
      onBack: () => this.app.showMenu("main"),
    });
  }

  /** The cash balance chip: part of the upgrades feature, so debug-only until the shop exists (featurePreview.ts). */
  private cashChip(): HTMLElement | null {
    return featureVisible("upgrades", this.app.debug) ? balanceChip(this.app.progress.cash) : null;
  }

  private mainScreen(notice?: string): HTMLElement {
    return h(
      "main",
      { class: "screen screen--main" },
      h(
        "div",
        { class: "main-left" },
        this.wordmark(),
        h("p", { class: "tagline" }, GAME_TAGLINE),
        this.releaseNotesButton(),
        this.account.menuButton(),
        this.cashChip(),
        notice ? h("p", { class: "notice", role: "alert" }, notice) : null,
        ...this.account.menuCards(),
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
        ...this.grandPrixButtons(),
        this.bigButton("Garage", () => this.app.showMenu("garage"), { sub: "Your default car" }),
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

  /** Under the logo: opens the What's new panel (the release notes of every version). */
  private releaseNotesButton(): HTMLButtonElement {
    const latest = RELEASE_NOTES[0];
    const b = h(
      "button",
      { class: "whats-new-btn", type: "button", "data-fid": "whats-new" },
      h("span", { class: "whats-new-label" }, "What's new"),
      latest ? h("span", { class: "whats-new-version" }, formatNoteDate(latest.date)) : null,
    );
    b.addEventListener("click", () => {
      this.releaseNotesOpen = true;
      this.render(this.app.state); // a new view: its Back button takes the focus
    });
    return b;
  }

  private closeReleaseNotes(): void {
    this.releaseNotesOpen = false;
    this.render(this.app.state);
    this.root.querySelector<HTMLElement>('[data-fid="whats-new"]')?.focus();
  }

  /** What's new: the changes day by day, newest first, gameplay changes and fixes apart from the rest (ui/menu/releaseNotes.ts). */
  private releaseNotesScreen(): HTMLElement {
    const list = (cls: string, label: string, lines: readonly string[] | undefined): HTMLElement | null =>
      lines && lines.length > 0
        ? h(
            "div",
            { class: `notes-group notes-group--${cls}` },
            h("h4", { class: "notes-group-label" }, label),
            h("ul", { class: "notes-list" }, ...lines.map((line) => h("li", {}, line))),
          )
        : null;
    const back = this.button("‹ Back", () => this.closeReleaseNotes(), "btn--primary", "back");
    back.dataset.autofocus = "";
    return h(
      "main",
      { class: "screen screen--center" },
      h(
        "div",
        { class: "panel panel--notes", role: "dialog", "aria-modal": "true", "aria-labelledby": "notes-title" },
        h("h2", { class: "dialog-title", id: "notes-title" }, "What's new"),
        h(
          "div",
          { class: "notes-scroll", tabindex: "0", "aria-label": "Release notes" },
          ...RELEASE_NOTES.map((note) =>
            h(
              "section",
              { class: "notes-release" },
              h("h3", { class: "notes-head" }, formatNoteDate(note.date)),
              list("gameplay", "Gameplay", note.gameplay),
              list("other", note.gameplay?.length ? "Also new" : "New", note.other),
              list("fixes", "Bug fixes", note.fixes),
            ),
          ),
        ),
        h("div", { class: "row-actions" }, back),
      ),
    );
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
      "Fonts: Saira Stencil One and Saira Condensed, SIL Open Font License 1.1",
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

  private startNextRace(): void {
    this.app.startNextRace().catch((e) => console.error("[menu] next race failed to start", e));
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
      maxlength: String(MAX_NICKNAME),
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
      const name = nameInput.value.trim().slice(0, MAX_NICKNAME);
      const url = urlInput.value.trim();
      this.online.name = name;
      this.online.url = url;
      if (!name) return this.failConnect("Enter a name.");
      if (!/^wss?:\/\/\S+$/i.test(url)) return this.failConnect("The server address must start with ws:// or wss://.");
      const renamed = name !== loadOnlinePrefs().name;
      saveOnlinePrefs(this.online);
      if (renamed) accountSync()?.nickname(name);
      const attempt = ++this.connectAttempt;
      this.connecting = true;
      this.connectSlow = false;
      this.connectError = "";
      if (this.connectSlowTimer) clearTimeout(this.connectSlowTimer);
      this.connectSlowTimer = setTimeout(() => {
        this.connectSlowTimer = null;
        if (!this.connecting) return;
        this.connectSlow = true;
        this.rerender();
      }, SLOW_CONNECT_HINT_MS);
      this.rerender();
      const settled = (): void => {
        if (attempt !== this.connectAttempt) return; // a later attempt owns the flags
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
          if (isConnectCancelled(e) || attempt !== this.connectAttempt) return; // Back / a newer Connect: no message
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

  /** The maps the rail lists (menu maps; dev maps too in debug mode) in the model's shape. */
  /** The rail's maps: the arena maps for an arena mode, the race maps otherwise (the online lobby never lists an arena). */
  private setupMaps(arena = false): SetupMap[] {
    return menuMaps(this.app.debug)
      .filter((m) => !!m.arena === arena)
      .map(setupMapOf);
  }

  /** Whether the Mode row shows: the arena preview is on (debug) and an arena map is listed. */
  private arenaModes(): boolean {
    return featureVisible("arena", this.app.debug) && menuMaps(this.app.debug).some((m) => m.arena);
  }

  private outlineOf(id: string): { d: string; start: [number, number] } | null {
    const m = this.fixture?.mapFor(id) ?? getMap(id);
    return m ? trackOutline(m) : null;
  }

  private bestTimes(maps: readonly SetupMap[], laps: number): Record<string, number> {
    const out: Record<string, number> = {};
    for (const m of maps) {
      const t = this.app.bestTotal(m.id, laps);
      if (t !== null) out[m.id] = t;
    }
    return out;
  }

  /** The car of the setup screen is the session car: starts as the saved default (Garage), changes hold until the page closes. */
  private isDefaultCar(c: { classId: CarClassId; look: CarLook }): boolean {
    return c.classId === this.app.settings.carClass; // every class has one saved look, so the class is the car
  }

  private buildChatSource(myId: number): ChatSource {
    const supported = this.app.chatSupported;
    return {
      supported,
      myId,
      lines: () => this.app.chatLines,
      send: (t) => this.app.sendChat(t),
      rateLimitedAt: () => this.app.chatRateLimitedAt(),
      subscribe: (cb) =>
        // an old server answers a chat message with an error: the input then has to go away (a full redraw)
        this.app.onChatChange(() => (this.app.chatSupported !== supported ? this.rerender() : cb())),
    };
  }

  /** Mounts a setup view: wires the handle for keys / pad / framing and returns its element. */
  private mountSetup(p: Omit<SetupParams, "state" | "touch" | "onLayout" | "outline">): HTMLElement {
    const handle = buildRaceSetup({
      ...p,
      state: this.setupState,
      touch: this.app.touchMode,
      outline: (id) => this.outlineOf(id),
      onLayout: () => this.frameShowroom(),
    });
    this.setup = handle;
    return handle.el;
  }

  private setupBaseActions(): Pick<SetupActions, "drag" | "prefetch" | "customize" | "setAvatar" | "setSort"> {
    return {
      setSort: (sort, desc) => {
        this.app.updateSettings({ trackSort: sort, trackSortDesc: desc });
        this.rerender();
      },
      setAvatar: (av) => {
        this.app.setAvatar(av);
        this.rerender();
      },
      customize: () => this.openCustomize(),
      drag: (rad) => this.app.menuBackdrop?.dragYaw?.(rad),
      prefetch: (id) => this.app.prefetchMap(id),
    };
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
    const me = lobby.players.find((p) => p.id === playerId);
    const humans = lobby.players.filter((p) => !p.bot).length;
    const botCount = lobby.players.length - humans;
    if (this.lobbyBotTarget === botCount) this.lobbyBotTarget = null;
    const botDifficulty = lobby.players.find((p) => p.bot)?.bot ?? this.lobbyBotDifficulty;
    const enough = lobby.players.length >= MIN_PLAYERS_TO_START;
    if (this.lobbyCount >= 0 && lobby.players.length > this.lobbyCount) this.app.audio?.ui("lobbyJoin");
    if (this.lobbyCount >= 0 && enough && !this.lobbyEnough) this.app.audio?.ui("lobbyReady");
    this.lobbyCount = lobby.players.length;
    this.lobbyEnough = enough;

    const feed = (this.chatFeed ??= this.newChatFeed());
    const net = this.app.chatLines;
    feed.feedLobby(lobby, net.length ? net[net.length - 1]!.id : 0, Date.now(), {
      mapName: (id) => getMap(id)?.name ?? id,
      className: (c) => CAR_CLASS_INFO[c].name,
    });

    const maps = this.setupMaps();
    const car = this.lobbyCar(me);
    this.lobbyShowroom = car; // while a race runs the turntable still shows the car (it just cannot change)
    const model = buildSetupModel({
      mode: racing ? "racing" : isHost ? "host" : "guest",
      maps,
      selectedMapId: lobby.mapId,
      laps: lobby.laps,
      bots: { count: botCount, difficulty: botDifficulty },
      players: lobby.players,
      myId: playerId,
      hostId: lobby.hostId,
      car: { ...car, isDefault: this.isDefaultCar(car) },
      avatar: this.app.settings.avatar,
      sort: this.app.settings.trackSort,
      sortDesc: this.app.settings.trackSortDesc,
      bestTimes: this.bestTimes(maps, lobby.laps),
      muted: feed.syncMuted(lobby.players),
    });
    if (model.settings.botsEditable && this.lobbyBotTarget !== null)
      model.settings.botCount = Math.min(this.lobbyBotTarget, model.settings.botMax);
    const mapLaps = (id: string): number => getMap(id)?.defaultLaps ?? lobby.laps;
    const pending = (): number => this.lobbyBotTarget ?? botCount;
    const actions: SetupActions = {
      ...this.setupBaseActions(),
      back: () => this.app.leaveOnline(),
      pickTrack: (id) => this.app.setOnlineLobby(id, mapLaps(id)),
      vote: (id) => this.app.voteMap(me?.vote === id ? null : id),
      pickMostVoted: () => {
        if (model.mostVotedId) this.app.setOnlineLobby(model.mostVotedId, mapLaps(model.mostVotedId));
      },
      setLaps: (n) => this.app.setOnlineLobby(lobby.mapId, n),
      setBots: (n) => {
        this.lobbyBotTarget = n;
        this.app.setOnlineBots(n, botDifficulty);
      },
      setDifficulty: (d) => {
        this.lobbyBotDifficulty = d;
        this.app.setOnlineBots(pending(), d);
        this.rerender();
      },
      addBot: () => {
        const n = Math.min(model.settings.botMax, pending() + 1);
        this.lobbyBotTarget = n;
        this.app.setOnlineBots(n, botDifficulty);
        this.rerender();
      },
      carChange: (classId) => {
        this.garageSound(car.classId, classId);
        const look = this.app.lookFor(classId);
        this.lobbyCarPending = { classId, look, at: performance.now() };
        this.app.setOnlineCar(classId, look);
        this.rerender(); // the pick shows at once; the lobby echo confirms it
      },
      setDefault: () => {
        this.app.saveDefaultCar(car.classId);
        this.rerender();
      },
      start: () => this.app.startOnline(),
      spectate: () => this.app.spectateOnline(),
      toggleMute: (id) => {
        feed.toggleMute(id, lobby.players.find((pl) => pl.id === id)?.name);
        this.rerender();
      },
      tutorial: () => undefined,
      dismissTutorial: () => undefined,
    };
    return this.mountSetup({
      model,
      car: { ...car, isDefault: this.isDefaultCar(car) },
      chat: { feed, source: this.buildChatSource(playerId) },
      notice: error ?? null,
      actions,
      giveHostControls: (id, name) => this.hostGiveControls(id, name),
      nextRace: this.app.net?.nextRaceAt
        ? { at: this.app.net.nextRaceAt, host: isHost, cancel: () => this.app.net?.cancelNextRace() }
        : null,
    });
  }

  private newChatFeed(): ChatFeed {
    const feed = new ChatFeed();
    feed.onComposeEnd = () => {
      if (!this.renderHeld) return;
      this.renderHeld = false;
      this.render(this.app.state, true);
    };
    return feed;
  }

  /** Lobby: the car to show for this player: a pick not yet echoed by the server, else the lobby's (server) value. */
  private lobbyCar(me: LobbyInfo["players"][number] | undefined): {
    classId: CarClassId;
    look: CarLook;
  } {
    const session = this.app.sessionCar;
    const server = {
      classId: me?.carClass ?? session.carClass,
      look: me ? lookFromWire(me.color, me.look) : session.look,
    };
    const p = this.lobbyCarPending;
    if (!p) return server;
    const echoed =
      p.classId === server.classId &&
      JSON.stringify(lookToWire(p.look)) === JSON.stringify(lookToWire(server.look)) &&
      p.look.paint.map((x) => Math.round(x * 1000)).join() ===
        server.look.paint.map((x) => Math.round(x * 1000)).join();
    if (echoed || performance.now() - p.at > LOBBY_CAR_ECHO_MS) {
      this.lobbyCarPending = null;
      return server;
    }
    return { classId: p.classId, look: cloneLook(p.look) };
  }

  /** Single player: the race setup view in offline mode (tracks, car, settings and the field on one screen). */
  private singlePlayerScreen(): HTMLElement {
    const arenaOn = this.arenaModes();
    if (!arenaOn) this.spMode = "race";
    const arenaMode = this.spMode !== "race";
    const maps = this.setupMaps(arenaMode);
    // the selection follows the mode: an arena for an arena mode, a race map otherwise
    const wanted = getMap(this.app.selectedMapId);
    const fit = wanted && !!wanted.arena === arenaMode ? wanted : maps.length ? getMap(maps[0]!.id) : undefined;
    const selected = fit ?? getMap(DEFAULT_MAP_ID)!;
    if (fit && fit.id !== this.app.selectedMapId) this.app.selectMap(fit.id);
    if (this.spLapsMapId !== selected.id) {
      this.spLaps = lapsForMap(selected, this.app.settings.lastMapId, this.app.settings.lastLaps);
      this.spLapsMapId = selected.id;
    }
    const sc = this.app.sessionCar;
    const car = { classId: sc.carClass, look: sc.look };
    this.lobbyShowroom = car;
    const { botCount, botDifficulty } = this.app.settings;
    const model = buildSetupModel({
      mode: "offline",
      maps,
      selectedMapId: selected.id,
      laps: this.spLaps,
      ...(arenaOn ? { arena: { mode: this.spMode, lives: this.spLives, durationS: this.spDurationS } } : {}),
      bots: { count: botCount, difficulty: botDifficulty, names: this.app.botNames(botCount) },
      upgrades: featureVisible("upgrades", this.app.debug) ? this.app.settings.upgrades : null,
      players: [],
      myId: 0,
      hostId: 0,
      car: { ...car, isDefault: this.isDefaultCar(car) },
      avatar: this.app.settings.avatar,
      sort: this.app.settings.trackSort,
      sortDesc: this.app.settings.trackSortDesc,
      bestTimes: this.bestTimes(maps, this.spLaps),
    });
    const actions: SetupActions = {
      ...this.setupBaseActions(),
      back: () => this.app.showMenu("main"),
      pickTrack: (id) => {
        const m = getMap(id);
        if (m && id !== this.app.selectedMapId) {
          this.spLaps = m.defaultLaps;
          this.spLapsMapId = id;
          this.app.selectMap(id);
        }
        this.rerender();
      },
      vote: () => undefined,
      pickMostVoted: () => undefined,
      setLaps: (n) => {
        this.spLaps = n;
        this.rerender();
      },
      setMode: (m) => {
        this.spMode = m;
        this.rerender();
      },
      setLives: (n) => {
        this.spLives = n;
        this.rerender();
      },
      setDuration: (sec) => {
        this.spDurationS = sec;
        this.rerender();
      },
      setBots: (n) => {
        this.app.updateSettings({ botCount: n });
        this.rerender();
      },
      setDifficulty: (d) => {
        this.app.updateSettings({ botDifficulty: d });
        this.rerender();
      },
      setUpgrades: (on) => {
        this.app.updateSettings({ upgrades: on });
        this.rerender();
      },
      addBot: () => {
        this.app.updateSettings({ botCount: Math.min(MAX_BOTS, botCount + 1) });
        this.rerender();
      },
      removeBot: (pos) => {
        this.app.removeBotName(pos);
        this.app.updateSettings({ botCount: Math.max(0, botCount - 1) });
        this.rerender();
      },
      carChange: (classId) => {
        this.garageSound(car.classId, classId);
        this.app.setSessionCar(classId);
        this.rerender();
      },
      setDefault: () => {
        this.app.saveDefaultCar(car.classId);
        this.rerender();
      },
      start: () => this.startSelected(selected),
      spectate: () => undefined,
      toggleMute: () => undefined,
      tutorial: () => this.startTutorial(),
      dismissTutorial: () => {
        this.app.updateSettings({ tutorialDone: true, tutorialSeenVersion: TUTORIAL_VERSION });
        this.rerender();
      },
    };
    return this.mountSetup({
      model,
      car: { ...car, isDefault: this.isDefaultCar(car) },
      chat: null,
      tutorialBanner: !this.app.settings.tutorialDone,
      actions,
    });
  }

  /** `?uifixture=<name>` (debug mode): the setup view over fake data, no server and no real settings. */
  private fixtureScreen(fx: UiFixture): HTMLElement {
    if (fx.results) return this.resultsScreen(fx.results, false);
    if (fx.garageProgress) {
      setGarageTab("upgrades");
      return this.garageScreen();
    }
    if (fx.cupPicker)
      return cupPickerScreen({
        saved: fx.cupSaved,
        hintSeen: !!fx.cupSaved,
        carClass: fx.car.classId,
        botCount: 5,
        difficulty: "medium",
        bestText: (id) => (id === "rookie" ? "Best 41 pts \u00b7 1st \u00b7 won 2 of 5" : null),
        upgrades: true,
        onUpgrades: () => undefined,
        onStart: () => undefined,
        onContinue: () => undefined,
        onBack: () => undefined,
      });
    this.lobbyShowroom = { classId: fx.car.classId, look: fx.car.look };
    const input = fx.input();
    return this.mountSetup({
      model: buildSetupModel(input),
      car: { ...fx.car, isDefault: input.car.isDefault },
      chat: fx.chat,
      tutorialBanner: fx.banner,
      notice: fx.notice,
      actions: fx.actions(() => this.rerender(), this.setupBaseActions()),
      giveHostControls: fx.mode === "host" ? (id, name) => this.hostGiveControls(id, name) : undefined,
    });
  }

  /** The garage's Upgrades tab: shown with the feature, and not in the online lobby (the server ignores tunes until WP6e). */
  private upgradesOpts(): UpgradesOpts | undefined {
    if (!featureVisible("upgrades", this.app.debug)) return undefined;
    if (this.customizing && this.app.state.kind === "lobby") return undefined;
    return {
      progress: this.fixture?.garageProgress ?? this.app.progress,
      note: this.upgradeNote,
      onBuy: (part) => {
        if (this.fixture) return; // a fixture buys nothing
        const cls = this.garageDraft?.classId ?? this.app.settings.carClass;
        const r = this.app.buyStage(cls, part);
        this.upgradeNote = r.ok
          ? `${PART_LABELS[part]} stage ${r.stage} bought`
          : r.reason === "maxed"
            ? `${PART_LABELS[part]} is maxed`
            : `Need ${formatCash(r.missing)} more cash for ${PART_LABELS[part]}`;
        this.rerender();
      },
    };
  }
  private upgradeNote: string | null = null;

  /**
   * Garage: the class, paint and style of a car with the 3D turntable behind. Every edit is saved at once as that class's look. From the
   * main menu "Save as default" makes the class the default car; from a setup screen or the lobby (`customizing`) it is the session car,
   * the footer is Back / Done and the app state stays the setup screen's.
   */
  private garageScreen(): HTMLElement {
    const custom = this.customizing;
    const draft = (this.garageDraft ??= custom
      ? { classId: this.app.sessionCar.carClass, look: this.app.sessionCar.look }
      : { classId: this.app.settings.carClass, look: this.app.lookFor(this.app.settings.carClass) });
    const back = this.button("\u2039 Back", () => this.back(), "", "back");
    let foot: HTMLElement;
    if (custom) {
      const done = this.bigButton("Done", () => this.closeCustomize(), {
        primary: true,
        fid: "done",
        sub: `${CAR_CLASS_INFO[draft.classId].name} \u00b7 saved`,
      });
      done.classList.add("start-btn");
      foot = h("footer", { class: "screen-foot screen-foot--split" }, back, done);
    } else {
      const save = this.bigButton(
        "Save as default",
        () => {
          this.saveDraft();
          this.app.saveDefaultCar(draft.classId);
          this.garageDraft = null;
          this.app.showMenu("main");
        },
        {
          primary: true,
          fid: "start",
          sub: `${CAR_CLASS_INFO[draft.classId].name} \u00b7 your car in every race`,
        },
      );
      save.classList.add("start-btn");
      foot = h("footer", { class: "screen-foot screen-foot--split" }, back, save);
    }
    return h(
      "main",
      { class: "screen screen--garage" },
      this.header(custom ? "Customize" : "Garage"),
      this.cashChip(),
      buildGarage({
        classId: draft.classId,
        look: draft.look,
        upgrades: this.upgradesOpts(),
        onDrag: (rad) => this.app.menuBackdrop?.dragYaw?.(rad),
        onChange: (classId, look, live) => {
          if (live) {
            // a drag in progress: repaint the car, keep the control; saved (and sent online) when the drag ends
            this.garageDraft = { classId, look };
            this.app.menuBackdrop?.showCar?.(classId, look);
            return;
          }
          this.garageSound(draft.classId, classId);
          if (classId !== draft.classId) {
            // another class: it shows its own saved look
            if (custom) this.app.setSessionCar(classId);
            this.garageDraft = { classId, look: this.app.lookFor(classId) };
          } else {
            if (!sameLook(look, this.app.lookFor(classId))) this.app.saveLook(classId, look); // a tab switch changes nothing
            this.garageDraft = { classId, look };
          }
          if (custom && this.app.state.kind === "lobby") this.queueOnlineCar();
          this.rerender();
        },
      }),
      foot,
    );
  }

  /** v40: the arena results table (KO / Deaths / Survived / DMG, best first). */
  private arenaStandings(result: RaceResult): HTMLElement {
    const arena = result.arena!;
    const cols = arenaResultColumns(arena.mode);
    return h(
      "table",
      { class: "standings" },
      h("thead", {}, h("tr", {}, h("th", {}, "Pos"), h("th", {}, "Driver"), ...cols.map((c) => h("th", {}, c.label)))),
      h(
        "tbody",
        {},
        ...result.standings.map((s, row) =>
          h(
            "tr",
            { class: s.isPlayer ? "stand-you" : "" },
            h("td", { class: "num" }, String(s.position)),
            h(
              "td",
              {},
              h(
                "span",
                { class: "sb-driver" },
                avatarDot(s.avatar ?? avatarForName(s.name), 24),
                h("span", {}, s.name),
              ),
              result.mostDamage === row ? h("span", { class: "badge badge--dmg" }, "Most damage") : "",
            ),
            ...arenaResultCells(arena, row).map((t) => h("td", { class: "num" }, t)),
          ),
        ),
      ),
    );
  }

  private startSelected(map: MapDefinition): void {
    const { botCount, botDifficulty } = this.app.settings;
    const car = this.app.sessionCar;
    const setup: RaceSetup = {
      mapId: map.id,
      laps: this.spLaps,
      mode: "singlePlayer",
      ...(map.arena && this.spMode !== "race"
        ? { gameMode: this.spMode, arena: { lives: this.spLives, durationS: this.spDurationS } }
        : {}),
      carClass: car.carClass,
      color: [...car.color],
      look: car.look,
      bots: { count: botCount, difficulty: botDifficulty, names: [...this.app.botNames(botCount)] },
    };
    this.app.startRace(setup).catch((e) => console.error("[menu] race failed to start", e));
  }

  private accountScreen(): HTMLElement {
    return h(
      "main",
      { class: "screen screen--panel" },
      this.header("Account", () => this.app.showMenu("main")),
      h("div", { class: "panel panel--account" }, ...this.account.screen()),
    );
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
    const gm = this.app.state.kind === "paused" ? this.app.state.setup.gameMode : undefined;
    const arenaPause = gm === "lastStanding" || gm === "koRace" ? gm : null;
    // a spectator leaves the race it watches for the lobby (still connected), never the server
    const watching = this.app.state.kind === "paused" && !!this.app.state.setup.spectator;
    return h(
      "main",
      { class: "screen screen--center" },
      h(
        "div",
        { class: "panel panel--narrow", role: "dialog", "aria-modal": "true", "aria-labelledby": "pause-title" },
        h("h2", { class: "dialog-title", id: "pause-title" }, online ? "Menu" : "Paused"),
        arenaPause
          ? h(
              "p",
              { class: "hint hint--top hint--rules" },
              arenaPause === "koRace"
                ? "KO race: most KOs when the clock runs out wins."
                : "Last car standing: lose all your lives and you are out.",
            )
          : null,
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
          this.app.canEndRace
            ? this.bigButton("End race", () => this.app.endRace(), {
                fid: "end-race",
                sub: "Place the bots by progress",
              })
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
            : this.app.state.kind === "paused" && this.app.state.setup.cup
              ? // Grand Prix: the run is saved after every scored race; a race the player has not finished is not kept
                this.bigButton("Leave cup", () => this.app.quitToMenu(), {
                  fid: "leave-cup",
                  sub: "Continue it from the main menu",
                })
              : this.bigButton(online ? "Leave Race" : "Quit to Menu", () => this.app.quitToMenu()),
        ),
      ),
    );
  }

  private resultsScreen(result: RaceResult, online: boolean): HTMLElement {
    // Grand Prix: a cup's results have no automatic next race, no Restart (the race is already scored: it would not count) and
    // "Leave cup" instead of Back to Menu while races are left. The run is saved after every race.
    const cupActions = !online && result.cup ? cupResultsActions(result.cup.run) : null;
    const next = online ? null : cupActions ? (cupActions.next ? {} : null) : this.app.nextRaceSetup();
    // the button that goes on: drawn as the primary one, and focused when the screen opens
    const primary = resultsPrimary({ online, next: next !== null, cupOver: cupActions?.playAgain === true });
    const action = (fid: ResultsButton, label: string, onClick: () => void): HTMLButtonElement =>
      this.button(label, onClick, fid === primary ? "btn--primary" : "", fid, { autofocus: fid === primary });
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
        h(
          "td",
          {},
          h("span", { class: "sb-driver" }, avatarDot(s.avatar ?? avatarForName(s.name), 24), h("span", {}, s.name)),
          result.mostDamage === row ? h("span", { class: "badge badge--dmg" }, "Most damage") : "",
        ),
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
    const raced = resultsUpgradesCar(result, {
      online,
      featureOn: featureVisible("upgrades", this.app.debug),
      sessionCar: this.app.sessionCar.carClass,
    });
    const side = renderResultsPanels(result, {
      online,
      openUpgrades: raced
        ? () => {
            this.app.cancelNextRace();
            setGarageTab("upgrades");
            // the garage opens on the raced car (the default car changes only with "Save as default")
            this.garageDraft = { classId: raced, look: this.app.lookFor(raced) };
            this.app.showMenu("garage");
          }
        : undefined,
    });
    return h(
      "main",
      { class: "screen screen--center" },
      h(
        "div",
        {
          class: side.length ? "panel panel--results panel--results-side" : "panel panel--results",
          role: "dialog",
          "aria-modal": "true",
          "aria-labelledby": "results-title",
        },
        h("h2", { class: "dialog-title", id: "results-title" }, result.arena ? "Match over" : "Race complete"),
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
                : result.arena
                  ? "Result"
                  : "Total time",
            ),
            result.arena
              ? h("span", { class: "result-meta" }, arenaHeadline(result.arena, result.standings[0]?.name ?? null))
              : h("span", { class: "result-time-value" }, formatTime(result.totalTime)),
            h(
              "span",
              { class: "result-meta" },
              `${map?.name ?? result.mapId} · ${result.arena ? (result.arena.mode === "koRace" ? "KO race" : "Last car standing") : `${result.laps} ${result.laps === 1 ? "lap" : "laps"}`}${result.carClass ? ` · ${CAR_CLASS_INFO[result.carClass].name}` : ""}`,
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
          { class: side.length ? "results-body has-side" : "results-body" },
          h(
            "div",
            { class: "results-tables" },
            result.arena
              ? this.arenaStandings(result)
              : h(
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
          side.length ? h("aside", { class: "results-side", "aria-label": "Rewards" }, ...side) : null,
        ),
        h(
          "div",
          { class: "row-actions" },
          online
            ? action("lobby", "Back to Lobby", () => this.app.backToLobby())
            : next
              ? action("next", "Next race", () => this.startNextRace())
              : null,
          online ? this.resultsCountdown() : this.nextRaceCountdown(),
          next && this.app.nextRaceAt
            ? this.button(
                "Stay",
                () => {
                  this.app.cancelNextRace();
                  this.render(this.app.state, true);
                  this.root.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true }); // Stay is gone
                },
                "btn--ghost",
                "stay",
              )
            : null,
          cupActions?.playAgain && result.cup
            ? action(
                "play-again",
                "Play again",
                () =>
                  void this.app
                    .startCup(...cupReplayArgs(result.cup!.run))
                    .catch((e) => console.error("[menu] cup failed to start", e)),
              )
            : null,
          online || cupActions ? null : action("restart", "Restart", () => this.restart()),
          this.button(
            online ? "Leave" : (cupActions?.leaveLabel ?? "Back to Menu"),
            () => this.app.quitToMenu(),
            cupActions?.leavePrimary && !cupActions.playAgain ? "btn--primary" : "",
            "menu",
          ),
        ),
      ),
    );
  }

  /** Online results: "Back to the lobby in N s" (App returns by itself at app.resultsToLobbyAt). Ticks while connected. */
  private resultsCountdown(): HTMLElement | null {
    const at = this.app.resultsToLobbyAt;
    if (!at) return null;
    const el = h("span", { class: "results-countdown", role: "timer", "aria-live": "off" });
    const tick = (): void => {
      const left = Math.max(0, Math.ceil((at - performance.now()) / 1000));
      // v0.48: the server starts the next race by itself on the lobby's map (votes can still move it there)
      const net = this.app.net;
      const next = net?.nextRaceAt && net.lobby ? getMap(net.lobby.mapId)?.name : undefined;
      el.textContent = `Back to the lobby in ${left} s${next ? ` · Next: ${next}` : ""}`;
      if (left > 0 && (el.isConnected || !el.parentNode)) setTimeout(tick, 250);
    };
    tick();
    return el;
  }

  /** Offline results: "Next: <map> in N s" (App starts it by itself at app.nextRaceAt; Stay cancels). Ticks while shown. */
  private nextRaceCountdown(): HTMLElement | null {
    const at = this.app.nextRaceAt;
    const next = this.app.nextRaceSetup();
    if (!at || !next) return null;
    const name = getMap(next.mapId)?.name ?? next.mapId;
    const el = h("span", { class: "results-countdown", role: "timer", "aria-live": "off" });
    const tick = (): void => {
      const left = Math.max(0, Math.ceil((at - performance.now()) / 1000));
      el.textContent = `Next: ${name} in ${left} s`;
      if (left > 0 && (el.isConnected || !el.parentNode)) setTimeout(tick, 250);
    };
    tick();
    return el;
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
    if (this.fixture) {
      this.setup?.closeDrawer(); // Back / Leave do nothing on a fixture
      return;
    }
    if (this.customizing) return this.closeCustomize(); // Escape / pad B / Back: the same as Done
    const s = this.app.state;
    if (s.kind === "lobby" && this.hostConfirmId !== null) {
      this.hostConfirmId = null; // Escape / pad Back answers the hand-over question with Cancel, it does not leave
      this.render(s, true);
    } else if ((s.kind === "lobby" || (s.kind === "menu" && s.screen === "singlePlayer")) && this.setup?.closeDrawer())
      return; // an open popover (avatar picker, row menu) or the chat drawer closes first
    else if (s.kind === "lobby") this.app.leaveOnline();
    else if (s.kind === "loading") this.app.cancelLoading();
    else if (s.kind === "menu" && s.screen === "main" && this.creditsOpen) this.closeCredits();
    else if (s.kind === "menu" && s.screen === "main" && this.releaseNotesOpen) this.closeReleaseNotes();
    else if (s.kind === "menu" && s.screen === "multiplayer" && this.connecting) return;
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
    if (keyCaptureActive()) return; // Settings > Controls waits for a new key (keyCapture.ts takes this press)
    const t = e.target as HTMLElement | null;
    if (t?.closest?.(".sandbox-panel")) return; // the sandbox panel stays usable under the pause overlay
    // the chat input owns its keys: typing, Enter sends, Esc leaves the field (never Back), no menu navigation
    if (t?.classList?.contains("rs-chat-input")) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) this.setup?.blurChat();
        return;
      }
      // let the key reach the input (a capture-phase stopPropagation here would swallow its Enter-sends handler); the
      // input's own keydown stops it from bubbling on to the game / other window listeners (chatPanel.ts)
      if (e.key !== "Tab") return;
    }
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
    if (
      this.afterRace &&
      (e.key === "Enter" || e.code === "Space") &&
      !this.confirmGuard.down(e.repeat, performance.now())
    ) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const dir = ARROWS[e.key];
    // the track rail: up / down move the selection (host / offline) or the focus (guest) row by row
    if ((dir === "up" || dir === "down") && t?.closest?.(".rs-rail-list") && this.setup) {
      e.preventDefault();
      e.stopPropagation();
      this.root.classList.add("using-nav");
      this.setup.railStep(dir === "down" ? 1 : -1);
      return;
    }
    // left / right from a rail row or the car arrows jump between the columns
    if ((dir === "left" || dir === "right") && this.setup?.columnMove(dir)) {
      e.preventDefault();
      e.stopPropagation();
      this.root.classList.add("using-nav");
      return;
    }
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

  /** The screens that open by themselves when a race ends: the driver's hands are still on the controls. */
  private get afterRace(): boolean {
    const kind = this.app.state.kind;
    return kind === "results" || kind === "tutorialDone";
  }

  /** A button acts on Space when the key comes up: not on the one held since the race. */
  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (!this.visible || !this.afterRace || e.code !== "Space") return;
    if (!this.confirmGuard.up()) e.preventDefault();
  };

  // ------------------------------------------------------------------ gamepad

  private readonly padButtons: boolean[] = [];
  private readonly padAxes: number[] = [];
  private readonly padSnap: PadSnapshot = { buttons: this.padButtons, axes: this.padAxes };

  private readonly padLoop = (): void => {
    this.rafId = requestAnimationFrame(this.padLoop);
    if (!this.visible) return;
    const pad = typeof navigator.getGamepads === "function" ? sharedPadGate().first(navigator.getGamepads()) : null;
    let snap: PadSnapshot | null = null;
    if (pad) {
      // the scratch arrays are refilled in place: no allocation per poll
      const buttons = this.padButtons;
      const axes = this.padAxes;
      buttons.length = pad.buttons.length;
      for (let i = 0; i < buttons.length; i++) buttons[i] = pad.buttons[i]!.pressed;
      axes.length = pad.axes.length;
      for (let i = 0; i < axes.length; i++) axes[i] = sharedPadGate().axis(pad, i);
      snap = this.padSnap;
    }
    for (const a of this.padNav.update(snap, performance.now())) this.onPadAction(a);
  };

  private onPadAction(a: PadAction): void {
    this.root.classList.add("using-nav");
    // a race that just finished may still have the drift/throttle buttons held
    if (this.afterRace && performance.now() - this.shownAt < RESULTS_GUARD_MS) return;
    const active = document.activeElement as HTMLElement | null;
    // the chat input owns the keyboard: only B (back) leaves it, no pad navigation while typing
    if (this.setup?.chatInputFocused()) {
      if (a === "back") this.setup.blurChat();
      return;
    }
    if (a === "back") return this.back();
    if (a === "view") {
      this.setup?.focusChat();
      return;
    }
    if ((a === "left" || a === "right") && this.setup?.columnMove(a)) return;
    if (a === "prev" || a === "next") {
      this.setup?.bumper(a === "next" ? 1 : -1);
      return;
    }
    if ((a === "up" || a === "down") && active?.closest?.(".rs-rail-list") && this.setup) {
      this.setup.railStep(a === "down" ? 1 : -1);
      return;
    }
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
