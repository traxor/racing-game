# Plan: accounts live on hildr.dev

Status: draft for review, 2026-12-25. Nothing here has been done, apart from the PR of step 1. What is being deployed: `docs/PLAN-v42-accounts.md`; settings and
commands in general: `docs/ACCOUNTS.md`.

## Target

```
 player's browser
   ├─ https://lane-war.hildr.dev          Cloudflare Pages: the game (same project as racing-game-eft.pages.dev)
   ├─ https://lane-war-account.hildr.dev  Cloudflare ──tunnel──> game VM at home: cloudflared ──> accounts:8790 ──> SQLite
   └─ wss://racing-game-server.fly.dev    the race server; can move home later (step 8)

 GitHub Actions ──publishes image──> ghcr.io <──asks every 5 min── game VM
```

- **Where at home:** the isolated game VM (Proxmox, Debian 13, x86-64), next to the race server that already runs there. Its network has
  internet but cannot reach the home network, the Docker VM or Proxmox, which is what a public service needs. The two containers need
  little: the race server has a 1 GB limit of the VM's 2 GB, so give `accounts` 256 MB and `tunnel` 128 MB.
- **Only the accounts service runs at home.** The game's files stay on Cloudflare and races stay on Fly, so when the home server is
  down people still play, and signed-in progress waits in their browser.
- **No port is opened** on the router or the host. `cloudflared` connects outwards (port 7844), and the DNS record points at
  Cloudflare, so it does not show the home address.
- **`lane-war-account`, not `account.lane-war`:** Cloudflare's free certificate covers one level under `hildr.dev`. With two levels the
  browser refuses the connection, unless a paid certificate add-on is bought. `.dev` works over https only, which this is.
- The names are easy to change now and hard after launch: a browser save belongs to its address, and the sign-in callbacks contain it.

## Step 1: merge, with everything switched off

- [ ] Commit, bring the branch up to date with `main`, bump the version, open the PR.
- [ ] In that PR, add `https://lane-war.hildr.dev` to `ALLOWED_ORIGINS` in `fly.toml`. Without it, online play fails from the new address.
- [ ] Merge. No `VITE_ACCOUNTS_URL` or `VITE_PLAY_URL` is set, so players see no change.
- [ ] Make the new package `racing-game-accounts` public on GitHub. It holds only code that is in this repository, no secrets.

**Check:** the `publish-accounts` job is green. It is the first time the image is built, apart from the PR's own test job.

## Step 2: lane-war.hildr.dev

- [ ] Cloudflare > Workers & Pages > the game's project > Custom domains > add `lane-war.hildr.dev`. Cloudflare makes the DNS record.

**Check:** the game loads there, an online lobby opens, and `https://lane-war.hildr.dev/privacy` shows the privacy page.

## Step 3: the sign-in apps

Make **new** apps for production; development ones for `localhost` stay separate.

| | Google | Discord |
|---|---|---|
| Where | Cloud console > Google Auth Platform > Clients > Web application | Developer portal > New application > OAuth2 |
| Callback | `https://lane-war-account.hildr.dev/api/auth/callback/google` | `https://lane-war-account.hildr.dev/api/auth/callback/discord` |
| Permissions | `openid` only | `identify` only (asked for by the service) |
| Also | Home page `https://lane-war.hildr.dev`, privacy `https://lane-war.hildr.dev/privacy`, authorised domain `hildr.dev`; audience External | Terms are optional; privacy link as for Google |

Google shows the app's name only after **brand verification**, which wants `hildr.dev` confirmed in Search Console (a DNS record).
Submit it early, since its duration is not ours to control. It may also want a privacy link on the home page itself: if so, add one next
to Credits. Discord alone is enough to start: the service runs with any one provider.

## Step 4: the home server

On the game VM. It has Docker with Compose and systemd; check `flock` (`command -v flock`). Docker needs `sudo` there.

- [ ] Cloudflare Zero Trust > Networks > Tunnels: create a tunnel `lane-war`, public hostname `lane-war-account.hildr.dev`, service
      `http://accounts:8790`. Copy its token. Keep this tunnel for the game only, so its token opens nothing else at home.
- [ ] Copy `deploy/home/` to the server. As root, create `/opt/stacks/racing-game-accounts/` with:
  - `compose.yaml`: `accounts.compose.yaml` from the repository
  - `tunnel.env`: `TUNNEL_TOKEN=...`
  - `accounts.env`:

    ```
    PLAY_ORIGIN=https://lane-war.hildr.dev
    BASE_URL=https://lane-war-account.hildr.dev
    TRUST_CF_CONNECTING_IP=1
    BETTER_AUTH_SECRET=<output of: openssl rand -hex 32>
    GOOGLE_CLIENT_ID=
    GOOGLE_CLIENT_SECRET=
    DISCORD_CLIENT_ID=
    DISCORD_CLIENT_SECRET=
    ```

- [ ] `chmod 600` both env files. Keep a copy of the secrets in your password manager, never in the repository or on GitHub.
- [ ] Start it (commands in `docs/ACCOUNTS.md`, "At home", step 5), but **leave the updater off** until step 5 has passed.

**Check:**

```bash
curl https://lane-war-account.hildr.dev/healthz
```

It answers with the merged commit. `curl -i https://lane-war-account.hildr.dev/v1/me` is refused, and `docker compose ps` shows no published
port.

