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
import { SliceCancelled } from "../core/slicing";
import { Track } from "../track/Track";
import { arenaReplicaLifecycle } from "./arenaLifecycle";
import { ME_DIGITS, roundDeep, toNetInput } from "../net/protocol";
import type { NetRacer, NetSnapshot } from "../net/protocol";
import type { SampledInput } from "../net/replica";
import { NEUTRAL_INPUT } from "../types";
import type { RacerSpec } from "../types";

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
      out.lines.push(
        `${ok ? "PASS" : "FAIL"}  lifecycle track ${map.id} lite=${lite}${ok ? "" : `: base ${base} | during ${during} | after ${after1} | again ${during2} -> ${after2}`}`,
      );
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
      const session = await RaceSession.create({
        engine,
        map,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        wasmBinary,
      });
      session.debug.advance(0.25);
      const plugin = session.scene.getPhysicsEngine()?.getPhysicsPlugin() as unknown as
        HavokPluginInternals | undefined;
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
  const session = await RaceSession.create({
    engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
  });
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
    session.spawnBarrier({
      x: spot.position.x,
      y: spot.position.y + 1 + i * 1.2,
      z: spot.position.z,
      yaw: spot.heading,
    });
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

/**
 * A late joiner's replica (online, no own racer: ReplicaSource.myIndex -1, RaceSession.pureSpectator): a headless
 * authoritative session races (one external racer on the autopilot, three bots) and its snapshots feed a replica built
 * 5 s into the race from a 2 s buffer, as a spectator who loaded meanwhile gets them. The replica spectates from the
 * first update (the leader), has no own car and no "you" standings row, positions and laps match the server from the
 * first frame, cycling works, it keeps a view to the end, and it disposes without leaving anything behind. The server's
 * spectator result has no own row.
 */
