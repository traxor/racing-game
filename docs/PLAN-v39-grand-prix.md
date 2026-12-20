# Plan v39: Grand Prix (cup mode)

> **Reviewed 2026-12-20:** `docs/PLAN-top5-roadmap.md` answers this plan's open questions, sets the order and the shared contracts (RaceSetup fields, results side column, `onWreckResolved`, rumble mute, cash hook). Where they differ, the roadmap wins.

Status: draft for review. One of five features planned in parallel (upgrades, kill cam + highlights, Grand Prix, battle arena, rumble).

## Goal

A cup is a fixed series of four menu maps raced back to back against the same field of bots (same names, classes, paints, difficulty).
Every race scores points by finish position plus bonuses for KOs and damage dealt. A standings table shows between races, a podium
ends the cup, and the best cup results are saved. Offline first. The existing "next race" flow (v0.48) already chains races, so a cup is
"a next race with a fixed map list, a fixed field and a running table", not a new game loop.

## Decisions

1. **Offline first; online is a later WP, built on the same pure model.** Online needs a lobby cup picker, server series state, and
   new results handling for every client. The offline version proves the scoring and screens. Rejected: online first (large, and the
   lobby / server files are hot for the arena and kill-cam features); never online (a lobby with friends is the natural place for a cup).
2. **Cup state lives in the App as data on `RaceSetup`, not as a new `AppState` kind.** `RaceSetup.cup?: CupRun` (additive) rides
   `loading` / `race` / `paused` / `results`, so the reducer in `appStateMachine.ts` needs no new transitions. Cup screens
   (table between races, podium) are views inside the existing `results` state, switched by `setup.cup`. Rejected: new states
   `cupStandings` / `cupPodium` (every consumer of the reducer and `MenuUi` switch grows, and it collides with other features).
3. **Series state is pure and serialisable** (`race/cup.ts`): points table, tie-breaks, standings, next map, "is finished". The App
   holds the only copy and saves it after each race. Rejected: deriving the table from stored `RaceResult`s (there is no history store).
4. **Same field = a fixed `fieldSeed` plus the bot names**, taken once when the cup starts. `buildBotRacers` already deals classes and
   paints from a seed and takes names, so the cup passes the same seed and names to every race. Per-race randomness (grid order from
   `gridSeed`, item seed) still changes, so the grid is not the same every race.
5. **Grid order stays the normal seeded grid for every race.** A reverse grid changes
   the race feel and needs `race/grid.ts` work. Rejected for v1; open question below.
6. **Points: F1-like 8-car table 12-9-7-5-4-3-2-1 (positions 1..8; fewer racers use the top of the table), plus bonuses:
   +1 per KO (cap 3 per race), +1 for the most damage dealt in the race, +1 for the fastest lap (only a finisher).** DNF scores 0
   position points but keeps KO bonuses. All numbers in `TUNING.cup`. Bonuses stay small so a win is still worth more than farming.
   Rejected: points by damage share (needs more tuning, rewards ignoring the race).
7. **Four cups at launch**, each 4 maps, 1 grand map at most per cup, total about 12-14 min of racing (the lap counts are the maps'
   defaults unless a cup overrides them):
   - Rookie Cup (all Sprint / Circuit): Pinewood Ridge, Container Port, Canal Quarter, Sunset Canyon.
   - City Cup: Canal Quarter, Skyline Loop, Stockholm, Thames Reach.
   - Hazard Cup: Container Port, Iron Gorge, Meridian International, Frostline Pass.
   - Endurance Cup: Pinewood Ridge, Thames Reach, Five Boroughs (grand, about 7 min), Iron Gorge.
   Final picks are checked against `mapScale` / lap time in a `unit:` check (cup total within a budget, one grand map at most).
   Cups unlock in order? No: all open (no progression system exists to hang it on). Rejected: random cups, player-made cups.
8. **Reload survival: yes, between races only.** The cup (run + table) is saved to localStorage after each race; the main menu shows
   "Continue cup (race 3 of 4)" and Abandon. A reload in the middle of a race restarts that race, not the cup. Rejected: saving
   mid-race state (the sim is not serialisable that way) and not saving at all (a 15 minute commitment that a refresh destroys).
9. **Podium is a 2D screen with the three avatars and car renders reused from the garage / avatar pieces, not a new 3D scene.** The
   `Backdrop3D` garage room shows the winner's car on the turntable behind the podium panel (it already builds before the menu is
   visible and is kept; no build after `raceReady` applies since this is a menu screen). Rejected: a dedicated podium scene with
   three cars (a third scene in `Backdrop3D`, extra build and warm-up cost, for one screen shown once a cup).
