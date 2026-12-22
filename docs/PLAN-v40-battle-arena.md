# Plan v40: Battle arena

> **Reviewed 2026-12-20:** `docs/PLAN-top5-roadmap.md` answers this plan's open questions, sets the order and the shared contracts (RaceSetup fields, results side column, `onWreckResolved`, rumble mute, cash hook). Where they differ, the roadmap wins.

Status: WP1 built (2026-12-20; see "WP1 result" at the end). Draft otherwise. One of five features planned together (upgrades, kill cam, cups, **arena**, rumble).

## Goal

A second way to play with the same cars, items and kill feed: an enclosed arena with no laps and no gates.

- **Last car standing**: every racer has N lives (default 3). A wreck costs a life. The last car with a life wins.
- **KO race**: timed (default 3:00). Most KOs wins; a wreck respawns as today (2 s of protection). Ties go to fewer deaths, then to the earlier last KO.
- Offline with 1 to 7 bots and online (authoritative server, up to the lobby size).
- One new arena map first ("Scrapyard", ~160 x 160 m), a second one later if the product owner wants it.

Not in this plan: teams, capture modes, a third mode, a map editor, arena records / best times.

## Decisions

1. **The arena is a map on the existing Track, not a new layout path.** `MapDefinition` gets `arena?: ArenaSpec`. The road is a closed ring (a wide loop round the rim, built with `roadDsl` like any map), the whole inside is a `terrain.paved` rectangle (asphalt floor, no grass slowdown), cover is solid `obstacles` / landmark colliders, ramps are `MapDefinition.ramps`, the boundary wall is the ring's outer edge. Why: `Track` is what the terrain, collider, scenery, shaders, `heightAt`, `boundary`, `obstacles`, `pickupSpots`, `repairKitSpots`, `gridSpot`, warm-up, culling, the server and the sim all consume. A separate `ArenaLayout` would mean a second implementation of ~25 queries. Rejected: a new `ArenaLayout` interface (huge churn in RaceSession's 7900 lines and every scenery builder).
2. **Lap logic is switched off, not reused.** The ring has no checkpoint gates (`checkpoints` empty, `RaceManager` runs in a `noCourse` mode: no laps, no finish, no wrong way, no missed gate, no `courseFraction`). `track.nearest` still works but nothing in arena mode reads progress. Rejected: laps as "rounds" (silly) and faking gates (missed-gate banners, `missedGateWatch`, minimap ring all fire).
3. **Rules are pure modules in `src/arena/`**, fed by the one wreck decision that already exists (`killFeed.resolveKill` in `RaceSession.drainPass`), so the score and the kill feed can never disagree. The session only calls `ArenaRules.onWreck(victim, killer, cause, tick)` and `ArenaRules.step(tick)`. No scoring in the HUD or the server.
4. **A wreck in Last car standing is final**: the car is held wrecked (no respawn), the player spectates (`race/spectate.ts`, candidate rule changed from "still racing" to "has a life"). In KO race the wreck respawns via the existing `respawnWrecked`, at an arena spawn point instead of a road anchor (decision 6).
5. **Bots get a separate brain, `ArenaBrain`, that drives through the existing `Controller` and `Combat`.** The racing line, speed profile, drift plan, route / fork logic and `Tactics` follow / overtake are all line-based and are not used. Reused: `Controller` (pure pursuit + pedals toward a target point and speed), `HumanModel` (lag / noise / mistakes), `Perception`, `Hazards` grid + `Obstructions` / `Escape` (stuck recovery, blockers), `Combat` fire / dodge (its item decisions use "the car ahead in the race" for a good shot; the arena feeds it "nearest enemy in the cone"), `Recovery` (flipped, water). Rejected: bots following the ring line and shooting (boring, and nothing roams); a navmesh (the arena is open with a few boxes: a coarse grid is enough).
6. **Respawn and spawns use a fixed spawn set**, `ArenaSpec.spawns` (12+ spots with headings), chosen as the free spot farthest from enemies (`arena/spawnPick.ts`, pure). `roadAnchor` is not used in arena mode. No "never behind the last gate".
7. **Items: the roll ignores race position, uses "score rank".** `TUNING.weapons.roll` is by position (leader rolls defensive, last offensive). Arena passes a rank derived from the arena score (`ArenaRules.rank`), so the catch-up logic is kept and the weights stay tuned. Item boxes are `pickupSpots` placed by the spec (single boxes at the cover, one row mid-arena), respawn as today. Repair kits are hand placed (4). Skyhammer stays (no "leader" issue: it targets the best-ranked, which is the score leader).
8. **Same sim, same tick, `waitForBots` irrelevant**: the arena ends by `ArenaRules.done()`, replacing `raceDone` for the mode. Humans out of lives spectate until it ends; the end-race shortcut (v0.48) is kept when only bots are left (`onlyBotsLeft` over "has a life").
9. **Mode is `RaceSetup.gameMode: "race" | "lastStanding" | "koRace"`** next to the existing `mode`, not a new `mode` value: `mode` already means singlePlayer / multiplayer / sandbox / tutorial and every state-machine branch keys on it. Default "race", absent in old data.
10. **Online: additive wire, no version bump** (house habit). The server owns `ArenaRules`; clients get lives, KOs, deaths and the clock in the snapshot and mirror the rules only for the HUD.

## Design

