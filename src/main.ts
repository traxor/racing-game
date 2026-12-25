// Entry point: create the Babylon engine on #renderCanvas and start the App (which owns the
// render loop, the app state machine, settings and the window.__game debug wiring).
import { installCanvasResize } from "./app/canvasResize";
import { netStatsPredictionText, netStatsWorldText } from "./net/netStatsLine";
import type { NetStatsSample } from "./net/netStatsLine";
import { sharedInputDevice } from "./input/InputDevice";
import { chooseRenderer, resolveTouchMode } from "./input/deviceProfile";
import { readAppleMobile, readTouchProfile } from "./input/deviceProfileDom";
import { isBotDifficulty } from "./ai/types";
import { buildBotRacers } from "./race/botField";
import "./babylonSideEffects";
import { Engine } from "@babylonjs/core/Engines/engine";
import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { App } from "./app/App";
import { prepareAccounts, startAccounts } from "./app/accountBoot";
import type { GuardWindow } from "./app/staleBuild";
import { hasSavedSettings, loadSettings, resolveGraphics, saveSettings, setGpuProfile } from "./app/Settings";
import { GPU_QUIRK_RULES, resolveQuirks } from "./app/gpuQuirks";
import type { GpuProfile } from "./app/gpuQuirks";
import { readWebGlProfile, readWebGpuProfile } from "./app/gpuProfile";
import { noteGpuError, noteGpuLost, setDebugFault } from "./app/gpuHealth";
import { dprCappedLevel, firstRunDefaults, nearCarLimit, setDeviceFormFactor } from "./app/mobilePerf";
import { installImmersive } from "./app/immersive";
import { Backdrop3D } from "./ui/menu/Backdrop3D";
import { MenuUi } from "./ui/menu/MenuUi";
import { TUNING } from "./config/tuning";
import { DEFAULT_MAP_ID, getMap, isDevMap, menuMaps } from "./maps";
import { publicParams, readDebugMode } from "./app/debugMode";
import { devLog, setDevLog } from "./app/devLog";
import { setFpsForced } from "./ui/hud/fpsMode";
import { setDamageNumbersForcedOff } from "./ui/hud/damageNumberMode";
import { sharedResetConfirm } from "./input/resetConfirm";
import { setKeyBindings } from "./input/keymap";
import { setNametagsForcedOff } from "./ui/hud/nametagMode";
import { browserDefaultServerUrl } from "./net/defaultServerUrl";
import type { SandboxSetup } from "./app/AppState";
import type { RacerSpec } from "./types";
import {
  armBootSplashFailsafe,
  bootSplashVisible,
  hideBootSplash,
  setBootStatus,
  showBootSplash,
} from "./ui/bootSplash";

function showError(e: unknown): void {
  hideBootSplash(); // the error must be visible
  const msg = e instanceof Error ? `${e.message}\n\n${e.stack ?? ""}` : String(e);
  console.error(e);
  const div = document.createElement("pre");
  div.style.cssText =
    "position:fixed;inset:0;margin:0;padding:24px;background:#1a0b0b;color:#ffb4b4;font:13px/1.4 monospace;white-space:pre-wrap;overflow:auto;z-index:9999";
  div.textContent = `Failed to start the game\n\n${msg}`;
  document.body.appendChild(div);
}

/** ?netstats: a small fixed readout of the online connection (RTT, input lead, interp delay, estimated input delay, late inputs, snapshot rate). */
function showNetStats(app: App): void {
  const div = document.createElement("div");
  div.style.cssText =
    "position:fixed;left:8px;bottom:8px;z-index:20;padding:4px 8px;background:rgba(0,0,0,.6);color:#9fe;font:11px monospace;pointer-events:none;white-space:pre";
  document.body.appendChild(div);
  let prev: NetStatsSample | null = null;
  setInterval(() => {
    const s = app.netStats();
    div.hidden = !s;
    if (!s) return;
    // predicting: the own car answers on the next tick (the estimate is the replica's delay, now only the other cars')
    const p = app.session?.predictionStats();
    const n = app.session?.nearStats();
    let own = `input delay ~${s.inputDelayMs.toFixed(0)} ms  late ${s.late}`;
    if (p?.on) {
      const cur: NetStatsSample = {
        atMs: performance.now(),
        replays: p.replays,
        hardReplays: p.hardReplays,
        correctionCount: p.correctionCount,
        lastCorrection: p.lastCorrection,
        replayMs: p.replayMs,
        lastReplayMs: p.lastReplayMs,
        aheadSnaps: p.aheadSnaps,
        nearSim: n?.sim.length ?? 0,
        nearSelected: n?.selected.length ?? 0,
        late: s.late,
        repeated: s.repeated,
      };
      own = netStatsPredictionText(prev, cur);
      prev = cur;
    } else prev = null;
    const ses = app.session;
    const world = ses
      ? netStatsWorldText(
          ses.tethers.slots.filter((t) => t.state === "live").length,
          ses.concealment.count,
          ses.replicaChains.length,
        )
      : "";
    div.textContent = `rtt ${s.rttMs.toFixed(0)} ms  lead ${s.lead} (+${s.leadBonus})  interp ${s.interpDelay.toFixed(1)}  snap ${s.snapshotsPerSec.toFixed(0)}/s  tick ${s.serverTick.toFixed(1)}\n${own}${world ? `\n${world}` : ""}`;
  }, 250);
}

