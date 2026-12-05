// Autopilot bot for a running multiplayer server: npm run netbot [-- <url> [name] [speedKmh]]
// Joins the lobby and drives every race the host starts (the same bot as npm run netsim). Ctrl-C quits.
import { readFileSync } from "node:fs";
import { createServer } from "vite";

const [url = "ws://localhost:8787", name = "Bot", speed] = process.argv.slice(2);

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
  const mod = await vite.ssrLoadModule("/src/debug/netScenarios.ts");
  await mod.runBot({ wasmBinary, verbose: false }, url, name, speed ? Number(speed) : undefined);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await vite.close();
}
