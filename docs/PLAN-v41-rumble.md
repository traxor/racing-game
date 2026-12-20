# Plan v41: gamepad rumble

> **Reviewed 2026-12-20:** `docs/PLAN-top5-roadmap.md` answers this plan's open questions, sets the order and the shared contracts (RaceSetup fields, results side column, `onWreckResolved`, rumble mute, cash hook). Where they differ, the roadmap wins.

Status: draft (2026-12-20). One feature of five planned together (upgrades, kill cam, Grand Prix, battle arena, rumble). Rumble is
presentation only: it never reads or writes the sim, nothing changes online, no wire change, no protocol bump.

## Decisions

- **API:** `gamepad.vibrationActuator.playEffect("dual-rumble", { startDelay: 0, duration, strongMagnitude, weakMagnitude })`
  (strong = the low-frequency left motor, weak = the high-frequency right motor, both 0..1). Chrome and Edge ship it (Windows, macOS,
  Linux, Xbox / DualShock / DualSense pads). Firefox and Safari differ or lack it; the driver feature-detects `vibrationActuator`
  and `playEffect` per pad, wraps every call in try / catch and drops the promise (`.catch(() => {})`), and after three
  failures on a pad stops trying for the session. No pad or no support = a silent no-op. **WP1 starts with a one-hour spike** on
  the owner's pad in Chrome and Safari to confirm what the strings and limits are; the plan does not depend on the answer.
- **Streaming model:** `playEffect` replaces the running effect. The driver sends one short effect (`duration` 90 ms) every 60 ms with
  the mixer's current magnitudes, only when the values moved by more than 0.03 or the effect is about to lapse; a final
  `reset()` (when present) or a zero effect on stop. Never one long effect: a tab that dies mid-effect would leave the pad buzzing.
- **Whose rumble:** only the view car, and only when it is the own car (`RaceSession.localRacer() >= 0`). A spectated car, the
  menu, the pause overlay, the results, `document.hidden`, the tutorial's frozen cards and the countdown all mix to zero.
  Replays and the kill cam (another feature) mix to zero too: the driver takes `active` from the App, not from the session.
- **Touch phones:** no. `navigator.vibrate` is Android only, coarse (on / off), absent on iOS, and a vibrating phone you hold in two
  hands blurs the touch controls. Out of scope; the setting is hidden when `html[data-touch]` and no pad is connected.
- **Setting:** `UserSettings.vibration: "off" | "low" | "high"`, default `"high"` when a pad is used (the driver is silent
  without one). Scales the output (off 0, low 0.45, high 1.0). `sanitizeVibration` (unknown = default), no settings version bump
  (like `keyBindings`). Settings > Controls row "Vibration" with the other pad rows; changes apply live and a change plays a 200 ms
  test pulse so the player feels the level.

## Where each event already surfaces (no new sim hook)

| Event | Source today | Rumble use |
|---|---|---|
| Hit by an item | `RaceSession.showDamageNumber(target, src, lost, absorbed, kind, wrecked, immune)` (browser, offline and online: `dmg` events go to attacker and victim); `DamageEvent` | strong pulse sized by `lost + absorbed` (shield hits at half), kind picks the shape (missile thump, spikes a quick double) |
| Crash impact | `Car.impactSeq` / `lastImpactDv` (`RaceAudio` `crash()`); online replicas: the velocity-drop test in `RaceAudio.replicaCrash` | strong + weak by dv through the same cue thresholds as `audio/mixLogic.ts` `impactCue` / `impactGain` |
| Landing | `RaceAudio.landing()`, `landingCue(vy)` | strong pulse by landing speed |
| Scraping a wall | `car.inContact && speed > 4` (the `scrape` loop level in `RaceAudio`) | weak, continuous, level = the audio level |
| Kerb / rough surface | `car.wheelsOffRoad`, `wheelsGrounded`, the surface loops (`RaceAudio` `off`, `road`) | weak, low, proportional to off-road share x speed; ice and wet roads none |
| Wreck | `car.wrecked` edge (`RaceAudio` wreck loop) | one long strong + weak decay (700 ms) |
| Gatling fire (own) | `gun.firing` (`RaceAudio` gatling loop), `GunFx` | weak buzz while firing, rising with heat, a short strong kick when it overheats |
| Boost | `car.boosting`, boost pad entry | weak hum while boosting; a short strong kick at ignition |
| Skyhammer incoming / impact | `HudState.incoming` (`RaceSession.incomingThreat`), `explosion(at, scale)` | rising weak pulse train while an own-lock threat is inbound; blasts near the view car: strong, by `blastCarry` distance |
| Own item fire | `RaceSession.notePredictedPress` / the fire path | tiny weak tick (optional, off by default: tuning) |

The mixer lives next to the sim-free presentation code; **RaceSession gets one small sink** (`rumble: RumbleSink | null`, injected
like `audio`, absent headless) and calls it from the places that already call `this.audio?.` or the HUD. The per-frame continuous
levels (scrape, surface, gatling, boost) are read from the view car once per frame in one `updateRumble(dt)`; one-shots are single
calls from `showDamageNumber`, `RaceAudio`'s crash / landing (through a host callback, not a second detector) and the explosion path.

## Design

