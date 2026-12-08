// Headless acceptance run: npm run sim [-- <scenario filter>] [-- -v]
// Loads the TypeScript sources through Vite's SSR loader and runs src/debug/scenarios.ts
// against the real Game with a NullEngine and Havok WASM. Exit code 0 = all scenarios pass.
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import v8 from "node:v8";
import vm from "node:vm";

// --expose-gc without re-spawning node: the perf: allocation check forces a collection through globalThis.gc
if (typeof globalThis.gc !== "function") {
  v8.setFlagsFromString("--expose-gc");
  globalThis.gc = vm.runInNewContext("gc");
}

const args = process.argv.slice(2);
const verbose = args.includes("-v");
const filter = args.find((a) => !a.startsWith("-"));

const realLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && a[0].startsWith("BJS - ")) return;
  realLog(...a);
};

const server = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  logLevel: "error",
});
try {
  const wasm = readFileSync("node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm");
  const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
  const mod = await server.ssrLoadModule("/src/debug/headless.ts");
  process.exitCode = await mod.runHeadless({ wasmBinary, filter, verbose });
} catch (e) {
  console.error(e);
  process.exitCode = 2;
} finally {
  await server.close();
}
