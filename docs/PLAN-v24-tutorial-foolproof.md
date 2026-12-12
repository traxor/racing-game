# Plan v24: a fool-proof tutorial

Goal: no player action can make a tutorial step impossible or fail it by accident. A step ends in one of two ways only:
the player did the thing, or the player chose to skip it. Version: minor bump (player-visible).

## What is wrong today (found in the code)

| # | Player report | Cause |
|---|---|---|
| 1 | The item is used up before the card appears | Nothing stops the fire buttons between the item box and the card. `startStep` re-gives only when `!hasItem`, and `hasItem` ignores charges (`RaceSession.makeTutorialHost`): a half-used Darts / Chain shot / Grapple / Flares / Gatling / Boost / Smoke is not refilled. Two more windows after that check: the 0.25 s ease-out, and up to 4 s of `freezeOn: "missileWarning"` (Flares, Smoke). |
| 2 | After a reset the item is gone | R / pad Y and a wreck respawn go to the last checkpoint (`resetToTrack`) and the director is never told: the objective keeps running with an empty mount. Only the director's own retry re-runs `startStep`, and that has the charge gap of row 1. Dummies and dropped hazards are not restored on a retry either. |
| 3 | A press card can only be left by firing | Enter works only on `confirm` cards (`TutorialOverlay.onKey` checks `confirmReady`), Space (Drift) only on `confirm` gates (`gates.ts`). The gate press is latched into the first tick, so Darts / Chain shot / Grapple fire wherever the car points. |
| 4 | The Rear guard step misses | `rearGuard` has `rookieFire: "darts"` (unguided), one volley, `timeoutS: 6`, then "pass anyway". |
| 5 | (same family) | Six item steps have no retry at all (Gatling, Tail-gunner, Ram plate, Boost: one miss = pass anyway). The Rookie steps (oil, spikes, mine, barrier, flares, smoke) time out 6-7 s after the card, whether or not the player has pressed anything. |

## Design

### 1. One "attempt" per step, one way to restart it

A new director routine `beginAttempt(step)` replaces the scattered give / setup code, and runs at the first start and at
every restart:

- **Fresh item, always.** `host.giveItem` unconditionally (a fresh mount = full charges, heat 0). `hasItem` is dropped
  from the host.
- **Fresh targets.** New `host.resetTargets()`: parked dummies repaired and back on their spots, the player's own
  hazards / barrier / projectiles / tethers / smoke cleared, the Rookie repaired and put back behind the player
  (follow mode) or left parked.
- **Fresh player.** Oily tyres, punctures and chain wrap cleared; health topped up to at least 50% (except the
  `damage` / `repair` steps, which set their own).

`restartAttempt(reason)` = fade, teleport to the step's start point, `beginAttempt`, card again. It is called for:

- an objective failure (today's retry),
- **a player reset (R / pad Y / touch RESET) during a step**: new `TutorialDirector.onPlayerReset()`; the session calls it
  instead of `resetToTrack` while a step with an objective is started,
- **a wreck respawn** during a step (`onPlayerRespawn()`),
- driving the wrong way / leaving the step's stretch backward (more than 80 m behind the step's start point).

Reset and respawn restarts do not count as failures. Every objective step gets a start point: `retry` becomes
required for objective steps on a fixed stretch (`scriptCheck` enforces it), so Gatling, Tail-gunner, Ram plate and
Boost get one too. Rookie steps need no place: their restart is "refill, Rookie back behind you, card again".

### 2. Item lock until the card

While a step with `give` is current and its card has not been dismissed (`waiting`, `easingOut`, `frozen`, and the
`freezeOn` armed window), the fire button of that item's mount does nothing for the player. `TutorialDirector.lockedButtons`
(a mask) is applied by the session to the player's input right after `tut.step` and before `stageEdges`; a button held
through the unlock does not fire (edge tracking continues while locked). The HUD slot shows a small padlock
(`slotView` gets a `locked` flag; the touch overlay draws the same). With the fresh mount of section 1 at the card,
report 1 cannot happen any more.

### 3. Every card can be dismissed without firing

- **Continue = Enter, Space (a new press of Drift), pad A, or a tap on the card, on every freeze card.** `gateStep`
  accepts the Drift edge for press gates as well; the overlay's Enter and tap work on any accepting card (drop the
  `confirmCard` condition). A Drift press that dismissed a card is swallowed until released (no surprise powerslide).
  The `drift` step itself keeps Drift as its gate; Enter / tap still continue there.
- **Aim items do not fire from the card.** New step flag `aim: true` on `darts`, `chainShot`, `chainPair`, `harpoon`,
  `anchor`, `lookBack`: the item button is not a gate and is not latched. The card ends with "Continue"; the
  objective strip then carries the prompt ("Aim at the car, then press [E]").
