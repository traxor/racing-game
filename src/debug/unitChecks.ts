// Pure-logic unit suites, part of `npm run sim` (names start with "unit: ", so `npm run sim -- unit` runs only these).
// DOM-free, deterministic and fast; replaces the old scripts/probes/{app,menu-logic,solid-hash}.ts probes.
// Protocol validation, scenario format and interpolation suites live in unitChecksProtocol.ts.
import { branchSuites } from "./unitChecksBranches";
import { Scene } from "@babylonjs/core/scene";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { DEFAULT_SETTINGS } from "../app/AppState";
import type { AppState, RaceResult, RaceSetup, UserSettings } from "../app/AppState";
import { isOnlineSetup, setupOf, transition } from "../app/appStateMachine";
import type { AppEvent } from "../app/appStateMachine";
import { GRAPHICS_ENUMS, GRAPHICS_PRESETS, GRAPHICS_RANGES, applyOffFlags } from "../app/GraphicsConfig";
import type { GraphicsConfig, GraphicsPreset } from "../app/GraphicsConfig";
import { getRecord, memoryStore, submitResult } from "../app/Records";
import { parseSettings, resolveGraphics } from "../app/Settings";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { initPhysics } from "../core/Physics";
import { ALL_MAPS, getMap } from "../maps";
import { InterpDelay } from "../net/InterpDelay";
import { RttFilter } from "../net/RttFilter";
import type { LobbyInfo } from "../net/protocol";
import { solidPlacement } from "../scenery/Placement";
import { Track } from "../track/Track";
import { gridOrder } from "../race/grid";
import { TUNING } from "../config/tuning";
import { carTurnRadius, followShot, garageCamera, SHOT_SETTLE_S, stepShot } from "../ui/menu/garage/garageCamera";
import type { CameraShot } from "../ui/menu/garage/garageCamera";
import {
  PadNav,
  bestLapIndex,
  effectiveGraphics,
  formatLength,
  formatTime,
  isCustom,
  moveFocus,
  ordinal,
  trackLength,
  carStats,
  carClassStats,
  STAT_KEYS,
  withOverride,
} from "../ui/menu/menuLogic";
import type { Box } from "../ui/menu/menuLogic";
import { listScrollHints } from "../ui/menu/menuLogic";
import type { ScenarioDef } from "../sandbox/scenario";
import type { ScenarioResult } from "./scenarios";
import { aiSuite } from "./unitChecksAi";
import { assistSuites } from "./unitChecksAssist";
import { racecraftSuites } from "./unitChecksRacecraft";
import { aiLineSuites } from "./unitChecksAiLine";
import { aiRecoverySuites } from "./unitChecksAiRecovery";
import { corridorSuites } from "./unitChecksCorridor";
import { aiForkSuites } from "./unitChecksAiForks";
import { escapeSuites } from "./unitChecksEscape";
import { botFieldSuite, lockSuite } from "./unitChecksBots";
import { carClassSuite } from "./unitChecksCars";
import { perkSuites } from "./unitChecksPerks";
import { accountSuites } from "./unitChecksAccounts";
import { cashSuites } from "./unitChecksCash";
import { tuneSuites } from "./unitChecksTune";
import { handlingSuite } from "./unitChecksHandling";
import { interpolatorSuite, scenarioFormatSuite, validateSuites } from "./unitChecksProtocol";
import { budgetSuites } from "./budgetChecks";
import { boundaryWallSuites } from "./unitChecksBoundaryWall";
import { resultsSuites } from "./unitChecksResults";
import { citySuites } from "./unitChecksCity";
import { buildingSnapSuites } from "./unitChecksBuildingSnap";
import { snowSuites } from "./unitChecksSnow";
import { dynResSuites } from "./unitChecksDynRes";
import { framePacerSuites } from "./unitChecksFramePacer";
import { releaseNoteSuites } from "./unitChecksReleaseNotes";
import { wreckHookSuites } from "./unitChecksWreckHook";
import { shadowCullingSuites } from "./unitChecksShadowCulling";
import { viewCullingSuites } from "./unitChecksViewCulling";
import { gpuSuites } from "./unitChecksGpu";
import { iceSuites } from "./unitChecksIce";
import { iceHoleSuites } from "./unitChecksIceHoles";
import { respawnSuites } from "./unitChecksRespawn";
import { worldSuites } from "./unitChecksWorld";
import { worldEventSuites } from "./unitChecksWorldEvents";
import { ironGorgeSuites } from "./unitChecksIronGorge";
import { mapCardSuites } from "./unitChecksMapCard";
import { carLookSuites } from "./unitChecksCarLook";
import { avatarSuites } from "./unitChecksAvatars";
import { cupSuites } from "./unitChecksCup";
import { worldModelSuites } from "./unitChecksWorldModels";
import { tetherSuites } from "./unitChecksTether";
import { skyhammerSuites } from "./unitChecksSkyhammer";
import { aiSkySuites } from "./unitChecksAiSky";
import { netV23Suites } from "./unitChecksNetV23";
import { tunnelSuites } from "./unitChecksTunnel";
import { tunnelLightSuites } from "./unitChecksTunnelLight";
import { rainSuites } from "./unitChecksRain";
import { weatherSuites } from "./unitChecksWeather";
import { loadSuite } from "./unitChecksLoad";
import { staleBuildSuite } from "./unitChecksStaleBuild";
import { garageSuites } from "./unitChecksGarage";
import { weaponModelSuites } from "./unitChecksWeaponModels";
import { damagePartsSuites } from "./unitChecksDamageParts";
import { damageOpeningSuites } from "./unitChecksDamageOpenings";
import { deformSuites } from "./unitChecksDeform";
import { damageWireSuites } from "./unitChecksDamageWire";
import { killFeedSuites } from "./unitChecksKillFeed";
import { rumbleSuites } from "./unitChecksRumble";
import { damageSurfaceSuites } from "./unitChecksDamageSurface";
import { sceneryBuildSuites } from "./unitChecksSceneryBuild";
import { slicingSuites } from "./unitChecksSlicing";
import { mapSuites } from "./unitChecksMaps";
import { hudSuites } from "./unitChecksHud";
import { hudTouchSuites } from "./unitChecksHudTouch";
import { hudLabelSuites } from "./unitChecksHudLabels";
import { scoreboardSuites } from "./unitChecksScoreboard";
import { touchSuites } from "./unitChecksTouch";
import { mobilePerfSuites } from "./unitChecksMobilePerf";
import { menuTouchSuites } from "./unitChecksMenuTouch";
import { musicSuites } from "./unitChecksMusic";
import { sfxSuites } from "./unitChecksSfx";
import { engineAudioSuites } from "./unitChecksEngineAudio";
import { gearboxSuites } from "./unitChecksGearbox";
import { raceAudioSuites } from "./unitChecksRaceAudio";
import { weaponsSuites } from "./unitChecksWeapons";
import { concealmentSuites } from "./unitChecksConcealment";
import { chainshotSuites } from "./unitChecksChainshot";
import { debrisSuites } from "./unitChecksDebris";
import { grappleSuites } from "./unitChecksGrapple";
import { serverSuites } from "./unitChecksServer";
import { deploySuites } from "./unitChecksDeploy";
import { damageSuites } from "./unitChecksDamage";
import { tutorialSuites } from "./unitChecksTutorial";
import { landSuites } from "./unitChecksLand";
import { longMapSuites } from "./unitChecksLongMap";
import { roadOutlineSuites } from "./unitChecksRoadOutline";
import { longHudSuites } from "./unitChecksLongHud";
import { barrierRunSuites } from "./unitChecksBarrierRuns";
import { landmarkSuites } from "./unitChecksLandmarks";
import { newYorkSuites } from "./unitChecksNewYork";
import { containerPortSuites } from "./unitChecksContainerPort";
import { thamesSuites } from "./unitChecksThames";
import { meridianSuites } from "./unitChecksMeridian";
import { fiveBoroughsSuites } from "./unitChecksFiveBoroughs";
import { tutorialTextSuites } from "./unitChecksTutorialText";
import { tutorialAppSuites } from "./unitChecksTutorialApp";
import { tutorialMapSuites } from "./unitChecksTutorialMap";
import { tutorialStripSuites } from "./unitChecksTutorialStrip";
import { parkedPoolSuites } from "./unitChecksParkedPool";
import { tutorialV23Suites } from "./unitChecksTutorialV23";
import { chatSuites } from "./unitChecksChat";
import { setupSuites } from "./unitChecksSetup";
import { lobbySuites } from "./unitChecksLobby";
import { activitySuites } from "./unitChecksActivity";
import { missedGateSuites } from "./unitChecksMissedGate";
import { resetConfirmSuites } from "./unitChecksResetConfirm";
import { keymapSuites } from "./unitChecksKeymap";
import { hostLoadSuites } from "./unitChecksHostLoad";
import { idleWarningSuites } from "./unitChecksIdleWarning";
import { predictSuites } from "./unitChecksPredict";
import { predictionSuites } from "./unitChecksPrediction";
import { predictedFireSuites } from "./unitChecksPredictedFire";
import { raceEndSuites } from "./unitChecksRaceEnd";
import { spectateSuites } from "./unitChecksSpectate";
import { arenaSuites } from "./unitChecksArena";
import { scrapyardSuites } from "./unitChecksScrapyard";
import { arenaBotSuites } from "./unitChecksArenaBots";
import { arenaZoneSuites } from "./unitChecksArenaZone";
import { arenaHudSuites } from "./unitChecksArenaHud";
import { bodyDamageSuites } from "./unitChecksBodyDamage";
import { partDebrisSuites } from "./unitChecksPartDebris";
import { inputLatencySuites } from "./unitChecksInputLatency";
import { sunSuites } from "./unitChecksSun";
import { gunFxSuites } from "./unitChecksGunFx";
import { probeSliceSuites } from "./unitChecksProbeSlices";
import { splitTimeCells } from "../ui/hud/timeFormat";
import { UnitRecorder } from "./unitRecorder";

