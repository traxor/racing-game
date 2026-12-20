# Roadmap: the top 5 features (2026-12-20)

Five features, planned at the same time and reviewed together. This file is the joint decision record. **Where it differs from
a feature plan, this file wins.**

| Feature | Plan | Session |
|---|---|---|
| Gamepad rumble | `docs/PLAN-v41-rumble.md` | rumble |
| Upgrades (v37 WP6) | `docs/PLAN-v37-wp6-upgrades.md` (supersedes the upgrade parts of PLAN-v37) | upgrades |
| Kill cam + highlights | `docs/PLAN-v38-kill-cam.md` | kill-cam |
| Grand Prix (cups) | `docs/PLAN-v39-grand-prix.md` | grand-prix |
| Battle arena | `docs/PLAN-v40-battle-arena.md` | arena |

## 1. Order (waves)

Wave 1 starts now, with all five in parallel. Each wave-1 step was chosen to touch as few of the shared files as possible.

| Wave | Rumble | Upgrades | Kill cam | Grand Prix | Arena |
|---|---|---|---|---|---|
| **1** | WP1-WP4 (whole feature, 1-2 PRs) | WP6a tune core, then WP6b cash + results Cash panel (**defines the results side column, see 3.2**) | WP1 pure core + WP2 recorder (one PR, nothing visible), then WP3 offline kill cam | WP1 pure model + WP2 App series flow | WP1 rules + plumbing + `noCourse` spike + `arena-test`, then WP2 Scrapyard |
| **2** (after 6b merges) | done | WP6d offline bots + setup toggle, WP6c Upgrades tab | WP5 highlights reel (in the side column), WP4 online (client only), WP6 polish | WP3 screens, WP4 podium, WP5 tuning | WP3 bots (the long one), WP4 HUD + results |
| **3** (online, one at a time) | | WP6e online, **bumps `PROTOCOL_VERSION` to 15** | | WP6 online cup: **deferred**, decide after wave 2 | WP5 online (`caps.arena`), WP6 polish |

Why this order:
- Rumble is small and self-contained. It lands first, so the kill cam can mute it.
- Upgrades 6b is the first PR that changes the results screen, so it builds the shared side column (3.2). The kill cam reel, the
  GP points panel and the arena columns are added to it later.
- The arena is the longest job (its bots are L), so it starts at once. Its WP1 spike decides early whether `noCourse` works.
- Online changes to `protocol.ts` / `GameServer.ts` go **one feature at a time** in wave 3 (upgrades, then arena), never in parallel.

## 2. Product decisions (the open questions, answered)

The owner can overturn any of these. Until then, build to them.

**Rumble:** default `high` (it only plays with a pad connected); the item-fire tick is off; a missile lock rumbles, weaker than
the Skyhammer; no phone vibration.

**Upgrades:** one shared wallet with stages bought per class; offline race setup shows "Upgrades: on / stock", default **on**
offline; the online lobby defaults to **stock** (decided 2026-12-18); stock races still pay cash; the earnings and cost numbers are
a first guess, tuned after playtests; WP6e bumps `PROTOCOL_VERSION` to 15 (a stale client would mispredict a tuned car).

