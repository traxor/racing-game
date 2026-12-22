/// <reference types="node" />
// GameServer: transport-agnostic room logic (one room per process). Connections arrive as WsConnection; the lobby,
// host rules, violations and race start/end live here, the race itself in ServerRace.
import { isBotDifficulty } from "../ai/types";
import { avatarForName, isAvatarId } from "../race/avatars";
import { defaultCarLook, defaultLookWire, lookToWire } from "../vehicle/carLook";
import type { CarLookWire } from "../vehicle/carLook";
import type { BotDifficulty } from "../ai/types";
import { mulberry32 } from "../core/rng";
import { buildBotRacers } from "../race/botField";
import { pickDriverName } from "../race/drivers";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { DEFAULT_MAP_ID, MAPS, getMap, isDevMap } from "../maps";
import {
  MAX_PLAYERS,
  MAX_VIOLATIONS,
  MIN_PLAYERS_TO_START,
  PROTOCOL_VERSION,
  SNAPSHOT_EVERY,
  SPECTATE_REQUESTS_PER_SECOND,
  TICK_RATE,
  encode,
} from "../net/protocol";
import type { ClientMessage, ErrorCode, LobbyInfo, LobbyPlayer, PlayerId, ServerMessage } from "../net/protocol";
import { DEFAULT_CAR_COLOR, PAINT_SWATCHES } from "../vehicle/paintSwatches";
import { DEFAULT_CAR_CLASS } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { BotClient } from "../net/testing/BotClient";
import { linkOptsFrom } from "../net/testing/LatentSocket";
import type { DebugCommand, NetProbe, ScenarioProbe, ServerProbe } from "../sandbox/scenario";
import type { IdleRetireLimits } from "../race/activity";
import { LAT_LEFT, PING_TIMEOUT_MS, PingTracker, SPING_INTERVAL_MS } from "./pingTracker";
import { FINISH_LINGER_MS, MAX_BUFFERED_BYTES, ServerRace } from "./ServerRace";
import { NextRacePlan, anyonePresent, nextRaceDelayMs } from "./nextRace";
import { TUNING } from "../config/tuning";
import type { ServerRacePlayer } from "./ServerRace";
import { ChatHistory, ChatRateLimiter, cleanChatText } from "./chat";
import { isLoopback } from "./clientAddress";
import { MessageBucket } from "./messageBucket";
import { parseClientMessage } from "./validate";
import type { WsConnection } from "./wsServer";

/** Car changes accepted per second and player (spam guard: each one is broadcast to the whole room). */
const MAX_CAR_CHANGES_PER_SECOND = 5;

/** setBots messages accepted per second and player (spam guard: each change is broadcast to the whole room). */
const MAX_BOT_CHANGES_PER_SECOND = 5;

/** giveHost messages accepted per second and player (spam guard: two players could pass the role back and forth). */
const MAX_HOST_GIVES_PER_SECOND = 2;

/** Votes that change a player's vote accepted per second and player (spam guard: each one is broadcast to the whole room;
 *  a person clicking through the track rail does about 2 a second). */
const MAX_VOTES_PER_SECOND = 5;

/** Host `lobby` messages (map, laps) accepted per second (spam guard: each one is broadcast to the whole room). */
const MAX_LOBBY_CHANGES_PER_SECOND = 8;

/** A lobby broadcast follows when a client's latency moved this much (ms) since the last one. */
const LOBBY_PING_STEP_MS = 40;

/** A connection that never says hello is dropped after this long. */
const HELLO_TIMEOUT_MS = 10_000;

/** Maps the lobby may pick: the menu maps, plus the dev maps on a server that allows them; never the tutorial map
 *  (validate.ts only checks that the id exists), never an arena (a client gets no arena rules or HUD online). */
export function lobbyMapAllowed(mapId: string, devMaps: boolean): boolean {
  if (getMap(mapId)?.arena) return false;
  return MAPS.some((m) => m.id === mapId) || (devMaps && isDevMap(mapId));
}

/** A server-side AI bot seat: no socket, driven by the race session. Lives in the lobby between races. */
interface BotSeat {
  id: PlayerId;
  name: string;
  carClass: CarClassId;
  color: [number, number, number];
  /** v37: the rest of the bot's look (finish, second colour, livery ...). */
  look: CarLookWire;
  /** The bot's avatar (`avatarForName`). */
  av: string;
  difficulty: BotDifficulty;
}

interface Client {
  conn: WsConnection;
  /** Set by hello. */
  id: PlayerId | null;
  name: string;
  carClass: CarClassId;
  color: [number, number, number];
  /** v37: the rest of the look (clamped on the way in). */
  look: CarLookWire;
  /** The chosen avatar id (null: the avatar of the name). */
  av: string | null;
  /** performance.now() of recent accepted car changes (spam guard). */
  carChangeTimes: number[];
  /** performance.now() of recent setBots messages (spam guard). */
  botChangeTimes: number[];
  /** performance.now() of recent giveHost messages (spam guard). */
  hostGiveTimes: number[];
  violations: number;
  /** Server-measured latency (sping / spong). */
  pings: PingTracker;
  /** The `rttMs` this client last had in a lobby broadcast (a new broadcast follows a big change, see pingTick). */
  lobbyRtt: number | null;
  /** Racing in the current race. */
  inRace: boolean;
  /** Watching the running race as a spectator (a late joiner; protocol `spectate`). Never also `inRace` during it. */
  spectating: boolean;
  /** performance.now() of recent spectate messages (spam guard). */
  spectateTimes: number[];
  /** performance.now() of recent votes / host `lobby` messages (spam guards). */
  voteTimes: number[];
  lobbyTimes: number[];
  /** Overall message budget, checked before a message is parsed. */
  bucket: MessageBucket;
  /** Chat token bucket (v30) and the map this player voted for (cleared when a race starts). */
  chatLimit: ChatRateLimiter;
  vote: string | null;
  closed: boolean;
  /** A server-spawned debug bot (never the host while a human is around). */
  isBot: boolean;
  /** Being dropped (not keeping up): nothing more is sent. */
  dropping: boolean;
  helloTimer: ReturnType<typeof setTimeout> | null;
}

