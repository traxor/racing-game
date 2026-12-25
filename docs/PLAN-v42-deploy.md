# Plan: accounts live on hildr.dev

Status: draft for review, 2026-12-25. Nothing here has been done. What is being deployed: `docs/PLAN-v42-accounts.md`; settings and
commands in general: `docs/ACCOUNTS.md`.

## Target

```
 player's browser
   ├─ https://play.hildr.dev      Cloudflare Pages     the game (same project as racing-game-eft.pages.dev)
   ├─ https://accounts.hildr.dev  Cloudflare edge ──tunnel──> home server: cloudflared ──> accounts:8790 ──> SQLite volume
   └─ wss://racing-game-server.fly.dev                 the race server, unchanged

 GitHub Actions ──publishes image──> ghcr.io <──asks every 5 min── home server
```

- **Only the accounts service runs at home.** The game's files stay on Cloudflare and races stay on Fly, so when the home server is
  down people still play, and signed-in progress waits in their browser.
- **No port is opened** on the router or the host. `cloudflared` connects outwards (port 7844), and the DNS record points at
  Cloudflare, so it does not show the home address.
- **Both names sit directly under `hildr.dev`.** The free certificate covers one level (`accounts.hildr.dev`), not two
  (`accounts.play.hildr.dev`). `.dev` works over https only, which this is.
- The names are easy to change now and hard after launch: a browser save belongs to its address, and the sign-in callbacks contain it.

## Step 1: merge, with everything switched off

- [ ] Commit, bring the branch up to date with `main`, bump the version, open the PR.
- [ ] In that PR, add `https://play.hildr.dev` to `ALLOWED_ORIGINS` in `fly.toml`. Without it, online play fails from the new address.
- [ ] Merge. No `VITE_ACCOUNTS_URL` or `VITE_PLAY_URL` is set, so players see no change.
- [ ] Make the new package `racing-game-accounts` public on GitHub. It holds only code that is in this repository, no secrets.

**Check:** the `publish-accounts` job is green. It is the first time the image is built, apart from the PR's own test job.

## Step 2: play.hildr.dev

- [ ] Cloudflare > Workers & Pages > the game's project > Custom domains > add `play.hildr.dev`. Cloudflare makes the DNS record.

**Check:** the game loads there, an online lobby opens, and `https://play.hildr.dev/privacy` shows the privacy page.

## Step 3: the sign-in apps

Make **new** apps for production; development ones for `localhost` stay separate.

| | Google | Discord |
|---|---|---|
| Where | Cloud console > Google Auth Platform > Clients > Web application | Developer portal > New application > OAuth2 |
| Callback | `https://accounts.hildr.dev/api/auth/callback/google` | `https://accounts.hildr.dev/api/auth/callback/discord` |
| Permissions | `openid` only | `identify` only (asked for by the service) |
| Also | Home page `https://play.hildr.dev`, privacy `https://play.hildr.dev/privacy`, authorised domain `hildr.dev`; audience External | Terms are optional; privacy link as for Google |

Google shows the app's name only after **brand verification**, which wants `hildr.dev` confirmed in Search Console (a DNS record).
Submit it early, since its duration is not ours to control. It may also want a privacy link on the home page itself: if so, add one next
to Credits. Discord alone is enough to start: the service runs with any one provider.

## Step 4: the home server

Needs Docker with Compose, systemd, `flock`, and an **x86-64** processor: CI builds for that only. On a Raspberry Pi or other ARM
machine, CI must build a second variant first.

- [ ] Cloudflare Zero Trust > Networks > Tunnels: create a tunnel `home-accounts`, public hostname `accounts.hildr.dev`, service
      `http://accounts:8790`. Copy its token. A tunnel of its own means the token opens nothing else at home.
- [ ] Copy `deploy/home/` to the server. As root, create `/opt/stacks/racing-game-accounts/` with:
  - `compose.yaml`: `accounts.compose.yaml` from the repository
  - `tunnel.env`: `TUNNEL_TOKEN=...`
  - `accounts.env`:

    ```
    PLAY_ORIGIN=https://play.hildr.dev
    BASE_URL=https://accounts.hildr.dev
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
curl https://accounts.hildr.dev/healthz
```

It answers with the merged commit. `curl -i https://accounts.hildr.dev/v1/me` is refused, and `docker compose ps` shows no published
port.

