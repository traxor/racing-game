// NetClient: the online client. Talks the protocol over a Transport, tracks lobby/race state, keeps a snapshot buffer
// and a smoothed server-tick estimate (ReplicaSource), and sends this player's inputs at a fixed per-tick cadence.
// DOM-free: the Transport and the input source are handed in.
import type { BotDifficulty } from "../ai/types";
import { lookToWire } from "../vehicle/carLook";
import type { CarLook } from "../vehicle/carLook";
import type { RaceResult } from "../app/AppState";
import { TUNING } from "../config/tuning";
import { clockError, clockMode, clockRate, smoothClockError } from "./inputClock";
import { firstReachableKey } from "./Prediction";
import type { InputState } from "../types";
import {
  INPUT_FUTURE_WINDOW,
  INPUT_REDUNDANCY,
  PROTOCOL_VERSION,
  SNAPSHOT_EVERY,
  TICK_RATE,
  decode,
  encode,
  fromNetInput,
  isNetEventV23,
  isNetKillEvent,
  isNetHazard,
  isNetHole,
  isNetRock,
  isNetMe,
  isNetSmoke,
  isNetChain,
  isNetWrap,
  isNetTether,
  toNetInput,
} from "./protocol";
import type {
  ChatLine,
  ClientMessage,
  ErrorCode,
  LobbyInfo,
  NetInput,
  NetRacer,
  NetSnapshot,
  PlayerId,
  ServerMessage,
} from "./protocol";
import type { DebugCommand } from "../sandbox/scenario";
import { InterpDelay } from "./InterpDelay";
import {
  sanitizeChatHistory,
  sanitizeChatLine,
  sanitizeLobby,
  sanitizeRaceResult,
  sanitizeRaceStart,
} from "./lobbyInfo";
import type { RaceStartInfo } from "./lobbyInfo";
import type { ReplicaSource, SampledInput } from "./replica";
import { estimatedInputDelayMs } from "./inputLatency";
import { INTERP_DELAY_TICKS } from "./replica";
import { RttFilter } from "./RttFilter";
import type { Transport } from "./Transport";
import type { CarClassId } from "../vehicle/CarClass";

export interface NetClientEvents {
  lobby: LobbyInfo;
  /** `spectate`: the answer to `spectate(true)`: this client watches the running race, no own racer (myIndex -1). */
  raceStart: { mapId: string; laps: number; spectate: boolean };
  result: RaceResult;
  /** v30: the chat lines changed (a new line, or the history arrived); read `chatLines`. */
  chat: null;
  /** Server-reported error. `fatal`: the connection is (being) closed. */
  error: { code: ErrorCode; message: string; fatal: boolean };
  close: { reason: string };
}

export interface NetStats {
  rttMs: number;
  /** Current interpolation delay in ticks (adaptive; base 6). */
  interpDelay: number;
  /** Input lead in ticks (base from RTT + bonus from late inputs). */
  lead: number;
  leadBonus: number;
  /** Inputs the server reported as too late, cumulative. */
  late: number;
  /** Input keys stepped on the repeated last input because they were late before they could be sent (a stalled client). v20 WP5. */
  repeated: number;
  snapshotsPerSec: number;
  serverTick: number;
  buffered: number;
  /** Estimated input-to-display delay of the own car today: (lead + interpolation delay) ticks, in ms (v20 WP0). */
  inputDelayMs: number;
}

/** The reply to a `debug` message (sandbox, --debug servers only). */
export type DebugReply = Extract<ServerMessage, { type: "debugResult" }>;

export interface NetClientOptions {
  createTransport: (url: string) => Transport;
  /** Samples this player's input for input tick `tick` (the server tick it runs on). Called once per tick that is sent
   *  (ticks skipped by a catch-up jump are never sampled: the server counts them as no input). */
  inputSource: (tick: number) => InputState;
  /** Wall clock, ms (injectable for tests). */
  now?: () => number;
  /** Own-car prediction (v20): the session predicts the own car, so the input lead gets a larger margin (the latency it
   *  adds is hidden, and a late input costs a correction). Default false. */
  predict?: boolean;
}

const FATAL: ReadonlySet<ErrorCode> = new Set<ErrorCode>(["version", "full", "kicked"]);
const PING_INTERVAL_MS = 500;
const TIMEOUT_MS = 6000;
/** Until the server's welcome. Long because a stopped Fly.io machine is woken by the first connection (fly.toml
 *  auto_start_machines) and the connection waits while it boots; a refused or unreachable host still fails at once. */
