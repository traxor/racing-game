// Settings view (tabs: Graphics, Audio, Controls), shared by the main menu and the pause overlay.
import type { VibrationSetting } from "../../input/rumbleSetting";
import type { App } from "../../app/App";
import { GRAPHICS_ENUMS, GRAPHICS_RANGES } from "../../app/GraphicsConfig";
import type { GraphicsConfig, GraphicsPreset } from "../../app/GraphicsConfig";
import type { DamageNumbersSetting, KillCamSetting, MinimapSetting } from "../../app/AppState";
import { setDamageNumbers } from "../hud/damageNumberMode";
import { setMinimapSetting } from "../hud/minimapMode";
import { setShowFps } from "../hud/fpsMode";
import { setNametags } from "../hud/nametagMode";
import { setKillCam } from "../../replay/killCamSetting";
import { sharedResetConfirm } from "../../input/resetConfirm";
import { KEY_ACTION_ROWS, MENU_CONTROLS, fixedControlRows, keyActionName } from "./controlsData";
import { keyLabel } from "../../input/bindings";
import {
  CLEAR_KEYS,
  KEY_SLOTS,
  RESERVED_KEYS,
  activeKeyMap,
  bindKey,
  canonicalKey,
  clearKey,
  setKeyBindings,
  unboundActions,
} from "../../input/keymap";
import type { KeyAction } from "../../input/keymap";
import { LISTENING_CLASS, startKeyCapture } from "./keyCapture";
import { h } from "./dom";
import { gpuQuirks } from "../../app/Settings";
import { effectiveGraphics, isCustom, newItemsSince, percent, withOverride } from "./menuLogic";
import { segmented, slider, toggle } from "./widgets";

export type SettingsTab = "graphics" | "audio" | "controls";

export interface SettingsCtx {
  app: App;
  tab: SettingsTab;
  setTab: (t: SettingsTab) => void;
  rerender: () => void;
  inRace: boolean;
  /** Renderer setting at page load, to tell when a reload is needed. */
  initialRenderer: string;
  /** Touch mode setting at page load (it is resolved at boot: a change needs a reload). */
  initialTouchMode: string;
}

/** Keyboard + gamepad tables are folded away on touch devices until asked for. */
let keyboardOpen = false;

/** Settings > Controls: the note on the last key change ("SPACE moved from Drift"). */
let keyNote: { text: string; warn: boolean } | null = null;

const PRESETS: GraphicsPreset[] = ["low", "medium", "high", "ultra"];
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export function buildSettings(ctx: SettingsCtx): HTMLElement {
  const tabs: [SettingsTab, string][] = [
    ["graphics", "Graphics"],
    ["audio", "Audio"],
    ["controls", "Controls"],
  ];
  const tablist = h("div", { class: "tabs", role: "tablist", "aria-label": "Settings sections" });
  for (const [id, label] of tabs) {
    const on = ctx.tab === id;
    const b = h(
      "button",
      {
        class: `tab${on ? " tab--on" : ""}`,
        type: "button",
        role: "tab",
        "aria-selected": String(on),
        "data-fid": `tab:${id}`,
      },
      label,
    );
    b.addEventListener("click", () => ctx.setTab(id));
    tablist.append(b);
  }
  const body = ctx.tab === "graphics" ? graphicsTab(ctx) : ctx.tab === "audio" ? audioTab(ctx) : controlsTab(ctx);
  return h(
    "div",
    { class: "panel panel--scroll settings" },
    tablist,
    h("div", { class: "tab-body", role: "tabpanel" }, body),
  );
}

const row = (label: string, control: Node, note?: string, quirk?: { text: string; reason: string }): HTMLElement =>
  h(
    "div",
    { class: "opt-row" },
    h(
      "div",
      { class: "opt-label" },
      label,
      quirk ? h("small", { class: "opt-quirk", title: quirk.reason }, quirk.text) : null,
      note ? h("small", { class: "opt-note" }, note) : null,
    ),
    control,
  );