export interface UnitContext {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}
export interface UnitSuite {
  name: string;
  run: (r: UnitRecorder, ctx: UnitContext) => void | Promise<void>;
}

// ------------------------------------------------------------------ app state machine

function appStateMachine(r: UnitRecorder): void {
  const setup: RaceSetup = { mapId: "test-oval", laps: 3, mode: "singlePlayer" };
  const online: RaceSetup = { mapId: "test-oval", laps: 3, mode: "multiplayer" };
  const sbDef = (mode: "offline" | "online"): ScenarioDef => ({
    name: "x",
    mode,
    map: "test-oval",
    racers: [],
    duration: 1,
    steps: [],
    checks: [],
  });
  const sbOffline: RaceSetup = {
    mapId: "test-oval",
    laps: 1,
    mode: "sandbox",
    sandbox: { def: sbDef("offline"), serverUrl: "" },
  };
  const sbOnline: RaceSetup = {
    mapId: "test-oval",
    laps: 1,
    mode: "sandbox",
    sandbox: { def: sbDef("online"), serverUrl: "ws://x" },
  };
  const result = { totalTime: 1, lapTimes: [1], position: 1 } as unknown as RaceResult;
  const lobby = (phase: "lobby" | "race"): LobbyInfo => ({
    players: [],
    hostId: 1,
    mapId: "test-oval",
    laps: 3,
    phase,
  });
  const fin: AppEvent = { type: "finish", result };
  const run = (s: AppState, ...ev: AppEvent[]): AppState => ev.reduce((st, e) => transition(st, e), s);
  const boot: AppState = { kind: "boot" };
  const menu: AppState = { kind: "menu", screen: "main" };
  const race = (s: RaceSetup): AppState => ({ kind: "race", setup: s });
  const paused = (s: RaceSetup): AppState => ({ kind: "paused", setup: s, screen: "pause" });
  const results = (s: RaceSetup): AppState => ({ kind: "results", setup: s, result });
  const lobbyState: AppState = { kind: "lobby", lobby: lobby("lobby"), playerId: 1 };
  const kind = (s: AppState): string => s.kind;

  let s = transition(boot, { type: "startRace", setup });
  r.eq("boot -> loading", kind(s), "loading");
  s = transition(s, { type: "raceReady" });
  r.eq("loading -> race", kind(s), "race");
  s = transition(s, { type: "pause" });
  r.eq("race -> paused", kind(s), "paused");
  r.same("pause while paused is a no-op (same object)", transition(s, { type: "pause" }), s);
  s = transition(s, { type: "resume" });
  r.eq("paused -> race", kind(s), "race");
  s = transition(s, fin);
  r.eq("race -> results", kind(s), "results");
  s = transition(s, { type: "restart" });
  r.ok("results -> loading (restart keeps the setup)", s.kind === "loading" && s.setup === setup);
  s = transition(s, { type: "loadFailed" });
  r.eq("loadFailed -> menu", kind(s), "menu");
  r.same("quit from menu is a no-op", transition(s, { type: "quit" }), s);

  r.eq("showMenu defaults to main", transition(boot, { type: "showMenu" }), { kind: "menu", screen: "main" });
  r.eq("showMenu sandbox screen", transition(menu, { type: "showMenu", screen: "sandbox" }), {
    kind: "menu",
    screen: "sandbox",
  });
  r.same("raceReady only from loading", transition(menu, { type: "raceReady" }), menu);
  const rc = race(setup);
  r.same("loadFailed only from loading", transition(rc, { type: "loadFailed" }), rc);
  r.same("pause only from race", transition(menu, { type: "pause" }), menu);
  r.same("resume only from paused", transition(menu, { type: "resume" }), menu);
  const p = paused(setup);
  const ps = transition(p, { type: "openPauseSettings" });
  r.ok("pause -> pause settings", ps.kind === "paused" && ps.screen === "settings");
  r.same("openPauseSettings twice is a no-op", transition(ps, { type: "openPauseSettings" }), ps);
  const pb = transition(ps, { type: "closePauseSettings" });
  r.ok("pause settings -> pause", pb.kind === "paused" && pb.screen === "pause");
  r.same("closePauseSettings outside settings is a no-op", transition(p, { type: "closePauseSettings" }), p);
  r.same("openPauseSettings outside pause is a no-op", transition(menu, { type: "openPauseSettings" }), menu);

  r.same("finish while paused (single player) is ignored", transition(p, fin), p);
  r.eq("finish while paused (multiplayer) -> results", kind(transition(paused(online), fin)), "results");
  r.same("finish from the menu is ignored", transition(menu, fin), menu);
  const sbRace = race(sbOffline);
  r.same("finish in a sandbox race keeps the state (no results screen)", transition(sbRace, fin), sbRace);
  const sbOnRace = race(sbOnline);
  r.same("finish in an online sandbox race keeps the state", transition(sbOnRace, fin), sbOnRace);

  r.ok(
    "restart from race/paused/results keeps the setup",
    [race(setup), p, results(setup)].every((st) => {
      const n = transition(st, { type: "restart" });
      return n.kind === "loading" && n.setup === setup;
    }),
  );
  r.same("restart without a race is a no-op", transition(menu, { type: "restart" }), menu);
  r.eq(
    "quit from race/paused/results/lobby -> main menu",
    [race(setup), p, results(setup), lobbyState].map((st) => transition(st, { type: "quit" })),
    Array(4).fill({ kind: "menu", screen: "main" }),
  );
  r.same("quit from boot is a no-op", transition(boot, { type: "quit" }), boot);

  // setup classification and helpers
  r.eq(
    "isOnlineSetup: single / multi / sandbox offline / sandbox online",
    [setup, online, sbOffline, sbOnline].map(isOnlineSetup),
    [false, true, false, true],
  );
  r.eq("setupOf menu is null, race is its setup", [setupOf(menu), setupOf(race(setup))], [null, setup]);

  // online lobby flow
  const lu = (st: AppState, phase: "lobby" | "race" = "lobby"): AppState =>
    transition(st, { type: "lobbyUpdate", lobby: lobby(phase), playerId: 7 });
  r.ok(
    "lobbyUpdate from menu enters the lobby",
    lu(menu).kind === "lobby" && (lu(menu) as { playerId: number }).playerId === 7,
  );
  r.eq(
    "lobbyUpdate in the lobby replaces lobby state (error cleared)",
    kind(lu({ ...lobbyState, error: "boom" } as AppState)),
    "lobby",
  );
  r.ok(
    "lobbyUpdate in the lobby clears the old error",
    !("error" in lu({ kind: "lobby", lobby: lobby("lobby"), playerId: 1, error: "boom" })),
  );
  r.same("lobbyUpdate from boot is ignored", lu(boot), boot);
  r.eq(
    "lobbyUpdate (phase lobby) pulls an aborted online race back to the lobby",
    [race(online), paused(online), { kind: "loading", setup: online } as AppState].map((st) => lu(st).kind),
    ["lobby", "lobby", "lobby"],
  );
  const orc = race(online);
  r.same("lobbyUpdate (phase race) leaves an online race alone", lu(orc, "race"), orc);
  const ores = results(online);
  r.same("lobbyUpdate never replaces the online results screen", lu(ores), ores);
  const spRace = race(setup);
  r.same("lobbyUpdate does not touch a single player race", lu(spRace), spRace);
  r.eq("lobbyUpdate follows an online sandbox race back to the lobby", lu(race(sbOnline)).kind, "lobby");
  r.eq("lobbyUpdate ignores an offline sandbox race", lu(race(sbOffline)).kind, "race");

  const btl = (st: AppState): AppState => transition(st, { type: "backToLobby", lobby: lobby("lobby"), playerId: 2 });
  r.eq("backToLobby: online results -> lobby", btl(ores).kind, "lobby");
  const spRes = results(setup);
  r.same("backToLobby: single player results stay", btl(spRes), spRes);
  r.eq("backToLobby outside results is a no-op (race)", btl(race(online)).kind, "race");
  // a spectator (a late joiner watching, setup.spectator) leaves for the lobby from watching too
  const watch: RaceSetup = { ...online, spectator: true };
  r.eq(
    "backToLobby: a spectator's loading / race / pause menu -> lobby",
    [{ kind: "loading", setup: watch } as AppState, race(watch), paused(watch)].map((st) => btl(st).kind),
    ["lobby", "lobby", "lobby"],
  );
  r.eq("backToLobby: a spectator's results -> lobby", btl(results(watch)).kind, "lobby");
  r.eq("finish while watching -> results", kind(transition(race(watch), fin)), "results");
  const wr = race(watch);
  r.same("lobbyUpdate (phase race) leaves a spectator watching", lu(wr, "race"), wr);
  r.eq("lobbyUpdate (phase lobby) pulls a spectator of an aborted race back", lu(race(watch)).kind, "lobby");

  const le = transition(lobbyState, { type: "lobbyError", message: "not host" });
  r.ok("lobbyError sets the error on the lobby", le.kind === "lobby" && le.error === "not host");
  r.same("lobbyError outside the lobby is ignored", transition(menu, { type: "lobbyError", message: "x" }), menu);

  r.same(
    "disconnected before boot finished is ignored",
    transition(boot, { type: "disconnected", message: "x" }),
    boot,
  );
  r.eq(
    "disconnected mid-race -> main menu with a notice",
    transition(race(online), { type: "disconnected", message: "server went away" }),
    { kind: "menu", screen: "main", notice: "server went away" },
  );
  r.eq(
    "disconnected in lobby -> main menu with a notice",
    transition(lobbyState, { type: "disconnected", message: "bye" }),
    { kind: "menu", screen: "main", notice: "bye" },
  );

  const lo = (st: AppState): AppState => transition(st, { type: "leaveOnline" });
  r.eq(
    "leaveOnline from lobby/online race/results/sandbox -> multiplayer menu",
    [lobbyState, race(online), ores, race(sbOnline)].map(lo),
    Array(4).fill({ kind: "menu", screen: "multiplayer" }),
  );
  r.same("leaveOnline in a single player race is a no-op", lo(spRace), spRace);
  r.same("leaveOnline from the menu is a no-op", lo(menu), menu);

  // purity: inputs are never mutated
  const frozen = Object.freeze({ kind: "race", setup: Object.freeze({ ...setup }) }) as AppState;
  r.ok(
    "reducer does not mutate frozen input",
    (() => {
      try {
        transition(frozen, { type: "pause" });
        transition(frozen, fin);
        transition(frozen, { type: "restart" });
        return true;
      } catch {
        return false;
      }
    })(),
  );
  r.eq(
    "run helper sanity: boot -> start -> ready -> pause -> resume",
    run(boot, { type: "startRace", setup }, { type: "raceReady" }, { type: "pause" }, { type: "resume" }).kind,
    "race",
  );
}