export const CONNECT_TIMEOUT_MS = 30000;
/** A connect still pending after this long is probably waking a stopped server: the menu says so. */
export const SLOW_CONNECT_HINT_MS = 3000;
/** The message of the error a `leave()` during a pending `connect()` rejects with (the player moved on: show nothing). */
export const CONNECT_CANCELLED = "cancelled";
/** True for the rejection of a connect that `leave()` cancelled. */
export function isConnectCancelled(e: unknown): boolean {
  return e instanceof Error && e.message === CONNECT_CANCELLED;
}
/** Chat lines a client keeps. */
const CHAT_KEEP = 100;
const SNAPSHOT_KEEP_TICKS = 120;
/** Offset errors above this many ticks are jumped, below are slewed. */
const JUMP_TICKS = 8;
/** Clock slew limit: the estimate runs at most this fraction faster/slower than wall time. */
const SLEW_RATE = 0.05;
const MAX_LEAD_BONUS = 24;
/** Sampled inputs kept for a session that has not drained them (a session that never predicts): 2 s. */
const MAX_SAMPLED = 120;

export class NetClient implements ReplicaSource {
  private transport: Transport | null = null;
  private readonly listeners: { [K in keyof NetClientEvents]: Set<(e: NetClientEvents[K]) => void> } = {
    lobby: new Set(),
    raceStart: new Set(),
    result: new Set(),
    chat: new Set(),
    error: new Set(),
    close: new Set(),
  };
  private readonly now: () => number;
  private _playerId: PlayerId | null = null;
  private _lobby: LobbyInfo | null = null;
  private _nextRaceAt: number | null = null;
  /** v30 chat: kept lines (cap CHAT_KEEP, newest last), whether the server knows `chat`, last `chatRate` error (Date.now()). */
  private _chat: ChatLine[] = [];
  private _chatSupported = true;
  private chatSent = 0;
  private chatSeen = false;
  private _chatRateAt = 0;
  private _racers: readonly NetRacer[] = [];
  private _myIndex = -1;
  private _mapId = "";
  private _worldSeed: number | undefined = undefined;
  private _laps = 0;
  private _result: RaceResult | null = null;
  private _racing = false;
  /** Watching the current race as a spectator (no own racer; nothing is sent). */
  private _spectating = false;
  /** Set by stopSpectating until the next raceStart: snapshots of the race we stopped watching are dropped. */
  private watchStopped = false;
  private connected = false;
  private closedFlag = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastRecv = 0;
  private debugSeq = 0;
  private readonly debugPending = new Map<
    number,
    { resolve: (r: DebugReply) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private connectSettle: {
    resolve: () => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  // time sync
  private readonly rttFilter = new RttFilter();
  private readonly interp = new InterpDelay();
  private get rtt(): number {
    return this.rttFilter.value(100);
  }
  private offset = 0; // serverTick = nowMs * TICK_RATE/1000 + offset
  private targetOffset = 0;
  private haveSync = false;
  private lastTickCall = 0;
  private syncEpoch = 0; // ignore pongs of pings sent before this local time

  // snapshots
  private snaps: NetSnapshot[] = [];
  /** Latest live damage board `[dealt, wrecks]` per racer (snapshot `stats`). */
  private liveStats: readonly (readonly [number, number])[] = [];
  /** Latest server-measured latency per racer (snapshot `lat`: ms, -1 bot, -2 left, -3 unknown). */
  private liveLat: readonly number[] = [];
  private recvTimes: number[] = [];

  // input
  private sampled: SampledInput[] = [];
  private nextInputTick = -1;
  private recent: NetInput[] = [];
  private leadBonus = 0;
  /** Input keys the prediction stepped on the repeated last input because they were late before they could be sent (v20 WP5). */
  private repeatedKeys = 0;
  private lateSeen = 0;
  private lastLateChange = 0;
  private lastDecay = 0;
  /** v21 WP1: how far the drawn own car is between its newest sampled key and the next (see inputClock.ts); 0 <= inputAcc < 1 after update(). */
  private inputAcc = 0;
  private lastUpdateMs = -1;
  /** The low-passed input-clock error the dilation is taken from. */
  private clockErrS = 0;

  constructor(private readonly opts: NetClientOptions) {
    this.now = opts.now ?? (() => Date.now());
  }

  // ------------------------------------------------------------------ ReplicaSource

  get racers(): readonly NetRacer[] {
    return this._racers;
  }
  get myIndex(): number {
    return this._myIndex;
  }
  get mapId(): string {
    return this._mapId;
  }
  /** v31: the race's world seed from `raceStart` (undefined: an older server). */
  get worldSeed(): number | undefined {
    return this._worldSeed;
  }
  get laps(): number {
    return this._laps;
  }
  serverTick(): number {
    const now = this.now();
    if (!this.haveSync) return this.snaps.length ? this.snaps[this.snaps.length - 1]!.tick : 0;
    if (this.awaitingStart) {
      // the server's loop has not started (it waits until every racer has loaded): its tick stands still, so does ours
      this.lastTickCall = now;
      return this.startTick;
    }
    const dt = Math.max(0, now - this.lastTickCall);
    this.lastTickCall = now;
    const maxStep = ((dt * TICK_RATE) / 1000) * SLEW_RATE;
    this.offset += Math.max(-maxStep, Math.min(maxStep, this.targetOffset - this.offset));
    return (now * TICK_RATE) / 1000 + this.offset;
  }
  snapshots(): readonly NetSnapshot[] {
    return this.snaps;
  }
  get predict(): boolean {
    return this.opts.predict === true;
  }
  /** Where between the newest two input ticks "now" is, at the last `update()` (the predicted car is drawn there). */
  get predictAlpha(): number {
    return this.alphaNow;
  }
  private alphaNow = 1;
  inputTickNow(): number | null {
    if (!this._racing || this._spectating || this.awaitingStart || this.nextInputTick < 0) return null;
    return this.nextInputTick - 1 + this.alphaNow;
  }
  /** raceStart's tick, and whether the server is still there: it starts ticking (the countdown) only once every racer
   *  reported ready, up to READY_TIMEOUT_MS later. Until a snapshot or pong shows a later tick the estimate stands still;
   *  an estimate that ran on with the wall clock would start the countdown up to a ping interval early on this client. */
  private startTick = 0;
  private awaitingStart = false;
  /** ReplicaSource.waitingForStart: the race was started but the server's loop is not running yet (players still loading). */
  get waitingForStart(): boolean {
    return this._racing && this.awaitingStart;
  }
  drainSampledInputs(out: SampledInput[]): void {
    for (const s of this.sampled) out.push(s);
    this.sampled.length = 0;
  }
  liveDamage(racer: number): { dealt: number; wrecks: number } {
    const s = this.liveStats[racer];
    return { dealt: s?.[0] ?? 0, wrecks: s?.[1] ?? 0 };
  }
  /** The server-measured latency code of `racer` (ms >= 0, -1 bot, -2 left, -3 unknown) from the snapshots' `lat`. */
  liveLatency(racer: number): number {
    return this.liveLat[racer] ?? -3;
  }
  interpDelayTicks(): number {
    return this.interp.current(this.now());
  }

  // ------------------------------------------------------------------ state

  get playerId(): PlayerId | null {
    return this._playerId;
  }
  get lobby(): LobbyInfo | null {
    return this._lobby;
  }
  get chatLines(): readonly ChatLine[] {
    return this._chat;
  }
  /** False once an older server answered our chat with badMessage (it does not know the message type). */
  get chatSupported(): boolean {
    return this._chatSupported;
  }
  /** Date.now() of the last `chatRate` error, 0 = never. */
  get chatRateLimitedAt(): number {
    return this._chatRateAt;
  }
  get isHost(): boolean {
    return this._lobby !== null && this._playerId !== null && this._lobby.hostId === this._playerId;
  }
  get lastResult(): RaceResult | null {
    return this._result;
  }
  /** This client watches the current race as a spectator (no own racer, myIndex -1). */
  get spectating(): boolean {
    return this._spectating;
  }
  get isConnected(): boolean {
    return this.connected && !this.closedFlag;
  }

  on<K extends keyof NetClientEvents>(event: K, cb: (e: NetClientEvents[K]) => void): () => void {
    this.listeners[event].add(cb);
    return () => this.listeners[event].delete(cb);
  }

  private emit<K extends keyof NetClientEvents>(event: K, payload: NetClientEvents[K]): void {
    for (const cb of [...this.listeners[event]]) cb(payload);
  }

  stats(): NetStats {
    const now = this.now();
    const recent = this.recvTimes.filter((t) => now - t <= 2000);
    const interpDelay = this.haveSync ? this.interp.current(now) : INTERP_DELAY_TICKS;
    const lead = this.opts.predict ? Math.round(this.leadFractional()) : this.leadTicks();
    return {
      rttMs: this.rtt,
      interpDelay,
      inputDelayMs: estimatedInputDelayMs(lead, interpDelay),
      lead,
      leadBonus: this.leadBonus,
      late: this.lateSeen,
      repeated: this.repeatedKeys,
      snapshotsPerSec: recent.length / 2,
      serverTick: this.haveSync ? this.serverTick() : 0,
      buffered: this.snaps.length,
    };
  }

  // ------------------------------------------------------------------ connection

  /** Opens the connection; resolves once the server has welcomed us and sent the first lobby state. */
  connect(
    url: string,
    name: string,
    car?: { carClass: CarClassId; color: readonly [number, number, number]; look?: CarLook },
    av?: string,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let transport: Transport;
      try {
        transport = this.opts.createTransport(url);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      this.transport = transport;
      const timer = setTimeout(() => this.fail("Connection timed out"), CONNECT_TIMEOUT_MS);
      this.connectSettle = { resolve, reject, timer };
      transport.onOpen(() => {
        this.connected = true;
        this.lastRecv = this.now();
        this.rawSend(
          car
            ? {
                type: "hello",
                version: PROTOCOL_VERSION,
                name,
                carClass: car.carClass,
                color: [...(car.look?.paint ?? car.color)],
                ...(car.look ? { look: lookToWire(car.look) } : {}),
                ...(av ? { av } : {}),
              }
            : { type: "hello", version: PROTOCOL_VERSION, name, ...(av ? { av } : {}) },
        );
        this.startPings();
      });
      transport.onMessage((text) => this.onText(text));
      transport.onClose(() =>
        this.handleClosed(this.connectSettle ? "Could not connect to the server" : "Connection to the server lost"),
      );
    });
  }

  /** Politely leaves and closes (no `close` event). */
  leave(): void {
    if (this.closedFlag) return;
    if (this.connected) this.rawSend({ type: "leave" });
    this.teardown();
    // a connect still waiting for the welcome would never settle (the closed flag swallows the transport's close)
    const pending = this.connectSettle;
    if (pending) {
      this.connectSettle = null;
      pending.reject(new Error(CONNECT_CANCELLED));
    }
    this.transport?.close();
  }

  setLobby(mapId: string, laps: number): void {
    this.rawSend({ type: "lobby", mapId, laps });
  }
  /** Lobby only: change this player's class and paint (the server answers with the updated lobby, or `raceRunning`). */
  setCar(carClass: CarClassId, look: CarLook): void {
    this.rawSend({ type: "car", carClass, color: [...look.paint], look: lookToWire(look) });
  }
  /** Changes this player's avatar (any phase; the server answers with the updated lobby). */
  setAvatar(av: string): void {
    this.rawSend({ type: "setAvatar", av });
  }
  /** Host, lobby only: keep `count` AI bots at `difficulty` (the server clamps the count to the free seats). */
  setBots(count: number, difficulty: BotDifficulty): void {
    this.rawSend({ type: "setBots", count, difficulty });
  }
  /** Host, lobby only: hand the host role to another human player (the server confirms with a lobby update). */
  giveHost(playerId: PlayerId): void {
    this.rawSend({ type: "giveHost", playerId });
  }
  /** v30: send a chat line (the server cleans, rate limits and broadcasts it; it comes back as a `chat` event). */
  sendChat(text: string): void {
    if (!this._chatSupported) return;
    this.chatSent++;
    this.rawSend({ type: "chat", t: text });
  }
  /** v30: vote for the next map (null: remove the vote). The lobby update shows it. */
  vote(mapId: string | null): void {
    this.rawSend({ type: "vote", mapId });
  }
  start(): void {
    this.rawSend({ type: "start" });
  }
  /** v0.48, host: end the running race now when only bots are still racing (ignored otherwise). */
  endRace(): void {
    this.rawSend({ type: "endRace" });
  }
  /** v0.48, host: stop the automatic start of the next race. */
  cancelNextRace(): void {
    this.rawSend({ type: "cancelNextRace" });
  }
  /** v0.48: performance.now() at which the server starts the next race by itself; null: no automatic start. */
  get nextRaceAt(): number | null {
    return this._nextRaceAt;
  }
  /** Lobby, while a race runs that we are not in: watch it (`raceStart` with `spectate` follows, or error noRace). */
  spectate(): void {
    this.rawSend({ type: "spectate", on: true });
  }
  /** Stop watching the race: the server sends nothing more of it; the local race state is dropped at once. */
  stopSpectating(): void {
    if (this._spectating) this.rawSend({ type: "spectate", on: false });
    this.endRaceState();
  }
  /** The race scene is loaded: the server starts the countdown once every racer is ready. */
  ready(): void {
    this.rawSend({ type: "ready" });
  }

  /** Sandbox: sends a debug command to a `--debug` server and resolves with its reply (or rejects on timeout/close).
   *  A server without --debug (or a non-loopback client) treats it as a violation and drops us. */
  debug(cmd: DebugCommand, timeoutMs = 5000, at?: number): Promise<DebugReply> {
    return new Promise<DebugReply>((resolve, reject) => {
      if (this.closedFlag || !this.connected) {
        reject(new Error("not connected"));
        return;
      }
      const id = ++this.debugSeq;
      const timer = setTimeout(() => {
        this.debugPending.delete(id);
        reject(new Error(`debug ${cmd.do}: no reply from the server`));
      }, timeoutMs);
      this.debugPending.set(id, { resolve, reject, timer });
      this.rawSend(at === undefined ? { type: "debug", id, cmd } : { type: "debug", id, cmd, at });
    });
  }

  private fail(reason: string): void {
    if (this.closedFlag) return;
    this.transport?.close();
    this.handleClosed(reason);
  }

  private handleClosed(reason: string): void {
    if (this.closedFlag) return;
    this.teardown();
    const settle = this.connectSettle;
    if (settle) {
      clearTimeout(settle.timer);
      this.connectSettle = null;
      settle.reject(new Error(this.fatalMessage ?? reason));
      return;
    }
    this.emit("close", { reason: this.fatalMessage ?? reason });
  }

  private fatalMessage: string | null = null;

  private teardown(): void {
    this.closedFlag = true;
    this.connected = false;
    this._racing = false;
    this._spectating = false;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    const settle = this.connectSettle;
    if (settle) clearTimeout(settle.timer);
    for (const p of this.debugPending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("connection closed"));
    }
    this.debugPending.clear();
  }

