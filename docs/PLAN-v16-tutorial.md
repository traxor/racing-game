# Plan v16: tutorial

> v24 (`docs/PLAN-v24-tutorial-foolproof.md`) changed the step flow: attempts with a fresh item, an item lock until the card,
> Continue on every card, aim steps, timeouts from the item's use. Where this plan and v24 differ, v24 is current.

Status: done (v0.15.0, 2026-12-09). As built:
- Training Grounds (`src/maps/trainingGrounds.ts`) is 7.7 km per lap, longer than planned, because of the spacing the
  weapon and rear-item steps need. The tutorial takes about 8 minutes, and the menu says so. All 30 steps are in
  `src/tutorial/script.ts`; the zone distances are in `TRAINING_ZONES`.
- Director: `src/tutorial/TutorialDirector.ts`, with pure parts in `gates.ts`, `objectives.ts`, `zones.ts`,
  `rookieDriver.ts` and `scriptCheck.ts`. `confirm()` (a card tap, or Enter) also satisfies press gates. On touch Pedals
  the Throttle card says "Tap to go", because auto-gas keeps the throttle held. The press that ends a freeze is latched
  into the next tick, so a quick tap still fires. If the Rookie is more than 2.5x its 30 m gap away when a step starts,
  it is put back behind the player.
- Overlay: `src/ui/hud/TutorialOverlay.ts` (DOM, SVG dim with spotlight holes), `src/tutorial/tutorialText.ts`, and
  the shared glyph drawing in `src/ui/hud/promptGlyph.ts`. In touch mode the cards show touch text unless a pad is in use.
  The first-race touch coach is suppressed for the whole tutorial.
- Checks: `unit: tutorial ...` (director, text, app, map) and the `tutorial:` scenarios. A scripted student completes all
  steps; a no-brake run retries, then passes anyway; a determinism check runs twice. `?tutorial` boots straight in.
- Not done: no audio duck during a freeze, and the Rookie's scripted Seeker does full damage when it is not decoyed.

## Goal

A single-player tutorial for players who have never played the game. It runs on its own track and teaches the
controls and mechanics in order: driving, handling, items, every weapon, then survival (damage, repair, reset).

- **Freeze-and-press:** at each new control the game **freezes**. The control is highlighted for the device the player is
  using right now, with a short explanation, and the game stays frozen until the player presses **that** control.
  Pressing it resumes play, and the press takes effect (Throttle drives off, Primary fire fires).
- **Every device:** keyboard + mouse, gamepad (Xbox / PlayStation / generic glyphs) and touch (both touch schemes,
  Joystick and Pedals). Prompts follow the last-used device live, like the HUD prompts do today.
- **A taste of all 13 items:** Seeker, Darts, Hornet, Gatling, Tail-gunner, Flares, Oil, Spikes, Mine, Barrier,
  Boost, Ram plate, Rear guard.
- **Static targets:** parked dummy cars along the weapon sections, which respawn when wrecked (the existing dummy role).
- Mobile and desktop are both first-class: a light map, short text, large tap targets, safe-area aware layout.

Out of scope: online tutorial, voice-over, localisation (text lives in one file, so it can be added later), rebinding.

## What the player sees

1. **Main menu → Tutorial** (a new big button, second after Single Player). Players who have not finished it also see
   a one-time card the first time they open Single Player: "New here? Take the 8-minute tutorial" with Tutorial / Skip
   buttons.
2. Loading screen → the car on the grid of **Training Grounds** (the tutorial map). No countdown: the first freeze
   card appears at once.
3. **Freeze card:** the world eases to a stop over ~0.25 s (the sim's tick rate falls, then stops; render, camera idle
   sway and particles keep running). The screen dims, apart from a spotlight on the control:
   - **Keyboard:** keycaps for the action plus its alternatives (`W` / `↑`), drawn the same way as the HUD prompts.
   - **Gamepad:** the face button / trigger / bumper / stick glyph in Xbox or PlayStation style.
   - **Touch:** the real on-screen control is spotlit (a cut-out in the dim layer plus a pulse ring) with an arrow from
     the card. The stick gets the animated thumb from the existing coach.
   - A title (`ACCELERATE`), one or two lines of text, and the prompt again under the text: "Hold [RT] to accelerate".
   - The card sits away from the spotlit control (bottom centre on desktop; the side opposite the control on touch).