export interface GameServerOptions {
  engine: AbstractEngine;
  wasmBinary: ArrayBuffer;
  log?: (msg: string) => void;
  /** Fixed start-grid seed for every race (scenarios); absent = a random one per race. */
  gridSeed?: number;
  /** Tests (netsim): one seed for all the server's own randomness, so a scenario sets up the same race every run: the bot
   *  seats' deal, and per race (the n-th race of this server: seed + n) the start grid (unless `gridSeed`) and the item
   *  sequence. Absent = random (production). */
  seed?: number;
  /** Record applied inputs of every race (netsim). */
  recordInputs?: boolean;
  /** Called when a race ended (finished or aborted), before the lobby is announced. */
  onRaceEnd?: (race: ServerRace) => void;
  /** Passed through to ServerRace (tick monitoring in tests). */
  onTick?: (tick: number, nowMs: number) => void;
  /** Accept the debug channel (protocol "debug" messages, sandbox/tests), from trusted peers only. Off in production. */
  debug?: boolean;
  /** Allow dev maps (test oval, city test maps) in the lobby. Default: same as `debug`; netsim rigs force it on. */
  devMaps?: boolean;
  /** Which peers may use the debug channel when it is on. Default: loopback addresses only. Injectable for tests. */
  trust?: (remoteAddress: string | undefined) => boolean;
  /** The URL server-spawned debug bots connect to (this server's own listener). */
  botUrl?: () => string;
  /** A client that answers no ping for this long is dropped (default PING_TIMEOUT_MS). Also settable on the instance
   *  (`pingTimeoutMs`) for tests. */
  pingTimeoutMs?: number;
  /** The activity rule's limits for the races (an idle or stalled human is retired, DNF): default TUNING.race.idle via
   *  ServerRace, null = off. Also settable on the instance (`idleRetire`) for tests. */
  idleRetire?: IdleRetireLimits | null;
  /** v0.48: seconds of lobby countdown before the next race starts by itself after a race. Absent = TUNING.race.nextRaceSeconds,
   *  0 = off (the host starts every race). */
  nextRaceS?: number;
  /** v0.48: how long the clients show the results before they are back in the lobby (the countdown starts after it).
   *  Absent = TUNING.race.resultsToLobbySeconds. */
  resultsToLobbySeconds?: number;
  /** v0.48: a race with bots lasts until the bots are done too (default true; tests may turn it off). */
  waitForBots?: boolean;
}

export { isLoopback };

type DebugReply = { ok: boolean; error?: string; probe?: ScenarioProbe };
const fail = (error: string): DebugReply => ({ ok: false, error });
const OK: DebugReply = { ok: true };

export class GameServer {
  private readonly clients: Client[] = [];
  private nextPlayerId = 1;
  /** Lobby chat lines (v30). */
  private readonly chat = new ChatHistory();
  private hostId: PlayerId = 0;
  private mapId: string = DEFAULT_MAP_ID;
  private laps: number = getMap(DEFAULT_MAP_ID)!.defaultLaps;
  private race: ServerRace | null = null;
  private starting = false;
  private closedDown = false;
  /** v0.48: the automatic start of the next race (lobby countdown) and its timer. */
  private readonly nextRace = new NextRacePlan();
  /** The host who pressed End race in the current race, for the away rule of the next one. */
  private endedBy: PlayerId | null = null;
  private nextRaceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Totals for tests/monitoring. */
  kickedCount = 0;
  /** Every violation counted so far, all clients (tests). */
  violationCount = 0;
  /** Bytes (characters) of the last snapshot message sent. */
  lastSnapshotBytes = 0;
  /** Players dropped by the server (kicked, or not keeping up). */
  private readonly droppedIds = new Set<PlayerId>();
  /** Debug bots spawned through the debug channel, by name. */
  private readonly bots = new Map<string, BotClient>();
  private readonly pendingBots = new Set<string>();
  /** Server-side AI bot seats (setBots), in seat order; humans always win a seat (see onHello). */
  private botSeats: BotSeat[] = [];
  /** Seed of the bot seats' name/class/paint deal (server-only randomness). */
  private readonly botSeed: number;
  /** Races started (the `seed` option's per-race offset). */
  private racesStarted = 0;

  private pingTimer: ReturnType<typeof setInterval> | null = null;
  /** Ping timeout in ms (GameServerOptions.pingTimeoutMs; netsim lowers it on a running server). */
  pingTimeoutMs: number;
  /** Activity rule limits of the next race; undefined = TUNING.race.idle, null = off (netsim shortens or disables it). */
  idleRetire: IdleRetireLimits | null | undefined;
  /** Clients dropped for answering no ping (tests). */
  pingTimeoutCount = 0;

