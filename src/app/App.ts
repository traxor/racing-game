// App: owns the engine render loop, the AppState machine (pure reducer in appStateMachine.ts),
// user settings and the window.__game debug wiring. One RaceSession exists at a time.
import { removeBotNameAt, shuffleDriverNames, syncBotNames } from "../race/botNames";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { sanitizeAvatar } from "../race/avatars";
import { cloneLook, lookForClass } from "../vehicle/carLook";
import type { CarLook } from "../vehicle/carLook";
import type { AppAudio, AppAudioStats } from "../audio/AppAudio";
import type { formatResults, runScenarios } from "../debug/scenarios";
import type { PerfCounterReport, PerfCounters } from "../debug/perfCounters";
import type { PerfSweepOptions, PerfSweepResult } from "../debug/perfSweep";
import type { BenchmarkResult, PassTiming } from "../debug/benchmark";
import { sharedPadGate } from "../input/padGate";
import { RumbleDriver, browserRumbleEnv } from "../input/rumbleDriver";
import { selectionAfterStart } from "./mapSelection";
import { DEFAULT_MAP_ID, MAPS, TUTORIAL_MAP_ID, getMap, menuMaps } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { dealBots } from "../race/botField";
import {
  applyRace,
  cupBotCount,
  cupHasOpponents,
  cupSetupFor,
  cupUpgrades,
  isCupDone,
  newCupRun,
  playerPlace,
} from "../race/cup";
import type { CupRun } from "../race/cup";
import { getCup } from "../race/cups";
import { clearCupRun, cupHintSeen, loadCupRun, finishCup, markCupHintSeen, saveCupRun } from "./cupStore";
import type { AssetLibrary } from "../assets/AssetLibrary";
import { commonAssets, mapAssets } from "../assets/mapAssets";
import { Prefetcher } from "../assets/Prefetcher";
import type { PrefetchStats } from "../assets/Prefetcher";
import type { BotDifficulty } from "../ai/types";
import { Input } from "../input/Input";
import { sharedResetConfirm } from "../input/resetConfirm";
import { UI_PAD_BINDINGS } from "../input/bindings";
import { keysFor } from "../input/keymap";
import type { PadInput } from "../input/bindings";
import { Scoreboard } from "../ui/hud/Scoreboard";
import { TUNING } from "../config/tuning";
import { nextMapId } from "../race/raceEnd";
import { IdleWarningOverlay } from "../ui/hud/IdleWarningOverlay";
import { idleWarningText } from "../race/idleWarning";
import { SliceCancelled } from "../core/slicing";
import { NetClient, isConnectCancelled } from "../net/NetClient";
import type { NetStats } from "../net/NetClient";
import type { ChatLine } from "../net/protocol";
import { LagTransport, WebSocketTransport } from "../net/Transport";
import type { BrowserOnlineTarget } from "../sandbox/BrowserOnlineTarget";
import type { LagOptions, Transport } from "../net/Transport";
import type { DebugApi, InputState, RacerSpec } from "../types";
import { DEFAULT_RACERS } from "../types";
import { DEFAULT_CAR_CLASS, isCarClassId } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { isArenaMode } from "../arena/arenaSetup";
import { DEFAULT_SETTINGS } from "./AppState";
import type { AppState, MenuScreen, RaceResult, RaceSetup, SandboxSetup, UserSettings } from "./AppState";
import { isOnlineSetup, setupOf, transition } from "./appStateMachine";
import type { SandboxController } from "./SandboxController";
import type { AppEvent } from "./appStateMachine";
import { applyLiveSettings } from "./liveSettings";
import { accountSync } from "./accountSync";
import { guestStore, playerStore } from "./playerStore";
import { getGpuProfile, loadSettings, resolveGraphics, saveSettings } from "./Settings";
import { gpuDeviceLost, gpuErrorCount, gpuErrorMessages } from "./gpuHealth";
import { gpuKey, withWorkaround } from "./gpuQuirks";
import type { GpuProfile } from "./gpuQuirks";
import { nextFallback } from "./gpuFallback";
import { showGpuNotice } from "./gpuNotice";
import { FrameClock } from "./FrameClock";
import { FrameLimiter } from "./mobilePerf";
import { FramePacer } from "./framePacer";
import { FrameStamp } from "./frameStamp";
import { FpsMeter } from "./fpsMeter";
import { DynamicResolution } from "./dynamicResolution";
import { LoadProfiler } from "./LoadProfiler";
import type { LoadProgress, LoadReport, LoadSink } from "./LoadProfiler";
import { runLoadProbe } from "./loadProbe";
import type { LoadProbeOptions, LoadProbeReport } from "./loadProbe";
import { cupRecordKey, getCupRecord, getRecord, recordKey, submitResult } from "./Records";
import type { CupRecord } from "./Records";
import { awardCash as awardCashTo, buyStage as buyStageIn, readProgress, tuneOf } from "./Progress";
import type { BuyResult } from "./Progress";
import type { TunePart } from "../vehicle/carTune";
import { featureVisible } from "./featurePreview";
import { STOCK_TUNE, isStockTune } from "../vehicle/carTune";
import type { Progress } from "./Progress";
import { arenaCashKey, earningsForResult, raceCashKey, nextRaceStamp } from "./raceCash";
import type { RaceCashContext } from "./raceCash";
import type { CashReceipt, EarningLine } from "../race/earnings";
import { enableTouchControls, sharedTouchControls } from "../input/TouchControls";
import { sharedInputDevice } from "../input/InputDevice";
import { TUTORIAL_VERSION } from "../tutorial/script";
import type { TutorialRun } from "../tutorial/script";
import { TutorialOverlay } from "../ui/hud/TutorialOverlay";
import type { TouchSettings } from "./AppState";
import { devLog } from "./devLog";

/** The dev modules, loaded with a dynamic import() only in debug mode (they stay out of the player's bundle). */
interface DebugModules {
  scenarios: typeof import("../debug/scenarios");
  benchmark: typeof import("../debug/benchmark");
  perfCounters: typeof import("../debug/perfCounters");
  perfSweep: typeof import("../debug/perfSweep");
}

export interface AppOptions {
  /** Debug mode, resolved once by main.ts (app/debugMode.ts); read as `app.debug`. Default false. */
  debug?: boolean;
  engine: AbstractEngine;
  canvas: HTMLCanvasElement;
  /** Debug ?off= flags (see applyOffFlags). */
  offFlags?: readonly string[];
  /** Race this map straight away (?map=<id>); default: settings.lastMapId, else the test oval. */
  initialMapId?: string;
  /** Car class of the boot race (?car=<class>); unknown ids are ignored. Not stored in the settings. */
  initialCarClass?: string;
  /** Boot straight into a race instead of the menu (?race / ?map=<id>). Default false. */
  skipMenu?: boolean;
  /** Boot straight into the tutorial (?tutorial; not debug-only). Wins over skipMenu. */
  tutorial?: boolean;
  /** Debug (?racers=N): the racers of every race (default: one local racer). */
  racers?: readonly RacerSpec[];
  /** Settings already loaded by the caller (main reads the renderer setting before the engine). */
  settings?: UserSettings;
  /** Connect straight into an online lobby (?server=&name=). */
  online?: OnlineBoot;
  /** Simulated network conditions for every online connection (?lag=&jitter=&loss=). */
  lag?: LagOptions;
  /** Debug (?autodrive): online races send the autopilot's input instead of the keyboard. */
  autodrive?: boolean;
  /** Online own-car prediction (v20): default on; ?predict=0 (debug) turns it off to compare with the plain replica. */
  predict?: boolean;
  /** Online prediction: how many of the nearest remote cars are simulated forward (main.ts: fewer on phones, mobilePerf.nearCarLimit). */
  nearCars?: number;
  /** Debug (?autostart): the host starts the race as soon as two players are in the lobby. */
  autostart?: boolean;
  /** Boot straight into the debug sandbox (?sandbox, ?sandbox=<name>). */
  sandbox?: SandboxSetup;
  /** Resolved touch mode (main.ts: ?touch flag, then settings.touch.mode, then detection). Not a global. */
  touch?: boolean;
  /** Browser audio (main.ts builds it; absent with ?off=audio and in tools): volumes, menu sounds, music, race sounds. */
  audio?: AppAudio;
}

export interface OnlineBoot {
  url: string;
  name: string;
}

/** Settings sliders fire continuously; the running race rebuilds its graphics this long after the last change. */
const GRAPHICS_APPLY_DEBOUNCE_MS = 250;

/** Online: the longest the loading screen waits for the server's race to start after our own load is done, ms. */
const WAIT_FOR_PLAYERS_MS = 20000;

/** Shown on the main menu when an offline race could not be built. */
const LOAD_FAILED_MESSAGE = "The race could not be loaded. Check your connection and try again.";

const NEUTRAL: InputState = {
  throttle: 0,
  brake: 0,
  steer: 0,
  drift: false,
  useItem: false,
  useSecondary: false,
  useFront: false,
  lookBack: false,
  reset: false,
};

/**
 * Hook for a 3D menu backdrop (orbit camera over the selected map). App calls `show(mapId)` when
 * the menu is entered and whenever the selected map changes, and `hide()` when leaving the menu
 * (race load, quit...). While a backdrop is set the menu UI leaves its CSS background transparent.
 */
export interface MenuBackdrop {
  /** Entering the menu: shows this map until hide(). */
  show(mapId: string): void;
  /** Must free everything synchronously (the race scene is created right after). */
  hide(): void;
  /** Garage preview: a turntable car on the map's start (class change rebuilds it, colour change repaints it). Idempotent. */
  showCar?(classId: CarClassId, look: CarLook): void;
  /**
   * Where on screen the turntable car must fit (the online lobby's stage between its panels), as fractions of the
   * canvas width: the stage's centre and width. null: the garage framing (centred, panels at the sides).
   */
  frameCar?(frame: { centerX: number; width: number; centerY?: number } | null): void;
  /** Garage drag-to-rotate: turns the car by `deltaRad` and pauses the auto-spin for a moment. */
  dragYaw?(deltaRad: number): void;
  /** Back to the flyover. */
  hideCar?(): void;
  /** Called by the render loop while in the menu; returns true when it drew a frame. */
  frame?(dt: number): boolean;
  /** Debug (loadProbe): map of the scene being shown, and whether another one is being built behind it. */
  readonly readyMapId?: string | null;
  readonly busy?: boolean;
  /** Debug: estimated memory of the shown scene. */
  memoryReport?(): readonly unknown[];
}

/** Gamepad "Start" in the standard mapping. */
const GAMEPAD_START = 9;

export interface DynResInfo {
  enabled: boolean;
  scale: number;
  budgetMs: number;
  medianMs: number;
  lastChange: number | null;
}

/** Frame pacer state (app/framePacer.ts): `divisor` 1 = every refresh, 2 = every second one, ... */
export interface PacerInfo {
  enabled: boolean;
  divisor: number;
  refreshHz: number;
  missShare: number;
  probeWaitS: number;
}

export type GameWindowApi = Partial<DebugApi> & {
  app: App;
  scene?: RaceSession["scene"];
  runScenarios?: (filter?: string) => ReturnType<typeof runScenarios>;
  formatResults?: typeof formatResults;
  renderNow?: () => void;
  /** Browser frame benchmark: autopilot drives for `seconds`, returns fps / draw calls (src/debug/benchmark.ts). */
  benchmark?: (seconds?: number) => Promise<BenchmarkResult>;
  /** CPU ms per frame per render pass, autopilot driving (src/debug/benchmark.ts passTimes). */
  passTimes?: (seconds?: number) => Promise<PassTiming[]>;
  /** Dynamic resolution governor state (app/dynamicResolution.ts). `lastChange`: governor seconds, null = never. */
  dynRes?: () => DynResInfo;
  /** Frame pacer state (app/framePacer.ts). */
  pacer?: () => PacerInfo;
  /** The online client while connected. */
  net?: NetClient;
  /** The last race load: phases, long tasks, the first frames (src/app/LoadProfiler.ts). */
  loadProfile?: () => LoadReport;
  /** In-page loading benchmark: menu map switches, race loads, a restart (src/app/loadProbe.ts). */
  loadProbe?: (opts?: LoadProbeOptions) => Promise<LoadProbeReport>;
  /** Prefetcher counters: queued / active / done / failed / bytes / paused (src/assets/Prefetcher.ts). */
  prefetchStats?: () => PrefetchStats;
  /** Audio system counters (context state, voices, buffers, engine voices, music); null with ?off=audio. */
  audioStats?: () => AppAudioStats | null;
  /** First-use counters since raceReady (shader compiles, new materials, cue renders, long tasks, frame outliers);
   *  "reset" restarts them. null before a race is ready (src/debug/perfCounters.ts). */
  perfCounters?: (action?: "reset") => PerfCounterReport | null;
  /** Loads every map in turn and measures it: a table like docs/PLAN-v9-performance.md section 0 (src/debug/perfSweep.ts). */
  perfSweep?: (opts?: PerfSweepOptions) => Promise<PerfSweepResult>;
  /** The GPU profile this page runs on (app/gpuQuirks.ts; `?gpu=<vendor>/<architecture>` overrides vendor / architecture). */
  gpuInfo?: () => GpuProfile | null;
};

