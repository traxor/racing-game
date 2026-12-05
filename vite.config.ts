import { mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import type { Plugin } from "vite";
import { isScenarioName, validateScenario } from "./src/sandbox/scenario";

const MAX_BODY = 256 * 1024;
const SCENARIO_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "scenarios");

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        fail(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}

/** Dev only: POST /__sandbox/scenario { scenario } writes scenarios/<mode>/<name>.json (the sandbox's Save). */
function sandboxSave(): Plugin {
  return {
    name: "sandbox-save",
    apply: "serve",
    // A saved or new scenario file would otherwise full-reload the page (JSON modules do not self-accept) and wipe the
    // sandbox the user is working in. Runs after Vite's glob plugin (which adds the importers of a new file); the
    // module graph is still invalidated, so the next load reads the files as they are.
    enforce: "post",
    hotUpdate({ file, modules }) {
      if (!file.startsWith(SCENARIO_DIR + sep) || !file.endsWith(".json")) return undefined;
      for (const m of modules) this.environment.moduleGraph.invalidateModule(m);
      return [];
    },
    configureServer(server) {
      server.middlewares.use("/__sandbox/scenario", (req, res) => {
        const reply = (code: number, body: object): void => {
          res.statusCode = code;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(body));
        };
        if (req.method !== "POST") return reply(405, { ok: false, error: "POST only" });
        // JSON only: a cross-site form post can't send this content type without a CORS preflight.
        if (!(req.headers["content-type"] ?? "").startsWith("application/json"))
          return reply(415, { ok: false, error: "application/json only" });
        readBody(req)
          .then((text) => {
            const parsed = JSON.parse(text) as { scenario?: unknown };
            const def = validateScenario(parsed.scenario);
            if (!isScenarioName(def.name)) throw new Error("bad scenario name");
            const file = resolve(SCENARIO_DIR, def.mode, `${def.name}.json`);
            if (!file.startsWith(SCENARIO_DIR + sep) || resolve(dirname(file), "..") !== SCENARIO_DIR)
              throw new Error("path outside scenarios/");
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, `${JSON.stringify(def, null, 2)}\n`);
            reply(200, { ok: true, file: `scenarios/${def.mode}/${def.name}.json` });
          })
          .catch((e: unknown) => reply(400, { ok: false, error: e instanceof Error ? e.message : String(e) }));
      });
    },
  };
}

export default defineConfig({
  plugins: [sandboxSave()],
  build: {
    // Babylon (engine + PBR + post-processing + Havok glue) is ~2.7 MB minified even when tree-shaken.
    chunkSizeWarningLimit: 3000,
  },
  // Havok ships a .wasm file; keep it out of dep pre-bundling so it loads correctly.
  optimizeDeps: {
    exclude: ["@babylonjs/havok"],
  },
});
