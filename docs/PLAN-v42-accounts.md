# Plan v42: accounts (sign-in, cloud saves)

Status: WP1 to WP5 are built and run on localhost (`docs/ACCOUNTS.md`), shown in debug mode only. Still open: the domain, the home
deployment, a sign-in with real Google and Discord apps, a run of the image, and WP6. Written against `origin/main` `6e2c05c` (v0.62.4).

`<domain>` is `hildr.dev` (DNS on Cloudflare): below, read `play.<domain>` as `lane-war.hildr.dev` and `accounts.<domain>` as
`lane-war-account.hildr.dev`. Going live, step by step: `docs/PLAN-v42-deploy.md`.

## Goal

A player can sign in with Google or Discord and find their nickname, avatar, cars, upgrades, cash, records and settings on any
device. Playing without an account stays possible and unchanged. If the accounts service is down, the game still works.

**Not in this plan:** passwords, uploaded avatars, friends, leaderboards, and online upgrades (v37 WP6e; WP6 below only prepares
the identity it needs).

## Shape

```
play.<domain>       Cloudflare Pages    the client (dist/)
accounts.<domain>   Cloudflare Tunnel   home server: accounts container + SQLite volume
Fly game server     unchanged until WP6
```

## Decisions

1. **A separate `accounts` service, not routes on the game server.** The game image also runs on Fly, where there is no database.
   At home it restarts on every update. SQLite calls would also block the thread that ticks races. Rejected: one server for both.
2. **SQLite through `node:sqlite`, one file on a Docker volume.** One machine and few players. The module is a release candidate
   from Node 24.15, so pin the image to a 24.x at or above that. Rejected: Postgres (a second service to run, back up and upgrade
   for no gain at this size).
3. **Better Auth for sign-in, our own tables for the game.** It covers the OAuth flows, sessions, linking and account deletion.
   Rejected: writing the OAuth flows ourselves; a hosted service (the data should live at home).
4. **Game and accounts share `<domain>`.** `pages.dev` is on the Public Suffix List, so a login cookie used from there would be
   third-party, and Safari blocks those. The cookie stays host-only on `accounts.<domain>`; Better Auth's
   `crossSubDomainCookies` is not needed because no other host reads it.
5. **Local first.** The client always reads and writes a local store, and syncs in the background. No race, purchase or menu
   waits for the network.
6. **Each account has its own local store.** Guest data keeps today's keys; an account uses the same keys under a prefix. Signing
   out returns to the guest save, and two people sharing a browser don't mix progress.
7. **Cash is a list of events, never a copied balance.** Copying the newest balance between two devices would lose earnings or
   refund purchases.
8. **Account saves are personal, not competitive.** Offline races run in the browser, so the server can limit a payout but can't
   prove the race happened. Nothing competitive may rely on this data without a new decision.

## Sign-in

| Provider | When | Callback address to register |
|---|---|---|
| Google | WP1 | `https://accounts.<domain>/api/auth/callback/google` |
| Discord | WP1 | `https://accounts.<domain>/api/auth/callback/discord` |
| Microsoft, GitHub | later, if asked for | same pattern |
| Apple | later | same pattern; needs a paid developer account, HTTPS even for testing, and a secret that must be renewed |

For local work, register separate development apps with `http://localhost:<port>/api/auth/callback/<provider>`.

- Sign-in is a full-page redirect, not a popup. It is offered in the menu only, never during a race.
- The return address is always `PLAY_ORIGIN`. It is never taken from the request.
- Ask only for the identity scope (`openid`, `identify`), never the email address: decided 2026-12-25, for privacy. We never call provider APIs afterwards, so drop the access and refresh tokens in a
  database hook before they are stored.
- **Linking:** `disableImplicitLinking: true`. A player adds a second provider while signed in, from the account screen. Signing
  in with a provider that is not linked yet makes a separate account. The library needs an address per user: it gets a random
  `…@users.invalid`.
- Sessions last 30 days and renew with use (the library default is 7 days).
- The provider's name and picture are not shown to other players. The nickname starts as the current local one.

## What is saved