// ------------------------------------------------------------------ graphics presets + settings

const PRESET_IDS = ["low", "medium", "high", "ultra"] as const;

function graphicsPresets(r: UnitRecorder): void {
  const keys = Object.keys(GRAPHICS_PRESETS.high).sort();
  r.eq("preset ids", Object.keys(GRAPHICS_PRESETS), [...PRESET_IDS]);
  const enums = GRAPHICS_ENUMS as Record<string, readonly string[]>;
  const ranges = GRAPHICS_RANGES as Record<string, readonly [number, number]>;
  for (const id of PRESET_IDS) {
    const cfg = GRAPHICS_PRESETS[id] as unknown as Record<string, unknown>;
    r.eq(`${id}: same key set as high`, Object.keys(cfg).sort(), keys);
    r.eq(`${id}: preset field names itself`, cfg.preset, id);
    const bad: string[] = [];
    for (const k of keys) {
      const v = cfg[k];
      if (v === undefined || v === null) bad.push(`${k} undefined`);
      else if (k in enums) {
        if (!enums[k]!.includes(v as string)) bad.push(`${k}=${JSON.stringify(v)} not in enum`);
      } else if (k in ranges) {
        const [lo, hi] = ranges[k]!;
        if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi)
          bad.push(`${k}=${JSON.stringify(v)} outside ${lo}..${hi}`);
      } else if (k !== "preset" && typeof v !== "boolean") bad.push(`${k}=${JSON.stringify(v)} is not boolean`);
    }
    r.eq(`${id}: every key defined and in range`, bad, []);
    const resolved = resolveGraphics({ ...DEFAULT_SETTINGS, graphicsPreset: id });
    r.eq(`${id}: resolves untouched`, resolved, GRAPHICS_PRESETS[id]);
    r.eq(`${id}: resolved config is complete`, Object.keys(resolved).sort(), keys);
    r.ok(`${id}: resolved config is a copy, not the preset`, resolved !== GRAPHICS_PRESETS[id]);
  }
  r.ok(
    "every enum/range key exists in the preset",
    [...Object.keys(enums), ...Object.keys(ranges)].every((k) => keys.includes(k)),
  );
  r.ok(
    "every enum list contains the values used by presets",
    PRESET_IDS.every((id) =>
      Object.entries(enums).every(([k, list]) =>
        list.includes((GRAPHICS_PRESETS[id] as unknown as Record<string, string>)[k]!),
      ),
    ),
  );
  r.ok(
    "presets scale: low <= medium <= high <= ultra in foliage and draw distance",
    (["foliageDensity", "drawDistance"] as const).every((k) =>
      PRESET_IDS.every((id, i) => i === 0 || GRAPHICS_PRESETS[PRESET_IDS[i - 1]!][k] <= GRAPHICS_PRESETS[id][k]),
    ),
  );
  // unknown preset id falls back to high
  const weird = { ...DEFAULT_SETTINGS, graphicsPreset: "nope" as unknown as GraphicsPreset };
  r.eq("resolveGraphics: unknown preset -> high", resolveGraphics(weird), GRAPHICS_PRESETS.high);
  // off flags
  const hi = DEFAULT_SETTINGS;
  const off = (...f: string[]): GraphicsConfig => resolveGraphics(hi, f);
  r.eq(
    "off flags apply last: shadows + ssao",
    [off("ssao", "shadows").shadows, off("ssao", "shadows").ssao],
    ["off", false],
  );
  r.ok(
    "off: overrides do not beat off flags",
    !resolveGraphics({ ...hi, graphicsOverrides: { bloom: true } }, ["bloom"]).bloom,
  );
  r.eq("off: aa/antiAliasing", [off("aa").antiAliasing, off("antiAliasing").antiAliasing], ["off", "off"]);
  r.eq(
    "off: taa downgrades only a taa config",
    [off("taa").antiAliasing, resolveGraphics({ ...hi, graphicsPreset: "low" }, ["taa"]).antiAliasing],
    ["fxaa", "fxaa"],
  );
  r.eq("off: msaa leaves taa alone", off("msaa").antiAliasing, "taa");
  r.eq(
    "off: ssr only downgrades high reflections",
    [resolveGraphics({ ...hi, graphicsPreset: "ultra" }, ["ssr"]).reflections, off("ssr").reflections],
    ["medium", "medium"],
  );
  r.eq("off: reflections/probe -> low", [off("reflections").reflections, off("probe").reflections], ["low", "low"]);
  r.eq("off: water -> low", off("water").waterQuality, "low");
  r.eq(
    "off: scenery zeroes foliage and grass, foliage only foliage",
    [
      off("scenery").foliageDensity,
      off("scenery").grassDensity,
      off("foliage").foliageDensity,
      off("foliage").grassDensity,
    ],
    [0, 0, 0, 1],
  );
  r.eq("off: grass", off("grass").grassDensity, 0);
  r.eq(
    "off: textures -> low, fsr -> scale 1",
    [off("textures").textureQuality, resolveGraphics({ ...hi, graphicsPreset: "low" }, ["fsr"]).renderScale],
    ["low", 1],
  );
  r.eq(
    "off: generic boolean keys",
    [
      off("post").post,
      off("skidMarks").skidMarks,
      off("motionBlur").motionBlur,
      off("lightShafts").lightShafts,
      off("atmosphere").atmosphere,
    ],
    [false, false, false, false, false],
  );
  r.eq(
    "off: unknown flags and non-boolean keys are ignored",
    [off("bogus", "preset", "drawDistance")],
    [GRAPHICS_PRESETS.high],
  );
  const base = { ...GRAPHICS_PRESETS.high };
  applyOffFlags(base, ["ssao", "shadows"]);
  r.eq("applyOffFlags does not mutate its input", base, GRAPHICS_PRESETS.high);
}