export async function spectatorReplicaLifecycle(
  engine: NullEngine,
  wasmBinary: ArrayBuffer,
  out: LifecycleResult,
): Promise<void> {
  const map = ALL_MAPS.find((m) => m.id === "test-oval") ?? ALL_MAPS[0]!;
  const baseScenes = engine.scenes.length;
  const problems: string[] = [];
  const specs: RacerSpec[] = [
    { name: "Own", control: "external", carClass: "striker", color: [0.6, 0.1, 0.1] },
    { name: "Bot A", control: "ai", carClass: "wasp", color: [0.1, 0.6, 0.1], ai: { difficulty: "hard" } },
    { name: "Bot B", control: "ai", carClass: "bulwark", color: [0.1, 0.1, 0.6], ai: { difficulty: "medium" } },
    { name: "Bot C", control: "ai", carClass: "lance", color: [0.6, 0.6, 0.1], ai: { difficulty: "expert" } },
  ];
  const server = await RaceSession.create({
    engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    laps: 1,
    racers: specs,
  });
  server.debug.setRacerAutopilot(0, true, 150);
  const snaps: NetSnapshot[] = [];
  const step = (ticks: number): void => {
    for (let k = 0; k < ticks && !server.debug.raceResult(); k++) {
      server.stepTick();
      if (server.currentTick % 2 !== 0) continue;
      const w = server.captureNet();
      snaps.push({
        type: "snapshot",
        tick: w.tick,
        ack: { lastInputTick: -1, late: 0 },
        clock: w.clock,
        cars: w.cars,
        racers: w.racers,
        race: w.raceStates,
        pickups: w.pickups,
        repairs: w.repairs,
        projectiles: w.projectiles,
        hazards: w.hazards,
        holes: w.holes,
        events: w.events,
      });
      while (snaps.length > 0 && snaps[0]!.tick < w.tick - 120) snaps.shift();
    }
  };
  step(300); // the race runs 5 s before the spectator's replica is up
  const racers: NetRacer[] = specs.map((s, i) => ({
    index: i,
    playerId: i + 1,
    name: s.name,
    color: s.color!,
    carClass: s.carClass!,
    ...(s.control === "ai" ? { bot: s.ai!.difficulty } : {}),
  }));
  const replica = await RaceSession.create({
    engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    replica: {
      racers,
      myIndex: -1,
      mapId: map.id,
      laps: 1,
      serverTick: () => (snaps[snaps.length - 1]?.tick ?? 0) + 6,
      snapshots: () => snaps,
      interpDelayTicks: () => 6,
    },
  });
  const plugin = replica.scene.getPhysicsEngine()?.getPhysicsPlugin() as unknown as HavokPluginInternals | undefined;
  const dt = 1 / 60;
  replica.updateReplica(dt);
  replica.updateSpectate(dt);
  const leader = server.debug.snapshot().racers.findIndex((r) => r.position === 1);
  if (!replica.pureSpectator || replica.ownCar !== null) problems.push("not a pure spectator / has an own car");
  if (!replica.spectating || replica.spectateTarget !== leader)
    problems.push(`first update: spectating ${replica.spectating}, target ${replica.spectateTarget}, leader ${leader}`);
  if (replica.viewCar !== replica.racers[leader]) problems.push("the view is not on the leader");
  const posServer = server.debug
    .snapshot()
    .racers.map((r) => r.position)
    .join();
  const posReplica = replica.debug
    .snapshot()
    .racers.map((r) => r.position)
    .join();
  const lapServer = server.debug
    .snapshot()
    .racers.map((r) => r.lap)
    .join();
  const lapReplica = replica.debug
    .snapshot()
    .racers.map((r) => r.lap)
    .join();
  // the replica shows the newest snapshot here (render tick = newest); the server may be a tick past it
  if (posServer !== posReplica || lapServer !== lapReplica)
    problems.push(`first frame: positions ${posReplica} vs ${posServer}, laps ${lapReplica} vs ${lapServer}`);
  if (replica.liveStandings().standings.some((s) => s.isPlayer)) problems.push("a 'you' row in the live standings");
  for (let i = 0; i < 20; i++) {
    step(2);
    replica.updateReplica(dt * 2);
    replica.updateSpectate(dt * 2);
  }
  const before = replica.spectateTarget;
  if (!replica.spectateCycle(1) || replica.spectateTarget === before) problems.push("cycling did nothing");
  if (replica.setSpectate(false) !== true || !replica.spectating) problems.push("spectating could be turned off");
  let frames = 0;
  while (!server.debug.raceResult() && frames < 20000) {
    step(2);
    replica.updateReplica(dt * 2);
    replica.updateSpectate(dt * 2);
    frames++;
    if (replica.viewCar === null) {
      problems.push(`view lost at frame ${frames}`);
      break;
    }
  }
  if (!server.debug.raceResult()) problems.push("the server race did not finish");
  // the last snapshots (the finish) reach the replica
  for (let i = 0; i < 10; i++) {
    replica.updateReplica(dt * 2);
    replica.updateSpectate(dt * 2);
  }
  if (replica.debug.snapshot().phase !== "finished")
    problems.push(`replica clock ${replica.debug.snapshot().phase} after the finish`);
  if (!replica.spectating || replica.viewCar === null) problems.push("the view did not stay up to the end");
  const res = server.spectatorResult();
  if (
    !res ||
    !res.spectator ||
    res.position !== 0 ||
    res.standings.some((s) => s.isPlayer) ||
    res.standings.length !== 4
  )
    problems.push(`spectator result: ${JSON.stringify(res)?.slice(0, 160)}`);
  const own = server.resultFor(0);
  if (!own || own.standings.filter((s) => s.isPlayer).length !== 1)
    problems.push("the racer's result lost its own row");
  replica.dispose();
  server.dispose();
  if (
    engine.scenes.length !== baseScenes ||
    (plugin?._bodies.size ?? 0) !== 0 ||
    (plugin?._shapes.size ?? 0) !== 0 ||
    !replica.scene.isDisposed ||
    replica.scene.onBeforeRenderObservable.hasObservers()
  )
    problems.push("the spectator replica leaked");
  const ok = problems.length === 0;
  if (!ok) out.ok = false;
  out.lines.push(
    `${ok ? "PASS" : "FAIL"}  lifecycle spectator replica ${map.id} (${frames} frames)${ok ? "" : `: ${problems.slice(0, 6).join(" | ")}`}`,
  );
}

