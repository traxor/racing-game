/// <reference types="node" />
// Server command line: flag / env parsing, the Havok wasm, startup lines and shutdown. Shared by the dev wrapper
// (scripts/server.mjs, through Vite's SSR loader) and the bundled entry (src/server/bundleEntry.ts, scripts/build-server.mjs).
import { readFileSync } from "node:fs";
import { DEFAULT_PORT } from "../net/protocol";
import { trustedHeaderFromEnv } from "./clientAddress";
import { startServer } from "./main";
import { parseAllowedOrigins } from "./origin";

export interface ServerCliOptions {
  /** Path of HavokPhysics.wasm. */
  wasmPath: string;
  /** Runs after the server closed on shutdown (the dev wrapper closes its Vite server here). */
  onClose?: () => Promise<void>;
}

export async function runServerCli(
  args: string[],
  env: Record<string, string | undefined>,
  opts: ServerCliOptions,
): Promise<void> {
  const debug = args.includes("--debug");
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const portArg = args.indexOf("--port");
  const requestedPort = portArg >= 0 ? Number(args[portArg + 1]) : env.PORT ? Number(env.PORT) : undefined;
  const host = flag("--host") ?? (env.HOST || "0.0.0.0");
  const maxConnections = Number(env.MAX_CONNECTIONS) > 0 ? Math.floor(Number(env.MAX_CONNECTIONS)) : 32;

  // 0 = no cap (a local server, netsim); Fly sets 6: friends in one household share an address, one address cannot fill 8 seats
  const maxConnectionsPerIp =
    Number(env.MAX_CONNECTIONS_PER_IP) > 0 ? Math.floor(Number(env.MAX_CONNECTIONS_PER_IP)) : 0;
  // only an explicit setting makes a proxy's client address header count (see clientAddress.ts)
  const trustedAddressHeader = trustedHeaderFromEnv(env);

  const realLog = console.log;
  console.log = (...a: unknown[]) => {
    if (typeof a[0] === "string" && a[0].startsWith("BJS - ")) return;
    realLog(...a);
  };

  const wasm = readFileSync(opts.wasmPath);
  const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer;
  const port = requestedPort ?? DEFAULT_PORT;
  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  const server = await startServer({
    wasmBinary,
    port,
    host,
    allowedOrigins,
    maxConnections,
    maxConnectionsPerIp,
    trustedAddressHeader,
    debug,
  });
  // --debug must never be used in a deployment: the debug channel trusts loopback peers, and behind a reverse proxy
  // (Fly's proxy, nginx) the peer address can be loopback or arbitrary, so the trust check cannot be relied on there.
  if (debug)
    realLog(
      "WARNING: DEBUG CHANNEL ENABLED (--debug): loopback clients can teleport/wreck cars and spawn bots. Never expose this server.",
    );
  realLog(
    `config: host=${host} port=${server.port} allowedOrigins=${allowedOrigins ? allowedOrigins.join(",") : "any"} maxConnections=${maxConnections} maxConnectionsPerIp=${maxConnectionsPerIp || "off"} trustedAddressHeader=${trustedAddressHeader ?? "none"}`,
  );
  realLog(`racing-game server listening on ws://localhost:${server.port}`);
  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    realLog("shutting down");
    await server.close();
    await opts.onClose?.();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}