/** Debug mode only: the sandbox code and the scenario library are loaded here, never in the player's bundle. */
async function sandboxSetup(params: URLSearchParams, server: string | null): Promise<SandboxSetup> {
  const [{ newScenario }, { findScenario }] = await Promise.all([
    import("./app/SandboxController"),
    import("./sandbox/library"),
  ]);
  const serverUrl = server ?? browserDefaultServerUrl();
  const name = params.get("sandbox") ?? "";
  if (name) {
    const found = findScenario(name);
    if (found) return { def: structuredClone(found), serverUrl };
    console.warn(`[sandbox] no saved scenario "${name}"; opening a new sandbox`);
  }
  const wanted = params.get("map") ?? DEFAULT_MAP_ID;
  const map = getMap(wanted) ?? getMap(DEFAULT_MAP_ID)!;
  return { def: newScenario(params.has("online") ? "online" : "offline", map.id), serverUrl };
}

/** Counts the device's uncaptured errors and its loss (app/gpuHealth.ts). addEventListener keeps Babylon's own handler. */
function watchWebGpuDevice(engine: WebGPUEngine): void {
  const device = (
    engine as unknown as { _device?: EventTarget & { lost?: Promise<{ message?: string; reason?: string }> } }
  )._device;
  if (!device) return;
  device.addEventListener("uncapturederror", (e) => {
    const err = (e as unknown as { error?: { message?: string } }).error;
    noteGpuError(err?.message ?? "uncaptured WebGPU error");
  });
  void device.lost?.then((info) => noteGpuLost(info.message ?? info.reason ?? "unknown"));
}

async function createEngine(canvas: HTMLCanvasElement, renderer: "webgpu" | "webgl"): Promise<AbstractEngine> {
  if (TUNING.graphics.preferWebGPU && renderer === "webgpu" && "gpu" in navigator) {
    try {
      if (await WebGPUEngine.IsSupportedAsync) {
        const gpu = new WebGPUEngine(canvas, { antialias: true, adaptToDeviceRatio: true });
        await gpu.initAsync();
        watchWebGpuDevice(gpu);
        return gpu;
      }
    } catch (e) {
      console.warn("WebGPU unavailable, falling back to WebGL2", e);
    }
  }
  return new Engine(canvas, true, { adaptToDeviceRatio: true, powerPreference: "high-performance" });
}

/**
 * The splash covers the menu DOM and the canvas until the menu's backdrop scene is built AND has rendered a few frames
 * (its first-frame shader stutter happens under it). The menu keeps that one scene until it is left, so the visible menu
 * has nothing left to build or compile. Same on every return to the menu (after a race or a failed load: leaving the menu
 * frees the scene). Boots that skip the menu (?map, ?race, ?sandbox) are already past their race load when we get here
 * (App.create awaits it), so they hide at once. The 30 s failsafe lives in bootSplash.
 */
const inMenu = (k: string): boolean => k === "menu" || k === "lobby";

function coverMenuUntilReady(app: App, backdrop: Backdrop3D, visit: { n: number }): void {
  const n = ++visit.n;
  setBootStatus("Preparing menu");
  void backdrop.whenSettled().then(() => {
    if (n === visit.n && inMenu(app.state.kind)) hideBootSplash();
  });
}

