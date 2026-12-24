# Adversarial review of racing-game, 2026-12-24

Version reviewed: `origin/main` at `6e2c05c` (v0.62.4). Nine Opus 5.6 reviewers, one per area. File paths are relative to the repo.

**How each item was checked** (last column or tag):
- **re-run**: the lead re-ran the probe, or ran a stricter one, and got the bug.
- **read**: the lead confirmed the code path by reading; the reviewer ran it.
- **reviewer**: only the reviewer checked it.

**Update (v0.62.5, branch `fix-review-highs`):** H1 to H7 are fixed, each with a check that fails without its fix (named under the bug). The medium and low
findings are still open.

Baseline on the same commit: typecheck, lint, client and server builds pass; `sim` 1480/1480; `netsim` 81/81.

---

## High

### H1. The 0.62.1 landing fix lets cars fall through the road (re-run, stricter)
- `src/vehicle/Car.ts:1064-1073` (`setGuarded` / `applyCollideMask`), called at `:958`; `src/vehicle/RaycastVehicle.ts:932`.
- The guard takes the ground out of the chassis collision mask. When it is put back, Havok sometimes reports no ground contact again; the car sinks through the one-sided road mesh and keeps falling.
- 22,170 identical run-off launches on six maps: **21 cars under the ground on main, 0 on the commit before the fix** (`6e63502`).
- Nothing catches it: no kill plane, no wreck. R recovers.
- Fix: remove and re-add the body when the mask gets the ground back (reviewer: 0 falls, all 10 `landing:` checks pass; cost and prediction replay not checked). Add a kill plane as a safety net.
- **Fixed.** Removing and re-adding the body also re-fired item and boost triggers, so the car swaps to a second identical collision box instead, and only when its body is about to touch the ground. Cars under the ground before and after: 21 and 0 of the 22,170 run-off launches, 5,598 and 0 of 15,552 rolling landings on twelve maps. The five-boroughs pack race got a new seed: about a quarter of all seeds fail it with and without the fix (42 and 39 of 144), and the old one now does. A car under the terrain for any other reason is put back on the road. Checks: `ground:`.

### H2. Locked Seeker and Tail-gunner explode 0.12 s after launch on road below height 0 (re-run)
- `src/weapons/HomingMissile.ts:246` and `:309-312` use 0 as the ground for a locked missile.
- About 32% of the lap on Pinewood Ridge and Sunset Canyon. Hits there: 2 of 18-22. Above 0: 41-48 of 42-48.
- Fix: always use `track.heightAt(pos)`.
- **Fixed.** Hits below 0 on both maps, Seeker and Tail-gunner: 8 of 82 before, 80 of 82 after; the other two hit a parked car in between. Check: `weapons:lockedBelowZero`.

### H3. In arenas, almost every Skyhammer targets racer 0, the player when offline (re-run, new seeds)
- `src/race/RaceSession.ts:3387` (`racePosition`) and `:3431`; `src/weapons/Skyhammer.ts:41`; `src/race/RaceManager.ts:283` returns early without a course, so everyone's progress is 0 and ties fall to the lowest index.
- 31 of 35 Skyhammers aimed at racer 0 and 4 at racer 1 in 8 fresh matches. `docs/PLAN-v40-battle-arena.md` says the rank comes from the arena score.
- Fix: use `arena.ranks()` for the position in an arena, in both places, with a fair tie-break.
- **Fixed.** Level racers share a place and the nearest of them is the target. The same 8 matches: 5 of 30 at racer 0. The bots' "good Seeker shot" rule had the same bias and no longer looks at places in an arena. Checks: `arena: Skyhammer`, `unit: arena standings`, `unit: skyhammer target pick`.

### H4. Enter / pad A on the offline results opens the garage instead of the next race (read, browser log checked)
- `src/ui/menu/MenuUi.ts:1950` has no `data-autofocus`; focus falls to "Upgrades" (`src/ui/menu/cashPanel.ts:81`).
- Holding Space as the results appear does the same. It also cancels the next-race countdown.
- Fix: autofocus the primary button, and give the keyboard the 800 ms guard the pad has (`:2286`).
- **Fixed.** Checks: `unit: results`.

### H5. Restart or Quit after crossing the line loses that race's record and cash (read)
- `src/app/App.ts:1209-1221`: both are saved only in `session.onFinished`, when all bots are done or after 150 s + 4 s.
- Fix: save the record when the own car finishes; settle cash and cup points before Restart / Quit.
- **Fixed** for Restart, Quit and Leave cup offline. Restarting a cup race keeps the record and cash, and leaves the points to the new run. Not covered: closing the tab, and leaving an online race before its result. Checks: `unit: leaving a finished race`, `race end: leaving`.