/**
 * A predicted replica (v20 WP2): the own car is a dynamic body stepped on the client with remote proxies, reconciled against
 * the `me` of each snapshot. An authoritative session races (own racer driven by a constant input, three bots); the replica
 * is fed its snapshots 6 ticks late with the same inputs sampled 6 ticks ahead. It must predict (not fall back), never
 * produce a NaN pose, and dispose without leaving a Havok body, shape or scene behind.
 */
export async function predictedReplicaLifecycle(
  engine: NullEngine,
  wasmBinary: ArrayBuffer,
  out: LifecycleResult,
  /** v20 WP3: the near-tier radii flip between "everyone" and "nobody" every 100 frames, so near cars keep changing tier (dynamic <-> kinematic body). */
  toggleNear = false,
): Promise<void> {
  const map = ALL_MAPS.find((m) => m.id === "test-oval") ?? ALL_MAPS[0]!;
  const baseScenes = engine.scenes.length;
  const problems: string[] = [];
  const specs: RacerSpec[] = [
    { name: "Own", control: "external", carClass: "striker", color: [0.6, 0.1, 0.1] },
    { name: "Bot A", control: "ai", carClass: "wasp", color: [0.1, 0.6, 0.1], ai: { difficulty: "hard" } },
    { name: "Bot B", control: "ai", carClass: "bulwark", color: [0.1, 0.1, 0.6], ai: { difficulty: "medium" } },
    { name: "Bot C", control: "ai", carClass: "lance", color: [0.6, 0.6, 0.1], ai: { difficulty: "expert" } },
  ];
  const server = await RaceSession.create({
    engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    laps: 1,
    racers: specs,
  });
  const input = { ...NEUTRAL_INPUT, throttle: 0.7 };
  const snaps: NetSnapshot[] = [];
  const sampled: SampledInput[] = [];
  const LEAD = 6;
  const step = (): void => {
    server.pushInput(0, server.currentTick, input);
    server.stepTick();
    sampled.push({ tick: server.currentTick + LEAD, input });
    if (server.currentTick % 2 !== 0) return;
    const w = server.captureNet();
    snaps.push({
      type: "snapshot",
      tick: w.tick,
      ack: { lastInputTick: -1, late: 0 },
      clock: w.clock,
      cars: w.cars,
      racers: w.racers,
      race: w.raceStates,
      pickups: w.pickups,
      repairs: w.repairs,
      projectiles: w.projectiles,
      hazards: w.hazards,
      holes: w.holes,
      events: w.events,
      ...(w.tick > 0
        ? {
            me: {
              s: roundDeep(w.states[0]!, ME_DIGITS),
              in: toNetInput(w.tick - 1, input),
              rm: roundDeep(w.raceStates[0]!, ME_DIGITS),
            },
          }
        : {}),
    });
    while (snaps.length > 0 && snaps[0]!.tick < w.tick - 120) snaps.shift();
  };
  const racers: NetRacer[] = specs.map((s, i) => ({
    index: i,
    playerId: i + 1,
    name: s.name,
    color: s.color!,
    carClass: s.carClass!,
    ...(s.control === "ai" ? { bot: s.ai!.difficulty } : {}),
  }));
  const replica = await RaceSession.create({
    engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    predict: true,
    replica: {
      racers,
      myIndex: 0,
      mapId: map.id,
      laps: 1,
      predict: true,
      serverTick: () => (snaps[snaps.length - 1]?.tick ?? 0) + 6,
      snapshots: () => snaps,
      interpDelayTicks: () => 6,
      drainSampledInputs: (o: SampledInput[]) => {
        o.push(...sampled);
        sampled.length = 0;
      },
    },
  });
  const plugin = replica.scene.getPhysicsEngine()?.getPhysicsPlugin() as unknown as HavokPluginInternals | undefined;
  const dt = 1 / 60;
  let frames = 0;
  let nan = false;
  const N = TUNING.net.prediction.near;
  const saved = { enterM: N.enterM, leaveM: N.leaveM };
  for (let i = 0; i < 700; i++) {
    if (toggleNear) {
      const wide = Math.floor(i / 100) % 2 === 0;
      N.enterM = wide ? 400 : 0.1;
      N.leaveM = wide ? 450 : 0.2;
    }
    step();
    replica.updateReplica(dt);
    frames++;
    const p = replica.racers[0]!.renderPosition;
    if (!Number.isFinite(p.x + p.y + p.z)) nan = true;
  }
  if (!replica.ownCarPredicted) problems.push("the own car was not predicted");
  if (nan) problems.push("NaN in the drawn pose");
  const st = replica.predictionStats();
  const settled = st.matches + (st.reasons.near ?? 0); // a state that agreed, or re-ran with the near cars
  if (settled < 20) problems.push(`only ${settled} settled states`);
  N.enterM = saved.enterM;
  N.leaveM = saved.leaveM;
  const near = replica.nearStats();
  if (toggleNear && (near.enters < 6 || near.leaves < 3))
    problems.push(`the cars changed tier too rarely (${near.enters} enters, ${near.leaves} leaves)`);
  if (!toggleNear && near.enters < 1) problems.push("no car entered the near tier");
  const nearCorr = near.corrections.length ? Math.max(...near.corrections) : 0;
  if (!(nearCorr < 12)) problems.push(`a near car was corrected by ${nearCorr.toFixed(1)} m`);
  const own = replica.racers[0]!;
  const srv = server.racers[0]!;
  const gap = Math.hypot(own.renderPosition.x - srv.renderPosition.x, own.renderPosition.z - srv.renderPosition.z);
  if (!(gap < 12)) problems.push(`predicted car ${gap.toFixed(1)} m from the server's`);
  replica.dispose();
  server.dispose();
  if (
    engine.scenes.length !== baseScenes ||
    (plugin?._bodies.size ?? 0) !== 0 ||
    (plugin?._shapes.size ?? 0) !== 0 ||
    !replica.scene.isDisposed ||
    replica.scene.onBeforeRenderObservable.hasObservers()
  )
    problems.push("the predicted replica leaked");
  const ok = problems.length === 0;
  if (!ok) out.ok = false;
  out.lines.push(
    `${ok ? "PASS" : "FAIL"}  lifecycle predicted replica${toggleNear ? " near tier switching" : ""} ${map.id} (${frames} frames, ${st.matches} matches, ${st.replays} replays, near ${near.enters} enters ${near.leaves} leaves)${ok ? "" : `: ${problems.slice(0, 6).join(" | ")}`}`,
  );
}