function graphicsTab(ctx: SettingsCtx): HTMLElement {
  const { app } = ctx;
  const s = app.settings;
  const custom = isCustom(s);
  // GPU quirks (app/gpuQuirks.ts): options this GPU cannot run are preset to off; the user's own choice still wins
  const quirks = gpuQuirks(s);
  const g = effectiveGraphics(s, quirks.overrides);
  type Key = Exclude<keyof GraphicsConfig, "preset" | "post">;
  const quirkTag = (key: Key): { text: string; reason: string } | undefined => {
    const reason = quirks.reasons[key];
    if (reason === undefined || key in s.graphicsOverrides) return undefined;
    const v = g[key];
    return { text: v === false || v === 0 || v === "off" ? "Off on this GPU" : "Limited on this GPU", reason };
  };
  const set = <K extends Key>(key: K, value: GraphicsConfig[K]): void => {
    const cur = app.settings;
    app.updateSettings({
      graphicsOverrides: withOverride(cur.graphicsPreset, cur.graphicsOverrides, key, value, quirks.overrides),
    });
    ctx.rerender();
  };
  type BoolKey = { [K in Key]: GraphicsConfig[K] extends boolean ? K : never }[Key];
  const sw = (key: BoolKey, label: string, note?: string): HTMLElement =>
    row(
      label,
      toggle(`g:${key}`, label, g[key], (v) => set(key, v)),
      note,
      quirkTag(key),
    );
  type EnumKey = keyof typeof GRAPHICS_ENUMS;
  const seg = <K extends EnumKey>(
    key: K,
    label: string,
    names: Partial<Record<string, string>>,
    note?: string,
  ): HTMLElement =>
    row(
      label,
      segmented<string>({
        fid: `g:${key}`,
        label,
        options: GRAPHICS_ENUMS[key].map((v) => ({ value: v, label: names[v] ?? cap(v) })),
        value: g[key],
        onPick: (v) => set(key, v as GraphicsConfig[K]),
      }),
      note,
      quirkTag(key),
    );
  type NumKey = keyof typeof GRAPHICS_RANGES;
  const sl = (
    key: NumKey,
    label: string,
    step: number,
    note?: string,
    format: (v: number) => string = percent,
  ): HTMLElement => {
    const [min, max] = GRAPHICS_RANGES[key];
    return row(
      label,
      slider({
        fid: `g:${key}`,
        label,
        min,
        max,
        step,
        value: g[key],
        format,
        onInput: (v) =>
          app.updateSettings({
            graphicsOverrides: withOverride(
              app.settings.graphicsPreset,
              app.settings.graphicsOverrides,
              key,
              v,
              quirks.overrides,
            ),
          }),
        onCommit: ctx.rerender,
      }),
      note,
      quirkTag(key),
    );
  };
  const heading = (t: string): HTMLElement => h("h3", { class: "opt-group" }, t);

  const reset = h(
    "button",
    { class: "btn btn--ghost", type: "button", "data-fid": "reset", disabled: !custom },
    "Reset to preset",
  );
  reset.addEventListener("click", () => {
    app.updateSettings({ graphicsOverrides: {} });
    ctx.rerender();
  });

  const presetRow = h(
    "div",
    { class: "preset-row" },
    segmented<GraphicsPreset>({
      fid: "preset",
      label: "Graphics preset",
      options: PRESETS.map((p) => ({ value: p, label: cap(p) })),
      value: custom ? undefined : s.graphicsPreset,
      onPick: (p) => {
        app.updateSettings({ graphicsPreset: p, graphicsOverrides: {} });
        ctx.rerender();
      },
    }),
    custom ? h("span", { class: "badge badge--custom badge--on" }, `Custom (based on ${cap(s.graphicsPreset)})`) : null,
    reset,
  );
  const renderer = segmented<"auto" | "webgpu" | "webgl">({
    fid: "renderer",
    label: "Renderer",
    options: [
      { value: "auto", label: "Auto" },
      { value: "webgpu", label: "WebGPU" },
      { value: "webgl", label: "WebGL" },
    ],
    value: s.renderer,
    onPick: (r) => {
      app.updateSettings({ renderer: r });
      ctx.rerender();
    },
  });
  const resetGpu = h(
    "button",
    { class: "btn btn--ghost", type: "button", "data-fid": "resetGpu" },
    "Reset GPU workarounds",
  );
  resetGpu.addEventListener("click", () => {
    app.resetGpuWorkarounds();
    ctx.rerender();
  });
  const needsReload = s.renderer !== ctx.initialRenderer;
  const reload = h(
    "button",
    { class: "btn btn--primary", type: "button", "data-fid": "reload", disabled: !needsReload },
    "Reload",
  );
  reload.addEventListener("click", () => location.reload());

  return h(
    "div",
    { class: "group" },
    h(
      "p",
      { class: "hint hint--top" },
      ctx.inRace
        ? "Changes apply immediately. World detail (foliage, grass, water, textures) takes a moment to rebuild. The renderer needs a reload."
        : "Changes apply to the next race you start.",
    ),
    row("Preset", presetRow),
    heading("Display"),
    row(
      "Frame cap",
      segmented<number>({
        fid: "frameCap",
        label: "Frame cap",
        options: [
          { value: 0, label: "Off" },
          { value: 30, label: "30" },
          { value: 60, label: "60" },
        ],
        value: s.frameCap,
        onPick: (v) => {
          app.setFrameCap(v as 0 | 30 | 60);
          ctx.rerender();
        },
      }),
      "Limits frames per second. 30 or 60 saves battery and heat on phones",
    ),
    row(
      "Steady frame rate",
      toggle("steadyFrames", "Steady frame rate", s.steadyFrames, (v) => {
        app.updateSettings({ steadyFrames: v });
      }),
      "When the screen's full rate can't be held, locks to an even fraction of it (120 to 60) instead of stuttering between the two. Used when the frame cap is off",
    ),
    row(
      "Minimap",
      segmented<MinimapSetting>({
        fid: "minimap",
        label: "Minimap",
        options: [
          { value: "auto", label: "Auto" },
          { value: "rotating", label: "Radar" },
          { value: "fixed", label: "Full map" },
        ],
        value: s.minimap,
        onPick: (v) => {
          setMinimapSetting(v);
          app.updateSettings({ minimap: v });
          ctx.rerender();
        },
      }),
      "Radar: a round map centred on your car that turns with it. Full map: the whole track, north up. Auto: radar on touch screens. Applies live",
    ),
    sl(
      "renderScale",
      "Render scale",
      0.05,
      "Below 100% renders fewer pixels and upscales with FSR. Biggest single speed-up",
    ),
    sw(
      "dynamicResolution",
      "Dynamic resolution",
      "Lowers the render scale (down to 70% of it) while frames miss the display's refresh rate and restores it when there is headroom",
    ),
    seg(
      "antiAliasing",
      "Anti-aliasing",
      { off: "Off", fxaa: "FXAA", msaa: "MSAA", taa: "TAA" },
      "TAA: smoothest, slight blur in motion. MSAA: sharp, costly at high resolution",
    ),
    seg(
      "textureQuality",
      "Texture filtering",
      {},
      "Anisotropic filtering and texture resolution. Rebuilds the world when changed",
    ),
    heading("Lighting"),
    seg("shadows", "Shadows", {}, "Shadow map resolution, cascades, softness and range"),
    sw("ssao", "Ambient occlusion", "Contact darkening in creases and under objects. Medium cost"),
    seg(
      "reflections",
      "Reflections",
      { low: "Standard", medium: "Car reflections", high: "Car + screen-space" },
      "Car reflections show the road, trees and other cars in the paint and glass (a small cube map rendered every 2nd frame, low-medium cost). Car + screen-space renders it every frame at double resolution and adds screen-space reflections on the road. High cost",
    ),
    seg(
      "waterQuality",
      "Water",
      {},
      "High renders a mirror reflection of the scene in the lake. Rebuilds the water when changed",
    ),
    sl(
      "nightCarLights",
      "Night headlights",
      1,
      "Night maps: how many cars nearest the camera light the road with real headlights (the rest get a cheap glow). Each costs GPU time on every pixel",
      (v) => String(Math.round(v)),
    ),
    heading("Effects"),
    sw("atmosphere", "Atmosphere", "Distance haze and valley fog, cheap"),
    sw("lightShafts", "Light shafts", "Sun rays through trees and terrain. Medium cost"),
    sw("bloom", "Bloom", "Glow around bright lights and the sun"),
    sw("motionBlur", "Motion blur"),
    sw("gpuParticles", "GPU particles", "Off: fewer CPU particles for smoke, sparks and splashes"),
    sw("skidMarks", "Skid marks"),
    seg(
      "snowfall",
      "Snowfall",
      { off: "Off", low: "Light", high: "Full" },
      "Snow maps: a snow overlay that falls, streams past at speed and sweeps with the camera. One cheap full-screen pass",
    ),
    sw("snowCover", "Snow on trees and rocks", "Snow maps: whitens the upward faces of trees, rocks and logs"),
    seg(
      "rain",
      "Rain",
      { off: "Off", low: "Light", medium: "Medium", high: "Full" },
      "Rain maps: falling rain, tyre spray and mist behind the cars. Light has fewer layers and less spray. One cheap full-screen pass",
    ),
    sw(
      "rainLens",
      "Rain on the lens",
      "Rain maps: droplets that build up on the screen at low speed and blow off at speed",
    ),
    seg(
      "carDamage",
      "Car damage",
      { off: "Off", low: "Low", high: "High" },
      "Dents, folds and broken-off parts on the race cars. Off shows undamaged cars. Applies at once; High adds vertices to the cars from the next race (phones always use Low). Costs a little CPU on the frame a car is hit",
    ),
    heading("World"),
    sl("foliageDensity", "Foliage density", 0.05, "Trees, bushes and rocks you can't hit (obstacles are always there)"),
    sl("grassDensity", "Grass density", 0.05, "Grass, flowers and ferns near the road. 0% turns grass off"),
    sl("drawDistance", "Draw distance", 0.05, "How far away scenery is drawn and when trees switch to low detail"),
    row(
      "Show FPS",
      toggle("showFps", "Show FPS", s.showFps, (v) => {
        setShowFps(v);
        app.updateSettings({ showFps: v });
      }),
      "Frames per second in the top-left corner of the race. Applies live",
    ),
    row(
      "Nametags",
      toggle("nametags", "Nametags", s.nametags, (v) => {
        setNametags(v);
        app.updateSettings({ nametags: v });
      }),
      "Position and name above nearby cars. Applies live",
    ),
    row(
      "Kill cam",
      segmented<KillCamSetting>({
        fid: "killCam",
        label: "Kill cam",
        options: [
          { value: "auto", label: "Auto" },
          { value: "on", label: "On" },
          { value: "off", label: "Off" },
        ],
        value: s.killCam,
        onPick: (v) => {
          setKillCam(v);
          app.updateSettings({ killCam: v });
          ctx.rerender();
        },
      }),
      "A short replay of how you were wrecked, while the respawn timer runs (it never delays the respawn). Auto: on, except on phones.",
    ),
    row(
      "Damage numbers",
      segmented<DamageNumbersSetting>({
        fid: "damageNumbers",
        label: "Damage numbers",
        options: [
          { value: "all", label: "All" },
          { value: "dealt", label: "Dealt" },
          { value: "off", label: "Off" },
        ],
        value: s.damageNumbers,
        onPick: (v) => {
          setDamageNumbers(v);
          app.updateSettings({ damageNumbers: v });
          ctx.rerender();
        },
      }),
      "Floating numbers for the damage you deal (white, orange when big) and take (red). Dealt: only yours. Applies live",
    ),
    h("div", { class: "sep" }),
    row(
      "Renderer",
      h("div", { class: "inline" }, renderer, reload),
      s.gpuWorkarounds.some((w) => w.webgl) && s.renderer === "auto"
        ? "Auto uses WebGL: WebGPU failed on this device. Applies after reload"
        : "Applies after reload",
    ),
    s.gpuWorkarounds.length > 0
      ? row(
          "GPU workarounds",
          resetGpu,
          "Options turned off after a broken image on this GPU. Clears them; they return if the problem does",
        )
      : null,
  );
}

