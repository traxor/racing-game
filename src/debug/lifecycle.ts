// Lifecycle checks (headless, run by `npm run sim` after the scenarios): creating and disposing a
// Track / RaceSession must leave nothing behind. Counts are compared before and after, so any
// object that outlives its owner (mesh, material, node, Havok body/shape, scene, observer) fails the run.
import { Scene } from "@babylonjs/core/scene";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { initPhysics, stepPhysics } from "../core/Physics";
import { ALL_MAPS } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { Track } from "../track/Track";

export interface LifecycleResult {
  ok: boolean;
  lines: string[];
}

interface HavokPluginInternals {
  _bodies: Map<unknown, unknown>;
  _shapes: Map<unknown, unknown>;
}

/** Track create -> dispose -> create on one scene returns to the baseline counts (every map, lite and full). */
async function trackLifecycle(engine: NullEngine, wasmBinary: ArrayBuffer, out: LifecycleResult): Promise<void> {
  const scene = new Scene(engine);
  const plugin = (await initPhysics(scene, wasmBinary)) as unknown as HavokPluginInternals;
  const counts = (): Record<string, number> => ({
    meshes: scene.meshes.length,
    materials: scene.materials.length,
    nodes: scene.transformNodes.length,
    bodies: plugin._bodies.size,
    shapes: plugin._shapes.size,
    observers: scene.onBeforeRenderObservable.observers.length + scene.onDisposeObservable.observers.length,
  });
  const base = JSON.stringify(counts());
  for (const map of ALL_MAPS) {
    for (const lite of [true, false]) {
      const t1 = new Track(scene, map, { lite });
      stepPhysics(scene, 1 / 60);
      const during = JSON.stringify(counts());
      t1.dispose();
      const after1 = JSON.stringify(counts());
      const t2 = new Track(scene, map, { lite });
      const during2 = JSON.stringify(counts());
      t2.dispose();
      const after2 = JSON.stringify(counts());
      const ok = during === during2 && after1 === base && after2 === base;
      if (!ok) out.ok = false;
      out.lines.push(`${ok ? "PASS" : "FAIL"}  lifecycle track ${map.id} lite=${lite}${ok ? "" : `: base ${base} | during ${during} | after ${after1} | again ${during2} -> ${after2}`}`);
    }
  }
  scene.dispose();
}

/** RaceSession create -> dispose, twice per map: the engine has no scenes left and Havok holds no bodies. */
async function sessionLifecycle(engine: NullEngine, wasmBinary: ArrayBuffer, out: LifecycleResult): Promise<void> {
  const baseScenes = engine.scenes.length;
  for (const map of ALL_MAPS) {
    const seen: string[] = [];
    let ok = true;
    for (let round = 0; round < 2; round++) {
      const session = await RaceSession.create({ engine, map, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary });
      session.debug.advance(0.25);
      const plugin = session.scene.getPhysicsEngine()?.getPhysicsPlugin() as unknown as HavokPluginInternals | undefined;
      const during = `${engine.scenes.length - baseScenes} scene(s), ${plugin?._bodies.size ?? 0} bodies`;
      session.dispose();
      const after = `${engine.scenes.length - baseScenes} scene(s), ${plugin?._bodies.size ?? 0} bodies, disposed=${session.scene.isDisposed}`;
      seen.push(`${during} -> ${after}`);
      if (engine.scenes.length !== baseScenes || (plugin?._bodies.size ?? 0) !== 0 || !session.scene.isDisposed) ok = false;
      if (session.scene.onBeforeRenderObservable.hasObservers() || session.onFinished.hasObservers()) ok = false;
    }
    if (!ok) out.ok = false;
    out.lines.push(`${ok ? "PASS" : "FAIL"}  lifecycle session ${map.id}${ok ? "" : `: ${seen.join(" | ")}`}`);
  }
}

export async function checkLifecycle(engine: NullEngine, wasmBinary: ArrayBuffer): Promise<LifecycleResult> {
  const out: LifecycleResult = { ok: true, lines: [] };
  await trackLifecycle(engine, wasmBinary, out);
  await sessionLifecycle(engine, wasmBinary, out);
  return out;
}
