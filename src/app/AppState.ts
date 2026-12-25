// App-level contracts: the state machine states, race setup and user settings. Pure data/logic;
// the DOM menu (src/ui/menu) is a view that renders these and calls App methods.
import { DEFAULT_VIBRATION } from "../input/rumbleSetting";
import type { VibrationSetting } from "../input/rumbleSetting";
import type { KeyBindingOverrides } from "../input/keymap";
import type { BotDifficulty } from "../ai/types";
import { defaultCarLook } from "../vehicle/carLook";
import type { CarLook } from "../vehicle/carLook";
import type { LobbyInfo, PlayerId } from "../net/protocol";
import type { ScenarioDef } from "../sandbox/scenario";
import type { GraphicsConfig, GraphicsPreset } from "./GraphicsConfig";
import type { GpuWorkaround } from "./gpuQuirks";
import type { TutorialRun } from "../tutorial/script";
import type { RacerDamageStats } from "../race/DamageLedger";
import type { CashReceipt } from "../race/earnings";
import { DEFAULT_CAR_CLASS } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { DEFAULT_CAR_COLOR } from "../vehicle/paintSwatches";
import { DEFAULT_AVATAR } from "../race/avatars";
import type { ArenaOptions, GameMode } from "../arena/arenaSetup";
import type { ArenaResult } from "../arena/arenaMatch";
import type { CupRun } from "../race/cup";

/** A debug sandbox race (src/app/SandboxController.ts): the scenario being built/played and, online, the server. */
export interface SandboxSetup {
  def: ScenarioDef;
  /** Online scenarios: a `--debug` game server. */
  serverUrl: string;
}

export interface RaceSetup {
  mapId: string;
  laps: number;
  /** v40 battle arena: "lastStanding" / "koRace" on an arena map; absent = "race" (owned by the arena, roadmap 3.1). */
  gameMode?: GameMode;
  /** Arena options (lives, KO race length); only with an arena `gameMode`. */
  arena?: ArenaOptions;
  /** "sandbox": debug sandbox (never shows the results screen; `sandbox` is set). "tutorial": the tutorial on the
   *  Training Grounds map (docs/PLAN-v16-tutorial.md): offline, no records, ends on the `tutorialDone` screen. */
  mode: "singlePlayer" | "multiplayer" | "sandbox" | "tutorial";
  sandbox?: SandboxSetup;
  /** Single player: the player's car class and linear paint colour (default striker / the default swatch). */
  carClass?: CarClassId;
  color?: [number, number, number];
  /** v37: the player's cosmetic look (its `paint` equals `color`). */
  look?: CarLook;
  /** Single player: the AI opponents (the `?racers=N` debug flag wins over it). */
  bots?: {
    count: number;
    difficulty: BotDifficulty;
    /** the bots' names (the App's order); absent = the race picks seeded ones */ names?: readonly string[];
    /** Grand Prix: the seed of the bots' class / paint / look deal, the same for every race of a cup; absent = a fresh random deal per race. */
    dealSeed?: number;
  };
  /** Offline: race with upgrades (the player's bought stages, tuned bots). Absent = the setting (`UserSettings.upgrades`) while the upgrades feature is visible. */
  upgrades?: boolean;
  /** Grand Prix (docs/PLAN-v39-grand-prix.md): the series this race belongs to (`raceIndex` = this race). Owned by the cup flow. */
  cup?: CupRun;
  /** Tutorial only: "newItems" plays the short run of the v23 items (the "New items" card); default the whole tutorial. */
  tutorialRun?: TutorialRun;
  /** "newItems" run: the tutorial version the player has seen; only steps added since are played (script.ts `newItemSteps`). */
  tutorialSince?: number;
  /** Multiplayer: this client only watches the race (a late joiner's "Spectate race"; no own racer). */
  spectator?: boolean;
}

export type AppState =
  | { kind: "boot" }
  /** `notice`: a message shown on the screen (e.g. why the server connection ended). */
  | { kind: "menu"; screen: MenuScreen; notice?: string }
  /** Online lobby (connected to a server, no race running for us). `error`: last non-fatal server error. */
  | { kind: "lobby"; lobby: LobbyInfo; playerId: PlayerId; error?: string }
  | { kind: "loading"; setup: RaceSetup }
  | { kind: "race"; setup: RaceSetup }
  | { kind: "paused"; setup: RaceSetup; screen: "pause" | "settings" }
  | { kind: "results"; setup: RaceSetup; result: RaceResult }
  /** The tutorial was finished (crossed the line): the completion screen. `completed`: step ids done (not skipped). */
  | { kind: "tutorialDone"; setup: RaceSetup; completed: readonly string[] };

export type MenuScreen =
  "main" | "singlePlayer" | "multiplayer" | "settings" | "sandbox" | "garage" | "cups" | "account";

