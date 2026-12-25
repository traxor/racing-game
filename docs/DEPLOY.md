# Deploying: Cloudflare Pages (client) + Fly.io (multiplayer server)

```
 browser ──https──> Cloudflare Pages   dist/: JS, wasm, textures, skies. Static, cached at the edge, free.
    └──wss──> Fly.io  racing-game-server.fly.dev  ->  node dist-server/server.mjs (Dockerfile, fly.toml)
                     one machine; stops when nobody is connected, starts on the next connection
                     (cold start ~4-5 s until the socket opens; the client waits up to 30 s and says "Waking up the server")
```

`.github/workflows/ci.yml` runs on every push and pull request:

- **Every push and PR:** quick checks: typecheck, lint, `npm run sim -- unit` and a build. That's a few minutes.
- **The full `npm run sim` and `npm run netsim` don't run in CI by default.** Run both locally before merging a PR:
  they take about 7 and 11 minutes on an M-series Mac, against 30-60 minutes each on GitHub's runners. To run them in
  CI anyway, use the Actions tab: "Run workflow" with "full" ticked (or `gh workflow run ci.yml --ref <branch> -f
  full=true`); they run as two parallel jobs (limit 90 minutes), and on `main` the deploys wait for them.
- **On `main`, after the quick checks:** deploys the server to Fly, then the client to Pages. The server goes first,
  so on a protocol change the new server is live before the new client.
- **On `main`, beside the deploys:** publishes the server image to GitHub's registry for a self-hosted server (section 5).
  It does not hold up Fly or Pages, and they do not wait for it.
- **PRs from this repository:** a Pages preview at `https://<branch>.<project>.pages.dev`. It talks to the production
  server, so it works as long as the PR doesn't change `PROTOCOL_VERSION`.
- **Docs-only changes** (`*.md`, `docs/`) skip CI.

Actions minutes: a private repo gets 2,000 free minutes a month on the Free plan; a public repo is unlimited. A PR
push costs roughly 5 minutes of runner time (quick check, preview), a push to `main` roughly 10 (quick check, deploys),
and a manual run with "full" another 60-120.

The one-time setup is below. Replace `racing-game-server` (Fly app) and `racing-game` (Pages project) with your own
names: both are global, so the obvious ones may be taken.

## 1. Fly.io: the server

```bash
brew install flyctl
fly auth signup            # or: fly auth login. Pay as you go needs a card on the account.
```

1. In `fly.toml`, set `app` to your app name and `primary_region` to the region nearest your players
   (`fly platform regions`). Set `ALLOWED_ORIGINS` to your Pages names (step 2): the production site and
   `https://*.<project>.pages.dev` for previews, plus any custom domain.
2. Create the app and deploy it once by hand:
   ```bash
   fly apps create racing-game-server
   fly deploy --ha=false
   ```
   `--ha=false` matters: Fly would otherwise start two machines, and two servers mean two separate lobbies.
3. Check it's up:
   ```bash
   curl https://racing-game-server.fly.dev/healthz       # {"ok":true,"protocol":<n>,"version":"<version>","commit":"<sha>"}
   fly logs                                             # "racing-game server listening ..."
   ```
4. Create a deploy token for CI:
   ```bash
   fly tokens create deploy -x 8760h                    # copy the output, starting with "FlyV1 ..."
   ```

## 2. Cloudflare Pages: the client

1. Create the project, with `main` as the production branch:
   ```bash
   npx wrangler login
   npx wrangler pages project create racing-game --production-branch main --force
   ```
   `--force` matters with Wrangler 4.17x+: without it, Wrangler hands the project to Cloudflare Workers instead (and
   rewrites package.json / vite.config.ts in the folder you run it from). Run it outside the repo. Cloudflare may add a
   suffix to the subdomain when the name is taken: this project is `https://racing-game-eft.pages.dev`, and
   `ALLOWED_ORIGINS` in `fly.toml` must name the real one.