4. The player presses the control → the dim fades out, time ramps back up, and play continues with the control held.
5. Between freezes, **objectives** show as a small strip at the top ("Reach 80 km/h", "Hit a target 0/1",
   "Drift through the bend 0.0/1.5 s"), with a tick and a chime when done. Lighter **hints** (no freeze) appear as a
   toast: "Grass is drivable but slow."
6. A failed objective (for example, the hairpin taken without slowing, or a drift that ends early) gives "Let's try that
   again", a quick fade, a reset to the step's retry point, and the step's freeze again. After 2 failures the step
   passes anyway with a "You'll get it in a race" note, so nobody is stuck.
7. **Finish:** a "Tutorial complete" screen with the chapters ticked, and three buttons: **Race now** (opens Single
   Player), **Replay tutorial**, **Main menu**. Finishing saves `tutorialDone`.
8. **Escape / pause button** opens the normal pause menu over a freeze too. It gets two extra entries in the tutorial:
   **Skip this step** and **Skip tutorial** (back to the menu; `tutorialDone` is still set, so the first-time card
   stops showing).

## Curriculum

Steps are **freeze** (blocks until the control is pressed), **objective** (no freeze, must be done), or **hint**
(a toast). The map is one lap with one zone per chapter (layout below). "Gate" = the control(s) that end the freeze.

### Chapter 1: driving
| # | Step | Kind | Gate / objective |
|---|------|------|------------------|
| 1.1 | Accelerate | freeze | gate `throttle`; objective: reach 60 km/h |
| 1.2 | Steer | freeze (at the first bend) | gate `steerLeft` or `steerRight`; objective: through the S-bends without leaving the road for more than 2 s |
| 1.3 | Brake | freeze (sign + cones before the hairpin) | gate `brake`; objective: under 55 km/h at the turn-in marker |
| 1.4 | Reverse | hint | "Hold brake when stopped to reverse" |
| 1.5 | Run-off | hint | "Grass is drivable but slow. Trees and rocks are solid." |

### Chapter 2: handling
| # | Step | Kind | Gate / objective |
|---|------|------|------------------|
| 2.1 | Drift | freeze (sweeper entry, car at speed) | gate: `drift` **and** a steer direction held together (a combo gate); objective: one slide ≥ 1.5 s (`driftModel` state) |
| 2.2 | Counter-steer | hint, shown during the slide | "Steer the other way to straighten up" |
| 2.3 | Boost pad | hint | the pad is on the racing line after the sweeper |
| 2.4 | Ramp | hint before the kicker, then a toast on landing | "In the air the car levels itself. Land straight." |

### Chapter 3: roof weapons (Primary fire)
The item boxes in this chapter give a **scripted** item (the roll override below), so every player gets each weapon in
order. If the player misses a box, the item is handed over at the next freeze, so nobody gets stuck.
| # | Step | Kind | Gate / objective |
|---|------|------|------------------|
| 3.1 | Item boxes | freeze just after the first box | gate **confirm**; explains the three mounts (roof / front / rear) with a spotlight on the HUD slots |
| 3.2 | Seeker | freeze when a dummy is inside the lock cone | gate `primary`; objective: hit a dummy |
| 3.3 | Darts | freeze, dummies straight ahead | gate `primary`; "unguided: aim with the car"; objective: one dart hit |
| 3.4 | Hornet | freeze with 3 dummies ahead | gate `primary`; objective: hit 2 different dummies |
| 3.5 | Gatling | freeze | gate `primary` (HOLD); objective: 2 s of fire on target; hint about heat and overheat |
| 3.6 | Look back | freeze after passing a dummy row, with a Seeker | combo gate: `lookBack` held, then `primary`; objective: a backward hit |
| 3.7 | Tail-gunner | freeze, dummies behind | gate `primary`; "always fires backward, homing" |

**Confirm gate:** for cards with nothing to press (passive items, explanations): Enter / Space on keyboard, A / Cross
on a pad, or a tap on the card on touch. The card shows "Press [ENTER] to continue".