**Kill cam:** it fills the whole wreck window: the replay lasts exactly as long as the respawn wait (`TUNING.damage.wreckSeconds`), which may be raised from 2 s (owner's call, 2026-12-20) so the replay has room; the wait is the same with the kill cam on or off and offline and online (it is a game rule, not a view setting). **No skip** (no `skipReplay` action or prompt). The cut is a
white flash (no new post pass); only the player's own wrecks; at most one kill cam per 5 s; default off on phones until measured;
no saving or sharing of clips; online results keep the 8 s return to the lobby and show the best clip only.

**Grand Prix:** the normal seeded grid (no reverse grid); all four cups open from the start; the car class is locked for a cup
(chosen at the start); upgrades bought between cup races apply (it is single player); cash is paid per race as usual, plus a cup
bonus through `awardCash("cup:<runId>")` once upgrades exist; the **online cup is deferred** until after wave 2.

**Arena:** 3 lives, KO race 3:00, a Last car standing cap of 6:00 with the tie-break (no shrinking zone); upgrades follow the
race's `upgrades` flag like any race; no records; one map (Scrapyard) at launch; the next race after an arena is the next arena
map in order (a rematch while there is one).

## 3. Shared contracts (agreed before anyone codes)

### 3.1 `RaceSetup` (`src/app/AppState.ts`): separate optional fields, never one overloaded field
- `gameMode?: "race" | "lastStanding" | "koRace"`, owned by the arena (absent = `"race"`); plus `arena?: { lives; durationS }`.
- `cup?: CupRun`, owned by the Grand Prix.
- `upgrades?: boolean`, owned by upgrades WP6d (absent = stock).
- A cup is always `gameMode` race. The kill cam adds nothing to `RaceSetup`.

### 3.2 Results screen: one side column, owned by upgrades WP6b
WP6b adds a right-hand column to the results screen. It is an ordered list of panels: a small `ResultsPanel` view contract with
`id`, `order` and `render(result)`. The Cash panel is the first entry. The others go into the same list:
- Kill cam WP5: the highlight reel panel. Order 10, so it sits above the Cash panel.
- Grand Prix WP3: the cup points panel. Order 20.
- Upgrades: Cash. Order 30.

The arena swaps the **main table's columns** through a column set keyed by `gameMode` (arena WP4). The GP keeps the race columns.
Until 6b has merged, nobody else changes the results layout.

### 3.3 Wreck hook in `RaceSession` (the kill cam and the arena both need it)
```ts
// RaceSession: called once per resolved wreck, in drainPass, right after resolveKill (sim-side, deterministic).
onWreckResolved(listener: (e: ResolvedWreck) => void): () => void   // returns unsubscribe
interface ResolvedWreck { tick: number; victim: number; killer: number | -1; cause: KillCause; item?: ItemId }
```
Whichever of the two lands first adds it exactly like this. The other rebases and subscribes. `resolveKill`'s signature does not change.
The arena's rules subscribe on the sim side. The kill cam / highlights only record presentation from it and never change sim state.

### 3.4 Rumble mute
The rumble driver exposes `setActive(on)`. The App is the only caller, and it derives `active` from the race state plus
`killCamPlaying` (a getter the kill cam adds to `RaceSession`). The kill cam never talks to the rumble driver directly. Replays
and ghost effects never reach the rumble sink: rumble hooks the live damage / impact paths only, not the effect pool entry points.

### 3.5 Cash hook
`App.awardCash(key, lines): CashReceipt`, idempotent per key, as described in the upgrades plan. Keys: `race:<mapId>:<startedAt>`,
`cup:<runId>`, `arena:<runId>`. `raceEarnings(input)` takes `gameMode`. An arena race pays the KO and damage lines plus a
placement line by arena standing.

### 3.6 `UserSettings`
Each feature adds its own optional field with its own sanitizer: `vibration`, `killCam`, `highlights`, and (arena) the last used
mode, lives and time. There is no settings version bump. Progress (cash, stages) and cup runs live in their own stores, not in
`UserSettings`.

### 3.7 Unfinished features stay hidden from players (every PR must be shippable on its own)
Any step can merge to main and deploy by itself, so a player never meets a half-built feature:
- **New modes (Grand Prix, battle arena):** their menu entries (a Grand Prix button / cup picker, a game mode picker, arena maps in the
  track rail, the arena maps in `MAPS`) show **only in debug mode** (`app.debug`, the same switch as `DEV_MAPS`) until the feature's last
  offline step is merged. Use one flag per feature in one place, e.g. `FEATURE_PREVIEW = { grandPrix: true, arena: true }` in
  `src/app/featurePreview.ts` with `featureVisible(id, debug)`: `true` = debug only, `false` = for everyone. The PR that finishes the feature
  (GP WP5, arena WP4/WP6) flips its entry to `false`, and adds the player release-note line. Online parts follow the same rule (the
  lobby's mode picker hidden unless debug) until their online step lands.
- **Features inside a race (kill cam, rumble, upgrades):** these ship behind their own setting. A step whose part is not playable yet
  (e.g. the upgrades shop before cash exists) keeps its menu entry debug-only by the same flag (`upgrades`, `killCamHighlights`).
- **Release notes:** a debug-only step adds no player line (only the entry's `version`); the line comes with the PR that shows it.
- **Checks:** a `unit:` check that every `FEATURE_PREVIEW` entry hides its entry outside debug, and that the menu lists no arena map
  without debug while `arena` is `true`.

## 4. Working rules for the parallel sessions

- **Own branch and worktree per session.** One PR per step listed in the waves table. **Never merge**: the owner (or the coordinating
  session, with the owner's yes) merges.
- **Plans:** copy your feature plan from the main checkout (`/Users/hilda/src/racing-game/docs/`) into your worktree, and commit it with
  your first PR. This roadmap stays with the coordinator.
- **Hot files** (`RaceSession.ts`, `App.ts`, `AppState.ts`, `MenuUi.ts`, results views, `raceSetup*`, `tuning.ts`, `Settings.ts`, `Hud.ts`,
  `protocol.ts`, `GameServer.ts`, `releaseNotes.ts`, `package.json`): keep the edits small and in one place. Put logic in new files.
  Append your own `TUNING` block; do not reorder.
- **Version and release notes:** a minor bump for a player-visible step, a patch for one that is not. Before the PR is merged, rebase on
  `main`, redo the bump from main's version, and put your line in the newest entry (today's).
- **Full suites, one at a time:** iterate on filtered runs (`npm run sim -- <filter>`). The whole `npm run sim` and `npm run netsim`
  (required before a merge, CLAUDE.md) use every core and the wall clock, so take the machine-wide lock first:
  `L=$(git rev-parse --git-common-dir)/fullsuite.lock; until mkdir "$L" 2>/dev/null; do sleep 30; done; npm run sim; npm run netsim; rmdir "$L"`.
  Always remove the lock, also after a failure.
- **Dev server ports** for browser checks: rumble 5181, upgrades 5182, kill cam 5183, grand prix 5184, arena 5185
  (`npm run dev -- --port <p> --strictPort`). Netsim picks its own ports.
- Do not loosen sim / netsim checks: find the cause (see the project memory rule).
- When a step's PR is open, stop and report. The coordinator reviews, verifies in the browser and starts the next step.