2. Create an API token in Cloudflare: My Profile -> API Tokens -> Create Token -> Custom token. Give it one permission,
   **Account / Cloudflare Pages / Edit**, scoped to your account.
3. Find your **Account ID**: Cloudflare dashboard -> Workers & Pages -> right-hand sidebar (or `npx wrangler whoami`).

To try a deploy by hand before CI exists:

```bash
VITE_GAME_SERVER=wss://racing-game-server.fly.dev npm run build
npx wrangler pages deploy dist --project-name racing-game --branch main
```

## 3. GitHub: secrets and variables

Set these with the `gh` CLI from the repo folder, or under Settings -> Secrets and variables -> Actions. Each
`gh secret set` asks you to paste the value, so it never lands in your shell history.

```bash
gh secret set FLY_API_TOKEN              # from step 1.4
gh secret set CLOUDFLARE_API_TOKEN       # from step 2.2
gh secret set CLOUDFLARE_ACCOUNT_ID      # from step 2.3
gh variable set VITE_GAME_SERVER --body "wss://racing-game-server.fly.dev"
gh variable set CF_PAGES_PROJECT --body "racing-game"
```

Push to `main` (or run the workflow from the Actions tab: "Run workflow") and watch it under Actions.

## 4. Optional: custom domains

- **Client:** Pages project -> Custom domains -> add `play.example.com`. Cloudflare creates the DNS record if the domain
  is on Cloudflare. Add `https://play.example.com` to `ALLOWED_ORIGINS` in `fly.toml`. Change the `og:url` and `og:image`
  addresses in `index.html` too (link previews need full URLs).
- **Server:** `fly certs add race.example.com`, then create the DNS record Fly prints (a CNAME to
  `racing-game-server.fly.dev`). If the domain is on Cloudflare, set that record to **DNS only** (grey cloud) so Fly
  can issue the certificate. Set `gh variable set VITE_GAME_SERVER --body "wss://race.example.com"` and push.

### Build files across a deploy

A deploy removes the hashed files of the build before it. `public/404.html` makes Pages answer a missing file with a real 404,
which is never cached. Don't remove it: without a `404.html`, Pages answers every missing file with `index.html` and status 200,
and the `/build/*` rule in `public/_headers` lets browsers keep that for a year. A page that was open across a deploy, or holds
such a wrong copy, repairs itself: `src/app/staleBuild.ts` (inline in the built `index.html`) refetches wrong copies and reloads
the page once, never during a race. Check: `curl -I https://<site>/build/nope.js` must say 404 and `no-store`.

## 5. Optional: your own server at home

The CI job `publish-home` builds the same `Dockerfile`, starts the image once, and publishes it as
`ghcr.io/<owner>/racing-game-server:main` (and `:<commit>`). The machine at home fetches it by itself, so GitHub gets no
way in. Don't use a self-hosted Actions runner for this while the repository is public: a pull request could run code on it.

1. After the first run on `main`, make the package public (GitHub -> your profile -> Packages -> `racing-game-server` ->
   Package settings -> Change visibility). It holds only the server built from this public code. Then no login is needed.
2. In the server's `compose.yaml`, the service must be called `server` and use `image: racing-game-server:home`, without
   `build:`. Give that tag to the image you run now: `docker tag <current image> racing-game-server:home`.
3. Install the updater from `deploy/home/` (as root; the project folder is `/opt/stacks/racing-game`, else set `GAME_DIR` in
   the service):

```bash
install -m 755 update.sh /usr/local/sbin/racing-game-update
install -m 644 racing-game-update.service racing-game-update.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now racing-game-update.timer
```

Every 5 minutes it looks for a new `main` image. A new one must answer `/healthz`, or the server goes back to the one before
and waits for the next image. An update restarts the server, which ends the races on it. A green CI run means "published":
`/healthz` shows what runs at home.