/**
 * A load cancelled part way (Cancel, Escape, another race: `RaceSessionOptions.cancelled`) stops at its next slice or stage
 * boundary, rejects with SliceCancelled and leaves nothing behind: the engine holds no scene and Havok no body or shape,
 * wherever it stopped. The poll count of a full build is measured first; then the build is cancelled at the first poll,
 * after a quarter, half and three quarters of them, and near the end. Each build must also stay valid for the next:
 * a complete build after the cancelled ones works, and the shared asset cache is not poisoned.
 */
export async function cancelLifecycle(
  engine: NullEngine,
  wasmBinary: ArrayBuffer,
  out: LifecycleResult,
): Promise<void> {
  const baseScenes = engine.scenes.length;
  const maps = ALL_MAPS.filter((m) => m.id === DEFAULT_MAP_ID || m.city || m.tunnels?.length);
  for (const map of maps.slice(0, 3)) {
    const problems: string[] = [];
    const stops: string[] = [];
    // slices are time based (a warm run needs fewer polls than a cold one): the first build warms the caches, the
    // second one sets the count, and the last cancellation point sits well inside it
    let polls = 0;
    let full!: RaceSession;
    for (let round = 0; round < 2; round++) {
      polls = 0;
      if (round > 0) full.dispose();
      full = await RaceSession.create({
        engine,
        map,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        yieldMs: 1,
        wasmBinary,
        cancelled: () => {
          polls++;
          return false;
        },
      });
    }
    const plugin = full.scene.getPhysicsEngine()?.getPhysicsPlugin() as unknown as HavokPluginInternals | undefined;
    full.dispose();
    for (const at of [
      1,
      Math.ceil(polls / 4),
      Math.ceil(polls / 2),
      Math.ceil((polls * 3) / 4),
      Math.ceil(polls * 0.8),
    ]) {
      let n = 0;
      let rejected: string;
      try {
        const s = await RaceSession.create({
          engine,
          map,
          graphics: HEADLESS_GRAPHICS,
          headless: true,
          yieldMs: 1,
          wasmBinary,
          cancelled: () => ++n >= at,
        });
        s.dispose();
        rejected = "completed";
      } catch (e) {
        rejected = e instanceof SliceCancelled ? "cancelled" : `error ${String(e)}`;
      }
      stops.push(`${at}:${rejected}`);
      if (rejected !== "cancelled") problems.push(`poll ${at}/${polls} ended as ${rejected}`);
      if (engine.scenes.length !== baseScenes)
        problems.push(`poll ${at}: ${engine.scenes.length - baseScenes} scene(s) left`);
      if ((plugin?._bodies.size ?? 0) !== 0 || (plugin?._shapes.size ?? 0) !== 0)
        problems.push(`poll ${at}: ${plugin?._bodies.size} bodies, ${plugin?._shapes.size} shapes left`);
    }
    // cancelled before it began: nothing is built at all
    try {
      await RaceSession.create({
        engine,
        map,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        wasmBinary,
        cancelled: () => true,
      });
      problems.push("a load cancelled up front still built a session");
    } catch (e) {
      if (!(e instanceof SliceCancelled)) problems.push(`up front: ${String(e)}`);
    }
    if (engine.scenes.length !== baseScenes) problems.push("up front: a scene was left");
    // a build after the cancelled ones is complete
    // (its owner's token moves on later, at an in-place restart: that must not read as a cancelled load any more, or a live
    // graphics change after a restart would silently stop rebuilding the scenery)
    let stale = false;
    const again = await RaceSession.create({
      engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      cancelled: () => stale,
    });
    stale = true;
    if ((again as unknown as { isCancelled(): boolean }).isCancelled())
      problems.push("a finished load still reads its cancel hook");
    again.debug.advance(0.25);
    again.dispose();
    if (engine.scenes.length !== baseScenes) problems.push("the build after the cancelled ones left a scene");
    if (polls < 5) problems.push(`only ${polls} cancellation polls in a build`);
    const ok = problems.length === 0;
    if (!ok) out.ok = false;
    out.lines.push(
      `${ok ? "PASS" : "FAIL"}  lifecycle cancelled load ${map.id} (${polls} polls; ${stops.join(" ")})${ok ? "" : `: ${problems.slice(0, 5).join(" | ")}`}`,
    );
  }
}

export async function checkLifecycle(engine: NullEngine, wasmBinary: ArrayBuffer): Promise<LifecycleResult> {
  const out: LifecycleResult = { ok: true, lines: [] };
  await trackLifecycle(engine, wasmBinary, out);
  await sessionLifecycle(engine, wasmBinary, out);
  await barrierLifecycle(engine, wasmBinary, out);
  await cancelLifecycle(engine, wasmBinary, out);
  await viewSwapLifecycle(engine, wasmBinary, out);
  await spectatorReplicaLifecycle(engine, wasmBinary, out);
  await predictedReplicaLifecycle(engine, wasmBinary, out);
  await predictedReplicaLifecycle(engine, wasmBinary, out, true);
  await arenaReplicaLifecycle(engine, wasmBinary, out);
  return out;
}