function wireMenuCover(app: App, backdrop: Backdrop3D): void {
  const visit = { n: 0 };
  if (bootSplashVisible()) {
    if (inMenu(app.state.kind)) coverMenuUntilReady(app, backdrop, visit);
    else hideBootSplash();
  }
  let wasMenu = inMenu(app.state.kind);
  app.onStateChange((s) => {
    const isMenu = inMenu(s.kind);
    if (isMenu && !wasMenu) {
      showBootSplash("Preparing menu"); // backdrop.show() already ran in the same dispatch: its settle is re-armed
      coverMenuUntilReady(app, backdrop, visit);
    } else if (!isMenu && wasMenu) {
      visit.n++; // a menu visit cut short (race started): its cover is void
      hideBootSplash();
    }
    wasMenu = isMenu;
  });
}

/** Browser gestures that fight a touch game: iOS pinch (gesturestart) and double-tap zoom on the canvas / overlay. */
function installTouchGuards(canvas: HTMLCanvasElement): void {
  const onGame = (t: EventTarget | null): boolean =>
    t === canvas || (t instanceof Element && t.closest("#touch-controls") !== null);
  document.addEventListener("gesturestart", (e) => e.preventDefault());
  document.addEventListener("dblclick", (e) => {
    if (onGame(e.target)) e.preventDefault();
  });
  // The double-tap guard is for the canvas only: #touch-controls already has touch-action: none, and a preventDefault
  // on its touchend could swallow the pointerup of a quick second tap.
  let lastTap = 0;
  document.addEventListener(
    "touchend",
    (e) => {
      const now = e.timeStamp;
      if (e.target === canvas && now - lastTap < 350) e.preventDefault();
      lastTap = now;
    },
    { passive: false },
  );
}