| What | How |
|---|---|
| What the updater did | `journalctl -u racing-game-update` |
| Update now | `systemctl start racing-game-update` |
| Pause updates | `systemctl disable --now racing-game-update.timer` |
| Go back by hand | pause updates, `docker tag racing-game-server:previous racing-game-server:home`, `docker compose up -d --no-deps server` |

The same updater keeps the accounts service current (`GAME_SERVICE=accounts`): `docs/ACCOUNTS.md`, "At home".

## Day to day

| What | How |
|---|---|
| Server logs | `fly logs` |
| Is it running / stopped | `fly status` (a stopped machine is normal when nobody plays) |
| Server too slow ("not keeping up" in the log) | `fly scale vm performance-1x` (costs more), or move `primary_region` |
| Out of memory | `fly scale memory 2048` |
| Roll back the server | `fly releases`, then `fly deploy --image <previous image> --ha=false` |
| Roll back the client | Pages project -> Deployments -> an older one -> "Rollback to this deployment" |
| Costs | Fly dashboard -> Billing. A stopped machine costs almost nothing; you pay while players are connected. |

Server settings live in `fly.toml` `[env]` and are read by `src/server/cli.ts` (bundled into `dist-server/server.mjs`):

| Setting | Meaning |
|---|---|
| `ALLOWED_ORIGINS` | Origins that may open a socket (a request without an Origin header always may). |
| `MAX_CONNECTIONS` | Open WebSockets in all (default 32); more get 503. |
| `MAX_CONNECTIONS_PER_IP` | Open WebSockets per client address (default 0 = no cap, for local servers); more get 429. Fly sets 6: friends in one household share an address, but one address cannot fill the 8 seats alone. An IPv6 address counts as its /64. Loopback clients without the header (the server's own debug bots, netsim) are never counted. |
| `TRUST_FLY_CLIENT_IP` | `1` = the server runs behind Fly's proxy, so every socket's peer is the proxy and the client address is the `fly-client-ip` header. Without it the header is ignored (a client of a directly exposed server could write anything into it): leave it unset anywhere but Fly. With it set but no valid header on a connection, the socket address counts. |
| `TRUST_CF_CONNECTING_IP` | `1` = the server is reached through a Cloudflare Tunnel, so every socket's peer is `cloudflared` and the client address is the `cf-connecting-ip` header. Same rules as above: without it the header is ignored, and with no valid header the socket address counts. Set it only where Cloudflare is the way in: anyone who can reach the server's port directly can write the header and get round the per-address cap. Do not turn on Cloudflare's "Remove visitor IP headers" transform, or all players share one cap. Setting this and `TRUST_FLY_CLIENT_IP` together stops the server at startup. |

Per connection the server also keeps a message budget (`src/server/messageBucket.ts`): a burst of 3000 messages and 150 a
second, checked before a message is parsed. A real client sends about 66 a second (60 inputs, 2 pings, a pong) and can
deliver a 20 s backlog (about 1300 messages) at once after a stalled network, so it never reaches the limit; a message over
it is dropped and counted as a violation, and 50 violations kick the client. A throw while handling one client's message
logs its stack and drops only that client; a throw in a race's tick logs and aborts only that race (everybody returns to
the lobby). A client that sends a close frame and keeps its TCP connection open is destroyed after 1 s.

Never add `--debug` to the deployed server: the debug channel trusts loopback peers, and behind a
proxy that check means nothing.

## The Raspberry Pi route

Everything in `docs/PLAN-v11-deploy.md` (Caddy on the LAN, Cloudflare Tunnel) still works. Point `VITE_GAME_SERVER` at
the Pi's `wss://` address instead of Fly.

## Debug mode on the deployed site

The production client hides every dev tool (sandbox, test oval and dev maps, `window.__game`, debug URL flags, FPS
readout). Add `?debug` to the URL to turn them on; the browser remembers it until `?debug=0`. The menu's build label
then reads `v<version>+<commit> · production · DEBUG`. Dev maps online also need a server started with `--debug`
(the Fly server is not), so on the deployed server the lobby only offers the six menu maps.