/** One row of the finish scoreboard. */
export interface Standing {
  /** Display name (src/race/drivers.ts); the player is "You". */
  name: string;
  /** Avatar id (race/avatars.ts); absent in old stored results (the view derives it from the name). */
  avatar?: string;
  isPlayer: boolean;
  /** 1-based. Finished cars by finish time, then the rest by race progress. */
  position: number;
  finished: boolean;
  /** Race time at the finish line, seconds; null while not finished. */
  totalTime: number | null;
  /** Fastest completed lap, seconds; null without a completed lap. */
  bestLap: number | null;
  lapsCompleted: number;
  /** "" for the winner, "+3.214" (seconds behind the winner), "+1 lap", or "DNF". */
  gap: string;
  /** Damage stats (rounded points; absent in old stored results and where no ledger ran). */
  stats?: StandingStats;
}

/** One standings row's damage numbers (`DamageLedger`, rounded). */
export interface StandingStats {
  dealt: number;
  wrecks: number;
  taken: number;
  hits: number;
}

/** Personal best for a map + lap count (src/app/Records.ts), filled in by App, not the session. */
export interface RecordInfo {
  /** Stored best total time before this race, or null if there was none. */
  previousBest: number | null;
  /** Stored best single lap before this race, or null. */
  previousBestLap: number | null;
  /** Class that set the stored best total time (null: none stored or unknown). */
  previousBestClass: CarClassId | null;
  isNewRecord: boolean;
  isNewBestLap: boolean;
}

export interface RaceResult {
  mapId: string;
  laps: number;
  /** Total race time, seconds (sim time since GO). */
  totalTime: number;
  lapTimes: number[];
  /** Fastest lap of the player, seconds. */
  bestLap: number;
  /** Finishing position, 1-based. */
  position: number;
  /** All cars, ordered by position. */
  standings: Standing[];
  /** The player's car class. Absent in old data and in the headless sim (striker). */
  carClass?: CarClassId;
  /** Set by App after comparing with the stored records; absent in the headless sim. */
  record?: RecordInfo;
  /** The viewing player's own damage detail (rounded). Absent in old data. */
  myStats?: RacerDamageStats;
  /** Standings index of the racer who dealt the most damage (ties: the higher position); absent if nobody dealt any. */
  mostDamage?: number;
  /** Online: the result of a race this client only watched (a late joiner's `spectate`): no `isPlayer` row, position
   *  0, no lap times, no `myStats`; `totalTime` is the winner's. The results screen shows the winner instead. */
  spectator?: boolean;
  /** v40 arena modes: KOs, deaths, lives and damage per racer, best first (`standings` has the same order). Absent in a race. */
  arena?: ArenaResult;
  /** v37 WP6b: what the race paid (set by App through `awardCash`; absent in the tutorial, the sandbox, for a spectator and in the headless sim). */
  earnings?: CashReceipt;
  /** Grand Prix: the cup run after this race was scored and the run as the race started (the points panel's arrows). Absent outside a cup. */
  cup?: {
    run: CupRun;
    before: CupRun;
    /** The cup's own pay, set on the last race (`awardCash("cup:<runId>")`). */
    cash?: CashReceipt;
    /** The stored cup best after the last race: the record line of the podium. */
    record?: { isBest: boolean; bestPoints: number; previousBestPoints: number | null };
  };
}

