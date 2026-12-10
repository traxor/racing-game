# Plan v19: active racers keep the race open, finished players spectate

Status: **done** (WP1 to WP4 merged on `feat/spectate-v19`, v0.18.0) (accepted by the owner on 2026-12-10, decisions D1-D6 as recommended). Follows `docs/PLAN-v18-audit-fixes.md` WP8, whose fixed 60 s finish timer this
replaces. Target version 0.18.0 (minor: player-visible).

## Goal

1. **Online: a race stays open as long as at least one unfinished human is still actively driving.** A slow player is
   never cut off for being slow. Only a player who stops giving input is retired (DNF).
2. **Players who have finished (or were retired) spectate the cars still racing**, cycling through them, until the race
   ends and the results screen shows.

Offline races are unchanged: they end when the player finishes, so there is nothing to spectate.

## What exists today (checked in the code)

- `RaceSession.checkFinish` ends the race when every non-retired human has a finish time. Bots never hold it open.
- WP8 added `RaceSessionOptions.finishTimeoutS` (server passes `TUNING.race.finishTimeoutS` = 60) and
  `retireLateHumans()`: 60 race seconds after the first human finish, every unfinished human is retired, active or not.
- WP8's ping timeout (`PING_TIMEOUT_MS`, 20 s) drops a dead connection. It stays as it is.
- A connected client sends input every tick, also when the player touches nothing (`App.netInputNow` returns neutral
  input outside a running race view). When no new input arrives, `InputQueue.take` repeats the last one
  (`scenarios/online/silent-client.json`). So "the server received input" does not mean "the player is driving".
- A finished car is driven by the cool-down autopilot on the server (`RaceSession.driverInput`); its owner keeps
  watching it until the server sends `result` to everybody at once.
- The snapshot already carries `finishTime` and `retired` per racer, and the replica has every car. Spectating needs
  **no protocol change**.
- `RaceSession.viewCar` is used for two different things in about 25 places (also `RaceAudio`, `NightLights`,
  `SandboxController`, `App`): "the car the camera follows" and "my car" (results, damage numbers, HUD flashes).

## Design

### A. Activity rule (server)

A human racer who has not finished is **active** while both hold:

- **Fresh, non-neutral input** within the last `idleS` race seconds. Fresh = a newly accepted input tick, not a
  repeated last input. Non-neutral = any of throttle, brake, steer (beyond a small dead zone), drift, item buttons, reset.
- **Progress** within the last `noProgressS` race seconds: a new checkpoint gate passed. This stops a wedged key or a
  car driving into a wall from holding the lobby open for ever.

A racer who is not active is retired through the existing `retired` flag (DNF, neutral input, same results path as a
leaver). The race then ends by the normal `checkFinish` path once every non-retired human has finished.

All of it runs on sim time inside `RaceSession`, behind a server-only option, so it is deterministic and offline is
untouched. Proposed numbers (`TUNING.race.idle`, see D1):

| Key | Value | Meaning |
|---|---|---|
| `idleS` | 20 | no fresh non-neutral input for this long: retired |
| `noProgressS` | 90 | no new gate for this long: retired |
| `graceAfterGoS` | 10 | nobody is retired before this race time. A floor, not a delay: the clocks run from GO, so a player idle from the start is retired at GO + 20 s |

The idle player is warned before it happens (WP3): "Drive, or you will be retired in 10".

### B. Spectating (client)

- A player becomes a spectator when their own racer has a finish time or is retired, and at least one other human or
  bot is still racing.
- The camera, audio listener and "subject" HUD parts (speed, gear, position, lap, minimap centre, item slots if the
  replica has them) follow the **watched car**. "My" things stay mine: results, records, damage numbers taken, stats.
- Controls (UI actions, never sent to the server): next / previous racer. Proposed: keyboard E / Q or Right / Left,
  pad RB / LB, touch two arrow buttons in place of the item buttons (D3). The Tab scoreboard and pause keep working.
- Order: by race position. First target: the car just ahead of the spectator's finishing position if it is still
  racing, else the leader of the cars still racing.