function audioTab(ctx: SettingsCtx): HTMLElement {
  const { app } = ctx;
  const a = app.settings.audio;
  const s = (key: "master" | "music" | "effects", label: string): HTMLElement =>
    row(
      label,
      slider({
        fid: `a:${key}`,
        label,
        min: 0,
        max: 1,
        step: 0.05,
        value: a[key],
        format: percent,
        onInput: (v) => app.updateSettings({ audio: { ...app.settings.audio, [key]: v } }),
      }),
    );
  return h("div", { class: "group" }, s("master", "Master volume"), s("music", "Music"), s("effects", "Effects"));
}

function controlsTab(ctx: SettingsCtx): HTMLElement {
  const table = (title: string, rows: readonly { action: string; keyboard: string; gamepad: string }[]): HTMLElement =>
    h(
      "table",
      { class: "controls" },
      h("caption", {}, title),
      h("thead", {}, h("tr", {}, h("th", {}, "Action"), h("th", {}, "Keyboard"), h("th", {}, "Gamepad"))),
      h(
        "tbody",
        {},
        ...rows.map((r) =>
          h(
            "tr",
            {},
            h("td", {}, r.action),
            h("td", {}, h("kbd", {}, r.keyboard)),
            h("td", {}, h("kbd", {}, r.gamepad)),
          ),
        ),
      ),
    );
  const tables = [keyBindingsSection(ctx), table("Menus", MENU_CONTROLS)];
  const playTutorial = ctx.inRace ? null : tutorialRow(ctx);
  const confirmReset = row(
    "Confirm reset",
    toggle("resetConfirm", "Confirm reset", ctx.app.settings.resetConfirm, (v) => {
      sharedResetConfirm().enabled = v;
      ctx.app.updateSettings({ resetConfirm: v });
    }),
    "Press reset twice within 3 seconds, so a stray press does not send you back. Applies live",
  );
  if (!ctx.app.touchMode)
    return h(
      "div",
      { class: "group" },
      touchModeRow(ctx),
      confirmReset,
      vibrationRow(ctx),
      playTutorial,
      h("div", { class: "sep" }),
      ...tables,
    );
  const toggleKb = h(
    "button",
    {
      class: "btn btn--ghost kb-toggle",
      type: "button",
      "aria-expanded": String(keyboardOpen),
      "data-fid": "kbToggle",
    },
    `${keyboardOpen ? "Hide" : "Show"} keyboard & gamepad controls`,
  );
  toggleKb.addEventListener("click", () => {
    keyboardOpen = !keyboardOpen;
    ctx.rerender();
  });
  return h(
    "div",
    { class: "group" },
    touchSection(ctx),
    confirmReset,
    vibrationRow(ctx),
    playTutorial,
    h("div", { class: "sep" }),
    toggleKb,
    ...(keyboardOpen ? tables : []),
  );
}

