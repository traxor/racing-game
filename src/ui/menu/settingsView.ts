// Settings view (tabs: Graphics, Audio, Controls), shared by the main menu and the pause overlay.
import type { App } from "../../app/App";
import { GRAPHICS_ENUMS, GRAPHICS_RANGES } from "../../app/GraphicsConfig";
import type { GraphicsConfig, GraphicsPreset } from "../../app/GraphicsConfig";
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
  type Key = Exclude<keyof GraphicsConfig, "preset" | "post">;
  const set = <K extends Key>(key: K, value: GraphicsConfig[K]): void => {
    const cur = app.settings;
    app.updateSettings({ graphicsOverrides: withOverride(cur.graphicsPreset, cur.graphicsOverrides, key, value) });
    ctx.rerender();
  };
  type BoolKey = { [K in Key]: GraphicsConfig[K] extends boolean ? K : never }[Key];
  const sw = (key: BoolKey, label: string, note?: string): HTMLElement => row(label, toggle(`g:${key}`, label, g[key], (v) => set(key, v)), note);
  type EnumKey = keyof typeof GRAPHICS_ENUMS;
  const seg = <K extends EnumKey>(key: K, label: string, names: Partial<Record<string, string>>, note?: string): HTMLElement =>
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
    );
  type NumKey = keyof typeof GRAPHICS_RANGES;
  const sl = (key: NumKey, label: string, step: number, note?: string, format: (v: number) => string = percent): HTMLElement => {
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
        onInput: (v) => app.updateSettings({ graphicsOverrides: withOverride(app.settings.graphicsPreset, app.settings.graphicsOverrides, key, v) }),
        onCommit: ctx.rerender,
      }),
      note,
    );
  };
  const heading = (t: string): HTMLElement => h("h3", { class: "opt-group" }, t);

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
    h("p", { class: "hint hint--top" }, ctx.inRace
        ? "Changes apply immediately. World detail (foliage, grass, water, textures) takes a moment to rebuild. The renderer needs a reload."
        : "Changes apply to the next race you start."),
    row("Preset", presetRow),
    heading("Display"),
    sl("renderScale", "Render scale", 0.05, "Below 100% renders fewer pixels and upscales with FSR. Biggest single speed-up"),
    sw("dynamicResolution", "Dynamic resolution", "Lowers the render scale (down to 70% of it) while frames miss the display's refresh rate and restores it when there is headroom"),
    seg("antiAliasing", "Anti-aliasing", { off: "Off", fxaa: "FXAA", msaa: "MSAA", taa: "TAA" }, "TAA: smoothest, slight blur in motion. MSAA: sharp, costly at high resolution"),
    seg("textureQuality", "Texture filtering", {}, "Anisotropic filtering and texture resolution. Rebuilds the world when changed"),
    heading("Lighting"),
    seg("shadows", "Shadows", {}, "Shadow map resolution, cascades, softness and range"),
    sw("ssao", "Ambient occlusion", "Contact darkening in creases and under objects. Medium cost"),
    seg("reflections", "Reflections", { low: "Standard", medium: "Car reflections", high: "Car + screen-space" }, "Car reflections show the road, trees and other cars in the paint and glass (a small cube map rendered every 2nd frame, low-medium cost). Car + screen-space renders it every frame at double resolution and adds screen-space reflections on the road. High cost"),
    seg("waterQuality", "Water", {}, "High renders a mirror reflection of the scene in the lake. Rebuilds the water when changed"),
    sl("nightCarLights", "Night headlights", 1, "Night maps: how many cars nearest the camera light the road with real headlights (the rest get a cheap glow). Each costs GPU time on every pixel", (v) => String(Math.round(v))),
    heading("Effects"),
    sw("atmosphere", "Atmosphere", "Distance haze and valley fog, cheap"),
    sw("lightShafts", "Light shafts", "Sun rays through trees and terrain. Medium cost"),
    sw("bloom", "Bloom", "Glow around bright lights and the sun"),
    sw("motionBlur", "Motion blur"),
    sw("gpuParticles", "GPU particles", "Off: fewer CPU particles for smoke, sparks and splashes"),
    sw("skidMarks", "Skid marks"),
    seg("snowfall", "Snowfall", { off: "Off", low: "Light", high: "Full" }, "Snow maps: a snow overlay that falls, streams past at speed and sweeps with the camera. One cheap full-screen pass"),
    sw("snowCover", "Snow on trees and rocks", "Snow maps: whitens the upward faces of trees, rocks and logs"),
    heading("World"),
    sl("foliageDensity", "Foliage density", 0.05, "Trees, bushes and rocks you can't hit (obstacles are always there)"),
    sl("grassDensity", "Grass density", 0.05, "Grass, flowers and ferns near the road. 0% turns grass off"),
    sl("drawDistance", "Draw distance", 0.05, "How far away scenery is drawn and when trees switch to low detail"),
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