### H6. Iron Gorge: cars drive off the edge of the world (re-run)
- `src/track/Boundary.ts:76,99-102`; `src/maps/ironGorge.ts:884`. 340 m of wall (lap about 2116-2402 m) stands up to 3.9 m past the last ground.
- A car running wide at 130 km/h fell about 2 km in 20 s. The reviewer saw 4 bots fall in 10 ordinary races.
- Fix: also block the outermost nodes inside the terrain square.
- **Fixed.** Of 24 maps, only Iron Gorge's wall moved. Checks: `ground: Iron Gorge`, `ground: every map's wall`, `unit: boundary wall at the edge`.

### H7. Homing missiles pass through close cars (re-run)
- `src/weapons/HomingMissile.ts:300-306`: no car hits until `armTime` (0.12-0.15 s).
- At 40 m/s a Tail-gunner passes through a chaser up to 16 m behind. Seeker: up to 10 m from standstill. Hornet: all six rockets miss at 5-9 m from standstill.
- Fix: test cars from launch; keep `armTime` for scenery (the owner is already skipped).
- **Fixed.** Checks: `weapons:homingPointBlank`, `weapons:homingPastNeighbour`.

---

## Medium

| # | Bug | Where | Checked |
|---|---|---|---|
| M1 | CI's gate passes with 11 injected bugs at once (anyone can start the race, one lap too many, gates skipped, no cash, origin check off...). A push to main deploys on that gate; nothing enforces the local full run | `.github/workflows/ci.yml:55-58` | re-run |
| M2 | Online, your car drives about 2 m past the centre of a dropped Barrier before being pulled back: the client has no body for it | `src/race/RaceSession.ts:6174`, `:6269` | re-run |
| M3 | Online, your car jumps about 8 m back in one frame at the finish (120 ms ping) | `src/race/RaceSession.ts:5642` | re-run |
| M4 | One ping held up 300 ms or more on the way to the server can throw the client clock up to 14 ticks ahead; cars leap | `src/net/NetClient.ts:792-796` | re-run |
| M5 | A page frozen well over 6 s closes its own healthy connection (the server allows 20 s). Node only; not tested in a browser. My run: 7 s survived, 12 s dropped | `src/net/NetClient.ts:813` | re-run |
| M6 | No race music for the whole race after Restart from the results | `src/audio/AppAudio.ts:115-124`, `src/audio/RaceAudio.ts:652` | re-run |
| M7 | Moving between displays with different pixel ratios, or browser zoom, renders the race at 4x or 0.25x the pixels until reload | `src/effects/RenderScale.ts:8-16` | re-run |
| M8 | Dart rockets can explode past the target's centre: wrong side, goes through the matching shield, pushes the wrong way (10-46 of 85) | `src/weapons/DartRocket.ts:61-64` | re-run |
| M9 | Smoke often fails against a Skyhammer on a moving car, though the tutorial and notes promise it. Owner's choice: fix or reword | `src/weapons/SkyMissile.ts:136` | re-run |
| M10 | A Barrier dropped with a car on your bumper appears inside it and does nothing | `src/weapons/deploy.ts:29-50` | re-run |
| M11 | Iron Gorge: the lap-2 quarry wall switches on over cars in the lane (24 of 24 lost 34-55 health), and can trap them | `src/race/PhaseRuntime.ts:315-320` | re-run |
| M12 | Long Haul, and one stretch of Frostline Pass: cars fly over the boundary wall and end up outside | `src/track/TrackBuilder.ts:971` | re-run |
| M13 | A harpooned bot steers hard whatever the road does. Iron Gorge, new seeds: 11 of 25 left the road, 0 of 23 with it off; no extra wrecks. Reviewer had this as High | `src/ai/Combat.ts:1233-1236`, `src/ai/BotDriver.ts:369` | re-run |
| M14 | Bots notice a missed gate only at the next one; "back up to the gate" needs 60 m, and gates are hundreds of metres apart | `src/race/RaceManager.ts:338`, `src/ai/Recovery.ts:495` | read |
| M15 | Closing the pause menu with pad B also fires the rear item | `src/ui/menu/MenuUi.ts:2158` | read |
| M16 | Home updater killed during a bad update never recovers: later runs say "nothing to update" and exit 0 | `deploy/home/update.sh:45-49` | re-run (simulated Docker) |
| M17 | `/healthz` always answers ok, so a server that cannot start a race passes CI, Fly and the updater | `src/server/wsServer.ts:306-316` | read |
| M18 | Best lap, cash amount, cash payment and record saving have no effective check | `src/race/RaceManager.ts:406`, `src/app/raceCash.ts:37`, `src/app/App.ts:1219,1299` | re-run: unit checks, full `sim` (1480/1480) and `netsim` (81/81) all pass with these four bugs in |
| M19 | Ctrl fires and W is throttle: Ctrl+W should close the tab on Windows / Linux. Not tested | `src/input/bindings.ts:37,42` | read |
| M20 | If the client uses the home server, a protocol change breaks online play until that server updates. Depends on your `VITE_GAME_SERVER` | `.github/workflows/ci.yml:106-110` | reviewer |
| M21 | A bot stopped in shallow water waits up to 25 s before resetting (1 case in 57 races) | `src/ai/Recovery.ts:377-386` | read |

---

## Low

**Race and weapons**
- A wreck's explosion loses its owner when the kill came one tick earlier: no KO, cash or Takedown heal (`RaceSession.ts:2891`). Re-run.
- Last car standing at the time cap: health 4 s after the end can flip the winner (`RaceSession.ts:4311-4348`). Re-run.
- An item box that returns under a parked car is never collected (`PickupBox.ts:261-264`). Re-run.
- Sinking a car in your ice hole shows as your kill but gives no KO (`RaceSession.ts:2799`); the docs disagree on which is right. Read.
- The Grapple's end-of-cable ram hits the car aimed at, not the one hooked (`grappleItem.ts:276-278`). Re-run.
- The Grapple cable hit counts from the opposite side (`grappleItem.ts:324-328`). Re-run.
- Locks pick finished cars (re-run) and cars on another road level (reviewer) (`locks.ts:51-63`).

**Bots**
- Arena bots fire Darts into walls: 35% without line of sight (`Combat.ts:679-694`). Read.
- A bot already in the first half of an occupied crossing is told to stop there (`worldHazards.ts:56-71`). Read.
- Item buttons stay held during a rejoin (`BotDriver.ts:295-341`). Reviewer.
- The "3 s after a respawn" Boost window waits for the first Boost (`Combat.ts:1001`). Reviewer.
- Tactics uses the main road's width on a branch (`Tactics.ts:483`). Reviewer.
- Arena bots can wait 11-16 s at the crane (`ArenaBrain.ts:372`). A 16.2 s stand showed in my re-run; cause not traced.

(Six open findings about the server's limits and the deploy setup are left out here, because this repository is public.)

**Online and server**
- If the host leaves mid-race, the new host cannot use END RACE (`App.ts:1904`). Re-run.

**Menus, HUD and input**
- Pressing Enter twice on Start race cancels the load (`MenuUi.ts:2205`). Browser log checked.
- HUD key prompts stay wrong after rebinding (`Hud.ts:1464-1477` and five more). Read.
- A replugged non-standard pad is trusted at once (`padGate.ts:38-42`). Read.
- One invalid setting resets all settings (`Settings.ts:163-168`). Reviewer.
- With storage full, cash shows as paid but is not saved (`Progress.ts:83-87`). Read.

**Graphics and audio**
- Most explosion smoke puffs appear at the map origin (`Debris.ts:181-184`). Re-run.
- Boulders and rubble lose their material after a mid-race graphics change (`RockfallFx.ts:92`, `PhaseRuntime.ts:291`). Re-run.
- Shadows turned on mid-race: cars cast but never receive them (`Environment.ts:615-621`). Re-run.
- One water depth map leaks per live graphics change, until the race ends (`Water.ts:661`). Read.
- The ambience never starts if audio is suspended when loading ends (`AmbiencePlayer.ts:106`). Read.
- Motion-blur culling is lost after a live graphics change (`RaceSession.ts:2340-2345`). Read, not run.
- The results sting can play after you have left the results (`MusicPlayer.ts:286-305`). Read, not run.

**Deploy and tests**
- The updater can report success when nothing changed, because `set -e` is off inside `if` (`update.sh:40-43,63`). Read; shell behaviour re-run.
- One failed health window blocks a good image until the next push (`update.sh:54-58,71`). Read.
- 23 suites never run in CI because their names lack "unit" (`budgetChecks.ts:172`, `unitChecksAiForks.ts:252-263`, `unitChecksShadowCulling.ts:41`). Read.
- Checks that cannot fail (`netScenarios.ts:6823-6827`) or pass when the setup never happened (`perkScenarios.ts:386-389`). Read.

---

## Attacked and held
- **Server:** malformed, oversized and hostile messages caused no crash; no seat stealing, race cheating or lobby lock-up found.
- **Untrusted text:** no script injection through names, chat or avatars.
- **Bots:** 48 full races on 12 maps with no crash, NaN or DNF. Difficulty order is right on every map and class tested.
- **Determinism:** same seed, same race in a fresh session. An in-place restart drifts very slightly.
- **Map data:** grid slots, gates, respawns, items and pads checked on 14 maps.

## Not covered
- Real GPUs, phones, gamepads, Safari, Firefox, Windows. Most work was headless; only the menus ran in Chrome.
- Real Docker, systemd, Fly, Cloudflare or GitHub Actions.
- WebGPU device loss, asset licences, long play sessions in one page.
- Findings fixed in reviewers' copies were not run against the full suites.
