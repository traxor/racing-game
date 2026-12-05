/// <reference types="node" />
// Network acceptance scenarios (npm run netsim): the real GameServer + WebSocket listener in-process, protocol clients
// on Node's global WebSocket behind a latency wrapper, bot drivers using the autopilot. Real time (the server runs
// at 60 Hz), so a full run takes a few minutes. Node only.
import "../babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { getMap } from "../maps";
import { MAX_PLAYERS, PROTOCOL_VERSION } from "../net/protocol";
import type { NetRacer, ServerMessage } from "../net/protocol";
import { BotClient } from "../net/testing/BotClient";
import type { Raw } from "../net/testing/BotClient";
import { CLEAN_LINK, LAN_LINK } from "../net/testing/LatentSocket";
import type { LinkOpts } from "../net/testing/LatentSocket";
import { sleep, until } from "../net/testing/util";
import { RaceSession } from "../race/RaceSession";
import { runOnlineScenario } from "../sandbox/OnlineTarget";
import { scenarioLibrary } from "../sandbox/library";
import { startServer } from "../server/main";
import type { RunningServer } from "../server/main";
import type { ServerRace } from "../server/ServerRace";
import type { RacerSpec } from "../types";
import { CAR_CLASSES, isCarClassId, resolveCarSpec } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { stateDivergence } from "../vehicle/CarState";
import type { CarState } from "../vehicle/CarState";

