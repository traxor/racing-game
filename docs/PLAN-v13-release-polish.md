# Plan v13: release polish (debug, sandbox and test oval out of the standard game)

**Goal:** a player who opens the game sees a finished product: five real tracks, no dev tools, no technical readouts,
no "coming soon" placeholders. Everything we use to build and test the game (sandbox, test oval, dev maps, `__game`,
debug URL flags, FPS readout, sim tooling) keeps working, but only in **debug mode**.

**Status (2026-12-09): done, shipped as 0.12.0.** Decided: build-generated semver label (WP6), split-screen tile removed
(WP3.4), `?debug` needs nothing more than the flag. Verified on a production build (`npm run preview`): without debug no
Sandbox, no dev maps (five cards, Pinewood selected, an old `lastMapId: "test-oval"` opens on Pinewood), no `__game`,
debug flags ignored with a console note, no FPS until Settings > Graphics > Show FPS (live), label `v0.12.0`; with
`?debug` all of it back (dev maps last with a DEV badge, sandbox race, `?map=test-oval`), label
`v0.12.0+<commit> · production · DEBUG`, remembered across reloads, `?debug=0` clears it. Sandbox code, the scenario
library and the `debug/*` tools are separate chunks now (main chunk 3,664 kB). Deviation: `fpsText` follows the
store and the desktop layout instead of `hideInTouch`.

---

## 0. What the player sees today (survey, 2026-12-08)

| Where | What leaks | File |
|---|---|---|
| Main menu | "Sandbox" button (desktop) | `ui/menu/MenuUi.ts:387` |
| Main menu | Build label `v0.2 · production` (shows the Vite mode) | `MenuUi.ts:40`, `:389` |
| Main menu | Single Player sub "Race a map against the clock" (outdated: there are bots) | `MenuUi.ts` main screen |
| Main menu / Multiplayer | "Split-screen and online", then a disabled "Local split-screen · Coming soon" tile | `MenuUi.ts:396` |
| Single player, online lobby | **Test Oval** is the first track card | `maps/index.ts:13` (`MAPS`) |
| First boot | Default map is the oval (`DEFAULT_MAP_ID = TEST_OVAL.id`), so a new player lands on it | `maps/index.ts:30`, `app/App.ts:266` |
| Online | Server lobby starts on the oval | `server/GameServer.ts:108` |
| Menu backdrop | `preloadAll` builds and warms the oval scene too (one more scene to wait for under the splash) | `ui/menu/Backdrop3D.ts:538,785` |
| Menu idle | Prefetches the oval's assets and pre-renders its audio | `app/App.ts:341-343` |
| HUD | "NN FPS" always shown on desktop | `ui/hud/Hud.ts:1037` |
| Browser | `window.__game` (full debug API: teleport, giveItem, runScenarios, perfSweep...) always installed | `app/App.ts:1190` |
| Browser | Sandbox panel always constructed (F2 listener), sandbox / debug modules in the main bundle | `main.ts` (`new SandboxPanel`), `App.ts` imports of `debug/*` |
| URL | `?sandbox`, `?racers`, `?ai`, `?off`, `?pad`, `?gpufault`, `?lag/jitter/loss`, `?autodrive`, `?autostart`, `?netstats`, `?audiolab`, `?map=test-oval` / `city-test` work for anyone | `main.ts` |

Already fine: dummies are off in normal races, the server's debug channel needs `--debug`, dev city maps are not
listed (`DEV_MAPS`), `__bakeSkies` is dev-build only.

---

## 1. Debug mode: one switch

New pure module `app/debugMode.ts`:

```ts
export function resolveDebugMode(o: { devBuild: boolean; urlFlag: string | null; stored: string | null }): boolean
```

- **On** in `npm run dev` / `dev:lan` (`import.meta.env.DEV`), so nothing changes for day-to-day work.
- **Off** in production builds (Cloudflare Pages, `npm run preview`).
- `?debug` (or `?debug=1`) turns it on in any build and **remembers it** in `localStorage` (`rg.debug`), so a tester
  on the deployed build or a phone keeps it across reloads and menu navigation. `?debug=0` turns it off and clears it.
  A dev build with `?debug=0` previews the player experience.
