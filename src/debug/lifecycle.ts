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

/**
 * The view car is presentation only (v19 WP2): a 4-racer race (racer 0 a human seat on the autopilot, three AI bots)
 * run twice: once with the view left alone, once swapped every half second (twice round every racer and back to the
 * own car, then between two bots, so the finish is decided while a bot is watched). Both must give the same race:
 * result, standings, damage stats, the inputs every racer ran with and the cars' poses. The own car stays fixed
 * (headless: null), the view follows setViewCar, a bad index is refused, and the swapped session leaves no scene, Havok
 * body, shape or observer behind.
 */
async function viewSwapLifecycle(engine: NullEngine, wasmBinary: ArrayBuffer, out: LifecycleResult): Promise<void> {
  const map = ALL_MAPS.find((m) => m.id === "test-oval") ?? ALL_MAPS[0]!;
  const baseScenes = engine.scenes.length;
  const problems: string[] = [];
  const run = async (swap: boolean): Promise<string[]> => {
    const session = await RaceSession.create({
      engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      dummies: false,
      laps: 1,
      racers: [
        { name: "Own", control: "external" },
        { name: "Bot A", control: "ai", carClass: "wasp", ai: { difficulty: "hard" } },
        { name: "Bot B", control: "ai", carClass: "bulwark", ai: { difficulty: "medium" } },
        { name: "Bot C", control: "ai", carClass: "lance", ai: { difficulty: "expert" } },
      ],
    });
    const plugin = session.scene.getPhysicsEngine()?.getPhysicsPlugin() as unknown as HavokPluginInternals | undefined;
    const d = session.debug;
    d.setRacerAutopilot(0, true, 150);
    const trace: string[] = [];
    const order: (number | null)[] = [1, 2, 3, 0, null];
    const r3 = (v: number): number => Math.round(v * 1000) / 1000;
    for (let step = 0; step < 240 && !d.raceResult(); step++) {
      if (swap) {
        // two rounds through every racer and back to the own car, then bots only: the finish (result, standings) is
        // decided while another car is watched
        const want = step < 2 * order.length ? order[step % order.length]! : 2 + (step % 2);
        if (!d.setViewCar(want)) problems.push(`setViewCar(${want}) refused`);
        const vc = d.viewCars();
        if (vc.own !== -1 || session.ownCar !== null) problems.push(`own car moved: ${vc.own}`);
        if (vc.view !== (want ?? -1)) problems.push(`view ${vc.view}, want ${want ?? -1}`);
        if (step === 0 && (d.setViewCar(99) || d.setViewCar(-1) || d.viewCars().view !== 1))
          problems.push("a bad index was accepted");
      }
      const s = d.advance(0.5);
      trace.push(
        JSON.stringify([
          s.tick,
          s.racers.map((r) => [r.pos.map(r3), r3(r.health), r.lap, r.position, r.finished, r.heldItem]),
          session.appliedInputs,
        ]),
      );
    }
    if (swap) {
      d.setViewCar(null);
      if (session.viewCar !== null || d.viewCars().view !== -1)
        problems.push("setViewCar(null) did not return to the own car");
    }
    const result = d.raceResult();
    if (!result) problems.push(`${swap ? "swapped" : "reference"} race did not finish`);
    trace.push(JSON.stringify(result), JSON.stringify(d.snapshot().damage), JSON.stringify(session.liveStandings()));
    session.dispose();
    if (
      engine.scenes.length !== baseScenes ||
      (plugin?._bodies.size ?? 0) !== 0 ||
      (plugin?._shapes.size ?? 0) !== 0 ||
      !session.scene.isDisposed ||
      session.scene.onBeforeRenderObservable.hasObservers() ||
      session.onFinished.hasObservers()
    )
      problems.push(`${swap ? "swapped" : "reference"} session leaked`);
    if (session.setViewCar(1)) problems.push("a disposed session accepted setViewCar");
    return trace;
  };
  const ref = await run(false);
  const swapped = await run(true);
  if (ref.length !== swapped.length) problems.push(`trace length ${ref.length} vs ${swapped.length}`);
  else {
    const at = ref.findIndex((l, i) => l !== swapped[i]);
    if (at >= 0)
      problems.push(`the race diverged at trace line ${at}: ${ref[at]!.slice(0, 160)} | ${swapped[at]!.slice(0, 160)}`);
  }
  const ok = problems.length === 0;
  if (!ok) out.ok = false;
  out.lines.push(
    `${ok ? "PASS" : "FAIL"}  lifecycle view swap ${map.id} (${ref.length} trace lines)${ok ? "" : `: ${problems.slice(0, 6).join(" | ")}`}`,
  );
}

export async function checkLifecycle(engine: NullEngine, wasmBinary: ArrayBuffer): Promise<LifecycleResult> {
  const out: LifecycleResult = { ok: true, lines: [] };
  await trackLifecycle(engine, wasmBinary, out);
  await sessionLifecycle(engine, wasmBinary, out);
  await barrierLifecycle(engine, wasmBinary, out);
  await viewSwapLifecycle(engine, wasmBinary, out);
  return out;
}
