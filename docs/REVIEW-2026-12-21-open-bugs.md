# Open bugs and loose ends: review of 2026-12-21

State when written: main is at **v0.61.3** (`0f412c5`, merge of #83). CI is green, and the Pages client and Fly server are on 0.61.3.
This review covers the top 5 roadmap work that landed between `2cf92c7` and `0f412c5`:
- Grand Prix
- battle arena
- upgrades and cash
- rumble
- kill cam removal

It was a code-reading review by three reviewers, with each headline finding checked against the code.
**Update (v0.61.4, branch `claude/open-bugs-review-fixes`):** all six bugs below are fixed, the same-tick double wreck as a draw. Also fixed:
- Restart after a finished arena match kept the old rules and ended the new match at once.
- The results Upgrades button left the online lobby, and opened the default car instead of the raced one.
- Last car standing with 0 bots did not end when the player ran out of lives.
- World-hazard warnings showed over the results and the pause menu.
- "You is the last car standing", and the lap-race place on the arena finish banner.

Checked and not bugs: online races paying cash (planned), the stale Cash panel balance (you cannot return to the results), `onBuy` buying for the wrong class, the medium / hard bot tune (inside the tested tolerance).
Still open: the other suspicions and loose ends below.

## Bugs to fix (players can hit these)

1. **Restart pays no cash.**
   - Where: `App.raceStartedAt` is set only in `startRace` (`src/app/App.ts` ~1107) and `beginOnlineRace` (~1851).
   - An offline Restart on the same map goes through `App.restartInPlace` (~1559) and keeps the old value.
   - Cash is keyed `race:<mapId>:<startedAt>` / `arena:<mapId>:<startedAt>` (`App.ts` ~1299), and `awardCash` (`src/app/Progress.ts` ~111) returns the stored receipt for a repeated key.
   - Result: the second finish pays nothing, and the Cash panel shows the first race's lines.
   - Fix: set `this.raceStartedAt = Date.now()` in `restartInPlace` after a successful reset.
   - Cups are not affected (cup results have no Restart, and cups score by race index).

2. **Play again on a finished cup ignores its Stock / Upgrades choice.**
   - Where: `src/ui/menu/MenuUi.ts` ~1956 calls `app.startCup(result.cup.run.cupId)` with no second argument.
   - `App.startCup(cupId, upgrades = this._settings.upgrades)` (`App.ts` ~1020) then falls back to the setting.
   - Result: replaying a Stock cup runs it upgraded (tuned bots, and the record goes under the upgraded key, not `:stock`).
   - Fix: pass the finished run's own choice (`cupUpgrades(run)`).
   - Note: upgrades ARE public. `FEATURE_PREVIEW.upgrades = false` means "not preview-gated", and `featureVisible` returns `!flag || debug`.

3. **END RACE in a Last car standing arena gives a wrong headline.**
   - Where: `RaceSession.endRace` (`src/race/RaceSession.ts` ~4200) calls `finishRace` directly, so `ArenaRules.endTick` stays -1.
   - `decidedByCap()` (`src/arena/arenaRules.ts` ~140) needs `endTick >= 0`, so `arenaHeadline` (`src/ui/menu/arenaResultsModel.ts` ~44) says "X is the last car standing" while several cars are alive.
   - Wrecks during the finish delay also still change lives and ranks.
   - Fix: when `this.arena` is set, end the rules too (for example `rules.end(tick)`) and add a headline for a match ended early.

4. **The last two cars wrecking on the same tick crowns a winner who is out.**
   - Where: `ArenaRules.onWreck` runs per victim in `drainPass`, and `done()` runs later in `checkFinish`.
   - With both out at an equal `outTick`, `aliveCount()` is 0. `arenaOrder` ranks them by KOs, then by index, and the headline names one of them "last car standing".
   - Fix: treat equal `outTick` as a draw (or break the tie by health at the wreck) and say so in the headline.

5. **Debug-only: arena maps are accepted online on a `--debug` server and in netsim rigs.**
   - Where: `lobbyMapAllowed` (`src/server/GameServer.ts` ~67) accepts any dev map, `arena-test` included.
   - Clients then get no arena HUD or rules.
   - Fix: reject any map with `arena` set.
   - Extend `unit: arena online stays closed` (`src/debug/unitChecksArenaHud.ts` ~141) to every map with `getMap(id)?.arena`, `DEV_MAPS` included.

6. **Touch HUD at 1024x768: the speed readout overlaps the BACK and item buttons, in every race.**
   - Look at `src/ui/hud/hudLayout.ts`, `Hud.setLayout`, `src/input/TouchControls.ts` and `TUNING.input.touch`.
   - Keep 667x375, 740x360, 844x390 and 932x430 working.

## Suspicions (not confirmed, check first)

- **Online races pay cash** (`App.ts` ~1640 calls `payRace` online), but upgrades never apply online (WP6e is deferred). Is this intended?
- **The Cash panel balance is stale** after you buy parts via its Upgrades button and come back: the receipt stores the balance at award time.
- **`onBuy` uses `garageDraft?.classId ?? settings.carClass`.** From race-setup Customize, the session car can differ from the default car: do the parts go to the wrong class?
- **Cup records are keyed by cup and difficulty, not by bot count**, so a 0-bot cup shares a record with a 7-bot cup.
- **Scroll cues (`src/ui/menu/scrollCue.ts`) only refresh on render / resize / scroll.** There is no ResizeObserver, so content that grows later (images, fonts) can leave "MORE" stale.
- **Cup scoring gives a DNF `bestPos` credit** (`Math.min(bestPos, st.position)`).
- **Arena:**
  - Respawns (`arenaTeleport`, `spawnFor`) ignore the zone. Late in a match the ring spawns sit outside it (by design: 2 s protection, but a wreck-respawn-wreck sink).
  - Zone damage is scaled by class armour.
  - A 0-bot Last car standing match can only end at the 360 s cap.
- **Medium and hard bots get a 1/1/1/1 tune** (+1% grip) while the drift tables are baked for stock: check the drift-table unit tolerance.
- **Rumble:** `padKey` may name the old pad after a replug (the effects are short, so this is low risk).
- **Multi-tab localStorage:** `Progress` read-modify-write can lose a purchase.

## Loose ends from the roadmap

- Rumble still needs a test on a real pad.
- Cup cash amounts are first guesses.
- Arena bots don't use front items or the powerslide.
- `branchNet` and `lossyLink` netsim sections have each failed once on a disturbed host and passed on replay (flaky?).
- Deferred:
  - online arena (WP5: the zone is a pure function of the race clock);
  - online upgrades (WP6e, `PROTOCOL_VERSION` 15).

## Housekeeping state

- All merged worktrees were removed on 2026-12-21.
- Kept: `.claude/worktrees/agent-a0d7a5209ebde8821` (branch `worktree-agent-a0d7a5209ebde8821`). It holds 6 bot-debugging probe scripts (`scripts/probes/aiDnfScan.ts`, `aiDnfTrace.ts`, `aiJamLook.ts`, `aiParkedPass.ts`, `aiTacticsPeek.ts`, `arcPoints.ts`) that never reached main. Land them or drop them.
- Local branch `pr60` is a fetched copy of the old kill-cam PR, safe to delete.
- 31 remote branches on GitHub are all merged into main (`feat/course-progress` landed as #56). Deleting them is still pending the user's OK.

## House rules for the fix PR (see CLAUDE.md)

- Bump the `package.json` version (patch for these fixes).
- Add a `fixes` line in `src/ui/menu/releaseNotes.ts` under today's entry, and set its `version`.
- Add a `unit:` check or scenario for each fix.
- Run the full `npm run sim` and `npm run netsim` (not filtered) before merging, and say so in the PR.
- Merge only with the user's explicit yes.