| Data | Today | With an account |
|---|---|---|
| Nickname | `racing-game.online` `.name` | Profile. Same rules as `sanitizeName`, 16 characters, not unique |
| Avatar | `racing-game.settings` `.avatar` | Profile. One of `AVATAR_IDS` |
| `carClass`, `carLooks` | settings | Synced; looks are synced per class |
| `keyBindings`, `audio`, `vibration`, `minimap`, `damageNumbers`, `nametags`, `resetConfirm`, `showFps` | settings | Synced per field |
| `lastMapId`, `lastLaps`, `botCount`, `botDifficulty`, `upgrades`, `trackSort`, `trackSortDesc` | settings | Synced per field |
| `tutorialDone`, `tutorialSeenVersion` | settings | Synced; never goes back |
| `graphicsPreset`, `graphicsOverrides`, `renderer`, `gpuWorkarounds`, `frameCap`, `steadyFrames`, `touch` | settings | **Stays on the device** |
| Server address | `racing-game.online` `.url` | **Stays on the device** |
| Cash, tunes, lifetime, races | `racing-game.progress` | Event list plus totals |
| Personal bests | `racing-game.records` | Best total and best lap merged separately |
| Cup records | `racing-game.cups` | One result per `runId` |
| Cup in progress | `racing-game.cup-run` | Synced whole, last write wins |
| Cup hint, debug flag | `racing-game.cup-hint`, `rg.debug` | **Stays on the device** |

`carColor` and `carLook` mirror `carLooks`, so they are rebuilt and not sent.

## Database

Better Auth owns `user`, `session`, `account` and `verification`. Ours, all with `ON DELETE CASCADE` to `user`:

```sql
CREATE TABLE player (
  user_id    TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
  nickname   TEXT NOT NULL,
  avatar     TEXT NOT NULL,
  cash       INTEGER NOT NULL DEFAULT 0 CHECK (cash >= 0),
  lifetime   INTEGER NOT NULL DEFAULT 0,
  races      INTEGER NOT NULL DEFAULT 0,
  imported_at INTEGER,                      -- the guest import happened (once per account)
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE player_setting (               -- one row per synced field; car looks are 'carLooks.<class>'
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  key     TEXT NOT NULL,
  value   TEXT NOT NULL,                    -- JSON
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
) STRICT;

CREATE TABLE player_tune (
  user_id   TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  car_class TEXT NOT NULL,
  part      TEXT NOT NULL,
  stage     INTEGER NOT NULL CHECK (stage BETWEEN 1 AND 3),
  PRIMARY KEY (user_id, car_class, part)
) STRICT;

CREATE TABLE player_event (                 -- every accepted event, so a resend changes nothing
  user_id  TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  kind     TEXT NOT NULL,                   -- import | award | buy | record | cup
  cash_delta INTEGER NOT NULL DEFAULT 0,
  data     TEXT NOT NULL,                   -- JSON: receipt lines, or class / part / stage
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, event_id)
) STRICT;

CREATE TABLE player_record (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  record_key TEXT NOT NULL,                 -- recordKey(): <mapId>:<laps>
  best_total REAL NOT NULL,
  best_lap   REAL NOT NULL,
  best_class TEXT,
  PRIMARY KEY (user_id, record_key)
) STRICT;

CREATE TABLE player_cup (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  cup_key TEXT NOT NULL,                    -- cupRecordKey()
  best_points INTEGER NOT NULL,
  best_place  INTEGER NOT NULL,
  times_won   INTEGER NOT NULL,
  played      INTEGER NOT NULL,
  best_class  TEXT,
  PRIMARY KEY (user_id, cup_key)
) STRICT;

CREATE TABLE player_cup_run (
  user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
  run     TEXT NOT NULL,                    -- JSON, through sanitizeCupRun
  updated_at INTEGER NOT NULL
) STRICT;
```

Set `journal_mode=WAL`, `foreign_keys=ON` and a `busy_timeout`. An event and the totals it changes are written in one transaction.

## API

Better Auth is mounted at `/api/auth/*`. Its handler must get the unread request body. Ours:

| Route | Does |
|---|---|
| `GET /healthz` | Runs a real query. Fails if the database can't be read |
| `GET /v1/me` | The whole save: profile, settings, totals, tunes, records, cups, cup run. 401 = signed out |
| `POST /v1/sync` | `{account, profile?, settings?, cupRun?, events?}` in one transaction. Settings: only the changed fields, the last write to arrive wins. Up to 100 events, in order. Answers with the save and a result per event. **Built instead of** separate profile, settings, cup-run and events routes: one request cannot be half applied |
| `GET /v1/providers` | What sign-in offers |
| `POST /v1/import` | `{account, save}`: the guest save. Refused once `imported_at` is set or the account has events |

