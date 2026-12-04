// Entry point: create the Babylon engine on #renderCanvas and start the App (which owns the
// render loop, the app state machine, settings and the window.__game debug wiring).
import "./babylonSideEffects";
import { Engine } from "@babylonjs/core/Engines/engine";
import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { App } from "./app/App";
import { loadSettings, resolveGraphics } from "./app/Settings";
import { Backdrop3D } from "./ui/menu/Backdrop3D";
import { MenuUi } from "./ui/menu/MenuUi";
import { TUNING } from "./config/tuning";

function showError(e: unknown): void {
  const msg = e instanceof Error ? `${e.message}\n\n${e.stack ?? ""}` : String(e);
  console.error(e);
  const div = document.createElement("pre");
  div.style.cssText =
    "position:fixed;inset:0;margin:0;padding:24px;background:#1a0b0b;color:#ffb4b4;font:13px/1.4 monospace;white-space:pre-wrap;overflow:auto;z-index:9999";
  div.textContent = `Failed to start the game\n\n${msg}`;
  document.body.appendChild(div);
}

async function createEngine(canvas: HTMLCanvasElement, forceWebGL: boolean): Promise<AbstractEngine> {
  if (TUNING.graphics.preferWebGPU && !forceWebGL && "gpu" in navigator) {
    try {
      if (await WebGPUEngine.IsSupportedAsync) {
        const gpu = new WebGPUEngine(canvas, { antialias: true, adaptToDeviceRatio: true });
        await gpu.initAsync();
        return gpu;
      }
    } catch (e) {
      console.warn("WebGPU unavailable, falling back to WebGL2", e);
    }
  }
  return new Engine(canvas, true, { adaptToDeviceRatio: true, powerPreference: "high-performance" });
}

async function main(): Promise<void> {
  const canvas = document.getElementById("renderCanvas") as HTMLCanvasElement;
  const params = new URLSearchParams(location.search);
  const settings = loadSettings();
  // Debug: ?off=ssao,motionBlur,bloom,shadows,post switches graphics features off (bisecting).
  const offFlags = (params.get("off") ?? "").split(",").filter(Boolean);
  const forceWebGL = params.get("engine") === "webgl" || settings.renderer === "webgl";
  const engine = await createEngine(canvas, forceWebGL);
  window.addEventListener("resize", () => engine.resize());
  // ?race and/or ?map=<id> skip the menu and boot straight into a race (verification, sim tooling).
  const skipMenu = params.has("race") || params.has("map");
  const app = await App.create({
    engine,
    canvas,
    offFlags,
    settings,
    initialMapId: params.get("map") ?? undefined,
    skipMenu,
  });
  const backdrop = new Backdrop3D(engine, () => app.getAssets(), () => resolveGraphics(app.settings, offFlags));
  app.onSettingsChange(() => backdrop.settingsChanged());
  app.setMenuBackdrop(backdrop);
  new MenuUi(app, document.body);
}

main().catch(showError);
