// App: owns the engine render loop, the AppState machine (pure reducer in appStateMachine.ts),
// user settings and the window.__game debug wiring. One RaceSession exists at a time.
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { formatResults, runScenarios } from "../debug/scenarios";
import { DEFAULT_MAP_ID, getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { AssetLibrary } from "../assets/AssetLibrary";
import type { DebugApi } from "../types";
import { DEFAULT_SETTINGS } from "./AppState";
import type { AppState, MenuScreen, RaceSetup, UserSettings } from "./AppState";
import { transition } from "./appStateMachine";
import type { AppEvent } from "./appStateMachine";
import { loadSettings, resolveGraphics, saveSettings } from "./Settings";
import { memoryStore, submitResult } from "./Records";
import type { KeyValueStore } from "./Records";

export interface AppOptions {
  engine: AbstractEngine;
  canvas: HTMLCanvasElement;
  /** Debug ?off= flags (see applyOffFlags). */
  offFlags?: readonly string[];
  /** Race this map straight away (?map=<id>); default: settings.lastMapId, else the test oval. */
  initialMapId?: string;
  /** Boot straight into a race instead of the menu (?race / ?map=<id>). Default false. */
  skipMenu?: boolean;
  /** Settings already loaded by the caller (main reads the renderer setting before the engine). */
  settings?: UserSettings;
}

/**
 * Hook for a 3D menu backdrop (orbit camera over the selected map). App calls `show(mapId)` when
 * the menu is entered and whenever the selected map changes, and `hide()` when leaving the menu
 * (race load, quit...). While a backdrop is set the menu UI leaves its CSS background transparent.
 */
export interface MenuBackdrop {
  show(mapId: string): void;
  /** Must free everything synchronously (the race scene is created right after). */
  hide(): void;
  /** Called by the render loop while in the menu; returns true when it drew a frame. */
  frame?(dt: number): boolean;
}

/** Gamepad "Start" in the standard mapping. */
const GAMEPAD_START = 9;

export type GameWindowApi = Partial<DebugApi> & {
  app: App;
  scene?: RaceSession["scene"];
  runScenarios?: (filter?: string) => ReturnType<typeof runScenarios>;
  formatResults?: typeof formatResults;
  renderNow?: () => void;
};

const fallbackStore = memoryStore();

/** localStorage for personal records; an in-memory store when it is unavailable (privacy modes). */
function recordStore(): KeyValueStore {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    /* access can throw */
  }
  return fallbackStore;
}

export class App {
  static async create(opts: AppOptions): Promise<App> {
    const app = new App(opts);
    await app.boot(opts);
    return app;
  }