- Resolved once in `main.ts`, passed into `App` as `AppOptions.debug` (like `touch`), exposed as `app.debug`. Never a
  global; the menu reads `app.debug`.
- `unit:` check for the resolver (dev default, flag on/off, stored value, flag beats stored).

Server side: the existing `--debug` flag stays the switch (it already gates the debug channel); it now also allows dev
maps in the lobby (WP3).

---

## 2. Work packages

### WP1: debug-mode plumbing and gating (small, first; everything else depends on it)

1. `app/debugMode.ts` + `unit:` check; `main.ts` resolves it before anything reads URL flags.
2. **Gate the debug URL flags** behind `debug`: `?sandbox`, `?racers`, `?ai`, `?off`, `?pad`, `?gpufault`, `?lag`,
   `?jitter`, `?loss`, `?autodrive`, `?autostart`, `?netstats`, `?audiolab`. Without debug they are ignored with one
   `console.info("[debug] ?x ignored: add ?debug")`, so a stale bookmark explains itself.
   **Stay public** (player / support facing): `?server`, `?name`, `?touch`, `?engine`, `?mute`, `?map=<menu map>`,
   `?race`, `?car`. `?map` with a dev map id (`test-oval`, `city-test*`) needs debug; otherwise it falls back to the menu.
3. **`window.__game`**: install only in debug mode. Check `scripts/` and the probes: anything that drives a
   production build (`preview`) must add `?debug`. Playwright helpers under `scripts/` get `?debug` in their URLs.
4. **Lazy-load the dev code** so the player's bundle does not ship it: `SandboxPanel`, `sandbox/library` (the scenario
   JSONs), `debug/scenarios`, `debug/benchmark`, `debug/perfSweep`, `debug/perfCounters` become `await import(...)`
   behind `app.debug`. `SandboxController` stays statically imported only if `App` cannot avoid it; otherwise lazy too.
   Measure `dist/build` size before / after and note it here.
   (`installPerfCounters` must keep working when debug is on from the start of a race: install it at race start if
   `app.debug`.)

**Done when:** a production build without `?debug` has no `__game`, no sandbox panel, ignores the debug flags; with
`?debug` everything behaves as today. `npm run sim`, `netsim`, typecheck, lint green.

### WP2: the test oval becomes a dev map

1. `maps/index.ts`: move `TEST_OVAL` from `MAPS` to `DEV_MAPS`. `DEFAULT_MAP_ID` becomes `PINEWOOD_RIDGE.id`
   (the easy real track; check its `difficulty` badge reads well as the first card). Keep `getMap` searching `ALL_MAPS`
   so the sim, scenarios and `?map=test-oval&debug` keep working.
2. New helper `menuMaps(debug: boolean)`: `MAPS` for players, `[...MAPS, ...DEV_MAPS]` in debug mode. Use it in the
   single player cards, the online lobby cards, the sandbox map picker (`SandboxPanel.ts:343`, sandbox screen
   `MenuUi.ts:438`). Dev maps get a small "DEV" badge on their card instead of the difficulty badge.
3. Everything that iterates `MAPS` for player-facing work keeps using `MAPS` (now five maps): `Backdrop3D` preload and
   ordering, `App` idle prefetch and audio pre-render. Result: one scene less to build under the menu splash.
4. **Saved settings migration**: `settings.lastMapId === "test-oval"` (or any id not in `menuMaps(debug)`) falls back
   to `DEFAULT_MAP_ID` when the menu opens (`App.ts:266`). Records for the oval stay in storage; they just are not shown.
5. `GameServer`: lobby default map `DEFAULT_MAP_ID`; `setMap` with a dev map id is rejected unless the server runs with
   `--debug` (`server/validate.ts`). Online sandbox scenarios on the oval need `npm run server -- --debug` (they
   already do for the debug channel).
