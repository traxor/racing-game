/// <reference types="node" />
// Server entry (Node): NullEngine + Havok + GameServer on the WebSocket listener. Loaded through Vite's SSR loader
// by scripts/server.mjs (and scripts/netsim.mjs).
import "../babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import type { ClientAddressHeader } from "./clientAddress";
import { GameServer } from "./GameServer";
import type { GameServerOptions } from "./GameServer";
import { startWsServer } from "./wsServer";

export interface RunningServer {
  readonly port: number;
  readonly game: GameServer;
  /** TCP connections the listener holds (tests: leaks). */
  openConnections(): Promise<number>;
  close(): Promise<void>;
}

export async function startServer(opts: {
  wasmBinary: ArrayBuffer;
  port: number;
  host: string;
  /** Parsed ALLOWED_ORIGINS (null/absent: any origin). */
  allowedOrigins?: string[] | null;
  /** Open socket cap (default 32). */
  maxConnections?: number;
  /** Open sockets per client address (default 0 = no cap). */
  maxConnectionsPerIp?: number;
  /** Behind a proxy: the header that names the client address (default none). */
  trustedAddressHeader?: ClientAddressHeader | null;
  log?: (msg: string) => void;
  recordInputs?: boolean;
  gridSeed?: number;
  /** GameServerOptions.seed (tests). */
  seed?: number;
  onRaceEnd?: GameServerOptions["onRaceEnd"];
  onTick?: GameServerOptions["onTick"];
  /** Enable the debug channel (loopback peers only unless `trust` says otherwise). */
  debug?: boolean;
  /** Allow dev maps in the lobby (default: same as `debug`). */
  devMaps?: boolean;
  trust?: GameServerOptions["trust"];
  /** v0.48 (tests): lobby countdown before the next race (0 = off), results display time, wait for the bots. */
  nextRaceS?: number;
  resultsToLobbySeconds?: number;
  waitForBots?: boolean;
}): Promise<RunningServer> {
  const engine = new NullEngine();
  let boundPort = 0;
  const game = new GameServer({
    engine,
    wasmBinary: opts.wasmBinary,
    log: opts.log ?? ((m) => console.log(`[server] ${m}`)),
    recordInputs: opts.recordInputs,
    gridSeed: opts.gridSeed,
    seed: opts.seed,
    onRaceEnd: opts.onRaceEnd,
    onTick: opts.onTick,
    debug: opts.debug,
    devMaps: opts.devMaps,
    trust: opts.trust,
    ...(opts.nextRaceS !== undefined ? { nextRaceS: opts.nextRaceS } : {}),
    ...(opts.resultsToLobbySeconds !== undefined ? { resultsToLobbySeconds: opts.resultsToLobbySeconds } : {}),
    ...(opts.waitForBots !== undefined ? { waitForBots: opts.waitForBots } : {}),
    botUrl: () => `ws://127.0.0.1:${boundPort}`,
  });
  const ws = await startWsServer({
    port: opts.port,
    host: opts.host,
    allowedOrigins: opts.allowedOrigins,
    maxConnections: opts.maxConnections,
    maxConnectionsPerIp: opts.maxConnectionsPerIp,
    trustedAddressHeader: opts.trustedAddressHeader,
    onConnection: (c) => game.accept(c),
  });
  boundPort = ws.port;
  return {
    port: ws.port,
    game,
    openConnections: () => ws.openConnections(),
    close: async () => {
      game.close();
      await ws.close();
      engine.dispose();
    },
  };
}