function settingsSuite(r: UnitRecorder): void {
  const D = DEFAULT_SETTINGS;
  const json = (o: unknown): string => JSON.stringify(o);
  const parse = (o: Record<string, unknown>): UserSettings => parseSettings(json({ ...D, ...o }));
  const isDefault = (s: UserSettings): boolean => JSON.stringify(s) === JSON.stringify(D);
  r.ok("null storage -> defaults", isDefault(parseSettings(null)));
  r.ok("empty string -> defaults", isDefault(parseSettings("")));
  r.ok("bad json -> defaults", isDefault(parseSettings("{nope")));
  r.ok(
    "json null / number / array / string -> defaults",
    ["null", "42", "[]", '"x"'].every((t) => isDefault(parseSettings(t))),
  );
  r.ok("round-trip of the defaults", isDefault(parseSettings(json(D))));
  // versions: only the current version is read; anything else is discarded wholesale (no migration exists)
  r.ok(
    "version 1 -> defaults (its overrides are not kept)",
    isDefault(parseSettings(json({ ...D, version: 1, graphicsPreset: "low", graphicsOverrides: { ssao: false } }))),
  );
  r.ok("version 3 (future) -> defaults", isDefault(parseSettings(json({ ...D, version: 3, graphicsPreset: "low" }))));
  r.ok(
    "missing / string / null version -> defaults",
    [undefined, "2", null].every((v) => isDefault(parseSettings(json({ ...D, version: v, graphicsPreset: "low" })))),
  );
  r.eq(
    "valid non-default settings are kept",
    parse({
      graphicsPreset: "low",
      renderer: "webgl",
      lastMapId: "sunset-canyon",
      lastLaps: 5,
      audio: { master: 0, music: 1, effects: 0.5 },
    }).graphicsPreset,
    "low",
  );
  const kept = parse({
    renderer: "webgpu",
    lastMapId: "sunset-canyon",
    lastLaps: 5,
    audio: { master: 0, music: 1, effects: 0.5 },
  });
  r.eq(
    "valid fields round-trip",
    [kept.renderer, kept.lastMapId, kept.lastLaps, kept.audio],
    ["webgpu", "sunset-canyon", 5, { master: 0, music: 1, effects: 0.5 }],
  );
  r.ok("extra top-level keys are dropped", !("junk" in parse({ junk: 1 })));
  // invalid top-level fields fall back to defaults (all or nothing)
  r.ok(
    "invalid preset -> defaults",
    ["x", 3, null, "__proto__", "toString"].every((p) => isDefault(parse({ graphicsPreset: p }))),
  );
  r.ok(
    "invalid renderer -> defaults",
    ["gl", 1, null].every((v) => isDefault(parse({ renderer: v }))),
  );
  r.ok(
    "audio: missing / non-object / out of range / wrong type -> defaults",
    [
      undefined,
      null,
      5,
      [],
      { master: 2, music: 0, effects: 0 },
      { master: -0.1, music: 0, effects: 0 },
      { master: "1", music: 0, effects: 0 },
      { master: 1, music: 0 },
    ].every((a) => isDefault(parse({ audio: a, graphicsPreset: "low" }))),
  );
  r.ok(
    "lastMapId: empty / non-string -> defaults",
    ["", 5, null].every((v) => isDefault(parse({ lastMapId: v, graphicsPreset: "low" }))),
  );
  r.ok(
    "lastLaps: 0 / 100 / 1.5 / string / negative -> defaults",
    [0, 100, 1.5, "3", -1, null].every((v) => isDefault(parse({ lastLaps: v, graphicsPreset: "low" }))),
  );
  r.eq(
    "lastLaps bounds 1 and 99 are accepted",
    [parse({ lastLaps: 1 }).lastLaps, parse({ lastLaps: 99 }).lastLaps],
    [1, 99],
  );
  // JSON cannot carry NaN/Infinity; 1e999 parses to Infinity
  r.ok(
    "audio Infinity (1e999) -> defaults",
    isDefault(parseSettings(json(D).replace('"master":0.8', '"master":1e999'))),
  );
  // overrides
  const ov = (o: unknown): UserSettings => parse({ graphicsPreset: "low", graphicsOverrides: o });
  r.eq("overrides: valid keys kept", ov({ ssao: true, shadows: "ultra", foliageDensity: 1.2 }).graphicsOverrides, {
    shadows: "ultra",
    ssao: true,
    foliageDensity: 1.2,
  });
  r.eq("overrides: unknown keys dropped", ov({ ssao: true, bogus: 1 }).graphicsOverrides, { ssao: true });
  r.eq("overrides: preset/post keys are not overridable", ov({ preset: "ultra", post: false }).graphicsOverrides, {});
  r.eq(
    "overrides: wrong types dropped",
    ov({ ssao: "yes", bloom: 1, foliageDensity: "1", shadows: 3 }).graphicsOverrides,
    {},
  );
  r.eq("overrides: unknown enum value dropped", ov({ shadows: "mega", antiAliasing: "dlss" }).graphicsOverrides, {});
  r.eq(
    "overrides: numbers clamp into their range",
    ov({ renderScale: 5, drawDistance: 0, foliageDensity: -3, grassDensity: 99 }).graphicsOverrides,
    { foliageDensity: 0, grassDensity: 1.5, drawDistance: 0.5, renderScale: 1 },
  );
  r.eq(
    "overrides: non-finite numbers dropped (null from NaN, 1e999 clamps/drops)",
    ov({ renderScale: null }).graphicsOverrides,
    {},
  );
  const inf = parseSettings(
    json({ ...D, graphicsPreset: "low", graphicsOverrides: { renderScale: 0 } }).replace(
      '"renderScale":0',
      '"renderScale":1e999',
    ),
  );
  r.eq("overrides: Infinity is dropped, not clamped", inf.graphicsOverrides, {});
  r.ok(
    "overrides: array / null / string -> defaults",
    [[], null, "x", 5].every((o) => isDefault(parse({ graphicsPreset: "low", graphicsOverrides: o }))),
  );
  r.ok(
    "overrides: missing key -> defaults (the shape is required)",
    (() => {
      const src: Record<string, unknown> = { ...D, graphicsPreset: "low" };
      delete src.graphicsOverrides;
      return isDefault(parseSettings(json(src)));
    })(),
  );
  r.ok(
    "prototype pollution via __proto__ override key is inert",
    (() => {
      const s = parseSettings(
        '{"version":2,"graphicsPreset":"low","graphicsOverrides":{"__proto__":{"ssao":true}},"renderer":"auto","audio":{"master":1,"music":1,"effects":1},"lastMapId":"a","lastLaps":3}',
      );
      return Object.keys(s.graphicsOverrides).length === 0 && !({} as Record<string, unknown>).ssao;
    })(),
  );
  // defaults() is a deep copy
  const a = parseSettings(null);
  a.audio.master = 0;
  a.graphicsOverrides.ssao = false;
  r.ok(
    "defaults are a deep copy (mutating a result never touches DEFAULT_SETTINGS)",
    D.audio.master === 0.8 && !("ssao" in D.graphicsOverrides),
  );
  // resolveGraphics
  r.eq(
    "overrides apply on top of the preset",
    resolveGraphics({ ...D, graphicsPreset: "low", graphicsOverrides: { ssao: true, shadows: "high" } }).shadows,
    "high",
  );
  r.eq(
    "parsed overrides always resolve to a complete, in-range config",
    resolveGraphics(ov({ renderScale: 9, ssao: true })).renderScale,
    1,
  );
}

