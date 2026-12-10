# Plan v18: audit fixes

Status: **done** (WP1 to WP8 implemented, reviewed and merged on `fix/audit-v18`, v0.17.0) (decisions D1-D4 and D6 accepted by the owner on 2026-12-09; D5 left for a later pass). Source: the codebase audit of 2026-12-09 on `feat/stockholm-map` (v0.16.0).
Baseline before any change: `npm run typecheck` and `npm run lint` clean, `npm run sim` 533/533 scenarios and 30
lifecycle checks green (about 9 minutes).

Every item below was re-checked against the code after the audit. "Evidence" says how. Items that turned out not worth
fixing are listed at the end with the reason.

## How the work is run

- One branch, `fix/audit-v18`, stacked on `feat/stockholm-map`. Version goes to **0.17.0** once, at the end (WP3 adds
  player-visible things: a credits line and a Cancel button), by the coordinator, not by a work package.
- Each work package (WP) is one Sonnet subagent in its **own git worktree**, so half-finished edits of one never break
  the type check of another. A WP commits on its own branch; the coordinator reviews the diff, runs the checks listed
  under "Coordinator verifies" and merges.
- File ownership is exclusive per wave. A WP edits only the files it owns. If it needs a change elsewhere it reports
  it instead of making it.
- Wave 1 (parallel): WP1, WP2, WP3, WP4, WP5. Wave 2 (parallel, after wave 1 is merged): WP6, WP7. Wave 3: WP8.
- Rules for every WP: no behaviour change beyond what is written here; no new dependency unless the WP says so; keep the
  sim deterministic and DOM-free; Babylon imports per module, never the barrel; every new tuning number in
  `config/tuning.ts`; do not touch `CLAUDE.md` or `docs/` except WP5; do not bump the version; run `npm run typecheck`,
  `npm run lint` and the listed sim filters before reporting; report what was changed, what was run and its output,
  and anything skipped.
- After the last merge the coordinator runs the full `npm run sim` and `npm run netsim`, then a browser check
  (menu, one race on Pinewood and one on Stockholm on WebGPU, console clean, quit to menu and race again).

## WP1: server hardening (high)

Owns: `src/server/wsServer.ts`, `src/server/GameServer.ts`, `src/server/validate.ts`, `src/net/protocol.ts` (comment
only), `src/debug/netScenarios.ts`, `src/debug/unitChecksProtocol.ts`.

1. **Remote crash on a rejected upgrade.** `wsServer.ts:279-294`: the three reject paths call `socket.end(...)` with no
   `error` listener; after `upgrade` Node no longer handles socket errors, so a reset is an uncaught exception.
   Evidence: reproduced against `dist-server/server.mjs` on loopback: an upgrade with a disallowed Origin followed by a
   TCP reset exits the process with `ECONNRESET` (8 attempts, server gone).
   Fix: first line of the handler `socket.on("error", () => socket.destroy());`. The accepted path keeps the listener
   `SocketConnection` adds (two listeners are fine).
2. **Unbounded fragment list.** `wsServer.ts:203-205`: zero-length continuation frames grow `fragments` while
   `fragmentBytes` stays flat, so the 4096-byte cap never trips. Evidence: read; the size check at line 189 adds `len`,
   which is 0. Fix: fail with 1002 when a continuation frame is empty and not final, and cap the fragment count
   (constant `MAX_FRAGMENTS = 64` next to `MAX_CLIENT_MESSAGE_BYTES`).
3. **Hidden tutorial map can be started online.** `validate.ts:239` accepts any `getMap` id (`ALL_MAPS` includes
   Training Grounds), `GameServer.ts:327` blocks only `isDevMap`. Fix: the lobby accepts menu maps (`MAPS`), plus dev
   maps when `devMaps`/`debug` is on; never a tutorial map. Do it in `GameServer` with a helper next to the existing
   check, so `validate.ts` stays a shape check.
4. `protocol.ts:61` comment says colours clamp to `[0.02, 0.9]`; `CAR_COLOR_MIN` is 0.01. Fix the comment from the constants.

Tests: a `netScenarios` case that opens a raw TCP socket to the test server, sends a bad-Origin upgrade (and a
no-key upgrade), resets, and then checks a normal client still connects; a case that sends 200 empty continuation
frames and expects close code 1002; a lobby case that asks for the tutorial map id and expects the `badMessage` error.