  private _state: AppState = { kind: "boot" };
  private _settings: UserSettings;
  private _session: RaceSession | null = null;
  private readonly engine: AbstractEngine;
  private readonly canvas: HTMLCanvasElement;
  private assets: Promise<AssetLibrary> | null = null;
  private canvasShown = true;
  private readonly offFlags: readonly string[];
  private readonly listeners = new Set<(s: AppState) => void>();
  private raceToken = 0; // invalidates a race load that was superseded
  private prevGamepadStart = false;
  private _selectedMapId: string;
  private backdrop: MenuBackdrop | null = null;
  private readonly settingsListeners = new Set<(s: UserSettings) => void>();
  private readonly mapListeners = new Set<(id: string) => void>();
  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === "Escape" && !e.repeat) this.togglePause();
  };

  private constructor(opts: AppOptions) {
    this.engine = opts.engine;
    this.canvas = opts.canvas;
    this.offFlags = opts.offFlags ?? [];
    this._settings = opts.settings ?? loadSettings();
    this._selectedMapId = (getMap(this._settings.lastMapId) ?? getMap(DEFAULT_MAP_ID)!).id;
  }

  get state(): AppState {
    return this._state;
  }
  get settings(): UserSettings {
    return this._settings;
  }
  /** Debug. */
  get session(): RaceSession | null {
    return this._session;
  }

  /** Map highlighted in the single player menu (persisted as lastMapId when a race starts). */
  get selectedMapId(): string {
    return this._selectedMapId;
  }
  /** Debug. */
  get menuBackdrop(): MenuBackdrop | null {
    return this.backdrop;
  }
  /** True while a MenuBackdrop is installed (the menu UI then keeps its background transparent). */
  get hasMenuBackdrop(): boolean {
    return this.backdrop !== null;
  }

  selectMap(id: string): void {
    if (!getMap(id) || id === this._selectedMapId) return;
    this._selectedMapId = id;
    for (const cb of [...this.mapListeners]) cb(id);
    if (this._state.kind === "menu") this.backdrop?.show(id);
  }

  onSelectedMapChange(cb: (id: string) => void): () => void {
    this.mapListeners.add(cb);
    return () => this.mapListeners.delete(cb);
  }

  setMenuBackdrop(backdrop: MenuBackdrop | null): void {
    this.backdrop?.hide();
    this.backdrop = backdrop;
    if (backdrop && this._state.kind === "menu") backdrop.show(this._selectedMapId);
  }

  onStateChange(cb: (s: AppState) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  // ------------------------------------------------------------------ boot / loop

  private async boot(opts: AppOptions): Promise<void> {
    window.addEventListener("keydown", this.onKeyDown);
    this.engine.runRenderLoop(() => this.frame());
    this.wireWindow();
    if (opts.skipMenu ?? false) {
      const wanted = opts.initialMapId ?? this._settings.lastMapId;
      const map = getMap(wanted) ?? getMap(DEFAULT_MAP_ID)!;
      if (map.id !== wanted) console.warn(`[App] unknown map "${wanted}", using "${map.id}"`);
      await this.startRace({ mapId: map.id, laps: this._settings.lastLaps, mode: "singlePlayer" });
    } else {
      this.showMenu();
    }
  }

  private frame(): void {
    this.pollGamepad();
    const dt = Math.min(this.engine.getDeltaTime() / 1000, 0.1);
    let drew = false;
    if (this._session) {
      this._session.frame(dt);
      drew = true;
    } else if (this._state.kind === "menu") {
      drew = this.backdrop?.frame?.(dt) ?? false;
    }
    // Nothing rendered (menu without a ready backdrop, loading): hide the canvas so it can never
    // show the last frame of a previous scene.
    this.setCanvasShown(drew);
  }

  private setCanvasShown(shown: boolean): void {
    if (shown === this.canvasShown) return;
    this.canvasShown = shown;
    this.canvas.style.visibility = shown ? "" : "hidden";
  }

  /** Asset cache shared by race sessions and the menu backdrop (loaded lazily: it pulls in the glTF loaders). */
  getAssets(): Promise<AssetLibrary> {
    this.assets ??= import("../assets/AssetLibrary").then((m) => new m.AssetLibrary());
    return this.assets;
  }

  private pollGamepad(): void {
    if (typeof navigator === "undefined" || !navigator.getGamepads) return;
    const pad = [...navigator.getGamepads()].find((g) => g?.connected);
    const down = !!pad?.buttons[GAMEPAD_START]?.pressed;
    if (down && !this.prevGamepadStart) this.togglePause();
    this.prevGamepadStart = down;
  }

  // ------------------------------------------------------------------ state

  private dispatch(event: AppEvent): void {
    const next = transition(this._state, event);
    if (next === this._state) return;
    const wasMenu = this._state.kind === "menu";
    this._state = next;
    if (next.kind === "menu" && !wasMenu) this.backdrop?.show(this._selectedMapId);
    else if (next.kind !== "menu" && wasMenu) this.backdrop?.hide();
    console.info("[App] state:", next.kind, "screen" in next ? next.screen : "");
    for (const cb of [...this.listeners]) cb(next);
  }

  private togglePause(): void {
    if (this._state.kind === "race") this.pause();
    else if (this._state.kind === "paused") this.resume();
  }

  showMenu(screen: MenuScreen = "main"): void {
    this.raceToken++;
    this.disposeSession();
    this.dispatch({ type: "showMenu", screen });
  }

  async startRace(setup: RaceSetup): Promise<void> {
    const token = ++this.raceToken;
    this.disposeSession();
    if (getMap(setup.mapId)) this._selectedMapId = setup.mapId;
    this.dispatch({ type: "startRace", setup });
    this.updateSettings({ lastMapId: setup.mapId, lastLaps: setup.laps });

    const map = getMap(setup.mapId);
    if (!map) {
      this.dispatch({ type: "loadFailed" });
      throw new Error(`Unknown map "${setup.mapId}"`);
    }
    let session: RaceSession;
    try {
      session = await RaceSession.create({
        engine: this.engine,
        map,
        graphics: resolveGraphics(this._settings, this.offFlags),
        laps: setup.laps,
        assets: await this.getAssets(),
      });
    } catch (e) {
      if (token === this.raceToken) this.dispatch({ type: "loadFailed" });
      throw e;
    }
    if (token !== this.raceToken) {
      session.dispose(); // superseded while loading
      return;
    }
    this._session = session;
    session.onFinished.add((result) => {
      result.record = submitResult(recordStore(), result);
      this.dispatch({ type: "finish", result });
    });
    this.wireWindow();
    this.dispatch({ type: "raceReady" });
  }

  pause(): void {
    if (this._state.kind !== "race") return;
    this._session?.setPaused(true);
    this.dispatch({ type: "pause" });
  }

  resume(): void {
    if (this._state.kind !== "paused") return;
    this._session?.setPaused(false);
    this.dispatch({ type: "resume" });
  }

  openPauseSettings(): void {
    this.dispatch({ type: "openPauseSettings" });
  }

  closePauseSettings(): void {
    this.dispatch({ type: "closePauseSettings" });
  }

  async restart(): Promise<void> {
    const s = this._state;
    if (s.kind !== "race" && s.kind !== "paused" && s.kind !== "results" && s.kind !== "loading") return;
    await this.startRace(s.setup);
  }

  quitToMenu(): void {
    this.raceToken++;
    this.disposeSession();
    this.dispatch({ type: "quit" });
  }

  onSettingsChange(cb: (s: UserSettings) => void): () => void {
    this.settingsListeners.add(cb);
    return () => this.settingsListeners.delete(cb);
  }

  updateSettings(patch: Partial<UserSettings>): void {
    this._settings = { ...this._settings, ...patch, version: DEFAULT_SETTINGS.version };
    saveSettings(this._settings);
    for (const cb of [...this.settingsListeners]) cb(this._settings);
  }

  // ------------------------------------------------------------------ session / debug

  private disposeSession(): void {
    this._session?.dispose();
    this._session = null;
    this.wireWindow();
  }

  /** window.__game = current session's DebugApi + runScenarios, formatResults, scene, renderNow, app. */
  private wireWindow(): void {
    if (typeof window === "undefined") return;
    const session = this._session;
    const api: GameWindowApi = session
      ? Object.assign(session.debug, {
          runScenarios: (filter?: string) => runScenarios(session.debug, filter),
          formatResults,
          scene: session.scene,
          /** Runs one render frame now (the pane may be hidden and requestAnimationFrame throttled). */
          renderNow: () => {
            session.renderNow();
            this.setCanvasShown(true); // a hidden pane drives frames by hand, bypassing the render loop
          },
          app: this,
        })
      : { app: this };
    (window as unknown as { __game: GameWindowApi }).__game = api;
  }
}