- When the watched car finishes, retires or leaves, the view moves to the next one after a short hold (1.5 s). When
  nobody is left, it returns to the own car until `result` arrives.
- A banner shows "SPECTATING <name> · P3 · Lap 2/3" with the two button prompts, and "N still racing".
- While spectating, the client sends neutral input.

## Work packages

### WP1: activity rule replaces the finish timer (server, sim)

Owns: `src/race/RaceSession.ts` (finish rule only), `src/race/InputQueue.ts`, new pure `src/race/activity.ts`,
`src/server/ServerRace.ts`, `src/server/GameServer.ts` (injectable limits), `src/config/tuning.ts`,
`src/debug/netScenarios.ts`, a new `unit:` suite, `scenarios/online/silent-client.json` (description only).

1. `InputQueue.take` reports whether the input it returned is fresh (a new tick) or a repeat.
2. `activity.ts` (pure): `isNeutral(input, deadZone)` and a small per-racer tracker
   (`lastInputAt`, `lastProgressAt`, `step(...) -> "active" | "idle" | "stalled"`). `unit:` checks for it.
3. `RaceSession`: replace `finishTimeoutS` / `retireLateHumans` with `RaceSessionOptions.idleRetire`
   (`{ idleS, noProgressS, graceAfterGoS }`, absent = off). Per human racer, update the tracker in `driverInput`
   (fresh non-neutral input) and where gates are counted (progress); retire in `checkFinish`. Reset on restart.
   Remove `TUNING.race.finishTimeoutS`.
4. `ServerRace` passes `TUNING.race.idle`; `GameServer` keeps an injectable override for tests (as WP8 did).
5. netsim cases (short injected limits):
   - a slow but driving player is **not** retired long after the first finisher, and the race ends when they finish;
   - an idle player is retired after `idleS`; the race ends; they get DNF and their own result;
   - a client that holds throttle but sends no fresh input (silent) is retired as idle;
   - a car that drives but passes no gate is retired after `noProgressS`;
   - every human idle from the start: the race ends (today it would run until the ping timeout or for ever);
   - bots are never retired and never hold the race open.
6. Replace WP8's `finishTimeout` case; keep `pingTimeout` and `silent-client` passing.

Verify: `npm run netsim`, full `npm run sim` (offline results unchanged), diff review that the option is off by default.

### WP2: split "my car" from "the watched car" (client, no behaviour change)

Owns: `src/race/RaceSession.ts` (view only), `src/audio/RaceAudio.ts`, `src/effects/NightLights.ts`,
`src/app/App.ts`, `src/app/SandboxController.ts`, `src/types.ts`.

1. Add `RaceSession.ownCar` (fixed: the local / replica racer) next to `viewCar` (the camera subject). Go through every
   `viewCar` use and decide which one it means. Rule: results, records, ledger "taken", repair flash, input, look-back
   and reset belong to `ownCar`; camera, listener, engine voice priority, reflection probe, night headlights, HUD
   subject readouts, nametag exclusion and the minimap centre belong to `viewCar`.
2. `RaceSession.setViewCar(index)`: swaps the `CarCamera` target and snaps it, re-points audio, probe and night
   lights, tells the HUD. Nothing may be built or compiled by a swap (`__game.perfCounters()` stays flat): every car
   already has its materials warmed.
3. With `viewCar === ownCar` everything must behave exactly as now.

Verify: full `npm run sim` unchanged; browser: a race looks and sounds the same; a debug call
`__game.setViewCar(i)` swaps cleanly on WebGPU with no new compiles, including on Skyline (night lights) and
Frostline (tunnel, ice).

### WP3: spectator mode (client)

Owns: new pure `src/race/spectate.ts`, `src/app/App.ts`, `src/input/bindings.ts` (+ `Input.ts`, `TouchControls.ts`),
`src/ui/hud/Hud.ts` (banner, subject readouts), `src/ui/hud/Scoreboard.ts` (mark the watched row), tutorial untouched.
Depends on WP2.

1. `spectate.ts` (pure): from the standings (position, finished, retired, left) and the current target, compute
   `candidates`, `first(ownPosition)`, `next`, `prev`, and `afterGone` (auto-advance). `unit:` checks: cycling wraps,
   skips finished / retired cars, auto-advance, empty list returns to the own car.