- **Other items keep press-to-use** (Seeker, Hornet, Gatling, Tail-gunner, the drops, Flares, Smoke, Boost): pressing the
  button on the card uses it at once, as today; Continue leaves it for later.
- Card footer on every card: the gate prompt plus a small "[Space] / [Enter] continue" line (`tutorialText.ts`, per
  device; touch: "tap to continue").

### 4. Objectives wait for the player, not for a clock

- For item steps the timeout runs **from the item's use**, not from the card. New `ObjState.usedAt`, set by a host
  event `onPlayerItemUsed(item)`. Before the use there is no timeout: after 5 s without a press the strip pulses the
  button glyph (a reminder, never a failure).
- A use that produced no result (timeout after use, or all charges spent without the objective): `restartAttempt` with
  "Let's try that again", up to `max` (default 3, was 1-2), then pass anyway as today. Nobody can get stuck.
- A `by` zone reached without the item used is a restart that does not count as a failure.
- The "pass anyway" notice stays, but only after real attempts.

### 5. The Rookie's scripted shots cannot miss

- `rearGuard`: the Rookie fires a **Seeker** (homing, 45 HP against the 60 HP shield) instead of Darts. No shield hit
  3 s later: it fires again. Still none after the second: `host.strikeShield()` applies a scripted rear hit through
  `Car.applyHit`, so the player always sees the shield take it. The step completes as done, never "pass anyway".
  Card text: "The Rookie fires a missile at you: watch the shield take it."
- `flares` / `smoke`: the Rookie's Seeker is re-fired when the first one is lost before the MISSILE warning (today the
  card comes up after 4 s with no missile in the air). The item lock (section 2) covers the wait.
- `breakFree`: a Rookie harpoon that misses is fired again (up to 3) before the objective can fail.
- Before any Rookie shot the director checks the Rookie is 20-40 m behind with a clear line; otherwise it is put there first.

### 6. Smaller guards

- Arrival speed: an `aim` step's card caps the player's speed at the step's retry speed + 20 km/h when it resumes, so
  the targets are not already behind the car.
- Dummies for aim steps: check the lane positions so a car driving straight down the middle hits with Darts and
  Chain shot (`maps/trainingGrounds.ts`; `unit: tutorial map placements` gets the check).
- `gatling`: target 10 hits -> 6 (a fresh 80 rounds each attempt).
- `hornet`: `distinct` 2 stays, `max` 1 -> 3.

## Work packages

| WP | Content | Files |
|---|---|---|
| 1 | `beginAttempt` / `restartAttempt`, fresh item, `resetTargets`, reset / respawn / wrong-way hooks, `retry` on every fixed objective step | `tutorial/TutorialDirector.ts`, `script.ts`, `scriptCheck.ts`, `race/RaceSession.ts` (host, `resetToTrack` and respawn call sites) |
| 2 | Item lock + HUD padlock | `TutorialDirector.ts`, `RaceSession.ts` (input stage), `ui/hud/slotView.ts`, `Hud`, `input/TouchControls.ts` |
| 3 | Universal Continue, `aim` steps, swallowed Drift, card footer text | `tutorial/gates.ts`, `script.ts`, `tutorialText.ts`, `ui/hud/TutorialOverlay.ts`, `RaceSession.feedFrozen` (latch) |
| 4 | Timeouts from use, reminder pulse, restart on a wasted use | `tutorial/objectives.ts`, `TutorialDirector.ts`, `types.ts` (view: `reminder`), `TutorialOverlay.ts` |
| 5 | Rookie: Seeker + re-fire + scripted shield strike, flares / smoke / harpoon re-fire, position check | `TutorialDirector.ts`, `script.ts` (`rookieFire` gets `{ item, refire }`), `RaceSession.ts` host |
| 6 | Speed cap, dummy lanes, Gatling / Hornet numbers | `script.ts`, `maps/trainingGrounds.ts` |
| 7 | Tests, docs, browser pass, version | below |

Order: 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7. WP1 and WP3 touch the director and the session together, so they run one after
the other, not in parallel. `TUTORIAL_VERSION` stays 2 (no new content, no "New items" card).

## Checks (`npm run sim`)

New `unit:` cases (pure): gate reducer (Drift / confirm on press gates, `aim` gates ignore the item button, swallowed
Drift), objectives (timeout from use, no timeout before use), director with the fake host (fresh item on every attempt,
lock mask per phase, reset and respawn restart without a failure, refire then scripted strike), `scriptCheck` (every
fixed objective step has a retry, `aim` steps have an item).

New `tutorial:` scenarios, each a scripted "fool" student that must still finish with every step in `completed` and no
`passAnyway` notice:

- `tutorial:buttonMasher`: holds / taps all three fire buttons every tick from the start.
- `tutorial:resetter`: presses Reset right after every item use (and once before each card).
- `tutorial:continueOnly`: leaves every card with Continue, then aims and fires 1 s later.
- `tutorial:badAim`: steers off the dummies for the first attempt of each aim step, straight on the second.
- `tutorial:rearGuardSwerve`: weaves through the Rear guard step; the shield hit still lands.
- `tutorial:wreckMidStep`: the player is wrecked during an item step; the step restarts with the item.

Invariant checked in every tutorial scenario: at the start of each attempt of a `give` step the item is mounted with
full charges. The existing five scenarios stay green (`noBrakeRetries` keeps its retry count; `deterministic` is
re-recorded). New names go into the tutorial section list in `debug/tutorialScenarios.ts`.

Browser pass (keyboard, pad prompt style, `?touch=1`): the four reported cases by hand, card footer wording, padlock
on the slot, no console errors, then `docs/PLAN-v16-tutorial.md` gets a pointer to this plan and CLAUDE.md's tutorial
entry one sentence on attempts, the item lock and Continue.

## As built (differences from the design above)

- **Flares and Smoke cards have no Continue** (`GateSpec.only`): they come up with a missile already on the player, and
  continuing without the item is a hit about 0.4 s later. The card waits for the item button, as before v24.
- **A wreck respawn is a counted failure** (a player wrecked on every attempt would otherwise loop). Reset, driving
  backward and the first arrival at the deadline zone without having used the item are free; a second such arrival counts
  (`UNUSED_FREE_RESTARTS`).
- **Rookie steps (no deadline zone): 15 s without a use is a counted failure** (`UNUSED_FAIL_S`), so a player who never
  presses still gets to the end (pass anyway after 3 attempts).
- The "item spent, 4 s grace" failure applies only to steps without `timeoutS`; the Rookie steps keep their timeout,
  counted from the use.
- A retry step's item is refilled when the car reaches the step's zone again (the card), not at the teleport: between
  the two it is locked.
- Flares / Smoke / Break free re-fire also after the card; the player is topped up to 50% health before each re-fire.
- Dart dummies moved to lateral -3.5 / +1.0 so a car on the centre line hits one.
- Scenarios: `tutorial:lazyStudent` replaces `newStepsPassAnyway`; `tutorial:neverPresses` was added; each tutorial
  scenario is its own sim section.

## Decisions (taken as proposed)

1. **Aim items never fire from the card** (Continue only), other items keep press-to-use. The alternative is Continue
   only on every card, which is more uniform but adds a press to the simple items.
2. **Reset during a step restarts the step** at its start point instead of the last checkpoint. Outside a step R
   behaves as in a race.
3. **Scripted shield strike** as the last fallback in Rear guard (a hit that no car fired). It only happens when two
   homing missiles both missed.

## As built, round 2 (user testing: no item lock, a checkpoint before every step)

- **No item lock.** The fire button of a step's item is never blocked, before or during a card (`TutorialView.lockedSlot`,
  `RaceSession.setLockedSlot`, the HUD / touch padlock are gone). `TutorialDirector.lockedButtons` is only the release mask: a
  Drift press that continued a card, and an item button held while a card was left by Continue (or held on an aim card), stay
  dead until released. A card left by a fresh press of its own item button on a non-aim step still fires from the card.
- **Auto-refill.** While a step with `give` is current (not frozen, not finished, not fading) and the player has had the item
  since the step became current, an item that is gone for `REFILL_DELAY_S` (1 s, sim time) is handed over again (before the
  card, during the objective, a broken Rear guard / Ram plate; a live harpoon / anchor is not "gone"). The card still hands over a
  fresh full item (`beginAttempt`; `arrive()` tops up what was fired during the ease-out). The "item spent for 4 s = failed
  attempt" rule is removed. A use is a fall of the charges below the baseline of the last hand-over; `usedS` keeps running across
  a refill (the timeout counts from the first use).
- **A checkpoint before every step** (`script.ts` `stepCheckpoint`): the objective's `retry` point; else the step's zone minus
  `CHECKPOINT_BACK_M` (60 m) at 60 km/h; `at: null` = where the previous step ended. The director records `lastFinishS`
  whenever a step ends. Reset (R / pad Y / touch RESET) and a wreck respawn never use the session's gate reset once the first step
  has a place to go back to: the director fades ("retrying") to the current step's checkpoint when the step has started (it then
  starts again from its zone: fresh attempt, card again, every step kind incl. the Rookie steps), else to `lastFinishS` (or the
  current step's checkpoint when the car is already past it; hints have none of their own). A Reset during the fade is swallowed.
  Reset is free; a wreck counts (a step with no attempts left passes anyway and the player goes back to that step's checkpoint).
  The first step (`throttle`, nothing finished) and a finished tutorial keep the session's reset. The press that leaves the Reset
  card is its gate press and goes nowhere. At the teleport: `host.clearRookieShots()` (no stale Rookie missile), tethers on the
  player released, a restarted step's world reset (`resetTargets`, so the player's own barrier / oil is gone), the Rookie re-placed
  behind the player, `raceManager.resync`. A wreck respawn keeps the session's own placement as an interim (the car is revived
  somewhere safe during the fade); the director's teleport follows.