6. Sim and tooling fallout, fix in the same PR:
   - `app/loadProbe.ts:140` `MAPS.slice(1, 4)` assumed the oval was first: becomes `MAPS.slice(0, 3)`.
   - `grep -rn "MAPS\[0\]\|MAPS.length\|DEFAULT_MAP_ID"` in `src/debug`, `scripts/`, `scenarios/`: anything that
     meant "the oval" names `TEST_OVAL.id`; anything that meant "every menu map" now has five.
   - `perfBudgetByMap["test-oval"]` and the music / ambience entries stay (debug use).
   - The protocol is unchanged (map ids are strings), so no protocol version bump.

**Done when:** no oval in single player, lobby or backdrop without debug; with debug it is listed last with a DEV
badge (city test maps too); a fresh profile starts on Pinewood; an old profile whose last map was the oval opens on
Pinewood; `npm run sim` and `netsim` green.

### WP3: menu polish

1. **Sandbox entry**: the main menu "Sandbox" button and the `sandbox` screen exist only when `app.debug` (touch
   rule stays: also hidden on touch). `showMenu("sandbox")` without debug goes to `main`. The pause screen's sandbox
   branch is unaffected (you can only be in a sandbox in debug mode).
2. **Build label**: generated at build time (WP6). Players see `v0.12.0`; debug mode shows
   `v0.12.0+8d9a80f · development · DEBUG` (commit, Vite mode, DEBUG in the accent colour), so a tester always knows
   which build and mode they are in.
3. **Copy**: Single Player sub "Race bots on five tracks" (or "Race the field on five tracks"); Multiplayer sub
   "Race friends online".
4. **Multiplayer** (decided: remove the tile): drop the disabled "Local split-screen · Coming soon" tile in every mode.
   With only one option left, the Multiplayer button opens the online connect screen directly
   (`mpView = "connect"`); its Back returns to main. Remove the tiles view and `mpView = "tiles"`; bring a chooser
   back when split-screen exists.
5. Walk every screen once more for dev wording, at desktop, tablet and phone sizes, with a pad and with touch
   (main, single player, garage, loading, HUD, pause, pause settings, results, connect, lobby, error notices). Fix
   anything that reads like a dev note (e.g. "Debug server", hint lines that mention npm commands, raw error
   strings in notices: map them to a sentence and log the raw text).

**Done when:** screenshots of each screen (desktop + phone) show no dev wording and no placeholder; the same pass with
`?debug` shows the Sandbox button, dev maps and the DEBUG label.

### WP4: HUD and in-race polish

1. **FPS readout**: new setting `UserSettings.showFps` (Settings > Graphics, "Show FPS", default off; it is not a
   graphics preset key). Debug mode shows it regardless. Hud hides `fpsText` otherwise (keep the `hideInTouch` rule).
2. Check the HUD for other readouts that only make sense to us (stats text, net numbers outside `?netstats`, the
   racing-line overlay: sandbox only) and that the loading screen shows only the friendly phase labels
   (`LoadProfiler` labels are fine; long-task or ms numbers must not appear).
3. Console hygiene in production: `console.info`/`log` lines on hot or routine paths (`[gpu]` profile, load timings,
   prefetch) go through a tiny `devLog()` that is silent unless `app.debug`. Warnings and errors stay. Not a blocker,
   but it is what a curious player sees in devtools.

**Done when:** a production race shows no FPS counter by default and the setting turns it on; the console of a
production menu -> race -> results run has no info noise.

### WP6: version generated at build time (semver)

Decided: the version shown in the game is generated by the build, from a hand-kept semantic version.

**Source of truth:** `package.json` `version` (now `0.0.0`, unused). The hard-coded `v0.2` in `MenuUi.ts:40` goes.

