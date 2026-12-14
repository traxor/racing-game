/// <reference types="node" />
// BotClient: a protocol client for tests (netsim, the sandbox's online target, the server's debug bots). Speaks the real
// wire protocol over a LatentSocket (delay/jitter/stalls), drives with the waypoint autopilot, a held input or
// nothing, and exposes switches for misbehaviour (silence, stall, disconnect, link changes) plus a NetProbe of what it
// measured. Node only. (Moved out of src/debug/netScenarios.ts, where it was called NetClient.)
import type { BotDifficulty } from "../../ai/types";
import type { RaceResult } from "../../app/AppState";
import type { LinkSpec, NetProbe } from "../../sandbox/scenario";
import type { InputState } from "../../types";
import type { IdleEstimate } from "../../race/idleWarning";
import { isNeutral } from "../../race/activity";
import { TUNING } from "../../config/tuning";
import { bracketSnapshots, blendCar } from "../Interpolator";
import { CAR_FLAG_FIRING, INPUT_REDUNDANCY, PROTOCOL_VERSION, SNAPSHOT_EVERY, TICK_RATE, encode } from "../protocol";
import type {
  ChatLine,
  ClientMessage,
  ErrorCode,
  NetCar,
  NetEvent,
  NetRacer,
  NetSnapshot,
  ServerMessage,
} from "../protocol";
import type { CarClassId } from "../../vehicle/CarClass";
import { InterpDelay } from "../InterpDelay";
import { BotAutopilot } from "./BotAutopilot";
import { CLEAN_LINK, LatentSocket, linkOptsFrom } from "./LatentSocket";
import type { LinkOpts } from "./LatentSocket";
import { until } from "./util";

/** A server pose change between two ticks bigger than this (m) is a jump (respawn/teleport): a car moves a few
 *  metres per tick at most. Deliberately independent of the interpolator's TELEPORT_DISTANCE, the thing under test. */
const SERVER_JUMP_M = 8;

export interface BotEnv {
  wasmBinary: ArrayBuffer;
}

export type Raw = Record<string, unknown>;
/** Per-input generator: the control fields of the entry for the next tick(s); null = not ready. */
export type InputGen = () => Raw | null;

/** Server car positions at an integer tick (the server's pose history); null when unknown. */
export type PoseSource = (tick: number) => readonly [number, number, number][] | null;

const rawOf = (i: Partial<InputState>): Raw => ({
  steer: i.steer ?? 0,
  throttle: i.throttle ?? 0,
  brake: i.brake ?? 0,
  drift: i.drift ? 1 : 0,
  useItem: i.useItem ? 1 : 0,
  useSecondary: i.useSecondary ? 1 : 0,
  useFront: i.useFront ? 1 : 0,
  lookBack: i.lookBack ? 1 : 0,
  reset: i.reset ? 1 : 0,
});