- `unit: tutorial map placements` checks every step's checkpoint is 15 m clear of every dummy within 4 m of the centre line.
- **Continue cost health (bug).** `capPlayerSpeed` cut the body's velocity but not `Car.prevVel`, so the next impact check read
  the cut as a crash (HP 100 -> 90 at 123 km/h). `Car.capSpeed` scales both and ignores the next impacts. Teleports already set
  `skipImpact`. Scenarios: every tutorial scenario asserts no crash event within 1 s of a dismissed card, a retry teleport or a
  refill; `tutorial:continueNoDamage` arrives at the aim cards at 105-130 km/h.

## As built, round 3 (a Reset must bring the item back; a playground at the end)

### Part 1: the item after a Reset
- **Gaps found** by the new scenario `tutorial:resetRefill` (a student that presses Reset at every moment of every `give` step and checks the
  mount 1.5 s later), run against the code before the fix: 69 of 87 checks failed. By moment: (a) between steps, item not yet picked up: 19 of 21
  steps (every step whose item was not already mounted by the one before); (b) before the zone after firing the box item: the item was never there
  to fire (15 skipped), seeker and harpoon failed; (d) right after the card: seeker, hornet, gatling (76/80 rounds), oil, spikes, mine, barrier,
  flares (1/2), smoke, boost (the card's press had used it); (e) part used: darts, gatling, chain shot (x2), smoke; (f) fully spent: seeker, darts,
  hornet, gatling, chain shot (x2), ram plate, oil, spikes, mine, barrier, smoke, rear guard; (g) twice in a row: as (a). Cause: the item came only
  from the card (the car reaching the zone again), so for the 3-4 s of driving back a Reset left an empty or part-used mount.
- **Fix:** at the teleport of every "retrying" fade (a started step, a step between steps, a wreck respawn) the director hands over the current
  step's item fresh (`handOver`, once per teleport), which also counts as "had the item" for the 1 s refill. The card still hands over again and the
  step still starts again with its card. The teleport now also clears what the player dropped or fired (`resetTargets(dummies)`; the dummies are
  repaired and re-placed only on a restarted step: after a Reset between steps the previous step's tied pair may stand across the road).
- The ease-out moment (c) cannot be reached headless (the freeze is immediate): covered by `unit: tutorial reset refill` with the fake host, with
  all the other moments.

### Part 2: the playground
- Zone `playground` (last), step `playground` (chapter 6, `newItems`, confirm card, Rookie follows) between `scoreboard` and `finish`; `finish` is
  `newItems` too, so the short run ends at the line as well.
- **Playground mode** (`TutorialView.playground`) starts when the playground step ends (card or "Skip this step"). `TutorialDirector.rollItem`:
  the sequence `tutorial/playground.ts` (all 16 items, roof / rear / front alternating; never an item that is mounted). No cards, no retries, no
  refill. The Rookie is a target: repaired and put back behind the player after 3 s wrecked / stuck / more than 70 m away. Dummies strayed more than
  30 m from their spot for 10 s are put back (`host.fixStrayDummies`). Reset / wreck: the playground zone at 40 km/h, free, no notice, no card.
- HUD: no stuck hint, WRONG WAY or missed-gate warning in the mode. Strip: "Playground: cross the finish line when you are done". Pause menu: no
  "Skip this step" / "Skip tutorial", a "Finish tutorial" (`App.finishTutorial`: the normal `tutorialDone` screen). The first frame of the mode sets
  `tutorialDone` and `tutorialSeenVersion`.
- Checks: `unit: tutorial playground`, `tutorial:playground` (figure of 8, 8 items mounted, 5 fired, hits, Reset, no card / notice, Rookie <= 80 m).

## As built, round 4 (Break free)

- The Rookie's harpoon reels the Rookie in and ends as a ram about 1.5 s after it hooks (`harpoon.closeM`). The objective
  treated any end that was not a slide as a failure, so the step failed almost at once for a player who had not drifted
  yet. Now only the deadline zone fails it: a line that ends by itself is ignored and the Rookie harpoons again
  (`rookieRefire: 12`) until the player slides free. Scenario `tutorial:breakFreeSlow`.