async function main(): Promise<void> {
  // Debug mode first: it decides which URL flags count (app/debugMode.ts).
  const debug = readDebugMode(import.meta.env.DEV);
  setDevLog(debug);
  setFpsForced(debug);
  const params = publicParams(new URLSearchParams(location.search), debug);
  if (params.has("audiolab")) {
    // Dev tool: listen to the procedural audio without the game (src/audio/lab).
    hideBootSplash();
    (await import("./audio/lab/audioLab")).runAudioLab();
    return;
  }
  armBootSplashFailsafe();
  setBootStatus("Starting renderer");
  // Boot parallelism: the Havok WASM (fetch + compile) and the asset library chunk (glTF loaders) only need the network,
  // so they load while the engine initialises (WebGPU adapter / device, or WebGL context). Both are cached by their
  // modules, so App / RaceSession / the backdrop reuse the same promises.
  const havok = import("./core/Physics")
    .then((m) => m.warmHavok())
    .catch((e: unknown) => console.warn("[boot] physics preload failed", e));
  void import("./assets/AssetLibrary").catch(() => undefined);
  const canvas = document.getElementById("renderCanvas") as HTMLCanvasElement;
  prepareAccounts(debug); // decides whose save every line below reads
  const firstRun = !hasSavedSettings(); // before loadSettings: it stores a random avatar for a player who has none
  let settings = loadSettings();
  // Touch mode: ?touch=1|0, then Settings > Touch controls, then detection. Resolved once; the App gets it as an option.
  const profile = readTouchProfile();
  const touch = resolveTouchMode(settings.touch.mode, params.get("touch"), profile.touch);
  document.documentElement.dataset.touch = touch ? "1" : "0";
  document.documentElement.dataset.formFactor = profile.formFactor;
  if (touch) {
    installTouchGuards(canvas);
    installImmersive(); // fullscreen + landscape lock from the first tap (Android Chrome; a no-op elsewhere)
  }
  if (firstRun) {
    // First run: phones start on low / 30 fps, tablets on medium; stored, so the user's later changes stick.
    const defaults = firstRunDefaults(profile.formFactor);
    if (Object.keys(defaults).length > 0) {
      settings = { ...settings, ...defaults };
      saveSettings(settings);
    }
  }
  // Debug: ?pad=xbox|playstation|generic forces gamepad button prompts, ?pad=kbm forces keyboard prompts.
  const padParam = params.get("pad");
  if (padParam === "kbm") sharedInputDevice().force("kbm");
  else if (padParam === "touch") sharedInputDevice().force("touch");
  else if (padParam === "xbox" || padParam === "playstation" || padParam === "generic") {
    sharedInputDevice().force("pad", padParam);
  }
  // Debug: ?off=ssao,motionBlur,bloom,shadows,post switches graphics features off (bisecting).
  const offFlags = (params.get("off") ?? "").split(",").filter(Boolean);
  sharedResetConfirm().enabled = settings.resetConfirm;
  setKeyBindings(settings.keyBindings);
  setNametagsForcedOff(offFlags.includes("nametags"));
  setDamageNumbersForcedOff(offFlags.includes("damageNumbers"));
  // GPU profile (app/gpuQuirks.ts): the WebGPU adapter is read before the engine so a learned "WebGPU is broken on this
  // GPU" workaround can still pick WebGL for the "auto" renderer.
  const gpuFlag = params.get("gpu");
  const rendererInput = { urlEngine: params.get("engine"), setting: settings.renderer, appleMobile: readAppleMobile() };
  let renderer = chooseRenderer(rendererInput);
  let adapterProfile: GpuProfile | null = null;
  if (renderer === "webgpu" && TUNING.graphics.preferWebGPU && "gpu" in navigator) {
    adapterProfile = await readWebGpuProfile(gpuFlag);
    const learnedWebgl = resolveQuirks(adapterProfile, GPU_QUIRK_RULES, settings.gpuWorkarounds).webgl;
    if (learnedWebgl) renderer = chooseRenderer({ ...rendererInput, learnedWebgl });
  }
  const engine = await createEngine(canvas, renderer);
  const gpuProfile: GpuProfile | null = engine.isWebGPU
    ? (adapterProfile ?? (await readWebGpuProfile(gpuFlag)))
    : readWebGlProfile(engine as unknown as Parameters<typeof readWebGlProfile>[0], gpuFlag);
  setGpuProfile(gpuProfile);
  devLog("[gpu]", gpuProfile ? JSON.stringify(gpuProfile) : "no profile", `renderer=${renderer}`);
  if (params.get("gpufault") === "white") setDebugFault("white");
  setDeviceFormFactor(touch ? profile.formFactor : "desktop");
  if (touch && profile.formFactor !== "desktop") {
    // Cap the device pixel ratio on phones / tablets. This is the engine's base level: RenderScale.applyRenderScale
    // (renderScale, dynamic resolution, FSR) scales relative to it, and resize() keeps the level.
    const cap = TUNING.graphics.touchDprCap[profile.formFactor];
    const level = dprCappedLevel(window.devicePixelRatio || 1, cap, engine.getHardwareScalingLevel());
    if (level !== engine.getHardwareScalingLevel()) engine.setHardwareScalingLevel(level);
  }
  // the drawing buffer follows the canvas box, not only window resizes (a rotation on a phone otherwise left a stretched picture)
  installCanvasResize(canvas, () => engine.resize());
  if (import.meta.env.DEV) {
    // Dev tool: bakes every map sky HDR to a prefiltered .env in public/assets/env (see debug/bakeSkies.ts).
    (window as unknown as { __bakeSkies?: () => Promise<unknown> }).__bakeSkies = async () =>
      (await import("./debug/bakeSkies")).bakeSkies(engine);
  }
  // ?race and/or ?map=<id> skip the menu and boot straight into a race (verification, sim tooling).
  // A dev map id (test oval, city test maps) needs debug; without it ?map counts as absent and the menu opens.
  let mapParam = params.get("map");
  if (mapParam !== null && !debug && isDevMap(mapParam)) {
    console.info("[debug] ?map=" + mapParam + " ignored: add ?debug");
    mapParam = null;
  }
  const tutorial = params.has("tutorial") && !params.has("sandbox") && !params.has("server");
  const skipMenu = params.has("race") || mapParam !== null || tutorial;
  // ?racers=N (debug): you plus N-1 autopilot bots on the grid, each a little slower than the last.
  // ?racers=N&ai=<easy|medium|hard|expert> makes them AI bots of that difficulty instead.
  const nRacers = Math.min(8, Math.max(1, Math.floor(Number(params.get("racers")) || 1)));
  const aiParam = params.get("ai");
  const aiDifficulty = isBotDifficulty(aiParam) ? aiParam : null;
  const racers: RacerSpec[] | undefined =
    nRacers > 1
      ? [
          { name: "You", control: "local" },
          ...(aiDifficulty
            ? buildBotRacers(nRacers - 1, aiDifficulty, Math.floor(Math.random() * 0x100000000))
            : Array.from({ length: nRacers - 1 }, (_, k): RacerSpec => ({
                name: `Bot ${k + 2}`,
                control: "autopilot",
                autopilotSpeedKmh: TUNING.autopilot.targetSpeedKmh * (1 - TUNING.race.botSpeedStep * (k + 1)),
              }))),
        ]
      : undefined;
  // Online: ?server=ws://host:8787&name=X connects straight into the lobby. ?lag=ms&jitter=ms&loss=% simulates a bad
  // network, ?autodrive sends the autopilot's input, ?autostart makes the host start with 2+ players, ?netstats shows a readout.
  const server = params.get("server");
  const num = (k: string): number => Math.max(0, Number(params.get(k)) || 0);
  const lag =
    params.has("lag") || params.has("jitter") || params.has("loss")
      ? { lagMs: num("lag"), jitterMs: num("jitter"), lossPercent: Math.min(100, num("loss")) }
      : undefined;
  // ?sandbox opens a new offline sandbox (?map=<id>, ?sandbox&online for an online one); ?sandbox=<name> plays that saved
  // scenario (scenarios/**/<name>.json). ?server=ws://host:port overrides the online sandbox's debug server.
  const sandbox = params.has("sandbox") ? await sandboxSetup(params, server) : undefined;
  if (skipMenu || sandbox) {
    // these boots start a race right away: it needs physics before anything else
    setBootStatus("Loading physics");
    await havok;
  }
  setBootStatus(skipMenu || sandbox ? "Loading race" : "Building scene");
  // Audio: ?off=audio builds none (everything tolerates its absence), ?mute starts with master 0 (not saved).
  let audio: import("./audio/AppAudio").AppAudio | undefined;
  if (!offFlags.includes("audio")) {
    try {
      const { AppAudio } = await import("./audio/AppAudio");
      audio = new AppAudio({ volumes: settings.audio, mute: params.has("mute"), lowPower: touch });
    } catch (e) {
      console.warn("[audio] unavailable", e);
    }
  }
  const app = await App.create({
    audio,
    engine,
    canvas,
    offFlags,
    settings,
    touch,
    debug,
    initialMapId: mapParam ?? undefined,
    initialCarClass: params.get("car") ?? undefined,
    skipMenu,
    tutorial,
    racers,
    sandbox,
    online:
      server && !sandbox
        ? {
            url: server,
            name: (params.get("name") ?? "").slice(0, 16) || `Driver${100 + Math.floor(Math.random() * 900)}`,
          }
        : undefined,
    lag,
    autodrive: params.has("autodrive"),
    nearCars: nearCarLimit(profile.formFactor, TUNING.net.prediction.near.count),
    predict: params.get("predict") !== "0", // debug-only flag (publicParams drops it without ?debug): A/B the own-car prediction
    autostart: params.has("autostart"),
  });
  // a page left behind by a deploy reloads itself (app/staleBuild.ts), but never out of a race
  (window as unknown as GuardWindow).__raceRunning = () => app.state.kind === "race" || app.state.kind === "paused";
  if (params.has("netstats")) showNetStats(app);
  const backdrop = new Backdrop3D(
    engine,
    () => app.getAssets(),
    () => resolveGraphics(app.settings, offFlags),
    () => ({ classId: app.settings.carClass, look: app.lookFor(app.settings.carClass) }),
  );
  app.onSettingsChange(() => backdrop.settingsChanged());
  app.setMenuBackdrop(backdrop);
  // ?uifixture=<name> (debug): the race setup screen over fake data, no server (ui/menu/uiFixtures.ts)
  let fixture: import("./ui/menu/uiFixtures").UiFixture | undefined;
  const fixtureName = params.get("uifixture");
  if (fixtureName !== null) {
    const fx = await import("./ui/menu/uiFixtures");
    if (fx.isFixtureName(fixtureName)) fixture = fx.createFixture(fixtureName, menuMaps(true));
    else console.warn(`[uifixture] unknown "${fixtureName}"; known: ${fx.FIXTURE_NAMES.join(", ")}`);
  }
  startAccounts(app);
  new MenuUi(app, document.body, { fixture });
  if (debug) {
    const { SandboxPanel } = await import("./ui/sandbox/SandboxPanel");
    new SandboxPanel(app, document.body);
  }
  wireMenuCover(app, backdrop);
}

main().catch(showError);