10. **Cup payout** (upgrades hook): see Interactions. Cup ships with no money and gains a payout when upgrades land.
11. **Best results per cup** in `Records` under a new key (`racing-game.cups`): best points, best finishing place, times won, per
    cup id, with the class and difficulty of the best run. A cup is comparable only at the same difficulty: records are kept per
    (cup id, difficulty).

## Design

### Pure model: `src/race/cup.ts` (DOM-free, unit tested)
- `CupDef { id, name, mapIds: [4], laps?: number[] }`, table `CUPS` in `src/race/cups.ts` (data only).
- `CupRun { cupId, fieldSeed, botNames[], botCount, difficulty, carClass, raceIndex, rows: CupRow[], version }`.
  `CupRow { name, avatar, isPlayer, points, wins, kos, dealt, bestPos, perRace: number[] }` (rows keyed by name; the player is "You").
- `raceScore(standings, ledgerFacts, fastestLapName) -> Record<name, RaceScore>`: position points + bonuses, tie-safe.
- `applyRace(run, result: RaceResult) -> CupRun` (pure, returns a new run; rejects a result for the wrong map or a repeated race).
- `cupTable(run) -> CupRow[]` sorted by points, then wins, then best finish, then total damage, then name (stable).
- `nextCupMap(run)`, `isCupDone(run)`, `podium(run)`, `cupSetupFor(run, base: RaceSetup) -> RaceSetup` (map, laps, bots with
  names and seed, `cup` attached).
- `sanitizeCupRun(raw)` for storage (unknown cup id, wrong lengths, NaN -> null: the cup is dropped, never a crash).
- Facts come from `RaceResult.standings` (`position`, `finished`, `stats.dealt`, `stats.wrecks`, best lap per row); damage and KO are
  already rounded points there. No `RaceSession` change is needed for scoring.

### Where the field comes from
`RaceSetup.bots` already has `count`, `difficulty`, `names`. The seed: WP2 checks how `App.startRace` derives the session seed
(`gridSeed`, bot deal). If the bot deal uses the race seed, add `RaceSetup.bots.dealSeed?: number` (additive) that `buildBotRacers`
uses instead; this is the only `RaceSession` / `botField` touch, and it is optional so every other path is unchanged.

### App flow (offline), `src/app/App.ts`
- `startCup(cupId)` (menu button): builds `CupRun` from the current single-player setup (bots count / difficulty, car, look),
  saves it, calls `startRace(cupSetupFor(run, setup))`.
- The race end path already reaches `results` with `setup.cup`. App applies `applyRace` once per results entry (guard by race index,
  like the record submit), saves the run.
- `armNextRace`: with `setup.cup` the automatic countdown is replaced by the standings screen: a manual "Next race" (and the
  existing countdown only after the player has seen the table, `TUNING.cup.tableSeconds` 20 s, with Stay). A cup never
  jumps to the next map after 8 s of results unseen. `nextRaceSetup` returns the cup's next map when `setup.cup` is set.
- `abandonCup()`, `continueCup()`, `restartRace()`: Restart inside a cup restarts the race without scoring the aborted one (a restart
  does not double count: `applyRace` is by race index). Back to Menu in a cup asks "Leave the cup? It is saved." and keeps the run.
- After the last race: `cupDone` marks the results as the podium view; the best-results record is written once; the saved run is cleared.
- End race early (v0.48) works as usual; bots are placed by progress, those scores count.
- Pause menu: "Leave cup" next to End race.

### Screens (all DOM, `src/ui/menu/`)
- Single player: a "Grand Prix" tab / button beside the map rail (`raceSetupView.ts`): cup cards (name, four map cards with size,
  total time estimate, hazards), Start cup; the field settings (bots, difficulty, car) are the same controls. Main menu shows
  "Continue cup".
- Results with `setup.cup`: the usual race results on the left, a points panel (race points + bonuses per row, running total, position
  change arrows) on the right, footer "Next: <map> (race 3 of 4)".
- `cupView.ts` + `cupModel.ts` (pure view model: rows, arrows, labels, countdown text; `unit:` tested) + `cup.css`.
- Podium: the three top rows with avatars (`race/avatars.ts`), the winner's car on the garage turntable (player car) or a bot's
  class look, full table below, "Cup record" line, buttons Play again / Main menu.
- Release notes line and a What's new entry.

### Records: `app/Records.ts`
New `CupRecord` store with its own key, same `KeyValueStore` interface, `submitCup(store, run)` returning `{isBest}`. Tests with `memoryStore`.