### Mode plumbing
- `RaceSetup.gameMode`, `RaceSetup.arena?: { lives, durationS }` (defaults from `TUNING.arena`). `RaceSessionOptions.arena` carries the same. `App` passes it from the race-setup screen; the lobby holds it as host-set options.
- Race setup screen (`raceSetupModel` / `raceSetupView`): a Mode row (Race / Last car standing / KO race) above Race settings; picking an arena mode filters the track rail to arena maps (`MapCard.kind = "Arena"`, icon) and replaces Laps with Lives or Time. Choosing a race mode restores laps. Arena maps are hidden from the race rail (`MapDefinition.arena` truthy).
- `nextMapId` / next-race countdown: the next race keeps the mode and the next arena map in `MAPS` order among arena maps (with one arena: a rematch).

### Rules (pure, `src/arena/`)
- `arenaRules.ts`: `ArenaRules` class over `ArenaRacer {lives, kos, deaths, lastKoTick, out, outTick}`. `onWreck`: victim loses a life (LCS) or +1 death (KO); credited killer +1 KO (self / environment wreck: no KO; in LCS a wreck with no killer within `TUNING.arena.creditS` is an own goal, no KO). Uses the ledger's existing credit (last damage source within the window): the same credit as `resolveKill`.
- `done()`: LCS: at most one racer has lives, or the time cap `TUNING.arena.capS` (360 s) is reached (then most lives, then most HP, then most KOs wins; no shrinking zone in v1). KO race: the clock reaches 0; a Skyhammer in flight is allowed to land.
- `standings.ts`: ordered list with the tie rules above; feeds `RaceResult.standings` (positions) and the HUD.
- `spawnPick.ts`: farthest-from-enemies free spawn, deterministic from the tick and the racer index.
- All DOM-free, no clock: the sim tick is passed in.

