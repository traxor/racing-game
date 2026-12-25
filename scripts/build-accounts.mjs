// Bundles the accounts service into one ESM file: npm run build:accounts -> dist-accounts/accounts.mjs (no node_modules
// at runtime). Needs a Node whose node:sqlite is ready to use: see Dockerfile.accounts.
import { statSync } from "node:fs";
import { build } from "vite";
import { buildDefines } from "./buildInfo.mjs";

await build({
  configFile: false,
  logLevel: "warn",
  publicDir: false,
  define: buildDefines({ production: true }),
  build: {
    ssr: "src/accounts/bundleEntry.ts",
    outDir: "dist-accounts",
    emptyOutDir: true,
    target: "node22",
    minify: false,
    sourcemap: true,
    chunkSizeWarningLimit: 100000,
    rollupOptions: { output: { format: "es", entryFileNames: "accounts.mjs", codeSplitting: false } },
  },
  ssr: { noExternal: true, target: "node" },
});
console.log(`dist-accounts/accounts.mjs ${(statSync("dist-accounts/accounts.mjs").size / 1e6).toFixed(1)} MB`);