// ------------------------------------------------------------------ menu logic

function menuLogic(r: UnitRecorder): void {
  r.eq("formatTime 83.4567", formatTime(83.4567), "1:23.457");
  r.eq("formatTime 0", formatTime(0), "0:00.000");
  r.eq(
    "splitTimeCells",
    [splitTimeCells("1:23.957"), splitTimeCells("12:05.000"), splitTimeCells("-:--.---")],
    [
      { m10: "", m1: "1", s10: "2", s1: "3", d: ["9", "5", "7"] },
      { m10: "1", m1: "2", s10: "0", s1: "5", d: ["0", "0", "0"] },
      null,
    ],
  );
  r.eq("formatTime 59.9996 rolls over", formatTime(59.9996), "1:00.000");
  r.eq("formatTime 600.5", formatTime(600.5), "10:00.500");
  r.eq(
    "formatTime invalid",
    [formatTime(NaN), formatTime(-1), formatTime(Infinity)],
    ["-:--.---", "-:--.---", "-:--.---"],
  );
  r.eq("ordinals", [1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal).join(), "1st,2nd,3rd,4th,11th,12th,13th,21st,22nd");
  r.eq("bestLapIndex", [bestLapIndex([30, 28.5, 29, 28.5]), bestLapIndex([])], [1, -1]);
  r.eq("formatLength", [formatLength(2437), formatLength(640)], ["2.4 km", "640 m"]);
  for (const m of ALL_MAPS) {
    const len = trackLength(m.controlPoints);
    r.range(`track length of ${m.id} is plausible`, len, 300, 25000);
  }
  const square = [0, 1, 2, 3].map((i) => ({ x: [0, 100, 100, 0][i]!, y: 0, z: [0, 0, 100, 100][i]! }));
  r.range("square 100m loop smoothed is between 300 and 450 m", trackLength(square), 300, 450);

  const hp = GRAPHICS_PRESETS.high;
  r.eq(
    "overrides equal to preset are dropped",
    Object.keys(withOverride("high", { ssao: false }, "ssao", hp.ssao)).length,
    0,
  );
  const o = withOverride("high", {}, "bloom", false);
  r.ok("override set", o.bloom === false && isCustom({ graphicsPreset: "high", graphicsOverrides: o }));
  r.ok(
    "stale override equal to preset is not custom",
    !isCustom({ graphicsPreset: "high", graphicsOverrides: { bloom: true } }),
  );
  r.ok("effectiveGraphics merges", !effectiveGraphics({ graphicsPreset: "high", graphicsOverrides: o }).bloom);

  const boxes: Box[] = [
    { left: 0, top: 0, width: 100, height: 40 },
    { left: 0, top: 60, width: 100, height: 40 },
    { left: 120, top: 0, width: 100, height: 40 },
    { left: 120, top: 60, width: 100, height: 40 },
  ];
  r.eq("focus down", moveFocus(boxes, 0, "down"), 1);
  r.eq("focus right", moveFocus(boxes, 1, "right"), 3);
  r.eq("focus up from top is none", moveFocus(boxes, 0, "up"), -1);
  r.eq("focus left", moveFocus(boxes, 3, "left"), 1);
  r.eq("no current -> top-left", moveFocus(boxes, -1, "down"), 0);
  r.eq("empty list", moveFocus([], 0, "down"), -1);

  const nav = new PadNav(400, 100);
  const idle = { buttons: [] as boolean[], axes: [0, 0] };
  const dpadDown = { buttons: Object.assign([] as boolean[], { 13: true }), axes: [0, 0] };
  r.ok("pad: edge fires once", nav.update(dpadDown, 0).join() === "down" && nav.update(dpadDown, 100).length === 0);
  r.ok(
    "pad: repeats after delay",
    nav.update(dpadDown, 400).join() === "down" &&
      nav.update(dpadDown, 450).length === 0 &&
      nav.update(dpadDown, 500).join() === "down",
  );
  nav.update(idle, 600);
  r.eq("pad: stick right", nav.update({ buttons: [], axes: [0.9, 0] }, 700).join(), "right");
  const a = { buttons: Object.assign([] as boolean[], { 0: true }), axes: [0, 0] };
  nav.update(idle, 800);
  r.ok(
    "pad: A confirms once, never repeats",
    nav.update(a, 900).join() === "confirm" && nav.update(a, 5000).length === 0,
  );
  nav.update(idle, 5100);
  nav.blockUntilRelease();
  r.ok(
    "pad: blocked while held, free after release",
    nav.update(a, 5200).length === 0 && nav.update(idle, 5300).length === 0 && nav.update(a, 5400).join() === "confirm",
  );
}

// ------------------------------------------------------------------ RttFilter + InterpDelay (moved from netsim)

function rttFilter(r: UnitRecorder): void {
  const f = new RttFilter();
  let t = 0;
  const feed = (rtt: number): number => f.add(rtt, (t += 500));
  for (let i = 0; i < 6; i++) feed(5);
  r.eq("steady link: estimate is the sample", f.value(), 5);
  // a 3 s stall releases its pongs in one burst (same receipt time), RTTs 3000..500
  let peak = 0;
  t += 3000;
  for (const x of [3000, 2500, 2000, 1500, 1000, 700, 500, 300]) peak = Math.max(peak, f.add(x, t));
  r.ok("stall burst of delayed pongs barely moves the estimate", peak < 30, `peak ${peak} ms`, "< 30");
  feed(5);
  r.ok("recovered at the next normal pong", f.value() < 10, `${f.value()} ms`, "< 10");
  // sustained step to 200 ms: adopted within ~2 s
  let at = -1;
  const t0 = t;
  for (let i = 1; i <= 8 && at < 0; i++) if (feed(200) > 150) at = t - t0;
  r.ok("sustained step to 200 ms adopted within 2 s", at > 0 && at <= 2000, `after ${at} ms`, "0 .. 2000 ms");
  feed(5);
  r.eq("drop back to 5 ms is immediate", f.value(), 5);
  let maxSpike = 0;
  for (let i = 0; i < 20; i++) maxSpike = Math.max(maxSpike, feed(i % 4 === 3 ? 400 : 8));
  r.ok("isolated spikes ignored", maxSpike <= 8, `max ${maxSpike} ms`, "<= 8");
  const fresh = new RttFilter();
  r.ok("before the first sample: fallback, not ready", fresh.value(77) === 77 && !fresh.ready);

  // interpolation delay
  const d = new InterpDelay();
  let now = 0;
  const frame = (): number => d.current((now += 16));
  for (let i = 0; i < 300; i++) {
    if (i % 2 === 0) d.onSnapshot(i * 2, i * 2 + 1.5, now);
    frame();
  }
  r.eq("clean link: delay stays at the base", d.current(now), 6);
  let prev = d.current(now);
  let maxRise = 0;
  for (let i = 0; i < 120; i++) {
    if (i % 2 === 0) d.onSnapshot(1000 + i * 2, 1000 + i * 2 + 20, now);
    const v = frame();
    maxRise = Math.max(maxRise, v - prev);
    prev = v;
  }
  r.ok(
    "late snapshots raise the delay to cover them",
    prev >= 22 && prev <= 24.01,
    `${prev.toFixed(1)} ticks`,
    "22 .. 24",
  );
  r.ok(
    "the delay rises slower than the clock (render tick never rewinds)",
    maxRise < 1,
    `${maxRise.toFixed(2)} ticks/frame`,
    "< 1",
  );
  let maxDrop = 0;
  let last = d.current(now);
  for (let i = 0; i < 400; i++) {
    if (i % 2 === 0) d.onSnapshot(5000 + i * 2, 5000 + i * 2 + 1, now);
    frame();
    const v = d.current(now);
    maxDrop = Math.max(maxDrop, last - v);
    last = v;
  }
  const after = d.current(now);
  r.ok(
    "after recovery the delay falls gradually",
    maxDrop <= 0.1,
    `${maxDrop.toFixed(3)} ticks/frame at most`,
    "<= 0.1",
  );
  r.ok(
    "after recovery the delay is back near the base",
    after >= 6 && after <= 12,
    `${after.toFixed(1)} ticks after ~6.7 s`,
    "6 .. 12",
  );
}

// ------------------------------------------------------------------ obstacle / foliage placement hashes