/** Settings > Controls: gamepad vibration (the toggle only with a connected pad that can rumble; else a hint, nothing on a phone). A change plays a short test pulse. */
function vibrationRow(ctx: SettingsCtx): HTMLElement | null {
  const app = ctx.app;
  if (!app.rumbleAvailable()) {
    // no pad that can rumble: no dead toggle (nothing at all on a phone)
    if (app.touchMode || !app.rumbleSupported()) return null;
    return row(
      "Vibration",
      h("span", { class: "hint" }, "Needs a controller in Chrome or Edge"),
      "Connect a gamepad (press a button on it) to set gamepad rumble",
    );
  }
  return row(
    "Vibration",
    segmented<VibrationSetting>({
      fid: "vibration",
      label: "Vibration",
      options: [
        { value: "off", label: "Off" },
        { value: "low", label: "Low" },
        { value: "high", label: "High" },
      ],
      value: app.settings.vibration,
      onPick: (v) => {
        app.updateSettings({ vibration: v });
        app.rumbleTest();
        ctx.rerender();
      },
    }),
    "Gamepad rumble for hits, crashes, landings and weapons. A change plays a short test. Applies live",
  );
}

/** Settings > Controls: starts the tutorial (not offered from the in-race settings). */
function tutorialRow(ctx: SettingsCtx): HTMLElement {
  const b = h("button", { class: "btn", type: "button", "data-fid": "tutorial-play" }, "Play tutorial");
  b.addEventListener(
    "click",
    () => void ctx.app.startTutorial().catch((e) => console.error("[settings] tutorial failed to start", e)),
  );
  const n = h("button", { class: "btn", type: "button", "data-fid": "tutorial-new-items" }, "New items");
  n.addEventListener(
    "click",
    () =>
      void ctx.app
        .startTutorial("newItems", newItemsSince(ctx.app.settings.tutorialSeenVersion))
        .catch((e) => console.error("[settings] tutorial failed to start", e)),
  );
  return row(
    "Tutorial",
    h("div", { class: "row-actions" }, b, n),
    "Learn to drive and fight on the Training Grounds; New items: only what was added since you last played it",
  );
}