export interface UserSettings {
  /** Bump when the shape changes; older stored settings are discarded/migrated. */
  version: 2;
  graphicsPreset: GraphicsPreset;
  /** Per-key overrides on top of the preset (only keys the user changed). */
  graphicsOverrides: Partial<Omit<GraphicsConfig, "preset" | "post">>;
  /** Applied on next page load. */
  renderer: "auto" | "webgpu" | "webgl";
  audio: { master: number; music: number; effects: number }; // placeholders, 0..1
  lastMapId: string;
  lastLaps: number;
  /** Single player car (garage screen). Missing / invalid stored values fall back individually (no version bump). */
  carClass: CarClassId;
  /** Linear paint albedo of the player's car. */
  carColor: [number, number, number];
  /** v37 WP5: the whole look (finish, second colour, livery, rim, tint); its `paint` is `carColor` (kept for older readers). Missing: the plain colour, metallic, no livery. */
  carLook: CarLook;
  /** Each class's saved look (edited in the garage, saved at once). A class with no entry has `classDefaultLook`. `carColor` / `carLook` mirror the default class's. */
  carLooks: Partial<Record<CarClassId, CarLook>>;
  /** Single player: AI opponents (0..7) and their difficulty. Missing / invalid values fall back individually. */
  botCount: number;
  botDifficulty: BotDifficulty;
  /** Single player: race with the upgrades you bought, against tuned bots (docs/PLAN-v37-wp6-upgrades.md). Default on; off = stock for everyone. */
  upgrades: boolean;
  /** Touch controls (input/TouchControls.ts). Missing / invalid fields fall back individually (no version bump). */
  touch: TouchSettings;
  /** Render frame cap: 0 = uncapped (the cap itself is applied by the performance work package). */
  frameCap: 0 | 30 | 60;
  /** Steady frame rate (app/framePacer.ts): with the frame cap off, lock to an even fraction of the screen's refresh rate
   *  when its full rate cannot be held. Missing / invalid values fall back to true. */
  steadyFrames: boolean;
  /** Minimap style: auto = rotating radar on touch, the full north-up map on desktop. Missing / invalid values fall back (no version bump). */
  minimap: MinimapSetting;
  /** The race setup's track sort (ui/menu/raceSetupModel.ts). Missing / invalid values fall back to "default" (no version bump). */
  trackSort: TrackSort;
  /** The track sort runs descending. Missing / invalid values fall back to false. */
  trackSortDesc: boolean;
  /** Show the FPS readout in the race HUD (debug mode always shows it). Missing / invalid values fall back to false. */
  showFps: boolean;
  /** Reset (R / pad Y / touch RESET) needs a second press within 3 s. Missing / invalid values fall back to true. */
  resetConfirm: boolean;
  /** The player's own keyboard keys (input/keymap.ts): only the actions they changed, each with its whole slot list.
   *  Missing / malformed entries are dropped individually (no version bump); {} = the defaults. */
  keyBindings: KeyBindingOverrides;
  /** Gamepad rumble: off, low or high (input/rumbleSetting.ts). Missing / invalid values fall back to "high". */
  vibration: VibrationSetting;
  /** Nametags above other cars in the race HUD (position + name). Missing / invalid values fall back to true. */
  nametags: boolean;
  /** Driver avatar id (race/avatars.ts; sanitised on load). */
  avatar: string;
  /** Floating damage numbers: all (dealt and taken), only the ones you deal, or off. Missing / invalid values fall back to "all". */
  damageNumbers: DamageNumbersSetting;
  /** The tutorial was finished or skipped once (the Single Player "New here?" card stops showing). Missing: false. */
  tutorialDone: boolean;
  /** The tutorial content version the player has seen or dismissed (script.ts `TUTORIAL_VERSION`). Missing: 1 for a player
   *  who did the tutorial before versions existed (tutorialDone), else 0. A done tutorial below the current version shows
   *  the one-time "New items" card on the main menu. */
  tutorialSeenVersion: number;
  /** Learned per-GPU graphics workarounds (app/gpuQuirks.ts, written by the broken-frame fallback). Missing / malformed
   *  entries are dropped individually (no version bump). */
  gpuWorkarounds: GpuWorkaround[];
}

export type MinimapSetting = "auto" | "rotating" | "fixed";

/** How the race setup's track rail orders the maps: the menu order, by difficulty or by lap length. */
export type TrackSort = "default" | "difficulty" | "length";
export type DamageNumbersSetting = "all" | "dealt" | "off";

export interface TouchSettings {
  mode: "auto" | "on" | "off";
  autoAccelerate: boolean;
  /** steering multiplier, 0.5..1.5 */
  sensitivity: number;
  /** Joystick: one stick steers, accelerates and brakes. Pedals: the stick steers, a brake pedal brakes. */
  scheme: "joystick" | "pedals";
  /** Pedals scheme: drift by braking while steering, or with a separate DRIFT button. */
  pedalDrift: "brake" | "button";
  buttonSize: "s" | "m" | "l";
  /** 0.3..1 */
  opacity: number;
  leftHanded: boolean;
  haptics: boolean;
  /** The first-race coach labels were shown. */
  coachSeen: boolean;
}

export const DEFAULT_TOUCH_SETTINGS: TouchSettings = {
  mode: "auto",
  autoAccelerate: false,
  sensitivity: 1,
  scheme: "joystick",
  pedalDrift: "brake",
  buttonSize: "m",
  opacity: 0.8,
  leftHanded: false,
  haptics: true,
  coachSeen: false,
};

export const DEFAULT_SETTINGS: UserSettings = {
  version: 2,
  graphicsPreset: "high",
  graphicsOverrides: {},
  renderer: "auto",
  audio: { master: 0.8, music: 0.6, effects: 0.8 },
  lastMapId: "pinewood-ridge",
  lastLaps: 3,
  carClass: DEFAULT_CAR_CLASS,
  carColor: [...DEFAULT_CAR_COLOR],
  carLook: defaultCarLook(),
  carLooks: {},
  botCount: 5,
  botDifficulty: "medium",
  upgrades: true,
  touch: { ...DEFAULT_TOUCH_SETTINGS },
  frameCap: 0,
  steadyFrames: true,
  minimap: "auto",
  trackSort: "default",
  trackSortDesc: false,
  showFps: false,
  nametags: true,
  avatar: DEFAULT_AVATAR,
  resetConfirm: true,
  keyBindings: {},
  vibration: DEFAULT_VIBRATION,
  damageNumbers: "all",
  tutorialDone: false,
  tutorialSeenVersion: 0,
  gpuWorkarounds: [],
};