Account deletion uses Better Auth's `deleteUser`, which is off until enabled. The cascade removes the game data.

Rules for every changing route:

- The `Origin` header must equal `PLAY_ORIGIN` exactly. `SameSite` alone doesn't stop another subdomain of `<domain>`.
- The body must be `application/json`, at most 256 KB.
- CORS names `PLAY_ORIGIN`, never `*`, and allows credentials. The same origin goes in Better Auth's `trustedOrigins`.
- Rate limits are per user. Sign-in is limited per address from `cf-connecting-ip`, which is safe only while the container's port
  is reachable through the tunnel alone.
- All input goes through the game's own checks (`sanitizeTune`, `sanitizeCarLook`, `isAvatarId`, `sanitizeKeyBindings`, ...), so
  the client and server can't disagree.

### Events

| Kind | Event ID | Server rule |
|---|---|---|
| `award` | The existing key: `race:...`, `arena:...`, `cup:<runId>` | Adds the lines, up to a cap per kind |
| `buy` | New: `buy:<random id>` | `{carClass, part, toStage}`. Refused unless `toStage` is the current stage + 1 and there is enough cash. The server sets the price from `TUNING.cash.stageCost` |
| `record` | `record:<race key>` | Keeps the lower total and the lower lap |
| `cup` | `cupResult:<runId>` | Updates the cup record once |

- With today's tuning a race pays at most 5,040 (2,100 x 1.2 x 2.0) and a cup at most 3,120 (2,600 x 1.2). Derive the caps from
  `TUNING` in code, not from these numbers.
- `toStage` protects against paying twice: if two offline devices both buy stage 2, the second purchase is refused and costs nothing.
- If two devices spend the same cash offline, the first to sync wins. The other gets the server's state and a notice that names the
  part that was undone.
- Award keys are built from the map and a start time in milliseconds. Two devices of one player starting the same map in the same
  millisecond would collide; accepted.

## Client

- **`app/playerStore.ts` (new):** the one place that decides which store is active: guest or account. `Settings`, `Progress`, `Records`,
  `cupStore` and the nickname in `MenuUi` all go through it. Today `Settings.ts` and `MenuUi.ts` use `localStorage` directly, and
  four HUD modules call `loadSettings()` themselves.
- Device-only settings are read from and written to the guest store in both modes, so signing in never changes the graphics.
- **`app/accountSync.ts` (new):** loads `/v1/me` at startup without blocking the menu, and keeps an outbox in the account's store.
  It sends after each race and purchase, on reconnect, and with a delay for settings. An item leaves the outbox only after the
  server answers for it.
- **Applying `/v1/me`:** take the server's state, then replay the outbox on top. Unsent earnings never disappear from the screen.
- **An expired session** keeps the account store and the outbox, and shows "Sign in to sync". It must not fall back to guest.
- **Signing out** with unsent changes warns first.
- **UI:** a "Sign in" button in the main menu; then the avatar and nickname, with an account screen for sync status, linked
  providers, sign out and delete account.
- `VITE_ACCOUNTS_URL` sets the service. Without it there is no sign-in UI, which is how PR previews and local builds behave.

### First sign-in

| Guest save | Account | What happens |
|---|---|---|
| Empty | Any | Use the account |
| Has progress | New | "Move your progress to this account?" Yes imports it |
| Has progress | Has progress | Use the account; the guest save stays on this device |

Adding two saves together is never offered, because it would duplicate cash. After an import, the guest save is marked as moved so it
can't be imported into a second account. It is kept, not deleted. This is a guard against accidents, not against editing.

## Moving from pages.dev

`localStorage` belongs to one address, so players who open `play.<domain>` would start from zero.

1. `play.<domain>` is added to the same Pages project, so both addresses serve the same build.
2. On exactly `racing-game-eft.pages.dev` (not previews), the client shows "The game has moved" and a Continue button.
3. Continue opens `https://play.<domain>/#transfer=<data>` with the saved keys. The part after `#` is not sent to any server.
   Receipts are left out to keep it short.
4. The new address removes the fragment from the address bar at once, checks every field with the normal parsers, and imports it if
   there is no progress there. If there is, it asks first and shows both cash balances. Anyone can craft such a link, so it must
   never replace a save silently.
5. If the data is too long or can't be read, the player keeps the old save and sees an error.

