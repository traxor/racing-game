/// <reference types="node" />
// GameServer: transport-agnostic room logic (one room per process). Connections arrive as WsConnection; the lobby,
// host rules, violations and race start/end live here, the race itself in ServerRace.
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { DEFAULT_MAP_ID, getMap } from "../maps";
import {
  MAX_PLAYERS,
  MAX_VIOLATIONS,
  MIN_PLAYERS_TO_START,
  PROTOCOL_VERSION,
  SNAPSHOT_EVERY,
  TICK_RATE,
  encode,
} from "../net/protocol";
import type { ErrorCode, LobbyInfo, PlayerId, ServerMessage } from "../net/protocol";
import { MAX_BUFFERED_BYTES, ServerRace } from "./ServerRace";
import type { ServerRacePlayer } from "./ServerRace";
import { parseClientMessage } from "./validate";
import type { WsConnection } from "./wsServer";

/** A connection that never says hello is dropped after this long. */
const HELLO_TIMEOUT_MS = 10_000;

interface Client {
  conn: WsConnection;
  /** Set by hello. */
  id: PlayerId | null;
  name: string;
  violations: number;
  /** Racing in the current race. */
  inRace: boolean;
  closed: boolean;
  helloTimer: ReturnType<typeof setTimeout> | null;
}

export interface GameServerOptions {
  engine: AbstractEngine;
  wasmBinary: ArrayBuffer;
  log?: (msg: string) => void;
  /** Record applied inputs of every race (netsim). */
  recordInputs?: boolean;
  /** Called when a race ended (finished or aborted), before the lobby is announced. */
  onRaceEnd?: (race: ServerRace) => void;
  /** Passed through to ServerRace (tick monitoring in tests). */
  onTick?: (tick: number, nowMs: number) => void;
}

export class GameServer {
  private readonly clients: Client[] = [];
  private nextPlayerId = 1;
  private hostId: PlayerId = 0;
  private mapId: string = DEFAULT_MAP_ID;
  private laps: number = getMap(DEFAULT_MAP_ID)!.defaultLaps;
  private race: ServerRace | null = null;
  private starting = false;
  private closedDown = false;
  /** Totals for tests/monitoring. */
  kickedCount = 0;