2. `App` enters spectator mode when the own racer finishes or is retired and candidates exist; leaves it on `result`,
   quit or disconnect. It reads the two new `UI_ACTIONS` (`spectateNext`, `spectatePrev`) and calls `setViewCar`.
3. HUD: the banner with prompts (`ButtonPrompt`, last-used device), "N still racing", subject readouts follow the
   watched car, own item prompts and the AIM BACK strip are hidden. Touch: two arrow buttons replace the item buttons.
4. The idle warning for the player about to be retired ("Drive, or you will be retired in 10"), from the client's own
   input and gate progress with the shared tuning numbers (an estimate of the server's clock; no wire field, see D4).
5. Audio: a short cue on switching target (reuse a UI cue).

Verify: `npm run sim -- unit`; browser with two clients (`npm run server`, one browser plus `npm run netbot --ai`
bots and a second browser tab): finish first, cycle through the others with keyboard, pad prompts and `?touch=1`,
watched car finishes -> view moves on, last car finishes -> results. Check Skyline and Frostline on WebGPU.

### WP4: docs and release

`CLAUDE.md` (online multiplayer bullet, bindings, HUD), `docs/PLAN-v2.md` finish rule, `docs/PLAN-v18` WP8 note
("finish timer replaced by v19"), version 0.18.0. Full `npm run sim` and `npm run netsim`.

## Order

WP1 and WP2 are independent and can run in parallel (WP1 touches the finish rule and input path of `RaceSession`, WP2
its view code; merge WP1 first). WP3 follows WP2. WP4 last.

## Decisions for the owner

| # | Question | Recommendation |
|---|---|---|
| D1 | The numbers: idle 20 s, no progress 90 s, grace 10 s. | As listed. 20 s matches the ping timeout; 90 s is longer than any honest recovery (reset is one key press). |
| D2 | Does the idle rule apply from the start of the race, or only after the first human has finished? | From the start (after the grace). Otherwise a lobby of idle players never ends, and an AFK car is a parked obstacle for the whole race. |
| D3 | Spectate keys: E / Q (the fire keys, free once finished) or Left / Right. | Both on keyboard; RB / LB on a pad; two arrow buttons on touch. |
| D4 | Idle warning: client-side estimate (no protocol change) or an exact server countdown (one additive snapshot field). | Client-side estimate first; add the field only if the estimate proves misleading. |
| D5 | Should finished cars leave the track (ghost / removed) instead of cooling down on autopilot among the racers? | Leave as is for now; a separate change if they get in the way. |
| D6 | Is there still a hard upper limit on race length? | None beyond the rule above: the progress check already bounds it (each racer must pass a gate every 90 s). |

## Risks

- **The `viewCar` split (WP2)** is the largest risk: a use assigned to the wrong car shows up as the wrong HUD value
  or stats for a spectator. It is why WP2 is its own package with "no behaviour change" as its acceptance test.
- **A camera swap must not compile anything** (v9 rule: nothing built after `raceReady`). Night headlight spots and
  the reflection probe are per view car and need the closest look.
- **False idle retirements:** a player who lifts and coasts for 20 s is rare, but the dead zone and the "any button
  counts" rule must be generous, and the warning must come early enough to react.

## As built (differences from the plan)

- The grace is a floor, not a delay (see the table above). The clocks pause while a car is wrecked.
- A reset press counts as input but not as progress.
- When every human is retired or finished the race ends, also with bots still driving (unchanged rule: bots never hold
  a race open), so a lone retired human goes to the results and does not spectate the bots.
- An online race cannot pause: the pause / settings menu sends neutral input, so 20 s in it retires the player. The
  warning is shown over that menu.
- A hidden tab sends no input; the server counts that time as idle. Nothing can be shown until the player returns.
- The headless sandbox runner turns the rule off (its scenarios park idle clients); a browser sandbox session on a
  `--debug` server uses the production rule.
- `TUNING.hud.spectate` holds the spectate hold (1.5 s) and the cycling cooldown (0.25 s).
