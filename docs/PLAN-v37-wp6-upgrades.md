# Plan v37 WP6: upgrades (cash, parts, stages)

> **Reviewed 2026-12-20:** `docs/PLAN-top5-roadmap.md` answers this plan's open questions, sets the order and the shared contracts (RaceSetup fields, results side column, `onWreckResolved`, rumble mute, cash hook). Where they differ, the roadmap wins.

Status: draft (2026-12-20), re-checked against the code at v0.52. Supersedes the "Upgrades" sections of
`docs/PLAN-v37-cars-and-customization.md` where they differ (see "What no longer fits"). Decisions of 2026-12-18 stand: real stat
upgrades bought with cash earned in races; nitro tunes the existing Boost; the lobby setting "Upgrades: on / stock" defaults to stock.

## Design in plain words

Four parts per class (Tyres, Engine, Nitro, Suspension), each with three stages above stock. Cash is one wallet for the whole
profile; stages are bought per class, so a player chooses where to spend. A full set of stage 3 parts stays inside the expert bots'
own bonus (5 % top speed, 6 % engine, 3 % grip), so a maxed car is still matched by the best bots. Cosmetics stay free.

### Types (`vehicle/carTune.ts`, pure, new)

```
export const TUNE_PARTS = ["tyres", "engine", "nitro", "suspension"] as const;
export type TunePart = (typeof TUNE_PARTS)[number];
export type TuneStage = 0 | 1 | 2 | 3;
export type CarTune = Readonly<Record<TunePart, TuneStage>>;      // STOCK_TUNE = all 0
export type CarTuneWire = [number, number, number, number];         // part order above, clamped 0..3 on the way in
export const TUNE_STEPS: Record<TunePart, readonly number[]>        // per-stage multiplier / delta (table below), TUNING.tune
sanitizeTune(x: unknown): CarTune     isStockTune(t)     tuneKey(t): string ("0123")     tuneToWire / tuneFromWire
tuneMultipliers(t: CarTune): TuneMul   // topSpeed, engine, grip, boostForce, boostFuel, spring, damping, offRoadGrip, landingGrace
```

### Spec resolution (`vehicle/CarClass.ts`)

Today `resolveCarSpec(id, assist?)` caches one frozen spec per (class, assist) and `assistedSpec` scales speed, engine and grip.
Change the signature to `resolveCarSpec(id, assist?, tune?)`: key `id|assist|tuneKey`, tuned spec = the (assisted) spec with
`tuneMultipliers` applied (same mechanism as `assistedSpec`: a deep copy, frozen, cosmetic `gearbox.finalDrive` divided by the
top-speed factor so the tach reads as on the plain car), and `spec.tune` set on a tuned spec like `spec.assist` is. Stock tune =
the same instance as today, so every existing cache and the 12 callers keep working. At most 8 classes x 256 stage sets, in practice a
handful (the player's and the bots' per difficulty), so spec-keyed caches (gearbox, bot profiles, longitudinal models) stay bounded.
Rule: **assist and tune do not stack**: a racer has a tune (upgrades on) or the expert assist (stock), never both (`effectiveMods`).

| Part | Stage 1 / 2 / 3 | Spec fields |
|---|---|---|
| Tyres | grip +1 / +2 / +3 % | `frontMu`, `rearMu`, `frontGrip`, `rearGrip` x; wet and ice grip factors x the same (they multiply the base) |
| Engine | force +1.4 / +2.7 / +4 %, top speed +0.8 / +1.7 / +2.5 % (WP6a measured: the first guess +6 / +5 % at stage 3 pushed `balance: all stage 3` over the 5 % spread) | `engineForce`, `maxSpeedKmh`, `boostMaxSpeedKmh` x |
| Nitro | fuel +11 / +22 / +33 %, boost force +3 / +6 / +9 % | `boostForce` x; fuel as `perk.chargeScale.boost` x (read by `itemMetaFor`, so the pickup amount, the cap and the HUD bar follow with no new code in `weapons/boostItem.ts`); pads use `boostForce` too |
| Suspension | springs +4 / +8 / +12 %, damping alike, off-road grip +4 / +8 / +12 %, landing grace +1 / +2 / +3 m/s | `springStiffness`, `springDamping`, `offRoad.gripFactor`, `air.landingGraceDv` |

Notes: Striker's perk already scales boost fuel x1.2, so stage 3 gives 1.2 x 1.33 = 1.6 (4.8 s); stock 30 units is 3 s, stage 3 is
4 s for the others as designed. The tutorial runs stock (`withoutPerk` also drops `tune`). Track design numbers (`track/jumps.ts`
`vDesign`, `rampFlight` air boxes) use stock specs of the slowest class and stay valid: no part lowers any speed or grace.

