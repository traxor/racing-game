# Accounts service

Sign-in with Google or Discord, and the player's save. Plan and reasons: `docs/PLAN-v42-accounts.md`. The service, the game's screens
and the home scripts are built; nothing is deployed. The game shows sign-in only in a build with `VITE_ACCOUNTS_URL`, and until
`FEATURE_PREVIEW.accounts` is false only in debug mode.

## Run it on your machine

1. Create a development app at one provider or both, and register its callback address exactly:

   | Provider | Where | Callback address |
   |---|---|---|
   | Google | Google Cloud console > Google Auth Platform > Clients > Web application | `http://localhost:8790/api/auth/callback/google` |
   | Discord | Discord developer portal > your app > OAuth2 > Redirects | `http://localhost:8790/api/auth/callback/discord` |

   While the Google app is in testing, add your own address as a test user.
2. Put the settings in `.env.accounts` in the repository root (git ignores it):

   ```
   BETTER_AUTH_SECRET=<output of: openssl rand -hex 32>
   GOOGLE_CLIENT_ID=
   GOOGLE_CLIENT_SECRET=
   DISCORD_CLIENT_ID=
   DISCORD_CLIENT_SECRET=
   ```

   Leave a provider's two lines empty to run without it.
3. Stop the game's dev server (the test page takes its address), then start the service with its test page and open
   <http://localhost:5173>:

   ```bash
   npm run accounts -- --try
   ```

To try the game itself against it, start the service without `--try`, and the game with:

```bash
VITE_ACCOUNTS_URL=http://localhost:8790 npm run dev
```

Use `localhost`, not `127.0.0.1`: the cookie belongs to the name. The database is `.accounts/accounts.db`; with the service stopped,
delete that folder to start over.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `BETTER_AUTH_SECRET` | none | Signs the cookies; at least 32 characters. Changing it signs everybody out |
| `GOOGLE_CLIENT_ID` / `_SECRET`, `DISCORD_CLIENT_ID` / `_SECRET` | none | At least one provider |
| `PLAY_ORIGIN` | `http://localhost:5173` | The only site that may use the API |
| `BASE_URL` | `http://localhost:<PORT>` | Where browsers reach the service; callbacks start with it |
| `HOST`, `PORT` | `127.0.0.1`, `8790` | Where it listens (the image: `0.0.0.0`) |
| `BACKUP_DIR` | none | Nightly copies, 14 kept, and one before each table change (the image: `/data/backups`) |
| `DB_PATH` | `.accounts/accounts.db` | The database (the image: `/data/accounts.db`) |
| `TRUST_CF_CONNECTING_IP` | off | As on the game server (`docs/DEPLOY.md`): only behind a Cloudflare Tunnel |

`PLAY_ORIGIN` and `BASE_URL` must be https, except on localhost.

## Commands

| Command | Does |
|---|---|
| `npm run accounts [-- --try]` | Runs from source |
| `npm run accounts:check` | All checks, with stand-ins for Google and Discord (in CI too) |
| `npm run update:check` | The home updater, with a stand-in for docker |
| `npm run build:accounts` | One bundled file, `dist-accounts/accounts.mjs` |
| `docker build -f Dockerfile.accounts -t racing-game-accounts .` | The image; CI builds it and starts it once |

## At home

Needs Docker, a domain on Cloudflare and the updater from `docs/DEPLOY.md` section 5. The game must be on the same domain
(`play.<domain>`), or browsers will not send the cookie.

1. After the first run on `main`, make the package `racing-game-accounts` public, as for the game server.
2. In Cloudflare Zero Trust, make a tunnel with the public hostname `accounts.<domain>` pointing at `http://accounts:8790`.
3. Save `deploy/home/accounts.compose.yaml` as `/opt/stacks/racing-game-accounts/compose.yaml`. Next to it, both `chmod 600`:
   - `tunnel.env`: `TUNNEL_TOKEN=...`
   - `accounts.env`: `BETTER_AUTH_SECRET`, the provider settings, `PLAY_ORIGIN=https://play.<domain>`,
     `BASE_URL=https://accounts.<domain>`, `TRUST_CF_CONNECTING_IP=1`
4. Register `https://accounts.<domain>/api/auth/callback/<provider>` at each provider.
5. Start it, then install the updater:

```bash
docker pull ghcr.io/traxor/racing-game-accounts:main
docker tag ghcr.io/traxor/racing-game-accounts:main racing-game-accounts:home
cd /opt/stacks/racing-game-accounts && docker compose up -d
install -m 755 update.sh /usr/local/sbin/racing-game-update
install -m 644 racing-game-update-accounts.service racing-game-update-accounts.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now racing-game-update-accounts.timer
```

6. Point the game at it: repository variables `VITE_ACCOUNTS_URL=https://accounts.<domain>` and, to move players from the `pages.dev`
   address, `VITE_PLAY_URL=https://play.<domain>`. Add `https://play.<domain>` to the game server's `ALLOWED_ORIGINS`.

**Backups** are inside the data volume, so copy them to another machine too. Never copy the live `accounts.db`. To restore one:

```bash
docker compose stop accounts
docker compose run --rm --no-deps accounts node -e "const f=require('fs');for(const x of ['-wal','-shm'])f.rmSync('/data/accounts.db'+x,{force:true});f.copyFileSync('/data/backups/accounts-YYYY-MM-DD.db','/data/accounts.db')"
docker compose up -d accounts
```

## The API

The save routes need the session cookie, and every change needs `Origin: PLAY_ORIGIN`. `/v1/providers` and `/healthz` need neither.

| Route | Does |
|---|---|
| `GET /v1/me` | The whole save |
| `POST /v1/sync` | `{account, profile?, settings?, cupRun?, events?}`: applied in one transaction; answers with the save and a result per event |
| `POST /v1/import` | `{account, save}`: the guest's save, once per account |
| `GET /v1/providers` | What sign-in offers |

`account` is the user the browser thinks it is: if the cookie says otherwise, nothing is changed (409). Two tabs can be signed in as
different people. The rules for cash, parts and records are in `src/accounts/saveModel.ts`, used by the service and by the game,
which replays its unsent changes over the server's save (`src/app/accountSync.ts`).

A new `UserSettings` field must be listed in `src/app/settingScope.ts` as synced or device-only, or it does not compile.

## Good to know

- **Two connections to one file.** The sign-in library keeps transactions open across awaits, so it has its own connection. Game code
  uses the other one, in short `transaction` calls wrapped in `whenFree`.
- **What is stored about a person:** the provider's account id. The hooks in `src/accounts/auth.ts` drop the
  tokens, name, picture, address and browser. A new provider must keep to that (`privacy:` checks).
- **No email address.** We do not ask the providers for it. The library needs one per user, so it gets a random `…@users.invalid`.
  So we cannot write to a player or find an account by address: whoever loses access to every linked provider loses the account.
- **Game tables change by appending** to `MIGRATIONS` in `src/accounts/db.ts`, and only by adding things.