  private rawSend(msg: ClientMessage): void {
    if (this.closedFlag || !this.transport) return;
    this.transport.send(encode(msg));
  }

  // ------------------------------------------------------------------ incoming

  private onText(text: string): void {
    if (this.closedFlag) return;
    const now = this.now();
    this.lastRecv = now;
    const msg = decode(text);
    if (!msg) return;
    switch (msg.type) {
      case "welcome": {
        const id = msg["playerId"];
        if (typeof id === "number") this._playerId = id;
        break;
      }
      case "lobby": {
        // the menu indexes the rows (class names, paint): any server may be on the other end, so never trust the shape
        const lobby = sanitizeLobby(msg);
        if (!lobby) return;
        this._lobby = lobby;
        this._nextRaceAt = lobby.nextRace ? performance.now() + lobby.nextRace.inMs : null;
        if (lobby.phase === "lobby") {
          this._racing = false;
          this._spectating = false;
        }
        const settle = this.connectSettle;
        if (settle) {
          clearTimeout(settle.timer);
          this.connectSettle = null;
          settle.resolve();
        }
        this.emit("lobby", this._lobby);
        break;
      }
      case "chat": {
        const line = sanitizeChatLine(msg["line"]);
        if (line) this.addChat([line]);
        break;
      }
      case "chatHistory":
        this.addChat(sanitizeChatHistory(msg));
        break;
      case "raceStart": {
        // the replica builds a car per racer and indexes them: never trust a class, colour or index from the wire
        const start = sanitizeRaceStart(msg);
        if (start) this.onRaceStart(start, now);
        break;
      }
      case "snapshot":
        if (this.watchStopped) return; // we stopped watching: the ones still in flight are not ours
        this.onSnapshot(msg as unknown as NetSnapshot, now);
        break;
      case "result": {
        const result = sanitizeRaceResult(msg["result"]);
        if (!result) return;
        this._racing = false;
        this._result = result;
        this.emit("result", result);
        break;
      }
      case "debugResult": {
        const id = msg["id"];
        const p = typeof id === "number" ? this.debugPending.get(id) : undefined;
        if (typeof id === "number" && p) {
          this.debugPending.delete(id);
          clearTimeout(p.timer);
          p.resolve(msg as unknown as DebugReply);
        }
        break;
      }
      case "pong":
        this.onPong(msg["t"], msg["tick"], now);
        break;
      case "sping": {
        // the server measures our latency: echo at once (nothing else is queued ahead of this on the client)
        const t = msg["t"];
        if (typeof t === "number" && Number.isFinite(t)) this.rawSend({ type: "spong", t });
        break;
      }
      case "error": {
        const code = msg["code"] as ErrorCode;
        const message = typeof msg["message"] === "string" ? msg["message"] : String(code);
        const fatal = FATAL.has(code);
        if (code === "chatRate") this._chatRateAt = Date.now();
        else if (code === "badMessage" && this.chatSent > 0 && !this.chatSeen) this._chatSupported = false;
        if (fatal) this.fatalMessage = message;
        this.emit("error", { code, message, fatal });
        if (fatal) this.fail(message);
        break;
      }
    }
  }