**Numbering (major.minor.patch), reasoned from our history:** the game is pre-1.0, and each big plan (v2 to v11) was a
feature drop, v12 was a bug-fix round. Mapping that onto semver:
- **minor** = a feature drop or a player-visible change (new map, mechanic, mode, setting, a removed menu entry);
- **patch** = fixes and tuning with no new feature (v12's bug fixes, the touch reverse latch on `touch-gear-latch`);
- **major** stays `0` until we call the game released; `1.0.0` is a deliberate decision, not a side effect of a PR.

So the past reads as 0.1 (slice) ... 0.11.0 (deploy), 0.11.1 (v12 bug fixes), 0.11.2 (touch reverse latch), and **this
plan ships as `0.12.0`** (it removes a map from the menu, adds a setting and a debug mode). Set `package.json` to
`0.11.2` when the touch-latch branch merges, and to `0.12.0` in this plan's PR. No back-filled tags for the old drops.

**Build-time generation:**
1. `vite.config.ts` `define`s `__APP_VERSION__` (package.json `version`), `__APP_COMMIT__` (short hash: env
   `GIT_SHA` if set, else `git rev-parse --short HEAD`, else `"unknown"`; `-dirty` suffix in a dev build with local
   changes), and `__APP_BUILT__` (ISO date). Declared in a `src/buildInfo.ts` (`BUILD_INFO`, one import for everyone)
   plus `vite-env.d.ts` globals. The sim / server SSR path gets the same defines (same Vite config); a `unit:` check
   that `BUILD_INFO.version` matches `/^\d+\.\d+\.\d+$/`.
2. Player label `v${version}`; debug label adds `+commit`, mode and DEBUG (WP3.2). Settings > About-style line is not
   needed; the main-menu label is enough.
3. Server: `GET /healthz` returns `{ ok, version, commit }`; the lobby `hello`/welcome carries the server version and
   the client shows it in the debug label when online (helps "which server am I on"). The protocol version stays the
   compatibility check; the app version is information only.
4. Docker builds have no `.git` (`.dockerignore`): CI passes `--build-arg GIT_SHA=${{ github.sha }}` to the Fly deploy
   and the Dockerfile turns it into `ENV GIT_SHA` for `npm run build:server`. Cloudflare Pages builds in CI with the
   checkout, so `git` works there (also set `GIT_SHA` from `github.sha` for consistency).
5. Bumping: `npm version patch|minor --no-git-tag-version` in the PR that ships the change (the reviewer checks the
   bump matches the rules above). Optional follow-up: CI tags `v<version>` on main after a deploy when the tag does not
   exist yet.
6. `CLAUDE.md` working rules: one line on the bump rules, so every future PR picks patch / minor correctly.

**Done when:** `npm run build` output shows `v0.12.0` in the menu, `?debug` shows the commit, `/healthz` reports the
version, and the Fly image built in CI reports the real commit, not `unknown`.

### WP5: docs and verification

1. `CLAUDE.md`: a "Debug mode" paragraph (what turns it on, what it unlocks), the oval moves to the dev maps line,
   URL-flag list marks which flags need debug, `__game` note says "debug mode only". `docs/PLAN.md` debug API section
   and `docs/DEPLOY.md` (how to open debug on the deployed site: `?debug`) updated.
2. Verify in the browser, both renderers:
   - `npm run build && npm run preview`: no Sandbox, no oval, no FPS, no `__game`, debug flags ignored, fresh profile
     on Pinewood, old profile with `lastMapId: "test-oval"` on Pinewood.
   - Same build with `?debug`: everything back, DEBUG label, survives a reload without the flag, `?debug=0` clears it.
   - `npm run dev`: debug on by default; `?debug=0` gives the player view.
   - Online: lobby default Pinewood; the host cannot pick the oval on a normal server; `npm run server -- --debug`
     plus a debug client can (online sandbox still runs).
   - Phone (`npm run dev:lan` with `?debug=0`): touch menu, lobby, race.
3. `npm run typecheck`, `lint`, `sim`, `netsim` green; note the bundle size change from WP1.4.

---

## 3. Order and size

WP1 -> WP2 -> (WP3 + WP6, WP4 in parallel; WP6 lands before WP3.2 uses it) -> WP5. All small to medium; one PR per WP or
one PR for the lot. The riskiest step is WP2 (map order assumptions in tooling and tests) and WP1.3 (scripts that
expect `__game` on a preview build): grep both before changing.

## 4. Open questions

- Should `?debug` require anything more than the flag on the public site (e.g. a password)? Proposed: no; it unlocks
  only local tools, never anything that affects other players (dev maps stay blocked on a non-debug server).
