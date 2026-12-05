// Network acceptance run: npm run netsim [-- <scenario filter>] [-- -v]
// Starts the real server (WebSocket listener + GameServer) in-process on an ephemeral port and drives it with bot
// clients behind a latency wrapper (src/debug/netScenarios.ts). Real time: a full run takes a few minutes.
// Exit code 0 = all scenarios pass.
import { readFileSync } from "node:fs";
import { createServer } from "vite";

const args = process.argv.slice(2);
const verbose = args.includes("-v");
const filter = args.find((a) => !a.startsWith("-"));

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
let code = 2;
try {
  const wasm = readFileSync("node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm");
  const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
  const mod = await vite.ssrLoadModule("/src/debug/netScenarios.ts");
  const started = Date.now();
  const results = await mod.runNetScenarios({ wasmBinary, verbose }, filter, (r) => {
    realLog(`${r.ok ? "PASS" : "FAIL"} ${r.name} (${r.seconds.toFixed(1)} s)`);
    for (const c of r.checks) realLog(`  ${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
    if (r.error) realLog(`  ERROR ${r.error}`);
  });
  const failed = results.filter((r) => !r.ok).length;
  realLog(
    `${results.length - failed}/${results.length} scenarios passed (${((Date.now() - started) / 1000).toFixed(1)} s)`,
  );
  code = results.length === 0 ? 2 : failed === 0 ? 0 : 1;
} catch (e) {
  console.error(e);
} finally {
  await vite.close();
}
process.exit(code);
