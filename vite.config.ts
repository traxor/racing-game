import { defineConfig } from "vite";

export default defineConfig({
  build: {
    // Babylon (engine + PBR + post-processing + Havok glue) is ~2.7 MB minified even when tree-shaken.
    chunkSizeWarningLimit: 3000,
  },
  // Havok ships a .wasm file; keep it out of dep pre-bundling so it loads correctly.
  optimizeDeps: {
    exclude: ["@babylonjs/havok"],
  },
});
