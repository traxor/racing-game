// Settings view (tabs: Graphics, Audio, Controls), shared by the main menu and the pause overlay.
import type { App } from "../../app/App";
import type { AntiAliasing, GraphicsConfig, GraphicsPreset, ShadowQuality } from "../../app/GraphicsConfig";
import { CONTROLS, MENU_CONTROLS } from "./controlsData";
import { h } from "./dom";
import { effectiveGraphics, isCustom, percent, withOverride } from "./menuLogic";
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
}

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
    const b = h("button", { class: `tab${on ? " tab--on" : ""}`, type: "button", role: "tab", "aria-selected": String(on), "data-fid": `tab:${id}` }, label);
    b.addEventListener("click", () => ctx.setTab(id));
    tablist.append(b);
  }
  const body = ctx.tab === "graphics" ? graphicsTab(ctx) : ctx.tab === "audio" ? audioTab(ctx) : controlsTab();
  return h("div", { class: "panel panel--scroll settings" }, tablist, h("div", { class: "tab-body", role: "tabpanel" }, body));
}

const row = (label: string, control: Node, note?: string): HTMLElement =>
  h("div", { class: "opt-row" }, h("div", { class: "opt-label" }, label, note ? h("small", { class: "opt-note" }, note) : null), control);

function graphicsTab(ctx: SettingsCtx): HTMLElement {
  const { app } = ctx;
  const s = app.settings;
  const custom = isCustom(s);
  const g = effectiveGraphics(s);
  const set = <K extends keyof GraphicsConfig>(key: K, value: GraphicsConfig[K]): void => {
    const cur = app.settings;
    // the override map only knows overridable keys (not preset/post)
    app.updateSettings({ graphicsOverrides: withOverride(cur.graphicsPreset, cur.graphicsOverrides, key as never, value as never) });
    ctx.rerender();
  };
  const sw = (key: "ssao" | "bloom" | "motionBlur" | "gpuParticles" | "grass", label: string): HTMLElement =>
    row(label, toggle(`g:${key}`, label, g[key], (v) => set(key, v)));

  const reset = h("button", { class: "btn btn--ghost", type: "button", "data-fid": "reset", disabled: !custom }, "Reset to preset");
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
  const needsReload = s.renderer !== ctx.initialRenderer;
  const reload = h("button", { class: "btn btn--primary", type: "button", "data-fid": "reload", disabled: !needsReload }, "Reload");
  reload.addEventListener("click", () => location.reload());

  return h(
    "div",
    { class: "group" },
    h("p", { class: "hint hint--top" }, ctx.inRace ? "Changes apply to the next race — restart the race to use them." : "Changes apply to the next race you start."),
    row("Preset", presetRow),
    h("div", { class: "sep" }),
    row("Shadows", segmented<ShadowQuality>({ fid: "g:shadows", label: "Shadows", options: (["off", "low", "medium", "high"] as const).map((v) => ({ value: v, label: cap(v) })), value: g.shadows, onPick: (v) => set("shadows", v) })),
    row(
      "Anti-aliasing",
      segmented<AntiAliasing>({ fid: "g:aa", label: "Anti-aliasing", options: [{ value: "off", label: "Off" }, { value: "fxaa", label: "FXAA" }, { value: "msaa", label: "MSAA" }], value: g.antiAliasing, onPick: (v) => set("antiAliasing", v) }),
    ),
    sw("ssao", "Ambient occlusion (SSAO)"),
    sw("bloom", "Bloom"),
    sw("motionBlur", "Motion blur"),
    sw("gpuParticles", "GPU particles"),
    sw("grass", "Grass"),
    row("Scenery density", slider({ fid: "g:density", label: "Scenery density", min: 0, max: 1.5, step: 0.05, value: g.sceneryDensity, format: percent, onInput: (v) => app.updateSettings({ graphicsOverrides: withOverride(app.settings.graphicsPreset, app.settings.graphicsOverrides, "sceneryDensity", v) }), onCommit: ctx.rerender })),
    row("Render scale", slider({ fid: "g:scale", label: "Render scale", min: 0.5, max: 1, step: 0.05, value: g.renderScale, format: percent, onInput: (v) => app.updateSettings({ graphicsOverrides: withOverride(app.settings.graphicsPreset, app.settings.graphicsOverrides, "renderScale", v) }), onCommit: ctx.rerender })),
    h("div", { class: "sep" }),
    row("Renderer", h("div", { class: "inline" }, renderer, reload), "Applies after reload"),
  );
}

function audioTab(ctx: SettingsCtx): HTMLElement {
  const { app } = ctx;
  const a = app.settings.audio;
  const s = (key: "master" | "music" | "effects", label: string): HTMLElement =>
    row(label, slider({ fid: `a:${key}`, label, min: 0, max: 1, step: 0.05, value: a[key], format: percent, onInput: (v) => app.updateSettings({ audio: { ...app.settings.audio, [key]: v } }) }));
  return h(
    "div",
    { class: "group" },
    h("p", { class: "hint hint--top" }, "Placeholder: there is no audio in the game yet. These levels are stored for later and have no effect."),
    s("master", "Master volume"),
    s("music", "Music"),
    s("effects", "Effects"),
  );
}

function controlsTab(): HTMLElement {
  const table = (title: string, rows: readonly { action: string; keyboard: string; gamepad: string }[]): HTMLElement =>
    h(
      "table",
      { class: "controls" },
      h("caption", {}, title),
      h("thead", {}, h("tr", {}, h("th", {}, "Action"), h("th", {}, "Keyboard"), h("th", {}, "Gamepad"))),
      h("tbody", {}, ...rows.map((r) => h("tr", {}, h("td", {}, r.action), h("td", {}, h("kbd", {}, r.keyboard)), h("td", {}, h("kbd", {}, r.gamepad))))),
    );
  return h("div", { class: "group" }, table("Driving", CONTROLS), table("Menus", MENU_CONTROLS));
}