### Cash (`race/earnings.ts` pure + `app/Progress.ts`)

`UserSettings` is the wrong home (it is graphics / input); progress is its own store next to `Records`:
`racing-game.progress`, `{ version: 1, cash: number, tunes: Partial<Record<CarClassId, CarTune>>, lifetime: number, races: number }`,
`KeyValueStore` injected like `Records` (browser: localStorage, sim: `memoryStore`), `readProgress`, `buyStage`, `sellback` none.
Corrupt or hostile data is sanitized per field (a stage above 3 or a negative cash drops to the default).

**Earnings** (`raceEarnings(input): { lines: EarningLine[]; total: number }`, `EarningLine { id, label, amount }`), for the own car of
a finished or DNF race with a results screen (never the tutorial or the sandbox):

| Line | Formula |
|---|---|
| Finish | 300 for crossing the line (DNF 100) |
| Position | by place and field size n: `round(700 * ((n - pos) / max(1, n - 1)) ^ 1.3)` (1st 700 of a full grid, last 0); a field of 1 pays 0 |
| Damage | 3 per HP dealt, at most 400 (`myStats.dealt`) |
| KOs | 120 per wreck credited (`myStats.wrecks`), at most 5 |
| Clean race | +100 when `myStats.taken` is under 25 HP and the race was finished (the old "clean laps" needed per-lap damage the ledger does not keep) |
| Difficulty | x0.6 easy, x0.8 medium, x1 hard, x1.2 expert on the sum (bots offline: `setup.bots.difficulty`; online: the mean of `LobbyInfo` bot difficulty, 1 with none) |
| Length | x(race length of the map / 60 s) clamped 0.6..2.0 (`maps` lap time x laps; a 1-lap grand map pays like a sprint x2) |

Typical 4th of 6 on a medium circuit is about 650; a win with two KOs about 1700. Table in `TUNING.cash` (one place to tune).
Pacing target: about 4 races per stage, 40 races to max one class. **Cost** per stage 1 / 2 / 3: `1200 / 2600 / 4400` for every part
(a part is 8200, a class 32800, about 50 races at ~650; tune the table or the earnings, not both, after a measured week).
Costs are the same for every class so there is no per-class table to balance.

Where earnings show: **the results screen** gets a "Cash" panel under the standings (lines, total, new balance, a "+N" count-up,
a button "Upgrades" that opens the garage on the tuning tab); `RaceResult.earnings?: CashReceipt` (`{ key, lines, total, balance }`),
set by `App` in the `onFinished` handler right after `submitResult`; the main menu and the garage show the balance (a coin chip
next to the class name). Online results pay too (stock races included, otherwise a stock-default lobby would never progress).
The same results panel renders for a Grand Prix race (see the hook).

### Hook for the other features

```
// app/Progress.ts, reached through App (the only owner of the store)
App.awardCash(key: string, lines: readonly EarningLine[]): CashReceipt
```

Contract: integer amounts >= 0 (negative or NaN lines are dropped), at most 20 000 per call; **idempotent per `key`**: the same key
twice returns the first receipt and pays once (`race:<mapId>:<startedAt>` for a race, `cup:<cupRunId>` for a Grand Prix bonus,
`arena:<runId>` for arena KOs), the last 64 keys are kept in the store; refuses (receipt total 0, `refused: "tutorial" | "sandbox"`)
in the tutorial and the sandbox; offline and local only: nothing is sent to a server, nothing is read from one. It returns the
receipt the caller can show; a feature that pays inside a mode without a normal results row (an arena round, a cup summary) shows
the receipt itself. `raceEarnings` is exported so a Grand Prix can ask what a race would pay and scale or cap it (a cup pays its
bonus instead of per-race cash only if the owner decides so: open question).

## Garage UI (what exists today)

The v37 plan says "garage Upgrades tab". Today the garage is the screen `garageView.ts` (class picker, stat bars, perk line) and the
**Customize** overlay on race setup / lobby (`MenuUi.customizing`, screen key `<kind>:customize`) holds paint, finish, livery. Plan:
a second tab in the same overlay, "Upgrades" next to "Look", showing the four parts as rows (stage pips 0..3, the stat it changes
with its number, cost, Buy / Maxed), the balance, and the stat bars with a ghost of the stock value; buying is instant and saved
(`Progress.buyStage`, a failed buy because of low cash shows what is missing). The class picker rows show a small stage total
(`7/12`). The Showroom car does not change (no body kits). Touch layout: the rows stack; same tier rules (`layoutTier.ts`).
Race setup and lobby show "Stage 7/12" under the car when upgrades are on and a "STOCK" chip when off.