Coordinator verifies: `npm run build:server`, then the scratch repro (bad-Origin upgrade + reset, 8 times) leaves
`/healthz` answering; `npm run netsim` green; diff review of the upgrade handler.

## WP2: Havok shape leak and race-session lifecycle (high)

Owns: `src/race/RaceSession.ts`, `src/vehicle/Car.ts`, `src/weapons/Barrier.ts`, `src/debug/lifecycle.ts`.

1. **Every race leaks all its Havok shapes.** `RaceSession.dispose()` (`RaceSession.ts:3113`) never calls
   `track.dispose()`, `car.dispose()` or `dispose()` on pickups, boost pads and repair kits; Babylon's
   `PhysicsBody.dispose()` and `HavokPlugin.dispose()` release bodies and the world, never shapes.
   Evidence: 12 headless Pinewood races: 1469 of 1470 shapes left after each dispose, WASM heap 16.1 -> 40.3 MB.
   Prototype of the fix applied from outside (dispose pickups, pads, kits, cars + chassis shape, track, then the
   session): shapes 1470 -> 1435 -> 1431 -> 0, heap flat at 16.1 MB over 12 races.
   Fix, in `RaceSession.dispose()` before `this.scene.dispose()` and after the weapons and barriers:
   `for (const p of this.pickups) p.dispose()`, same for `boostPads` and `repairKits`, `for (const c of this.cars)
   c.dispose()`, `this.track.dispose()`. Guard `track` for a session whose build was cancelled (the build path at
   `Track.ts:400` already disposes a half-built track: do not dispose it twice). Check each of those `dispose()`
   methods is safe to call right before the scene goes (no reliance on a HUD or audio object already disposed above).
2. `Car.dispose()` (`Car.ts:1158`): add `this.chassisShape.dispose()` after `this.body.dispose()`.
3. `Barrier.dispose()` (`Barrier.ts:161`): add `this.shape.dispose()` after `this.body.dispose()` (leaks one shape per
   barrier removed mid-race today).
4. **The leak check must see shapes.** `lifecycle.ts` `sessionLifecycle` counts only `_bodies`. Add `_shapes.size === 0`
   after dispose to the pass condition and to the printed line.
5. `weaponIds` (`RaceSession.ts:354`) keeps every weapon of the race alive: `this.weaponIds.delete(w)` where
   `w.dispose()` runs in the tick loop (line ~1684).
6. `checkFinish` with every human retired (`RaceSession.ts:1942`): `last` stays 0 and `clock.finish(0)` zeroes the race
   time. Fix: `clock.finish(last > 0 ? last : clock.raceTime)`.
7. `resetAll` (line ~3152) does not clear `bulletHits`: clear it there.