export class BotClient {
  readonly sock: LatentSocket;
  playerId = -1;
  lobby: (ServerMessage & { type: "lobby" }) | null = null;
  welcomed = false;
  errors: ErrorCode[] = [];
  /** v30: chat lines received live (`chat`) and the history that came after the welcome (`chatHistory`). */
  chatLines: ChatLine[] = [];
  chatHistory: ChatLine[] | null = null;
  closeCode: number | null = null;
  raceStart: (ServerMessage & { type: "raceStart" }) | null = null;
  myIndex = -1;
  /** The last raceStart was a spectator's (protocol `spectate`): no own racer. */
  spectating = false;
  result: RaceResult | null = null;
  lastSnap: NetSnapshot | null = null;
  /** The first snapshot after the latest raceStart (a spectator's catch-up snapshot). */
  firstSnap: NetSnapshot | null = null;
  /** Optional: the client-side idle warning estimate (src/race/idleWarning.ts), fed like the browser feeds it: every
   *  input tick actually sent (not while silent) and every snapshot (netsim idleRetire compares it with the server). */
  idleEstimate: IdleEstimate | null = null;
  snapCount = 0;
  snapTicks: number[] = [];
  snapTimes: number[] = [];
  snapOrderOk = true;
  lastLateSeen = 0;
  /** Inputs sent: distinct ticks. */
  sentTicks = 0;
  lead = 8;
  /** Missing snapshots (gaps in the SNAPSHOT_EVERY sequence) seen in the current race. */
  snapGaps = 0;
  explosions = 0;
  /** Events received by type (bulletHit: rounds). */
  readonly eventCounts: Record<string, number> = {};
  /** The ice events (iceCrack, iceOpen, sunk, iceRim) received, in order, with their payload (netsim checks). */
  readonly iceEvents: NetEvent[] = [];
  /** The `dmg` events received, one list per snapshot that carried any (netsim checks the filter and the coalescing). */
  readonly dmgSnaps: Extract<NetEvent, { type: "dmg" }>[][] = [];
  /** Every Skyhammer projectile of every snapshot (v26, protocol v11): its lock `t`, owner `o`, aim point `a` and pose. */
  readonly skyLog: {
    tick: number;
    id: number;
    t: number | undefined;
    o: number | undefined;
    a: [number, number, number] | undefined;
    p: [number, number, number];
    q: [number, number, number, number];
  }[] = [];
  /** Every snapshot's live damage `stats` (only the ones that carried it), with the snapshot tick. */
  readonly statsLog: { tick: number; stats: [number, number][] }[] = [];
  /** Every snapshot's server-measured latency list `lat` (only the ones that carried it), with the arrival time (ms). */
  readonly latLog: { tick: number; at: number; lat: number[] }[] = [];
  /** Snapshots received since this race started (for the stats cadence check). */
  snapshotsSeen = 0;
  private readonly barrierStart = new Map<number, [number, number]>();
  private barrierMove = 0;
  /** Called for every parsed server message (after the built-in handling). */
  onServer: (m: ServerMessage) => void = () => {};
  /** debugResult messages by id (sent with sendDebug). */
  readonly debugResults = new Map<number, Extract<ServerMessage, { type: "debugResult" }>>();
  private samples: { rtt: number; offset: number }[] = [];
  private lastRtt = -1;
  private nextTick = -1;
  private history: Raw[] = [];
  private timers: ReturnType<typeof setInterval>[] = [];
  private gen: InputGen | null = null;
  /** Build the generator when the race starts (autopilot needs the map). */
  onRaceStart: (() => Promise<void>) | null = null;
  inRace = false;
  private silentUntil = 0;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  private held: Partial<InputState> | null = null;
  private dead = false;
  private nextDebugId = 1;
  // replica error
  private poseAt: PoseSource | null = null;
  private replicaSnaps: NetSnapshot[] = [];
  private replicaErr = -1;
  private readonly interp = new InterpDelay();
  /** Max interpolation delay (ticks) the replica measurement used. */
  maxInterpDelay = 0;
  private readonly blendOut: NetCar = {
    p: [0, 0, 0],
    q: [0, 0, 0, 1],
    v: [0, 0, 0],
    w: [0, 0, 0],
    st: 0,
    f: 0,
    hp: 0,
    dm: [0, 0, 0, 0, 0, 0, 0],
    ld: [null, 0, null, 0, null, 0],
  };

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
    opts: {
      version?: number;
      hello?: boolean;
      seed?: number;
      carClass?: CarClassId;
      color?: [number, number, number];
    } = {},
  ): Promise<BotClient> {
    const c = new BotClient(name, link, opts.seed ?? 1 + name.length * 7919, url);
    await new Promise<void>((resolve, reject) => {
      c.sock.onOpen = resolve;
      const t = setTimeout(() => reject(new Error(`${name}: connect timeout`)), 5000);
      t.unref();
    });
    if (opts.hello !== false) {
      c.send({
        type: "hello",
        version: opts.version ?? PROTOCOL_VERSION,
        name,
        ...(opts.carClass ? { carClass: opts.carClass } : {}),
        ...(opts.color ? { color: opts.color } : {}),
      });
      if (opts.version === undefined) await until(() => c.welcomed || c.closeCode !== null, 5000, `${name} welcome`);
    }
    return c;
  }

  send(msg: Raw): void {
    if (this.isSilent) return;
    this.sock.send(encode(msg as ClientMessage));
  }
  sendRaw(data: string | Uint8Array): void {
    if (this.isSilent) return;
    this.sock.send(data);
  }
  /** Sends a debug command; the reply lands in debugResults[id]. Returns the id. */
  sendDebug(cmd: Raw): number {
    const id = this.nextDebugId++;
    this.send({ type: "debug", id, cmd });
    return id;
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
    this.dead = true;
    this.stop();
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.sock.kill();
  }

  // ------------------------------------------------------------------ misbehaviour switches

  get isSilent(): boolean {
    return performance.now() < this.silentUntil;
  }

  /** Changes this client's link (both directions) from now on. */
  setLink(link: LinkSpec): void {
    this.sock.setLink(linkOptsFrom(link));
  }

  /** Sends nothing at all (no inputs, no pings) for `seconds`, like a hidden browser tab. The socket stays open and
   *  keeps receiving. */
  silence(seconds: number): void {
    this.silentUntil = performance.now() + seconds * 1000;
  }

  /** Stops READING the socket for `seconds` (the socket is paused, so the unread snapshots pile up in the kernel
   *  buffers and then in the server's send buffer, as with a frozen client). It still sends inputs. */
  stall(seconds: number): void {
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.sock.pause();
    this.stallTimer = setTimeout(() => {
      this.stallTimer = null;
      if (!this.dead) this.sock.resume();
    }, seconds * 1000);
  }

  /** Abruptly drops the TCP connection (no close frame). */
  disconnect(): void {
    this.kill();
    this.closeCode ??= 1006;
  }

  /** Holds this input in the bot's own input stream (idle/script drivers, and over the autopilot) until null. */
  setHeldInput(input: Partial<InputState> | null): void {
    this.held = input ? { ...input } : null;
  }

  // ------------------------------------------------------------------ probe

  /** Estimated server tick now (fractional), from the lowest-RTT pong of the current race. */
  estTick(): number | null {
    let best: { rtt: number; offset: number } | null = null;
    for (const s of this.samples) if (!best || s.rtt < best.rtt) best = s;
    return best ? performance.now() * (TICK_RATE / 1000) + best.offset : null;
  }
  get minRttMs(): number {
    return this.samples.reduce((m, s) => Math.min(m, s.rtt), Infinity);
  }

  /** What this client measured (see NetProbe). */
  probe(): NetProbe {
    const now = performance.now();
    let perSec = 0;
    for (let i = this.snapTimes.length - 1; i >= 0 && now - this.snapTimes[i]! <= 1000; i--) perSec++;
    return {
      name: this.name,
      connected: this.welcomed && this.closeCode === null && !this.dead,
      kicked: this.errors.includes("kicked") || this.closeCode === 1013,
      rttMs: this.lastRtt,
      snapshotsPerSec: perSec,
      snapshotGaps: this.snapGaps,
      lateInputs: this.lastLateSeen,
      explosionsSeen: this.explosions,
      replicaErrorM: this.replicaErr,
      interpDelayMax: this.maxInterpDelay,
      replicaDm: this.lastSnap ? this.lastSnap.cars.map((c) => [...c.dm]) : [],
      eventsSeen: { ...this.eventCounts },
      replicaHp: this.lastSnap ? this.lastSnap.cars.map((c) => c.hp) : [],
      replicaFlags: this.lastSnap ? this.lastSnap.cars.map((c) => c.f) : [],
      replicaLoadout: this.lastSnap ? this.lastSnap.cars.map((c) => [...c.ld]) : [],
      replicaShieldLeft: this.lastSnap ? this.lastSnap.cars.map((c) => [...(c.sl ?? [0, 0])]) : [],
      replicaFiring: this.lastSnap ? this.lastSnap.cars.map((c) => (c.f & CAR_FLAG_FIRING) !== 0) : [],
      replicaGunTarget: this.lastSnap ? this.lastSnap.cars.map((c) => c.gt ?? -1) : [],
      replicaHeat: this.lastSnap ? this.lastSnap.cars.map((c) => c.gh ?? 0) : [],
      replicaHazards: this.hazardCounts(),
      replicaBarrierMoveM: this.barrierMove,
    };
  }

  private hazardCounts(): Record<string, number> {
    const out: Record<string, number> = { oil: 0, spikes: 0, mine: 0, barrier: 0 };
    if (this.lastSnap) for (const h of this.lastSnap.hazards) out[h.k] = (out[h.k] ?? 0) + 1;
    return out;
  }

  /** Starts measuring the replica error: from now on, ~60 times a second this client interpolates the cars of its
   *  snapshots at (estimated server tick - the adaptive InterpDelay) like a browser replica and compares them with the
   *  server's poses at that tick (`poseAt`). NetProbe.replicaErrorM is the maximum so far. Where the server pose
   *  jumps (a respawn) the client must show one side of the jump; a pose in between (a slide) counts as error. */
  enableReplica(poseAt: PoseSource): void {
    this.poseAt = poseAt;
    this.replicaErr = 0;
    this.timers.push(setInterval(() => this.sampleReplica(), 1000 / TICK_RATE));
  }

  private sampleReplica(): void {
    const est = this.estTick();
    const snaps = this.replicaSnaps;
    if (est === null || !this.poseAt || snaps.length < 2) return;
    const delay = this.interp.current(performance.now());
    if (delay > this.maxInterpDelay) this.maxInterpDelay = delay;
    const T = est - delay;
    const br = bracketSnapshots(snaps, T);
    if (!br || br.a.tick > T) return;
    const lo = Math.floor(T);
    const s0 = this.poseAt(lo);
    if (!s0) return;
    const s1 = this.poseAt(lo + 1);
    const frac = T - lo;
    for (let i = 0; i < br.a.cars.length; i++) {
      const c = blendCar(
        br.a.cars[i]!,
        br.b?.cars[i] ?? null,
        br.t,
        br.extrap,
        this.blendOut,
        br.b ? br.b.tick - br.a.tick : 0,
      ).p;
      const p0 = s0[i];
      if (!p0) continue;
      const d0 = Math.hypot(c[0] - p0[0], c[1] - p0[1], c[2] - p0[2]);
      let err = d0;
      const p1 = s1?.[i];
      if (p1) {
        const d1 = Math.hypot(c[0] - p1[0], c[1] - p1[1], c[2] - p1[2]);
        if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]) > SERVER_JUMP_M) err = Math.min(d0, d1);
        else {
          const x = p0[0] + (p1[0] - p0[0]) * frac;
          const y = p0[1] + (p1[1] - p0[1]) * frac;
          const z = p0[2] + (p1[2] - p0[2]) * frac;
          err = Math.hypot(c[0] - x, c[1] - y, c[2] - z);
        }
      }
      if (err > this.replicaErr) this.replicaErr = err;
    }
  }

  // ------------------------------------------------------------------ protocol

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
      case "chat":
        this.chatLines.push(m.line);
        break;
      case "chatHistory":
        this.chatHistory = m.lines;
        break;
      case "error":
        this.errors.push(m.code);
        break;
      case "raceStart":
        this.raceStart = m;
        this.spectating = m.spectate === true;
        if (!this.spectating) this.send({ type: "ready" }); // a spectator is never waited for
        this.myIndex = this.spectating
          ? -1
          : (m.racers.find((r: NetRacer) => r.playerId === this.playerId)?.index ?? -1);
        this.inRace = true;
        this.firstSnap = null;
        this.samples = [];
        this.snapGaps = 0;
        this.replicaSnaps = [];
        this.interp.reset();
        this.startClockSync();
        if (this.onRaceStart) void this.onRaceStart();
        break;
      case "sping":
        this.send({ type: "spong", t: m.t });
        break;
      case "pong": {
        if (!this.inRace) break;
        const now = performance.now();
        const rtt = now - m.t;
        this.lastRtt = rtt;
        this.samples.push({ rtt, offset: m.tick + (rtt / 2) * (TICK_RATE / 1000) - now * (TICK_RATE / 1000) });
        if (this.samples.length > 10) this.samples.shift();
        break;
      }
      case "snapshot": {
        const prev = this.snapTicks[this.snapTicks.length - 1];
        if (prev !== undefined && m.tick <= prev) this.snapOrderOk = false;
        else if (prev !== undefined && this.inRace && m.tick - prev > SNAPSHOT_EVERY)
          this.snapGaps += Math.round((m.tick - prev) / SNAPSHOT_EVERY) - 1;
        this.snapTicks.push(m.tick);
        this.snapTimes.push(performance.now());
        this.snapCount++;
        this.lastSnap = m;
        this.firstSnap ??= m;
        this.snapshotsSeen++;
        if (this.myIndex >= 0) this.idleEstimate?.ingest([m], this.myIndex);
        if (m.stats) this.statsLog.push({ tick: m.tick, stats: m.stats });
        if (m.lat) this.latLog.push({ tick: m.tick, at: performance.now(), lat: m.lat });
        for (const pr of m.projectiles)
          if (pr.k === "skyhammer")
            this.skyLog.push({ tick: m.tick, id: pr.id, t: pr.t, o: pr.o, a: pr.a, p: pr.p, q: pr.q });
        const dmg = m.events.filter((e): e is Extract<NetEvent, { type: "dmg" }> => e.type === "dmg");
        if (dmg.length > 0) this.dmgSnaps.push(dmg);
        for (const e of m.events) {
          if (e.type === "explosion") this.explosions++;
          if (e.type === "iceCrack" || e.type === "iceOpen" || e.type === "sunk" || e.type === "iceRim")
            this.iceEvents.push(e);
          this.eventCounts[e.type] = (this.eventCounts[e.type] ?? 0) + (e.type === "bulletHit" ? e.h.length : 1);
        }
        for (const h of m.hazards) {
          if (h.k !== "barrier") continue;
          const s0 = this.barrierStart.get(h.id);
          if (!s0) this.barrierStart.set(h.id, [h.p[0], h.p[2]]);
          else this.barrierMove = Math.max(this.barrierMove, Math.hypot(h.p[0] - s0[0], h.p[2] - s0[1]));
        }
        if (this.poseAt) {
          this.replicaSnaps.push(m);
          const est = this.estTick();
          if (est !== null) this.interp.onSnapshot(m.tick, est, performance.now());
          if (this.replicaSnaps.length > 90) this.replicaSnaps.shift();
        }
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
      case "debugResult":
        this.debugResults.set(m.id, m);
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
        const num = (v: unknown): number => (typeof v === "number" ? v : 0);
        const drove = !isNeutral(
          {
            steer: num(input["steer"]),
            throttle: num(input["throttle"]),
            brake: num(input["brake"]),
            drift: !!input["drift"],
            useItem: !!input["useItem"],
            useSecondary: !!input["useSecondary"],
            useFront: !!input["useFront"],
            lookBack: !!input["lookBack"],
            reset: !!input["reset"],
          },
          TUNING.race.idle,
        );
        while (this.nextTick <= target) {
          if (!this.isSilent) this.idleEstimate?.sentDrove(this.nextTick, drove);
          this.history.push({ tick: this.nextTick++, ...input });
          this.sentTicks++;
          if (this.history.length > 16) this.history.shift();
        }
        this.send({ type: "input", inputs: this.history.slice(-INPUT_REDUNDANCY) } as Raw);
      }, 1000 / TICK_RATE),
    );
  }

  /** Sends the held input (neutral when none) every tick: the idle and script drivers. */
  startHeldDriving(): void {
    this.nextTick = -1;
    this.history = [];
    this.startDriving(() => rawOf(this.held ?? {}));
  }

  /** Autopilot driving from the snapshot pose (extrapolated by its age); a held input replaces it while set. `ai`: the
   *  racing-line BotDriver at that difficulty drives the held pose instead (netbot --ai; real bots live on the server). */
  async driveWithAutopilot(env: BotEnv, speedKmh?: number, ai?: BotDifficulty): Promise<void> {
    const rs = this.raceStart!;
    this.nextTick = -1;
    this.history = [];
    this.pilot?.dispose();
    this.pilot = null;
    const pilot = await BotAutopilot.create(
      env.wasmBinary,
      rs.mapId,
      rs.laps,
      this.name,
      ai ? { difficulty: ai, carClass: rs.racers.find((r) => r.playerId === this.playerId)?.carClass } : undefined,
    );
    this.pilot = pilot;
    this.startDriving(() => {
      if (this.held) return rawOf(this.held);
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
        useSecondary: 0,
        useFront: 0,
        lookBack: 0,
        reset: 0,
      };
    });
  }
  private pilot: BotAutopilot | null = null;
  dispose(): void {
    this.kill();
    this.pilot?.dispose();
    this.pilot = null;
  }
}