## Online (decided 2026-12-18, concrete)

- Lobby setting **Upgrades: on / stock** (host only, default stock): `LobbyInfo.upgrades?: boolean` (absent = stock),
  `ClientMessage { type: "setUpgrades"; on: boolean }` (additive, like `setBots`; rate limited with the lobby changes, host only,
  lobby phase only), shown in Race settings above the Field and in the lobby for guests.
- Tune on the wire: the `car` message and `hello` get `tune?: CarTuneWire` (precedent `CarLookWire`: optional, clamped, additive,
  absent = stock); `LobbyPlayer.tune?` is not sent (nobody needs it before the race; the lobby shows only the stage total `ut?: number`);
  `NetRacer.tune?: CarTuneWire` is sent in `raceStart` (clients rebuild each remote car's spec for prediction, near cars and visuals).
- Server (`GameServer`): keeps `Client.tune`, validates with `sanitizeTune`, and **at race start applies it only if the lobby is
  `upgrades: on`**; otherwise every racer's tune is stock and `NetRacer.tune` is omitted. Range-checked, not earned (no accounts:
  a client can claim stage 3; that is why stock is the default and the lobby shows who is tuned).
- Bots: with upgrades on, a server bot's tune comes from its difficulty (below) and is derived, not sent: `NetRacer.bot` already
  carries the difficulty and the lobby the flag, so the replica computes the same `botTune(difficulty)`.