export interface NetEnv {
  wasmBinary: ArrayBuffer;
  verbose: boolean;
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export interface NetScenarioResult {
  name: string;
  ok: boolean;
  seconds: number;
  checks: Check[];
  error?: string;
}

class Checks {
  list: Check[] = [];
  check(name: string, ok: boolean, detail: string): void {
    this.list.push({ name, ok, detail });
  }
  /** value in [min, max] */
  range(name: string, value: number, min: number, max: number, unit = ""): void {
    this.check(
      name,
      Number.isFinite(value) && value >= min && value <= max,
      `${fmt(value)}${unit} (want ${fmt(min)}..${fmt(max)})`,
    );
  }
}

function fmt(x: number): string {
  if (!Number.isFinite(x)) return String(x);
  if (Math.abs(x) >= 1e6) return x.toExponential(1);
  if (x !== 0 && Math.abs(x) < 0.01) return x.toExponential(2);
  return String(Math.round(x * 1000) / 1000);
}

// ------------------------------------------------------------------ rig

interface Rig {
  server: RunningServer;
  url: string;
  clients: BotClient[];
  ended: ServerRace[];
  /** Server tick numbers in order of execution, with wall time. */
  ticks: { tick: number; at: number }[];
  connect(
    name: string,
    link?: LinkOpts,
    opts?: {
      version?: number;
      hello?: boolean;
      carClass?: CarClassId;
      color?: [number, number, number];
    },
  ): Promise<BotClient>;
}

async function withRig(
  env: NetEnv,
  opts: { recordInputs?: boolean; debug?: boolean; trust?: (addr: string | undefined) => boolean },
  fn: (rig: Rig) => Promise<void>,
): Promise<void> {
  const ended: ServerRace[] = [];
  const ticks: { tick: number; at: number }[] = [];
  const server = await startServer({
    wasmBinary: env.wasmBinary,
    port: 0,
    host: "127.0.0.1",
    log: env.verbose ? (m) => console.log(`    [server] ${m}`) : () => {},
    recordInputs: opts.recordInputs,
    debug: opts.debug,
    trust: opts.trust,
    onRaceEnd: (r) => ended.push(r),
    onTick: (tick, at) => ticks.push({ tick, at }),
  });
  const clients: BotClient[] = [];
  const rig: Rig = {
    server,
    url: `ws://127.0.0.1:${server.port}`,
    clients,
    ended,
    ticks,
    connect: async (name, link, o) => {
      const c = await BotClient.connect(rig.url, name, link, o);
      clients.push(c);
      return c;
    },
  };
  try {
    await fn(rig);
  } finally {
    for (const c of clients) c.dispose();
    await server.close();
  }
}

async function racersReady(clients: BotClient[]): Promise<void> {
  await until(() => clients.every((c) => c.raceStart), 15000, "raceStart");
}

/** Host sets the lap count (and map), then starts; everybody gets raceStart. */
async function startRace(host: BotClient, all: BotClient[], mapId: string, laps: number): Promise<void> {
  host.send({ type: "lobby", mapId, laps });
  await until(() => all.every((c) => c.lobby?.laps === laps && c.lobby.mapId === mapId), 5000, "lobby settings");
  host.send({ type: "start" });
  await racersReady(all);
}

/** Replays the recorded applied inputs on a fresh headless session; returns the final racer states. */
async function replayRace(env: NetEnv, engine: NullEngine, race: ServerRace): Promise<CarState[]> {
  const specs: RacerSpec[] = race.racers.map((r) => ({
    name: r.name,
    control: "external",
    color: r.color,
    carClass: r.carClass,
  }));
  const session = await RaceSession.create({
    engine,
    map: getMap(race.mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: env.wasmBinary,
    laps: race.laps,
    racers: specs,
    dummies: false,
  });
  try {
    session.restartRace({ countdown: true });
    for (let t = 0; t < race.recorded.length; t++) {
      const inputs = race.recorded[t]!;
      for (let i = 0; i < inputs.length; i++) session.pushInput(i, t, inputs[i]!);
      session.stepTick();
    }
    return session.racers.map((c) => c.getState());
  } finally {
    session.dispose();
  }
}

// ------------------------------------------------------------------ scenarios

function progressLine(clients: BotClient[]): void {
  const parts = clients.map((c) => {
    const s = c.lastSnap;
    const car = s?.cars[c.myIndex];
    const r = s?.racers[c.myIndex];
    return `${c.name}: lap ${fmt(r?.p ?? NaN)} speed ${fmt(car ? Math.hypot(...car.v) : NaN)} lead ${c.lead} late ${s?.ack.late} n ${r?.n} lapNo ${r?.lap} missed ${r?.missed} fin ${r?.finishTime} hp ${car?.hp}`;
  });
  console.log(`    [t=${fmt(clients[0]?.lastSnap?.clock.raceTime ?? NaN)}] ${parts.join(" | ")}`);
}

type ScenarioFn = (env: NetEnv, c: Checks) => Promise<void>;

const authoritativeReplay: ScenarioFn = async (env, c) => {
  await withRig(env, { recordInputs: true }, async (rig) => {
    const a = await rig.connect("Alice", LAN_LINK);
    const b = await rig.connect("Bob", LAN_LINK);
    await startRace(a, [a, b], "test-oval", 3);
    void a.driveWithAutopilot(env);
    void b.driveWithAutopilot(env);
    await until(() => (a.lastSnap?.clock.raceTime ?? 0) >= 20, 60000, "20 s of race time");
    const progress = [a, b].map((x) => x.lastSnap!.racers[x.myIndex]!.p);
    rig.server.game.abortRace();
    await until(() => rig.ended.length === 1, 5000, "race end");
    const race = rig.ended[0]!;
    const engine = new NullEngine();
    try {
      const replayed = await replayRace(env, engine, race);
      let worstPos = 0;
      let worstVel = 0;
      race.finalStates.forEach((s, i) => {
        const d = stateDivergence(s, replayed[i]!);
        worstPos = Math.max(worstPos, d.pos);
        worstVel = Math.max(worstVel, d.vel);
      });
      c.check(
        "race recorded",
        race.recorded.length === race.ticksRun && race.ticksRun > 1000,
        `${race.recorded.length} ticks recorded`,
      );
      c.range("bots made progress (laps)", Math.min(...progress), 0.1, 10);
      c.range("replay position divergence", worstPos, 0, 1e-3, " m");
      c.range("replay velocity divergence", worstVel, 0, 1e-2, " m/s");
    } finally {
      engine.dispose();
    }
  });
};

const lossyLink: ScenarioFn = async (env, c) => {
  const link: LinkOpts = { oneWayMs: 75, jitterMs: 30, stallProb: 0.004, stallMs: 200 };
  await withRig(env, {}, async (rig) => {
    const a = await rig.connect("Alice", link, undefined);
    const b = await rig.connect("Bob", { ...link }, undefined);
    await startRace(a, [a, b], "test-oval", 1);
    // the bots steer from a stale pose (no client-side prediction here), so they drive slower than the autopilot default
    void a.driveWithAutopilot(env, 60);
    void b.driveWithAutopilot(env, 60);
    const progressTimer = env.verbose ? setInterval(() => progressLine([a, b]), 5000) : null;
    try {
      await until(() => !!a.result && !!b.result, 120000, "both results");
    } finally {
      if (progressTimer) clearInterval(progressTimer);
    }
    await until(() => rig.ended.length === 1, 5000, "race end");
    const race = rig.ended[0]!;

    // server loop: no gaps, no duplicates
    let gaps = 0;
    let maxInterval = 0;
    for (let i = 1; i < rig.ticks.length; i++) {
      if (rig.ticks[i]!.tick !== rig.ticks[i - 1]!.tick + 1) gaps++;
      maxInterval = Math.max(maxInterval, rig.ticks[i]!.at - rig.ticks[i - 1]!.at);
    }
    c.check(
      "server ticks have no gaps",
      gaps === 0,
      `${rig.ticks.length} ticks, ${gaps} gaps, longest interval ${fmt(maxInterval)} ms, ${race.scheduleShifts} schedule shifts`,
    );
    c.check(
      "loop never fell behind",
      race.scheduleShifts === 0 && race.maxBurst <= 3,
      `max burst ${race.maxBurst} ticks`,
    );

    for (const cl of [a, b]) {
      // rate over the whole race: first to last snapshot arrival
      const span = (cl.snapTimes[cl.snapTimes.length - 1]! - cl.snapTimes[0]!) / 1000;
      const rate = (cl.snapCount - 1) / span;
      c.range(`${cl.name} snapshots/s`, rate, 28, 31);
      c.check(`${cl.name} snapshot ticks strictly increasing`, cl.snapOrderOk, `${cl.snapCount} snapshots`);
      const dmOk = !!cl.lastSnap && cl.lastSnap.cars.length > 0 && cl.lastSnap.cars.every((k) => k.dm.length === 7);
      c.check(
        `${cl.name} snapshots carry dm (7 part entries per car, protocol v${PROTOCOL_VERSION})`,
        dmOk,
        `${cl.lastSnap?.cars.length ?? 0} cars`,
      );
      const st = race.statsFor(cl.playerId)!;
      const ratio = st.late / Math.max(1, cl.sentTicks);
      c.range(`${cl.name} late inputs / sent`, ratio, 0, 0.1);
      c.range(`${cl.name} newest input tick / server ticks run`, st.lastInputTick / race.ticksRun, 0.9, 1.1);
      c.check(
        `${cl.name} stalls injected`,
        true,
        `up ${cl.sock.up.stalls}, down ${cl.sock.down.stalls}; late ${st.late} of ${cl.sentTicks} sent ticks, lead ended at ${cl.lead}`,
      );
      const standing = cl.result?.standings.find((s) => s.isPlayer);
      c.check(
        `${cl.name} completed the lap`,
        !!standing?.finished && cl.result?.lapTimes.length === 1,
        `lap ${fmt(cl.result?.lapTimes[0] ?? NaN)} s, position ${cl.result?.position}`,
      );
    }
  });
};

const cheatAttempts: ScenarioFn = async (env, c) => {
  await withRig(env, {}, async (rig) => {
    const honest = await rig.connect("Honest", LAN_LINK);
    const cheat = await rig.connect("Cheater", LAN_LINK);

    // lobby abuse: not the host
    cheat.send({ type: "start" });
    cheat.send({ type: "lobby", mapId: "pinewood-ridge", laps: 5 });
    cheat.send({ type: "snapshot", tick: 1, cars: [] });
    cheat.send({ type: "pos", p: [0, 0, 100] });
    await until(() => cheat.errors.filter((e) => e === "notHost").length >= 2, 3000, "notHost errors");
    c.check(
      "non-host start/lobby refused",
      honest.lobby?.mapId === "test-oval" && !honest.raceStart,
      `errors: ${cheat.errors.join(",")}`,
    );

    await startRace(honest, [honest, cheat], "test-oval", 3);
    honest.startDriving(() => ({ steer: 0, throttle: 1, brake: 0, drift: 0, useItem: 0, reset: 0 }));
    // legal-looking but out of range: steer 50 / throttle 50 / brake -5 must be clamped to full lock + full throttle
    cheat.startDriving(() => ({ steer: 50, throttle: 50, brake: -5, drift: 1, useItem: 1, reset: 0 }));

    // garbage, one message every 400 ms
    const nanText = '{"type":"input","inputs":[{"tick":100,"steer":NaN,"throttle":1,"brake":0}]}';
    const garbage: (() => void)[] = [
      () => cheat.send({ type: "snapshot", tick: 999, cars: [{ p: [0, 0, 0] }] }),
      () => cheat.send({ type: "pos", p: [1000, 0, 1000], v: [500, 0, 0] }),
      () => cheat.sendRaw(nanText),
      () => cheat.send({ type: "input", inputs: [{ tick: 1e9, steer: 0, throttle: 1, brake: 0 }] }), // far future
      () => cheat.send({ type: "input", inputs: [{ tick: 0, steer: 0, throttle: 1, brake: 0 }] }), // far past
      () => cheat.send({ type: "input", inputs: [{ tick: 5, steer: "x", throttle: null, brake: 0 }] }),
      () => cheat.sendRaw(new Uint8Array([1, 2, 3, 4])), // binary frame
      () => cheat.send({ type: "teleport" }),
    ];
    let g = 0;
    const garbageTimer = setInterval(() => garbage[g++ % garbage.length]!(), 400);

    const maxSpeed = [0, 0];
    const maxDist = [0, 0];
    const start: ([number, number, number] | null)[] = [null, null];
    const sample = (m: ServerMessage): void => {
      if (m.type !== "snapshot" || m.clock.phase !== "racing" || m.clock.raceTime > 10) return;
      [honest, cheat].forEach((cl, k) => {
        const car = m.cars[cl.myIndex]!;
        maxSpeed[k] = Math.max(maxSpeed[k]!, Math.hypot(...car.v));
        start[k] ??= car.p;
        const s = start[k]!;
        maxDist[k] = Math.max(maxDist[k]!, Math.hypot(car.p[0] - s[0], car.p[1] - s[1], car.p[2] - s[2]));
      });
    };
    honest.onServer = sample;
    await until(() => (honest.lastSnap?.clock.raceTime ?? 0) >= 10.5, 60000, "10 s of racing");
    const race = rig.server.game.currentRace!;
    const stBefore = { ...race.statsFor(cheat.playerId)! };
    c.check(
      "garbage alone did not get the cheater kicked",
      cheat.closeCode === null && !cheat.errors.includes("kicked"),
      `errors so far: ${cheat.errors.join(",")}`,
    );
    c.check(
      "cheater is not ahead: speed",
      maxSpeed[1]! <= maxSpeed[0]! + 0.5,
      `cheater max ${fmt(maxSpeed[1]!)} m/s, honest full-throttle ${fmt(maxSpeed[0]!)} m/s`,
    );
    c.check(
      "cheater is not ahead: distance",
      maxDist[1]! <= maxDist[0]! + 1,
      `cheater ${fmt(maxDist[1]!)} m from start, honest ${fmt(maxDist[0]!)} m`,
    );
    c.check("honest car really drove", maxSpeed[0]! > 15, `${fmt(maxSpeed[0]!)} m/s`);
    c.check(
      "out-of-window ticks dropped",
      stBefore.outOfWindow >= 2,
      `${stBefore.outOfWindow} entries rejected, lastInputTick ${stBefore.lastInputTick} vs server tick ~${race.session.currentTick}`,
    );
    c.check(
      "ack never runs ahead of the server",
      stBefore.lastInputTick <= race.session.currentTick + 30,
      `${stBefore.lastInputTick}`,
    );
    clearInterval(garbageTimer);

    // 1000 inputs/s flood (125 messages x 8 entries)
    const floodTimer = setInterval(() => {
      const est = cheat.estTick() ?? 0;
      const base = Math.floor(est) + 10;
      cheat.send({
        type: "input",
        inputs: Array.from({ length: 8 }, (_, k) => ({
          tick: base + k,
          steer: 0,
          throttle: 1,
          brake: 0,
          drift: 0,
          useItem: 0,
          reset: 0,
        })),
      } as Raw);
    }, 8);
    try {
      await until(() => cheat.closeCode !== null, 5000, "flooding client to be kicked");
    } finally {
      clearInterval(floodTimer);
    }
    const stAfter = race.statsFor(cheat.playerId)!;
    c.check("input flood rate limited", stAfter.rateLimited > 0, `${stAfter.rateLimited} entries dropped`);
    c.check(
      "abusive client kicked",
      cheat.errors.includes("kicked") && cheat.closeCode === 1008,
      `close ${cheat.closeCode}, errors ${cheat.errors.join(",")}`,
    );
    c.check(
      "honest client unaffected",
      honest.closeCode === null && !honest.errors.includes("kicked"),
      `snapshots ${honest.snapCount}`,
    );

    // oversized message (late joiner, not racing)
    const big = await rig.connect("Big", LAN_LINK);
    big.sendRaw(JSON.stringify({ type: "ping", t: 1, pad: "x".repeat(5000) }));
    await until(() => big.closeCode !== null, 3000, "oversize close");
    c.check("oversized message closes with 1009", big.closeCode === 1009, `close ${big.closeCode}`);

    // binary frame flood
    const bin = await rig.connect("Binary", LAN_LINK);
    for (let i = 0; i < 70; i++) bin.sendRaw(new Uint8Array([0xde, 0xad]));
    await until(() => bin.closeCode !== null, 3000, "binary flood kick");
    c.check(
      "binary frame flood kicked",
      bin.errors.includes("kicked"),
      `close ${bin.closeCode}, errors ${bin.errors.join(",")}`,
    );
    c.check("server counted kicks", rig.server.game.kickedCount >= 2, `${rig.server.game.kickedCount}`);
    rig.server.game.abortRace();
  });
};

const disconnect: ScenarioFn = async (env, c) => {
  await withRig(env, {}, async (rig) => {
    const a = await rig.connect("Alice", LAN_LINK);
    const b = await rig.connect("Bob", LAN_LINK);
    await startRace(a, [a, b], "test-oval", 1);
    void a.driveWithAutopilot(env);
    void b.driveWithAutopilot(env);
    await until(() => (a.lastSnap?.clock.raceTime ?? 0) >= 8, 30000, "8 s of racing");
    b.leave();
    await until(() => (a.lastSnap?.racers[1 - a.myIndex]?.retired ?? false) || false, 5000, "retired flag");
    c.check("snapshot flags the leaver as retired", a.lastSnap!.racers[b.myIndex]!.retired, `racer ${b.myIndex}`);
    await until(() => !!a.result, 120000, "Alice result");
    const res = a.result!;
    const bob = res.standings.find((s) => s.name === "Bob");
    const alice = res.standings.find((s) => s.name === "Alice");
    c.check(
      "remaining player finished",
      !!alice?.finished && alice.isPlayer,
      `position ${res.position}, ${fmt(res.totalTime)} s`,
    );
    c.check(
      "leaver is DNF",
      !!bob && !bob.finished && bob.gap === "DNF",
      `Bob: finished ${bob?.finished}, gap ${bob?.gap}, laps ${bob?.lapsCompleted}`,
    );
    await until(() => rig.ended.length === 1, 10000, "race end");
    c.check(
      "race ended normally",
      !rig.ended[0]!.aborted && rig.server.game.phase === "lobby",
      `phase ${rig.server.game.phase}`,
    );
    await until(() => a.lobby?.phase === "lobby" && a.lobby.players.length === 1, 3000, "lobby after race");
    c.check(
      "lobby shows one player",
      a.lobby!.players.length === 1,
      `${a.lobby!.players.map((p) => p.name).join(",")}`,
    );
  });
};

const lobbyFlow: ScenarioFn = async (env, c) => {
  await withRig(env, {}, async (rig) => {
    const a = await rig.connect("Alice", LAN_LINK);
    const b = await rig.connect("Bob", LAN_LINK);
    await until(() => a.lobby?.players.length === 2 && b.lobby?.players.length === 2, 3000, "two players");
    c.check(
      "first player is host",
      a.lobby!.hostId === a.playerId && b.lobby!.hostId === a.playerId,
      `host ${a.lobby!.hostId}`,
    );
    c.check("player ids unique", a.playerId !== b.playerId && a.playerId > 0, `${a.playerId}, ${b.playerId}`);

    // name sanitising
    const weird = await rig.connect("  \u0007Wayyyyy Too Long Name Here  ", LAN_LINK);
    await until(() => !!weird.lobby, 3000, "weird lobby");
    const wn = weird.lobby!.players.find((p) => p.id === weird.playerId)!.name;
    c.check(
      "name sanitised and truncated",
      wn.length <= 16 && wn.length > 0 && ![...wn].some((ch) => ch.charCodeAt(0) < 32),
      JSON.stringify(wn),
    );
    weird.leave();
    await until(() => a.lobby?.players.length === 2, 3000, "weird left");

    b.send({ type: "start" });
    await until(() => b.errors.includes("notHost"), 3000, "notHost");
    c.check("non-host start refused", !a.raceStart && !b.raceStart, "notHost error");
    b.send({ type: "lobby", mapId: "nowhere", laps: 2 });
    a.send({ type: "lobby", mapId: "nowhere", laps: 2 });
    a.send({ type: "lobby", mapId: "pinewood-ridge", laps: 9 });
    a.send({ type: "lobby", mapId: "pinewood-ridge", laps: 2 });
    await until(() => b.lobby?.mapId === "pinewood-ridge" && b.lobby.laps === 2, 3000, "lobby settings");
    c.check(
      "host changes map and laps, bad settings ignored",
      a.lobby!.laps === 2,
      `${b.lobby!.mapId} x${b.lobby!.laps}`,
    );

    // host leaves -> next player is host
    a.leave();
    await until(() => b.lobby?.players.length === 1, 3000, "Alice left");
    c.check("host change on leave", b.lobby!.hostId === b.playerId, `host ${b.lobby!.hostId}`);

    // version mismatch
    const old = await rig.connect("Old", LAN_LINK, { version: PROTOCOL_VERSION + 1 });
    await until(() => old.closeCode !== null, 3000, "version close");
    c.check(
      "version mismatch rejected",
      old.errors.includes("version") && !old.welcomed,
      `close ${old.closeCode}, errors ${old.errors.join(",")}`,
    );

    // message before hello
    const early = await rig.connect("Early", LAN_LINK, { hello: false });
    early.send({ type: "start" });
    early.send({ type: "input", inputs: [] });
    await sleep(100);
    const afterHello = (): void => early.send({ type: "hello", version: PROTOCOL_VERSION, name: "Early" });
    afterHello();
    await until(() => early.welcomed, 3000, "early welcome");
    c.check(
      "messages before hello ignored, hello still works",
      !early.raceStart && b.lobby!.phase === "lobby",
      "welcomed after ignored messages",
    );

    // late joiner waits for the next race
    const d = await rig.connect("Dora", LAN_LINK);
    await until(() => b.lobby?.players.length === 3, 3000, "three players");
    early.leave();
    d.leave();
    await until(() => b.lobby?.players.length === 1, 3000, "back to one");
    await startRace(b, [b], "test-oval", 1);
    const late = await rig.connect("Late", LAN_LINK);
    await until(() => late.lobby?.phase === "race", 3000, "late lobby");
    const me = late.lobby!.players.find((p) => p.id === late.playerId)!;
    const racer = late.lobby!.players.find((p) => p.id === b.playerId)!;
    c.check(
      "late joiner waits (inRace false)",
      !me.inRace && racer.inRace && late.lobby!.phase === "race" && !late.raceStart,
      `late inRace ${me.inRace}`,
    );
    late.send({ type: "start" });
    await until(() => late.errors.length > 0, 3000, "late start error");
    rig.server.game.abortRace();
    await until(() => late.lobby?.phase === "lobby", 5000, "lobby after race");
    const me2 = late.lobby!.players.find((p) => p.id === late.playerId)!;
    c.check(
      "after the race everybody is in the next one",
      me2.inRace && !rig.server.game.currentRace,
      `phase ${late.lobby!.phase}`,
    );
    b.send({ type: "start" });
    await until(() => !!late.raceStart && !!b.raceStart, 15000, "second race start");
    c.check(
      "late joiner raced in the next race",
      late.raceStart!.racers.length === 2,
      `${late.raceStart!.racers.map((r) => r.name).join(",")}`,
    );
    rig.server.game.abortRace();
    await until(() => late.lobby?.phase === "lobby" && !rig.server.game.currentRace, 5000, "lobby again");

    // room limit
    const fillers: BotClient[] = [];
    while ((b.lobby?.players.length ?? 0) < MAX_PLAYERS) {
      const n = b.lobby!.players.length;
      fillers.push(await rig.connect(`F${n}`, CLEAN_LINK));
      await until(() => b.lobby!.players.length === n + 1, 3000, "filler");
    }
    const extra = await rig.connect("Extra", CLEAN_LINK, { version: PROTOCOL_VERSION });
    await until(() => extra.closeCode !== null || extra.welcomed, 3000, "full response");
    c.check(
      "room full rejected",
      extra.errors.includes("full") && !extra.welcomed,
      `players ${b.lobby!.players.length}/${MAX_PLAYERS}`,
    );
  });
};

/** Car classes online: lobby choice (hello and `car` message), validation, the race builds each car from its class
 *  (server and a client replica), no changes during a race, forged values are violations, mid-race joiners keep their
 *  choice for the next race. */
const mixedClasses: ScenarioFn = async (env, c) => {
  await withRig(env, {}, async (rig) => {
    const server = rig.server.game;
    const lobbyMsgs = new Map<BotClient, number>();
    const watch = (b: BotClient): void => {
      lobbyMsgs.set(b, 0);
      const prev = b.onServer;
      b.onServer = (m) => {
        prev(m);
        if (m.type === "lobby") lobbyMsgs.set(b, (lobbyMsgs.get(b) ?? 0) + 1);
      };
    };
    const host = await rig.connect("Striker", LAN_LINK);
    const bul = await rig.connect("Bulwark", LAN_LINK, { carClass: "bulwark", color: [1.5, 0, 0.5] });
    const wasp = await rig.connect("Wasp", LAN_LINK, { carClass: "wasp", color: [0.3, 0.4, 0.5] });
    const lance = await rig.connect("Lance", LAN_LINK); // joins with the defaults, then picks in the lobby
    const all = [host, bul, wasp, lance];
    for (const b of all) watch(b);
    await until(() => all.every((b) => b.lobby?.players.length === 4), 3000, "four players");
    const entry = (b: BotClient, who: BotClient) => b.lobby!.players.find((p) => p.id === who.playerId)!;
    c.check(
      "hello without a class gets the default, with a class keeps it",
      entry(host, host).carClass === "striker" &&
        entry(host, bul).carClass === "bulwark" &&
        entry(host, wasp).carClass === "wasp" &&
        entry(host, lance).carClass === "striker",
      all.map((b) => entry(host, b).carClass).join(","),
    );
    c.check(
      "colours: default, clamped to [0.01, 0.9], passed through",
      entry(host, host).color.length === 3 &&
        entry(host, bul).color.join() === "0.9,0.01,0.5" &&
        entry(host, wasp).color.join() === "0.3,0.4,0.5",
      `${entry(host, host).color.join()} | ${entry(host, bul).color.join()} | ${entry(host, wasp).color.join()}`,
    );

    // lobby `car` message: changes, broadcast once; an identical repeat is not broadcast again
    const before = lobbyMsgs.get(host)!;
    lance.send({ type: "car", carClass: "lance", color: [0.8, 0.38, 0.05] });
    await until(() => entry(host, lance).carClass === "lance", 3000, "lance picks");
    lance.send({ type: "car", carClass: "lance", color: [0.8, 0.38, 0.05] });
    await sleep(300);
    c.check(
      "lobby car change broadcast once, a repeat of it is ignored",
      lobbyMsgs.get(host)! - before === 1 && entry(bul, lance).color.join() === "0.8,0.38,0.05",
      `${lobbyMsgs.get(host)! - before} lobby messages`,
    );

    // spam guard: far more than the allowed changes per second -> some are violations, not all broadcast
    const v0 = server.violationCount;
    for (let i = 0; i < 20; i++)
      lance.send({ type: "car", carClass: i % 2 ? "wasp" : "lance", color: [0.1, 0.1, 0.1] });
    await sleep(400);
    c.check(
      "car-change spam is cut off",
      server.violationCount > v0 && lobbyMsgs.get(host)! - before < 12,
      `+${server.violationCount - v0} violations, ${lobbyMsgs.get(host)! - before} lobby messages`,
    );
    await sleep(1100);
    lance.send({ type: "car", carClass: "lance", color: [0.8, 0.38, 0.05] });
    await until(() => entry(host, lance).carClass === "lance", 3000, "lance back");

    // forged values: violations, nothing changes
    const bad = await rig.connect("Forger", LAN_LINK, { hello: false });
    const vb = server.violationCount;
    bad.send({ type: "hello", version: PROTOCOL_VERSION, name: "Forger", carClass: "tank" });
    await sleep(200);
    c.check(
      "hello with an unknown class is rejected as a violation",
      !bad.welcomed && server.violationCount - vb === 1,
      `welcomed ${bad.welcomed}, +${server.violationCount - vb}`,
    );
    const forgeries: Raw[] = [
      { type: "car", carClass: "tank", color: [0.5, 0.5, 0.5] },
      { type: "car", carClass: 3, color: [0.5, 0.5, 0.5] },
      { type: "car", carClass: "wasp", color: [0.5, 0.5] },
      { type: "car", carClass: "wasp", color: ["a", "b", "c"] },
      { type: "car", carClass: "wasp" },
    ];
    const vf = server.violationCount;
    for (const f of forgeries) wasp.send(f);
    await sleep(300);
    c.check(
      "forged car messages are violations and change nothing",
      server.violationCount - vf === forgeries.length && entry(host, wasp).carClass === "wasp",
      `+${server.violationCount - vf} of ${forgeries.length}, class ${entry(host, wasp).carClass}`,
    );

    // the race
    await startRace(host, all, "test-oval", 1);
    const classes = all.map((b) => entry(host, b).carClass);
    const racers = host.raceStart!.racers;
    c.check(
      "raceStart racers carry the lobby classes and colours",
      racers.length === 4 &&
        racers.every((r, i) => r.carClass === classes[i] && r.playerId === all[i]!.playerId) &&
        racers[1]!.color.join() === "0.9,0.01,0.5" &&
        all.every((b) => JSON.stringify(b.raceStart!.racers) === JSON.stringify(racers)),
      racers.map((r) => `${r.name}:${r.carClass}`).join(" "),
    );
    const race = server.currentRace!;
    c.check(
      "server cars are built from each class's spec",
      race.session.racers.every((car, i) => {
        const want = resolveCarSpec(classes[i]!);
        return (
          car.spec.classId === classes[i] &&
          car.spec.length === want.length &&
          car.spec.damage.maxHealth === want.damage.maxHealth
        );
      }) && new Set(race.session.racers.map((car) => car.spec.length)).size === 4,
      race.session.racers
        .map((car) => `${car.spec.classId} ${car.spec.length} m ${car.spec.damage.maxHealth} HP`)
        .join(", "),
    );
    await until(() => all.every((b) => b.lastSnap), 15000, "first snapshots");
    const hps = host.lastSnap!.cars.map((car) => car.hp);
    c.check(
      "snapshot hp starts at each class's pool",
      hps.every((hp, i) => hp === resolveCarSpec(classes[i]!).damage.maxHealth),
      hps.join(","),
    );

    // a client replica built from raceStart has the classes' dimensions
    const replica = await RaceSession.create({
      engine: new NullEngine(),
      map: getMap("test-oval")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: env.wasmBinary,
      replica: {
        racers: racers as readonly NetRacer[],
        myIndex: 0,
        mapId: "test-oval",
        laps: 1,
        serverTick: () => 0,
        snapshots: () => [],
        interpDelayTicks: () => 6,
      },
    });
    try {
      c.check(
        "client replicas have the classes' dimensions",
        replica.racers.length === 4 &&
          replica.racers.every((car, i) => {
            const want = resolveCarSpec(classes[i]!);
            return car.spec.classId === classes[i] && car.spec.length === want.length && car.spec.width === want.width;
          }),
        replica.racers.map((car) => `${car.spec.classId} ${car.spec.width}x${car.spec.length}`).join(", "),
      );
    } finally {
      replica.dispose();
    }

    // during the race: raceRunning, nothing changes, no violation; a late joiner keeps its lobby choice
    const vr = server.violationCount;
    const lobbiesBefore = lobbyMsgs.get(host)!;
    lance.send({ type: "car", carClass: "bulwark", color: [0.5, 0.5, 0.5] });
    await until(() => lance.errors.includes("raceRunning"), 3000, "raceRunning");
    await sleep(200);
    c.check(
      "car change during a race: raceRunning, nothing changes",
      server.violationCount === vr &&
        lobbyMsgs.get(host) === lobbiesBefore &&
        entry(host, lance).carClass === "lance" &&
        server.currentRace!.racers[3]!.carClass === "lance" &&
        lance.closeCode === null,
      `errors ${lance.errors.join(",")}, class ${entry(host, lance).carClass}`,
    );
    const late = await rig.connect("Late", LAN_LINK, { carClass: "wasp", color: [0.6, 0.1, 0.1] });
    await until(() => !!late.lobby && late.lobby.phase === "race", 3000, "late lobby");
    c.check(
      "late joiner is not in the race and its choice is kept",
      entry(late, late).inRace === false &&
        entry(late, late).carClass === "wasp" &&
        server.currentRace!.racers.length === 4,
      `inRace ${entry(late, late).inRace}`,
    );
    server.abortRace();
    await until(() => host.lobby?.phase === "lobby", 5000, "lobby after race");
    c.check(
      "after the race everybody keeps their car, the late joiner included",
      entry(host, late).carClass === "wasp" &&
        entry(host, late).color.join() === "0.6,0.1,0.1" &&
        classes.every((k, i) => entry(host, all[i]!).carClass === k),
      host.lobby!.players.map((p) => p.carClass).join(","),
    );
  });
};

/** The debug channel's security: a non-debug server and an untrusted peer are refused (violation, no effect); a trusted
 *  client gets results and its commands act on the race. */
const debugChannel: ScenarioFn = async (env, c) => {
  /** Starts a one-bot race, sends `cmd` and reports whether anything came back / happened. */
  const refused = async (
    label: string,
    opts: { debug: boolean; trust?: (a: string | undefined) => boolean },
  ): Promise<void> => {
    await withRig(env, opts, async (rig) => {
      const a = await rig.connect("Alice", LAN_LINK);
      await startRace(a, [a], "test-oval", 1);
      await until(() => (a.lastSnap?.clock.raceTime ?? 0) > 0.5, 15000, "racing");
      const before = rig.server.game.violationCount;
      const id = a.sendDebug({ do: "health", car: 0, hp: 0 });
      a.sendDebug({ do: "probe" });
      await sleep(600);
      const car = a.lastSnap!.cars[0]!;
      c.check(
        `${label}: debug message refused`,
        !a.debugResults.has(id) && a.debugResults.size === 0,
        `${a.debugResults.size} debugResult messages`,
      );
      c.check(
        `${label}: counted as violations, no effect`,
        rig.server.game.violationCount - before === 2 && car.hp === 100 && (car.f & 8) === 0,
        `+${rig.server.game.violationCount - before} violations, hp ${car.hp}`,
      );
      rig.server.game.abortRace();
    });
  };
  await refused("server without --debug", { debug: false });
  await refused("debug server, untrusted peer", { debug: true, trust: () => false });

  // server-spawned bots: they join the lobby without taking the host, race, and obey client commands
  await withRig(env, { debug: true }, async (rig) => {
    const a = await rig.connect("Alice", LAN_LINK);
    const waitFor = async (id: number): Promise<{ ok: boolean; error?: string }> => {
      await until(() => a.debugResults.has(id), 8000, `debugResult ${id}`);
      return a.debugResults.get(id)!;
    };
    const r1 = await waitFor(
      a.sendDebug({ do: "addBot", name: "Zed", driver: "autopilot", speedKmh: 60, link: { lagMs: 20, jitterMs: 5 } }),
    );
    const dup = await waitFor(a.sendDebug({ do: "addBot", name: "Zed", driver: "idle" }));
    await until(() => a.lobby?.players.length === 2, 3000, "bot in the lobby");
    c.check(
      "addBot: the bot joins the lobby, Alice stays host, duplicate refused",
      r1.ok && !dup.ok && a.lobby!.hostId === a.playerId && a.lobby!.players.some((p) => p.name === "Zed"),
      `host ${a.lobby!.hostId}, players ${a.lobby!.players.map((p) => p.name).join(",")}, dup: ${dup.error}`,
    );
    await startRace(a, [a], "test-oval", 1);
    await until(() => (a.lastSnap?.clock.raceTime ?? 0) > 2, 15000, "racing");
    const probe = (await waitFor(a.sendDebug({ do: "probe" }))) as {
      ok: boolean;
      probe?: { net: { name: string; connected: boolean; snapshotsPerSec: number }[] };
    };
    const zed = probe.probe?.net.find((n) => n.name === "Zed");
    c.check(
      "probe: the bot's own NetProbe is filled, the human's is not",
      !!zed && zed.connected && zed.snapshotsPerSec > 20 && probe.probe!.net[0]!.snapshotsPerSec === -1,
      `Zed ${zed?.snapshotsPerSec} snapshots/s, Alice ${probe.probe?.net[0]?.snapshotsPerSec}`,
    );
    const link = await waitFor(a.sendDebug({ do: "link", racer: 0, link: { lagMs: 5, jitterMs: 0 } }));
    c.check(
      "link on a human racer is an error (the browser applies its own)",
      !link.ok && !!link.error,
      link.error ?? "",
    );
    const sil = await waitFor(a.sendDebug({ do: "silence", racer: 1, seconds: 1 }));
    const off = await waitFor(a.sendDebug({ do: "disconnect", racer: 1 }));
    await until(() => a.lastSnap?.racers[1]?.retired === true, 5000, "bot retired");
    c.check(
      "silence and disconnect reach the bot",
      sil.ok && off.ok && a.lastSnap!.racers[1]!.retired,
      `retired ${a.lastSnap!.racers[1]!.retired}`,
    );
    rig.server.game.abortRace();
  });

  await withRig(env, { debug: true }, async (rig) => {
    const a = await rig.connect("Alice", LAN_LINK);
    await startRace(a, [a], "test-oval", 1);
    await until(() => (a.lastSnap?.clock.raceTime ?? 0) > 0.5, 15000, "racing");
    const wait = async (id: number): Promise<NonNullable<ReturnType<typeof a.debugResults.get>>> => {
      await until(() => a.debugResults.has(id), 3000, `debugResult ${id}`);
      return a.debugResults.get(id)!;
    };
    const probe = await wait(a.sendDebug({ do: "probe" }));
    c.check(
      "trusted client: probe answered",
      probe.ok && !!probe.probe && probe.probe.racers.length === 1 && probe.probe.server!.clients === 1,
      `ok ${probe.ok}, ${probe.probe?.racers.length} racers`,
    );
    const tp = await wait(a.sendDebug({ do: "teleport", car: 0, to: { x: 0, z: 0, heading: 1 }, speedKmh: 0 }));
    const pos0 = (): [number, number, number] => a.lastSnap!.cars[0]!.p;
    await sleep(500);
    c.check(
      "trusted client: teleport moved the car",
      tp.ok && Math.hypot(pos0()[0], pos0()[2]) < 15,
      `ok ${tp.ok}, car at ${pos0()[0].toFixed(1)}, ${pos0()[2].toFixed(1)}`,
    );
    const hp = await wait(a.sendDebug({ do: "health", car: 0, hp: 0 }));
    await sleep(300);
    c.check("trusted client: health 0 wrecked the car", hp.ok && (a.lastSnap!.cars[0]!.f & 8) !== 0, `ok ${hp.ok}`);
    const bad = await wait(a.sendDebug({ do: "teleport", car: 5, to: { x: 0, z: 0, heading: 0 } }));
    c.check("trusted client: bad car index answered with an error", !bad.ok && !!bad.error, bad.error ?? "no error");
    const before = rig.server.game.violationCount;
    a.send({ type: "debug", id: 99, cmd: { do: "teleport", car: 0, to: { x: "far", z: 0, heading: 0 } } });
    a.send({ type: "debug", id: 100, cmd: { do: "format-disk" } });
    await sleep(300);
    c.check(
      "invalid debug commands are violations",
      rig.server.game.violationCount - before === 2 && a.debugResults.size === 4,
      `+${rig.server.game.violationCount - before} violations`,
    );
    rig.server.game.abortRace();
  });
};

const SCENARIOS: Record<string, ScenarioFn> = {
  authoritativeReplay,
  lossyLink,
  cheatAttempts,
  disconnect,
  lobbyFlow,
  debugChannel,
  mixedClasses,
};

/** A long-lived autopilot bot on a running server (npm run netbot): joins the lobby and drives every race. */
export async function runBot(
  env: NetEnv,
  url: string,
  name: string,
  speedKmh?: number,
  carClass?: string,
): Promise<void> {
  if (carClass !== undefined && !isCarClassId(carClass))
    throw new Error(`unknown car class "${carClass}" (${CAR_CLASSES.join(", ")})`);
  const c = await BotClient.connect(url, name, undefined, { carClass });
  c.onRaceStart = () => c.driveWithAutopilot(env, speedKmh);
  console.log(`[bot] ${name} joined ${url} as player #${c.playerId}`);
  await new Promise<void>((resolve) => {
    const prev = c.onServer;
    c.onServer = (m) => {
      prev(m);
      if (m.type === "result") console.log(`[bot] ${name}: race over, position ${m.result.position}`);
    };
    c.sock.onClose = (code) => {
      console.log(`[bot] ${name}: disconnected (${code})`);
      resolve();
    };
  });
}

export function netScenarioNames(): string[] {
  return Object.keys(SCENARIOS);
}

export async function runNetScenarios(
  env: NetEnv,
  filter: string | undefined,
  onResult: (r: NetScenarioResult) => void,
): Promise<NetScenarioResult[]> {
  const out: NetScenarioResult[] = [];
  const matches = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  for (const [name, fn] of Object.entries(SCENARIOS)) {
    if (!matches(name)) continue;
    const t0 = performance.now();
    const c = new Checks();
    let error: string | undefined;
    try {
      await fn(env, c);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    const r: NetScenarioResult = {
      name,
      ok: !error && c.list.every((x) => x.ok),
      seconds: (performance.now() - t0) / 1000,
      checks: c.list,
      error,
    };
    out.push(r);
    onResult(r);
  }
  // Saved online scenarios (scenarios/online/*.json), played by OnlineTarget in real time.
  for (const entry of scenarioLibrary()) {
    if (!entry.def) {
      if (!entry.file.includes("/online/")) continue; // offline files are validated by sim
      const r: NetScenarioResult = { name: entry.file, ok: false, seconds: 0, checks: [], error: entry.error };
      out.push(r);
      onResult(r);
      continue;
    }
    if (entry.def.mode !== "online" || !matches(entry.def.name)) continue;
    const t0 = performance.now();
    const res = await runOnlineScenario(entry.def, env);
    const r: NetScenarioResult = {
      name: entry.def.name,
      ok: res.ok,
      seconds: (performance.now() - t0) / 1000,
      checks: res.checks.map((x) => ({ name: x.name, ok: x.ok, detail: `${x.value} (want ${x.expect})` })),
      error: res.error,
    };
    out.push(r);
    onResult(r);
  }
  return out;
}