  private addChat(lines: ChatLine[]): void {
    let changed = false;
    for (const l of lines) {
      if (this._chat.some((x) => x.id === l.id)) continue;
      this._chat.push(l);
      changed = true;
    }
    if (!changed) return;
    this.chatSeen = true;
    this._chat.sort((a, b) => a.id - b.id);
    if (this._chat.length > CHAT_KEEP) this._chat.splice(0, this._chat.length - CHAT_KEEP);
    this.emit("chat", null);
  }

  private onRaceStart(msg: RaceStartInfo, now: number): void {
    this._racers = msg.racers;
    // a spectator has no racer (its player id is in no racer entry anyway; the flag makes it explicit)
    this._spectating = msg.spectate === true;
    this.watchStopped = false;
    this._myIndex = this._spectating ? -1 : msg.racers.findIndex((r) => r.playerId === this._playerId);
    this._mapId = msg.mapId;
    this._worldSeed = msg.worldSeed;
    this._laps = msg.laps;
    this._result = null;
    this.snaps = [];
    this.liveStats = [];
    this.liveLat = [];
    this.recvTimes = [];
    this.recent = [];
    this.sampled = [];
    this.nextInputTick = -1;
    this.interp.reset();
    this.leadBonus = 0;
    this.lateSeen = 0;
    this.repeatedKeys = 0;
    this._racing = true;
    // Provisional sync: the race is at startTick now; pongs sent after this moment refine it.
    this.syncEpoch = now;
    this.syncedByPong = false;
    this.haveSync = true;
    this.lastTickCall = now;
    this.offset = this.targetOffset = msg.startTick - (now * TICK_RATE) / 1000;
    this.startTick = msg.startTick;
    this.awaitingStart = true;
    this.rawSend({ type: "ping", t: now });
    this.emit("raceStart", { mapId: msg.mapId, laps: msg.laps, spectate: this._spectating });
  }

