// Lifecycle check: an online replica on an arena map (battle arena review fix). The replica has no arena match
// (the rules run on the authoritative side), but `noCourse` follows the map: the track has no gates, so a replica that ran a
// normal course over the empty gate list would crash at its gate lookups. An authoritative arena session feeds a spectator
// replica for a few seconds; no exception, no WRONG WAY, no laps, nothing leaked.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { getMap } from "../maps";
import type { NetRacer, NetSnapshot } from "../net/protocol";
import { RaceSession } from "../race/RaceSession";
import type { RacerSpec } from "../types";
import type { LifecycleResult } from "./lifecycle";

export async function arenaReplicaLifecycle(
  engine: NullEngine,
  wasmBinary: ArrayBuffer,
  out: LifecycleResult,
): Promise<void> {
  const map = getMap("arena-test")!;
  const baseScenes = engine.scenes.length;
  const problems: string[] = [];
  const specs: RacerSpec[] = [
    { name: "A", control: "external", carClass: "striker", color: [0.6, 0.1, 0.1] },
    { name: "B", control: "ai", carClass: "wasp", color: [0.1, 0.6, 0.1], ai: { difficulty: "hard" } },
    { name: "C", control: "ai", carClass: "lance", color: [0.1, 0.1, 0.6], ai: { difficulty: "medium" } },
  ];
  const server = await RaceSession.create({
    engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    gameMode: "lastStanding",
    racers: specs,
  });
  const snaps: NetSnapshot[] = [];
  const step = (ticks: number): void => {
    for (let k = 0; k < ticks; k++) {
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
  step(300); // past the countdown: the race runs
  const racers: NetRacer[] = specs.map((s, i) => ({
    index: i,
    playerId: i + 1,
    name: s.name,
    color: s.color!,
    carClass: s.carClass!,
    ...(s.control === "ai" ? { bot: s.ai!.difficulty } : {}),
  }));
  let replica: RaceSession | null = null;
  let frames = 0;
  try {
    replica = await RaceSession.create({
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
    const dt = 1 / 60;
    for (let i = 0; i < 240; i++) {
      step(2);
      replica.updateReplica(dt * 2);
      replica.updateSpectate(dt * 2);
      frames++;
    }
    const sn = replica.debug.snapshot();
    if (replica.track.checkpoints.length !== 0) problems.push("the arena track has gates");
    if (sn.wrongWay || sn.missedCheckpoint) problems.push("WRONG WAY / missed gate on a replica without a course");
    if (sn.racers.some((r) => r.lap !== 0 || r.finished))
      problems.push("a lap or a finish on a replica without a course");
    if (sn.phase !== "racing") problems.push(`replica clock ${sn.phase}`);
  } catch (e) {
    problems.push(`threw: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    replica?.dispose();
    server.dispose();
  }
  if (engine.scenes.length !== baseScenes) problems.push("a scene leaked");
  const ok = problems.length === 0;
  if (!ok) out.ok = false;
  out.lines.push(
    `${ok ? "PASS" : "FAIL"}  lifecycle arena replica arena-test (${frames} frames)${ok ? "" : `: ${problems.slice(0, 6).join(" | ")}`}`,
  );
}
