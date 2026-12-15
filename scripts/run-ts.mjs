// Runs a TypeScript module headless in Node through Vite's SSR loader, for quick module probes:
//   node scripts/run-ts.mjs scripts/probes/my-probe.ts [args...]
// The module must `export default async function (ctx: { wasmBinary: ArrayBuffer; args: string[] })`.
// It may import from src/ with relative paths. Use NullEngine; there is no DOM or canvas.
import { readFileSync } from "node:fs";
import { createServer } from "vite";

const [file, ...args] = process.argv.slice(2);
if (!file) {
  console.error("usage: node scripts/run-ts.mjs <file.ts> [args...]");
  process.exit(2);
}
const realLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && a[0].startsWith("BJS - ")) return;
  realLog(...a);
};
const server = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  logLevel: "error",
  // Headless runs load modules for Node only: never touch the browser dev server's dependency cache (node_modules/.vite),
  // or a running `npm run dev` page gets 504 "Outdated Optimize Dep" and draws a flat colour.
  cacheDir: "node_modules/.vite-headless",
  optimizeDeps: { noDiscovery: true, include: [] },
});
try {
  const wasm = readFileSync("node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm");
  const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
  const mod = await server.ssrLoadModule("/" + file.replace(/^\.?\//, ""));
  await mod.default({ wasmBinary, args });
} catch (e) {
  console.error(e);
  process.exitCode = 2;
} finally {
  await server.close();
}