/** Settings > Controls: every rebindable action with its two key slots and gamepad button, the fixed rows, and Reset. */
function keyBindingsSection(ctx: SettingsCtx): HTMLElement {
  const { app } = ctx;
  const map = activeKeyMap();
  const unbound = new Set(unboundActions(map));
  const apply = (overrides: typeof app.settings.keyBindings, note: { text: string; warn: boolean } | null): void => {
    setKeyBindings(overrides);
    app.updateSettings({ keyBindings: overrides });
    const missing = unboundActions(activeKeyMap());
    keyNote =
      missing.length > 0
        ? {
            text: `${[note?.text, `No key: ${missing.map(keyActionName).join(", ")}`].filter(Boolean).join(". ")}`,
            warn: true,
          }
        : note;
    ctx.rerender();
  };
  const onKey = (action: KeyAction, slot: number, code: string): void => {
    const overrides = app.settings.keyBindings;
    if (CLEAR_KEYS.has(code)) {
      apply(clearKey(overrides, action, slot), null);
      return;
    }
    if (RESERVED_KEYS.has(code)) {
      keyNote = { text: `${keyLabel(code)} cannot be bound`, warn: true };
      ctx.rerender();
      return;
    }
    const r = bindKey(overrides, action, slot, code);
    const label = keyLabel(canonicalKey(code));
    apply(
      r.overrides,
      r.movedFrom.length > 0
        ? { text: `${label} moved from ${r.movedFrom.map(keyActionName).join(", ")}`, warn: false }
        : null,
    );
  };
  const slotButton = (action: KeyAction, name: string, slot: number): HTMLElement => {
    const code = map[action][slot];
    const empty = code === undefined;
    const content = (): (Node | string)[] =>
      empty ? [slot === 0 ? "None" : "\u2014"] : [h("kbd", {}, keyLabel(code))];
    const b = h(
      "button",
      {
        class: `keybind${empty ? " keybind--empty" : ""}`,
        type: "button",
        "data-fid": `key:${action}:${slot}`,
        "aria-label": `${name}, ${slot === 0 ? "key" : "alternative key"}: ${empty ? "none" : keyLabel(code)}. Press to change`,
      },
      ...content(),
    );
    b.addEventListener("click", () => {
      // another slot waiting: put it back first
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(`.${LISTENING_CLASS}`))) {
        el.dispatchEvent(new CustomEvent("keybind-cancel"));
      }
      if (b.classList.contains(LISTENING_CLASS)) return;
      b.classList.add(LISTENING_CLASS);
      b.replaceChildren("Press a key\u2026");
      const restore = (): void => {
        b.classList.remove(LISTENING_CLASS);
        b.replaceChildren(...content());
      };
      b.addEventListener("keybind-cancel", restore, { once: true });
      startKeyCapture({
        onKey: (c) => onKey(action, slot, c),
        onCancel: restore,
      });
    });
    return b;
  };
  const rows = KEY_ACTION_ROWS.map((r) => {
    const cells: HTMLElement[] = [];
    for (let s = 0; s < KEY_SLOTS; s++) cells.push(h("td", {}, slotButton(r.action, r.label, s)));
    return h(
      "tr",
      { class: unbound.has(r.action) ? "keybind-row--unbound" : "" },
      h("td", {}, r.label),
      ...cells,
      h("td", {}, h("kbd", {}, r.gamepad)),
    );
  });
  const fixed = fixedControlRows().map((r) =>
    h(
      "tr",
      { class: "keybind-row--fixed" },
      h("td", {}, r.action),
      h("td", { colspan: String(KEY_SLOTS) }, h("kbd", {}, r.keyboard)),
      h("td", {}, h("kbd", {}, r.gamepad)),
    ),
  );
  const changed = Object.keys(app.settings.keyBindings).length > 0;
  const reset = h(
    "button",
    { class: "btn", type: "button", "data-fid": "keys-reset", disabled: !changed },
    "Reset to defaults",
  );
  reset.addEventListener("click", () => apply({}, { text: "Keys reset to the defaults", warn: false }));
  return h(
    "div",
    { class: "keybinds" },
    h(
      "table",
      { class: "controls keybinds-table" },
      h("caption", {}, "Driving"),
      h(
        "thead",
        {},
        h("tr", {}, h("th", {}, "Action"), h("th", {}, "Key"), h("th", {}, "Alternative"), h("th", {}, "Gamepad")),
      ),
      h("tbody", {}, ...rows, ...fixed),
    ),
    h(
      "div",
      { class: "keybinds-foot" },
      h(
        "small",
        { class: `opt-note keybinds-note${keyNote?.warn ? " keybinds-note--warn" : ""}`, role: "status" },
        keyNote?.text ??
          "Click a key, then press the new one. Esc cancels, Backspace / Delete clears. A key in use moves to the new action",
      ),
      reset,
    ),
  );
}

