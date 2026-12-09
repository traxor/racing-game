// Bundles the multiplayer server into one self-contained ESM file: npm run build:server -> dist-server/server.mjs
// (+ HavokPhysics.wasm next to it). Runtime needs only Node 22+, no node_modules.
import { copyFileSync, mkdirSync, rmSync, statSync } from "node:fs";
import { build } from "vite";
import { buildDefines } from "./buildInfo.mjs";

rmSync("dist-server", { recursive: true, force: true });
mkdirSync("dist-server", { recursive: true });
await build({
  configFile: false,
  logLevel: "warn",
  publicDir: false,
  define: buildDefines({ production: true }),
  build: {
    ssr: "src/server/bundleEntry.ts",
    outDir: "dist-server",
    emptyOutDir: false,
    target: "node22",
    minify: false,
    sourcemap: true,
    chunkSizeWarningLimit: 100000,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: { format: "es", entryFileNames: "server.mjs", codeSplitting: false },
      // Babylon registers engine extensions / scene components by importing modules for effect.
      treeshake: { moduleSideEffects: true },
    },
  },
  ssr: { noExternal: true, target: "node" },
});
rmSync("dist-server/assets", { recursive: true, force: true }); // only an unused worklet sourcemap
copyFileSync("node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm", "dist-server/HavokPhysics.wasm");
console.log(`dist-server/server.mjs ${(statSync("dist-server/server.mjs").size / 1e6).toFixed(1)} MB`);
