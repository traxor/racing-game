# PLAN v11: deploying to a Raspberry Pi and Cloudflare

> Status: the production route is now Cloudflare Pages + Fly.io, set up in `docs/DEPLOY.md`. The code changes below
> (server `HOST` / `ALLOWED_ORIGINS` / `MAX_CONNECTIONS` / `/healthz`, `VITE_GAME_SERVER`, `build/` + `_headers`, the
> sliced server race build) are done. This file stays as the Raspberry Pi / Cloudflare Tunnel guide.

Goal, in three stages:

1. **Stage 1: everything on the Pi, reached as `localhost`.** The static build and the multiplayer server both run on the Pi.
2. **Stage 2: static client on Cloudflare Pages (free).** `https://<project>.pages.dev` or your own domain.
3. **Stage 3: the multiplayer server stays on the Pi**, reachable from the internet as `wss://race.<your-domain>` through
   a Cloudflare Tunnel (free, no port forwarding, home IP not exposed).

```
 browser ──https──> Cloudflare Pages (dist/: JS, wasm, textures, HDR/IBL skies)      static, cached at the edge
    │
    └──wss──> Cloudflare edge ──tunnel──> cloudflared on the Pi ──ws://127.0.0.1:8787──> npm run server
```

## What the code does today (facts the plan relies on)

- `npm run build` produces a fully static `dist/` (Vite). Nothing at runtime needs a backend except online multiplayer.
  The dev-only Vite middlewares (`/__sandbox/scenario`, `/__dev/save-env`) don't exist in the build, so the sandbox's
  Save doesn't work there. That's fine.
- `public/` is 68 MB over 75 files. The largest file is 5.1 MB (`snow_field_2k.hdr`), well under the Pages limits
  (25 MiB per file, 20,000 files).
- The game needs a **secure context** (HTTPS or `localhost`): AudioWorklet (engine audio) and WebGPU are blocked on
  plain `http://` from a LAN IP or hostname. That decides how Stage 1 gets reached.
- `npm run server` (`scripts/server.mjs`) loads the TypeScript sources through Vite's SSR loader, so it needs the full
  `npm ci` (devDependencies included). It listens on **`0.0.0.0`** (hard-coded), port `DEFAULT_PORT` = 8787
  (`--port` / `PORT` override it).
- Plain HTTP to the server gets a 426. WebSocket upgrades are accepted from **any Origin** (no check).
- The client's default server URL is **the page's own hostname + `:8787`** (`ui/menu/MenuUi.ts` `loadOnlinePrefs`,
  `main.ts` `sandboxSetup`), using `wss` on https pages. On Pages that would be `wss://<project>.pages.dev:8787`, which is
  wrong, so Stage 2 needs a build-time override. The URL the player last used is saved in localStorage and wins over
  the default.
- The client pings every 500 ms (`NetClient`), so proxy idle timeouts (Cloudflare closes idle WebSockets after ~100 s)
  never fire.
- The protocol has a version (`PROTOCOL_VERSION` = 7) that old clients are checked against. **Deploy the client and
  the server together** whenever the protocol changes.
- The debug channel (`--debug`) trusts loopback peers. **Behind a tunnel or reverse proxy every peer looks like
  loopback**, so never run `--debug` on the public server (`GameServer.ts` already warns about this).

## Prerequisites

- **Pi:** a Pi 4 or 5 with 4 GB or more, **64-bit** Raspberry Pi OS Lite (Bookworm or newer), wired Ethernet if possible
  (jitter matters more than bandwidth).
- **Node 22 LTS arm64** on the Pi, from NodeSource or `nvm`. Distro Node is usually too old.
- **Stage 3:** a domain whose DNS is on Cloudflare (the free plan is fine; a domain costs around $10 a year). Without a
  domain you can only use a throwaway `*.trycloudflare.com` quick tunnel, which gets a new URL every run. It's fine for
  a test, not for players.

---

## Stage 1: run everything on the Pi, open it as localhost