Not in scope: `netEvents` growing offline (hundreds of small objects per race, cleared on restart; a fix would change
what the debug scenarios' first `captureNet()` returns).

Tests: the lifecycle check is the test. Add a `unit:`-level or scenario check that a barrier dropped and expired leaves
the shape count where it was.

Coordinator verifies: the scratch probe (12 create/dispose rounds, shapes 0 after dispose, heap flat) on Pinewood,
Frostline (ice sheet, tunnel) and Stockholm; full `npm run sim` (lifecycle section must still be 30+ checks, 0 failed;
no scenario result may change).

## WP3: client robustness, credits, loading cancel (medium)

Owns: `src/net/NetClient.ts`, `src/ui/menu/MenuUi.ts`, `src/ui/menu/menu.css`, `src/app/App.ts`, `src/maps/types.ts` and
`src/maps/stockholm.ts` (one new field only), and a new `src/debug/unitChecksLobby.ts` (registered where the other unit
suites are registered).

1. **OpenStreetMap credit is not visible to players.** Only code comments carry it (`maps/stockholm.ts:1`,
   `stockholmData.ts:2`); the ODbL requires visible attribution. Fix: add an optional `credit?: string` to `MapDefinition`.
   Stockholm sets `"Map data © OpenStreetMap contributors"`. Show it on the map card / map details in the
   single-player map selection and in the online lobby when that map is selected, and add a "Credits" line reachable
   from the main menu footer with the OSM credit and "Textures, skies and models: Poly Haven (CC0)".
2. **Lobby data from the server is trusted.** `NetClient.ts:367-374` checks only `Array.isArray(players)`;
   `MenuUi.ts:693-695` then reads `p.color[0]` and `CAR_CLASS_INFO[p.carClass].name`. An unknown class or a missing
   colour throws inside the state listener and the menu stops rendering. `?server=` works without debug mode.
   Fix: a pure `sanitizeLobby(msg): LobbyInfo | null` in `NetClient.ts` (or a small `net/lobbyInfo.ts` that WP3 creates):
   drop players that are not objects, coerce `name` to a string of at most 16 chars, unknown `carClass` -> the default
   class, bad `color` -> a default grey, non-number `id` -> drop the row, `hostId`/`laps`/`phase`/`mapId` type-checked.
   Do the same for the result rows if the results screen indexes `CAR_CLASS_INFO` (check; the audit did not trace it).
   Unit checks for the sanitizer (good message unchanged, each bad field handled).
3. **`?map=` / `?race` boot failure shows the fatal page.** `App.ts:469` awaits `startRace` without a catch although
   `startRace` has already dispatched `loadFailed`. Fix: catch and log like the tutorial and online branches next to it.
4. `MenuUi.ts:1085, 1207, 1251`: `void this.app.restart()` -> add `.catch` that logs (the state is already back at the
   menu). `App.ts:664`: the unknown-map branch dispatches `loadFailed` without `loadProfiler.abort()`: add it.
5. **No way out of the loading screen.** `MenuUi.back()` has no `loading` branch, `App.onKeyDown` handles only race and
   pause. `App.quitToMenu` and the reducer's `quit` already support `loading`. Fix: a Cancel button on the loading
   screen and Escape / Back calling `quitToMenu()` while loading (offline and online; online must leave the lobby
   cleanly: follow what `leaveOnline` does). The stale load is already discarded by `raceToken`.
6. `MenuUi.ts:399`: `MAPS.length === 5 ? "Race the field on five tracks" : "Race the field"` is dead: build the text
   from `MAPS.length`, or keep only "Race the field".
7. `menu.css`: remove the unused selectors `.opt-row--disabled`, `.opt-row--right`, `.tiles`, `.tile`, `.tile-title`,
   `.tile-text`, `.tile--active` (no TypeScript builds these class names; re-check each with grep first, including
   template strings).

Coordinator verifies: `npm run sim -- unit`; in the browser: map selection shows the credit on Stockholm, Credits
reachable; start a race and press Escape during loading -> back at the menu, no console error, a second race loads;
`?map=nope` boots to a race on the default map; a fake server sending a lobby with `carClass: "x"` does not break the
lobby (scratch WebSocket server on localhost).

## WP4: CI, deploy and shipped bytes (medium)

Owns: `.github/workflows/ci.yml`, `public/_headers`, `scripts/simplify-models.mjs`, `scripts/fetch-assets.mjs`,
`public/assets/models/src/` (moved), `package.json` + `package-lock.json` (dependencies only), `vite.config.ts`,
`.gitignore`, `.prettierignore`.

1. `ci.yml`: add a top-level `permissions: contents: read`; pin `superfly/flyctl-actions/setup-flyctl@master` to a
   release tag. (Decision D1 below decides whether the deploy also waits for the full suites.)
2. `public/_headers`: `/assets/*` is `max-age=604800` on unhashed files, so a changed texture or sky can sit next to new
   code for a week. Change to `Cache-Control: public, max-age=3600, must-revalidate` (ETag revalidation after an hour).
   Add `X-Frame-Options: DENY` under `/*`.
3. Move `public/assets/models/src/` (8 MB of source models, read only by `scripts/simplify-models.mjs` and
   `fetch-assets.mjs`, never by the game) to `assets-src/models/` and update both scripts. Evidence: `grep -rn
   "models/src" src` is empty.
4. `scripts/simplify-models.mjs` imports `@gltf-transform/core`, `/extensions`, `/functions`, `meshoptimizer` and
   `sharp`, which are installed only as dependencies of the unused `@gltf-transform/cli`. List the five as
   devDependencies at the versions in the lockfile and remove the CLI. (Needs `npm install`.)
5. `.gitignore`: add `.env*` (none exist today).

6. **D1 (accepted): the deploy waits for the full suites.** Run `full-suite` (sim and netsim) on pushes to `main` as
   well as on pull requests, and make `deploy-server` need both `check` and `full-suite`. Mind GitHub's rule that a job
   whose needed job was skipped is skipped too: a manual `workflow_dispatch` without `full` must not deploy by accident
   and a push to `main` must always run the suites. Keep the `paths-ignore` behaviour for docs-only pushes.
7. **D2 (accepted): raw `.hdr` skies stay out of the deploy.** A small build-only Vite plugin in `vite.config.ts`
   (`apply: "build"`, `closeBundle`) deletes `dist/assets/env/*.hdr` when the sibling `.ibl` exists. The files stay in
   `public/` (dev server, `__bakeSkies`, `hdr-sun.mjs`, `clamp-hdr.mjs`). Check nothing in the normal load path or the
   prefetcher (`assets/mapAssets.ts`, `assets/Prefetcher.ts`, `effects/Environment.ts`) requests a `.hdr` when the
   `.ibl` loads; if something does, report it instead of editing `src/`.

Coordinator verifies: `npm ci && npm run build`; `du -sh dist/assets` drops by about 8 MB; `node
scripts/simplify-models.mjs` still runs and produces byte-identical GLBs (`git status` clean under `public/assets/models`);
YAML reviewed by eye (CI cannot be run locally).

## WP5: documentation (low, no code)

Owns: `CLAUDE.md`, `README.md`, `docs/*.md`, and comment-only edits in `src/maps/stockholm.ts:38` and
`src/config/tuning.ts:201` (stray "stuck hint" comment). No restructuring of `CLAUDE.md` (see D5): corrections only.

- `CLAUDE.md`: line 7 "vertical slice done, plus v2" -> current status; line 24 "The two DSL maps vary their road
  width" -> all six menu maps do; line 85 "oval 1, the four real maps 2 each" -> the six menu maps 2 each, the dev and
  tutorial maps 1; line 151 "~91 cues" -> 114 (measured: `SFX_CUE_IDS.length`); line 191 "the five" -> six; lines
  198-199 `v0.15.0` -> a placeholder `v<version>`; Layout `maps/` line (279): `testOval` listed twice, unclosed paren,
  `trainingGrounds` missing; Layout omissions: `track/landmarks.ts`, `scenery/Landmarks.ts`, `LandmarkModels.ts`,
  `scripts/stockholm-osm.mjs`, `build-server.mjs`, `buildInfo.mjs`, `core/rng.ts`, `core/slicing.ts`; merge the
  duplicated "Gameplay" bullet into "Weapons"; "First milestone" section: replace with one line saying it is done;
  "Cars are procedural until GLBs are added" -> procedural by design; "Contracts:" line: add HANDLING, AI, WEAPONS,
  DEPLOY; mention the credits line and `MapDefinition.credit` once WP3 is merged.
- `docs/DEPLOY.md`: line 5 and 113 say the image runs `scripts/server.mjs` (it runs `dist-server/server.mjs`; the env
  is read in `src/server/cli.ts`); line 47 healthz example `protocol 7`, `0.12.0` -> 8 and a placeholder; line 126
  "five menu maps" -> six.
- `docs/AI.md` lines 70, 100, 112-114: the "easy / expert" numbers quote the tuning range ends (aggression 0 and 1);
  easy is aggression 0.25 and expert 0.9. Recompute from `TUNING.ai` (for example gatling range 55 / 81 m, not 45 / 85)
  or say "at aggression 0 and 1". Line 117: barrier and spikes sizes use different conventions (full size vs half).
- `docs/HANDLING.md:120` "protocol stays v5" -> drop the version number.
- `docs/WEAPONS.md:251` oil `gripMul 0.1` is superseded by `gripMulFront` / `gripMulRear` (stated later in the same
  file): mark it.
- `docs/PLAN-v17-stockholm.md`: line 12 "3.5 m hump" contradicts line 84 (removed); budget numbers (line 98: 47 / 337)
  vs `TUNING.perfBudgetByMap.stockholm` (49 / 354); add a Status line.
- `src/maps/stockholm.ts:38` says four boost pads; line 301 has five.
- `README.md`: line 11 lists the test oval as one of six maps and omits Stockholm; line 67 map ids omit `stockholm` and
  list `test-oval` without saying it needs `?debug`; no mention of the tutorial or touch controls.

Coordinator verifies: each changed number against the code with grep; no other wording changed (diff review).

## WP6: dead code (low; wave 2)

Owns: the files named below only.

- Delete these exports (each has exactly one whole-word occurrence in `src`, `scripts` and `scenarios`: its
  declaration): `SCENARIO_FORMAT_VERSION` (sandbox/scenario.ts), `resetGpuErrors` (app/gpuHealth.ts), `adEnv`, `adsr`,
  `mixInto` (audio/dsp.ts), `isEmpty` (weapons/loadout.ts), `BED_LENGTH_S` (audio/sfx/cues.ts), `CITY_TEST_CLOSURE`
  (maps/cityTest.ts), `SCENARIO_NAMES` (debug/scenarios.ts), `LoadPhaseId` (app/LoadProfiler.ts),
  `CANAL_QUARTER_SEGMENTS`, `SKYLINE_LOOP_SEGMENTS`, `STOCKHOLM_LANDMARK_SPECS`, `STOCKHOLM_PLACES` (maps/),
  `isRoadBody` (track/RoadSurface.ts), `isPillLabel` (ui/hud/promptGlyph.ts), `uiActionPrompt` (ui/hud/itemPrompt.ts),
  `TOUCH_HIDDEN` (ui/hud/hudLayout.ts), `RaceSession.isRetired`, `AssetLibrary.releaseScene`. If a constant is used
  only to build another dead constant, delete both; if deleting one leaves an unused import or local, clean that up.
  Re-run the grep for each before deleting.
- `TUNING.ai.recovery.waterThrottle` (tuning.ts:1108) and `TUNING.damage...lowHealthSmoke` (tuning.ts:1447, marked
  legacy): no reader. Delete.
- `scripts/probes/`: seven probes no longer type-check against the current API (`car-model`, `damage-probe`,
  `gameplay`, `state-probe`, `vehicle`, `world`: removed `isPlayer` / `RaceSession.player` / changed arity;
  `replica-probe`: `NetRacer` / `NetSnapshot` fields). Per decision D4: delete the first six, fix `replica-probe.ts`
  (it has a runner, `scripts/replica-probe.mjs`) and run it. Fourteen probes import the Babylon barrel
  (`from "@babylonjs/core"`): switch the surviving ones to per-module imports.

Not in scope: the ~219 exports used only in their own file, the duplicated `clamp` / `smooth` / `wrapAngle` helpers,
`DelayLine` and `iceBlend` (used by unit checks).

Coordinator verifies: `npm run typecheck`, `npm run lint`, `npm run build` (bundle size must not grow), full
`npm run sim`, `node scripts/replica-probe.mjs` exits 0.

## WP7: per-tick allocations in the vehicle update (low; wave 2; optional)

Owns: `src/vehicle/RaycastVehicle.ts`.

`RaycastVehicle.update` allocates a temporary `Vector3` per `.scale()` at lines 454, 460, 564-568, 638, 665 (and 728
while drifting): about 25 per grounded car per tick. The sim reports 349 KB allocated per tick with 8 bots
(`perf: heap allocation per tick`). Replace each with a scratch vector (`scaleToRef` into a private field, or
`scaleAndAddToRef` where it is an add), and reuse the `stepIn` literal at line 450. The arithmetic must be identical
operation for operation (same order, no fused forms), so results are bit-identical.

Coordinator verifies: full `npm run sim` with every `cars:`, `handling:`, `balance:` and `ai:` number unchanged against
the baseline log (diff of the verbose output), and the heap-per-tick line lower than 349 KB.

## WP8: idle players cannot block a race (medium; wave 3, after WP1 and WP2 are merged)

Owns: `src/server/GameServer.ts`, `src/server/ServerRace.ts`, `src/server/pingTracker.ts`, `src/race/RaceSession.ts`
(finish rule only), `src/config/tuning.ts` (new keys), `src/net/protocol.ts` only if a field is truly needed (prefer
none: no protocol version bump), `src/debug/netScenarios.ts`, `scenarios/online/*.json`, `src/ui/hud/Hud.ts` only if a
countdown is shown.

Today `RaceSession.checkFinish` waits for every connected, non-retired human, and the server never drops a silent
client, so one idle or dead connection keeps the race and the lobby blocked for everyone
(`scenarios/online/silent-client.json` documents it as "current behaviour, not endorsed").

1. **Finish timer** (replaced in v19 by the activity rule, `docs/PLAN-v19-spectate.md`). `TUNING.race.finishTimeoutS` (60): once the first human has finished, the remaining unfinished
   humans are retired (DNF) when the timer runs out, and the race ends through the normal path. Server-side races only
   need it, but put the rule in `RaceSession` behind an option the server turns on, so offline single player keeps
   waiting for the player (an offline player who is still driving must never be cut off). Deterministic: sim time, no
   wall clock.
2. **Ping timeout.** A client that has answered no server ping (`sping`/`spong`, `pingTracker.ts`) for
   `PING_TIMEOUT_MS` (20 s) is dropped like any other disconnect (its racer retires). The 3 s silence in
   `silent-client.json` must still not drop the client.
3. Scenarios: keep `silent-client.json` passing as is (3 s is under the limit) and reword its description; add an
   online scenario or `netScenarios` case where one client stays idle, the other finishes, and the race ends within
   the timeout with the idle one DNF; add a case where a client that stops answering pings is dropped after the limit.

Coordinator verifies: `npm run netsim` and full `npm run sim` green; diff review of the finish rule (offline unchanged).

## Decisions for the owner

| | Question | Recommendation |
|---|---|---|
| D1 (accepted) | Should the production deploy wait for the full sim and netsim? Today only type check, lint, unit suites and build gate it; the full suites run on PRs only. | Yes: run `full-suite` on pushes to `main` too and make `deploy-server` need it (deploys take about 10 minutes longer). |
| D2 (accepted) | The five raw `.hdr` skies (25 MB) ship in every deploy as a fallback for the `.ibl` files the game actually loads. | Keep them in the repo, delete them from `dist/` in a build step; if an `.ibl` ever fails the game falls back to the procedural sky. |
| D3 (accepted, WP8) | A connected player who never finishes (idle, or a dead connection) keeps the race and lobby blocked for everyone; the server has no idle timeout. `scenarios/online/silent-client.json` documents this as known behaviour. | Add a finish timer: 60 s after the first human finishes the rest are DNF; and drop a client that answers no server ping for 20 s. Changes two documented netsim scenarios. Its own WP after this plan. |
| D4 (accepted) | Six stale probes: delete or repair? | Delete (they predate the current `Car` / `RaceSession` API; `git` keeps them). |
| D5 (later) | `CLAUDE.md` is 43 KB and loaded into every session; about half repeats `docs/PLAN-v*.md`. | Slim it in a separate pass after WP5, reviewed by the owner line by line. |

## Checked and left alone

- **Bot braking scan offset** (`ai/Controller.ts:344`): `along0` is measured before the waypoint index is refined, so
  distances are off by up to half a waypoint spacing (2.5 m) either way. Real, but smaller than the human model's
  braking jitter, and fixing it moves every `ai:` baseline. Not worth it now.
- **Connection cap without a per-IP limit**: one client can hold all 32 sockets. A fix needs the `Fly-Client-IP`
  header and a trust decision; revisit if it is ever abused.
- **`netEvents` growth offline**, **`AssetLibrary` byte cache kept for the page lifetime** (bounded by the file set),
  **module-level caches keyed by map id** (bounded), **Snowfall / CarMotionMask per-frame strings and closures**
  (a handful per frame).
- **Raw OSM extract not committed** (`.cache/osm-stockholm`, 23 MB, git-ignored): the generated `stockholmData.ts` is
  committed, which is what the game needs; rebuilding the map from newer OSM data is a deliberate act.
- **Entry bundle 3.8 MB (1.0 MB gzip)**: mostly Babylon; debug suites are already split out.
- **`.claude/launch.json` uncommitted change**: adds the LAN and preview launch entries; harmless, commit it or not.
- No XSS (no `innerHTML` anywhere), no determinism break, no DOM use in the sim, no unused source files.