  constructor(private readonly opts: GameServerOptions) {}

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
    const c: Client = { conn, id: null, name: "", violations: 0, inRace: false, closed: false, helloTimer: null };
    this.clients.push(c);
    c.helloTimer = setTimeout(() => {
      if (c.id === null) this.drop(c, 1008);
    }, HELLO_TIMEOUT_MS);
    c.helloTimer.unref();
    conn.onMessage((text) => this.onMessage(c, text));
    conn.onViolation((reason) => this.violation(c, reason));
    conn.onClose(() => this.onClose(c));
  }

  /** Disconnects everybody and stops the race. */
  close(): void {
    this.closedDown = true;
    for (const c of [...this.clients]) c.conn.close(1001);
    this.race?.stop(true);
  }

  private send(c: Client, msg: ServerMessage): void {
    if (c.closed) return;
    if (c.conn.bufferedBytes > MAX_BUFFERED_BYTES) {
      this.log(`#${c.id ?? "?"} not keeping up, dropped`);
      this.drop(c, 1013);
      return;
    }
    c.conn.send(encode(msg));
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
    c.violations++;
    if (c.violations === 1 || c.violations % 10 === 0) this.log(`#${c.id ?? "?"} violation ${c.violations}: ${reason}`);
    if (c.violations > MAX_VIOLATIONS) {
      this.kickedCount++;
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
    if (!this.closedDown) this.broadcastLobby();
  }

  private reassignHost(): void {
    const next = this.clients.find((x) => x.id !== null);
    this.hostId = next?.id ?? 0;
    if (next) this.log(`#${next.id} ${next.name} is the host now`);
  }

  // ------------------------------------------------------------------ messages

  private onMessage(c: Client, text: string): void {
    const msg = parseClientMessage(text);
    if (!msg) return this.violation(c, "invalid message");
    if (c.id === null) {
      if (msg.type !== "hello") return this.violation(c, `"${msg.type}" before hello`);
      return this.onHello(c, msg.version, msg.name);
    }
    switch (msg.type) {
      case "hello":
        return this.violation(c, "second hello");
      case "ping":
        return this.send(c, { type: "pong", t: msg.t, tick: this.race ? this.race.serverTickNow() : 0 });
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
      case "lobby":
      case "start":
        if (c.id !== this.hostId) {
          this.error(c, "notHost", "only the host can do that");
          return this.violation(c, `non-host ${msg.type}`);
        }
        if (this.phase === "race") return this.error(c, "raceRunning", "a race is running");
        if (msg.type === "lobby") {
          this.mapId = msg.mapId;
          this.laps = msg.laps;
          return this.broadcastLobby();
        }
        return this.startRace();
    }
  }

  private onHello(c: Client, version: number, name: string): void {
    if (version !== PROTOCOL_VERSION) {
      this.error(c, "version", `protocol version ${PROTOCOL_VERSION} required`);
      return this.drop(c, 1002);
    }
    if (this.clients.filter((x) => x.id !== null).length >= MAX_PLAYERS) {
      this.error(c, "full", "the room is full");
      return this.drop(c, 1008);
    }
    if (c.helloTimer) clearTimeout(c.helloTimer);
    c.id = this.nextPlayerId++;
    c.name = name;
    c.inRace = this.phase === "lobby";
    if (this.hostId === 0) this.hostId = c.id;
    this.log(`#${c.id} ${name} joined${c.id === this.hostId ? " (host)" : ""}`);
    this.send(c, {
      type: "welcome",
      version: PROTOCOL_VERSION,
      playerId: c.id,
      tickRate: TICK_RATE,
      snapshotEvery: SNAPSHOT_EVERY,
    });
    this.broadcastLobby();
  }

  // ------------------------------------------------------------------ lobby + race

  private lobbyInfo(): LobbyInfo {
    return {
      players: this.clients.filter((x) => x.id !== null).map((x) => ({ id: x.id!, name: x.name, inRace: x.inRace })),
      hostId: this.hostId,
      mapId: this.mapId,
      laps: this.laps,
      phase: this.phase,
    };
  }

  private broadcastLobby(): void {
    const info = this.lobbyInfo();
    const msg: ServerMessage = { type: "lobby", ...info };
    for (const c of [...this.clients]) if (c.id !== null) this.send(c, msg);
  }

  private startRace(): void {
    const members = this.clients.filter((c) => c.id !== null && c.inRace);
    if (members.length < MIN_PLAYERS_TO_START) return;
    this.starting = true;
    const players: ServerRacePlayer[] = members.map((c) => ({
      id: c.id!,
      name: c.name,
      send: (m) => this.send(c, m),
    }));
    this.log(`race starting: ${this.mapId}, ${this.laps} laps, ${players.length} players`);
    ServerRace.create({
      engine: this.opts.engine,
      wasmBinary: this.opts.wasmBinary,
      mapId: this.mapId,
      laps: this.laps,
      players,
      recordInputs: this.opts.recordInputs,
      onTick: this.opts.onTick,
      log: (m) => this.log(m),
      onEnd: (r) => this.onRaceEnd(r),
    }).then(
      (race) => {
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
      },
      (err: unknown) => {
        this.starting = false;
        this.log(`race failed to start: ${String(err)}`);
        this.broadcastLobby();
      },
    );
    this.broadcastLobby();
  }

  /** Ends the current race now (tests/admin). */
  abortRace(): void {
    this.race?.stop(true);
  }

  private onRaceEnd(race: ServerRace): void {
    this.log(`race ${race.aborted ? "aborted" : "over"} (${race.ticksRun} ticks)`);
    if (this.race === race) this.race = null;
    for (const c of this.clients) c.inRace = true;
    this.opts.onRaceEnd?.(race);
    if (!this.closedDown) this.broadcastLobby();
  }
}