### 1a. Get the code onto the Pi and check the server

```bash
# on the Pi
git clone <repo-url> ~/racing-game && cd ~/racing-game
npm ci                     # full install: the server loads TS through Vite
npm run netsim             # headless network acceptance run: proves Havok wasm + server work on arm64
```

**Risk to check first:** `npm ci` installs TypeScript 7 (a native binary) and `typescript5`. If either fails on
linux-arm64, install with `--omit=optional`, or skip the type check on the Pi (the server doesn't need `tsc`). Step 1d
removes the problem for good.

**Performance check:** the server runs Havok and the race logic headless for up to `MAX_PLAYERS` cars plus server-side
bots. While a full bot race runs (`npm run netbot -- ws://localhost:8787 Bot 0 striker --ai hard` a few times, or the
lobby bot counter), watch `top` and the server log for "not keeping up". A Pi 5 should be comfortable; on a Pi 4,
measure the tick time before relying on 8 cars.

### 1b. The static build

Build on the Mac (faster, and needs no TS 7 on the Pi), then copy:

```bash
npm run build
```

```bash
rsync -av --delete dist/ pi@raspberrypi.local:~/racing-game-www/
```

Serve it on the Pi with any static server, on loopback only:

```bash
npx --yes serve -l tcp://127.0.0.1:8080 ~/racing-game-www
```

(Or Caddy with `file_server`, which Stage 3 can reuse. `npm run preview` also works but runs Vite on the Pi.)

### 1c. "localhost" from your laptop: an SSH tunnel

The Pi's own browser would struggle with this renderer, so play from the laptop. Forward both ports so the page really
is `http://localhost`, a secure context, and the default server URL (`ws://localhost:8787`) just works:

```bash
ssh -N -L 8080:127.0.0.1:8080 -L 8787:127.0.0.1:8787 pi@raspberrypi.local
```

Then open `http://localhost:8080`. For other devices on the LAN (phones), use the HTTPS route instead: Caddy with
`tls internal` on the Pi, or `npm run dev:lan`.

### 1d. Code changes for Stage 1

1. **Server host flag:** `scripts/server.mjs` gets `--host` / `HOST` env (default `0.0.0.0` as today). Run it with
   `HOST=127.0.0.1` behind the SSH tunnel or cloudflared.
2. **Bundled server (recommended):** add `npm run build:server`, a Vite SSR build of a small entry (what
   `scripts/server.mjs` does, minus `createServer`/`ssrLoadModule`) into `dist-server/server.mjs`, with
   `HavokPhysics.wasm` copied next to it. The Pi then needs only Node and that folder: no `npm ci`, no TS 7, faster
   start. Build it on the Mac and rsync it with the client.
3. **systemd unit** `deploy/racing-server.service`: `User=pi`, `Environment=HOST=127.0.0.1 PORT=8787`,
   `ExecStart=/usr/bin/node /home/pi/racing-game-server/server.mjs` (or `npm run server` before step 2),
   `Restart=always`, `NoNewPrivileges=true`. Enable it with `sudo systemctl enable --now racing-server`. It already
   shuts down cleanly on SIGTERM.
4. **`deploy/deploy-pi.sh`** (run on the Mac): build client + server, rsync both, `ssh pi sudo systemctl restart
   racing-server`.

**Done when:** `http://localhost:8080` through the SSH tunnel loads, an offline race runs, and Online -> Connect
(default URL) joins the Pi's lobby with a bot.

---

## Stage 2: static client on Cloudflare Pages

### 2a. Code changes

1. **Configurable server URL at build time:** a `VITE_GAME_SERVER` env var (for example `wss://race.example.com`). One
   helper (for example `net/defaultServerUrl.ts`) returns it when set and otherwise falls back to today's
   `hostname:8787` rule. Use it in `MenuUi.loadOnlinePrefs` and `main.ts sandboxSetup`. Add a `unit:` check for the
   fallback logic (pure function of env + location). Typed in `src/vite-env.d.ts`.
   - Saved prefs: a player who once saved `ws://localhost:8787` keeps it. Either ignore a saved URL that is
     `localhost` while the page isn't, or accept it, since the Online screen lets you edit it.
2. **Separate hashed build output from `public/assets/`:** set `build.assetsDir: "build"` in `vite.config.ts`. Vite's
   hashed bundles then live under `/build/*` and can be cached forever, while the unhashed textures and skies under
   `/assets/*` get a shorter cache.
3. **`public/_headers`** (Pages reads it from the output root):
   ```
   /build/*
     Cache-Control: public, max-age=31536000, immutable
   /assets/*
     Cache-Control: public, max-age=604800
   /*
     X-Content-Type-Options: nosniff
     Referrer-Policy: strict-origin-when-cross-origin
   ```
   `index.html` keeps Pages' default (revalidate), so a deploy is picked up on the next load. If a texture or sky ever
   changes in place, rename the file, or accept that clients may hold the old one for up to a week.
4. **`manifest.webmanifest`** already exists. Check that its `start_url` / `scope` are relative.

### 2b. Deploying

Recommended: **direct upload with Wrangler from the Mac or CI**. It avoids depending on Cloudflare's build image
supporting TS 7 / Vite 8.

```bash
npx wrangler login
```

```bash
VITE_GAME_SERVER=wss://race.example.com npm run build
```

```bash
npx wrangler pages deploy dist --project-name racing-game --branch main
```

Later, a GitHub Action on push to `main` does the same with a `CLOUDFLARE_API_TOKEN` secret (Pages: Edit permission
only) and `VITE_GAME_SERVER` as a repository variable. Preview deploys of other branches come free (`<branch>.<project>.pages.dev`).

Free plan: unlimited bandwidth and requests for static files, 500 deploys a month. A custom domain
(`play.example.com`) is a CNAME added in the Pages dashboard.

**Done when:** the pages.dev URL loads on desktop and phone, the Network tab shows `HavokPhysics*.wasm` served as
`application/wasm`, the skies load from `.ibl`, a repeat load hits the cache for `/build/*`, and there are no console
errors on WebGPU and `?engine=webgl`.

---

## Stage 3: the multiplayer server on the Pi, behind a Cloudflare Tunnel

Why a tunnel: the Pages site is HTTPS, so browsers only allow `wss://`, which needs a real TLS certificate. Cloudflare
Tunnel gives you one, needs no router port forwarding, works behind CGNAT, and doesn't expose your home IP. WebSockets
pass through by default.

### 3a. Set up cloudflared on the Pi

```bash
# install cloudflared (arm64 .deb from Cloudflare's apt repo), then:
cloudflared tunnel login                       # pick the domain
cloudflared tunnel create racing
cloudflared tunnel route dns racing race.example.com
```

`/etc/cloudflared/config.yml`:

```yaml
tunnel: racing
credentials-file: /home/pi/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: race.example.com
    service: http://127.0.0.1:8787
  - service: http_status:404
```

```bash
sudo cloudflared service install && sudo systemctl enable --now cloudflared
```

The game server keeps `HOST=127.0.0.1`, so nothing listens on the LAN or the internet except through the tunnel.

### 3b. Server hardening (code changes)

1. **Origin allowlist:** `ALLOWED_ORIGINS` env (comma-separated, for example
   `https://racing-game.pages.dev,https://play.example.com,http://localhost:8080`). The `upgrade` handler in
   `server/wsServer.ts` answers 403 when `Origin` is set and not listed. Unset means today's behaviour (allow all), so
   netsim, netbot and the sandbox keep working. Add a `unit:` check for the matcher. (Non-browser clients can fake
   `Origin`; this stops other websites from embedding your server, not a determined client. `validate.ts` stays the
   real guard.)
2. **Connection cap:** refuse new sockets past a small limit (for example 32 per server) before the protocol hello.
   One room of `MAX_PLAYERS` needs far fewer.
3. **Real client IP for logs only:** behind the tunnel `remoteAddress` is 127.0.0.1. Log `CF-Connecting-IP` when
   present, but **never** use it for trust: the debug trust stays off because `--debug` is never passed in production.
4. **Light health check:** the 426 reply on plain HTTP already shows the server is up. Optionally serve `GET /healthz`
   with `200 ok {protocol: 7}` for monitoring.

### 3c. Client

Built with `VITE_GAME_SERVER=wss://race.example.com` (Stage 2). The Online screen still lets anyone type another
server, so LAN play (`ws://<pi>:8787` on an http localhost page) keeps working.

### 3d. Latency caveats

Traffic goes player -> nearest Cloudflare edge -> tunnel -> Pi. That usually adds 10-40 ms over a direct connection.
For friends in the same region that's fine; the client already interpolates snapshots and adapts its input lead to the
RTT. Check it with `?netstats` (rtt, late inputs) from a phone on mobile data.

**Fallback if the tunnel's latency or jitter is too high:** forward a port on the router to the Pi, put Caddy in front
with automatic Let's Encrypt (`race.example.com { reverse_proxy 127.0.0.1:8787 }`) and a DDNS updater (Cloudflare's
API works). It's lower latency but exposes your home IP, and needs an open port.

