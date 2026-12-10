// Replica probe: an authoritative headless RaceSession (2 external racers) produces NetSnapshots exactly like the
// server would; a headless replica RaceSession with a fake ReplicaSource follows it. Checks the position error of the
// replica cars against the authoritative state INTERP_DELAY_TICKS earlier, lap/position/clock agreement, and that a
// missile appears/disappears and its explosion event is processed.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { autopilotInput } from "../../src/race/Autopilot";
import { RaceSession } from "../../src/race/RaceSession";
import { INTERP_DELAY_TICKS } from "../../src/net/replica";
import type { ReplicaSource } from "../../src/net/replica";
import { SNAPSHOT_EVERY } from "../../src/net/protocol";
import { addItem } from "../../src/weapons/loadout";
import { DEFAULT_CAR_CLASS } from "../../src/vehicle/CarClass";
import type { NetRacer, NetSnapshot } from "../../src/net/protocol";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const engine = new NullEngine();
  const map = getMap("test-oval")!;
  const specs = [
    { name: "A", control: "external" as const, carClass: DEFAULT_CAR_CLASS },
    { name: "B", control: "external" as const, carClass: DEFAULT_CAR_CLASS },
  ];
  const auth = await RaceSession.create({ engine, map, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, racers: specs, dummies: false, laps: 2 });
  const racers: NetRacer[] = specs.map((s, i) => ({ index: i, playerId: i, name: s.name, color: [0.2 + 0.2 * i, 0.1, 0.5], carClass: s.carClass }));
  const snaps: NetSnapshot[] = [];
  let serverTick = 0;
  const source: ReplicaSource = { racers, myIndex: 0, mapId: map.id, laps: 2, serverTick: () => serverTick, snapshots: () => snaps, interpDelayTicks: () => INTERP_DELAY_TICKS };
  const replica = await RaceSession.create({ engine, map, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, replica: source });

  // spy particles so the explosion / pickup / trail paths run headless
  let explosions = 0;
  let bursts = 0;
  let trails = 0;
  (replica as unknown as { particles: unknown }).particles = {
    explosion: () => explosions++,
    pickupBurst: () => bursts++,
    missileTrail: () => (trails++, { stop() {} }),
    update() {},
  };

  auth.restartRace({ countdown: true });
  const missileMeshes = () => replica.scene.meshes.filter((m) => m.name === "missileTube" && !m.isDisposed() && m.isEnabled()).length;
  const history: [number, number, number][][] = [];
  const lastSerial = [0, 0];
  let snapIndex = 0;
  let maxPosErr = 0;
  let wheelMismatch = 0;
  let wheelSamples = 0;
  let fired = -1;
  let missileSeen = 0;
  let missileGoneAfter = false;
  let authExplosions = 0;
  const TOTAL = 3600; // 60 s
  const dt = 1 / 60;

  for (let k = 0; k < TOTAL; k++) {
    const tick = auth.currentTick;
    // A is slow, B is fast and fires a missile at A once close and ahead of it
    auth.pushInput(0, tick, autopilotInput(auth.racers[0]!, auth.track, 90));
    const inB = { ...autopilotInput(auth.racers[1]!, auth.track, 190) };
    if (fired < 0 && tick > 400) {
      const a = auth.racers[0]!.position;
      const b = auth.racers[1]!;
      const d = Math.hypot(a.x - b.position.x, a.z - b.position.z);
      const ahead = ((a.x - b.position.x) * b.forward.x + (a.z - b.position.z) * b.forward.z) / (d || 1);
      if (d < 40 && ahead > 0.9) {
        addItem(b.loadout, "missile");
        inB.useItem = true;
        fired = tick;
      }
    }
    auth.pushInput(1, tick, inB);
    auth.stepTick();
    const t = auth.currentTick;
    history[t] = auth.racers.map((c) => [c.position.x, c.position.y, c.position.z] as [number, number, number]);
    serverTick = t;
    if (t % SNAPSHOT_EVERY === 0) {
      const w = auth.captureNet();
      authExplosions += w.events.length;
      const full = snapIndex === 0 || snapIndex % 30 === 0;
      const race = w.raceStates.map((s, i) => {
        const send = full || s.serial !== lastSerial[i];
        lastSerial[i] = s.serial;
        return send ? s : null;
      });
      snaps.push({
        type: "snapshot",
        tick: w.tick,
        ack: { lastInputTick: t, late: 0 },
        clock: w.clock,
        cars: w.cars,
        racers: w.racers,
        race,
        pickups: w.pickups,
        repairs: w.repairs,
        projectiles: w.projectiles,
        hazards: w.hazards,
        holes: w.holes,
        events: w.events,
      });
      snapIndex++;
      if (snaps.length > 60) snaps.shift();
    }
    replica.updateReplica(dt);
    const m = missileMeshes();
    if (m > 0) missileSeen++;
    if (fired >= 0 && missileSeen > 0 && m === 0) missileGoneAfter = true;
    if (t > 30) {
      const ref = history[t - INTERP_DELAY_TICKS]!;
      for (let i = 0; i < 2; i++) {
        const c = replica.racers[i]!;
        const r = ref[i]!;
        maxPosErr = Math.max(maxPosErr, Math.hypot(c.position.x - r[0], c.position.y - r[1], c.position.z - r[2]));
        const ac = auth.racers[i]!;
        wheelSamples++;
        if (c.wheelsGrounded === 0 && ac.wheelsGrounded > 0) wheelMismatch++;
      }
    }
  }

  // final state: stop the world at an even tick (a snapshot exists for it) and let the replica catch up
  serverTick = auth.currentTick + INTERP_DELAY_TICKS;
  replica.updateReplica(dt);
  const as = auth.debug.snapshot();
  const rs = replica.debug.snapshot();
  let lapOk = true;
  const rows: string[] = [];
  let finalErr = 0;
  for (let i = 0; i < 2; i++) {
    const a = as.racers[i]!;
    const r = rs.racers[i]!;
    const same = a.lap === r.lap && a.position === r.position && a.nextCheckpoint === r.nextCheckpoint && a.finished === r.finished;
    lapOk &&= same;
    const p = auth.racers[i]!.position;
    const q = replica.racers[i]!.position;
    finalErr = Math.max(finalErr, Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z));
    rows.push(`racer ${i}: auth lap ${a.lap} pos ${a.position} next ${a.nextCheckpoint} | replica lap ${r.lap} pos ${r.position} next ${r.nextCheckpoint}`);
  }
  const clockOk = as.phase === rs.phase && Math.abs(as.raceTime - rs.raceTime) < 0.02;
  const grounded = replica.racers.map((c) => c.wheelsGrounded);
  console.log(rows.join("\n"));
  console.log(`clock: auth ${as.phase} ${as.raceTime.toFixed(3)} s | replica ${rs.phase} ${rs.raceTime.toFixed(3)} s`);
  console.log(`max position error vs authoritative ${INTERP_DELAY_TICKS} ticks earlier: ${(maxPosErr * 1000).toFixed(1)} mm`);
  console.log(`final-state position error: ${(finalErr * 1000).toFixed(1)} mm; replica wheels grounded: ${grounded.join(",")}; wheel-ray misses: ${wheelMismatch}/${wheelSamples}`);
  console.log(`missile: fired at tick ${fired}, visible ${missileSeen} frames, gone afterwards ${missileGoneAfter}, explosion events (auth) ${authExplosions}, processed by replica ${explosions}, trails ${trails}`);
  console.log(`pickup bursts ${bursts}`);

  const fails: string[] = [];
  if (maxPosErr > 0.1) fails.push(`position error ${maxPosErr} m > 0.1 m`);
  if (finalErr > 0.01) fails.push(`final position error ${finalErr} m`);
  if (!lapOk) fails.push("lap/position/checkpoint mismatch");
  if (!clockOk) fails.push("clock mismatch");
  if (fired < 0 || missileSeen === 0 || !missileGoneAfter) fails.push("missile did not appear and disappear");
  if (authExplosions === 0 || explosions !== authExplosions) fails.push(`explosion events ${explosions}/${authExplosions}`);
  if (grounded.some((g) => g < 3)) fails.push("replica wheel probe not grounded");

  (replica as unknown as { particles: unknown }).particles = null;
  auth.dispose();
  replica.dispose();
  if (fails.length) {
    console.log("FAIL: " + fails.join("; "));
    process.exitCode = 1;
  } else console.log("replica probe: PASS");
}