## Online (WP6, later)
- Lobby: the host picks a cup next to the map (`LobbyInfo.cup {id, race}` additive; `setCup {id|null}` host-only message; the map rail
  shows the cup's maps). `PROTOCOL_VERSION` is not bumped (additive, like v0.48).
- Server: `server/cupSeries.ts` pure state (reuses `race/cup.ts`) held by `GameServer` across races. The server already owns the next race
  (`server/nextRace.ts`): with a cup it arms the next cup map, not the voted one (votes disabled while a cup runs).
  Players are rows by player id (a leaver keeps points, shown as "left"; a late joiner may not join a cup in progress, he can spectate).
  Bots seat the same names (server bot field with a fixed seed).
- Wire: `NetRacer` unchanged; `results` gets an additive `cup {rows}` so every client draws the same table; the client does not compute it.
- Results to lobby auto-return (8 s) stays, but the table remains in the lobby panel until the cup ends. A host "End cup".
- Netsim: `cupNet` (3-race series, 2 humans + bots, leave in race 2, table equal on both clients).

## Work packages

| WP | Size | Content | Checks |
|---|---|---|---|
| 1 | M | Pure model `race/cup.ts`, `cups.ts` data, `TUNING.cup`, sanitize, `Records` cup store | `unit:` cup points / tie-breaks / applyRace idempotent / sanitize / cup map budgets / records |
| 2 | M | App series flow: `RaceSetup.cup`, `startCup`, same-field seed, next-race override, save / continue / abandon, `botField` deal seed | `unit:` same field across races (names, classes), `unit:` cup flow reducer-level (fake results), sim scenario `cup:` runs 2 short races of the test oval in sequence headless and checks the table |
| 3 | M | Screens: cup picker, standings panel on results, "Continue cup", pause "Leave cup", release notes | `unit:` cup view model, `ui-shots` fixtures `cup-picker`, `cup-standings`; manual browser check |
| 4 | S | Podium screen, garage turntable reuse, record line | `unit:` podium order, fixture `cup-podium`, browser check |
| 5 | S | Polish: tuning of bonuses from 3 simulated cups (`probes/cupSim.ts`), balance of cup length, tutorial-free first-time hint | probe numbers noted in this plan |
| 6 | L | Online cup (lobby, server series, results `cup`, client table) | `unit:` protocol / validate / cup series, netsim `cupNet`, `cupLeaveNet` |

Order: 1 -> 2 -> 3 -> 4 -> 5; WP6 only after the other four features' lobby / server changes have merged.
WP1 touches no hot file; WP2 and WP3 do, so they should be rebased promptly and kept small.

## Risks
- **Hot-file conflicts** in `App.ts`, `MenuUi.ts`, `raceSetupView.ts`, results screen and `releaseNotes.ts`: other features edit the same
  places. Mitigation: all cup logic in new files, thin hooks in the shared ones, WP2 / WP3 merged early.
- **Session length:** 4 maps, one grand = about 15 minutes with load screens. Saving between races is the answer; the cups are budgeted by a `unit:` check.
- **Same field is only "same" if the deal is seeded:** verified in WP2 before any screen work.
- **Bonus scoring rewards fighting:** capped KO bonus and small numbers; tune in WP5.
- **Records meaning:** cup records mix classes; show the class next to the best, like `previousBestClass`.
- **Loading time between races:** each map is a full build. The existing Prefetcher can fetch the next cup map's assets while the table shows (hook: `prefetchMap`).
- **Stored run vs changed maps:** a saved run whose cup or map no longer exists is dropped by `sanitizeCupRun`.

## Interactions with the other four features
- **Upgrades (1):** cup pays on top of per-race cash. Hook needed: a pure `earnings(result, context)` in the upgrades module that takes an
  optional `cupBonus` (cup position 1/2/3 = cash multiplier or flat amount in `TUNING.cup.payout`), and an `App` call after the
  podium. Cup ships without it; when upgrades land, a one-line call in the podium path adds the payout and the podium shows "+$ cup bonus".
  A subtle one: upgrades change a player's car between races in a cup; the cup's saved `carClass` is only the class, the upgrade
  state is read live (stages must not be sold mid-cup: open question). Both features add lines to the results screen (earnings box vs points panel): agree on one right-column container.
- **Kill cam + highlights (2):** highlights are per race; in a cup the highlight reel at the end of a race would delay the table. Decision: the
  reel (if shown) comes before the standings panel, skippable, and shows only that race's moments. The podium needs no highlights.
  Shared hot file: the results screen and `RaceSession` end of race; coordinate who owns the results layout.
- **Battle arena (4):** arena has no laps and no finish positions, so cups contain lap races only in v1. A later "mixed cup" could use a `kind`
  per entry; the points model works on any `Standing[]` with `position`, so arena results would plug in if they produce standings. Both features
  touch the single-player setup screen (mode choice) and `RaceSetup`; add `cup` and `arena` as separate optional fields, never one overloaded field.
  Server: arena also adds lobby fields; WP6 must wait for it.
- **Gamepad rumble (5):** none. The cup screens must be gamepad navigable like the other menus (existing menu navigation covers it).

## Files touched
Existing files (HOT = shared with other features):
- `src/app/App.ts` (HOT: start / next race / save), `src/app/appStateMachine.ts` (HOT, but probably unchanged: `RaceSetup` carries the cup),
  `src/app/AppState.ts` (HOT: `RaceSetup.cup`, `RaceResult` untouched),
  `src/app/Settings.ts` / `UserSettings` (HOT: cup run is saved in its own key, so no settings change; only if a "cup tips seen" flag is wanted),
  `src/app/Records.ts` (cup store),
- `src/ui/menu/MenuUi.ts` (HOT), `src/ui/menu/raceSetupView.ts` + `raceSetupModel.ts` + `raceSetup.css` (HOT), results screen files (HOT: `resultsView` / results CSS),
  pause menu view, main menu view ("Continue cup"), `src/ui/menu/uiFixtures.ts`, `src/ui/menu/releaseNotes.ts` (HOT, every PR),
- `src/race/botField.ts` (deal seed, small), `src/config/tuning.ts` (HOT: `TUNING.cup`), `src/debug/unitChecks*.ts` (new suite file preferred), `src/debug/scenarios.ts` (one `cup:` scenario),
  `package.json` (version),
- WP6 only: `src/net/protocol.ts` (HOT), `src/server/GameServer.ts` (HOT), `src/server/nextRace.ts`, `src/server/validate.ts`, lobby views, `src/net/NetClient.ts`.
- `RaceSession.ts` is not touched (scoring reads `RaceResult`).
New files: `src/race/cup.ts`, `src/race/cups.ts`, `src/ui/menu/cupModel.ts`, `cupView.ts`, `cup.css`, `src/server/cupSeries.ts` (WP6), `scripts/probes/cupSim.ts`.

## Open questions (product owner)
1. Reverse grid for later races, or the normal grid?
2. Are all cups open from the start, or unlocked by finishing the earlier ones?
3. Should a cup let the player change the car between races (class) or lock it?
4. Online: is a cup worth the lobby / server cost, or stop after offline?
5. Cup payout size and whether upgrades may be sold or changed during a cup.

## WP5 results (tuning from simulated cups)
`node scripts/run-ts.mjs scripts/probes/cupSim.ts [cups] [player=hard] [bots=medium] [count=5] [seed] [items=1]` runs whole cups headless: the
"player" is an AI bot of the given difficulty (a human sits between medium and hard), the field is dealt like the App does (`cupSetupFor` +
`dealBots`), races run to the end of every bot (`waitForBots`), scoring is the pure `applyRace`. One line per race and per cup (table, winner's
margin, share of the points that are bonuses, whether the table without bonuses has another winner). A cup takes ~20 s of wall time per run.

Measured: 4 cups x 3 seeds (777, 4242, 91) x player hard / medium, 5 medium bots (24 cups, 96 races):
- **Bonus share of all points: 10-17.5%** (KOs 10-26 per cup over six rows; the most damage and the fastest lap are one point a race by
  construction). The bonuses changed the cup winner in 2 of 24 cups, both with a margin of 0-1 point: they break ties, they do not decide cups.
  Position points stay the story (12 for a win, a KO is 1 and capped at 3 a race).
- **Table spread:** the winner's margin over 2nd is 0-16 points, median about 5; the player (hard) won 7 of 12 cups against medium bots, medium won 6 of 12.
- **Decision: the numbers stay** (`positionPoints` 12/9/7/5/4/3/2/1, `koBonus` 1, `koCap` 3, `damageBonus` 1, `fastestLapBonus` 1). No bonus
  dominates, no cup was decided by KO farming.
- **Cup length** (clean racing, summed race times, full 6-row field): Rookie 18.3, City 18.9, Hazard 18.0, Endurance 20.9 minutes; all under
  `maxCupMinutes` 22 and within 3 minutes of each other. The lap counts stay.
- **Cup pay** (`TUNING.cup.cash`: 600 for finishing, 2000 / 1200 / 700 for the podium, x the difficulty multiplier) is still the first guess: with the per-race
  pay of about 60-70% of that per race it makes the cup about a third of the cash of a whole cup. Re-tune with the upgrades prices once they are final.
- **First-time hint** (`cupModel.cupHintLines`, shown on the picker until a first cup is started, then never): how a race scores, the bonuses
  (read from `TUNING.cup`), the locked car and the saving. Flag in its own key (`racing-game.cup-hint`, `app/cupStore.ts`).
- **Records** now show the class that set the best ("Best 41 pts · 1st · Striker · won 2 of 5").
- `FEATURE_PREVIEW.grandPrix` is `false`: the offline Grand Prix is for everyone; the online cup (WP6) is still to do.
