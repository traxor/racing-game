// Browser-only frame benchmark (window.__game.benchmark(seconds)): restarts the race without the
// countdown, lets the autopilot drive the player's car and measures real frames from the render loop.
// The Browser pane must be visible: a hidden page gets throttled requestAnimationFrame.
import { SceneInstrumentation } from "@babylonjs/core/Instrumentation/sceneInstrumentation";
import type { Scene } from "@babylonjs/core/scene";
import type { DebugApi } from "../types";

export interface BenchmarkResult {
  seconds: number;
  frames: number;
  avgFps: number;
  /** Average fps over the slowest 1% of frames. */
  low1Fps: number;
  p95FrameMs: number;
  avgDrawCalls: number;
  avgActiveMeshes: number;
  avgTriangles: number;
  engine: string;
  hardwareScaling: number;
  resolution: string;
}

export async function benchmark(scene: Scene, debug: DebugApi, seconds = 20, warmupSeconds = 2): Promise<BenchmarkResult> {
  const engine = scene.getEngine();
  debug.reset({ countdown: false });
  debug.setAutopilot(true);
  const inst = new SceneInstrumentation(scene);
  inst.captureFrameTime = false;
  const frameMs: number[] = [];
  let draw = 0;
  let meshes = 0;
  let tris = 0;
  let last = -1;
  const t0 = performance.now();
  try {
    await new Promise<void>((resolve) => {
      const obs = scene.onAfterRenderObservable.add(() => {
        const now = performance.now();
        const elapsed = (now - t0) / 1000;
        if (elapsed >= warmupSeconds) {
          if (last >= 0) {
            frameMs.push(now - last);
            draw += inst.drawCallsCounter.current;
            meshes += scene.getActiveMeshes().length;
            tris += scene.getActiveIndices() / 3;
          }
          last = now;
        }
        if (elapsed >= warmupSeconds + seconds) {
          scene.onAfterRenderObservable.remove(obs);
          resolve();
        }
      });
    });
  } finally {
    debug.setAutopilot(false);
    inst.dispose();
  }
  const n = Math.max(frameMs.length, 1);
  const total = frameMs.reduce((a, b) => a + b, 0);
  const sorted = [...frameMs].sort((a, b) => b - a);
  const worst = sorted.slice(0, Math.max(1, Math.floor(n / 100)));
  const worstAvg = worst.reduce((a, b) => a + b, 0) / worst.length;
  const r = (v: number, d = 1): number => Math.round(v * 10 ** d) / 10 ** d;
  return {
    seconds,
    frames: frameMs.length,
    avgFps: r(1000 / (total / n)),
    low1Fps: r(1000 / worstAvg),
    p95FrameMs: r(sorted[Math.floor(n * 0.05)] ?? 0, 2),
    avgDrawCalls: Math.round(draw / n),
    avgActiveMeshes: Math.round(meshes / n),
    avgTriangles: Math.round(tris / n),
    engine: engine.isWebGPU ? "webgpu" : "webgl",
    hardwareScaling: engine.getHardwareScalingLevel(),
    resolution: `${engine.getRenderWidth()}x${engine.getRenderHeight()}`,
  };
}