  /** Forgets the current race (a spectator going back to the lobby): no snapshots, no input, myIndex -1. */
  private endRaceState(): void {
    this._racing = false;
    this._spectating = false;
    this.watchStopped = true;
    this._myIndex = -1;
    this.snaps = [];
    this.liveStats = [];
    this.liveLat = [];
    this.recent = [];
    this.sampled = [];
    this.nextInputTick = -1;
  }

  private onSnapshot(s: NetSnapshot, now: number): void {
    const last = this.snaps[this.snaps.length - 1];
    if (last && s.tick <= last.tick) return;
    // hazards come from our own server; still never trust the shape of a list the replica indexes into
    s.hazards = Array.isArray(s.hazards) ? s.hazards.filter(isNetHazard) : [];
    s.holes = Array.isArray(s.holes) ? s.holes.filter(isNetHole) : [];
    if (s.rocks !== undefined) {
      const ok = Array.isArray(s.rocks) ? s.rocks.filter(isNetRock) : [];
      if (ok.length > 0) s.rocks = ok;
      else delete s.rocks;
    }
    // v23 lists (additive: absent while empty, and from a server that predates them): malformed entries are dropped, never indexed
    if (s.tethers !== undefined) {
      const ok = Array.isArray(s.tethers) ? s.tethers.filter(isNetTether) : [];
      if (ok.length > 0) s.tethers = ok;
      else delete s.tethers;
    }
    if (s.smoke !== undefined) {
      const ok = Array.isArray(s.smoke) ? s.smoke.filter(isNetSmoke) : [];
      if (ok.length > 0) s.smoke = ok;
      else delete s.smoke;
    }
    if (s.phases !== undefined) {
      const ok = Array.isArray(s.phases)
        ? s.phases.filter((p): p is string => typeof p === "string" && p.length < 64)
        : [];
      if (ok.length > 0) s.phases = ok.slice(0, 32);
      else delete s.phases;
    }
    if (s.chains !== undefined) {
      const ok = Array.isArray(s.chains) ? s.chains.filter(isNetChain) : [];
      if (ok.length > 0) s.chains = ok;
      else delete s.chains;
    }
    if (Array.isArray(s.cars)) for (const c of s.cars) if (c.wr !== undefined && !isNetWrap(c.wr)) delete c.wr;
    if (Array.isArray(s.events)) {
      const okEvent = (e: unknown): boolean => isNetEventV23(e) && isNetKillEvent(e);
      if (!s.events.every(okEvent)) s.events = s.events.filter(okEvent);
    } else s.events = [];
    if (s.me !== undefined && !isNetMe(s.me)) delete s.me; // the prediction restores a car from it: never trust the shape
    if (Array.isArray(s.stats)) {
      if (s.stats.every((p) => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])))
        this.liveStats = s.stats;
      else delete s.stats;
    }
    if (Array.isArray(s.lat)) {
      if (s.lat.every((v) => typeof v === "number" && Number.isFinite(v))) this.liveLat = s.lat;
      else delete s.lat;
    }
    this.snaps.push(s);
    this.recvTimes.push(now);
    if (this.recvTimes.length > 120) this.recvTimes.splice(0, this.recvTimes.length - 120);
    const minTick = s.tick - SNAPSHOT_KEEP_TICKS;
    let drop = 0;
    while (drop < this.snaps.length - 1 && this.snaps[drop]!.tick < minTick) drop++;
    if (drop) this.snaps.splice(0, drop);
    // The server cannot be behind a state it already produced: hard floor on the estimate.
    if (this.awaitingStart && s.tick > this.startTick) {
      // The server's loop runs: this snapshot left it about half a round trip ago. The next pong (asked for now; older ones
      // still in flight carry the standing tick and are dropped) sets the estimate exactly.
      this.awaitingStart = false;
      this.haveSync = true;
      this.lastTickCall = now;
      this.offset = this.targetOffset = s.tick + ((this.rtt / 2) * TICK_RATE) / 1000 - (now * TICK_RATE) / 1000;
      this.syncEpoch = now;
      this.syncedByPong = false;
      this.rawSend({ type: "ping", t: now });
    } else if (!this.haveSync) {
      this.haveSync = true;
      this.lastTickCall = now;
      this.offset = this.targetOffset = s.tick - (now * TICK_RATE) / 1000;
    } else {
      const floor = s.tick - (now * TICK_RATE) / 1000;
      if (this.targetOffset < floor) this.targetOffset = floor;
      if (this.offset < floor) this.offset = floor;
    }
    this.interp.onSnapshot(s.tick, (now * TICK_RATE) / 1000 + this.offset, now);
    // late inputs -> raise the lead
    // (v21 WP1: not while the input clock is still catching up to the lead it already asked for: those late inputs are the
    // old lead's, and counting them again would stack bonus on bonus while the dilation closes the gap)
    if (s.ack.late > this.lateSeen && !(this.opts.predict && this.clockErrS > 1)) {
      this.leadBonus = Math.min(MAX_LEAD_BONUS, this.leadBonus + Math.min(4, s.ack.late - this.lateSeen) + 1);
      this.lastLateChange = now;
    }
    this.lateSeen = s.ack.late;
  }

  private onPong(t: unknown, tick: unknown, now: number): void {
    if (typeof t !== "number" || typeof tick !== "number") return;
    if (t < this.syncEpoch) return;
    const rtt = Math.max(0, now - t);
    this.rttFilter.add(rtt, now);
    // A tick behind a state we already hold is not this race's clock (messages arrive in order): once the race is over
    // the server answers with tick 0, and following it would rewind the replica behind the results. Only the RTT is news.
    const newest = this.snaps[this.snaps.length - 1];
    if (newest && tick < newest.tick - SNAPSHOT_EVERY) return;
    // server tick at receipt ≈ pong.tick + half the RTT
    const sampleOffset = tick + ((rtt / 2) * TICK_RATE) / 1000 - (now * TICK_RATE) / 1000;
    if (this.awaitingStart) {
      if (tick <= this.startTick) return; // still waiting for the other racers: only the RTT is news
      this.awaitingStart = false;
      this.syncedByPong = false;
    }
    if (!this.syncedByPong) {
      this.syncedByPong = true;
      this.offset = this.targetOffset = sampleOffset;
      this.lastTickCall = now;
      this.haveSync = true;
      return;
    }
    // spiky samples (RTT well above the smoothed value) count less
    const w = rtt > this.rtt * 1.5 + 10 ? 0.05 : 0.25;
    const err = sampleOffset - this.targetOffset;
    if (Math.abs(err) > JUMP_TICKS) {
      this.targetOffset = this.offset = sampleOffset;
      this.lastTickCall = now;
    } else {
      this.targetOffset += err * w;
    }
    // never below the newest snapshot
    if (newest) {
      const floor = newest.tick - (now * TICK_RATE) / 1000;
      if (this.targetOffset < floor) this.targetOffset = floor;
      if (this.offset < floor) this.offset = floor;
    }
  }

  private syncedByPong = false;

  private startPings(): void {
    const ping = (): void => {
      const now = this.now();
      if (now - this.lastRecv > TIMEOUT_MS) {
        this.fail("Connection to the server timed out");
        return;
      }
      this.rawSend({ type: "ping", t: now });
    };
    ping();
    this.pingTimer = setInterval(ping, PING_INTERVAL_MS);
  }

  // ------------------------------------------------------------------ input

  /** Input lead in ticks: half the RTT + margin + the late-input bonus, capped below the server's accepted future
   *  window (a stalled link must not push inputs out of the window, where the server drops them all). */
  private leadTicks(): number {
    const margin = 2 + (this.opts.predict ? TUNING.net.prediction.leadMarginBonus : 0);
    const lead = Math.ceil(((this.rtt / 2) * TICK_RATE) / 1000) + margin + this.leadBonus;
    return Math.min(lead, INPUT_FUTURE_WINDOW - 2);
  }

  /** The same lead without the rounding up (v21 WP1: the input clock holds it by time dilation, so it need not be whole). */
  private leadFractional(): number {
    const c = TUNING.net.prediction.clock;
    const margin = 2 + TUNING.net.prediction.leadMarginBonus;
    const lead = ((this.rtt / 2) * TICK_RATE) / 1000 + margin + this.leadBonus + c.leadSlack;
    return Math.min(lead, INPUT_FUTURE_WINDOW - 2);
  }

  /** Samples key `nextInputTick` and moves on: a fresh input, or the repeat of the last one for a key the server has already run
   *  (`lateBelow`: nothing is sent for it). Returns whether something is to be sent. */
  private sampleKey(lateBelow: number): boolean {
    if (this.nextInputTick < lateBelow && this.recent.length > 0) {
      const prev = this.recent[this.recent.length - 1]!;
      this.sampled.push({ tick: this.nextInputTick, input: fromNetInput(prev) });
      this.nextInputTick++;
      this.repeatedKeys++;
      return false;
    }
    const wire = toNetInput(this.nextInputTick, this.opts.inputSource(this.nextInputTick));
    this.recent.push(wire);
    // what the server will run is the wire form (rounded, as parsed): the prediction steps exactly that
    this.sampled.push({ tick: wire.tick, input: fromNetInput(wire) });
    this.nextInputTick++;
    return true;
  }

  private flushInputs(): void {
    if (this.sampled.length > MAX_SAMPLED) this.sampled.splice(0, this.sampled.length - MAX_SAMPLED);
    if (this.recent.length > INPUT_REDUNDANCY) this.recent.splice(0, this.recent.length - INPUT_REDUNDANCY);
    this.rawSend({ type: "input", inputs: this.recent });
  }

  /**
   * Call every rendered frame: samples and sends the inputs of every tick that became due.
   *
   * Predicting clients (v21 WP1) pass the frame's dt (the App's FrameClock dt, the one the session and camera use; without it the
   * wall time since the last call): the input ticks run off a fixed-step accumulator fed by it, at a rate within a few percent of
   * real time that moves the car's input position to `serverTick + lead` (src/net/inputClock.ts). A stall or the first frame jumps.
   * Other clients keep the v20 behaviour: every key up to `floor(serverTick + lead)`.
   */
  update(dt?: number): void {
    // a spectator drives nothing: no input at all (the server would ignore it)
    // (nor before the server's loop runs: there is no tick to be ahead of yet, and the countdown takes no input)
    if (!this._racing || this._spectating || !this.connected || !this.haveSync || this.awaitingStart) return;
    const now = this.now();
    if (this.leadBonus > 0 && now - this.lastLateChange > 5000 && now - this.lastDecay > 2000) {
      this.leadBonus--;
      this.lastDecay = now;
    }
    const st = this.serverTick();
    // Keys the server will already have run when a message sent now reaches it (a stalled tab, a long frame) are late whatever
    // we send: it repeats the last input it got. The prediction steps that repeat for them instead of a fresh sample, and
    // nothing is sent for them (v20 WP5).
    const lateBelow = this.opts.predict ? firstReachableKey(st, this.rtt, TICK_RATE) : -1;
    let sent = false;
    if (this.opts.predict) {
      const wall = this.lastUpdateMs < 0 ? 0 : (now - this.lastUpdateMs) / 1000;
      this.lastUpdateMs = now;
      const step = dt !== undefined && Number.isFinite(dt) && dt >= 0 ? dt : Math.min(0.1, wall);
      const clock = TUNING.net.prediction.clock;
      const desired = st + this.leadFractional();
      const dtTicks = step * TICK_RATE;
      if (this.nextInputTick < 0) {
        // the first frame: start at the desired position (the key it is in is sampled below), no time passes
        this.nextInputTick = Math.floor(desired);
        this.inputAcc = 1 + (desired - Math.floor(desired));
      } else {
        const err = clockError(desired, this.nextInputTick, this.inputAcc, dtTicks);
        // a stall is judged by the real time since the last call: the frame dt is clamped (0.1 s in the app), which would leave a
        // 200-300 ms stall just under the jump threshold, to be closed at 5% dilation over seconds with every input late
        const mode = clockMode(err, Math.max(dtTicks, wall * TICK_RATE), clock);
        if (mode === "run") {
          this.clockErrS = smoothClockError(this.clockErrS, err, step, clock);
          this.inputAcc += dtTicks * clockRate(this.clockErrS, clock);
        } else if (mode === "catchUp") {
          this.clockErrS = 0;
          // a stall: every key up to the desired position at once, as in v20; one that is far beyond the window starts over
          const target = Math.floor(desired);
          if (target - this.nextInputTick > 30) this.nextInputTick = target;
          const due = target + 1 - this.nextInputTick;
          if (due > 0) this.inputAcc = due + (desired - target);
        }
        // "hold": so far ahead that the keys would fall out of the server's future window: nothing until its time has caught up
      }
      while (this.inputAcc >= 1) {
        this.inputAcc -= 1;
        if (this.sampleKey(lateBelow)) sent = true;
      }
      this.alphaNow = this.inputAcc;
    } else {
      const target = Math.floor(st + this.leadTicks());
      this.alphaNow = st - Math.floor(st); // the lead is whole ticks: this is where the newest sampled tick is "now"
      if (this.nextInputTick < 0 || target - this.nextInputTick > 30) this.nextInputTick = target;
      while (this.nextInputTick <= target) if (this.sampleKey(lateBelow)) sent = true;
    }
    if (sent) this.flushInputs();
  }
}