function touchModeRow(ctx: SettingsCtx): HTMLElement {
  const { app } = ctx;
  const mode = app.settings.touch.mode;
  const seg = segmented<"auto" | "on" | "off">({
    fid: "touchMode",
    label: "Touch controls",
    options: [
      { value: "auto", label: "Auto" },
      { value: "on", label: "On" },
      { value: "off", label: "Off" },
    ],
    value: mode,
    onPick: (m) => {
      app.setTouchSettings({ mode: m });
      ctx.rerender();
    },
  });
  const needsReload = mode !== ctx.initialTouchMode;
  const reload = h(
    "button",
    { class: "btn btn--primary", type: "button", "data-fid": "touchReload", disabled: !needsReload },
    "Reload",
  );
  reload.addEventListener("click", () => location.reload());
  return row(
    "Touch controls",
    h("div", { class: "inline" }, seg, reload),
    "Auto turns them on for touch screens. Applies after reload",
  );
}

/** Schematic of the on-screen layout for the chosen control scheme, mirrored for left-handed play. */
function touchMap(t: {
  leftHanded: boolean;
  scheme: "joystick" | "pedals";
  pedalDrift: "brake" | "button";
}): HTMLElement {
  const box = (cls: string, text: string): HTMLElement => h("span", { class: `touch-map-item touch-map-${cls}` }, text);
  const pedals = t.scheme === "pedals";
  const separate = pedals && t.pedalDrift === "button";
  const cls = `touch-map${t.leftHanded ? " touch-map--lefty" : ""}${pedals ? " touch-map--pedals" : ""}${separate ? " touch-map--separate" : ""}`;
  const right = pedals ? (separate ? "brake pedal, drift" : "brake pedal") : "drift";
  return h(
    "div",
    {
      class: cls,
      role: "img",
      "aria-label": `Touch layout: steering stick on the left, ${right}, roof, rear and look back buttons on the right, pause at the top left`,
    },
    box("pause", "II"),
    box("stick", "STEER"),
    box("roof", "ROOF"),
    box("rear", "REAR"),
    box("look", "LOOK BACK"),
    ...(pedals ? [box("brake", "BRAKE")] : []),
    ...(!pedals || separate ? [box("drift", "DRIFT")] : []),
  );
}