/**
 * Expected hashes of the solid scenery placement per map (obstacles = colliders, instances = their render transforms,
 * trackObstacles = Track.obstacles, from a lite Track). Computed from known-good code with the same hash as the old
 * scripts/probes/solid-hash.ts. test-oval has no scenery (811c9dc5 is the hash of the empty string).
 */
const EXPECTED_PLACEMENT: Record<string, { n: number; obstacles: string; instances: string; trackObstacles: string }> =
  {
    "test-oval": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "811c9dc5" },
    "arena-test": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "82f71bd3" }, // v40: the test oval's floor as a battle arena (cover is set pieces)
    scrapyard: { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "8797f43a" }, // v40: the Scrapyard arena (cover is set pieces)
    "jump-test": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "811c9dc5" },
    "pinewood-ridge": { n: 562, obstacles: "8fd265b4", instances: "16e429a0", trackObstacles: "b862aab0" },
    "sunset-canyon": { n: 75, obstacles: "f80eb7ec", instances: "3f192dd8", trackObstacles: "763bf298" },
    "events-test": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "811c9dc5" }, // v31: the test oval with world hazards
    "city-test": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "a8f680fb" },
    "canal-quarter": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "40163b1f" },
    "city-test-night": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "a8f680fb" },
    "branch-test": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "811c9dc5" },
    "rain-test": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "a8f680fb" }, // the city-test layout (v31 WP5)
    "skyline-loop": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "38a2e51f" },
    "frostline-pass": { n: 515, obstacles: "51b6b635", instances: "bda00574", trackObstacles: "d844429a" }, // changes with the terrain work of docs/PLAN-v8-snow.md (WP3: tunnel trench and exclusion, lake exclusion)
    "training-grounds": { n: 174, obstacles: "ed1743d6", instances: "341beacb", trackObstacles: "8c10e59e" }, // v31 WP14: the world-hazards chapter (rails, bluff, crossing, a 170 m longer closing straight; a 10.87 km lap); v23: the front chapter, chain zones and the anchor post (a longer, 10.5 km lap); the playground: no scenery within 20 m of its paved area, two more posts
    "nyc-landmarks": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "78ca36ea" }, // v31: the New York landmark showcase (landmark boxes + city buildings)
    "iron-gorge": { n: 736, obstacles: "466768bf", instances: "cd1a7837", trackObstacles: "998af972" }, // v31: Iron Gorge (set pieces, rail corridors, gorge biome)
    "long-test": { n: 3031, obstacles: "9a58c90a", instances: "92f6dd59", trackObstacles: "5daf58fa" }, // v31 WP7: the procedural 15 km dev map
    "long-haul": { n: 985, obstacles: "dcc64b63", instances: "4e3322d0", trackObstacles: "b47fe19d" }, // v31 WP13: The Long Haul
    stockholm: { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "a8595a59" }, // footprints + landmark boxes (generated from OSM); touching boxes with a stepped road face snapped flush (buildingSnap)
    "container-port": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "74f37b85" }, // v31: the container yard (bays as building obstacles)
    "thames-reach": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "63dfbcf5" }, // footprints + landmark boxes (generated from OSM, scripts/city-osm.mjs london build)
    "meridian-international": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "2419b6ef" }, // airport solids (buildings, aircraft, containers)
    "five-boroughs": { n: 0, obstacles: "811c9dc5", instances: "811c9dc5", trackObstacles: "2ae626d3" }, // footprints + landmark boxes (generated from OSM, scripts/city-osm.mjs newyork build)
  };

function fnv(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16);
}

async function placementHashes(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const hint = "if the scenery placement changed on purpose, update EXPECTED_PLACEMENT in src/debug/unitChecks.ts";
  r.eq(
    "every registered map has expected hashes",
    ALL_MAPS.map((m) => m.id).filter((id) => !(id in EXPECTED_PLACEMENT)),
    [],
  );
  const f = (n: number): string => n.toFixed(4);
  for (const [id, want] of Object.entries(EXPECTED_PLACEMENT)) {
    const map = getMap(id)!;
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      const track = new Track(scene, map, { lite: true });
      const sp = solidPlacement(track, map, (x, z) => track.terrain.terrainHeight(x, z));
      const obs = sp.obstacles
        .map(
          (o) =>
            `${o.kind},${f(o.x)},${f(o.y)},${f(o.z)},${f(o.radius)},${f(o.height)},${o.halfAlong ?? ""},${o.length ?? ""},${o.heading ?? ""}`,
        )
        .join("|");
      const inst = sp.instances.map((i) => `${f(i.x)},${f(i.y)},${f(i.z)},${f(i.yaw)},${f(i.scale)}`).join("|");
      const trk = track.obstacles.map((o) => `${o.kind},${f(o.x)},${f(o.z)},${f(o.radius)}`).join("|");
      const got = { n: sp.obstacles.length, obstacles: fnv(obs), instances: fnv(inst), trackObstacles: fnv(trk) };
      for (const k of ["n", "obstacles", "instances", "trackObstacles"] as const) {
        r.ok(`${id}: ${k} unchanged (${hint})`, got[k] === want[k], String(got[k]), String(want[k]));
      }
    } finally {
      scene.dispose();
    }
  }
}

// ------------------------------------------------------------------ start grid

type Corner = readonly [number, number];

/** The four corners of a car footprint at a spot (heading h: forward = (sin h, cos h), right = (cos h, -sin h)). */
function footprint(x: number, z: number, h: number, width: number, length: number): Corner[] {
  const fx = Math.sin(h);
  const fz = Math.cos(h);
  const rx = Math.cos(h);
  const rz = -Math.sin(h);
  const hw = width / 2;
  const hl = length / 2;
  return [
    [x + fx * hl + rx * hw, z + fz * hl + rz * hw],
    [x + fx * hl - rx * hw, z + fz * hl - rz * hw],
    [x - fx * hl - rx * hw, z - fz * hl - rz * hw],
    [x - fx * hl + rx * hw, z - fz * hl + rz * hw],
  ];
}

/** Separating-axis gap between two convex quads: > 0 apart (metres along the best axis), <= 0 overlapping. */
function rectGap(a: Corner[], b: Corner[]): number {
  let best = -Infinity;
  for (const poly of [a, b]) {
    for (let i = 0; i < 2; i++) {
      const p = poly[i]!;
      const q = poly[i + 1]!;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const ax = -(q[1] - p[1]) / len;
      const az = (q[0] - p[0]) / len;
      const proj = (c: Corner[]): [number, number] => {
        const v = c.map((k) => k[0] * ax + k[1] * az);
        return [Math.min(...v), Math.max(...v)];
      };
      const [a0, a1] = proj(a);
      const [b0, b1] = proj(b);
      best = Math.max(best, Math.max(b0 - a1, a0 - b1));
    }
  }
  return best;
}

async function startGridGeometry(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const g = TUNING.race.grid;
  const specs = CAR_CLASSES.map((id) => resolveCarSpec(id));
  const maxW = Math.max(...specs.map((c) => c.width));
  const maxL = Math.max(...specs.map((c) => c.length));
  r.ok("lateralOffset leaves a 0.6 m gap for the widest class", g.lateralOffset >= maxW / 2 + 0.6);
  r.ok("rowSpacing leaves 2.5 m for the longest class", g.rowSpacing >= maxL + 2.5);
  for (const map of ALL_MAPS) {
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      const track = new Track(scene, map, { lite: true });
      if (map.arena) {
        // a battle arena (v40): the grid is the arena's spawns; every slot is inside the playable bounds and clear of the others
        const a = map.arena;
        const s0 = track.gridSpot(0, 1);
        r.ok(
          `${map.id}: a single racer starts at the first arena spawn`,
          s0.position.x === a.spawns[0]!.x && s0.position.z === a.spawns[0]!.z,
        );
        let gap = Infinity;
        let edge = Infinity;
        for (const cls of CAR_CLASSES) {
          const c = resolveCarSpec(cls);
          const rects = Array.from({ length: 8 }, (_, slot) => {
            const s = track.gridSpot(slot, 8);
            return footprint(s.position.x, s.position.z, s.heading, c.width, c.length);
          });
          for (let i = 0; i < 8; i++) {
            for (let j = i + 1; j < 8; j++) gap = Math.min(gap, rectGap(rects[i]!, rects[j]!));
            for (const [x, z] of rects[i]!)
              edge = Math.min(edge, x - a.bounds.minX, a.bounds.maxX - x, z - a.bounds.minZ, a.bounds.maxZ - z);
          }
        }
        r.range(`${map.id}: min gap between car footprints (m)`, gap, 0.5, Infinity);
        r.range(`${map.id}: min footprint corner clearance inside the arena bounds (m)`, edge, 0.5, Infinity);
        continue;
      }
      r.eq(`${map.id}: a single racer starts at the spawn`, track.gridSpot(0, 1).position, track.spawn.position);
      let minGap = Infinity;
      let minEdge = Infinity;
      let minBehind = Infinity;
      let maxBehind = 0;
      for (const cls of CAR_CLASSES) {
        const c = resolveCarSpec(cls);
        const rects = Array.from({ length: 8 }, (_, slot) => {
          const s = track.gridSpot(slot, 8);
          return footprint(s.position.x, s.position.z, s.heading, c.width, c.length);
        });
        // every class in every slot: also swap the biggest class into each slot against the others
        for (let i = 0; i < 8; i++) {
          for (let j = i + 1; j < 8; j++) minGap = Math.min(minGap, rectGap(rects[i]!, rects[j]!));
          for (const [x, z] of rects[i]!) minEdge = Math.min(minEdge, -track.distanceToRoad(x, z));
          const s = track.gridSpot(i, 8);
          const behind = (1 - track.nearest(s.position).progress) * track.length;
          minBehind = Math.min(minBehind, behind);
          maxBehind = Math.max(maxBehind, behind);
        }
      }
      r.range(`${map.id}: min gap between car footprints (m)`, minGap, 0.5, Infinity);
      r.range(`${map.id}: min footprint corner clearance inside the road edge (m)`, minEdge, 0.5, Infinity);
      r.range(`${map.id}: every slot is behind the start line (m)`, minBehind, 0.1, Infinity);
      r.range(`${map.id}: the grid is not absurdly far back (m)`, maxBehind, 0, 60);
    } finally {
      scene.dispose();
    }
  }
}

