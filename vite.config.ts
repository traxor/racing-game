import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { defineConfig } from "vite";
import type { Plugin } from "vite";
import { buildDefines } from "./scripts/buildInfo.mjs";
import { installStaleBuildGuard } from "./src/app/staleBuild";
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

const ENV_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "public", "assets", "env");
const MAX_ENV_BODY = 8 * 1024 * 1024;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/** Dev only: POST /__dev/save-env?name=<file>.ibl (binary body) writes public/assets/env/<file>.ibl (the sky bake tool). */
function envSave(): Plugin {
  return {
    name: "env-save",
    apply: "serve",
    enforce: "post",
    // a rewritten public file would otherwise full-reload the page (and wipe the bake run in it)
    hotUpdate({ file, modules }) {
      if (!file.startsWith(ENV_DIR + sep) || !file.endsWith(".ibl")) return undefined;
      for (const m of modules) this.environment.moduleGraph.invalidateModule(m);
      return [];
    },
    configureServer(server) {
      server.middlewares.use("/__dev/save-env", (req, res) => {
        const reply = (code: number, body: object): void => {
          res.statusCode = code;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(body));
        };
        if (req.method !== "POST") return reply(405, { ok: false, error: "POST only" });
        if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) return reply(403, { ok: false, error: "loopback only" });
        const name = new URL(req.url ?? "", "http://localhost").searchParams.get("name") ?? "";
        if (!/^[a-z0-9_]+\.ibl$/.test(name)) return reply(400, { ok: false, error: "bad name" });
        const file = resolve(ENV_DIR, name);
        if (dirname(file) !== ENV_DIR) return reply(400, { ok: false, error: "path outside public/assets/env" });
        const declared = Number(req.headers["content-length"] ?? 0);
        if (declared > MAX_ENV_BODY) return reply(413, { ok: false, error: "body too large" });
        let size = 0;
        const chunks: Buffer[] = [];
        let failed = false;
        req.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_ENV_BODY) {
            failed = true;
            reply(413, { ok: false, error: "body too large" });
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        req.on("end", () => {
          if (failed) return;
          try {
            if (size === 0) return reply(400, { ok: false, error: "empty body" });
            mkdirSync(ENV_DIR, { recursive: true });
            const tmp = `${file}.tmp`;
            writeFileSync(tmp, Buffer.concat(chunks));
            renameSync(tmp, file);
            reply(200, { ok: true, file: `public/assets/env/${name}`, bytes: size });
          } catch (e) {
            reply(500, { ok: false, error: e instanceof Error ? e.message : String(e) });
          }
        });
        req.on("error", () => undefined);
      });
    },
  };
}

/**
 * Build only: drops the raw sky HDRs from <outDir>/assets/env when the baked sibling `.ibl` is there. The game loads the
 * `.ibl` and fetches the `.hdr` only as a fallback when the `.ibl` is missing or broken, so the deploy does not need
 * them (~25 MB). They stay in public/ for the dev server and the tools that read them (`__bakeSkies`, hdr-sun.mjs,
 * clamp-hdr.mjs). The server bundle (scripts/build-server.mjs) uses its own inline config and never runs this.
 */
function dropBakedHdrs(): Plugin {
  let outDir = "dist";
  return {
    name: "drop-baked-hdrs",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const dir = resolve(outDir, "assets", "env");
      if (!existsSync(dir)) return;
      let count = 0;
      let bytes = 0;
      for (const name of readdirSync(dir)) {
        if (!/\.hdr$/i.test(name)) continue;
        const file = resolve(dir, name);
        if (!existsSync(file.replace(/\.hdr$/i, ".ibl"))) continue;
        bytes += statSync(file).size;
        rmSync(file);
        count++;
      }
      console.log(`drop-baked-hdrs: removed ${count} .hdr file(s) with a baked .ibl (${(bytes / 1e6).toFixed(1)} MB)`);
    },
  };
}

/** Build only: the guard against missing build files (src/app/staleBuild.ts), inline and first in the page's head. */
function staleBuildGuard(): Plugin {
  return {
    name: "stale-build-guard",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "script", children: `(${installStaleBuildGuard.toString()})(window);`, injectTo: "head-prepend" },
    ],
  };
}

export default defineConfig(({ command, mode }) => ({
  define: buildDefines({ production: command === "build" || mode === "production" }),
  // VITE_LAN=1 (npm run dev:lan): self-signed HTTPS so phones on the LAN get a secure context (AudioWorklet, WebGPU).
  plugins: [
    sandboxSave(),
    envSave(),
    dropBakedHdrs(),
    staleBuildGuard(),
    ...(process.env.VITE_LAN ? [basicSsl()] : []),
  ],
  build: {
    // Hashed build output goes to dist/build, apart from the unhashed public/assets files (different cache rules).
    assetsDir: "build",
    // Babylon (engine + PBR + post-processing + Havok glue) is ~2.7 MB minified even when tree-shaken.
    chunkSizeWarningLimit: 3000,
    rolldownOptions: {
      output: {
        // The Babylon modules the entry loads anyway go into their own file: its hash only changes when Babylon (or what we
        // use of it) does, so a game update does not make returning players download the engine again. `$initial` keeps the
        // lazily imported modules (shader variants, loaders) out of it.
        codeSplitting: {
          groups: [
            {
              name: "babylon",
              test: /node_modules[\\/]@babylonjs[\\/]/,
              tags: ["$initial"],
              includeDependenciesRecursively: false,
            },
          ],
        },
      },
    },
  },
  // Havok ships a .wasm file; keep it out of dep pre-bundling so it loads correctly.
  optimizeDeps: {
    exclude: ["@babylonjs/havok"],
  },
}));