The old address stays up for at least six months. Add `https://play.<domain>` to `ALLOWED_ORIGINS` in `fly.toml` and on the home
game server **before** the move, or online play is refused there. Update `og:url` and `og:image` in `index.html` too.

## Home deployment

- **Image:** `ghcr.io/<owner>/racing-game-accounts`, built and smoke-tested by CI next to `publish-home`. It runs read-only, without
  root or extra capabilities, with one writable volume for the database.
- **Tunnel:** a public hostname `accounts.<domain>` pointing at the container over the Docker network. No port is published on the host.
- **Settings:** `PLAY_ORIGIN`, `BASE_URL`, `DB_PATH`, `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID` / `_SECRET`, `DISCORD_CLIENT_ID` / `_SECRET`.
  Secrets live in a root-only `.env` on the server. They never go in the repository, GitHub, or the image.
- **Updates:** make `deploy/home/update.sh` work for a named service instead of only `server`. First fix the open review finding
  M16: an updater killed during a bad update never recovers.
- **Migrations** run at startup, after a backup. They only add things, because the updater may put the previous image back on top of
  the new database. A column is removed one release after the code stops using it.
- **Backups:** nightly with SQLite's backup API, 14 kept, copied to another machine. Copying the live file is not a backup. Do one
  real restore before launch.

## Privacy

- We store the provider's account ID, and no email address. The provider's name and picture, and the session's address and browser,
  are dropped before they are stored.
- Deleting an account removes it from the live database at once and from backups within 14 days. The privacy note must say so.
- A short privacy page at `play.<domain>/privacy` is needed before Google sign-in is opened to everyone.
- Never log emails, cookies or tokens.

Changing requests name the `account` they are for; one that is not the cookie's user is refused (409), because two tabs can be signed
in as different people.

## Work packages

Each is its own PR and can ship alone. Until WP3, sign-in shows only in debug mode (`FEATURE_PREVIEW.accounts`).

| WP | Contents | Done when |
|---|---|---|
| **WP1** service | `src/accounts/`, schema, Google and Discord, `/v1/me`, `/healthz`, image, CI smoke test | Both providers sign in on localhost; a restart keeps the session |
| **WP2** domain and home | `play.<domain>`, `ALLOWED_ORIGINS`, tunnel, updater, backups, transfer from `pages.dev` | A save moves across; a backup is restored; a bad image rolls back |
| **WP3** profile and settings | `playerStore`, `accountSync`, nickname, avatar, looks, settings, account screen, deletion, privacy page | Two browsers show the same car; graphics stay separate |
| **WP4** cash and upgrades | `award` and `buy` events, outbox, guest import | The checks below pass |
| **WP5** records and cups | `record` and `cup` events, cup run | A cup started on one device continues on another |
| **WP6** online identity | `POST /v1/ticket`: a token signed by the accounts service, valid for a few minutes. The game server checks it with a public key and needs no database | Built together with v37 WP6e |

Ship WP3, WP4 and WP5 to players together, or say clearly in the menu what is synced: a player who signs in expects their cash.

## Checks

- **`unit:` account sync:** the outbox replays over new server state; an award sent twice pays once; two offline purchases of the same
  stage charge once; overspending is undone; device-only fields never leave the device; a new `UserSettings` field fails the check
  until it is listed as synced or device-only.
- **`unit:` transfer:** round trip, damaged data, too long, existing save not replaced without a yes.
- **`accounts:` service, on a temporary database:** wrong or missing `Origin`, no session, one user's data not reachable by another,
  oversized body, over-cap award, import twice, deletion leaves no rows in any table.
- **Restart and rollback:** the previous image starts on the migrated database.
- **By hand:** Safari on iPhone, sign-in and still signed in the next day; the home server off while playing, then back on.

## Found while building WP1

- Better Auth holds transactions open across awaits. It has its own connection, and game code waits for the lock (`whenFree`).
- `encryptOAuthTokens` does not cover ID tokens. The hook that drops all tokens replaces it.
- `/v1/me` must pass on the renewed session cookie, or a daily player would be signed out after 30 days.
- The library's cookie is `SameSite=Lax` and host-only by default, and the service bundles into one file.

## Questions for the owner

1. Answered: `lane-war.hildr.dev` and `lane-war-account.hildr.dev`.
2. Which other machine should hold the backups?
3. Is six months enough for the old `pages.dev` address?