function touchSection(ctx: SettingsCtx): HTMLElement {
  const { app } = ctx;
  const t = app.settings.touch;
  const set = (patch: Partial<typeof t>, rerender = true): void => {
    app.setTouchSettings(patch);
    if (rerender) ctx.rerender();
  };
  const tog = (key: "autoAccelerate" | "leftHanded" | "haptics", label: string, note?: string): HTMLElement =>
    row(
      label,
      toggle(`t:${key}`, label, t[key], (v) => set({ [key]: v })),
      note,
    );
  return h(
    "div",
    { class: "touch-section" },
    h("h3", { class: "opt-group" }, "Touch"),
    touchMap(t),
    touchModeRow(ctx),
    row(
      "Control scheme",
      segmented<"joystick" | "pedals">({
        fid: "t:scheme",
        label: "Control scheme",
        options: [
          { value: "joystick", label: "Joystick" },
          { value: "pedals", label: "Pedals" },
        ],
        value: t.scheme,
        onPick: (v) => set({ scheme: v }),
      }),
      t.scheme === "joystick" ? "One stick: steer, gas and brake" : "Stick steers, auto gas, brake pedal",
    ),
    ...(t.scheme === "joystick"
      ? [tog("autoAccelerate", "Auto-accelerate", "The car accelerates by itself while you race")]
      : []),
    ...(t.scheme === "pedals"
      ? [
          row(
            "Drift",
            segmented<"brake" | "button">({
              fid: "t:pedalDrift",
              label: "Drift",
              options: [
                { value: "brake", label: "Brake + steer" },
                { value: "button", label: "Separate button" },
              ],
              value: t.pedalDrift,
              onPick: (v) => set({ pedalDrift: v }),
            }),
            t.pedalDrift === "brake"
              ? "Press BRAKE while steering to powerslide"
              : "A DRIFT button next to the brake pedal",
          ),
        ]
      : []),
    row(
      "Steering sensitivity",
      slider({
        fid: "t:sensitivity",
        label: "Steering sensitivity",
        min: 0.5,
        max: 1.5,
        step: 0.05,
        value: t.sensitivity,
        format: (v) => `${Math.round(v * 100)}%`,
        onInput: (v) => set({ sensitivity: v }, false),
      }),
    ),
    row(
      "Button size",
      segmented<"s" | "m" | "l">({
        fid: "t:buttonSize",
        label: "Button size",
        options: [
          { value: "s", label: "S" },
          { value: "m", label: "M" },
          { value: "l", label: "L" },
        ],
        value: t.buttonSize,
        onPick: (v) => set({ buttonSize: v }),
      }),
    ),
    row(
      "Control opacity",
      slider({
        fid: "t:opacity",
        label: "Control opacity",
        min: 0.3,
        max: 1,
        step: 0.05,
        value: t.opacity,
        format: percent,
        onInput: (v) => set({ opacity: v }, false),
      }),
    ),
    tog("leftHanded", "Left-handed", "Swaps the stick and the buttons"),
    tog("haptics", "Haptics", "Vibration on button presses and hits. Android only"),
    row(
      "Tutorial",
      (() => {
        const b = h(
          "button",
          {
            class: `btn${t.coachSeen ? "" : " btn--ghost"}`,
            type: "button",
            "data-fid": "t:coach",
            disabled: !t.coachSeen,
          },
          t.coachSeen ? "Show controls tutorial again" : "Shows on your next race",
        );
        b.addEventListener("click", () => set({ coachSeen: false }));
        return b;
      })(),
    ),
  );
}