export class App {
  static async create(opts: AppOptions): Promise<App> {
    const app = new App(opts);
    await app.boot(opts);
    return app;
  }

  private _state: AppState = { kind: "boot" };
  private _settings: UserSettings;
  /** Browser audio; null with ?off=audio (every use is optional). */
  readonly audio: AppAudio | null;
  private readonly frameClock = new FrameClock();
  private readonly frameLimiter = new FrameLimiter();
  private readonly pacer = new FramePacer();
  private readonly frameStamp = new FrameStamp();
  private pacerSession: object | null = null;
  /** The HUD's FPS readout: drawn race frames only (Babylon's getFps counts the skipped callbacks too). */
  private readonly fpsMeter = new FpsMeter();
  private fpsSession: object | null = null;
  /** CPU work time (s) of the last drawn frame, for the pacer and the dynamic resolution governor. */
  private lastWorkS = 0;
  /** Visual-only resolution governor (app/dynamicResolution.ts); fed in frameBody, applied through the session. */
  private readonly dynRes = new DynamicResolution({ upRatio: 1.05 });
  private dynResSession: object | null = null;
  private _session: RaceSession | null = null;
  /** WebGPU error count when the current race load began (errors during the load count as a broken start). */
  private gpuErrBase = 0;
  /** The broken-frame fallback ran in this page load: it never runs twice (a false positive cannot loop). */
  private gpuFallbackUsed = false;
  /** Debug first-use counters of the current race, started at raceReady (window.__game.perfCounters). */
  private perfCountersHook: PerfCounters | null = null;
  /** Debug mode (see AppOptions.debug). */
  private readonly _debug: boolean;
  /** Loaded at the start of boot in debug mode, null otherwise. */
  private debugMods: DebugModules | null = null;
  /** Phases, progress and long tasks of the latest race load (the loading screen listens via onLoadProgress). */
  readonly loadProfiler = new LoadProfiler();
  private readonly engine: AbstractEngine;
  private readonly canvas: HTMLCanvasElement;
  private assets: Promise<AssetLibrary> | null = null;
  /** Background download of map assets (browser only; a no-op headless). */
  private readonly prefetcher = new Prefetcher({ getAssets: () => this.getAssets() });
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private canvasShown = true;
  private readonly offFlags: readonly string[];
  private readonly listeners = new Set<(s: AppState) => void>();
  private readonly racersOpt: readonly RacerSpec[] | undefined;
  private raceToken = 0; // invalidates a race load that was superseded
  private prevGamepadStart = false;
  private _selectedMapId: string;
  private _sessionCar: CarClassId | null = null;
  private backdrop: MenuBackdrop | null = null;
  private _net: NetClient | null = null;
  private _sandbox: SandboxController | null = null;
  /** The sandbox module, loaded on the first sandbox race (debug mode only): it stays out of the player's bundle. */
  private sandboxMod: typeof import("./SandboxController") | null = null;
  /** Online sandbox: the scenario being played, its lag-simulating transport and the target driving the server. */
  private sandboxOnline: SandboxSetup | null = null;
  private sandboxLag: LagTransport | null = null;
  private sandboxTarget: BrowserOnlineTarget | null = null;
  private netUnsubs: (() => void)[] = [];
  private netInput: Input | null = null;
  private readonly lagOpts: LagOptions | undefined;
  private readonly autodrive: boolean;
  private readonly predictOnline: boolean;
  private readonly nearCarsOnline: number | undefined;
  private readonly autostart: boolean;
  private readonly settingsListeners = new Set<(s: UserSettings) => void>();
  private graphicsTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly mapListeners = new Set<(id: string) => void>();
  private readonly onKeyDown = (e: KeyboardEvent): void => {
    // Escape on the loading screen is the menu's (MenuUi.back -> cancelLoading): its capturing handler stops it first
    if (e.code === "Escape" && !e.repeat) this.togglePause();
    // the scoreboard is a UI action (input/bindings.ts UI_ACTIONS), not driving input: hold to show; Tab must not move focus in a race
    if (keysFor("scoreboard").includes(e.code) && this._state.kind === "race") {
      e.preventDefault();
      this.scoreboard.setOpen(true);
    }
    // spectator mode: next / previous car (UI actions; the same keys fire / steer, but only while the own car races)
    if (!e.repeat && this._state.kind === "race" && this._session?.spectating) {
      if (keysFor("spectateNext").includes(e.code)) this._session.spectateCycle(1);
      else if (keysFor("spectatePrev").includes(e.code)) this._session.spectateCycle(-1);
    }
    // only bots are left racing: Enter (or the player's End race key) ends the race (v0.48)
    if (!e.repeat && this._state.kind === "race" && keysFor("endRace").includes(e.code) && this.canEndRace) {
      e.preventDefault();
      this.endRace();
    }
  };
  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (keysFor("scoreboard").includes(e.code)) {
      if (this.scoreboard.isOpen) e.preventDefault();
      this.scoreboard.setOpen(false);
    }
  };
  private readonly onBlur = (): void => {
    this.scoreboard.setOpen(false);
  };
  /** The Tab scoreboard (DOM overlay, built on first use): hold Tab / pad View, or the touch list button. */
  private readonly scoreboard = new Scoreboard(
    () => this._session?.scoreboardRows() ?? null,
    () => this._session?.scoreboardOverview() ?? null,
  );
  /** Online: the idle warning (or the retired note) over the pause / settings menu; the race view has the HUD banner. */
  private readonly idleOverlay = new IdleWarningOverlay();
  private prevPadScoreboard = false;
  private prevPadSpecNext = false;
  private prevPadSpecPrev = false;
  private prevPadEndRace = false;
  private tutorialOverlay: TutorialOverlay | null = null;
  private tutorialOverlaySession: RaceSession | null = null;
  /** The tutorial's playground mode was seen in this session (the settings were set once). */
  private playgroundCounted = false;
  /** Touch mode resolved at boot (see AppOptions.touch); the overlay exists only when true. */
  private readonly _touchMode: boolean;
  private portraitQuery: MediaQueryList | null = null;
  /** Pauses a running race when the page is hidden; never resumes by itself. */
  private readonly onVisibility = (): void => {
    if (typeof document !== "undefined" && document.hidden) {
      this.rumble?.setActive(false);
      this.pause();
    }
  };
  /** Gamepad rumble (v41): null without a gamepad API or with ?off=rumble. Active only in a race, on the own car, visible. */
  private rumble: RumbleDriver | null = null;
  /** Settings > Controls: the 200 ms pulse after a Vibration change. */
  rumbleTest(): void {
    this.rumble?.test();
  }
  /** True when a connected pad can rumble (Settings shows the row then). */
  rumbleAvailable(): boolean {
    return this.rumble !== null && this.rumble.hasRumblePad();
  }
  /** True when the browser has a gamepad API at all (Settings shows a hint instead of the row when no pad rumbles). */
  rumbleSupported(): boolean {
    return this.rumble !== null;
  }
  private readonly onOrientation = (): void => {
    if (this.portraitQuery?.matches) this.pause();
  };

  private constructor(opts: AppOptions) {
    this.engine = opts.engine;
    this.canvas = opts.canvas;
    this.offFlags = opts.offFlags ?? [];
    this.audio = opts.audio ?? null;
    this.racersOpt = opts.racers;
    this.lagOpts = opts.lag;
    this.autodrive = opts.autodrive ?? false;
    this.predictOnline = opts.predict ?? true;
    this.nearCarsOnline = opts.nearCars;
    this.autostart = opts.autostart ?? false;
    this._settings = opts.settings ?? loadSettings();
    if (!this.offFlags.includes("rumble")) {
      const env = browserRumbleEnv((p) => sharedPadGate().usable(p as never));
      if (env) {
        this.rumble = new RumbleDriver(env);
        this.rumble.setLevel(this._settings.vibration);
      }
    }
    this._touchMode = opts.touch ?? false;
    this._debug = opts.debug ?? false;
    // a saved map outside the menu list (the test oval without debug, an unknown id) falls back to the default map
    this._selectedMapId = (
      menuMaps(this._debug).find((m) => m.id === this._settings.lastMapId) ?? getMap(DEFAULT_MAP_ID)!
    ).id;
  }

  /** True in debug mode (dev build, ?debug, or a remembered ?debug): dev tools, dev maps and readouts are available. */
  get debug(): boolean {
    return this._debug;
  }

  get state(): AppState {
    return this._state;
  }
  get settings(): UserSettings {
    return this._settings;
  }
  /** True when touch controls are on (decided once at boot; the HUD / menu layouts read this). */
  get touchMode(): boolean {
    return this._touchMode;
  }
  /** "webgpu" or "webgl2" (debug readouts). */
  get engineName(): string {
    return this.engine.isWebGPU ? "webgpu" : "webgl2";
  }
  /** Progress of the race load in flight (the loading screen subscribes with onLoadProgress). */
  onLoadProgress(cb: (p: LoadProgress) => void): () => void {
    return this.loadProfiler.onProgress(cb);
  }
  get loadProgress(): LoadProgress {
    return this.loadProfiler.progress;
  }
  /** Debug. */
  get session(): RaceSession | null {
    return this._session;
  }

  /** The debug sandbox controller while a sandbox race runs (the sandbox panel is its view). */
  get sandbox(): SandboxController | null {
    return this._sandbox;
  }

  /** The online client while connected (lobby, online race, results). */
  get net(): NetClient | null {
    return this._net;
  }
  /** Debug readout of the online connection, null when offline. */
  netStats(): NetStats | null {
    return this._net?.stats() ?? null;
  }

  /** Map highlighted in the single player menu (persisted as lastMapId when a race starts). */
  get selectedMapId(): string {
    return this._selectedMapId;
  }
  /** v30: the car the setup screens and an online `hello` start with: the session pick (changed in a setup screen or the
   *  lobby, kept until the page closes), else the saved default car (Garage). Its look is always the class's saved look. */
  /** Offline bot names for this app start: a shuffle of DRIVER_NAMES (app layer: Math.random is fine), the active ones in place. */
  private readonly botNameOrder = shuffleDriverNames(Math.random);
  private botNamesActive: string[] = [];
  /** The names of `count` offline bots; asking again with another count keeps the names that stay. */
  botNames(count: number): readonly string[] {
    this.botNamesActive = syncBotNames(this.botNamesActive, this.botNameOrder, count);
    return this.botNamesActive;
  }
  /** Offline: the bot at `index` goes; the other bots keep their names (the caller lowers the count). */
  removeBotName(index: number): void {
    this.botNamesActive = removeBotNameAt(this.botNamesActive, index);
  }
  get sessionCar(): { carClass: CarClassId; color: [number, number, number]; look: CarLook } {
    const carClass = this._sessionCar ?? this._settings.carClass;
    const look = this.lookFor(carClass);
    return { carClass, color: [...look.paint], look };
  }

  /** The look a class has: the saved one (edited in the garage), else the class's own default style. A copy. */
  lookFor(carClass: CarClassId): CarLook {
    return lookForClass(this._settings.carLooks, carClass);
  }

  /** Saves a class's look as soon as it is edited (no save step). The mirrors `carColor` / `carLook` follow the default class. */
  saveLook(carClass: CarClassId, look: CarLook): void {
    const carLooks = { ...this._settings.carLooks, [carClass]: cloneLook(look) };
    this.updateSettings(
      carClass === this._settings.carClass
        ? { carLooks, carColor: [...look.paint], carLook: cloneLook(look) }
        : { carLooks },
    );
  }

  /** A car class pick that holds for this session only (not saved); the look is the class's saved one. */
  setSessionCar(carClass: CarClassId): void {
    this._sessionCar = carClass;
  }

  /** Saves a class as the default car (Garage, or "Set as default" in a setup screen); the session pick follows it. */
  saveDefaultCar(carClass: CarClassId): void {
    this._sessionCar = null;
    const look = this.lookFor(carClass);
    this.updateSettings({ carClass, carColor: [...look.paint], carLook: look });
  }

  /** Personal best total time on a map for a lap count (seconds), null when there is none. */
  bestTotal(mapId: string, laps: number): number | null {
    return getRecord(playerStore(), mapId, laps)?.bestTotal ?? null;
  }

  /** Debug. */
  get menuBackdrop(): MenuBackdrop | null {
    return this.backdrop;
  }
  /** True while a MenuBackdrop is installed (the menu UI then keeps its background transparent). */
  get hasMenuBackdrop(): boolean {
    return this.backdrop !== null;
  }

  /** Prefetches a map's files (hover / focus / selection in the menus: "high"; the idle sweep uses "low"). */
  prefetchMap(id: string, priority: "high" | "low" = "high"): void {
    const map = getMap(id);
    if (!map) return;
    this.prefetcher.enqueue(mapAssets(map, resolveGraphics(this._settings, this.offFlags)), priority);
  }

  prefetchStats(): PrefetchStats {
    return this.prefetcher.stats();
  }

  /** After ~2 s in the menu with no load running: every menu map at low priority (the shown map first), then the shared files. */
  private scheduleIdlePrefetch(): void {
    if (typeof window === "undefined" || this.idleTimer !== null) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this._state.kind !== "menu" && this._state.kind !== "lobby") return;
      const first = this.backdropMapId();
      this.prefetchMap(first, "low");
      for (const m of MAPS) if (m.id !== first) this.prefetchMap(m.id, "low");
      this.prefetcher.enqueue(commonAssets(), "low");
      this.audio?.startIdlePrerender(first, MAPS); // the race cues of every map, cached for the load's prepare
    }, 2000);
  }

  selectMap(id: string): void {
    const listed = menuMaps(this._debug).some((m) => m.id === id);
    if (listed) this.prefetchMap(id);
    if (!listed || id === this._selectedMapId) return;
    this._selectedMapId = id;
    for (const cb of [...this.mapListeners]) cb(id);
  }

  /** The lobby's map in an online lobby, else the selected one: prefetched, and the backdrop's map for a menu visit. */
  private backdropMapId(state: AppState = this._state): string {
    if (state.kind === "lobby" && getMap(state.lobby.mapId)) return state.lobby.mapId;
    return this._selectedMapId;
  }

  onSelectedMapChange(cb: (id: string) => void): () => void {
    this.mapListeners.add(cb);
    return () => this.mapListeners.delete(cb);
  }

  setMenuBackdrop(backdrop: MenuBackdrop | null): void {
    this.backdrop?.hide();
    this.backdrop = backdrop;
    if (backdrop && (this._state.kind === "menu" || this._state.kind === "lobby")) backdrop.show(this.backdropMapId());
  }

  onStateChange(cb: (s: AppState) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  // ------------------------------------------------------------------ boot / loop

  private async boot(opts: AppOptions): Promise<void> {
    if (this._debug) {
      const [scenarios, benchmark, perfCounters, perfSweep] = await Promise.all([
        import("../debug/scenarios"),
        import("../debug/benchmark"),
        import("../debug/perfCounters"),
        import("../debug/perfSweep"),
      ]);
      this.debugMods = { scenarios, benchmark, perfCounters, perfSweep };
    }
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    this.setupTouch();
    this.engine.runRenderLoop(() => this.frame());
    this.wireWindow();
    if (opts.sandbox) {
      // a failed load already returned to the main menu (loadFailed): log it instead of failing the whole boot
      await this.startRace({
        mapId: opts.sandbox.def.map,
        laps: opts.sandbox.def.laps ?? 1,
        mode: "sandbox",
        sandbox: opts.sandbox,
      }).catch((e: unknown) => console.error("[App] sandbox failed to start", e));
    } else if (opts.online) {
      this.showMenu("multiplayer");
      this.connectOnline(opts.online.url, opts.online.name).catch((e: unknown) => {
        if (isConnectCancelled(e)) return;
        console.error("[App] online connect failed", e);
        this.dispatch({
          type: "disconnected",
          message: e instanceof Error ? e.message : "Could not connect to the server.",
        });
      });
    } else if (opts.tutorial) {
      // a missing map or failed load already returned to the main menu (loadFailed)
      await this.startTutorial().catch((e: unknown) => console.error("[App] tutorial failed to start", e));
    } else if (opts.skipMenu ?? false) {
      const wanted = opts.initialMapId ?? this._settings.lastMapId;
      const map = menuMaps(this._debug).find((m) => m.id === wanted) ?? getMap(DEFAULT_MAP_ID)!;
      if (map.id !== wanted) console.warn(`[App] unknown map "${wanted}", using "${map.id}"`);
      const carClass = isCarClassId(opts.initialCarClass) ? opts.initialCarClass : this._settings.carClass;
      if (opts.initialCarClass && !isCarClassId(opts.initialCarClass))
        console.warn(`[App] unknown car "${opts.initialCarClass}", ignored`);
      // a failed load already returned to the main menu (loadFailed): log it instead of showing the fatal page
      await this.startRace({
        mapId: map.id,
        laps: this._settings.lastLaps,
        mode: "singlePlayer",
        carClass,
        color: [...this.lookFor(carClass).paint],
        look: this.lookFor(carClass),
      }).catch((e: unknown) => console.error("[App] race failed to start", e));
    } else {
      this.showMenu();
    }
  }

  private frame(): void {
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    this.frameBody();
    if (t0 > 0) this.loadProfiler.frame(t0, performance.now() - t0);
  }

  private frameBody(): void {
    this.pollGamepad();
    this.syncRumble();
    this.syncTouchVisibility();
    this.syncScoreboard();
    // An online client that predicts its own car runs its input ticks off the frame dt (v21 WP1): it updates on rendered frames
    // below, with the same dt the session gets. Without a session (loading, lobby) or without prediction it updates here, every
    // callback, as before (the wall clock stands in for the dt).
    const net = this._net;
    const netOnFrame = !!net && net.predict && !!this._session;
    if (net && !netOnFrame) net.update();
    // Frame cap (render only): a skipped frame renders nothing; the next one gets the real time since the last render,
    // so the fixed-tick sim still advances by real time. Reads the setting each frame, so changes apply live.
    // With the cap off the frame pacer (Steady frame rate) may skip frames the same way: it locks to an even fraction
    // of the refresh rate when the full rate cannot be held.
    const stamp = typeof document !== "undefined" ? document.timeline?.currentTime : null;
    const rawS =
      typeof performance !== "undefined"
        ? this.frameStamp.next(typeof stamp === "number" ? stamp : null, performance.now())
        : this.engine.getDeltaTime() / 1000;
    const session = this._session;
    const pacing = !!session && this._settings.steadyFrames && this._settings.frameCap === 0;
    let elapsed: number;
    if (pacing) {
      if (this.pacerSession !== session) {
        this.pacerSession = session;
        this.pacer.reset();
      }
      const active =
        this._state.kind === "race" && !(typeof document !== "undefined" && (document.hidden || !document.hasFocus()));
      this.pacer.holdUp = session.dynamicResolutionEnabled && this.dynRes.adjusting;
      if (!this.pacer.shouldDraw(rawS, active)) return;
      elapsed = this.pacer.elapsed;
    } else {
      const carry = this.pacer.suspend();
      // The light frames of the menu and the loading screen show the refresh rate best. Only the menu's may say that the
      // display got slower: a race or a load whose every callback is late looks the same as a slower screen.
      const kind = this._state.kind;
      this.pacer.observe(rawS, !session && (kind === "menu" || kind === "lobby"));
      if (!this.frameLimiter.shouldRender(rawS + carry, this._settings.frameCap)) return;
      elapsed = this.frameLimiter.elapsed;
    }
    const workStart = typeof performance !== "undefined" ? performance.now() : 0;
    // Snapped to whole refreshes of the display (the pacer's period: it sees every callback, also the skipped ones). The
    // clock's own estimate is the lock's interval at 1/3 of the refresh rate and under, and cuts every late frame short.
    const dt = Math.min(this.frameClock.next(elapsed, this.pacer.refreshPeriod), 0.1);
    let drew = false;
    if (netOnFrame) net.update(dt);
    if (this._session) {
      if (this.fpsSession !== this._session) {
        this.fpsSession = this._session;
        this.fpsMeter.reset();
      }
      this.fpsMeter.frame(elapsed);
      this._session.setFps(this.fpsMeter.fps);
      this.updateDynamicResolution(this._session, dt);
      const sb = this._sandbox;
      sb?.beforeFrame(dt, this._state.kind === "race");
      this._session.frame(dt);
      sb?.afterFrame();
      drew = true;
    } else if (this._state.kind === "menu" || this._state.kind === "lobby") {
      drew = this.backdrop?.frame?.(dt) ?? false;
    }
    this.rumble?.update(dt);
    // Nothing rendered (menu without a ready backdrop, loading): hide the canvas so it can never
    // show the last frame of a previous scene.
    this.setCanvasShown(drew);
    if (workStart > 0) {
      this.lastWorkS = (performance.now() - workStart) / 1000;
      if (pacing) this.pacer.frameDone(this.lastWorkS);
    }
  }

  /** Rumble gate (v41): a live race on screen, the window in front. The session decides the rest (own car, racing, not frozen). */
  private syncRumble(): void {
    const r = this.rumble;
    if (!r) return;
    const session = this._session;
    const front = !(typeof document !== "undefined" && (document.hidden || !document.hasFocus()));
    const on = this._state.kind === "race" && !!session && front;
    if (session) session.setRumble(on ? r : null);
    r.setActive(on);
  }

  /** Feed the governor one frame and apply its factor (browser only; a no-op for headless sessions). */
  private updateDynamicResolution(session: RaceSession, dt: number): void {
    if (this.dynResSession !== session) {
      this.dynResSession = session;
      this.dynRes.reset();
    }
    if (!session.dynamicResolutionEnabled) {
      session.setDynamicScale(1);
      this.dynRes.reset();
      return;
    }
    const active =
      this._state.kind === "race" && !(typeof document !== "undefined" && (document.hidden || !document.hasFocus()));
    // Budget: the pacer's n refresh periods while it paces (the frame clock would estimate them too, but only
    // after a while), else the refresh period.
    const pacing = this._settings.steadyFrames && this._settings.frameCap === 0;
    const budgetS = pacing ? this.pacer.budgetS(this.frameClock.refreshPeriod) : this.frameClock.refreshPeriod;
    this.dynRes.update(dt, budgetS, active, this.lastWorkS);
    session.setDynamicScale(this.dynRes.scale);
  }

  private setCanvasShown(shown: boolean): void {
    if (shown === this.canvasShown) return;
    this.canvasShown = shown;
    this.canvas.style.visibility = shown ? "" : "hidden";
  }

  /** Asset cache shared by race sessions and the menu backdrop (loaded lazily: it pulls in the glTF loaders). */
  getAssets(): Promise<AssetLibrary> {
    this.assets ??= import("../assets/AssetLibrary")
      .then((m) => new m.AssetLibrary())
      .catch((e: unknown) => {
        this.assets = null; // a later load asks again
        throw e;
      });
    return this.assets;
  }

  /** The scoreboard only exists in a running race (countdown or racing): closed by pause, results and menus; the HUD hides its tags under it. */
  private syncScoreboard(): void {
    if (this._state.kind !== "race") this.scoreboard.setOpen(false);
    this._session?.setScoreboardOpen(this.scoreboard.isOpen);
    sharedTouchControls()?.setScoreboardOn(this.scoreboard.isOpen);
    this.scoreboard.update(performance.now());
    this.syncTutorialOverlay();
    this.syncIdleOverlay();
  }

  /** Online: while the pause / settings menu is open the race runs on (the client sends neutral input, so the server's
   *  idle clock counts): the idle warning shows over the menu, then the retired note once the server retired the player. */
  private syncIdleOverlay(): void {
    const session = this._session;
    if (this._state.kind !== "paused" || !session) {
      this.idleOverlay.set(null);
      return;
    }
    const w = session.idleWarning;
    if (w) this.idleOverlay.set(idleWarningText(w));
    else {
      const note = session.ownRetiredNote;
      this.idleOverlay.set(note ? `${note}${session.spectating ? "  ·  NOW SPECTATING" : ""}` : null, false);
    }
  }

  /** The tutorial overlay lives with a tutorial race's session: built once the race is up, driven every frame from the
   *  director's view, hidden under the pause menu and the completion screen, disposed with the session. */
  private syncTutorialOverlay(): void {
    const session = this._session;
    const tut = session?.tutorial ?? null;
    const s = this._state;
    const inTutorial = !!session && !!tut && "setup" in s && s.setup.mode === "tutorial";
    if (!inTutorial) {
      if (this.tutorialOverlay) this.disposeTutorialOverlay();
      return;
    }
    if (s.kind === "loading") return;
    if (this.tutorialOverlaySession !== session) {
      this.disposeTutorialOverlay();
      this.tutorialOverlay = new TutorialOverlay(document.body, {
        touch: this._touchMode ? sharedTouchControls() : null,
        hudRect: (part) => session.hudScreenRect(part),
        onConfirm: () => session.tutorial?.confirm(),
      });
      this.tutorialOverlaySession = session;
    }
    const overlay = this.tutorialOverlay!;
    // reaching the playground counts as having done the tutorial (quitting from there must not bring the "New here?" card back)
    if (tut.view.playground && !this.playgroundCounted) {
      this.playgroundCounted = true;
      this.updateSettings({ tutorialDone: true, tutorialSeenVersion: TUTORIAL_VERSION });
    }
    overlay.setVisible(s.kind === "race");
    const dev = sharedInputDevice();
    const { scheme, pedalDrift } = this._settings.touch;
    // touch controls on: their buttons are the prompts until a pad is picked up (the tracker starts on "kbm" until the
    // first touch, so a phone booted straight into the tutorial would otherwise show keycaps)
    const device = this._touchMode && dev.device === "kbm" ? "touch" : dev.device;
    overlay.update(tut.view, { device, padStyle: dev.padStyle, touch: { scheme, pedalDrift } });
  }

  private disposeTutorialOverlay(): void {
    this.tutorialOverlay?.dispose();
    this.tutorialOverlay = null;
    this.tutorialOverlaySession = null;
    this.playgroundCounted = false;
  }

  private pollGamepad(): void {
    if (typeof navigator === "undefined" || !navigator.getGamepads) return;
    const pad = sharedPadGate().first(navigator.getGamepads()); // standard pads, and others once a button was pressed
    const down = !!pad?.buttons[GAMEPAD_START]?.pressed;
    if (down && !this.prevGamepadStart) this.togglePause();
    this.prevGamepadStart = down;
    // scoreboard: held pad button (View / Back); only the pad's own press and release change the board
    const sbBtn = UI_PAD_BINDINGS.scoreboard.some((i) => "button" in i && !!pad?.buttons[i.button]?.pressed);
    if (sbBtn !== this.prevPadScoreboard) {
      this.prevPadScoreboard = sbBtn;
      if (!sbBtn || this._state.kind === "race") this.scoreboard.setOpen(sbBtn);
    }
    // spectator mode: RB / LB cycle the watched car (on the press, only while spectating)
    const held = (inputs: readonly PadInput[]): boolean =>
      inputs.some((i) => "button" in i && !!pad?.buttons[i.button]?.pressed);
    const next = held(UI_PAD_BINDINGS.spectateNext);
    const prev = held(UI_PAD_BINDINGS.spectatePrev);
    const session = this._session;
    if (session?.spectating && this._state.kind === "race") {
      if (next && !this.prevPadSpecNext) session.spectateCycle(1);
      else if (prev && !this.prevPadSpecPrev) session.spectateCycle(-1);
    }
    this.prevPadSpecNext = next;
    this.prevPadSpecPrev = prev;
    // only bots left racing: pad A ends the race (on the press)
    const end = held(UI_PAD_BINDINGS.endRace);
    if (end && !this.prevPadEndRace && this._state.kind === "race" && this.canEndRace) this.endRace();
    this.prevPadEndRace = end;
  }

  /** v0.48: the player may end the race now (finished, only bots racing; offline, or the online host). */
  get canEndRace(): boolean {
    return this._session?.endRacePrompt === "end";
  }

  /** The own racer is done and only bots race, and the viewer may end it ("end"), or has to wait ("wait"); else null. */
  get endRacePrompt(): "end" | "wait" | null {
    return this._session?.endRacePrompt ?? null;
  }

  /**
   * End the race now, placing the bots by their progress (Enter / pad A / touch END RACE / the pause menu entry).
   * Offline: the session finishes its clock. Online: the host sends the protocol message `endRace`
   * (HOOK for the online side: send it through the NetClient here when the setup is multiplayer).
   */
  endRace(): void {
    const session = this._session;
    if (!session || session.endRacePrompt !== "end") return;
    if (this._state.kind !== "race" && this._state.kind !== "paused") return;
    if (this._state.setup.mode === "multiplayer") {
      // online: only the host may; the server checks again and ends it (the result follows as usual)
      this._net?.endRace();
      if (this._state.kind === "paused") this.resume();
      return;
    }
    if (!session.endRace()) return;
    if (this._state.kind === "paused") this.resume();
  }

  // ------------------------------------------------------------------ state

  private dispatch(event: AppEvent): void {
    const next = transition(this._state, event);
    if (next === this._state) return;
    const prev = this._state;
    const wasMenu = prev.kind === "menu" || prev.kind === "lobby";
    const isMenu = next.kind === "menu" || next.kind === "lobby";
    this._state = next;
    if (isMenu && !wasMenu) this.backdrop?.show(this.backdropMapId(next));
    else if (!isMenu && wasMenu) this.backdrop?.hide();
    // picking another map or moving between menu and lobby keeps the backdrop: one scene per menu visit
    // prefetch: the menu (and the lobby's map) fetch ahead; a load or race owns the network (see startRace)
    if (isMenu) {
      if (!wasMenu) this.prefetcher.resume();
      this.prefetchMap(this.backdropMapId(next));
      this.scheduleIdlePrefetch();
    } else if (wasMenu) {
      this.prefetcher.pause();
    }
    this.armResultsToLobby(next);
    this.armNextRace(next);
    this.audio?.onAppState(next);
    devLog("[App] state:", next.kind, "screen" in next ? next.screen : "");
    for (const cb of [...this.listeners]) cb(next);
  }

  /** Online results: the scoreboard shows for TUNING.race.resultsToLobbySeconds, then back to the lobby (the server
   *  sends results only once every racer finished or retired, and is back in its lobby phase ~1.5 s later). */
  private resultsTimer: ReturnType<typeof setTimeout> | null = null;
  private _resultsToLobbyAt = 0;
  /** performance.now() when the results screen returns to the lobby by itself; 0 when it will not. */
  get resultsToLobbyAt(): number {
    return this._resultsToLobbyAt;
  }
  private armResultsToLobby(next: AppState): void {
    const online = next.kind === "results" && next.setup.mode === "multiplayer";
    if (online && this.resultsTimer) return; // already counting for this results screen
    if (this.resultsTimer) clearTimeout(this.resultsTimer);
    this.resultsTimer = null;
    this._resultsToLobbyAt = 0;
    if (!online) return;
    const ms = TUNING.race.resultsToLobbySeconds * 1000;
    this._resultsToLobbyAt = performance.now() + ms;
    this.resultsTimer = setTimeout(() => {
      this.resultsTimer = null;
      this._resultsToLobbyAt = 0;
      this.backToLobby();
    }, ms);
  }

  // ---- offline: after the results the next race starts by itself (v0.48, src/race/raceEnd.ts)
  private nextRaceTimer: ReturnType<typeof setTimeout> | null = null;
  private _nextRaceAt = 0;
  /** The player pressed Stay: no automatic next race for this results screen. */
  private nextRaceCancelled = false;
  /** performance.now() when the next race starts by itself after the offline results; 0 when none is counting. */
  get nextRaceAt(): number {
    return this._nextRaceAt;
  }
  private armNextRace(next: AppState): void {
    // a cup never jumps to the next map by itself (the player has seen the table first: Next race button)
    const offline = next.kind === "results" && next.setup.mode === "singlePlayer" && !next.setup.cup;
    if (offline && (this.nextRaceTimer || this.nextRaceCancelled)) return; // already counting (or stayed) for this screen
    if (this.nextRaceTimer) clearTimeout(this.nextRaceTimer);
    this.nextRaceTimer = null;
    this._nextRaceAt = 0;
    this.nextRaceCancelled = false;
    if (!offline) return;
    const ms = TUNING.race.nextRaceSeconds * 1000;
    this._nextRaceAt = performance.now() + ms;
    this.nextRaceTimer = setTimeout(() => {
      this.nextRaceTimer = null;
      this._nextRaceAt = 0;
      this.startNextRace().catch((e: unknown) => console.error("[App] next race failed to start", e));
    }, ms);
  }
  /** Stay: cancel the automatic next race (the results stay up; Next race / Restart / Back to Menu still work). */
  cancelNextRace(): void {
    if (this.nextRaceTimer) clearTimeout(this.nextRaceTimer);
    this.nextRaceTimer = null;
    this._nextRaceAt = 0;
    if (this._state.kind === "results") this.nextRaceCancelled = true;
  }
  /** The offline next race: the next menu map in order (never a dev map), its default laps, the rest of the setup kept. */
  nextRaceSetup(): RaceSetup | null {
    const s = this._state;
    if (s.kind !== "results" || s.setup.mode !== "singlePlayer") return null;
    if (s.setup.cup) return this._cupRun ? cupSetupFor(this._cupRun, s.setup) : null;
    // an arena match plays on the same arena again ("Next race" restarts it); the race-map rotation is not for it
    if (isArenaMode(s.setup.gameMode)) return { ...s.setup };
    const id = nextMapId(
      MAPS.map((m) => m.id),
      s.setup.mapId,
    );
    const map = getMap(id);
    if (!map) return null;
    return { ...s.setup, mapId: id, laps: map.defaultLaps };
  }
  // ---- Grand Prix (docs/PLAN-v39-grand-prix.md): the series state lives here, saved between races under its own key
  private _cupRun: CupRun | null = null;
  /** The cup in progress (or just finished, for the podium); null outside a cup. The canonical copy: `RaceSetup.cup` is the run as the race started. */
  get cupRun(): CupRun | null {
    return this._cupRun;
  }
  /** The saved run a reload left (for "Continue cup"), or null. */
  savedCupRun(): CupRun | null {
    return loadCupRun(playerStore());
  }
  /** Whether the picker's first-time scoring hint was already shown (a cup was started once). */
  cupHintSeen(): boolean {
    return cupHintSeen(guestStore());
  }
  /** The stored best of a cup at the current bot difficulty (for the picker), or null. */
  cupRecord(cupId: string, upgrades = true): CupRecord | null {
    return getCupRecord(playerStore(), cupId, this._settings.botDifficulty, upgrades);
  }
  /** Starts a cup (offline): the same field for every race, the car class locked to the session car's class. */
  async startCup(cupId: string, upgrades: boolean = this._settings.upgrades): Promise<void> {
    const def = getCup(cupId);
    if (!def) throw new Error(`Unknown cup "${cupId}"`);
    const car = this.sessionCar;
    const count = cupBotCount(this._settings.botCount); // the saved setting stays as it is
    const run = newCupRun(def, {
      runId: `${cupId}-${Date.now().toString(36)}`,
      fieldSeed: Math.floor(Math.random() * 0x100000000), // app code: Math.random is fine here
      botNames: this.botNames(count),
      difficulty: this._settings.botDifficulty,
      carClass: car.carClass,
      look: car.look,
      playerAvatar: this._settings.avatar,
      upgrades,
    });
    this._cupRun = run;
    this.saveCup(run);
    markCupHintSeen(guestStore());
    await this.startCupRace(run, { color: car.color, look: car.look });
  }
  /** Resumes the saved cup at its next race. */
  async continueCup(): Promise<void> {
    const run = loadCupRun(playerStore());
    if (!run || isCupDone(run)) return;
    this._cupRun = run;
    // the look the cup started with (a run saved before it was stored falls back to the class's current look)
    const look = run.look ?? this.lookFor(run.carClass);
    await this.startCupRace(run, { color: [...look.paint], look });
  }
  private async startCupRace(run: CupRun, car: { color: [number, number, number]; look: CarLook }): Promise<void> {
    const setup = cupSetupFor(run, { mapId: "", laps: 1, mode: "singlePlayer", color: [...car.color], look: car.look });
    if (!setup) throw new Error(`Cup "${run.cupId}" has no next race`);
    this.cancelNextRace();
    await this.startRace(setup);
  }
  /** Drops the saved cup (and the one in memory); the screen stays as it is. */
  abandonCup(): void {
    this._cupRun = null;
    this.saveCup(null);
    this.cancelNextRace();
  }
  /** A cup race finished: scores it once (by race index, so a restart or a repeat cannot double count), then saves; a finished cup writes its record and clears the save. */
  private scoreCupRace(index: number, result: RaceResult): void {
    const run = this._cupRun;
    if (!run) return;
    const next = applyRace(run, result, index);
    if (next === run) return;
    this._cupRun = next;
    result.cup = { run: next, before: run };
    if (isCupDone(next)) {
      Object.assign(
        result.cup,
        finishCup(playerStore(), next, (key, lines) => this.awardCash(key, lines)),
      );
      this.reportCup(next);
    } else this.saveCup(next);
  }
  private saveCup(run: CupRun | null): void {
    if (run) saveCupRun(playerStore(), run);
    else clearCupRun(playerStore());
    accountSync()?.cupRun(run);
  }
  /** Tells the account about a finished cup (finishCup already wrote it here). */
  private reportCup(run: CupRun): void {
    accountSync()?.cupRun(null);
    const me = run.rows.find((r) => r.isPlayer);
    if (!me || !cupHasOpponents(run)) return;
    accountSync()?.event({
      kind: "cup",
      id: `cupResult:${run.runId}`,
      key: cupRecordKey(run.cupId, run.difficulty, cupUpgrades(run)),
      points: me.points,
      place: playerPlace(run),
      carClass: run.carClass,
    });
  }

  /** Starts the next race now (the results' "Next race" button and the countdown's end). */
  async startNextRace(): Promise<void> {
    const setup = this.nextRaceSetup();
    this.cancelNextRace();
    if (setup) await this.startRace(setup);
  }

  private togglePause(): void {
    if (this._state.kind === "race") this.pause();
    else if (this._state.kind === "paused") this.resume();
  }

  showMenu(screen: MenuScreen = "main"): void {
    this.bankBeforeLeaving();
    this.raceToken++;
    this.loadProfiler.abort();
    this.disposeSession();
    this.dropNet();
    this.dispatch({ type: "showMenu", screen });
  }

  async startRace(setup: RaceSetup): Promise<void> {
    const token = ++this.raceToken;
    this.raceStartedAt = nextRaceStamp(this.raceStartedAt, Date.now());
    this.gpuErrBase = gpuErrorCount();
    this.disposeSession();
    this._selectedMapId = selectionAfterStart(
      menuMaps(this._debug).map((m) => m.id),
      this._selectedMapId,
      setup.mapId,
    );
    const tutorial = setup.mode === "tutorial";
    const sandbox = setup.mode === "sandbox" ? setup.sandbox : undefined;
    if (setup.mode === "sandbox" && !sandbox) throw new Error("sandbox setup without a scenario");
    this.loadProfiler.start(setup.mapId); // before the dispatch: the loading screen starts from this state
    this.prefetcher.pause(); // low-priority background downloads stop; the target map's files go first
    this.prefetchMap(setup.mapId);
    this.dispatch({ type: "startRace", setup });
    // (an arena match keeps no last map: the arena maps are a preview and have no laps)
    if (!sandbox && !tutorial && !isArenaMode(setup.gameMode))
      this.updateSettings({ lastMapId: setup.mapId, lastLaps: setup.laps });
    // the first-race touch coach would sit under the tutorial's own cards: it counts as seen (RaceSession shows it only when due)
    if (tutorial && !this._settings.touch.coachSeen) this.setTouchSettings({ coachSeen: true });

    const map = getMap(setup.mapId);
    if (!map) {
      this.loadProfiler.abort();
      this.dispatch({ type: "loadFailed", message: LOAD_FAILED_MESSAGE });
      throw new Error(`Unknown map "${setup.mapId}"`);
    }
    if (sandbox?.def.mode === "online") {
      this.dropNet();
      this.startSandboxOnline(sandbox, token).catch((e: unknown) => {
        if (isConnectCancelled(e)) return;
        console.error("[App] online sandbox failed", e);
        if (token === this.raceToken)
          this.handleDisconnect(e instanceof Error ? e.message : "Could not start the online sandbox.");
      });
      return;
    }
    let session: RaceSession;
    let sandboxOpts: { racers: RacerSpec[]; dummies: boolean; laps: number; gridSeed?: number } | null = null;
    let offlineMod: typeof import("../sandbox/OfflineTarget") | null = null;
    try {
      if (sandbox) {
        [offlineMod, this.sandboxMod] = await Promise.all([
          import("../sandbox/OfflineTarget"),
          import("./SandboxController"),
        ]);
        sandboxOpts = offlineMod.offlineSessionOptions(sandbox.def);
      }
      const racers = sandboxOpts?.racers ?? this.racersFor(setup) ?? DEFAULT_RACERS;
      const sink = this.loadSink(token);
      sink.begin("assets");
      const assets = await this.getAssets();
      sink.end("assets");
      session = await RaceSession.create({
        profiler: sink,
        cancelled: () => token !== this.raceToken, // Cancel, Escape or another race: the build stops and frees what it made
        engine: this.engine,
        map,
        graphics: resolveGraphics(this._settings, this.offFlags),
        laps: sandboxOpts?.laps ?? setup.laps,
        racers,
        // random start order for a normal offline race with 2+ racers (app code: Math.random is fine here)
        gridSeed: sandbox
          ? sandboxOpts?.gridSeed
          : tutorial
            ? undefined // the player on pole
            : racers.length > 1
              ? Math.floor(Math.random() * 0x100000000)
              : undefined,
        // parked dummy cars are test targets: only the sandbox (its Dummies switch) puts them in a race
        dummies: sandboxOpts?.dummies ?? tutorial,
        tutorial,
        waitForBots: setup.mode === "singlePlayer",
        ...(isArenaMode(setup.gameMode)
          ? { gameMode: setup.gameMode, ...(setup.arena ? { arena: setup.arena } : {}) }
          : {}),
        tutorialRun: tutorial ? setup.tutorialRun : undefined,
        tutorialSince: tutorial ? setup.tutorialSince : undefined,
        // a fresh item sequence per race (app code: Math.random is fine here); sandbox scenarios stay deterministic
        ...(sandbox ? {} : { rngSeed: Math.floor(Math.random() * 0x100000000) }),
        assets,
        audio: this.audio ?? undefined,
      });
    } catch (e) {
      if (e instanceof SliceCancelled) return; // superseded while loading: the session freed itself, nothing to show
      if (token === this.raceToken) {
        this.loadProfiler.abort();
        this.dispatch({ type: "loadFailed", message: LOAD_FAILED_MESSAGE });
      }
      throw e;
    }
    if (token !== this.raceToken) {
      session.dispose(); // superseded while loading
      return;
    }
    await this.verifyFrame(session, token);
    if (token !== this.raceToken) {
      session.dispose();
      return;
    }
    this._session = session;
    this.frameClock.reset();
    if (setup.mode === "singlePlayer") session.setEndRaceRole("self");
    session.onFinished.add((result) => {
      if (tutorial) {
        // no records and no results screen: the completion screen with the chapters; finishing counts as done
        this.updateSettings({ tutorialDone: true, tutorialSeenVersion: TUTORIAL_VERSION });
        this.dispatch({ type: "finish", result, completed: session.tutorial?.view.completed ?? [] });
        return;
      }
      if (!sandbox) this.bankRace(setup, result);
      this.dispatch({ type: "finish", result });
    });
    if (sandbox && offlineMod && this.sandboxMod) {
      this._sandbox = new this.sandboxMod.SandboxController({
        app: this,
        session,
        setup: sandbox,
        canvas: this.canvas,
        offlineTarget: new offlineMod.OfflineTarget(session.debug, sandbox.def),
      });
      this._sandbox.start();
    }
    this.wireWindow();
    this.dispatch({ type: "raceReady" });
    this.startPerfCounters(session);
    void this.loadProfiler.finish(); // the next frames are recorded as the first race frames
  }

  /** When the current race was started (ms since epoch): half of the key its cash is paid under. */
  private raceStartedAt = 0;

  /** The wallet and the parts bought (app/Progress.ts); read from the store each time, so it is never stale. */
  get progress(): Progress {
    return readProgress(playerStore());
  }

  /**
   * Pays cash into the wallet (v37 WP6b; the hook of docs/PLAN-top5-roadmap.md 3.5). Idempotent per `key`
   * (`race:<mapId>:<startedAt>`, `cup:<runId>`, `arena:<runId>`): the same key again returns the first receipt and pays
   * nothing. Pays nothing in the tutorial and the sandbox (`refused` on the receipt). Local only.
   */
  awardCash(key: string, lines: readonly EarningLine[]): CashReceipt {
    const mode = this._state.kind === "race" || this._state.kind === "results" ? this._state.setup.mode : null;
    const refused = mode === "tutorial" || mode === "sandbox" ? mode : undefined;
    const had = this.progress.receipts.some((r) => r.key === key);
    const receipt = awardCashTo(playerStore(), key, lines, refused);
    if (!had && receipt.total > 0) accountSync()?.event({ kind: "award", id: key, lines: receipt.lines });
    return receipt;
  }

  private keepRecord(result: RaceResult): void {
    const record = (result.record = submitResult(playerStore(), result));
    if (!record.isNewRecord && !record.isNewBestLap) return;
    accountSync()?.event({
      kind: "record",
      id: `record:${raceCashKey(result.mapId, this.raceStartedAt)}`,
      key: recordKey(result.mapId, result.laps),
      total: result.totalTime,
      lap: result.bestLap,
      carClass: result.carClass,
    });
  }

  /**
   * Races with upgrades (v37 WP6d)? The setup's own flag, else the setting while the feature is visible (debug until the preview
   * flag is flipped, featurePreview.ts). Only offline single player: the tutorial and sandbox stay stock, online waits for WP6e.
   */
  upgradesOn(setup: RaceSetup): boolean {
    if (setup.mode !== "singlePlayer") return false;
    return setup.upgrades ?? (this._settings.upgrades && featureVisible("upgrades", this.debug));
  }

  /** Buys the next stage of `part` on `cls` with the wallet (v37 WP6c): instant, saved, or refused with what is missing. */
  buyStage(cls: CarClassId, part: TunePart): BuyResult {
    const bought = buyStageIn(playerStore(), cls, part);
    if (bought.ok)
      accountSync()?.event({
        kind: "buy",
        id: `buy:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`,
        carClass: cls,
        part,
        toStage: bought.stage,
      });
    return bought;
  }

  /** What a finished offline race leaves behind: the personal best, the cup's points and the cash (into `result`, for the results screen). */
  private bankRace(setup: RaceSetup, result: RaceResult, scoreCup = true): void {
    result.carClass = setup.carClass ?? DEFAULT_CAR_CLASS;
    // an arena match has no lap times: no personal-best record
    if (!result.arena) this.keepRecord(result);
    if (setup.cup && scoreCup) this.scoreCupRace(setup.cup.raceIndex, result);
    this.payRace(
      result,
      setup.bots?.difficulty ?? null,
      result.arena
        ? {
            mode: result.arena.mode,
            seconds:
              result.arena.mode === "koRace"
                ? (setup.arena?.durationS ?? TUNING.arena.defaultDurationS)
                : TUNING.arena.capS,
          }
        : undefined,
    );
  }

  /**
   * Leaving a race the player has already finished, before its results came up (bots still racing, or the finish delay): banks it
   * as the results would have. `again`: they restart it. A cup race is then driven again and scored by that run, so its points
   * wait for it (scored now, the second run would count for nothing).
   */
  private bankBeforeLeaving(again = false): void {
    const s = this._state;
    if ((s.kind !== "race" && s.kind !== "paused") || s.setup.mode !== "singlePlayer") return;
    const result = this._session?.settle();
    if (result) this.bankRace(s.setup, result, !again);
  }

  /** Pays the own car's earnings for a finished race into `result.earnings`. */
  private payRace(
    result: RaceResult,
    difficulty: RaceCashContext["difficulty"],
    arena?: { mode: "lastStanding" | "koRace"; seconds: number },
  ): void {
    // an arena pays the KO and damage lines plus a placement line by the arena standing, under its own key
    const e = earningsForResult(
      result,
      arena ? { difficulty, gameMode: arena.mode, matchSeconds: arena.seconds } : { difficulty },
    );
    if (!e) return;
    const key = arena ? arenaCashKey(result.mapId, this.raceStartedAt) : raceCashKey(result.mapId, this.raceStartedAt);
    result.earnings = this.awardCash(key, e.lines);
  }

  /** Starts the tutorial (docs/PLAN-v16-tutorial.md): the Training Grounds, one lap, the Striker in the player's paint. */
  async startTutorial(run?: TutorialRun, since?: number): Promise<void> {
    await this.startRace({
      mapId: TUTORIAL_MAP_ID,
      laps: 1,
      mode: "tutorial",
      carClass: "striker",
      color: [...this.lookFor("striker").paint],
      look: this.lookFor("striker"),
      ...(run ? { tutorialRun: run, tutorialSince: since ?? 0 } : {}),
    });
  }

  /** Pause menu "Skip this step" in a tutorial: back to the race, the director passes the step. */
  skipTutorialStep(): void {
    if (this._state.kind !== "paused" || this._state.setup.mode !== "tutorial") return;
    this.resume();
    this._session?.tutorial?.skipStep();
  }

  /** The tutorial is in playground mode (the pause menu offers "Finish tutorial" instead of the skips). */
  get tutorialPlayground(): boolean {
    return this._session?.tutorial?.view.playground === true;
  }

  /** Pause menu "Finish tutorial" (playground mode): ends the run on the normal tutorial-done screen. */
  finishTutorial(): void {
    const session = this._session;
    if (!session?.tutorial || this._state.kind !== "paused" || this._state.setup.mode !== "tutorial") return;
    this.updateSettings({ tutorialDone: true, tutorialSeenVersion: TUTORIAL_VERSION });
    this.resume();
    const completed = session.tutorial.view.completed;
    session.tutorial.skipAll();
    this.dispatch({ type: "finish", result: session.tutorialResult(), completed });
  }

  /** Pause menu "Skip tutorial": counts as done (the first-time card stops showing) and quits to the main menu. */
  skipTutorial(): void {
    this._session?.tutorial?.skipAll();
    this.updateSettings({ tutorialDone: true, tutorialSeenVersion: TUTORIAL_VERSION });
    this.quitToMenu();
  }

  /**
   * Broken-frame safety net (docs/PLAN-v12-bugfixes.md WP2.2), run behind the loading screen once the session is built
   * and warmed up, before raceReady. Renders one frame, reads it back tiny (RaceSession.checkFrame) and, on WebGPU only,
   * walks the stepped fallback while it is a white wash (or the device was lost). Uncaptured WebGPU errors are only logged:
   * Babylon raises a benign "destroyed texture used in a submit" when the menu backdrop is torn down, so they cannot
   * be a trigger on their own (a false positive would switch off FSR and post for good):
   * 1. render scale 1 + no dynamic resolution (FSR off), 2. post-processing off, each learned for this GPU key
   * (settings.gpuWorkarounds), re-applied live and re-checked; 3. renderer: "auto" learns `webgl`, shows a notice and
   * reloads with ?engine=webgl, an explicit WebGPU choice gets a notice with a "Use WebGL" button. One pass per page load.
   */
  private async verifyFrame(session: RaceSession, token: number): Promise<void> {
    const profile = getGpuProfile();
    if (!profile || typeof document === "undefined" || this.offFlags.includes("gpucheck")) return; // ?off=gpucheck: bisecting
    await this.settleFrames(session, 4); // real renders with gaps first: the first frames can still be waiting on pipelines
    let sample = await session.checkFrame();
    if (!sample) return;
    devLog("[gpu] first race frame", profile.api, {
      mean: +sample.mean.toFixed(3),
      stddev: +sample.stddev.toFixed(3),
      washShare: +sample.washShare.toFixed(2),
      broken: sample.broken,
    });
    if (profile.api !== "webgpu") {
      if (sample.broken) console.warn("[gpu] the first race frame looks broken (WebGL: not acting)", sample);
      return;
    }
    if (this.gpuFallbackUsed) {
      if (sample.broken) console.warn("[gpu] the first race frame still looks broken (fallback already used)", sample);
      return;
    }
    const key = gpuKey(profile);
    let steps = 0;
    for (;;) {
      const lost = gpuDeviceLost();
      const frameBroken = sample.broken;
      const action = nextFallback(
        steps,
        frameBroken || lost,
        resolveGraphics(this._settings, this.offFlags),
        this._settings.renderer,
      );
      if (action.kind === "ok") break;
      this.gpuFallbackUsed = true;
      console.warn("[gpu] broken start", {
        step: steps,
        sample,
        lost,
        errors: gpuErrorCount() - this.gpuErrBase,
        messages: gpuErrorMessages(),
      });
      if (action.kind === "apply") {
        steps = action.step;
        this.updateSettings({
          gpuWorkarounds: withWorkaround(this._settings.gpuWorkarounds, key, action.overrides, action.reason),
        });
        await session.applyGraphics(resolveGraphics(this._settings, this.offFlags));
        // real gaps between renders: the rebuilt chain compiles its pipelines asynchronously
        await this.settleFrames(session, 5);
        if (token !== this.raceToken) return;
        const next = await session.checkFrame();
        if (!next) break;
        sample = next;
        continue;
      }
      if (action.kind === "switchWebgl") {
        this.updateSettings({
          gpuWorkarounds: withWorkaround(
            this._settings.gpuWorkarounds,
            key,
            {},
            "WebGPU rendered a broken frame on this GPU",
            true,
          ),
        });
        showGpuNotice("Switched to WebGL for this device");
        const url = new URL(location.href);
        url.searchParams.set("engine", "webgl");
        setTimeout(() => location.replace(url.toString()), 1500);
      } else {
        showGpuNotice("WebGPU renders a broken image on this device.", {
          label: "Use WebGL",
          onClick: () => {
            this.updateSettings({ renderer: "webgl" });
            location.reload();
          },
        });
      }
      break;
    }
  }

  /** Renders `n` frames with real gaps between them (a rebuilt chain compiles its pipelines asynchronously). */
  private async settleFrames(session: RaceSession, n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      await session.checkFrame();
      await new Promise<void>((r) => setTimeout(r, 16));
    }
  }

  /** Clears the learned GPU workarounds (Settings > Reset GPU workarounds); they are re-learned if the problem returns. */
  resetGpuWorkarounds(): void {
    this.updateSettings({ gpuWorkarounds: [] });
    if (this._session) this.scheduleGraphicsApply();
  }

  /** The profiler handle of the load with this token: calls from a superseded load (its session still builds until
   *  it notices it was disposed) are ignored, so they cannot corrupt the records or the progress of the new one. */
  private loadSink(token: number): LoadSink {
    const p = this.loadProfiler;
    return {
      begin: (phase) => {
        if (token === this.raceToken) p.begin(phase);
      },
      end: (phase) => {
        if (token === this.raceToken) p.end(phase);
      },
      within: (phase, within) => {
        if (token === this.raceToken) p.within(phase, within);
      },
    };
  }

  /** The racers of an offline race: the `?racers=N` debug field, else you plus the setup's AI bots (seeded picks). */
  private racersFor(setup: RaceSetup): readonly RacerSpec[] | undefined {
    if (setup.mode === "tutorial") {
      // the player and the Rookie (sparring car); no bots, ignores ?racers
      const look = setup.look ?? this.lookFor("striker");
      const color = setup.color ?? ([...look.paint] as [number, number, number]);
      return [
        { name: "You", control: "local", carClass: "striker", color, look },
        { name: "Rookie", control: "autopilot", carClass: "striker", color: [0.22, 0.24, 0.28] },
      ];
    }
    if (setup.mode !== "singlePlayer") return this.racersOpt;
    const carClass = setup.carClass;
    const color = setup.color;
    const look = setup.look;
    let field: readonly RacerSpec[] | undefined = this.racersOpt;
    const upgrades = this.upgradesOn(setup);
    if (!field && setup.bots && setup.bots.count > 0) {
      // app code: Math.random is fine here (the sim never gets here); a Grand Prix passes `dealSeed`: the same field every race
      field = [
        DEFAULT_RACERS[0]!,
        ...dealBots(setup.bots, color, () => Math.floor(Math.random() * 0x100000000), upgrades),
      ];
    }
    const avatar = this._settings.avatar;
    return (field ?? DEFAULT_RACERS).map((r, i) => {
      if (!(i === 0 && r.control === "local")) return r;
      const cls = carClass ?? r.carClass ?? DEFAULT_CAR_CLASS;
      const tune = upgrades ? tuneOf(this.progress, cls) : STOCK_TUNE;
      return {
        ...r,
        carClass: carClass ?? r.carClass,
        color: color ?? r.color,
        ...(look ? { look } : {}),
        avatar,
        ...(isStockTune(tune) ? {} : { tune }),
      };
    });
  }

  pause(): void {
    if (this._state.kind !== "race") return;
    if (!isOnlineSetup(this._state.setup)) this._session?.setPaused(true); // online the race keeps running
    this.dispatch({ type: "pause" });
  }

  resume(): void {
    if (this._state.kind !== "paused") return;
    if (!isOnlineSetup(this._state.setup)) this._session?.setPaused(false);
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
    if (
      s.kind !== "race" &&
      s.kind !== "paused" &&
      s.kind !== "results" &&
      s.kind !== "loading" &&
      s.kind !== "tutorialDone"
    )
      return;
    if (s.setup.mode === "multiplayer") return; // online: the host starts the next race from the lobby
    if (s.setup.mode === "sandbox" && this._sandbox) {
      // restart with the scenario as it is now (recorded steps and checks included)
      await this._sandbox.restart();
      if (s.kind === "paused") this.resume();
      return;
    }
    this.bankBeforeLeaving(true);
    if (s.kind !== "loading" && s.setup.mode === "singlePlayer" && this.restartInPlace(s.setup)) return;
    await this.startRace(s.setup);
  }

  /**
   * Offline single player restart without rebuilding the scene (which cost 1.7 s of frozen frames on Pinewood).
   * `RaceSession.restartInPlace` resets cars (position, speed, damage, loadouts, guns), weapons, barriers, ground
   * hazards, pickups, boost pads, race manager, clock + countdown, skid marks, bots, RNG and camera; the HUD, gates and
   * minimap are derived from that state every frame. Not covered, hence the rule "same setup only": a different map,
   * car class, bot field or grid order needs a new session, and so do sandbox and online races (their controllers and
   * the server own the state). The grid order and the bot field stay the ones of the session (a rebuild drew a new
   * random seed); that is accepted. The state goes through the same transitions as a rebuild (restart -> loading ->
   * raceReady), within one task, so the menu and HUD follow as before. Returns false when it fell back to a rebuild.
   */
  private restartInPlace(setup: RaceSetup): boolean {
    const session = this._session;
    if (!session || this._sandbox || session.map.id !== setup.mapId) return false;
    try {
      this.raceToken++; // nothing else loads now; invalidate stray loads anyway
      this.dispatch({ type: "restart" });
      session.restartInPlace(Math.floor(Math.random() * 0x100000000));
      this.raceStartedAt = nextRaceStamp(this.raceStartedAt, Date.now()); // a new race: it is paid again
      this.frameClock.reset();
      this.dynRes.reset();
      this.dispatch({ type: "raceReady" });
      return true;
    } catch (e) {
      console.error("[App] in-place restart failed, rebuilding", e);
      return false;
    }
  }

  /**
   * Leaves the loading screen (its Cancel button, Escape, pad Back): back to the main menu through quitToMenu. The load
   * in flight is superseded by the raceToken bump there and disposes its session when it resolves (startRace /
   * beginOnlineRace); online, quitToMenu also leaves the server (dropNet), like the pause menu's Leave Race.
   */
  cancelLoading(): void {
    if (this._state.kind !== "loading") return;
    if (this._state.setup.spectator) return this.stopSpectating(); // a spectator only goes back to the lobby
    this.quitToMenu();
  }

  quitToMenu(): void {
    this.bankBeforeLeaving();
    this.raceToken++;
    this.loadProfiler.abort();
    this.disposeSession();
    this.dropNet();
    this.dispatch({ type: "quit" });
  }

  // ------------------------------------------------------------------ online

  /** Connects to a server and enters its lobby. Rejects with a user-presentable error. */
  async connectOnline(url: string, name: string, sandbox?: SandboxSetup): Promise<void> {
    this.dropNet();
    this.sandboxOnline = sandbox ?? null;
    const lag = this.lagOpts;
    const createTransport = (u: string): Transport => {
      const ws = new WebSocketTransport(u);
      if (sandbox) {
        // the sandbox always wraps the socket: the panel changes the viewer's link live
        const link = sandbox.def.racers[0]?.link;
        this.sandboxLag = new LagTransport(ws, {
          lagMs: link?.lagMs ?? lag?.lagMs ?? 0,
          jitterMs: link?.jitterMs ?? lag?.jitterMs ?? 0,
          lossPercent: lag?.lossPercent ?? 0,
        });
        return this.sandboxLag;
      }
      return lag && (lag.lagMs > 0 || lag.jitterMs > 0 || lag.lossPercent > 0) ? new LagTransport(ws, lag) : ws;
    };
    const net = new NetClient({
      createTransport,
      predict: this.predictOnline,
      inputSource: (tick) => {
        const input = this.netInputNow();
        this._session?.noteNetInput(tick, input); // the idle warning's estimate: exactly what is sent, per tick
        return input;
      },
    });
    this._net = net;
    this.netUnsubs = [
      net.on("lobby", (lobby) => this.onNetLobby(net, lobby)),
      net.on(
        "raceStart",
        (e) =>
          void this.beginOnlineRace(net, e.spectate).catch((err) => console.error("[App] online race failed", err)),
      ),
      net.on("result", (result) => {
        if (this._net !== net) return;
        if (this.sandboxOnline) {
          this._sandbox?.serverRaceOver();
          return;
        }
        const bots = net.lobby?.players.flatMap((p) => (p.bot ? [p.bot] : [])) ?? [];
        this.payRace(result, bots);
        this.dispatch({ type: "finish", result });
      }),
      net.on("chat", () => {
        if (this._net === net) for (const cb of [...this.chatListeners]) cb();
      }),
      net.on("error", (e) => {
        if (this._net !== net || e.fatal) return; // fatal errors end in `close`/a rejected connect
        // chat / vote refusals are the chat panel's business (grey line via chatRateLimitedAt), not a lobby error banner
        if (e.code === "chatRate" || e.code === "badVote" || (e.code === "badMessage" && !net.chatSupported)) {
          for (const cb of [...this.chatListeners]) cb();
          return;
        }
        this.dispatch({ type: "lobbyError", message: e.message });
      }),
      net.on("close", (e) => {
        if (this._net !== net) return;
        this.handleDisconnect(e.reason);
      }),
    ];
    this.wireWindow();
    try {
      await net.connect(url, name, this.sessionCar, this._settings.avatar);
    } catch (e) {
      if (this._net === net) this.dropNet(); // not when the player moved on (or began a second connect): that already dropped it
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  /** Host: change the lobby's map / lap count (the server's lobby update confirms it). */
  setOnlineLobby(mapId: string, laps: number): void {
    this._net?.setLobby(mapId, laps);
  }

  /** Host: the number and difficulty of server-side AI bots (the server clamps and confirms with a lobby update). */
  setOnlineBots(count: number, difficulty: BotDifficulty): void {
    this._net?.setBots(count, difficulty);
  }

  // v30 lobby chat + track vote. Chat is NOT part of AppState (a line must not rebuild the whole menu and lose the input's
  // focus / draft): the menu subscribes with `onChatChange` and redraws just the chat panel. Votes travel in the lobby
  // state (`LobbyPlayer.vote`), so they re-render with the normal lobby update.
  private readonly chatListeners = new Set<() => void>();

  /** Calls `cb` when the chat lines change (a line, the history on joining) or a chat refusal arrives (`chatRate`,
   *  chat unsupported). Returns the unsubscribe. */
  onChatChange(cb: () => void): () => void {
    this.chatListeners.add(cb);
    return () => this.chatListeners.delete(cb);
  }

  /** Online: say something in the lobby chat (the server cleans it, rate limits it and echoes it back as a line). */
  sendChat(text: string): void {
    this._net?.sendChat(text);
  }

  /** Online: vote for a map for the next race (null removes the vote); the lobby update shows it. Never changes the map. */
  voteMap(mapId: string | null): void {
    this._net?.vote(mapId);
  }

  /** Chat lines of this online session (oldest first, at most 100; kept across a race, gone once online is left). */
  get chatLines(): readonly ChatLine[] {
    return this._net?.chatLines ?? [];
  }

  /** False when the server is too old to know chat (the UI hides the input). */
  get chatSupported(): boolean {
    return this._net?.chatSupported ?? true;
  }

  /** Date.now() of the last "chatting too fast" refusal, 0 = none. */
  chatRateLimitedAt(): number {
    return this._net?.chatRateLimitedAt ?? 0;
  }

  /** Host: hand the host role to another human player (the server's lobby update moves the HOST badge). */
  giveOnlineHost(playerId: number): void {
    this._net?.giveHost(playerId);
  }

  /** Online lobby: picks this player's car (stored like the single player choice, sent to the server). */
  setOnlineCar(carClass: CarClassId, look: CarLook): void {
    this.setSessionCar(carClass); // for this session only: the saved default car (Garage) is untouched
    this._net?.setCar(carClass, look);
  }

  /** Picks the player's avatar (saved at once); online it is also sent to the server. */
  setAvatar(av: string): void {
    const avatar = sanitizeAvatar(av);
    if (avatar === this._settings.avatar) return;
    this.updateSettings({ avatar });
    this._net?.setAvatar(avatar);
  }

  /** Host: start the race. */
  startOnline(): void {
    this._net?.start();
  }

  /** Leaves the server and goes to the multiplayer menu. */
  leaveOnline(): void {
    this.raceToken++;
    this.disposeSession();
    this.dropNet();
    this.dispatch({ type: "leaveOnline" });
  }

  /** Lobby, while a race runs that this player is not in: watch it (the server answers with a spectator raceStart,
   *  which loads the race through beginOnlineRace, or with a `noRace` error shown in the lobby). */
  spectateOnline(): void {
    const s = this._state;
    if (s.kind !== "lobby" || s.lobby.phase !== "race") return;
    this._net?.spectate();
  }

  /** A spectator leaves the race it watches (pause menu "Back to Lobby", loading Cancel): back to the lobby, still
   *  connected. No-op unless watching. */
  stopSpectating(): void {
    const net = this._net;
    const s = this._state;
    if (!net || !("setup" in s) || !s.setup.spectator || s.kind === "results") return;
    this.raceToken++;
    this.loadProfiler.abort();
    this.disposeSession();
    net.stopSpectating();
    if (net.lobby && net.playerId !== null)
      this.dispatch({ type: "backToLobby", lobby: net.lobby, playerId: net.playerId });
  }

  /** Results -> lobby (the server has the lobby phase running or still has the race going for others). */
  backToLobby(): void {
    const net = this._net;
    if (this._state.kind !== "results" || !net?.lobby || net.playerId === null) return;
    this.raceToken++;
    this.disposeSession();
    this.dispatch({ type: "backToLobby", lobby: net.lobby, playerId: net.playerId });
  }

  /** Online sandbox: connects to a `--debug` server, builds the lobby from the scenario and starts the race. The race
   *  start event then creates the session (beginOnlineRace), which creates the controller. */
  private async startSandboxOnline(setup: SandboxSetup, token: number): Promise<void> {
    const [{ BrowserOnlineTarget }, sandboxMod] = await Promise.all([
      import("../sandbox/BrowserOnlineTarget"),
      import("./SandboxController"),
    ]);
    this.sandboxMod = sandboxMod;
    const def = sandboxMod.normalizeScenario(setup.def);
    setup = { ...setup, def };
    await this.connectOnline(setup.serverUrl, "Viewer", setup);
    const net = this._net;
    if (!net || token !== this.raceToken) return;
    const target = new BrowserOnlineTarget(net, this.sandboxLag, def);
    this.sandboxTarget = target;
    await target.prepare();
  }

  private onNetLobby(net: NetClient, lobby: NonNullable<NetClient["lobby"]>): void {
    if (this._net !== net || net.playerId === null) return;
    if (this.sandboxOnline) return; // the sandbox has no lobby screen; its target drives the lobby
    const s = this._state;
    if ((s.kind === "race" || s.kind === "paused" || s.kind === "loading") && lobby.phase === "lobby") {
      // the race ended without a result for us: drop the session before the lobby shows
      this.raceToken++;
      this.disposeSession();
    }
    this.dispatch({ type: "lobbyUpdate", lobby, playerId: net.playerId });
    if (this.autostart && net.isHost && lobby.phase === "lobby" && lobby.players.length >= 2) net.start();
  }

  private handleDisconnect(message: string): void {
    this.raceToken++;
    this.disposeSession();
    this.dropNet();
    this.dispatch({ type: "disconnected", message });
  }

  private netInputNow(): InputState {
    if (this._state.kind !== "race") {
      sharedResetConfirm().cancel(); // loading, pause overlay, results: neutral (and no armed reset)
      return NEUTRAL;
    }
    const keys = this.netInput?.poll() ?? NEUTRAL; // polled anyway: it tracks the last-used device for the prompts
    if (this._session?.spectating) {
      // spectating: the own car is done; nothing is sent (the spectate keys overlap the fire / steer keys) and Look back
      // does not flip the camera
      this._session.setLookBack(false);
      return NEUTRAL;
    }
    this._session?.setLookBack(keys.lookBack); // the rear camera is local (not predicted by the server)
    // ?autodrive: the autopilot drives; the item and reset buttons still come from the keyboard/gamepad
    if (this.autodrive && this._session)
      return {
        ...this._session.viewAutopilotInput(),
        useItem: keys.useItem,
        useSecondary: keys.useSecondary,
        useFront: keys.useFront,
        lookBack: keys.lookBack,
        reset: keys.reset,
      };
    return keys;
  }

  /** Loads the race the server started (or, `spectator`, the running race this client asked to watch: a replica with
   *  no own racer, see RaceSession.pureSpectator). */
  private async beginOnlineRace(net: NetClient, spectator = false): Promise<void> {
    if (this._net !== net) return;
    const sb = this.sandboxOnline;
    if (spectator && sb) return; // the online sandbox's viewer races; it never asks to watch
    if (spectator && this._state.kind !== "lobby") return; // asked from the lobby only (a stale answer: ignore)
    const token = ++this.raceToken;
    this.raceStartedAt = nextRaceStamp(this.raceStartedAt, Date.now());
    this.gpuErrBase = gpuErrorCount();
    this.disposeSession();
    const setup: RaceSetup = sb
      ? { mapId: net.mapId, laps: net.laps, mode: "sandbox", sandbox: sb }
      : { mapId: net.mapId, laps: net.laps, mode: "multiplayer", ...(spectator ? { spectator: true } : {}) };
    this.loadProfiler.start(setup.mapId);
    this.dispatch({ type: "startRace", setup });
    const map = getMap(setup.mapId);
    if (!map) {
      this.dispatch({ type: "loadFailed" });
      this.handleDisconnect(`The server chose a map this version does not have ("${setup.mapId}").`);
      return;
    }
    this.netInput ??= new Input();
    let session: RaceSession;
    try {
      const sink = this.loadSink(token);
      sink.begin("assets");
      const assets = await this.getAssets();
      sink.end("assets");
      session = await RaceSession.create({
        profiler: sink,
        cancelled: () => token !== this.raceToken || this._net !== net,
        engine: this.engine,
        map,
        graphics: resolveGraphics(this._settings, this.offFlags),
        laps: setup.laps,
        assets,
        replica: net,
        ...(this.nearCarsOnline === undefined ? {} : { nearCars: this.nearCarsOnline }),
        audio: this.audio ?? undefined,
        // the idle warning: only where the server runs the activity rule (a multiplayer race; the online sandbox
        // turns the rule off) and for a racer (a spectator is never retired)
        ...(sb || spectator ? {} : { idleWarn: TUNING.race.idle }),
      });
    } catch (e) {
      if (e instanceof SliceCancelled) return; // superseded while loading: nothing to show
      if (token === this.raceToken && this._net === net) this.handleDisconnect("Could not load the race.");
      throw e;
    }
    if (token !== this.raceToken || this._net !== net) {
      session.dispose();
      return;
    }
    await this.verifyFrame(session, token);
    if (token !== this.raceToken || this._net !== net) {
      session.dispose();
      return;
    }
    this._session = session;
    this.frameClock.reset();
    // v0.48: once only bots are left, the host may end the race (the role cannot change during a race)
    if (!sb && !spectator) session.setEndRaceRole(net.isHost ? "host" : "guest");
    if (sb && this.sandboxTarget && this.sandboxMod) {
      this._sandbox = new this.sandboxMod.SandboxController({
        app: this,
        session,
        setup: sb,
        canvas: this.canvas,
        online: this.sandboxTarget,
      });
      this._sandbox.start();
    }
    this.wireWindow();
    if (!sb) {
      // Own load done: tell the server, then keep the loading screen ("Waiting for other players") until its race
      // loop runs (the first snapshot arrives); a slow player is waited for at most WAIT_FOR_PLAYERS_MS here. A
      // spectator is never waited for (the server ignores its ready): its first snapshot came with the raceStart.
      if (!spectator) net.ready();
      if (net.snapshots().length === 0) this.loadProfiler.waiting();
      const t0 = Date.now();
      while (
        token === this.raceToken &&
        this._net === net &&
        net.snapshots().length === 0 &&
        Date.now() - t0 < WAIT_FOR_PLAYERS_MS
      )
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      if (token !== this.raceToken || this._net !== net) return;
      this.dispatch({ type: "raceReady" });
    } else {
      this.dispatch({ type: "raceReady" });
      net.ready();
    }
    this.startPerfCounters(session);
    void this.loadProfiler.finish();
  }

  /** Detaches and closes the online client (no events afterwards). */
  private dropNet(): void {
    for (const u of this.netUnsubs) u();
    this.netUnsubs = [];
    this.sandboxTarget?.dispose(); // removes its server-side bots while the connection is still open
    this.sandboxTarget = null;
    this.sandboxLag = null;
    this.sandboxOnline = null;
    this._net?.leave();
    this._net = null;
    this.netInput?.dispose();
    this.netInput = null;
    this.wireWindow();
  }

  /** Pause on page hide (every device) and, in touch mode, on a portrait orientation. */
  private setupTouch(): void {
    if (typeof document === "undefined") return;
    document.addEventListener("visibilitychange", this.onVisibility);
    if (!this._touchMode) return;
    if (typeof window.matchMedia === "function") {
      this.portraitQuery = window.matchMedia("(orientation: portrait)");
      this.portraitQuery.addEventListener("change", this.onOrientation);
    }
    const tc = enableTouchControls();
    if (!tc) return;
    tc.onPause = () => this.pause();
    tc.onScoreboard = () => {
      if (this._state.kind === "race") this.scoreboard.toggle();
    };
    tc.onEndRace = () => {
      if (this._state.kind === "race") this.endRace();
    };
    tc.onSpectate = (dir) => {
      if (this._state.kind === "race") this._session?.spectateCycle(dir);
    };
    tc.onCoachSeen = () => this.setTouchSettings({ coachSeen: true });
    tc.setOptions(this._settings.touch);
    // Offline and online races are both a RaceSession (online: replicated cars with a speed), so one source serves both.
    tc.setVehicleSource(() => {
      const car = this._session?.ownCar; // the pedals drive the own car (spectating watches another)
      return car ? { speedKmh: car.speedKmh, driftMinSpeedKmh: car.spec.driftMinSpeedKmh } : null;
    });
    this.onStateChange(() => {
      tc.setOptions(this.touchOptions(this._settings.touch)); // tutorial in / out: the coach suppression follows
      this.syncTouchVisibility();
    });
    this.syncTouchVisibility();
  }

  /** The overlay shows only in a race, in touch mode, while the last device used is not a gamepad. */
  private syncTouchVisibility(): void {
    const tc = sharedTouchControls();
    if (!tc) return;
    tc.setVisible(this._state.kind === "race" && sharedInputDevice().device !== "pad");
  }

  /** Updates the touch settings (stored, pushed live into the overlay). */
  setTouchSettings(patch: Partial<TouchSettings>): void {
    const cur = this._settings.touch;
    const schemeChanged =
      (patch.scheme !== undefined && patch.scheme !== cur.scheme) ||
      (patch.pedalDrift !== undefined && patch.pedalDrift !== cur.pedalDrift);
    const touch: TouchSettings = { ...cur, ...patch, ...(schemeChanged ? { coachSeen: false } : {}) };
    this.updateSettings({ touch });
    sharedTouchControls()?.setOptions(this.touchOptions(touch));
  }

  /** The touch options pushed into the overlay: in a tutorial race the first-race coach never shows (the tutorial cards
   *  teach the controls; a scheme change mid-tutorial resets the stored `coachSeen` for the next real race only). */
  private touchOptions(touch: TouchSettings): TouchSettings {
    return setupOf(this._state)?.mode === "tutorial" ? { ...touch, coachSeen: true } : touch;
  }

  /** Stores the render frame cap (0 = uncapped); the frame loop reads it every frame (live). */
  setFrameCap(frameCap: 0 | 30 | 60): void {
    this.updateSettings({ frameCap });
  }

  onSettingsChange(cb: (s: UserSettings) => void): () => void {
    this.settingsListeners.add(cb);
    return () => this.settingsListeners.delete(cb);
  }

  updateSettings(patch: Partial<UserSettings>): void {
    const before = this._settings;
    this._settings = { ...before, ...patch, version: DEFAULT_SETTINGS.version };
    saveSettings(this._settings);
    accountSync()?.settings(before, this._settings);
    if ("audio" in patch) this.audio?.setVolumes(this._settings.audio);
    if ("vibration" in patch) this.rumble?.setLevel(this._settings.vibration);
    for (const cb of [...this.settingsListeners]) cb(this._settings);
    if ("graphicsPreset" in patch || "graphicsOverrides" in patch) this.scheduleGraphicsApply();
  }

  /** Takes over the settings of the save now in use (signed in or out, or changed on another device). A running race keeps its car. */
  adoptSettings(): void {
    const before = this._settings;
    this._settings = loadSettings();
    if (JSON.stringify(before) === JSON.stringify(this._settings)) return;
    const s = this._settings;
    if (this._state.kind === "menu" && s.carClass !== before.carClass) this._sessionCar = null;
    if (this._state.kind === "menu" && s.lastMapId !== before.lastMapId)
      this._selectedMapId = menuMaps(this._debug).find((m) => m.id === s.lastMapId)?.id ?? this._selectedMapId;
    this.audio?.setVolumes(s.audio);
    this.rumble?.setLevel(s.vibration);
    applyLiveSettings(s);
    for (const cb of [...this.settingsListeners]) cb(s);
  }

  /** Live graphics: the running session (race, pause, sandbox) re-resolves the settings once the user stops
   *  changing them (sliders fire continuously while dragging). The session serialises overlapping applies. */
  private scheduleGraphicsApply(): void {
    if (!this._session) return;
    if (this.graphicsTimer !== null) clearTimeout(this.graphicsTimer);
    this.graphicsTimer = setTimeout(() => {
      this.graphicsTimer = null;
      const session = this._session;
      if (!session) return;
      session
        .applyGraphics(resolveGraphics(this._settings, this.offFlags))
        .catch((e) => console.error("[App] applying graphics failed", e));
    }, GRAPHICS_APPLY_DEBOUNCE_MS);
  }

  private cancelGraphicsApply(): void {
    if (this.graphicsTimer !== null) clearTimeout(this.graphicsTimer);
    this.graphicsTimer = null;
  }

  // ------------------------------------------------------------------ session / debug

  /** Debug: (re)starts the first-use counters on the session that just became ready. */
  private startPerfCounters(session: RaceSession): void {
    this.perfCountersHook?.dispose();
    this.perfCountersHook =
      typeof window === "undefined" || !this.debugMods
        ? null
        : this.debugMods.perfCounters.installPerfCounters(session.scene);
  }

  private disposeSession(): void {
    this.perfCountersHook?.dispose();
    this.perfCountersHook = null;
    this.cancelGraphicsApply();
    this._sandbox?.dispose();
    this._sandbox = null;
    this.disposeTutorialOverlay();
    this._session?.dispose();
    this._session = null;
    this.frameClock.reset();
    this.wireWindow();
  }

  /** window.__game = current session's DebugApi + runScenarios, formatResults, scene, renderNow, app. */
  private wireWindow(): void {
    if (typeof window === "undefined") return;
    if (!this._debug) return; // window.__game only exists in debug mode
    const session = this._session;
    const mods = this.debugMods;
    const loadTools = {
      loadProfile: (): LoadReport => this.loadProfiler.report(),
      loadProbe: (opts?: LoadProbeOptions): Promise<LoadProbeReport> => runLoadProbe(this, opts),
      prefetchStats: (): PrefetchStats => this.prefetcher.stats(),
      perfCounters: (action?: "reset"): PerfCounterReport | null => {
        const c = this.perfCountersHook;
        if (!c) return null;
        if (action === "reset") c.reset();
        return c.read();
      },
      perfSweep: (opts?: PerfSweepOptions): Promise<PerfSweepResult> => mods!.perfSweep.perfSweep(this, opts),
      gpuInfo: (): GpuProfile | null => getGpuProfile(),
      audioStats: (): AppAudioStats | null => {
        const st = this.audio?.stats() ?? null;
        return st && this._session?.audio ? Object.assign(st, { race: this._session.audio.stats() }) : st;
      },
    };
    const api: GameWindowApi = session
      ? Object.assign(session.debug, loadTools, {
          runScenarios: (filter?: string) => mods!.scenarios.runScenarios(session.debug, filter),
          benchmark: (seconds?: number) => mods!.benchmark.benchmark(session.scene, session.debug, seconds),
          passTimes: (seconds?: number) => mods!.benchmark.passTimes(session.scene, session.debug, seconds),
          dynRes: (): DynResInfo => ({
            enabled: session.dynamicResolutionEnabled,
            scale: this.dynRes.scale,
            budgetMs: this.frameClock.refreshPeriod * 1000,
            medianMs: this.dynRes.medianS * 1000,
            lastChange: this.dynRes.lastChangeT < 0 ? null : this.dynRes.lastChangeT,
          }),
          pacer: (): PacerInfo => ({
            enabled: this._settings.steadyFrames && this._settings.frameCap === 0,
            divisor: this.pacer.divisor,
            refreshHz: this.pacer.refreshPeriod > 0 ? 1 / this.pacer.refreshPeriod : 0,
            missShare: this.pacer.missShare,
            probeWaitS: this.pacer.probeWaitS,
          }),
          formatResults: mods!.scenarios.formatResults,
          scene: session.scene,
          /** Runs one render frame now (the pane may be hidden and requestAnimationFrame throttled). */
          renderNow: () => {
            session.renderNow();
            this.setCanvasShown(true); // a hidden pane drives frames by hand, bypassing the render loop
          },
          app: this,
          ...(this._net ? { net: this._net } : {}),
        })
      : { app: this, ...loadTools, ...(this._net ? { net: this._net } : {}) };
    (window as unknown as { __game: GameWindowApi }).__game = api;
  }
}
