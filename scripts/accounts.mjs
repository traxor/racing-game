// Accounts service from source: npm run accounts [-- --try]   (setup: docs/ACCOUNTS.md)
// Reads .env.accounts when it exists. --try also serves a bare sign-in page at PLAY_ORIGIN, in place of the game's dev server.
import { existsSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "vite";

if (existsSync(".env.accounts")) process.loadEnvFile(".env.accounts");

const tryPage = (api) => `<!doctype html><meta charset="utf-8"><title>Accounts test page</title>
<body style="font:16px system-ui;max-width:44rem;margin:3rem auto">
<h1>Accounts test page</h1>
<p><button data-go="sign-in/social" data-provider="google">Sign in with Google</button>
<button data-go="sign-in/social" data-provider="discord">Sign in with Discord</button></p>
<p><button data-go="link-social" data-provider="google">Link Google</button>
<button data-go="link-social" data-provider="discord">Link Discord</button>
<button id="out">Sign out</button></p>
<p id="error" style="color:#b00"></p><pre id="me">loading</pre>
<script type="module">
const api = ${JSON.stringify(api)};
const post = (path, body) => fetch(api + "/api/auth/" + path, { method: "POST", credentials: "include",
  headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const show = (id, text) => { document.getElementById(id).textContent = text; };
const failed = new URLSearchParams(location.search).get("error");
if (failed) show("error", "Sign-in failed: " + failed);
for (const b of document.querySelectorAll("[data-go]")) b.onclick = async () => {
  const r = await post(b.dataset.go, { provider: b.dataset.provider, callbackURL: location.origin + "/" });
  const d = await r.json().catch(() => ({}));
  if (d.url) location.href = d.url; else show("error", r.status + " " + JSON.stringify(d));
};
document.getElementById("out").onclick = async () => { await post("sign-out", {}); location.href = "/"; };
try {
  const r = await fetch(api + "/v1/me", { credentials: "include" });
  show("me", r.status === 401 ? "Signed out" : JSON.stringify(await r.json(), null, 2));
} catch { show("me", "The accounts service does not answer"); }
</script>`;

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  logLevel: "error",
  cacheDir: "node_modules/.vite-headless", // never the browser dev server's cache (see run-ts.mjs)
  optimizeDeps: { noDiscovery: true, include: [] },
});
let page = null;
try {
  const { runAccountsCli } = await vite.ssrLoadModule("/src/accounts/main.ts");
  await runAccountsCli(async () => {
    page?.close();
    await vite.close();
  });
  if (process.argv.includes("--try")) {
    const { parseAccountsConfig } = await vite.ssrLoadModule("/src/accounts/config.ts");
    const { playOrigin, baseUrl } = parseAccountsConfig(process.env);
    const at = new URL(playOrigin);
    page = createHttpServer((_req, res) => {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(tryPage(baseUrl));
    });
    await new Promise((resolve, reject) => {
      page.once("error", reject);
      page.listen(Number(at.port) || 80, at.hostname, resolve);
    });
    console.log(`test page: ${playOrigin}`);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  await vite.close();
  process.exit(2);
}