function gridOrderSuite(r: UnitRecorder): void {
  r.eq("no seed: identity order", gridOrder(5), [0, 1, 2, 3, 4]);
  r.eq("seed: reproducible", gridOrder(8, 1234), gridOrder(8, 1234));
  r.eq("one racer", gridOrder(1, 7), [0]);
  r.eq("no racers", gridOrder(0, 7), []);
  r.ok("different seeds differ somewhere", gridOrder(8, 1).join() !== gridOrder(8, 2).join());
  const counts = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  let allPerms = true;
  for (let seed = 0; seed < 1000; seed++) {
    const o = gridOrder(8, seed);
    if ([...o].sort((a, b) => a - b).join() !== "0,1,2,3,4,5,6,7") allPerms = false;
    o.forEach((slot, racer) => counts[racer]![slot]!++);
  }
  r.ok("every order is a permutation (1000 seeds)", allPerms);
  const flat = counts.flat();
  r.ok(
    "every racer starts in every slot",
    flat.every((n) => n > 0),
    `min ${Math.min(...flat)}`,
  );
  r.range("no bias: slot counts within 125 +-50 of the mean", Math.min(...flat), 75, 125);
  r.range("no bias: slot counts max", Math.max(...flat), 125, 175);
}

// ------------------------------------------------------------------ garage

function garageSuite(r: UnitRecorder): void {
  {
    // the turntable camera follows a new shot (another car size, the Customize layout) on a critically damped spring: no jump in
    // the first frame, one motion that settles within SHOT_SETTLE_S without overshoot, the same at 30 and 60 fps
    const a: CameraShot = { position: [4, 2, 10], look: [0, 0.6, 0], fov: 0.85 };
    const b: CameraShot = { position: [5.5, 2.4, 13], look: [0.8, 0.5, 0], fov: 0.8 };
    const run = (fps: number, seconds: number): { shot: CameraShot; maxOver: number; first: number } => {
      const f = followShot(a);
      let maxOver = 0;
      let first = -1;
      for (let i = 0; i < Math.round(seconds * fps); i++) {
        const s = stepShot(f, b, 1 / fps);
        if (first < 0) first = (s.position[2] - 10) / 3;
        maxOver = Math.max(maxOver, s.position[2] - 13, 0.8 - s.fov);
      }
      return { shot: f.shot, maxOver, first };
    };
    const r60 = run(60, SHOT_SETTLE_S);
    const r30 = run(30, SHOT_SETTLE_S);
    r.ok(
      "garage camera: the first 60 fps frame moves under 2% of the way",
      r60.first > 0 && r60.first < 0.02,
      r60.first.toFixed(4),
    );
    r.ok(
      "garage camera: settled to 5% after SHOT_SETTLE_S, no overshoot",
      Math.abs(r60.shot.position[2] - 13) < 0.165 && Math.abs(r60.shot.look[0] - 0.8) < 0.044 && r60.maxOver < 1e-9,
      `z ${r60.shot.position[2].toFixed(3)} look ${r60.shot.look[0].toFixed(3)} over ${r60.maxOver}`,
    );
    r.ok(
      "garage camera: 30 fps follows the same curve",
      Math.abs(r30.shot.position[2] - r60.shot.position[2]) < 1e-6,
      `${r30.shot.position[2].toFixed(5)} vs ${r60.shot.position[2].toFixed(5)}`,
    );
  }
  {
    // the car list's scroll cues: 8 cards of 80 px with 8 px gaps (88 px a step) in a 400 px view
    const cards = Array.from({ length: 8 }, (_, i) => ({ top: i * 88, bottom: i * 88 + 80 }));
    const at = (top: number): string => {
      const x = listScrollHints(top, 400, cards);
      return `${x.above}/${x.below}`;
    };
    r.eq("scroll hints at the top: none above, 4 below (the 5th card is cut)", at(0), "0/4");
    r.eq("scroll hints at the end: 4 above (the 4th is cut), none below", at(8 * 88 - 8 - 400), "4/0");
    r.eq("scroll hints: a card cut by under 4 px counts as shown", at(2), "0/4");
    r.eq("scroll hints: everything fits", listScrollHints(0, 800, cards).below, 0);
  }
  const st = Object.fromEntries(CAR_CLASSES.map((id) => [id, carClassStats(id)])) as Record<
    CarClassId,
    ReturnType<typeof carClassStats>
  >;
  const best = (k: (typeof STAT_KEYS)[number]): CarClassId =>
    CAR_CLASSES.reduce((a, b) => (st[b].rating[k] > st[a].rating[k] ? b : a));
  r.eq("lance has the top speed", best("topSpeed"), "lance");
  r.eq("torque accelerates best (v37: the muscle car launches harder than the Wasp)", best("acceleration"), "torque");
  r.eq("wasp is best off-road", best("offRoad"), "wasp");
  r.eq("courier is the most durable (v37: the van's pool is bigger than the Bulwark's)", best("durability"), "courier");
  r.ok(
    "ratings are within 0..1 and the best class of each stat is 1",
    CAR_CLASSES.every((id) => STAT_KEYS.every((k) => st[id].rating[k] >= 0 && st[id].rating[k] <= 1)) &&
      STAT_KEYS.every((k) => st[best(k)].rating[k] === 1),
  );
  r.eq(
    "missiles to wreck",
    CAR_CLASSES.map((id) => st[id].raw.missilesToWreck),
    [3, 3, 3, 3, 3, 3, 3, 4], // v22: the Seeker is 45 HP (the Bulwark took 4 at 30); v37: the Courier's 125 HP takes 4
  );
  r.eq("striker 0-100 is the measured 2.62 s", st.striker.raw.zeroTo100, 2.62);
  r.ok(
    "every class has a measured 0-100 and skidpad number",
    CAR_CLASSES.every((id) => TUNING.ai.classZeroTo100S[id] > 0 && TUNING.ai.classGrip[id] > 0),
  );
  r.eq(
    "courier shows the slowest 0-100",
    CAR_CLASSES.reduce((a, b) => (st[b].raw.zeroTo100 > st[a].raw.zeroTo100 ? b : a)),
    "courier",
  );
  r.eq(
    "handling bar order matches the cornering numbers",
    [...CAR_CLASSES].sort((a, b) => st[a].rating.handling - st[b].rating.handling),
    [...CAR_CLASSES].sort((a, b) => st[a].raw.lateralMs2 - st[b].raw.lateralMs2),
  );
  r.eq(
    "acceleration bar order matches 0-100 (fastest = fullest)",
    [...CAR_CLASSES].sort((a, b) => st[a].rating.acceleration - st[b].rating.acceleration),
    [...CAR_CLASSES].sort((a, b) => st[b].raw.zeroTo100 - st[a].raw.zeroTo100),
  );
  r.ok(
    "a bigger car backs the garage camera off",
    garageCamera({ centerX: 0.5, width: 0.4 }, 16 / 9, 0, 0, carTurnRadius(5, 2)).position[2] >
      garageCamera({ centerX: 0.5, width: 0.4 }, 16 / 9, 0, 0).position[2],
  );
  r.eq("carStats of a spec equals carClassStats", carStats(resolveCarSpec("wasp")), st.wasp);
  // settings: car fields fall back one by one
  const D = DEFAULT_SETTINGS;
  const p = (o: Record<string, unknown>): UserSettings => parseSettings(JSON.stringify({ ...D, ...o }));
  r.eq("default car is striker", [D.carClass, parseSettings(null).carClass], ["striker", "striker"]);
  const good = p({ carClass: "lance", carColor: [0.5, 0.1, 0.2], lastLaps: 5 });
  r.eq("valid car settings are kept", [good.carClass, good.carColor, good.lastLaps], ["lance", [0.5, 0.1, 0.2], 5]);
  const odd = p({ carClass: "tank", carColor: [2, 0, 0], lastLaps: 5 });
  r.eq(
    "unknown class and bad colour fall back, other fields stay",
    [odd.carClass, odd.carColor, odd.lastLaps],
    [D.carClass, D.carColor, 5],
  );
  r.eq(
    "colour with NaN / wrong length / strings falls back",
    [[0, 0], ["a", 0, 0], [0, 0, null], "red"].map((c) => p({ carColor: c }).carColor),
    Array(4).fill(D.carColor),
  );
  const { carClass: _c, carColor: _k, ...old } = D;
  r.eq(
    "settings stored before the car fields keep their values",
    parseSettings(JSON.stringify({ ...old, lastLaps: 4 })).lastLaps,
    4,
  );
  r.eq("... and get the default car", parseSettings(JSON.stringify(old)).carClass, "striker");
  // records remember the class of the best time
  const store = memoryStore();
  const res = (t: number, c?: CarClassId): RaceResult => ({
    mapId: "m",
    laps: 1,
    totalTime: t,
    lapTimes: [t],
    bestLap: t,
    position: 1,
    standings: [],
    carClass: c,
  });
  r.eq("first record has no previous class", submitResult(store, res(60, "wasp")).previousBestClass, null);
  r.eq(
    "a slower race keeps the record's class",
    [submitResult(store, res(70, "lance")).previousBestClass, getRecord(store, "m", 1)?.bestClass],
    ["wasp", "wasp"],
  );
  r.eq(
    "a faster race replaces the class",
    [submitResult(store, res(55, "bulwark")).previousBestClass, getRecord(store, "m", 1)?.bestClass],
    ["wasp", "bulwark"],
  );
}

