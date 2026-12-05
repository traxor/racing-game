/// <reference types="node" />
// Network acceptance scenarios (npm run netsim): the real GameServer + WebSocket listener in-process, protocol clients
// on Node's global WebSocket behind a latency wrapper, bot drivers using the autopilot. Real time (the server runs
// at 60 Hz), so a full run takes a few minutes. Node only.
import "../babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import type { RaceResult } from "../app/AppState";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { getMap } from "../maps";
import { INPUT_REDUNDANCY, MAX_PLAYERS, PROTOCOL_VERSION, TICK_RATE, encode } from "../net/protocol";
import type { ClientMessage, ErrorCode, NetRacer, NetSnapshot, ServerMessage } from "../net/protocol";
import { Autopilot } from "./netAutopilot";
import { RaceSession } from "../race/RaceSession";
import { startServer } from "../server/main";
import type { RunningServer } from "../server/main";
import type { ServerRace } from "../server/ServerRace";
import type { RacerSpec } from "../types";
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

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(cond: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const t0 = performance.now();
  while (!cond()) {
    if (performance.now() - t0 > timeoutMs)
      throw new Error(`timeout (${Math.round(timeoutMs / 1000)} s) waiting for ${what}`);
    await sleep(10);
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ latency wrapper

export interface LinkOpts {
  /** One-way base delay, ms. */
  oneWayMs: number;
  /** Extra uniform random delay 0..jitterMs per message. */
  jitterMs: number;
  /** Probability per message of a stall (a reliable stream's retransmit): the message and everything behind it wait. */
  stallProb: number;
  stallMs: number;
}
const CLEAN_LINK: LinkOpts = { oneWayMs: 0, jitterMs: 0, stallProb: 0, stallMs: 0 };
const LAN_LINK: LinkOpts = { oneWayMs: 10, jitterMs: 4, stallProb: 0, stallMs: 0 };

/** One direction of a link: delivers in order (TCP semantics) after delay + jitter (+ occasional stall). */
class Pipe {
  private queue: { at: number; fn: () => void }[] = [];
  private last = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  stalls = 0;
  constructor(
    private readonly link: LinkOpts,
    private readonly rng: () => number,
  ) {}
  push(fn: () => void): void {
    let d = this.link.oneWayMs + this.rng() * this.link.jitterMs;
    if (this.rng() < this.link.stallProb) {
      d += this.link.stallMs;
      this.stalls++;
    }
    const at = Math.max(performance.now() + d, this.last);
    this.last = at;
    this.queue.push({ at, fn });
    this.arm();
  }
  clear(): void {
    this.queue = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  private arm(): void {
    if (this.timer || this.queue.length === 0) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        const now = performance.now();
        while (this.queue.length > 0 && this.queue[0]!.at <= now) this.queue.shift()!.fn();
        this.arm();
      },
      Math.max(0, this.queue[0]!.at - performance.now()),
    );
  }
}

/** A real WebSocket client with delay/jitter/stalls on both directions. */
class LatentSocket {
  readonly up: Pipe;
  readonly down: Pipe;
  private readonly ws: WebSocket;
  onOpen: () => void = () => {};
  onText: (text: string) => void = () => {};
  onClose: (code: number) => void = () => {};
  constructor(url: string, link: LinkOpts, seed: number) {
    const rng = mulberry32(seed);
    this.up = new Pipe(link, rng);
    this.down = new Pipe(link, rng);
    this.ws = new WebSocket(url);
    this.ws.onopen = () => this.onOpen();
    this.ws.onmessage = (e: MessageEvent) => {
      const data: unknown = e.data;
      if (typeof data === "string") this.down.push(() => this.onText(data));
    };
    this.ws.onclose = (e: CloseEvent) => this.down.push(() => this.onClose(e.code));
    this.ws.onerror = () => {};
  }
  send(data: string | Uint8Array): void {
    this.up.push(() => {
      if (this.ws.readyState === WebSocket.OPEN) this.ws.send(data);
    });
  }
  /** Closes after everything queued has been sent. */
  close(): void {
    this.up.push(() => {
      if (this.ws.readyState === WebSocket.OPEN) this.ws.close(1000);
    });
  }
  kill(): void {
    this.up.clear();
    this.down.clear();
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

// ------------------------------------------------------------------ protocol client

type Raw = Record<string, unknown>;
/** Per-input generator: the control fields of the entry for the next tick(s); null = not ready. */
type InputGen = () => Raw | null;

class NetClient {
  readonly sock: LatentSocket;
  playerId = -1;
  lobby: (ServerMessage & { type: "lobby" }) | null = null;
  welcomed = false;
  errors: ErrorCode[] = [];
  closeCode: number | null = null;
  raceStart: (ServerMessage & { type: "raceStart" }) | null = null;
  myIndex = -1;
  result: RaceResult | null = null;
  lastSnap: NetSnapshot | null = null;
  snapCount = 0;
  snapTicks: number[] = [];
  snapTimes: number[] = [];
  snapOrderOk = true;
  lastLateSeen = 0;
  /** Inputs sent: distinct ticks. */
  sentTicks = 0;
  lead = 8;
  /** Called for every parsed server message (after the built-in handling). */
  onServer: (m: ServerMessage) => void = () => {};
  private samples: { rtt: number; offset: number }[] = [];
  private nextTick = -1;
  private history: Raw[] = [];
  private timers: ReturnType<typeof setInterval>[] = [];
  private gen: InputGen | null = null;
  /** Build the generator when the race starts (autopilot needs the map). */
  onRaceStart: (() => Promise<void>) | null = null;
  inRace = false;

  private constructor(
    readonly name: string,
    link: LinkOpts,
    seed: number,
    url: string,
  ) {
    this.sock = new LatentSocket(url, link, seed);
    this.sock.onText = (t) => this.handle(t);
    this.sock.onClose = (code) => {
      this.closeCode = code;
      this.stop();
    };
  }

  static async connect(
    url: string,
    name: string,
    link: LinkOpts = CLEAN_LINK,
    opts: { version?: number; hello?: boolean; seed?: number } = {},
  ): Promise<NetClient> {
    const c = new NetClient(name, link, opts.seed ?? 1 + name.length * 7919, url);
    await new Promise<void>((resolve, reject) => {
      c.sock.onOpen = resolve;
      const t = setTimeout(() => reject(new Error(`${name}: connect timeout`)), 5000);
      t.unref();
    });
    if (opts.hello !== false) {
      c.send({ type: "hello", version: opts.version ?? PROTOCOL_VERSION, name });
      if (opts.version === undefined) await until(() => c.welcomed || c.closeCode !== null, 5000, `${name} welcome`);
    }
    return c;
  }

  send(msg: ClientMessage | Raw): void {
    this.sock.send(encode(msg as ClientMessage));
  }
  sendRaw(data: string | Uint8Array): void {
    this.sock.send(data);
  }
  leave(): void {
    this.stop();
    this.sock.close();
  }
  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.gen = null;
  }
  kill(): void {
    this.stop();
    this.sock.kill();
  }

  /** Estimated server tick now (fractional), from the lowest-RTT pong of the current race. */
  estTick(): number | null {
    let best: { rtt: number; offset: number } | null = null;
    for (const s of this.samples) if (!best || s.rtt < best.rtt) best = s;
    return best ? performance.now() * (TICK_RATE / 1000) + best.offset : null;
  }
  get minRttMs(): number {
    return this.samples.reduce((m, s) => Math.min(m, s.rtt), Infinity);
  }

  private handle(text: string): void {
    const m = JSON.parse(text) as ServerMessage;
    switch (m.type) {
      case "welcome":
        this.welcomed = true;
        this.playerId = m.playerId;
        break;
      case "lobby":
        this.lobby = m;
        break;
      case "error":
        this.errors.push(m.code);
        break;
      case "raceStart":
        this.raceStart = m;
        this.send({ type: "ready" });
        this.myIndex = m.racers.find((r: NetRacer) => r.playerId === this.playerId)?.index ?? -1;
        this.inRace = true;
        this.samples = [];
        this.startClockSync();
        if (this.onRaceStart) void this.onRaceStart();
        break;
      case "pong": {
        if (!this.inRace) break;
        const now = performance.now();
        const rtt = now - m.t;
        this.samples.push({ rtt, offset: m.tick + (rtt / 2) * (TICK_RATE / 1000) - now * (TICK_RATE / 1000) });
        if (this.samples.length > 10) this.samples.shift();
        break;
      }
      case "snapshot": {
        const prev = this.snapTicks[this.snapTicks.length - 1];
        if (prev !== undefined && m.tick <= prev) this.snapOrderOk = false;
        this.snapTicks.push(m.tick);
        this.snapTimes.push(performance.now());
        this.snapCount++;
        this.lastSnap = m;
        if (m.ack.late > this.lastLateSeen) {
          this.lastLateSeen = m.ack.late;
          this.lead = Math.min(26, this.lead + 2);
        }
        break;
      }
      case "result":
        this.result = m.result;
        this.inRace = false;
        this.stop();
        break;
      default:
        break;
    }
    this.onServer(m);
  }

  private startClockSync(): void {
    const ping = (): void => this.send({ type: "ping", t: performance.now() });
    ping();
    this.timers.push(setInterval(ping, 250));
  }

  /** Sends an input for every server tick from "estimated now + lead" on, with INPUT_REDUNDANCY recent entries. */
  startDriving(gen: InputGen): void {
    this.gen = gen;
    this.timers.push(
      setInterval(() => {
        if (!this.gen || !this.inRace) return;
        const est = this.estTick();
        if (est === null) return;
        if (this.nextTick < 0) {
          this.lead = Math.max(6, Math.ceil(this.minRttMs * 0.03) + 5);
          this.nextTick = Math.floor(est) + this.lead;
        }
        const target = Math.floor(est) + this.lead;
        if (this.nextTick > target) return;
        const input = this.gen();
        if (!input) return;
        while (this.nextTick <= target) {
          this.history.push({ tick: this.nextTick++, ...input });
          this.sentTicks++;
          if (this.history.length > 16) this.history.shift();
        }
        this.send({ type: "input", inputs: this.history.slice(-INPUT_REDUNDANCY) } as Raw);
      }, 1000 / TICK_RATE),
    );
  }

  /** Autopilot driving from the snapshot pose (extrapolated by its age). */
  async driveWithAutopilot(env: NetEnv, speedKmh?: number): Promise<void> {
    const rs = this.raceStart!;
    this.nextTick = -1;
    this.history = [];
    this.pilot?.dispose();
    this.pilot = null;
    const pilot = await Autopilot.create(env.wasmBinary, rs.mapId, rs.laps, this.name);
    this.pilot = pilot;
    this.startDriving(() => {
      const snap = this.lastSnap;
      const est = this.estTick();
      if (!snap || est === null || this.myIndex < 0) return null;
      const input = pilot.input(
        snap.cars[this.myIndex]!,
        Math.min(0.8, Math.max(0, (est + this.lead - snap.tick) / TICK_RATE)),
        speedKmh,
      );
      return {
        steer: input.steer,
        throttle: input.throttle,
        brake: input.brake,
        drift: input.drift ? 1 : 0,
        useItem: 0,
        reset: 0,
      };
    });
  }
  private pilot: Autopilot | null = null;
  dispose(): void {
    this.kill();
    this.pilot?.dispose();
    this.pilot = null;
  }
}

// ------------------------------------------------------------------ rig

interface Rig {
  server: RunningServer;
  url: string;
  clients: NetClient[];
  ended: ServerRace[];
  /** Server tick numbers in order of execution, with wall time. */
  ticks: { tick: number; at: number }[];
  connect(name: string, link?: LinkOpts, opts?: { version?: number; hello?: boolean }): Promise<NetClient>;
}

async function withRig(env: NetEnv, opts: { recordInputs?: boolean }, fn: (rig: Rig) => Promise<void>): Promise<void> {
  const ended: ServerRace[] = [];
  const ticks: { tick: number; at: number }[] = [];
  const server = await startServer({
    wasmBinary: env.wasmBinary,
    port: 0,
    host: "127.0.0.1",
    log: env.verbose ? (m) => console.log(`    [server] ${m}`) : () => {},
    recordInputs: opts.recordInputs,
    onRaceEnd: (r) => ended.push(r),
    onTick: (tick, at) => ticks.push({ tick, at }),
  });
  const clients: NetClient[] = [];
  const rig: Rig = {
    server,
    url: `ws://127.0.0.1:${server.port}`,
    clients,
    ended,
    ticks,
    connect: async (name, link, o) => {
      const c = await NetClient.connect(rig.url, name, link, o);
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

async function racersReady(clients: NetClient[]): Promise<void> {
  await until(() => clients.every((c) => c.raceStart), 15000, "raceStart");
}

/** Host sets the lap count (and map), then starts; everybody gets raceStart. */
async function startRace(host: NetClient, all: NetClient[], mapId: string, laps: number): Promise<void> {
  host.send({ type: "lobby", mapId, laps });
  await until(() => all.every((c) => c.lobby?.laps === laps && c.lobby.mapId === mapId), 5000, "lobby settings");
  host.send({ type: "start" });
  await racersReady(all);
}

/** Replays the recorded applied inputs on a fresh headless session; returns the final racer states. */
async function replayRace(env: NetEnv, engine: NullEngine, race: ServerRace): Promise<CarState[]> {
  const specs: RacerSpec[] = race.racers.map((r) => ({ name: r.name, control: "external", color: r.color }));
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

function progressLine(clients: NetClient[]): void {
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
    const fillers: NetClient[] = [];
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

const SCENARIOS: Record<string, ScenarioFn> = { authoritativeReplay, lossyLink, cheatAttempts, disconnect, lobbyFlow };

/** A long-lived autopilot bot on a running server (npm run netbot): joins the lobby and drives every race. */
export async function runBot(env: NetEnv, url: string, name: string, speedKmh?: number): Promise<void> {
  const c = await NetClient.connect(url, name);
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
  for (const [name, fn] of Object.entries(SCENARIOS)) {
    if (filter && !name.toLowerCase().includes(filter.toLowerCase())) continue;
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
  return out;
}
