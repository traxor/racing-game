// Autopilot bot for a running multiplayer server: npm run netbot [-- <url> [name] [speedKmh] [class] [--ai <difficulty>]]
// Joins the lobby and drives every race the host starts (the same bot as npm run netsim). Ctrl-C quits.
// class: striker (default), bulwark, wasp or lance. --ai easy|medium|hard|expert: drive with the racing-line bot
// (src/ai) instead of the waypoint autopilot (a test tool: the real online bots are server-side, see the lobby's Bots).
import { readFileSync } from "node:fs";
import { createServer } from "vite";

const argv = process.argv.slice(2);
const aiAt = argv.indexOf("--ai");
let ai;
if (aiAt >= 0) {
  ai = argv[aiAt + 1];
  if (!ai || ai.startsWith("-")) {
    console.error("--ai needs a difficulty: easy, medium, hard or expert");
    process.exit(1);
  }
  argv.splice(aiAt, 2);
}
const [url = "ws://localhost:8787", name = "Bot", speed, carClass] = argv;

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
  await mod.runBot(
    { wasmBinary, verbose: false },
    url,
    name,
    speed && speed !== "-" ? Number(speed) : undefined,
    carClass,
    ai,
  );
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await vite.close();
}