  constructor(private readonly opts: GameServerOptions) {
    this.botSeed = opts.seed !== undefined ? opts.seed >>> 0 : Math.floor(Math.random() * 0x100000000);
    this.pingTimeoutMs = opts.pingTimeoutMs ?? PING_TIMEOUT_MS;
    this.idleRetire = opts.idleRetire;
    this.pingTimer = setInterval(() => {
      try {
        this.pingTick();
      } catch (e) {
        this.log(`ping tick threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      }
    }, SPING_INTERVAL_MS);
    this.pingTimer.unref();
  }

  /** Every second: a `sping` to each client that said hello (lobby and race). In the lobby, a changed latency is
   *  rebroadcast (the lobby list shows it), but only a big change or the first measurement, so the screen is not rebuilt for jitter. */
  private pingTick(): void {
    const now = performance.now();
    let lobbyChanged = false;
    for (const c of [...this.clients]) {
      if (c.id === null || c.closed || c.dropping) continue;
      if (c.pings.timedOut(now, this.pingTimeoutMs)) {
        // a dead or frozen connection: dropped through the normal close path (its racer retires, DNF)
        this.pingTimeoutCount++;
        this.droppedIds.add(c.id);
        this.log(`#${c.id} ${c.name} answered no ping for ${Math.round(this.pingTimeoutMs / 1000)} s, dropped`);
        this.error(c, "kicked", `no answer from your connection for ${Math.round(this.pingTimeoutMs / 1000)} s`);
        c.dropping = true;
        this.drop(c, 1001);
        continue;
      }
      const t = c.pings.issue(now);
      if (t !== null) this.send(c, { type: "sping", t });
      const rtt = c.pings.rtt(now);
      if (rtt !== null && (c.lobbyRtt === null || Math.abs(rtt - c.lobbyRtt) >= LOBBY_PING_STEP_MS))
        lobbyChanged = true;
    }
    if (lobbyChanged && this.phase === "lobby" && !this.closedDown) this.broadcastLobby();
  }

  /** The `lat` code of a connected human (ms, or LAT_UNKNOWN / LAT_LEFT): the server-measured round trip. */
  latencyOf(playerId: PlayerId): number {
    const c = this.clients.find((x) => x.id === playerId);
    if (!c || c.closed) return LAT_LEFT;
    return c.pings.latency(performance.now());
  }

  /** The race in progress (null in the lobby). */
  get currentRace(): ServerRace | null {
    return this.race;
  }
  get phase(): "lobby" | "race" {
    return this.race || this.starting ? "race" : "lobby";
  }

  private log(msg: string): void {
    this.opts.log?.(msg);
  }

  // ------------------------------------------------------------------ connections

  accept(conn: WsConnection): void {
    const c: Client = {
      conn,
      id: null,
      name: "",
      carClass: DEFAULT_CAR_CLASS,
      color: [...DEFAULT_CAR_COLOR],
      look: defaultLookWire(),
      av: null,
      carChangeTimes: [],
      botChangeTimes: [],
      hostGiveTimes: [],
      violations: 0,
      pings: new PingTracker(),
      lobbyRtt: null,
      inRace: false,
      spectating: false,
      spectateTimes: [],
      voteTimes: [],
      lobbyTimes: [],
      bucket: new MessageBucket(),
      chatLimit: new ChatRateLimiter(),
      vote: null,
      closed: false,
      isBot: false,
      dropping: false,
      helloTimer: null,
    };
    this.clients.push(c);
    c.helloTimer = setTimeout(() => {
      if (c.id === null) this.drop(c, 1008);
    }, HELLO_TIMEOUT_MS);
    c.helloTimer.unref();
    conn.onMessage((text) => this.guarded(c, "message", () => this.onMessage(c, text)));
    conn.onViolation((reason) => this.violation(c, reason));
    conn.onClose(() => this.guarded(c, "close", () => this.onClose(c)));
  }

  /** Runs one client's handler: a throw is logged with its stack and drops only that client (the process keeps every
   *  other session; a process-wide handler would keep running in an unknown state). */
  private guarded(c: Client, what: string, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.log(
        `#${c.id ?? "?"} ${what} handler threw, client dropped: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
      );
      try {
        c.dropping = true;
        this.drop(c, 1011);
      } catch {
        /* the connection is beyond saving; its socket error handler destroys it */
      }
    }
  }

  /** Disconnects everybody and stops the race. */
  close(): void {
    this.closedDown = true;
    this.clearNextRace();
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    for (const b of this.bots.values()) b.dispose();
    this.bots.clear();
    for (const c of [...this.clients]) c.conn.close(1001);
    this.race?.stop(true);
  }

  /** `text` = the message already encoded (a broadcast encodes once, not once per client). */
  private send(c: Client, msg: ServerMessage, text?: string): void {
    if (c.closed || c.dropping) return;
    if (c.conn.bufferedBytes > MAX_BUFFERED_BYTES) {
      c.dropping = true;
      this.log(`#${c.id ?? "?"} not keeping up, dropped`);
      if (c.id !== null) this.droppedIds.add(c.id);
      this.drop(c, 1013);
      return;
    }
    const out = text ?? encode(msg);
    if (msg.type === "snapshot") this.lastSnapshotBytes = out.length;
    c.conn.send(out);
  }

  private error(c: Client, code: ErrorCode, message: string): void {
    this.send(c, { type: "error", code, message });
  }

  private drop(c: Client, code = 1000): void {
    if (c.closed) return;
    c.conn.close(code);
  }

  private violation(c: Client, reason: string): void {
    if (c.closed) return;
    this.violationCount++;
    c.violations++;
    if (c.violations === 1 || c.violations % 10 === 0) this.log(`#${c.id ?? "?"} violation ${c.violations}: ${reason}`);
    if (c.violations > MAX_VIOLATIONS) {
      this.kickedCount++;
      if (c.id !== null) this.droppedIds.add(c.id);
      this.log(`#${c.id ?? "?"} kicked (${reason})`);
      this.error(c, "kicked", "too many invalid messages");
      this.drop(c, 1008);
    }
  }

  private onClose(c: Client): void {
    if (c.closed) return;
    c.closed = true;
    if (c.helloTimer) clearTimeout(c.helloTimer);
    const i = this.clients.indexOf(c);
    if (i >= 0) this.clients.splice(i, 1);
    if (c.id === null) return;
    this.log(`#${c.id} ${c.name} left`);
    this.race?.removePlayer(c.id);
    if (this.hostId === c.id) this.reassignHost();
    // the last human is gone: the debug protocol bots and the AI bot seats go with it
    if (!this.clients.some((x) => x.id !== null && !x.isBot)) {
      for (const b of this.bots.values()) b.disconnect();
      this.bots.clear();
      this.botSeats = [];
    }
    if (!this.closedDown) this.broadcastLobby();
  }

  private reassignHost(): void {
    const next = this.clients.find((x) => x.id !== null && !x.isBot);
    this.hostId = next?.id ?? 0;
    if (next) this.log(`#${next.id} ${next.name} is the host now`);
  }

  // ------------------------------------------------------------------ messages

  private onMessage(c: Client, text: string): void {
    // the budget comes first: a flood costs a token compare per message, not a JSON.parse and a reply
    if (!c.bucket.tryTake()) return this.violation(c, "message rate limit");
    const msg = parseClientMessage(text);
    if (!msg) return this.violation(c, "invalid message");
    if (c.id === null) {
      if (msg.type !== "hello") return this.violation(c, `"${msg.type}" before hello`);
      return this.onHello(c, msg);
    }
    switch (msg.type) {
      case "hello":
        return this.violation(c, "second hello");
      case "ping":
        return this.send(c, { type: "pong", t: msg.t, tick: this.race ? this.race.serverTickNow() : 0 });
      case "spong": {
        // only an echo of a ping in flight counts; one or two stray ones are ignored, repeated ones are a violation
        if (c.pings.accept(msg.t, performance.now()) === null && c.pings.flagged()) this.violation(c, "bogus spong");
        return;
      }
      case "leave":
        return this.drop(c, 1000);
      case "ready":
        if (this.race && c.inRace) this.race.markReady(c.id);
        return;
      case "input": {
        if (!this.race || !c.inRace) return;
        const res = this.race.pushInputs(c.id, msg.inputs);
        if (res.rateLimited) this.violation(c, "input rate limit");
        return;
      }
      case "debug":
        return this.onDebug(c, msg.id, msg.cmd, msg.at);
      case "car":
        return this.onCar(c, msg.carClass, msg.color, msg.look);
      case "setAvatar":
        return this.onSetAvatar(c, msg.av);
      case "setBots":
        return this.onSetBots(c, msg.count, msg.difficulty);
      case "giveHost":
        return this.onGiveHost(c, msg.playerId);
      case "spectate":
        return this.onSpectate(c, msg.on);
      case "chat":
        return this.onChat(c, msg.t);
      case "vote":
        return this.onVote(c, msg.mapId);
      case "endRace":
      case "cancelNextRace":
        if (c.id !== this.hostId) {
          this.error(c, "notHost", "only the host can do that");
          return this.violation(c, `non-host ${msg.type}`);
        }
        if (msg.type === "cancelNextRace") return this.cancelNextRace();
        if (this.phase !== "race" || !this.race) return this.error(c, "badMessage", "no race is running");
        if (this.race.endRace()) {
          this.endedBy = c.id;
          this.log(`#${c.id} ${c.name} ended the race`);
        }
        return;
      case "lobby":
      case "start":
        if (c.id !== this.hostId) {
          this.error(c, "notHost", "only the host can do that");
          return this.violation(c, `non-host ${msg.type}`);
        }
        if (this.phase === "race") return this.error(c, "raceRunning", "a race is running");
        if (msg.type === "lobby") {
          const now = performance.now();
          c.lobbyTimes = c.lobbyTimes.filter((t) => now - t < 1000);
          if (c.lobbyTimes.length >= MAX_LOBBY_CHANGES_PER_SECOND) return this.violation(c, "lobby rate limit");
          c.lobbyTimes.push(now);
          if (!lobbyMapAllowed(msg.mapId, this.opts.devMaps ?? this.opts.debug ?? false)) {
            const why = isDevMap(msg.mapId) ? "only available on a debug server" : "not available online";
            return this.error(c, "badMessage", `that map is ${why}`);
          }
          this.mapId = msg.mapId;
          this.laps = msg.laps;
          this.nextRace.hostPick(); // during the countdown this is the host's choice: votes no longer move the map
          return this.broadcastLobby();
        }
        return this.startRace();
    }
  }

  /** A player's car choice: lobby only; broadcast only when something changed and rate-limited per player. */
  private onCar(c: Client, carClass: CarClassId, color: [number, number, number], look?: CarLookWire): void {
    if (this.phase === "race") return this.error(c, "raceRunning", "the car cannot be changed during a race");
    const newLook = look ?? defaultLookWire();
    if (
      carClass === c.carClass &&
      color.every((x, i) => x === c.color[i]) &&
      JSON.stringify(newLook) === JSON.stringify(c.look)
    )
      return;
    const now = performance.now();
    c.carChangeTimes = c.carChangeTimes.filter((t) => now - t < 1000);
    if (c.carChangeTimes.length >= MAX_CAR_CHANGES_PER_SECOND) return this.violation(c, "car change rate limit");
    c.carChangeTimes.push(now);
    c.carClass = carClass;
    c.color = color;
    c.look = newLook;
    this.broadcastLobby();
  }

  /** A player's avatar: any phase, unknown ids ignored, broadcast only when it changed, rate limited like the car. */
  private onSetAvatar(c: Client, av: string): void {
    if (!isAvatarId(av) || av === c.av) return;
    const now = performance.now();
    c.carChangeTimes = c.carChangeTimes.filter((t) => now - t < 1000);
    if (c.carChangeTimes.length >= MAX_CAR_CHANGES_PER_SECOND) return this.violation(c, "avatar change rate limit");
    c.carChangeTimes.push(now);
    c.av = av;
    this.broadcastLobby();
  }

  /** v30 chat: any human, lobby or race phase. Cleaned, rate limited per player; the name is the lobby record's. */
  private onChat(c: Client, raw: string): void {
    if (c.isBot) return;
    const text = cleanChatText(raw);
    if (text === null) return;
    if (!c.chatLimit.tryTake(performance.now())) return this.error(c, "chatRate", "you are chatting too fast");
    const line = this.chat.add(c.id!, c.name, text, Date.now());
    const msg: ServerMessage = { type: "chat", line };
    const wire = encode(msg);
    for (const x of [...this.clients]) if (x.id !== null) this.send(x, msg, wire);
  }

  /** v30 vote: a map the lobby accepts (as the host's `lobby` message), or null to clear. Never changes the map. */
  private onVote(c: Client, mapId: string | null): void {
    if (c.isBot) return;
    // a vote crossing the race start is harmless (startRace clears every vote): nothing to answer, nothing to broadcast
    if (this.phase === "race") return;
    const now = performance.now();
    c.voteTimes = c.voteTimes.filter((t) => now - t < 1000);
    if (c.voteTimes.length >= MAX_VOTES_PER_SECOND) return this.violation(c, "vote rate limit");
    c.voteTimes.push(now);
    if (mapId !== null && !lobbyMapAllowed(mapId, this.opts.devMaps ?? this.opts.debug ?? false))
      return this.error(c, "badVote", "that map cannot be voted for");
    if (c.vote === mapId) return;
    c.vote = mapId;
    this.applyVotesToNextRace();
    this.broadcastLobby();
  }

  /** Host only, lobby phase only: the number and difficulty of the AI bot seats. Count clamped to the free seats. */
  private onSetBots(c: Client, count: number, difficulty: BotDifficulty): void {
    if (c.id !== this.hostId) {
      this.error(c, "notHost", "only the host can do that");
      return this.violation(c, "non-host setBots");
    }
    if (this.phase === "race") return this.error(c, "raceRunning", "bots cannot be changed during a race");
    const now = performance.now();
    c.botChangeTimes = c.botChangeTimes.filter((t) => now - t < 1000);
    if (c.botChangeTimes.length >= MAX_BOT_CHANGES_PER_SECOND) return this.violation(c, "setBots rate limit");
    c.botChangeTimes.push(now);
    if (!isBotDifficulty(difficulty) || !Number.isInteger(count)) return this.violation(c, "bad setBots");
    const humans = this.clients.filter((x) => x.id !== null).length;
    const want = Math.max(0, Math.min(count, MAX_PLAYERS - humans));
    let changed = false;
    while (this.botSeats.length > want) {
      this.botSeats.pop();
      changed = true;
    }
    while (this.botSeats.length < want) {
      this.botSeats.push(this.newBotSeat(difficulty));
      changed = true;
    }
    for (const b of this.botSeats)
      if (b.difficulty !== difficulty) {
        b.difficulty = difficulty;
        changed = true;
      }
    if (changed) {
      this.log(`#${c.id} set ${want} bots (${difficulty})`);
      this.broadcastLobby();
    }
  }

  /**
   * Host only, lobby phase only: hands the host role to another connected human (never a bot seat or a debug bot).
   * Only `hostId` changes: map, laps and the bot seats stay as they are. A target that is gone (it may have left just
   * before) is answered with badMessage but is no violation; a non-host sender is, as for the other host messages.
   */
  private onGiveHost(c: Client, playerId: PlayerId): void {
    if (c.id !== this.hostId) {
      this.error(c, "notHost", "only the host can do that");
      return this.violation(c, "non-host giveHost");
    }
    if (this.phase === "race") return this.error(c, "raceRunning", "the host cannot change during a race");
    const now = performance.now();
    c.hostGiveTimes = c.hostGiveTimes.filter((t) => now - t < 1000);
    if (c.hostGiveTimes.length >= MAX_HOST_GIVES_PER_SECOND) return this.violation(c, "giveHost rate limit");
    c.hostGiveTimes.push(now);
    if (playerId === c.id) return this.error(c, "badMessage", "you are already the host");
    const target = this.clients.find((x) => x.id === playerId && !x.isBot && !x.closed && !x.dropping);
    if (!target) {
      const why = this.botSeats.some((b) => b.id === playerId) ? "a bot cannot be the host" : "no such player";
      return this.error(c, "badMessage", why);
    }
    this.hostId = playerId;
    this.log(`#${c.id} ${c.name} gave the host to #${target.id} ${target.name}`);
    this.broadcastLobby();
  }

  /**
   * A late joiner watches the running race (`on`), or stops watching. Rate limited (a violation past
   * SPECTATE_REQUESTS_PER_SECOND). Refused: no race running, still building, or its result already sent (error `noRace`,
   * no violation: the race may have ended while the request was in flight); a racer of the race (badMessage and a
   * violation: its client knows it races). Watching again while watching is a no-op; so is stopping when not watching.
   * The lobby broadcast shows the change (`LobbyPlayer.spectating`).
   */
  private onSpectate(c: Client, on: boolean): void {
    const now = performance.now();
    c.spectateTimes = c.spectateTimes.filter((t) => now - t < 1000);
    if (c.spectateTimes.length >= SPECTATE_REQUESTS_PER_SECOND) return this.violation(c, "spectate rate limit");
    c.spectateTimes.push(now);
    const race = this.race;
    if (!on) {
      if (!c.spectating) return;
      c.spectating = false;
      race?.removeSpectator(c.id!);
      this.log(`#${c.id} ${c.name} stopped watching`);
      return this.broadcastLobby();
    }
    if (c.spectating) return;
    if (!race || !race.watchable) {
      const why = this.starting ? "the race is still loading, try again in a moment" : "no race is running";
      return this.error(c, "noRace", why);
    }
    if (c.inRace) {
      this.error(c, "badMessage", "you are racing in this race");
      return this.violation(c, "spectate from a racer");
    }
    if (!race.addSpectator(c.id!, (m) => this.send(c, m))) return this.error(c, "noRace", "no race is running");
    c.spectating = true;
    this.log(`#${c.id} ${c.name} is watching the race`);
    this.broadcastLobby();
  }

  /**
   * The next seat. Class, paint and name come from `buildBotRacers` (dealt decks: every class shows up before one
   * repeats; no bot wears the host's paint) with one seed per server, so seat k is the same whatever the count
   * (the deal is prefix-stable). A name a human already uses is replaced.
   */
  private newBotSeat(difficulty: BotDifficulty): BotSeat {
    const idx = this.botSeats.length;
    const host = this.clients.find((x) => x.id !== null && x.id === this.hostId);
    const spec = buildBotRacers(idx + 1, difficulty, this.botSeed, host?.color)[idx]!;
    const taken = new Set<string>([...this.clients.map((x) => x.name), ...this.botSeats.map((b) => b.name)]);
    const name = taken.has(spec.name) ? pickDriverName(mulberry32(this.botSeed + idx)(), taken) : spec.name;
    return {
      id: this.nextPlayerId++,
      name,
      carClass: spec.carClass!,
      color: [...spec.color!],
      look: lookToWire(spec.look ?? defaultCarLook(spec.color!)),
      av: avatarForName(name),
      difficulty,
    };
  }

  private onHello(c: Client, hello: Extract<ClientMessage, { type: "hello" }>): void {
    const { version, name } = hello;
    if (version !== PROTOCOL_VERSION) {
      this.error(c, "version", `protocol version ${PROTOCOL_VERSION} required`);
      return this.drop(c, 1002);
    }
    const humans = this.clients.filter((x) => x.id !== null).length;
    if (humans >= MAX_PLAYERS) {
      this.error(c, "full", "the room is full");
      return this.drop(c, 1008);
    }
    // humans always win seats: a full room with bots drops one bot (the broadcast after the welcome shows it)
    if (humans + this.botSeats.length >= MAX_PLAYERS) {
      const gone = this.botSeats.pop();
      if (gone) this.log(`bot ${gone.name} gave its seat to a joining player`);
    }
    if (c.helloTimer) clearTimeout(c.helloTimer);
    c.id = this.nextPlayerId++;
    c.name = name;
    c.carClass = hello.carClass ?? DEFAULT_CAR_CLASS;
    // no colour sent (bots, tools): a swatch by player id, so a field of bots is not all one colour
    c.color = hello.color ? [...hello.color] : [...PAINT_SWATCHES[(c.id - 1) % PAINT_SWATCHES.length]!.color];
    c.look = hello.look ?? defaultLookWire();
    c.av = hello.av ?? null;
    c.isBot = this.pendingBots.delete(name);
    c.inRace = this.phase === "lobby";
    if (this.hostId === 0 && !c.isBot) this.hostId = c.id;
    this.log(`#${c.id} ${name} joined${c.id === this.hostId ? " (host)" : ""}`);
    this.send(c, {
      type: "welcome",
      version: PROTOCOL_VERSION,
      playerId: c.id,
      tickRate: TICK_RATE,
      snapshotEvery: SNAPSHOT_EVERY,
    });
    const history = this.chat.snapshot();
    if (history.length > 0 && !c.isBot) this.send(c, { type: "chatHistory", lines: history });
    this.broadcastLobby();
  }

  // ------------------------------------------------------------------ debug channel

  private onDebug(c: Client, id: number, cmd: DebugCommand, at?: number): void {
    const trusted = this.opts.trust ?? isLoopback;
    if (!this.opts.debug || !trusted(c.conn.remoteAddress)) {
      return this.violation(
        c,
        this.opts.debug ? "debug message from an untrusted address" : "debug message (debug off)",
      );
    }
    const reply = (r: DebugReply): void => this.send(c, { type: "debugResult", id, ...r });
    const run = (): void =>
      void this.runDebug(cmd).then(reply, (e: unknown) => reply(fail(e instanceof Error ? e.message : String(e))));
    // Scheduled for a race time: hold it until then (the race runs in real time, so a timer is tick-accurate enough).
    const race = this.race;
    if (at === undefined || !race) return run();
    const s = race.session.debug.snapshot();
    const delayMs = (at - (s.phase === "countdown" ? -s.countdown : s.raceTime)) * 1000;
    if (delayMs <= 0) return run();
    setTimeout(() => {
      if (this.race === race) run();
      else reply(fail("the race ended before the scheduled time"));
    }, delayMs);
  }

  /** The client of racer `racer` of the running race, with its bot when it is a server-spawned one. */
  private racerClient(racer: number): { client: Client | null; bot: BotClient | null } | string {
    const race = this.race;
    if (!race) return "no race running";
    const r = race.racers[racer];
    if (!r) return `no racer ${racer} (${race.racers.length} racers)`;
    const client = this.clients.find((x) => x.id === r.playerId) ?? null;
    let bot: BotClient | null = null;
    if (client?.isBot) for (const b of this.bots.values()) if (b.playerId === client.id) bot = b;
    return { client, bot };
  }

  private async runDebug(cmd: DebugCommand): Promise<DebugReply> {
    switch (cmd.do) {
      case "addClientBot":
        return this.addClientBot(cmd);
      case "removeClientBot": {
        const bot = this.bots.get(cmd.name);
        if (!bot) return fail(`no bot "${cmd.name}"`);
        this.bots.delete(cmd.name);
        bot.disconnect();
        return OK;
      }
      case "probe": {
        const race = this.race;
        if (!race) return fail("no race running");
        return { ok: true, probe: this.probe(race) };
      }
      case "link":
      case "silence":
      case "stall":
      case "disconnect": {
        const rc = this.racerClient(cmd.racer);
        if (typeof rc === "string") return fail(rc);
        if (!rc.client) return fail(`racer ${cmd.racer} is not connected`);
        if (rc.bot) {
          if (cmd.do === "link") rc.bot.setLink(cmd.link);
          else if (cmd.do === "silence") rc.bot.silence(cmd.seconds);
          else if (cmd.do === "stall") rc.bot.stall(cmd.seconds);
          else {
            this.bots.delete(rc.bot.name);
            rc.bot.disconnect();
          }
          return OK;
        }
        if (cmd.do === "disconnect") {
          this.drop(rc.client, 1000);
          return OK;
        }
        return fail(`"${cmd.do}" applies to bots only: a browser client applies its own link/silence/stall`);
      }
      case "tether":
      case "untether":
      case "smokeAt": {
        const race = this.race;
        if (!race) return fail("no race running");
        const err = race.applyWorldDebug(cmd);
        return err ? fail(err) : OK;
      }
      default: {
        const race = this.race;
        if (!race) return fail("no race running");
        // A held input of a server-spawned bot goes into the bot's own input stream (so silence/stall act on it).
        if (cmd.do === "input" || cmd.do === "release") {
          const rc = this.racerClient(cmd.car);
          if (typeof rc !== "string" && rc.bot) {
            rc.bot.setHeldInput(cmd.do === "input" ? cmd.input : null);
            return OK;
          }
        }
        const err = race.applyDebug(cmd);
        return err ? fail(err) : OK;
      }
    }
  }

  private async addClientBot(cmd: Extract<DebugCommand, { do: "addClientBot" }>): Promise<DebugReply> {
    const url = this.opts.botUrl?.();
    if (!url) return fail("this server cannot spawn bots (no own URL)");
    if (this.bots.has(cmd.name) || this.pendingBots.has(cmd.name)) return fail(`bot "${cmd.name}" exists`);
    if (this.clients.filter((x) => x.id !== null).length >= MAX_PLAYERS) return fail("the room is full");
    this.pendingBots.add(cmd.name);
    let bot: BotClient;
    try {
      bot = await BotClient.connect(
        url,
        cmd.name,
        linkOptsFrom(cmd.link),
        cmd.carClass ? { carClass: cmd.carClass } : {},
      );
    } catch (e) {
      this.pendingBots.delete(cmd.name);
      return fail(e instanceof Error ? e.message : String(e));
    }
    this.pendingBots.delete(cmd.name);
    if (!bot.welcomed) {
      bot.dispose();
      return fail("the bot was not accepted");
    }
    const env = { wasmBinary: this.opts.wasmBinary };
    bot.onRaceStart =
      cmd.driver === "autopilot"
        ? () => bot.driveWithAutopilot(env, cmd.speedKmh)
        : () => {
            bot.startHeldDriving();
            return Promise.resolve();
          };
    this.bots.set(cmd.name, bot);
    return OK;
  }

  /** The server's side of the run: tick timing, snapshot size, clients. Zeros in the lobby. */
  serverProbe(): ServerProbe {
    const race = this.race;
    return {
      tickGaps: race?.tickGaps ?? 0,
      tickMsAvg: race?.tickMsAvg ?? 0,
      tickMsMax: race?.tickMsMax ?? 0,
      botMsPerTick: race?.botMsPerTick ?? 0,
      snapshotBytes: this.lastSnapshotBytes,
      clients: this.clients.filter((x) => x.id !== null).length,
    };
  }

  private probe(race: ServerRace): ScenarioProbe {
    const net: NetProbe[] = race.racers.map((r) => {
      const client = this.clients.find((x) => x.id === r.playerId);
      let bot: BotClient | undefined;
      for (const b of this.bots.values()) if (b.playerId === r.playerId) bot = b;
      if (bot) return bot.probe();
      if (r.bot)
        return {
          name: r.name,
          connected: true,
          kicked: false,
          rttMs: -1,
          snapshotsPerSec: -1,
          snapshotGaps: 0,
          lateInputs: 0,
          explosionsSeen: 0,
          replicaErrorM: -1,
        };
      return {
        name: r.name,
        connected: !!client && !client.closed,
        kicked: this.droppedIds.has(r.playerId),
        rttMs: client ? (client.pings.rtt(performance.now()) ?? -1) : -1,
        snapshotsPerSec: -1,
        snapshotGaps: 0,
        lateInputs: race.statsFor(r.playerId)?.late ?? 0,
        explosionsSeen: 0,
        replicaErrorM: -1,
      };
    });
    return { ...race.session.debug.snapshot(), net, server: this.serverProbe() };
  }

  // ------------------------------------------------------------------ lobby + race

  private lobbyInfo(): LobbyInfo {
    return {
      players: [
        ...this.clients
          .filter((x) => x.id !== null)
          .map((x): LobbyPlayer => {
            const rtt = x.pings.rtt(performance.now());
            x.lobbyRtt = rtt;
            return {
              id: x.id!,
              name: x.name,
              inRace: x.inRace,
              carClass: x.carClass,
              color: x.color,
              look: x.look,
              av: x.av ?? avatarForName(x.name),
              ...(rtt !== null ? { rttMs: Math.round(rtt) } : {}),
              ...(x.spectating ? { spectating: true } : {}),
              ...(x.vote !== null ? { vote: x.vote } : {}),
            };
          }),
        ...this.botSeats.map((b): LobbyPlayer => ({
          id: b.id,
          name: b.name,
          inRace: true,
          carClass: b.carClass,
          color: b.color,
          look: b.look,
          av: b.av,
          bot: b.difficulty,
        })),
      ],
      hostId: this.hostId,
      mapId: this.mapId,
      laps: this.laps,
      phase: this.phase,
      ...(this.phase === "lobby" && this.nextRace.armed
        ? { nextRace: { inMs: this.nextRace.inMs(performance.now()) ?? 0 } }
        : {}),
    };
  }

  // ------------------------------------------------------------------ automatic next race (v0.48)

  /** The maps a race can follow on: the menu maps (dev maps are only ever picked by hand). */
  private nextMapOrder(): string[] {
    return MAPS.map((m) => m.id);
  }

  private clearNextRace(): void {
    this.nextRace.clear();
    if (this.nextRaceTimer) clearTimeout(this.nextRaceTimer);
    this.nextRaceTimer = null;
  }

  /** After a normal race end: pick the next map and arm the start. Nothing without a human at the keyboard, or when off. */
  private armNextRace(race: ServerRace): void {
    const seconds = this.opts.nextRaceS ?? TUNING.race.nextRaceSeconds;
    if (seconds <= 0 || this.closedDown || race.aborted) return;
    const humans = this.clients.filter((c) => c.id !== null && !c.closed && !c.dropping && !c.isBot).map((c) => c.id!);
    if (humans.length === 0) return;
    if (!anyonePresent(humans, race.awayPlayers, this.endedBy)) {
      this.log("no next race armed: every connected player was away (no input); the host can start one");
      return;
    }
    const resultsS = this.opts.resultsToLobbySeconds ?? TUNING.race.resultsToLobbySeconds;
    const delay = nextRaceDelayMs(resultsS, seconds, FINISH_LINGER_MS);
    this.nextRace.arm(performance.now(), delay, race.mapId);
    const next = this.nextRace.initial(this.nextMapOrder(), (id) => getMap(id)?.defaultLaps ?? this.laps);
    this.mapId = next.mapId;
    this.laps = next.laps;
    this.nextRaceTimer = setTimeout(() => this.nextRaceFire(), delay);
    this.nextRaceTimer.unref();
    this.log(`next race: ${this.mapId}, ${this.laps} laps in ${Math.round(delay / 100) / 10} s`);
  }

  /** While the host has not picked: the map and laps follow the votes. */
  private applyVotesToNextRace(): void {
    if (!this.nextRace.armed || this.nextRace.hostPicked) return;
    const votes = this.clients.filter((x) => x.id !== null && !x.isBot).map((x) => x.vote);
    const sel = this.nextRace.select(this.nextMapOrder(), votes, (id) => getMap(id)?.defaultLaps ?? this.laps);
    this.mapId = sel.mapId;
    this.laps = sel.laps;
  }

  private nextRaceFire(): void {
    this.nextRaceTimer = null;
    try {
      if (!this.nextRace.armed || this.closedDown || this.phase === "race") return this.clearNextRace();
      this.applyVotesToNextRace();
      this.clearNextRace();
      this.log(`next race starts by itself: ${this.mapId}, ${this.laps} laps`);
      this.startRace();
    } catch (e) {
      this.clearNextRace();
      this.log(`next race start threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    }
  }

  private cancelNextRace(): void {
    if (!this.nextRace.armed) return;
    this.clearNextRace();
    this.broadcastLobby();
  }

  private broadcastLobby(): void {
    const info = this.lobbyInfo();
    const msg: ServerMessage = { type: "lobby", ...info };
    const wire = encode(msg);
    for (const c of [...this.clients]) if (c.id !== null) this.send(c, msg, wire);
  }

  private startRace(): void {
    const members = this.clients.filter((c) => c.id !== null && c.inRace);
    if (members.length < MIN_PLAYERS_TO_START) return;
    this.clearNextRace();
    this.starting = true;
    this.endedBy = null;
    for (const x of this.clients) x.vote = null; // votes are for the next race only
    const players: ServerRacePlayer[] = members.map((c) => ({
      id: c.id!,
      name: c.name,
      carClass: c.carClass,
      color: c.color,
      look: c.look,
      av: c.av ?? avatarForName(c.name),
      send: (m) => this.send(c, m),
    }));
    // bots race after the humans (racer order); the start grid is shuffled by gridSeed
    for (const b of this.botSeats)
      players.push({
        id: b.id,
        name: b.name,
        carClass: b.carClass,
        color: b.color,
        look: b.look,
        av: b.av,
        bot: b.difficulty,
      });
    const seeded =
      this.opts.seed !== undefined ? mulberry32((this.opts.seed + 0x9e3779b9 * ++this.racesStarted) >>> 0) : null;
    const draw = (): number => Math.floor((seeded ?? Math.random)() * 0x100000000);
    const gridSeed = this.opts.gridSeed ?? draw();
    this.log(
      `race starting: ${this.mapId}, ${this.laps} laps, ${members.length} players, ${this.botSeats.length} bots`,
    );
    ServerRace.create({
      engine: this.opts.engine,
      wasmBinary: this.opts.wasmBinary,
      mapId: this.mapId,
      laps: this.laps,
      players,
      gridSeed,
      rngSeed: draw(), // a fresh item sequence per race
      recordInputs: this.opts.recordInputs,
      debug: this.opts.debug,
      onTick: this.opts.onTick,
      latency: (id) => this.latencyOf(id),
      ...(this.idleRetire !== undefined ? { idleRetire: this.idleRetire } : {}),
      waitForBots: this.opts.waitForBots !== false,
      log: (m) => this.log(m),
      onEnd: (r) => this.onRaceEnd(r),
    }).then(
      (race) => {
        try {
          this.raceReady(race, members);
        } catch (e) {
          // nothing above catches a throw in a promise handler: it would be an unhandled rejection and end the process
          this.log(`race start threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
          this.starting = false;
          race.stop(true);
        }
      },
      (err: unknown) => {
        this.starting = false;
        // no race, so no onRaceEnd: whoever joined while it was building must not stay out of the next one
        for (const c of this.clients) c.inRace = true;
        this.log(`race failed to start: ${String(err)}`);
        this.broadcastLobby();
      },
    );
    this.broadcastLobby();
  }

  private raceReady(race: ServerRace, members: Client[]): void {
    this.starting = false;
    if (this.closedDown) return race.stop(true);
    this.race = race;
    for (const m of members) {
      m.inRace = !m.closed;
      if (m.closed && m.id !== null) race.removePlayer(m.id);
    }
    if (this.race !== race) return; // everybody left already (onRaceEnd ran)
    race.start();
    this.broadcastLobby();
  }

  /** Ends the current race now (tests/admin). */
  abortRace(): void {
    this.race?.stop(true);
  }

  private onRaceEnd(race: ServerRace): void {
    this.log(`race ${race.aborted ? "aborted" : "over"} (${race.ticksRun} ticks)`);
    if (this.race === race) this.race = null;
    for (const c of this.clients) {
      c.inRace = true;
      c.spectating = false;
    }
    this.opts.onRaceEnd?.(race);
    try {
      this.armNextRace(race);
    } catch (e) {
      this.log(`arming the next race threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    }
    if (!this.closedDown) this.broadcastLobby();
  }
}
