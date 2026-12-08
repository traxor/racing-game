/// <reference types="node" />
// Entry of the bundled server (npm run build:server -> dist-server/server.mjs). The Havok wasm sits next to the bundle.
import { fileURLToPath } from "node:url";

// Babylon binds console.log when its Logger loads, so the BJS filter in runServerCli must be in place first:
// cli (and Babylon with it) is imported dynamically, after a first filter.
const realLog = console.log;
console.log = (...a: unknown[]) => {
  if (typeof a[0] === "string" && a[0].startsWith("BJS - ")) return;
  realLog(...a);
};

import("./cli")
  .then(({ runServerCli }) =>
    runServerCli(process.argv.slice(2), process.env, {
      wasmPath: fileURLToPath(new URL("./HavokPhysics.wasm", import.meta.url)),
    }),
  )
  .catch((e: unknown) => {
    console.error(e);
    process.exit(2);
  });