- **`input/rumbleMix.ts` (pure, no DOM):** `RumbleMixer` with `pulse(kind, strength, now)` (one-shots: attack, hold, exponential decay
  per kind from `TUNING.input.rumble.kinds`), `level(channel, value)` (continuous channels set every frame: scrape, surface, gatling,
  boost, incoming), `step(dt) -> { strong, weak }`. Rules: strong and weak sum then soft-clip (`1 - exp(-x)`), priority (a wreck or a
  big crash mutes the continuous channels for its length), a global cap (0.9) and a 25 ms attack floor so pulses do not click, a
  per-kind cooldown (crash 80 ms, gatling kick 400 ms). Output is quantised to 1/32 so the driver can compare cheaply. Deterministic
  and allocation-free in `step`.
- **`input/rumbleDriver.ts` (browser):** owns the pad pick (the same `sharedPadGate().usable(pad)` pads `Input.poll` reads, first
  one that has an actuator), the 60 ms streaming loop above, `setActive(bool)`, `setLevel(off|low|high)`, `stopAll()`. Fed by the App
  (`App` creates it beside `AppAudio`; it is not built when `navigator.getGamepads` is missing).
- **Tuning:** `TUNING.input.rumble` (kind shapes, levels, cap, refresh, cooldowns). One table.

## Work packages

| WP | What | Effort |
|---|---|---|
| WP1 | Pure mixer `rumbleMix.ts`, tuning table, `unit: rumble mix` (one-shot envelope and decay, sum and soft clip, priority mute, cap, cooldowns, determinism, quantising); spike notes on browser support in this file | S |
| WP2 | Driver `rumbleDriver.ts` with a fake pad in `unit:` (feature detect missing / throwing / rejecting, streaming cadence, stop on inactive, resend only on change, three-failure give-up); `UserSettings.vibration` + `sanitizeVibration` + Settings > Controls row + test pulse; App wiring for `active` (race and not paused and visible and own car) | M |
| WP3 | Hooks: `RaceSession.updateRumble` + one-shots from damage, crash, landing, wreck, explosion, incoming; `RaceAudio` host callback for crash / landing so one detector serves both; `unit:` event-to-pulse mapping (damage by size, shield half, dv thresholds equal `impactCue`) | M |
| WP4 | Feel pass on a real pad (numbers in tuning only); `__game.rumble()` debug (current strong / weak, last pulses) and `?off=rumble`; release notes line; docs section in CLAUDE.md | S |

Checks: `unit:` rumble mix / driver / mapping / settings sanitize, `unit: release notes`, `npm run typecheck`, `npm run sim` and `npm run netsim`
whole (nothing in them should change: a sim determinism run proves the sink is read-only). Manual: a pad in Chrome (hit, crash,
landing, gatling, wreck, boost, Skyhammer), pause and tab switch stop the pad within 100 ms, spectating gives nothing.

## Files touched

Hot shared (keep edits to a few lines, rebase often): `src/race/RaceSession.ts` (sink field, one `updateRumble`, 4 one-shot calls),
`src/app/App.ts` (create the driver, `active` flag, settings apply), `src/app/AppState.ts` + `src/app/Settings.ts` (`vibration`),
`src/ui/menu/settingsView.ts` (one Controls row), `src/config/tuning.ts` (`TUNING.input.rumble`), `src/ui/menu/releaseNotes.ts`.
New or cold: `src/input/rumbleMix.ts`, `src/input/rumbleDriver.ts`, a `src/debug/unitChecks*` suite, `src/audio/RaceAudio.ts` (host callback, small).

## Interactions with the other features

- **Kill cam / replays:** the driver's `active` must be false during a replay or kill cam (the cam owns the view); expose `setActive`
  so the replay owner can mute it. A replay must never replay the pad (it is live-only).
- **Battle arena:** more hits and blasts per minute: the mixer's cooldowns and cap matter; no arena-specific code.
- **Grand Prix:** none beyond the shared results / settings screens. **Upgrades:** the nitro stage lengthens boost: no change.
- Settings / `UserSettings` is shared by Upgrades (progress is a separate store, `app/Progress.ts`), Grand Prix (cup progress) and this:
  each adds an optional field with its own sanitizer, so merge conflicts are line-local.

## Open questions

1. Default `high` or `low`? (Pad owners may find a first-run buzz surprising; `low` is safer, `high` is the point of the feature.)
2. Own item fire tick: on or off by default?
3. Should the Skyhammer warning rumble also fire for a missile lock (the red MISSILE warning)? Proposed yes, weaker.
4. Phones: confirm "no" (Android `navigator.vibrate` only).

## Built (2026-12-20, v0.53.0)

WP1-WP4 landed in one PR. Deviations from the plan:
- The mixer lives in the driver's hands: `RaceSession` talks to a `RumbleSink` (`pulse`, `level`) and the App owns the `RumbleDriver`; `setRumble(sink)` is
  called each frame by `App.syncRumble` (sink null while not in a live race), so the session never needs to know about the pad or the setting.
- Crash and landing come from the car itself (`RumbleFeed` watches `Car.impactSeq` / `lastImpactDv` and air time), not from `RaceAudio`: they work with `?off=audio`. Review round: the feed lives for the whole session (a pause keeps its edge memory), a pad given up on is retried after 30 s, rumble stops when the window loses focus, and the Settings row shows only with a pad that can rumble (else a hint).
- Wrecks come from the own car's wrecking damage event (`showDamageNumber`), with an edge on `car.wrecked` as a backup (1 s cooldown dedupes).
- The browser spike (WP1) could not be done: there was no pad on the build machine. The driver does not depend on the answer; feel numbers are first guesses in `TUNING.input.rumble`
  and need a pass on a real pad (WP4).
- Item-fire tick: off (roadmap): not built, `events.itemTick` is only a placeholder number.
