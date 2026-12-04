// Entry point: create the Babylon engine on #renderCanvas, init Havok, start the Game.
import "./babylonSideEffects";
import { Engine } from "@babylonjs/core/Engines/engine";
import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { TUNING } from "./config/tuning";
import { Game } from "./core/Game";
import { formatResults, runScenarios } from "./debug/scenarios";
import type { DebugApi } from "./types";

function showError(e: unknown): void {
  const msg = e instanceof Error ? `${e.message}\n\n${e.stack ?? ""}` : String(e);
  console.error(e);
  const div = document.createElement("pre");
  div.style.cssText =
    "position:fixed;inset:0;margin:0;padding:24px;background:#1a0b0b;color:#ffb4b4;font:13px/1.4 monospace;white-space:pre-wrap;overflow:auto;z-index:9999";
  div.textContent = `Failed to start the game\n\n${msg}`;
  document.body.appendChild(div);
}

async function createEngine(canvas: HTMLCanvasElement): Promise<AbstractEngine> {
  const forceWebGL = new URLSearchParams(location.search).get("engine") === "webgl";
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
  // Debug: ?off=ssao,motionBlur,bloom,shadows,post switches graphics features off (bisecting).
  const off = (new URLSearchParams(location.search).get("off") ?? "").split(",").filter(Boolean);
  const flags = TUNING.graphics as unknown as Record<string, unknown>;
  for (const key of off) flags[key] = false;
  const engine = await createEngine(canvas);
  window.addEventListener("resize", () => engine.resize());
  const game = await Game.create({ engine });
  game.start();
  const api = Object.assign(game.debug, {
    runScenarios: (filter?: string) => runScenarios(game.debug, filter),
    formatResults,
    scene: game.scene,
    /** Runs one render frame now (the pane may be hidden and requestAnimationFrame throttled). */
    renderNow: () => game.renderNow(),
  });
  (window as unknown as { __game: DebugApi & typeof api }).__game = api;
}

main().catch(showError);
