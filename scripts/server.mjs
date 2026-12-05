// Multiplayer game server: npm run server [-- --port N] [--debug]   (PORT env also works; default DEFAULT_PORT)
// Loads the TypeScript sources through Vite's SSR loader (like scripts/sim.mjs) and keeps running until Ctrl-C.
import { readFileSync } from "node:fs";
import { createServer } from "vite";

const args = process.argv.slice(2);
const debug = args.includes("--debug");
const portArg = args.indexOf("--port");
const requestedPort =
  portArg >= 0 ? Number(args[portArg + 1]) : process.env.PORT ? Number(process.env.PORT) : undefined;

const realLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && a[0].startsWith("BJS - ")) return;
  realLog(...a);
};

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  logLevel: "error",
});
try {
  const wasm = readFileSync("node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm");
  const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
  const protocol = await vite.ssrLoadModule("/src/net/protocol.ts");
  const mod = await vite.ssrLoadModule("/src/server/main.ts");
  const port = requestedPort ?? protocol.DEFAULT_PORT;
  const server = await mod.startServer({ wasmBinary, port, host: "0.0.0.0", debug });
  if (debug)
    realLog(
      "WARNING: DEBUG CHANNEL ENABLED (--debug): loopback clients can teleport/wreck cars and spawn bots. Never expose this server.",
    );
  realLog(`racing-game server listening on ws://localhost:${server.port}`);
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    realLog("shutting down");
    await server.close();
    await vite.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} catch (e) {
  console.error(e);
  await vite.close();
  process.exit(2);
}