### Exposing it properly

| Concern | Answer |
|---|---|
| Reaching the rest of the home network | The container has no host port, a read-only disk, no root and no extra rights. It can still open connections outwards, which sign-in needs; that is why it goes on the isolated VM, whose network cannot reach the home |
| Other websites using a player's sign-in | Only `PLAY_ORIGIN` may read answers or change anything; the cookie is host-only, HttpOnly and SameSite=Lax |
| Other sites on `hildr.dev` | Browsers count them as the same site, so the Origin check is what protects accounts. You plan to host other things there: keep pages you don't trust on another domain |
| Floods and guessing | Built in: 20 sign-ins a minute per address, 120 requests a minute per player, a size limit. Add one Cloudflare rate limiting rule for the hostname as an outer wall |
| Cloudflare extras | **No Access login page and no bot challenge** on `lane-war-account.hildr.dev`: the game's background requests can't answer them, and sync would stop |
| Telling players apart | `TRUST_CF_CONNECTING_IP=1` reads the address Cloudflare adds. Do not turn on its "Remove visitor IP headers" setting, or all players share one limit |
| Caching | Nothing to do: every answer says `no-store`. Don't add a "cache everything" rule that covers this hostname |
| Cloudflare sees the traffic | True of any tunnel: it decrypts at its edge. The privacy page says so |

## Step 5: try it for real, hidden from players

- [ ] `gh variable set VITE_ACCOUNTS_URL --body "https://lane-war-account.hildr.dev"`, then run the CI workflow on `main`.
- [ ] Open `https://lane-war.hildr.dev/?debug`. Sign-in shows in debug mode only. Anyone who knows `?debug` could find it; that is harmless.

**Check, with your own accounts:**

- [ ] Sign in with Google and with Discord; link the second to the first.
- [ ] Buy a part on the computer, see it on the phone. Safari on iPhone is the one to test: still signed in the next day?
- [ ] `docker compose stop accounts`, race, start it again: the cash arrives.
- [ ] **Restore a backup** once, with the commands in `docs/ACCOUNTS.md`.
- [ ] Turn on the updater, merge something small, see it arrive.
- [ ] Reboot Proxmox: the VM and everything on it come back by themselves. The VM's automatic start has never been tried.

## Step 6: backups and alarms, before anyone else signs in

- [ ] The service writes a copy every night inside its own volume. The home server has **one disk and no backups**, so another VM is not
      enough: fetch them to other hardware. The Raspberry Pi that is always on suits: it may open SSH to the game VM (not the other way
      round), and the files are small. **Not built yet:** a nightly script with an SSH key that can only read the backups.
- [ ] Delete those copies after 14 days too: the privacy page promises that a deleted account is gone from backups by then.
- [ ] An outside check of `https://lane-war-account.hildr.dev/healthz` every few minutes that messages you when it fails. One at home would go down
      together with the server.

## Step 7: open it to players

1. **Move players first.** `gh variable set VITE_PLAY_URL --body "https://lane-war.hildr.dev"` and deploy. The old address then offers
   "The game has moved" and takes the save along. Sign-in is hidden there, as it cannot work from `pages.dev`.
2. **Then release sign-in**, in one PR: `FEATURE_PREVIEW.accounts: false`, release notes, and `og:url` / `og:image` in `index.html` to the
   new address.
3. Keep the old address for at least six months.

## Step 8, separate: races at home

The race server on the game VM held 60 updates a second in an 8-car race, so it can take over from Fly:

- [ ] Put it on the published image and the updater (`docs/DEPLOY.md`, section 5): updates are by hand today, and a server that lags behind
      a protocol change breaks online play.
- [ ] Same tunnel, second hostname `lane-war-race.hildr.dev`, on a Docker network it shares with the race server. Set
      `TRUST_CF_CONNECTING_IP=1` and add `https://lane-war.hildr.dev` to its `ALLOWED_ORIGINS`.
- [ ] Try it with friends through `?server=wss://lane-war-race.hildr.dev`, then set `VITE_GAME_SERVER`. Fly stays as the way back.

Do it after accounts work: one new thing at a time. An update at home ends the races on it, and players far from home get more delay.

## If something goes wrong

| Problem | Do |
|---|---|
| Home server or internet down | Nothing is lost: the game goes on, and changes are sent later |
| A bad update | The updater goes back by itself and skips that image |
| Damaged database | Restore last night's copy. Up to a day of progress can be missing |
| Sign-in must go off at once | Stop the `accounts` container. Players keep their progress in the browser. Don't unset `VITE_ACCOUNTS_URL` for this: signed-in players would see their old guest save |
| The auth secret leaked | Replace it and restart: everyone signs in again, no progress is lost |
| The tunnel token leaked | Rotate it in Cloudflare, put the new one in `tunnel.env`, `docker compose up -d` |

## Who does what

| You | Claude, once you say so |
|---|---|
| Cloudflare, Google and Discord dashboards; all secrets; commands on the server; the first real sign-ins | The PRs of steps 1 and 7, setup on the game VM (each change asked first), the script that fetches backups, help with any check that fails |

## Needed from you

1. Is `lane-war-account.hildr.dev` right? It must be fixed before step 3; `lane-war.hildr.dev` before step 2.
2. May the Raspberry Pi keep the backups?