- `PROTOCOL_VERSION`: no bump (all additive; an older client ignores the field and simulates stock, which would mispredict a tuned
  own car only when upgrades are on: bump to 15 with this PR to be safe, owner's call, see questions).

## Bots

`botTune(difficulty): CarTune` (`ai/skill.ts` `BOT_TUNES`), applied only when upgrades are on (offline race setup toggle, online lobby
setting): easy `0000`, medium `1111`, hard `1111`, **expert stock** (it keeps its assist: 5 % top speed / 6 % engine / 3 % grip beats
stage 3 everywhere, and assist and tune never stack, so the expert is never slower with upgrades on). Decided 2026-12-20 after
measuring: with hard `2222` and expert `3333` the hard / expert gap closed to 1.020-1.037 (band 1.04..1.08) because the stage-3 expert
lost 1.4-2.4 % against its assist; expert on its assist and hard on `1111` give (3 maps x 3 seeds, striker, mean best lap):
hard / expert 1.063 (pinewood), 1.045 (canal), 1.053 (canyon); medium / expert 1.093-1.10; upgraded / stock lap: easy 1.000, medium
0.993-0.995, hard 0.993-0.995, expert 1.000. Tried for hard: `2111` (passes, 1.044 on canal), `1211` (1.040, on the edge), `2211`
(fails, 1.037). `1111` is the smallest change that passes every band. Scenario `ai: pace by difficulty with upgrades (striker)`
uses the normal bands. `BotDriver` takes the tune (6th argument), `RaceSession` passes `spec.tune`; the drift table stays as it is
(`unit: bot tunes` asserts each tier's grip stays within 0.03 of the grip it was tuned at); offline `buildBotRacers(..., upgrades)` sets
`RacerSpec.tune`.

## Sub-steps (each its own PR, minor bump, release notes line)

| Step | What | Checks | Effort |
|---|---|---|---|
| **WP6a** tune core | `carTune.ts`, `TUNING.tune`, `resolveCarSpec(id, assist, tune)`, `Car` / `RacerSpec` / `RaceSession` pass `tune`, `withoutPerk` drops it. No UI, nothing reads it yet | `unit:` tune resolve (stock = same instance, cache bounded, each stage moves its field the right way, nitro through `itemMetaFor`, assist and tune never both, sanitize / wire round trip), `cars:` per-part stage checks per class, `balance:` at stock and at all stage 3 (spread <= 5 %, no dominance) via a `tune` option on the `carScenarios.ts` racers | M |
| **WP6b** progress + earnings | `app/Progress.ts` store, `raceEarnings`, `TUNING.cash`, `App.awardCash`, `RaceResult.earnings`; results "Cash" panel and balance chip | `unit:` progress store (sanitize, buy, insufficient cash, idempotent key, tutorial refused), `unit:` earnings (table, DNF, field of 1, caps, multipliers), release notes | M |
| **WP6c** garage tab | Upgrades tab in the Customize overlay, stage pips, buy flow, class picker totals, touch layout, ui fixtures + `npm run ui-shots` | `unit:` view model (affordable, maxed, label of each stat delta), screenshots at wide / narrow / compact tiers | M |
| **WP6d** offline bots + setting | race setup "Upgrades: on / stock" toggle (offline default on), `botTune`, `buildBotRacers` tune, bot checks | `ai:` pace by difficulty with upgrades on keeps the bands, `unit:` `botTune` table and drift-table tolerance, `balance:` stock bots unchanged | S |
| **WP6e** online | protocol fields, server validation and gating, `NetRacer.tune`, replica spec, lobby setting UI, lobby stage total | `unit:` protocol (validate, clamp, additive parse), netsim `upgradesNet` (stock lobby ignores a claimed `3333`; on lobby applies it; prediction stays in agreement with the tuned own car; bots tuned), `unit:` lobby | L |

Order: a (nothing visible) -> b -> d (bots need only a) -> c -> e. a and b can merge in parallel with the other features.

## What no longer fits the v37 plan

- "garage Upgrades tab": the garage screen is now picker + stats; paint, finish and livery live in the Customize overlay. The tab goes there.
- "`app/Progress.ts` next to `UserSettings`": `UserSettings` has no version bump path for large data; a separate versioned store is right.
- "clean laps" earnings: not measurable (the ledger has no per-lap damage); replaced by a clean-race bonus. Adding a per-lap ledger is
  possible later but touches `DamageLedger` and the replica stats.
- "generalise `CarAssist` into a `CarTune`": keep both. The assist is a handicap carried by expert bots with its own tuning row; a
  tune is player progress. One resolver, two inputs, never stacked.
- "bots: on top of today's assist": would exceed the cap (11 % + 6 %); replaced with "tune instead of assist".
- The plan says boost fuel is not in `CarAssist`: true, but it needs no new field either: `perk.chargeScale.boost` already scales
  pickup, cap and HUD.
- Protocol: version 14 is current; WP6e is additive.

## Files touched

Hot shared (small edits, rebase often): `src/race/RaceSession.ts` (racer spec carries `tune`, one line near 1220), `src/app/App.ts` (progress store,
`awardCash`, finish handler, setup toggle), `src/ui/menu/MenuUi.ts` (results panel, customize tab hook), results screen and `raceSetupModel.ts` /
`raceSetupView.ts` (toggle, stage line), `src/net/protocol.ts` (fields), `src/config/tuning.ts` (`tune`, `cash`),
`src/app/AppState.ts` (`RaceResult.earnings`, `RaceSetup.upgrades`), `src/app/Settings.ts` only if the offline toggle is remembered (`UserSettings.upgrades`),
`src/server/GameServer.ts` (lobby setting, tune validation), `src/ui/menu/releaseNotes.ts`. `Hud.ts`: not touched (a "+N cash" is on results only).
Medium: `src/vehicle/CarClass.ts`, `src/vehicle/Car.ts` (opt `tune`), `src/ai/BotDriver.ts` + `ai/skill.ts`, `src/race/botField.ts`, `src/ui/menu/garageView.ts`,
`src/ui/menu/menuLogic.ts` (stats with a tune), `src/debug/carScenarios.ts`, `src/net/NetClient` / replica (build spec from `NetRacer.tune`).
New: `src/vehicle/carTune.ts`, `src/race/earnings.ts`, `src/app/Progress.ts`, `src/ui/menu/upgradesView.ts`, unit suites, netsim `upgradesNet`.

## Interactions with the other features

- **Grand Prix:** uses `App.awardCash("cup:<id>", lines)` for a cup bonus and the receipt in its cup summary; races inside a cup pay per race
  as usual (or `raceEarnings` is called with a cup multiplier: owner decides). The cup's setup should carry `upgrades` for all its races.
  Both touch `RaceSetup`, `RaceResult`, the results screen and App's finish handler: **agree on the order of merging b before the cup UI**.
- **Battle arena:** pays per KO through the hook, or by a cup of `myStats.wrecks` as above; an arena race has no position, so
  `raceEarnings` needs `mode`; a `RaceSetup.mode` addition touches the same files as above.
- **Kill cam / replays:** none; the results panel sits beside their entry point (a "Watch highlight" button): small layout conflict.
- **Rumble:** none (nitro stage lengthens the boost hum).

## Open questions for the product owner

1. Does the offline race setup show the "Upgrades: on / stock" toggle (default on), or does offline always use upgrades?
2. Do stock lobbies still pay cash (proposed yes)? Does a Grand Prix pay per race, a cup bonus, or both?
3. One shared wallet and stages per class (proposed), or cash per class?
4. Bump `PROTOCOL_VERSION` to 15 for the new fields (safer, an old client cannot join) or stay additive?
5. Earnings and cost numbers are a first guess; accept tuning them after playtests rather than before WP6b?