### Chapter 4: rear and passive items (Secondary fire)
Deployables do nothing to parked cars, so this chapter adds one **sparring car**: an unarmed autopilot car (the "Rookie")
that follows ~25 m behind the player, picks up no items, and is the target for the rear items. It is part of the
session from the start, parked out of sight and held still until chapter 4 (see Open questions: this is the one moving
car). The parked dummies stay the targets for everything else.
| # | Step | Kind | Gate / objective |
|---|------|------|------------------|
| 4.1 | Oil | freeze | gate `secondary`; watch the Rookie spin |
| 4.2 | Spikes | freeze | gate `secondary`; Rookie punctures |
| 4.3 | Mine | freeze | gate `secondary`; Rookie triggers it |
| 4.4 | Barrier | freeze | gate `secondary`; Rookie hits the 1200 kg barrier |
| 4.5 | Missile warning + Flares | the Rookie gets a Seeker and fires it (scripted, announced); freeze on the red MISSILE warning | gate `secondary`; objective: the missile is decoyed |
| 4.6 | Rear guard | passive card (confirm gate), then the Rookie fires Darts into the shield | objective: the shield absorbs a hit (`shieldHit`) |
| 4.7 | Ram plate | passive card (confirm gate), then a dummy in the lane | objective: ram it |
| 4.8 | Boost item | freeze on the final straight | gate `secondary` (HOLD); "release to save fuel"; objective: 1 s of boost |

### Chapter 5: survival
| # | Step | Kind | Gate / objective |
|---|------|------|------------------|
| 5.1 | Damage | confirm card; the tutorial sets HP to 35% and damages the front, then spotlights the damage diagram | "Damage changes handling. 0 HP wrecks the car." |
| 5.2 | Repair kit | objective: drive through the kit beside the road | full repair, +REPAIR flash |
| 5.3 | Reset | freeze | gate `reset`; the car is put back at the last checkpoint, "use it whenever you're stuck or off track" |
| 5.4 | Scoreboard / pause | hint (not on touch: there the list button is spotlit with a confirm gate) | "Hold [TAB] for the scoreboard. [ESC] pauses." |
| 5.5 | Finish | objective: cross the line | the complete screen |

### v23 revision (six chapters)

The curriculum grew for the v23 items (`docs/PLAN-v23-tether-shadow.md`, WP6). Chapter numbers after 3 shifted.
- **Chapter 3** (items on dummies) gains `chainShot` (hit a dummy) and `chainPair` (one shot ties two dummies side by side:
  objective `chainPair`).
- **Chapter 4, Front items (new)**: `frontFire` (confirm card, spotlights the HUD front slot / touch FRONT, explains the mode
  glyph), `harpoon` (press Front, objective `harpoonTow`: 1 s of towing), `breakFree` (the Rookie harpoons the player,
  `rookieFire: "grapple"`; objective `tetherBroken`: drift to slip the line), `anchor` (hold Front near a marked post and
  swing through the hairpin: objective `anchorSwing` 70 degrees), and `ramPlate` (moved here; needs no button).
- **Chapter 5, Rear and passive items**: gains `smoke` (the Rookie locks a Seeker, objective `lockBroken`, passes anyway
  after 7 s) and `smokeLookBack` (hint). Chapter 6 is Survival.
- Map: new zones, two dummies for the pair, a harpoon straight, a hairpin pair with one marked solid post
  (`MapDefinition.posts`, `track/Posts.ts`), the lap is about 10.5 km.
- **Returning players**: `UserSettings.tutorialSeenVersion` (current `TUTORIAL_VERSION` = 2). A one-time main-menu card
  "New items" starts a short run (`RaceSetup.tutorialRun = "newItems"`, steps flagged `newItems`: chain shot, the front chapter, the Rookie, smoke); new players never see it.

## Training Grounds (map)

`src/maps/trainingGrounds.ts`, built with `roadDsl` like the real maps. It is a **hidden map**: not in `MAPS` (the
Single Player list) or `DEV_MAPS`, but in a new `TUTORIAL_MAP` export that is added to `ALL_MAPS`, so `getMap` and the
caches work, and `isDevMap` stays false (it plays without debug). Day, grassland theme (the test oval's HDR, already
pre-baked), light scenery, no city, no water, no night. That keeps it cheap on phones, and it is checked by
`npm run sim -- budget` like the other maps.

One lap of about 3 km, a zone per chapter, the zones separated by plain links so freezes never land in a corner:
1. **Start straight** (wide road, 14 m): throttle; gentle **S-bends**: steer; **braking zone** with a marker board and
   cones, into a **hairpin**: brake.
2. **Sweeper** (a long constant-radius left, then a right): drift; **boost pad** on the exit; a **kicker** (air box) on
   the following straight.
3. **Weapon range**: a long, wide straight with gentle bends. An item row before each step; dummies parked in the lane
   (`dummies` placements) at the distances the steps expect: 1 for the Seeker, 2 side by side for Darts, 3 spread for
   the Hornet, 2 for the Gatling, a row the player passes for Look back / Tail-gunner.