**Done when:** from a phone on mobile data, the Pages site -> Online -> Connect joins the Pi's lobby. Two players plus
bots finish a race on Frostline (the heaviest server map: ice holes) without "not keeping up" drops, `?netstats` shows
stable RTT, and a connection from another origin (for example a `file://` page) is refused with 403.

---

## Stage 4: operations

- **One deploy script for both halves** (`deploy/deploy.sh`): build the client with `VITE_GAME_SERVER`, build the
  server bundle, `wrangler pages deploy`, rsync the server to the Pi, restart the service. When the protocol changes,
  deploy the server first: old clients then get the version error rather than desync.
- **Logs:** `journalctl -u racing-server -f`, `journalctl -u cloudflared -f`.
- **Updates and reboots:** both services are `enable`d, so they come back after a power cut. Unattended-upgrades for
  the OS; restart the game server at a quiet hour if you want a clean process.
- **SD card wear:** the server writes nothing to disk except logs. Optionally set `Storage=volatile` in journald.
- **Monitoring (optional):** a free UptimeRobot or Cloudflare health check on `https://race.example.com/healthz`.

## Work packages (in order)

| # | Change | Files | Check |
|---|--------|-------|-------|
| 1 | `--host` / `HOST` for the server | `scripts/server.mjs` | `HOST=127.0.0.1 npm run server` |
| 2 | Bundled server build | new `scripts/build-server.mjs` (or Vite SSR config), `package.json` | run `node dist-server/server.mjs` on the Pi, `npm run netsim` still green |
| 3 | systemd unit + deploy script | `deploy/` | reboot the Pi, the server comes back |
| 4 | `VITE_GAME_SERVER` default URL helper | `net/defaultServerUrl.ts`, `MenuUi.ts`, `main.ts`, `vite-env.d.ts`, `unit:` check | `npm run sim -- unit` |
| 5 | `build.assetsDir: "build"` + `_headers` | `vite.config.ts`, `public/_headers` | `npm run build`, check `dist/build/` |
| 6 | Pages project + first Wrangler deploy | (dashboard) | loads on pages.dev |
| 7 | cloudflared tunnel on the Pi | `/etc/cloudflared/config.yml` | `wss://race.example.com` connects |
| 8 | Origin allowlist + connection cap (+ `/healthz`) | `server/wsServer.ts`, `scripts/server.mjs`, `unit:` check | 403 from a foreign origin, netsim green |
| 9 | GitHub Action for Pages (optional) | `.github/workflows/pages.yml` | push to main deploys |

Items 1-3 cover Stage 1, 4-6 Stage 2, and 7-8 Stage 3. Items 1, 4, 5 and 8 are small code changes and must keep
`npm run sim` and `npm run netsim` green.
