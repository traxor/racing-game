// Lifecycle checks (headless, run by `npm run sim` after the scenarios): creating and disposing a
// Track / RaceSession must leave nothing behind. Counts are compared before and after, so any
// object that outlives its owner (mesh, material, node, Havok body/shape, scene, observer) fails the run.
import { Scene } from "@babylonjs/core/scene";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { initPhysics, stepPhysics } from "../core/Physics";
import { TUNING } from "../config/tuning";
import { ALL_MAPS, DEFAULT_MAP_ID } from "../maps";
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

/** RaceSession create -> dispose, twice per map: the engine has no scenes left and Havok holds no bodies and no shapes
 *  (Babylon's body / plugin dispose never release shapes: every owner must call PhysicsShape.dispose). */
async function sessionLifecycle(engine: NullEngine, wasmBinary: ArrayBuffer, out: LifecycleResult): Promise<void> {
  const baseScenes = engine.scenes.length;
  for (const map of ALL_MAPS) {
    const seen: string[] = [];
    let ok = true;
    for (let round = 0; round < 2; round++) {
      const session = await RaceSession.create({ engine, map, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary });
      session.debug.advance(0.25);
      const plugin = session.scene.getPhysicsEngine()?.getPhysicsPlugin() as unknown as HavokPluginInternals | undefined;
      const during = `${engine.scenes.length - baseScenes} scene(s), ${plugin?._bodies.size ?? 0} bodies, ${plugin?._shapes.size ?? 0} shapes`;
      session.dispose();
      const after = `${engine.scenes.length - baseScenes} scene(s), ${plugin?._bodies.size ?? 0} bodies, ${plugin?._shapes.size ?? 0} shapes, disposed=${session.scene.isDisposed}`;
      seen.push(`${during} -> ${after}`);
      if (
        engine.scenes.length !== baseScenes ||
        (plugin?._bodies.size ?? 0) !== 0 ||
        (plugin?._shapes.size ?? 0) !== 0 ||
        !session.scene.isDisposed
      )
        ok = false;
      if (session.scene.onBeforeRenderObservable.hasObservers() || session.onFinished.hasObservers()) ok = false;
    }
    if (!ok) out.ok = false;
    out.lines.push(`${ok ? "PASS" : "FAIL"}  lifecycle session ${map.id}${ok ? "" : `: ${seen.join(" | ")}`}`);
  }
}

/**
 * Barriers release their Havok shape and body when they go mid-race: one dropped from the item and left to expire (ttl),
 * then more than the cap spawned (the oldest are removed), then a debug reset. Each time the counts return to the ones
 * before the first drop.
 */
async function barrierLifecycle(engine: NullEngine, wasmBinary: ArrayBuffer, out: LifecycleResult): Promise<void> {
  const map = ALL_MAPS.find((m) => m.id === DEFAULT_MAP_ID) ?? ALL_MAPS[0]!;
  const session = await RaceSession.create({ engine, map, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, dummies: false });
  const plugin = session.scene.getPhysicsEngine()!.getPhysicsPlugin() as unknown as HavokPluginInternals;
  const d = session.debug;
  d.advance(0.25);
  const counts = (): string => `${plugin._shapes.size} shapes, ${plugin._bodies.size} bodies`;
  const baseShapes = plugin._shapes.size;
  const baseBodies = plugin._bodies.size;
  const plus = (n: number): string => `${baseShapes + n} shapes, ${baseBodies + n} bodies`;
  const base = plus(0);
  const seen: string[] = [`base ${base}`];
  let ok = true;
  const expect = (label: string, want: string): void => {
    const got = counts();
    seen.push(`${label} ${got} (want ${want})`);
    if (got !== want) ok = false;
  };
  // 1. the item path: give, press Secondary, the block is in the world; then it expires after its ttl
  d.giveItem("barrier");
  d.pressUseItem(0, "secondary");
  d.advance(0.5);
  expect("dropped", plus(1));
  d.advance(TUNING.weapons.barrier.ttl + 1);
  expect("expired", base);
  // 2. over the cap: the oldest go at once
  const cap = TUNING.weapons.barrier.cap;
  const spot = session.track.gridSpot(0, 1);
  for (let i = 0; i <= cap; i++)
    session.spawnBarrier({ x: spot.position.x, y: spot.position.y + 1 + i * 1.2, z: spot.position.z, yaw: spot.heading });
  expect(`${cap + 1} spawned`, plus(cap));
  // 3. a reset removes the rest
  d.reset();
  expect("reset", base);
  session.dispose();
  if (!ok) out.ok = false;
  out.lines.push(`${ok ? "PASS" : "FAIL"}  lifecycle barrier shapes ${map.id}${ok ? "" : `: ${seen.join(" | ")}`}`);
}

export async function checkLifecycle(engine: NullEngine, wasmBinary: ArrayBuffer): Promise<LifecycleResult> {
  const out: LifecycleResult = { ok: true, lines: [] };
  await trackLifecycle(engine, wasmBinary, out);
  await sessionLifecycle(engine, wasmBinary, out);
  await barrierLifecycle(engine, wasmBinary, out);
  return out;
}