4. **Rear range**: a straight with a wide sweeping bend (the Rookie follows on the line); item rows; a dummy in the lane
   for the Ram plate; a long finish-side straight for the Boost.
5. **Pit lane**: the repair kit, a checkpoint, the finish.

Placements are arc-length distances, so the script and the map name the same zones through **one shared table**:
`TRAINING_ZONES` in the map file (`{ id: "brakeMarker", distance: 612 }`, ...). The script refers to zones by id,
never by raw numbers, and a `unit:` check verifies that every zone id the script uses exists, in increasing order.

The checkpoint gates are generated as usual. A checkpoint sits at the start of every chapter, so Reset (and the retry
teleport) lands in the right zone.

## Architecture

### Mode and app flow
- `RaceSetup.mode` gains `"tutorial"`. `App.startTutorial()` builds `{ mapId: TUTORIAL_MAP.id, laps: 1, mode: "tutorial",
  carClass: "striker" }` (the all-rounder, so every number in the text holds; the player's paint is kept).
- The session is created with `racers: [You (local), Rookie (autopilot, held)]` and `dummies: true`.
- `appStateMachine`: `finish` in tutorial mode goes to the new state `{ kind: "tutorialDone", setup, chapters }`
  (instead of results). There are no records and no position, so the tutorial needs no fake standings. `restart` reloads
  the tutorial. Pause / resume work unchanged. A pure reducer, so it gets `unit:` cases.
- `UserSettings.tutorialDone: boolean` (missing → false, no version bump, like the other late fields).
- Online and sandbox are untouched. The tutorial never sends anything to a server.

### TutorialDirector (sim side, DOM-free, deterministic)
`src/tutorial/`:
- `script.ts`: the curriculum as data: `TutorialStep[]` with `id`, `chapter`, `kind` (`freeze | objective | hint`),
  `at` (a zone id, or "after previous"), `gate` (`{ all: Action[] } | { any: Action[] } | "confirm"`), `hold?`
  (the gate is a held action: Gatling, Boost), `give?: ItemId` (the scripted roll / hand-over), `objective?`
  (a discriminated union: `speedAtLeast`, `speedBelowAt`, `driftSeconds`, `hitDummy { item, count, distinct? }`,
  `backwardHit`, `missileDecoyed`, `shieldHit`, `rammed`, `boostSeconds`, `repaired`, `crossZone`), `retry?`
  (`{ zone, max }`), `setup?` (the scripted world changes: `setHealth`, `rookie: "follow" | "park" | "fire:<item>"`).
- `TutorialDirector.ts`: a state machine (`idle → freezing → frozen → resuming → active → done/failed → retrying`)
  stepped **once per sim tick** from `RaceSession.tick()` (after input, before the items, so a gate press and its effect
  land on the same tick). It reads progress from `RaceManager` / the track distance, objectives from events the session
  already has (the `DamageLedger` for hits and attribution, `shieldHit`, flare decoys, pickup / repair events, the drift
  state, `stuck`), and exposes a read-only `view` (current step, phase, objective progress, failures) for the overlay.
- Because it runs in the tick, `npm run sim` can play the whole tutorial headless from scripted inputs.

### Freezing the world
- `RaceSession.setFrozen(frozen)` is separate from `setPaused` (the App's pause menu), because the two stack: the pause
  menu can open over a freeze.
- **Ease in:** for ~0.25 s the frame accumulator advances at a falling time scale (1 → 0), then stops. Ticks stay fixed
  (`TUNING.sim.fixedDt`); only the number of ticks per frame changes, so the sim stays deterministic. Ease out the same
  way on resume. Interpolated rendering already handles a partial alpha. Audio: the existing pause duck at half depth,
  plus a low-pass, so the freeze is felt.
- **Input while frozen:** the session does not tick, but still polls the local `Input` **once per frame** and hands the
  sample to the director (`director.frozenInput(sample)`). That keeps a single poller in both states, which matters
  because `TouchControls.sample()` latches taps (`resetLatch`): a second poller would eat them. When not frozen, the
  director reads `appliedInputs[local]` from the tick, never polling on its own.
- **Gate rule:** the gate counts only on a press that **starts during the freeze**, after the card has been up for at
  least 0.5 s (a held throttle from before, or a mashed button, does not skip the card). Combo gates need all actions
  held at once. Other buttons are ignored while frozen (no firing, no reset).
- **The press carries over:** on resume, the edge trackers (`prevUse`, `prevSecondary`, `prevReset`) still hold the
  pre-freeze state, so the first tick sees the rising edge and fires, resets, etc. Held gates (Gatling, Boost) simply
  continue.
- **Look back while frozen:** `chase.setLookBack` also follows the frozen sample, so gate 3.6 shows the rear view the
  moment the button goes down.
- The chase camera keeps its idle motion; the HUD keeps drawing (the overlay dims it).

### Session hooks (small, generic)
- `RaceSession.itemRollOverride: ((car) => ItemId | null) | null`, read by `PickupBox` before `rollItem` (the director
  sets it per step for the local car; null = normal roll). Item rows still give one item per pass.
- `RaceSession.grantItem(car, id)`: the same path as `DebugApi.giveItem`, plus the pickup cue and particles, for the
  missed-box fallback. `DebugApi` is then refactored to call it.
- `RaceSession.teleportToZone(car, distance)`: the retry reset (the `resetToTrack` code, given a distance), behind the
  fade.
- Rookie control: `RacerSlot.autopilotOverride` / `inputOverride` already exist per racer. The director drives them
  (hold still, follow the player at their speed minus 5 km/h, at a 25 m gap) and uses the existing `pulseUse` to fire
  the scripted Seeker / Darts after `grantItem`. The Rookie skips item boxes (a `noPickups` flag on `RacerSpec`,
  tutorial only), is hidden from the scoreboard, minimap and nametag position (its name shows as "Rookie"), and never
  finishes (it is retired at chapter 5).
- The tutorial HUD mode, `Hud.setTutorial(true)`, hides the position, lap counter and race timer, and keeps speed, items,
  damage and minimap. The countdown is skipped: the clock starts in `racing`.

### Overlay (browser only)
`src/ui/hud/TutorialOverlay.ts`: a DOM overlay (like `Scoreboard.ts`, so text wraps and scales well and it can spotlight
DOM touch controls) over a **pure** model:
- `src/tutorial/tutorialText.ts` (pure): `cardFor(step, device, padStyle, touch: { scheme, pedalDrift })` →
  `{ title, body, prompts: Prompt[], spotlight: SpotTarget }`. The keys and glyphs come from `input/bindings.ts` via
  `itemPrompt.ts`'s `actionPrompt`, never hard-coded, so a binding change updates the tutorial. The touch text
  depends on the scheme. Joystick: "push the stick up to accelerate", "pull it down to brake / reverse". Pedals:
  "the car accelerates by itself", "press BRAKE". Drift is the DRIFT button, or "brake while steering" when
  `pedalDrift` is `"brake"`.
- **Shared glyph drawing:** the canvas drawing in `ButtonPrompt.ts` moves into `ui/hud/promptGlyph.ts`
  (`drawPrompt(ctx, prompt, height)`), used by the Babylon `ButtonPrompt` control and by the overlay (a small canvas per
  prompt), so the tutorial's glyphs are the HUD's glyphs exactly. Added: the analogue stick glyph (`LEFT STICK` with
  ← → arrows) and the triggers as pills (they exist as labels today).
- **Spotlight targets:** `{ kind: "touch", control }` uses `TouchControls.spotlight(control | null)`, a new method
  that adds `tc-spot` (raised above the dim layer, a pulse ring) and returns the element's rect for the cut-out and the
  arrow. `{ kind: "hud", part: "slots" | "damage" | "minimap" }` uses `Hud.screenRect(part)`, which turns GUI coordinates
  into CSS px. `{ kind: "none" }` dims everything evenly.
- **Live device switch:** the overlay subscribes to `sharedInputDevice()`. Picking up a pad mid-card swaps the
  keycaps for pad glyphs on the next frame.
- **Layout:** desktop: a card at the bottom centre, 520 px max, prompt glyphs 56 px. Touch: a card on the side away from the
  spotlit control, `env(safe-area-inset-*)`, text ≥ 16 px CSS, confirm cards are tap targets (whole card). Phones in
  portrait already get the rotate overlay and pause. The objective strip and the hint toasts reuse the HUD's toast
  style.
- The existing first-race touch coach (`tc-coaching`) is suppressed in tutorial mode, and finishing the tutorial sets
  `touch.coachSeen = true`.

### Menu
- Main menu: a **Tutorial** big button ("Learn to drive and fight · 8 min"). Settings → Controls: **Play tutorial**.
- Single Player: the one-time "New here?" card while `!tutorialDone`.
- The `tutorialDone` screen in `MenuUi` (a new screen in the state's view switch), with delegated menu sounds like
  the rest.
- `assets/mapAssets.ts`: the Training Grounds file list, so the prefetcher can warm it when the Tutorial button is hovered.

## Work packages

Contracts first (WP0), then WP1 to WP3 in parallel, then WP4 and WP5.

- **WP0: contracts (small).** `RaceSetup.mode "tutorial"`, the `tutorialDone` app state and setting, the
  `src/tutorial/script.ts` types, `TRAINING_ZONES` ids, the `TutorialDirector.view` shape, the hook signatures
  (`setFrozen`, `itemRollOverride`, `grantItem`, `teleportToZone`, `TouchControls.spotlight`, `Hud.screenRect`).
- **WP1: Training Grounds map.** The roadDsl layout, zones table, dummies, item rows, pad, kicker, repair kit,
  checkpoint per chapter, theme / scenery, the Rookie's parking spot. Checks: `budget`, the `unit:` road width checks
  (`ROAD_SPECS`), `EXPECTED_PLACEMENT` entry, a `ramps:` air-box check.
- **WP2: director + session hooks.** Freeze with ease and single-poller input, gates, objectives, retries, scripted
  rolls / hand-overs, Rookie control, tutorial HUD mode, skipped countdown. `npm run sim` additions:
  - `unit:` gate reducer (edge-only, min display time, combos, holds), objective evaluators, script validation (every
    `ItemId` taught exactly once, zones exist and ascend, every freeze has a gate),
  - `tutorial:` scenario: plays the full tutorial with scripted inputs (inputOverride sequences per step) and asserts
    every step completes, plus a "do nothing at the hairpin" run that checks the retry and the pass-after-2-failures,
  - a determinism check (two runs, same tick-by-tick state).
- **WP3: overlay + prompts.** `tutorialText.ts` (pure, `unit:` cases for every step × kbm / xbox / playstation /
  generic / touch-joystick / touch-pedals: no empty prompt, no hard-coded key), `promptGlyph.ts` extraction (the HUD
  must look identical: a screenshot before and after), `TutorialOverlay`, touch spotlight, HUD rects.
- **WP4: app + menu integration.** The state machine (`unit:`), `App.startTutorial`, the pause menu's skip entries, the
  completion screen, the menu entries, the first-time card, settings, prefetch list.
- **WP5: polish + verification.** In the browser on WebGPU and WebGL (CLAUDE.md: test material changes on WebGPU), at
  desktop, `?touch=1` in both schemes on a phone-sized viewport and on a real phone via `npm run dev:lan`, and with
  `?pad=xbox|playstation`. Play it start to finish on each. Check `__game.perfCounters()` shows no compiles after
  `raceReady` across freezes, and frame times on `low`. Tune the text length (≤ 2 lines on a phone), the ease
  timings and the objective thresholds. Update `docs/WEAPONS.md` (the roll override), the CLAUDE.md status list, and
  bump the version (minor).

## Risks

- **Double polling of touch input:** handled by the single-poller rule above. WP2 must not add a second `Input.poll()`.
- **Freeze vs pause stacking:** both flags gate ticks. Resume from the pause menu during a freeze must return to the
  frozen card, not to play (the session keeps `frozen` independently, so `setPaused(false)` leaves it frozen).
- **Gate dismissed by a held key:** the edge-only rule plus the 0.5 s minimum display time.
- **Scripted Rookie attacks feel unfair:** they are announced on the card first, and the Rookie's Seeker does reduced
  damage in tutorial mode (or none if decoyed, which is the point of the step).
- **Text drift from bindings:** prompts are derived from `bindings.ts`, and the `unit:` cases fail on an empty or
  missing prompt.
- **Hidden map leaking into menus:** `menuMaps()` lists `MAPS` / `DEV_MAPS` only. A `unit:` check that the tutorial
  map is in `ALL_MAPS` but in neither list.

## Open questions (decide before WP0)

1. **The Rookie (sparring car):** it is the only moving car, needed so Oil / Spikes / Mine / Barrier visibly do
   something, and to fire the missile that Flares and Rear guard defend against. Alternative: all-static, with the rear
   items only dropped and explained, and Flares / Rear guard explained without a live attack. Recommended: the Rookie.
2. **Forced class:** the Striker for everyone (text and thresholds hold) vs the player's garage class. Recommended:
   the Striker.
3. **First-time prompt:** the one-time "New here?" card on Single Player, vs also auto-starting the tutorial on the
   very first launch. Recommended: the card only.
4. **Length:** about 30 steps / 5 minutes. Chapters 3 and 4 could become a separate "Weapons tutorial" entry if it
   feels long in testing.