// ------------------------------------------------------------------ registry

export function unitSuites(): UnitSuite[] {
  return [
    { name: "unit: app state machine", run: appStateMachine },
    ...serverSuites(),
    ...lobbySuites(),
    ...chatSuites(),
    ...setupSuites(),
    ...activitySuites(),
    ...resetConfirmSuites(),
    ...keymapSuites(),
    ...missedGateSuites(),
    ...branchSuites(),
    ...idleWarningSuites(),
    ...hostLoadSuites(),
    ...scoreboardSuites(),
    ...spectateSuites(),
    ...arenaSuites(),
    ...scrapyardSuites(),
    ...arenaBotSuites(),
    ...arenaZoneSuites(),
    ...arenaHudSuites(),
    ...raceEndSuites(),
    ...bodyDamageSuites(),
    ...partDebrisSuites(),
    ...predictSuites(),
    ...predictionSuites(),
    ...predictedFireSuites(),
    ...inputLatencySuites(),
    ...tutorialSuites(),
    ...tutorialTextSuites(),
    ...tutorialAppSuites(),
    ...tutorialMapSuites(),
    ...parkedPoolSuites(),
    ...tutorialV23Suites(),
    ...tutorialStripSuites(),
    ...deploySuites(),
    ...damageSuites(),
    ...sunSuites(),
    ...gunFxSuites(),
    ...probeSliceSuites(),
    { name: "unit: graphics presets and off flags", run: graphicsPresets },
    { name: "unit: settings parsing", run: settingsSuite },
    { name: "unit: menu logic", run: menuLogic },
    { name: "unit: garage stats and car settings", run: garageSuite },
    ...validateSuites(),
    { name: "unit: scenario format", run: scenarioFormatSuite },
    { name: "unit: rtt filter and interp delay", run: rttFilter },
    { name: "unit: snapshot interpolator", run: interpolatorSuite },
    { name: "unit: scenery placement hashes", run: placementHashes },
    { name: "unit: start grid geometry", run: startGridGeometry },
    { name: "unit: start grid order", run: gridOrderSuite },
    carClassSuite(),
    ...perkSuites(),
    ...accountSuites(),
    ...cashSuites(),
    ...tuneSuites(),
    handlingSuite(),
    aiSuite(),
    ...assistSuites(),
    ...racecraftSuites(),
    botFieldSuite(),
    lockSuite(),
    loadSuite(),
    staleBuildSuite(),
    ...slicingSuites(),
    ...weaponsSuites(),
    ...concealmentSuites(),
    ...chainshotSuites(),
    ...debrisSuites(),
    ...grappleSuites(),
    ...aiLineSuites(),
    ...aiRecoverySuites(),
    ...corridorSuites(),
    ...escapeSuites(),
    ...aiForkSuites(),
    ...mapSuites(),
    ...citySuites(),
    ...buildingSnapSuites(),
    ...boundaryWallSuites(),
    ...resultsSuites(),
    ...landSuites(),
    ...longMapSuites(),
    ...roadOutlineSuites,
    ...longHudSuites(),
    ...landmarkSuites(),
    ...newYorkSuites(),
    ...thamesSuites(),
    ...containerPortSuites(),
    ...meridianSuites(),
    ...fiveBoroughsSuites(),
    ...barrierRunSuites(),
    ...snowSuites(),
    ...dynResSuites(),
    ...framePacerSuites(),
    ...releaseNoteSuites(),
    ...wreckHookSuites(),
    ...shadowCullingSuites(),
    ...viewCullingSuites(),
    ...gpuSuites(),
    ...iceSuites(),
    ...iceHoleSuites(),
    ...respawnSuites(),
    ...worldSuites(),
    ...worldEventSuites(),
    ...ironGorgeSuites(),
    ...mapCardSuites(),
    ...carLookSuites(),
    ...avatarSuites(),
    ...cupSuites(),
    ...sceneryBuildSuites(),
    ...garageSuites(),
    ...weaponModelSuites(),
    ...damagePartsSuites(),
    ...damageOpeningSuites(),
    ...deformSuites(),
    ...damageWireSuites(),
    ...killFeedSuites(),
    ...rumbleSuites(),
    ...damageSurfaceSuites(),
    ...worldModelSuites(),
    ...tetherSuites(),
    ...skyhammerSuites(),
    ...aiSkySuites(),
    ...netV23Suites(),
    ...tunnelSuites(),
    ...tunnelLightSuites(),
    ...weatherSuites(),
    ...rainSuites(),
    ...hudSuites(),
    ...hudTouchSuites(),
    ...hudLabelSuites(),
    ...touchSuites(),
    ...mobilePerfSuites(),
    ...menuTouchSuites(),
    ...musicSuites(),
    ...sfxSuites(),
    ...engineAudioSuites(),
    ...gearboxSuites(),
    ...raceAudioSuites(),
    ...budgetSuites(),
  ];
}

/** Runs the unit suites whose name contains `filter` (all without one). A throwing suite fails with its error. */
export async function runUnitSuites(ctx: UnitContext, filter?: string): Promise<ScenarioResult[]> {
  const out: ScenarioResult[] = [];
  for (const suite of unitSuites()) {
    if (filter && !suite.name.toLowerCase().includes(filter.toLowerCase())) continue;
    out.push(await runUnitSuite(suite, ctx));
  }
  return out;
}

/** One unit suite (a section of the headless run). */
export async function runUnitSuite(suite: UnitSuite, ctx: UnitContext): Promise<ScenarioResult> {
  const r = new UnitRecorder();
  let error: string | undefined;
  try {
    await suite.run(r, ctx);
  } catch (e) {
    error = e instanceof Error ? (e.stack ?? e.message) : String(e);
  }
  return {
    name: suite.name,
    ok: !error && r.checks.length > 0 && r.checks.every((c) => c.ok),
    checks: r.checks,
    ...(error ? { error } : {}),
  };
}
