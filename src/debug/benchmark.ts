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

export async function benchmark(
  scene: Scene,
  debug: DebugApi,
  seconds = 20,
  warmupSeconds = 2,
): Promise<BenchmarkResult> {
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

export interface PassTiming {
  /** Render target (depth map, shadow map, mirror, probe, ...) or "frame". */
  name: string;
  /** CPU ms per frame spent between the target's before/after render observers. */
  msPerFrame: number;
  /** Renders per frame (a cube probe renders several faces; a skipped target 0). */
  rendersPerFrame: number;
}

/**
 * Browser-only CPU cost per render pass (window.__game.passTimes(seconds)): restarts the race without the countdown,
 * lets the autopilot drive and times every render target's before/after observers (depth renderers, shadow maps,
 * custom targets, material render targets such as the water mirror, reflection probes) plus scene.render itself
 * ("frame"). On WebGPU the CPU time of scene.render is close to the frame time when the frame is draw-call bound.
 */
export async function passTimes(scene: Scene, debug: DebugApi, seconds = 6, warmupSeconds = 2): Promise<PassTiming[]> {
  type Target = {
    onBeforeRenderObservable: { add(cb: () => void): unknown; remove(o: never): void };
    onAfterRenderObservable: { add(cb: () => void): unknown; remove(o: never): void };
  };
  const targets = new Map<Target, string>();
  const add = (t: unknown, name: string): void => {
    if (t && !targets.has(t as Target)) targets.set(t as Target, name);
  };
  const s = scene as unknown as {
    _depthRenderer?: Record<string, { getDepthMap(): unknown }>;
    reflectionProbes?: { name: string; cubeTexture: unknown }[];
  };
  for (const [k, d] of Object.entries(s._depthRenderer ?? {})) add(d.getDepthMap(), `depth ${k}`);
  for (const l of scene.lights) {
    const sg = (
      l as unknown as { getShadowGenerator?: () => { getShadowMap(): unknown } | null }
    ).getShadowGenerator?.();
    if (sg) add(sg.getShadowMap(), `shadow ${l.name}`);
  }
  for (const p of s.reflectionProbes ?? []) add(p.cubeTexture, `probe ${p.name}`);
  for (const t of scene.customRenderTargets) add(t, `custom ${t.name}`);
  for (const m of scene.materials) {
    const rt = (
      m as unknown as { getRenderTargetTextures?: () => { length: number; data: { name: string }[] } }
    ).getRenderTargetTextures?.();
    if (rt) for (let i = 0; i < rt.length; i++) add(rt.data[i], `rtt ${rt.data[i]!.name}`);
  }
  const stats = new Map<Target, { ms: number; n: number }>();
  const observers: (() => void)[] = [];
  let measuring = false;
  for (const [t] of targets) {
    const st = { ms: 0, n: 0 };
    stats.set(t, st);
    let t0 = 0;
    const b = t.onBeforeRenderObservable.add(() => (t0 = performance.now()));
    const a = t.onAfterRenderObservable.add(() => {
      if (!measuring) return;
      st.ms += performance.now() - t0;
      st.n++;
    });
    observers.push(() => {
      t.onBeforeRenderObservable.remove(b as never);
      t.onAfterRenderObservable.remove(a as never);
    });
  }
  let frames = 0;
  let frameMs = 0;
  let f0 = 0;
  const fb = scene.onBeforeRenderObservable.add(() => (f0 = performance.now()));
  const fa = scene.onAfterRenderObservable.add(() => {
    if (!measuring) return;
    frames++;
    frameMs += performance.now() - f0;
  });
  debug.reset({ countdown: false });
  debug.setAutopilot(true);
  try {
    await new Promise((r) => setTimeout(r, warmupSeconds * 1000));
    measuring = true;
    await new Promise((r) => setTimeout(r, seconds * 1000));
  } finally {
    measuring = false;
    debug.setAutopilot(false);
    for (const o of observers) o();
    scene.onBeforeRenderObservable.remove(fb);
    scene.onAfterRenderObservable.remove(fa);
  }
  const n = Math.max(frames, 1);
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  const out: PassTiming[] = [{ name: "frame (scene.render)", msPerFrame: r2(frameMs / n), rendersPerFrame: 1 }];
  for (const [t, name] of targets) {
    const st = stats.get(t)!;
    out.push({ name, msPerFrame: r2(st.ms / n), rendersPerFrame: r2(st.n / n) });
  }
  return out.sort((a, b) => b.msPerFrame - a.msPerFrame);
}
