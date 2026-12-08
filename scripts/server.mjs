// Multiplayer game server: npm run server [-- --port N] [--debug]   (PORT env also works; default DEFAULT_PORT)
// Config (env, flags win): HOST/--host (default 0.0.0.0), PORT/--port, ALLOWED_ORIGINS (comma-separated, wildcard form
// https://*.example.pages.dev; unset = any origin), MAX_CONNECTIONS (default 32). GET /healthz answers {"ok":true,...}.
// Dev path: loads src/server/cli.ts through Vite's SSR loader (fresh source, slow start) and keeps running until Ctrl-C.
// Deployments use the pre-bundled server instead (npm run build:server -> dist-server/server.mjs).
import { createServer } from "vite";

// Babylon binds console.log when it loads: install the BJS filter before the sources load.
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
  const cli = await vite.ssrLoadModule("/src/server/cli.ts");
  await cli.runServerCli(process.argv.slice(2), process.env, {
    wasmPath: "node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm",
    onClose: () => vite.close(),
  });
} catch (e) {
  console.error(e);
  await vite.close();
  process.exit(2);
}