### Map: Scrapyard (`maps/scrapyardArena.ts`)
- 160 x 160 m paved floor, a ring road 14 m wide just inside a 6 m high wall, solid cover: stacked car bodies, containers (reuse container models), concrete barriers; 3 ramps (a kicker pair in the middle, one table), an oil-drum field, a raised central platform (a ramp up, a ring round it, a sniper's perch); 12 spawns round the edge facing in; 14 item boxes (2 rows of 3, singles at cover), 4 repair kits; one hazard in v1: a swinging crane that drops a container across the centre (`CraneEventSpec`, exists). Day, one sun, a night variant is out of scope.
- The ring road exists for decision 1: spawn / boundary / minimap outline / terrain builder. It is also drivable (a fast outer lane).
- `ArenaSpec`: `{ spawns, bounds, cover (for the bot grid and the minimap), hotspots (item boxes, repair kits, platform), defaultLives, defaultDurationS }`.

### Respawn
`RaceSession.respawnWrecked` branches on `arena`: `ArenaRules.spawnFor(car)` instead of `respawnOnRoad`; protection as today (perk `protectS` kept). In LCS the car is not respawned: `car.holdWrecked()` (a wreck that stays; the wreck model and debris remain as cover). The wreck blast chain (v22) stays.

### HUD
- Hidden in arena mode: lap, position, checkpoint splits, course progress, WRONG WAY, missed gate, reset-to-checkpoint hint (R still teleports to a spawn, 3 s confirm as today, a **life is not lost**).
- New top-left block (`ui/hud/ArenaBoard.ts`, Babylon GUI, fed by `HudState.arena {mode, lives, kos, rank, aliveCount, clockS}`): LCS "LIVES ●●○ · 5 ALIVE"; KO "KO 7 · 2:14 LEFT · 1st". Last-10-seconds pulse, "FINAL TWO" banner.
- Minimap: a square map of the arena with all racers as dots (the existing minimap shows enemy dots; the course ring is off). Nametags and damage numbers unchanged.
- Tab scoreboard: columns KO, Deaths, Lives (LCS), DMG; Lap and Best lap columns dropped in arena mode (`scoreboardModel` gets a column set per mode).
- Kill feed: unchanged, plus a "SO-AND-SO ELIMINATED" line when a racer is out of lives (new feed line kind, same box).

### Results
`RaceResult.arena?: { mode, rows: [{ racer, kos, deaths, lives, outAtS, dmg }] }`; the results screen swaps the lap-time columns for KO / Deaths / Survived (LCS) / DMG and shows "Winner". Records: none (no personal best). Most-damage badge stays.

### Spectating
`spectateCandidates` and `shouldSpectate` take a `racing` predicate (today `!finished && !retired`); arena passes "has a life". A racer out in LCS is "retired" for the spectate rules, so v19 behaviour (view moves on 1.5 s after the watched car is out, next / prev) works unchanged. KO race has no spectate (everyone respawns).

### Bots (`src/ai/arena/`)
- `ArenaGraph` (pure, built once per map and primed at load like `ai/prime.ts`): a 4 m grid over `ArenaSpec.bounds`, blocked cells from `obstacles` and cover, a precomputed cost field per hotspot (Dijkstra) so "steer to the item box / repair kit / platform" is a lookup. Reuses the `Hazards` grid for dynamic stuff (oil, mines, barriers, the crane's zone via `ai/worldHazards.ts`).
- `ArenaBrain` (per bot, seeded RNG): a small state machine **Roam / Hunt / Fetch / Flee / Recover**, re-decided every 0.5 s with hysteresis: Fetch the nearest worthwhile item box when the loadout has a free mount; Fetch a repair kit under 45% HP; Hunt the best target (nearest within range, weighted toward low HP, the score leader at higher difficulty, never a car under spawn protection); Flee (head for the farthest cover or a repair kit, drop oil / mines behind, smoke) when under 30% HP with an enemy in range; Roam (patrol the hotspots in a seeded order) otherwise. Each state yields a target point + speed; a pure-pursuit `Controller` call drives it, speed capped by `HazardAwareness` / corridor like today. `Combat` fires with the arena target set; the "good shot" rule uses distance, not race order.
- Handling pieces that stay: `Recovery` (flipped, unstuck via `Escape`), ramps (`ai/Ramps`: arena ramps are for the air box, not required), water (none). Drift plan: off (no line); hard / expert use the powerslide on a tight turn toward a target (a small rule in `DriftControl`, or none in v1: open question).
- Difficulty: reaction delay, aim error, `push` (willingness to ram / chase), Flee threshold, Fetch greed. `skill.ts` gets an `arena` block.
- `BotDriver` chooses `ArenaBrain` when `track.arena` exists, else today's brain; `racingLine(track)` is never called for an arena (it would fit a ring: a harmless fallback if called).
- `docs/AI.md` gets an "Arena" section in WP5.

## Online
Additive, no `PROTOCOL_VERSION` bump (the Skyhammer / race end precedent). Old clients never see an arena map: the lobby does not offer arena modes to a client that did not send `caps.arena` (hello field, additive); the server refuses a start with an old human present and says why.
- Lobby: `setMode {gameMode, lives?, durationS?}` (host only, validated, clamped), `LobbyInfo.gameMode`, `.arena`. Votes: the track vote is among arena maps while an arena mode is set.
- Race: `raceStart.arena {mode, lives, endTick}`; snapshot `arena: [{lives, kos, deaths}]` per racer in racer order plus `NetRacer.ko`, once per second and on each change (same pattern as `stats`); events `eliminated {car, by}` (the kill feed already has `kill`; this one only adds the "eliminated" line and the spectate trigger), `arenaEnd {winner}` (the race end is also the existing results message).
- The server calls `ArenaRules` in `ServerRace`; clients' `RaceSession` replica reads the numbers, never decides. A predicted own wreck changes nothing locally until the server says (no rollback).
- Idle retire (`race/activity.ts`): an idle human is retired as today (loses all lives). `waitForBots`: bots count as "has a life"; the cap `botWaitS` applies after the last human is out.
- Netsim: `arenaLcsNet`, `arenaKoNet`, `arenaSpectateNet`, `arenaLeaveNet`.

## Work packages

Order is by dependency; each is one PR and bumps the version / release notes as in CLAUDE.md.

- **WP1 (M) Rules, setup, plumbing, no map.** `src/arena/` (`arenaRules`, `standings`, `spawnPick`), `TUNING.arena`, `RaceSetup.gameMode` + lobby field, `RaceManager` `noCourse`, `HudState.arena`, spectate predicate, `RaceResult.arena`. A **test arena** (dev map `arena-test`, debug only, the flat oval's floor + 4 boxes) for the sim. Checks: `unit:` arena rules (lives, KO credit, own goal, ties, done, sudden cap), arena standings, spawn pick, spectate "has a life", setup sanitizer; `arena:` scenarios on `arena-test` (a wreck costs a life, last car wins, KO clock ends, respawn at a spawn point with protection, R does not cost a life, no WRONG WAY / missed gate in arena, protection stops a KO credit).
- **WP2 (M) Scrapyard map.** `maps/scrapyardArena.ts`, `ArenaSpec`, terrain / paved floor, cover, ramps, crane, items, kits; map card kind "Arena"; `EXPECTED_PLACEMENT`; budgets (`perfBudgetByMap`). Checks: `unit:` arena map (spawns clear, spawn headings face in, no item on a ramp or in cover, ground under the floor, every cover reachable), `budget`, `balance:` skipped for arena (no lap), `perf:`.
- **WP3 (L) Bots.** `ai/arena/ArenaGraph`, `ArenaBrain`, `skill.ts` block, `Combat` arena target hook, `BotDriver` switch, prime. Checks: `unit:` graph (blocked cells, cost field, reachability of every hotspot from every spawn), state machine (hysteresis, Flee threshold, no target under protection), `ai:` arena scenarios (bot fetches a box, hunts a dummy, flees and takes a kit, unsticks from cover, does not drive off a ramp edge, 8-bot pack: >= 80% of races end by rules inside the cap, KO spread, no jam of 3+ cars for 10 s, determinism), `perf:` <= 1 ms per bot per tick.
- **WP4 (M) HUD and results.** `ArenaBoard`, minimap arena mode, scoreboard columns, kill-feed eliminated line, results columns, race-setup Mode row and rail filter, pause menu text, release notes. Checks: `unit:` HUD arena text, scoreboard column sets, results model, setup model; `ui-shots` fixtures (`?uifixture=arena`, `arena-results`).
- **WP5 (M) Online.** Protocol additions, `GameServer` mode handling and caps, `ServerRace` rules, snapshot / events, replica, client HUD from snapshot, lobby UI (mode, lives, time), votes, next race keeps mode. Checks: `unit:` protocol / validate / lobby arena, netsim as above plus `forgedState` (a client cannot set the mode or lives).
- **WP6 (S) Polish and tuning.** Item weights by arena rank, repair kit and box counts, spawn feel, audio cue for "eliminated" and "final two", tutorial mention (no new chapter), `docs/AI.md` and CLAUDE.md entries, tuning from the 8-bot pack data (match length target: LCS 2 to 4 min, KO 3 min with 5 to 12 KOs per racer-minute fixed by data).
- Optional **WP7 (M)**: a second arena (night or indoor) and a hazard.

## Risks
- **RaceManager `noCourse`** touches the hot core (laps, finish, standings, DNF, idle retire, `courseFraction`, missed gate watch). Mitigation: WP1 spike first; if the mode flag leaks into too many places, add a single always-true "passed" gate at the ring start with laps 1 and mute everything on top, in `RaceSession` only.
- **Bots feel dumb or clump**: a grid and a state machine can make 7 bots orbit one box. Mitigation: seeded per-bot patrol orders, a target-share cap (at most 2 hunters on one target), `unit:` clump metric in the pack scenario.
- **Camping and stalemates in LCS** (two bots circling at 1 HP): the 6 min cap and a repair-kit respawn rule (kits stay at 45 s). Shrink is a possible later cut.
- **Weapons tuned for a track** (Skyhammer, homing, Ram plate with a 4 m wide road): arena distances are short; expect a pass of locks / damage in WP6; `balance:` has no arena cost model, tune from the pack data.
- **Spawn kills**: spawn picking with 8 cars and protection of 2 s. `spawnPick` unit checks, plus a spawn-distance margin.
- **Item roll by rank** changes `rollWeights` inputs; keep the signature (a rank and a count), do not touch the weights.
- **Online cost**: all racers always close, so the near-car prediction (K=3) and snapshot size are the worst case. Netsim an 8 racer arena early (WP5), not at the end.
- **Draw calls**: a dense cover set in a small map; check the budget in WP2.

## Interactions with the other four features
- **Upgrades (v37 WP6):** upgrades change car numbers and perks; the arena must read `car.spec` (it does) and the arena mode should **disable upgrades or equalise them** (open question: a flag `RaceSetup.noUpgrades`, default on for LCS / online fairness is the same decision the cup / online lobbies need). Garage and Customize screens are shared: the arena adds nothing there. Both touch `UserSettings` and `tuning.ts`: only append, merge conflicts only.
- **Kill cam + highlight replays:** the kill cam wants a wreck event with killer and cause (the same `resolveKill` output the arena uses; WP1 here must not change its signature). In LCS the killcam fits the final elimination, and "top 3 moments" in an arena should be KO streaks and the winning kill. A replay of a recorded arena needs the snapshot `arena` lists. Both touch `RaceSession` `drainPass` and the results screen: **agree one hook** `onWreckResolved(event)` (the replay agent owns it; arena subscribes). The kill cam must not delay `ArenaRules` (rules run on the sim tick, the cam is presentation only). Spectating after elimination can show the kill cam of your own death first.
- **Grand Prix / cup:** the cup is race-only. The cup agent owns `nextMapId` / next-race state; arena modes are **outside** a cup (a cup is `gameMode: "race"`). Both change `RaceSetup`, the setup screen, the next-race countdown and the results screen: the cup adds points rows to results; the arena adds KO columns. Share the results model: a `ResultsColumns` set chosen by `gameMode` (WP4 here; the cup agent should use the same switch).
- **Gamepad rumble:** pure add-on: rumble reads damage events and the wreck / KO events (`resolveKill`), so arena gets it for free. Arena has many more hits per minute: the rumble intensity limiter must be time based (do not rely on lap-time pacing). No file overlap but `Input.ts` / settings.

## Files touched (existing; **hot** = shared with other agents, expect merge work)
- **hot** `src/race/RaceSession.ts` (arena rules calls, respawn branch, HUD state, spectate, held wreck, minimap mode).
- **hot** `src/race/RaceManager.ts` (`noCourse` flag; the rest untouched).
- **hot** `src/app/App.ts` (setup -> session options, next race keeps mode, results, end race).
- **hot** `src/app/AppState.ts` (`RaceSetup.gameMode`, `RaceResult.arena`).
- **hot** `src/ui/menu/MenuUi.ts`, `raceSetupModel.ts`, `raceSetupView.ts`, `raceSetup.css`, the results screen files (`resultsView` and its model), `mapCard.ts`, `hazardIcons.ts`.
- **hot** `src/net/protocol.ts`, `src/server/GameServer.ts`, `ServerRace.ts`, `validate.ts`, `net/NetClient.ts`, replica contract.
- **hot** `src/config/tuning.ts` (new `arena` block only), `src/app/Settings.ts` (last used mode / lives: `UserSettings.arena`, sanitised), `src/ui/hud/Hud.ts` (arena block, hide lap parts), `src/ui/hud/Minimap.ts`, `Scoreboard.ts` / `scoreboardModel.ts`, `src/ui/menu/releaseNotes.ts`, `package.json`.
- Moderate: `src/race/spectate.ts`, `src/race/raceEnd.ts` (arena done), `src/race/killFeed.ts` (eliminated line only), `src/maps/types.ts` (`arena`), `src/maps/index.ts` (`MAPS` order, `ARENA_MAPS`), `src/pickups/ItemTypes.ts` / `weapons/rollWeights.ts` (rank input), `src/ai/BotDriver.ts`, `src/ai/skill.ts`, `src/ai/Combat.ts` (target hook), `src/race/botField.ts`, `src/debug/scenarios.ts`, `src/debug/unitChecks*.ts`, `src/debug/netScenarios.ts`, `scripts/sim` lists (`AI_SCENARIO_NAMES`), `docs/AI.md`, `CLAUDE.md`.
- New: `src/arena/*`, `src/ai/arena/*`, `src/maps/scrapyardArena.ts` (+ cover models in `scenery/`), `src/ui/hud/ArenaBoard.ts`, `src/debug/arenaScenarios.ts`.

## Open questions for the product owner
1. Default lives (3?) and KO race length (3:00?). Is a 6 min cap with a tie-break acceptable or should the arena shrink?
2. Are upgrades allowed in arena (balance vs. progression)?
3. Do KO / LCS count toward any stats or records (none planned)?
4. One map at launch or two?
5. Friendly rematch only, or does the arena join the next-map rotation after a race result?

## WP1 result (2026-12-20)

**`noCourse` spike: the flag worked, the single-gate fallback was not needed.** `RaceManager` takes a fourth constructor argument `noCourse`
(`RaceSession` passes `!!arena`): `update` only advances its clock (no gates, wrong way, finish, laps or progress; every position ties) and
`syncNext` does nothing. `Track` gives a map with `arena` an empty `checkpoints` list (`generateCheckpoints` is not called) and
`Track.gridSpot` returns the arena spawns, so the start grid, the reset and the respawn all use `ArenaSpec.spawns`. Why the flag is enough: with no gates
`crossGates` already returns at once, and the other readers of `track.checkpoints` (`CheckpointGates`, `Minimap`, `Recovery`, the missed watch) all
tolerate an empty list; the `arena:` scenarios (no WRONG WAY or missed gate while driving the ring backwards, no laps, no finish) and the whole
`npm run sim` pass. The flag touches 3 lines of `RaceManager` and nothing in the other race code. If a later map or mode needs gates after all, the plan's
fallback (one always-passed gate, laps 1) stays available, but nothing points to it.

Built: `src/arena/` (`arenaSetup` modes + sanitizer, `arenaRules`, `standings`, `spawnPick`, `arenaMatch` = rules + HUD / result / spawn views), `TUNING.arena`,
`RaceSetup.gameMode` / `arena`, `RaceSessionOptions.gameMode` / `arena`, `MapDefinition.arena` (`ArenaSpec`), the dev map `arena-test`,
`RaceSession.onWreckResolved` (roadmap 3.3, called in `drainPass` right after `resolveKill`; the arena subscribes in `setupArena`), respawn at the arena spawn
farthest from live enemies (`arenaTeleport`; R uses it too and costs no life), the held wreck in Last car standing (`respawnWrecked` returns for a racer out of lives),
`HudState.arena` (data only), `SpectateRacer.eliminated` (the "has a life" rule: `stillRacing` is false for an eliminated racer; the session sets it from the rules and
starts spectating "auto" in Last car standing), `RaceResult.arena` (rows best first, `byCap`) and the standings in the rules' order.

Choices to know: an arena map with no `gameMode` (or "race") runs as a KO race; an arena mode on a normal map is ignored (a race). The arena clock is the race clock
since GO in sim ticks. Credit is the kill feed's (`resolveKill`): a wreck with no credited car (the world, an own goal) takes the life or counts a death and scores no KO.
A protected car cannot be wrecked, so protection stops a KO credit with no extra rule. The end-race shortcut works in Last car standing because an out racer counts as
done in `endRacers`. Not done in WP1 (later WPs): the arena HUD block, the results columns, the setup screen, bots (they run today's brain on the ring), online.

<<<<<<< HEAD
## WP2 result: Scrapyard (v0.52.2)

`maps/scrapyardArena.ts` (id `scrapyard`, `SCRAPYARD`, in `ARENA_MAPS` -> `ALL_MAPS`; roadmap 3.7: `menuMaps` lists arena maps only through `featureVisible("arena", debug)`, `src/app/featurePreview.ts` `FEATURE_PREVIEW.arena = true` = debug only, flipped by the PR that finishes offline arena; `?debug&map=scrapyard` boots it and `isDevMap` counts arena maps, so without debug `?map=scrapyard` is ignored). The track code needs a
road, so the arena is a closed ring (radius 66 m, half width 7 m) under a paved floor of 160 x 160 m inside four 6 m concrete walls; the ring is only the frame
(`scrapyardAt(x, z)` converts a world point to the road frame that ramps, item rows and events are placed in). 12 spawns on the ring facing in.
Cover is solid `setPieces` inside radius ~52 m: 6 containers (two L shapes plus singles), car stacks, 8 barriers, 8 oil drums. A table ramp through the middle
(distance 0, run along +x) and two kickers; a crane (`crane-yard` event: two drop slots, 28 s period, lethal) over the middle; 2 item rows of 3 and 8 single
boxes; 4 repair kits in the corners.

Ramps are owned by the `arena:` suite, not by the generic road-lap checks: those assume a straight road approach, so `repairKitSpacing`, `rampZones` and the
`ramps:` scenarios skip arena maps (`isJumpKicker` is true for them) and `rampHeights` allows 7 cm off the side (the floor is 6 cm under the frame). The arena
equivalents: `unit: scrapyard` (listing, spawns clear of cover, items / ramps / floor, cover reachable, crane drops clear) and `arena:` scenarios 8-10 (every
class launches clean off each ramp, the crane wrecks a car under its drop, six AI bots fight 40 s without NaN and stay inside the walls).
`perfBudgetByMap.scrapyard` (3 extra draws; the budget model does not count `setPieces`) and `EXPECTED_PLACEMENT.scrapyard` are set.

Browser check (WebGL and WebGPU, Apple M4 Pro): loads, crane, containers, ramps and item boxes draw, no console errors, no WebGPU validation warnings.
Deviation: no scenery (an empty yard), menu listing is WP4.
=======
### WP1 review fixes
- **R in an arena** costs no life but is no free escape: a racer that is out cannot reset, and a reset is accepted once per `TUNING.arena.resetCooldownS` (5 s;
  `ArenaMatch.takeReset`). A cooldown was chosen over a cost: no life or HP is spent and the rule is one number.
- **Idle retirement** feeds the rules (`ArenaRules.retire`: out without a death, Last car standing only), and an arena has no gates so the "stalled" clock never retires anyone.
- **`noCourse` follows the map** (`!!map.arena`), also for a replica, whose track has an empty gate list too.
- **Wreck hook:** the session's `onWreckResolved` is the same hook the kill cam PR (#60) adds; it is dropped in favour of #60's when that merges (the arena subscribes in `setupArena`).
- Respawn timings read `TUNING` (`respawn.protectS`, the car's perk, `damage.wreckSeconds`); nothing in the arena assumes 2 s.
>>>>>>> claude/feat-arena-792a17

## WP3 result: arena bots (v0.55.2)
Debug-only (the arena stays behind `featureVisible("arena", debug)`), no player release-note line.
- `src/ai/arena/ArenaGraph.ts` (pure, cached per track by `arenaGraph(track)`, primed by `primeBotCaches` for an arena track instead of the racing line / speed profiles / drift plan): a **2 m** grid over `ArenaSpec.bounds`
  (the plan said 4 m: on 4 m cells no cell centre falls in the 5 m gap between two Scrapyard barriers, and the chicane was shut), cells blocked within `TUNING.ai.arena.clearM` (1.5 m) of a solid obstacle (set-piece boxes and cylinders, the wall),
  the floor edge and every ramp footprint (the bots keep off ramps: they are for show and for the air box). `field(points, key?)` = Dijkstra cost field (8 neighbours, no corner cutting, typed-array heap), cached per key
  (`box:<i>` / `kit:<i>`); `waypoint(field, x, z, lookM)` walks the cheapest neighbours and aims at the furthest cell in sight.
- `arenaDecide.ts` (pure): Roam / Hunt / Fetch / Flee with hysteresis (`TUNING.ai.arena`: flee under 30% HP with an enemy within 45 m, kept to 40%; kit under 45%; hunt range 75 m, the current target kept to 1.3x; an armed bot hunts a
  target within 45 m before it fetches a box; an unarmed bot chases a far one only when its difficulty rams; never a car under spawn protection).
- `ArenaBrain.ts`: decides every 0.5 s, then pure pursuit toward the goal (a cost-field waypoint when the straight line is not clear), speed from grip / turn angle / distance, a push round oil / spikes / mines / barriers, and **Recover**
  (standing 1.2 s while wanting to move: reverse 1 s with the opposite lock). The crane's drop zone is read from `race.world` (`eventZoneAt`): the bot waits (hold) and after 2.5 s takes another errand. `HumanModel.post` shapes the command.
- `Combat.stepArena`: the Primary weapons fire by the race rules (the position-based "good shot" never holds in an arena, so the patience rule decides); rear items by situation (oil / spikes / mine / barrier behind a chaser, Boost on a long open run, Smoke when fleeing).
  Front items are not used yet.
- `BotDriver.input` switches on `track.arena` (new optional `TrackLayout.arena`); `explain` reports the brain's state. Probe: `node scripts/run-ts.mjs scripts/probes/arenaBots.ts [bots] [s] [difficulty] [mode] [every] [watchBot]`.
- Checks: `unit: arena bots graph` / `decisions`, `arena: bots:` fetch, hunt, flee to a kit, drive off from a container, 8-bot pack (no jam, hurt, repeatable, under 1 ms a tick).
- Known gaps (WP5 / later): the KO rate is low (an 8-bot hard pack scores about 3 KOs in 180 s: boxes are shared by 8, most shots miss, crashes are gentle); no Front items (Grapple, Ram plate); the powerslide is not used; the crane is avoided by waiting, not by routing.

## WP4 result: arena HUD, results and setup (v0.55.3)

Offline arena is now playable end to end in the debug preview (Single Player > Mode row; still behind `featureVisible("arena", debug)`).

- **Setup:** Mode row (Race / Last standing / KO race) with Lives or Time; the rail lists arena maps for an arena mode and race maps otherwise; arena rows show "Arena · size · no laps" and no best time. `App.startRace` passes `gameMode` / `arena` to the session, keeps no last map / laps for an arena, no personal-best record, and "Next race" replays the same arena.
- **HUD:** `ui/hud/arenaBoard.ts` (pure) fills the lap / position block: "LIVES ●●○", rank, "5 ALIVE" / "FINAL TWO" (urgent colour), KO race "KO 7" and "2:14 LEFT" (urgent in the last 10 s). No checkpoint splits, missed gate or wrong way in an arena.
- **Tab scoreboard:** Lap / Best lap become Lives / Deaths (KO race: Deaths only), sorted by arena rank (`ScoreboardInput.arena`).
- **Kill feed:** the wreck that takes the last life ends its line with ELIMINATED (`KillFeedLine.out`).
- **Results:** "Match over", headline (winner, KOs or time cap), KO / Deaths / Survived / DMG columns (`ui/menu/arenaResultsModel.ts`), Most-damage badge kept.
- **Checks:** `unit: arena HUD board / scoreboard / results / setup`.
- **Known gaps (WP6 / later):** the lap and best-lap readouts under the race clock still show in an arena; square arena minimap with racer dots; the pause menu has no arena text; no `ui-shots` fixtures; the feature preview stays on (debug only) and the player release-note line is left to the finishing PR.

## WP6 result: polish and release (v0.55.4)

- The lap time, best lap and lap toast hide in an arena; the pause menu states the mode's rule; `FINAL TWO` plays the final-lap sting and being eliminated the missed-gate buzz (`RaceFlowState.arena`); ui-shots fixture `results-arena`.
- `FEATURE_PREVIEW.arena` is false: Scrapyard and the Mode row show for everyone (offline); the release-note line is added. `unit: menu maps` expects the arena map for players.
- The minimap already draws every racer as a dot (round radar); no separate arena minimap was needed.
- **Not done:** online arena (WP5), item-weight tuning by arena rank and the pack-data match-length tuning, a tutorial mention, `docs/AI.md` section (bots are described in the WP3 section here), the low bot KO rate.

## KO rate tuning (v0.60.1)

The owner asked for the low KO rate to be fixed. Probe: `node scripts/run-ts.mjs scripts/probes/arenaKoRate.ts <koRace|lastStanding> <difficulty> <bots> <seconds> <seeds> [lives]` (code `src/debug/arenaKoMeasure.ts`; `ARENA_END=1` prints each racer at the end). Scrapyard, seeds 0..7, classes rotate with the seed, rng / grid seeds fixed.

**Baseline (0.60.0), 1 minute KO race, 8 seeds:**

| bots | difficulty | KOs / match | matches with a KO | median first KO |
|---|---|---|---|---|
| 5 | medium | 0.75 | 3 / 8 | 32.5 s |
| 7 | medium | 1.00 | 5 / 8 | 33.3 s |
| 5 | hard | 1.00 | 5 / 8 | 44.9 s |
| 7 | hard | 1.38 | 6 / 8 | 36.6 s |

Last car standing (6 bots, 3 lives, 4 seeds): medium 8.5 KOs and never over before the 6:00 cap; hard 11.3.

**Causes found** (bots were not the problem: they are within 30 m of another car 60-78 % of the time and within 60 m 90-97 %, and armed 75-90 % of the time):

1. **Not enough damage for the HP.** All bots together dealt only 250-400 HP a minute against 100+ HP cars with repair kits, and the damage is spread over many cars. A car rarely drops before a kit or a wreck of its own heals the field. Crashes are gentle by design.
2. **Item rolls by race position.** `TUNING.weapons.roll` is by position; in an arena there is no position. The bots sat on items they cannot use (the front mount: Grapple / Ram plate were mounted 36 % of the time, and a full front mount blocks a better box), on Boost and shields, and held Darts for a long time.
3. **Darts' 2.5 degree lock cone** is too narrow for a hunting bot (the gun rarely lines up); with a 6 degree cone Darts were fired about 10 times a match (2.6 before).
4. Not the cause: item density (14 boxes, 4 s respawn: the bots are armed most of the time), hunt range, the arena size.

**Tuning (arena only, nothing in a race changes):** `TUNING.arena.damageScale` 1.5 (every hit and crash costs 1.5 times the hit points: `CarHealth.scaleDamage`, once at match setup); `TUNING.arena.roll` (flat item weights through `GameContext.arenaRoll` in `rollItem`: Gatling, Seeker, Darts, Hornet up, Ram plate / Grapple / shields / Smoke down); `TUNING.ai.arena.dartConeDeg` 6, `hurtWeight` 0.7 (a hurt car is finished off), `huntNearM` 70.

**After, 1 minute KO race, 8 seeds:**

| bots | difficulty | KOs / match | matches with a KO | median first KO |
|---|---|---|---|---|
| 5 | medium | 3.25 | 8 / 8 | 22.1 s |
| 7 | medium | 4.00 | 8 / 8 | 17.9 s |
| 5 | hard | 3.13 | 8 / 8 | 22.4 s |
| 7 | hard | 3.88 | 8 / 8 | 19.6 s |

A damage scale of 2 gave 6 KOs a minute and a first KO at 7 s in some seeds: too much. Item weights and bot tweaks alone (scale 1) moved the rate only from about 0.9 to 1.0-2.1. Checks: `arena: KO rate` (four fixed seeds, 18..24 KOs since v0.62.1, 18..22 since v0.61.5, 13..17 before; quietest match at least 2, first KO inside 30 s), `unit: arena KO tuning`.

**Still open:** Last car standing with 6 bots and 3 lives still runs to the 6:00 cap in about half the matches (average end 338 s of 360): the last two or three cars fetch and flee more than they hunt. The front items and the powerslide are still unused by the bots. Online arena (WP5) waits.

## Endgame zone (v0.61.0)

**Why.** After the KO tuning, Last car standing (6 bots, 3 lives) still ran to the 6:00 cap in 4 of 8 seeds at medium and at hard: the last cars fetched, fled and wandered rather than met.

**Measured (probe `arenaKoRate.ts lastStanding <medium|hard> 6 360 8 3`, 8 seeds; ends in seconds):**

| | at the cap | median end | ends |
|---|---|---|---|
| medium, before | 4 / 8 | 360 s (270..360) | 270, 360, 360, 360, 222, 265, 360, 277 |
| hard, before | 4 / 8 | 316 s | 360, 273, 263, 360, 273, 223, 360, 360 |
| medium, zone | 0 / 8 | 251 s | 291, 293, 264, 295, 217, 195, 238, 233 |
| hard, zone | 1 / 8 | 261 s | 217, 205, 297, 360, 265, 238, 258, 265 |

(The one hard seed at the cap is a real duel of two cars with a life each. Wrecks by the zone: 1-2 a match at medium, 2 at hard, of about 17.)

**Design.** `src/arena/zone.ts` (pure): a circle round the middle of the arena. The whole floor is safe (radius 114, past the corners) until 90 s, warned 15 s before; then it shrinks linearly to radius 34 over 150 s (closed at 4:00, 2:00 before the cap). `TUNING.arena.zone` `{ startS, warnS, shrinkS, startR, endR, dps }`. A car outside loses `dps` 6 HP a second (times `damageScale` 1.5: a full car lasts 11 s), recorded as a "world" hit nobody is credited with (`CarHealth.outsideZone`, `RaceSession.stepArenaZone`): a wreck costs a life, no KO, a "world" kill-feed line; spawn protection saves a respawn. Last car standing only; a KO race has a clock.

- **Tried and dropped.** End radius 24 and 18: the last cars sit in a circle with no item boxes and only the blocked table, unarmed bots cannot hurt each other and the match stalls (hard seeds 3 and 5 at the cap). 34 holds the two item rows (radius 30). Starting at 75 s with a 135 s shrink was no better than 90 / 150.
- **Bots** (`ArenaBrain.decideNow`, `BotRaceView.arenaZone`, told from `startS` on): enemies, boxes and kits outside the radius the zone will have in `TUNING.ai.arena.circleLeadS` (3 s) minus `circleMarginM` (6 m) are not worth a trip; a bot outside that radius drops its errand and drives to a free spot well inside (`retreatIntoZone`). A respawn is on the ring road, outside a closed zone: 2 s of protection and a spawn that faces in.
- **HUD:** the minimap (round radar and square map) tints the outside red and draws the ring (`Minimap.setZone`, from `ArenaHud.zone`); the hazard plate under the top bar says ZONE CLOSING IN 12 / ZONE CLOSING 90s / OUTSIDE THE ZONE (red pulse) (`zoneWarningText`, `RaceSession.arenaZoneFrame`). No new sound.
- **Checks:** `unit: arena zone maths / words / in the match`, `arena: zone ... end well before the cap` (four fixed medium seeds; since v0.61.5: at most one longer than 320 s, 60..68 KOs, 0..6 zone wrecks) and `arena: zone ... costs nothing before it closes in` (idle externals lose nothing before the zone reaches the ring road, then lose a life each, no KO credit). The probe takes `ARENA_END=1` (end state) and `ARENA_TRACE=<s>` (every 10 s).
- **WP5 (online arena) note:** the zone is computed from the match clock alone, so the server can run it and a replica can draw it from `raceTime`; the only wire needs are the zone numbers (or the tuning) in the arena snapshot block and the "world" kill cause, which already exists. `ArenaHud.zone` is data a client can rebuild.

## Stuck bots and the zone (v0.61.5)

Bots remember what they backed away from and plan round it (`ArenaBrain.startRecovery`, `TUNING.ai.arena.block*` / `repeat*` / `noProgress*`), and roam and flee goals stay inside the safe zone. Measured before -> after, 6 bots, 40 seeds each (`runKoMatch`):

| | medium | hard |
|---|---|---|
| KOs per 1 minute KO race | 4.0 -> 4.5 | 4.0 -> 4.4 |
| Last car standing, average end | 258 -> 247 s | 259 -> 240 s |
| ... at the 6:00 cap | 2 -> 3 of 40 | 2 -> 1 of 40 |
| ... wrecks by the zone per match | 1.7 -> 1.1 | 1.6 -> 0.9 |

**Still open:** a bot crosswise in the 5 m gap of the L-shaped container corner near (-31, 34.7) can wiggle for up to 35 s; the fix is probably a wider gap in `maps/scrapyardArena.ts`.

## Spectating and zone sound (v0.61.1)

- **Spectator bar:** in an arena the title reads `SPECTATING NAME · 2ND · LIVES ●●○ · KO 4` (a KO race: `· 1ST · KO 7`), the arena block's own words (`ui/hud/spectateText.ts` over `arenaBoardText`, `SpectateBanner.arena`). Checked for other lap / race-position readouts in an arena: the Tab scoreboard already reads Lives / Deaths, the pause menu, nametags and the sector / overview readouts show none (grand maps only), the lap toast needs a lap.
- **Zone sound** (synthesised, `sfx/recipes/ui.ts`, cues `zoneWarn` / `zoneClose` / `zoneAlarm`, pre-rendered with the other cues, listed in the audio lab "Race flow"): `RaceAudio.updateZone` plays the warning when ZONE CLOSING IN starts, the horn when the shrink starts, and an alarm pulse every 0.9 s while the viewed car is outside (the HUD's `outsideM`, the damage tick's own test, so it stops the moment the car is back in). The effects bus ducks with the pause menu. Nothing runs in the sim or the server.
- The zone plate hides while the pause menu is up (it sat over the PAUSED title).