### Exposing it properly

| Concern | Answer |
|---|---|
| Reaching the rest of the home network | The container has no host port, a read-only disk, no root and no extra rights. It can still open connections outwards, which sign-in needs; put the machine on its own VLAN if the router can |
| Other websites using a player's sign-in | Only `PLAY_ORIGIN` may read answers or change anything; the cookie is host-only, HttpOnly and SameSite=Lax |
| Other sites on `hildr.dev` | Browsers count them as the same site, so the Origin check is what protects accounts. Don't host pages there that you don't trust |
| Floods and guessing | Built in: 20 sign-ins a minute per address, 120 requests a minute per player, a size limit. Add one Cloudflare rate limiting rule for the hostname as an outer wall |
| Cloudflare extras | **No Access login page and no bot challenge** on `accounts.hildr.dev`: the game's background requests can't answer them, and sync would stop |
| Caching | Nothing to do: every answer says `no-store`. Don't add a "cache everything" rule that covers this hostname |
| Cloudflare sees the traffic | True of any tunnel: it decrypts at its edge. The privacy page says so |

## Step 5: try it for real, hidden from players

- [ ] `gh variable set VITE_ACCOUNTS_URL --body "https://accounts.hildr.dev"`, then run the CI workflow on `main`.
- [ ] Open `https://play.hildr.dev/?debug`. Sign-in shows in debug mode only. Anyone who knows `?debug` could find it; that is harmless.

**Check, with your own accounts:**

- [ ] Sign in with Google and with Discord; link the second to the first.
- [ ] Buy a part on the computer, see it on the phone. Safari on iPhone is the one to test: still signed in the next day?
- [ ] `docker compose stop accounts`, race, start it again: the cash arrives.
- [ ] **Restore a backup** once, with the commands in `docs/ACCOUNTS.md`.
- [ ] Turn on the updater, merge something small, see it arrive.
- [ ] Reboot the home server: everything comes back by itself.

## Step 6: backups and alarms, before anyone else signs in

- [ ] The service writes a copy every night inside its own volume. Fetch these to **another machine** every night:
      `docker compose cp accounts:/data/backups/. <folder>`, then your usual backup tool. **Not built yet:** it depends on that machine.
- [ ] Delete those copies after 14 days too: the privacy page promises that a deleted account is gone from backups by then.
- [ ] An outside check of `https://accounts.hildr.dev/healthz` every few minutes that messages you when it fails. One at home would go down
      together with the server.

## Step 7: open it to players

1. **Move players first.** `gh variable set VITE_PLAY_URL --body "https://play.hildr.dev"` and deploy. The old address then offers
   "The game has moved" and takes the save along. Sign-in is hidden there, as it cannot work from `pages.dev`.
2. **Then release sign-in**, in one PR: `FEATURE_PREVIEW.accounts: false`, release notes, and `og:url` / `og:image` in `index.html` to the
   new address.
3. Keep the old address for at least six months.

## If something goes wrong

| Problem | Do |
|---|---|
| Home server or internet down | Nothing is lost: the game goes on, and changes are sent later |
| A bad update | The updater goes back by itself and skips that image |
| Damaged database | Restore last night's copy. Up to a day of progress can be missing |
| Sign-in must go off at once | Stop the `accounts` container. Players keep their progress in the browser. Don't unset `VITE_ACCOUNTS_URL` for this: signed-in players would see their old guest save |
| The auth secret leaked | Replace it and restart: everyone signs in again, no progress is lost |
| The tunnel token leaked | Rotate it in Cloudflare, put the new one in `tunnel.env`, `docker compose up -d` |

## Not now

**The race server at home.** `racing-game-server` already has a home image and updater, and could be `race.hildr.dev` through a tunnel.
But races are sensitive to delay, a home restart ends them, and Fly works. Decide it apart from accounts.

## Who does what

| You | Claude, once you say so |
|---|---|
| Cloudflare, Google and Discord dashboards; all secrets; commands on the server; the first real sign-ins | The PRs of steps 1 and 7, an ARM image if needed, the script that fetches backups, help with any check that fails |

## Needed from you

1. The home server: processor (`uname -m`), system, and does Docker already run there? Is a Cloudflare tunnel on it already?
2. Which other machine keeps the backups?
3. Are `play.hildr.dev` and `accounts.hildr.dev` free, and do you like the names?
