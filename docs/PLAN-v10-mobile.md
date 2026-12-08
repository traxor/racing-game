# Plan v10: mobile (touch, landscape)

Status: **done** (WP0-WP4, WP5 polish items in the overlay; real-device tuning pending). Scope: phones and tablets played in landscape. When the game detects a touch device it switches
to touch controls (a floating joystick for steering and pedals, hold buttons for powerslide and look back, and the item
slots as tap buttons), a touch HUD layout that keeps the thumb zones clear, and a touch-friendly menu. Nothing here
changes the sim, the protocol or the `npm run sim` results. Touch is one more source for the same `InputState`.

## Where we are

- **Input:** `input/Input.ts` merges the keyboard and every gamepad into one `InputState` (`types.ts`: throttle,
  brake, steer, drift, useItem, useSecondary, lookBack, reset). Offline the session owns an `Input`
  (`RaceSession.ts:545`); online the App owns one (`App.ts:851`). There is no touch path at all. The canvas already has
  `touch-action: none` (`index.html`).
- **Device tracking:** `input/InputDevice.ts` knows `"kbm" | "pad"` (last used, for button prompts). The HUD reads it
  through `HudState.inputDevice` / `padStyle` (`RaceSession.ts:1735`).
- **HUD:** `ui/hud/Hud.ts` is Babylon GUI, authored at `idealHeight = 1080` with fixed pixel offsets. Speed, tach and
  HP are bottom right, the damage diagram sits to their left, the item panel (ROOF slot plus FRONT / REAR mini slots
  and an AIM BACK strip) is top left, lap / position top right, the minimap bottom left and the timer top centre. On a
  phone in landscape both bottom corners are under the thumbs, so the speed readout and the minimap would sit under
  the controls.
- **Items and buttons:** every item names its button in `TUNING.weapons.items.*.button`: `primary` = the roof item
  (Seeker, Darts, Tail-gunner, Hornet, Gatling: the Gatling fires while held), `secondary` = the rear item (Flares, Oil,
  Spikes, Barrier, Mine, **Boost**: burns fuel while held), `none` = passive (Ram plate, Rear guard). So "tap an item to
  use it" maps directly: a tap on the roof slot is Primary and a tap on the rear slot is Secondary. Both have to be
  **hold** buttons, not one-shot taps, because the Gatling and the Boost are held.
- **Menu:** `ui/menu/MenuUi.ts` plus `menu.css` (DOM). There are breakpoints at `max-width: 900px / max-height: 640px`
  and `700px` but no `hover: none` / `pointer: coarse` rules. Settings > Controls lists only keyboard and pad.
- **Pause:** Escape only (`App.ts:224`). A touch player has no way to pause.
- **Renderer:** `adaptToDeviceRatio: true` (`main.ts:74`), so a DPR 3 phone renders at 3x. The default preset is
  `high`. Both are too heavy for phone GPUs.
- **Audio:** `AudioSystem.installUnlock` resumes the context on the first pointerdown / keydown / touch. iOS Safari
  only unlocks on `touchend` / `click`, which needs checking.

## Goals

1. A touch device gets touch controls and the touch layout automatically. A desktop never does. A touchscreen laptop
   switches when it is actually touched.
2. Driving is comfortable with two thumbs: the left thumb steers and drives with a joystick, the right thumb holds
   DRIFT and taps or holds the item buttons. Boost (the rear item when it is the Boost, and the pads) is reachable
   without letting go of drift.
3. Nothing important sits under a thumb, a notch or the home indicator.
4. Landscape only. In portrait the game shows "rotate your device" and pauses a running race.
5. Holds 30+ fps on a recent mid-range phone (and 60 on a recent flagship) on the default mobile preset.
6. Pure logic is unit tested, `npm run sim` stays green, and desktop behaviour does not change.

## Design decisions

- **Touch controls are a DOM overlay** (`#touch-controls`, above the canvas, below the menu), not Babylon GUI. Pointer
  Events with per-`pointerId` tracking and `setPointerCapture` give reliable multi-touch. CSS `env(safe-area-inset-*)`
  handles notches, and the overlay doesn't interfere with GUI picking. The Babylon HUD stays the in-race readout.
- **The item buttons are drawn by the overlay.** In the touch layout the HUD hides its top-left item panel, and the
  overlay draws the ROOF and REAR buttons (same SVG icons from `ui/hud/icons/`, plus charges, heat and shield bars).
  To avoid writing the slot logic twice, the per-slot view (icon id, charges text, bar fraction, dim, swap / pop
  flash) moves out of `Hud.updateItems` into a pure `ui/hud/slotView.ts` that both read.
- **Joystick = steer + pedals ("touch to go").** The stick is floating: it appears where the left thumb lands in the
  left zone. X is steer (deadzone, response curve). While the thumb is on the stick the car accelerates. A **gear latch**
  keeps steering and reversing apart: the first move past `gearSelect` picks a gear that holds until release (down,
  within `reverseConeDeg` of straight down = reverse, anything else = forward); a full pull down flips forward to
  reverse and a full push up flips back (`gearFlip`, `flipConeDeg`). Reverse is brake = 1, which brakes while moving
  forward and then reverses, so braking is a full pull down; steering works in either gear. Lifting the thumb
  coasts. This way full lock still accelerates, which a plain "Y = throttle" stick can't do. A setting
  **Auto-accelerate** (default off) keeps the throttle on even with the thumb lifted.
- **Detection** is a pure function over capabilities, not the user agent alone: `(pointer: coarse)` and
  `(hover: none)` plus `maxTouchPoints > 0`. iPadOS reports a Mac user agent, so the UA is only a tie-breaker. The
  result can be overridden by the `?touch=1|0` URL flag and by a setting **Touch controls: Auto / On / Off**.
- **The input device tracker gains `"touch"`**: a touch start sets it, a key or pad press clears it. On a hybrid
  laptop the layout follows the last device used. A phone with a Bluetooth pad hides the overlay while the pad is in
  use.
- Every number goes in `TUNING.input.touch` (deadzones, curve, brake threshold, sizes), following the "every number
  in `config/tuning.ts`" rule.

## Control layout (landscape)

```
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ [II]  MINIMAP(small)   LAP 2/3  00:41.2   ◀MISSILE   HP ▮▮▮▮▯  POS 3/6 │
 │                                                                          │
 │                                                            [LOOK BACK]   │
 │                      (centre: banners, countdown,                        │
 │                       warnings, CHECKPOINT)                    ┌─────┐   │
 │                                                                │ROOF │   │
 │   left zone: floating joystick         182 km/h  4th  ┌────┐   │ tap │   │
 │      ( ◯ )                             ▮▮▮▮▮▮▯▯ tach   │REAR│   └─────┘   │
 │   thumb lands anywhere here            [damage]       │BST │  ┌───────┐  │
 │                                                       └────┘  │ DRIFT │  │
 └──────────────────────────────────────────────────────────────────────────┘
```

- **Left zone** (left ~40% of the width, below the top HUD band, 24 px clear of the left edge for iOS back-swipe):
  floating joystick with a faint idle hint at its default spot.
- **Right cluster** in a thumb arc at the bottom right: **DRIFT** (largest, bottom right corner, hold), **ROOF item**
  (above it, hold: fire / Gatling), **REAR item** (left of DRIFT, hold: drop, or burn the Boost; labelled BOOST with a
  fuel ring when the Boost is mounted), **LOOK BACK** (small, above the cluster, hold). The FRONT mount is passive and
  only shows as a small badge on the ROOF button. An empty mount shows a dim outline and doesn't react. A slot that
  just changed item pulses (the existing swap flash).
- DRIFT and REAR sit side by side so one thumb can roll between them. A slide into a Boost is the main combo.
- **Top bar:** pause button (top left, inside the safe area), a smaller minimap, lap and timer, a compact HP bar plus
  damage diagram, position. The MISSILE warning arrow stays where it is.
- **Speed, gear and tach** move to the lower centre, between the thumbs.
- **RESET** shows as a tappable button only while the stuck hint is up (it replaces the "Press R / Y" text).
- **Options** (Settings > Controls > Touch): auto-accelerate, steering sensitivity (curve), joystick: floating /
  fixed, button size (S / M / L), control opacity, left-handed (mirrors the layout), haptics (Android
  `navigator.vibrate`; iOS Safari has none).

## Work packages

### WP0: Device profile, viewport and orientation

- `src/input/deviceProfile.ts` (pure): `detectTouchProfile({ coarse, hoverNone, maxTouchPoints, ua, minScreenSide })`
  -> `{ touch: boolean; formFactor: "phone" | "tablet" | "desktop" }`, plus `resolveTouchMode(setting, urlFlag,
  detected)`.
- `main.ts` resolves it once and sets `document.documentElement.dataset.touch` / `formFactor`. CSS and the App read
  that. The resolved value also goes to `App` (it is not a global, same as `GraphicsConfig`).
- `index.html`: `viewport-fit=cover, maximum-scale=1, user-scalable=no`, `100dvh` sizing, and `overscroll-behavior:
  none`, `user-select: none`, `-webkit-touch-callout: none` on the body. Block the double-tap zoom and pinch
  (`gesturestart` preventDefault on iOS). Call `engine.resize()` on `visualViewport` resize (the iOS toolbar shows and
  hides).
- **Rotate overlay:** `@media (orientation: portrait)` under `[data-touch]` shows a full-screen "Rotate your device"
  card. The App pauses a running race when the orientation goes portrait and on `visibilitychange` (backgrounding a
  phone app). It does not resume by itself.
- **Fullscreen and lock:** on the first "Race" tap, `requestFullscreen()` plus `screen.orientation.lock("landscape")`
  where supported (Android Chrome). iPhone Safari has neither, so add a `manifest.webmanifest` (`display: fullscreen`,
  `orientation: landscape`, icons) so Add to Home Screen opens full screen. The menu shows a one-time hint for that on
  iOS.
- `unit:` detection table (iPhone, iPad with a Mac UA, Android phone and tablet, touchscreen laptop, desktop) and
  mode resolution.

### WP1: Touch input core

- `src/input/touchMath.ts` (pure): `stickToInput(dx, dy, gear, cfg)` and `nextGear(gear, dx, dy, cfg)` -> `{ steer, throttle, brake }` (deadzone,
  curve, gear latch, auto-accelerate), and a small pointer-assignment reducer: which `pointerId` owns the stick and
  which owns each button, plus slide-on / slide-off between DRIFT and REAR, and release on `pointercancel` / blur.
- `src/input/TouchControls.ts` (DOM): builds the overlay, routes pointer events through the reducer, and exposes
  `sample(): Partial<InputState>` plus `setLayout(opts)`. `sharedTouchControls()` returns the one instance, like
  `sharedInputDevice()`. It is visible only in `race` (hidden in the menu, the pause overlay and results; a lost pointer
  releases everything).
- `Input.poll()` merges the touch sample like a pad: max throttle and brake, the larger |steer|, OR for the held
  buttons. Both owners (`RaceSession`, `App` online) get touch for free.
- `InputDevice`: add `"touch"` and `noteTouch()`. `?pad=touch` and `__game.setInputDevice("touch")` force it.
- `TUNING.input.touch`: `stickRadius`, `deadzone`, `steerCurve`, `gearSelect`, `reverseConeDeg`, `gearFlip`, `flipConeDeg`, `maxDriftFromCentre`
  (the floating origin follows the thumb past this), button sizes per S / M / L.
- `unit:` checks: the stick mapping (centre, deadzone edge, full lock still throttles, the gear latch picks / flips / holds, reverse
  brakes whatever Y is, curve is monotonic, values clamped) and the reducer (two thumbs, slide from DRIFT onto REAR, cancel releases, a third finger
  is ignored).

### WP2: Touch HUD layout and item buttons

- Extract `ui/hud/slotView.ts` (pure) from `Hud.updateItems`: `slotView(mount, item, ctx)` -> icon id, charges text,
  bar fraction and kind (heat, shield, fuel), dim, prompt. `Hud` uses it unchanged on desktop (no visual change; check
  it against a screenshot).
- `Hud` takes `layout: "desktop" | "touch"` in `HudOptions` plus `safeArea` insets in 1080p units. The App measures
  `env(safe-area-inset-*)` once with a probe element and on every resize. The touch layout:
  - hides the item panel and the AIM BACK strip (the overlay owns them);
  - moves speed, gear and tach to the lower centre, HP and damage to the top bar, and the minimap to a smaller frame at
    the top left next to the pause button;
  - scales text up about 1.15x because phone screens are physically small (tune on a device);
  - turns the stuck hint into a RESET button (the overlay) and the `itemPrompt` prompts into none (touch has no
    keycaps).
- Live switching: when the device changes during a race (pad <-> touch), `Hud.setLayout()` repositions the existing
  controls. It must not rebuild them (rule: nothing built after `raceReady`), so each control gets both offsets at
  construction and switching only swaps them.
- `TouchControls` ROOF and REAR buttons render `slotView` output: the SVG icon (decoded once by `iconCache`), charges,
  a ring for heat (Gatling, red when locked), shield seconds and Boost fuel, and a disabled look while wrecked or not
  racing.
- A pause button in the overlay calls `app.pause()`. The pause overlay already exists.
- **First-race coach:** during the first countdown on a touch device, translucent labels over the zones (STEER + GO,
  DRIFT, TAP ITEMS). Stored in settings as seen.

### WP3: Menu and screens on touch

- `menu.css` under `[data-touch]` and `@media (hover: none)`: 44 px minimum targets, no hover-only states (the
  `.big-btn:hover` skew becomes `:active`), and a landscape layout that fits 360-430 px of height: two columns
  where it is one today, panels that scroll inside instead of the page, and a smaller title.
- **Map select and garage:** cards in a horizontal swipe row. The garage turntable rotates on drag (pointer events on
  the preview). Paint swatches get bigger.
- **Settings:** the Controls tab shows a touch diagram plus the touch options when touch is active (keyboard and pad
  tables collapse behind a toggle). New `UserSettings.touch` = `{ mode, autoAccelerate, sensitivity, joystick,
  buttonSize, opacity, leftHanded, haptics, coachSeen }`. Parse it like `carClass`: a missing or invalid field falls
  back on its own, with no version bump. `unit:` parse checks.
- **Online lobby:** name entry works with the on-screen keyboard (no layout jump: `visualViewport` offset) and the
  join / ready buttons are reachable.
- **Hidden on touch:** the Sandbox entry (desktop dev tool) and keyboard hints in the loading tips (`loadHints.ts` gets
  touch variants).
- Results and pause screens: big Restart / Continue / Menu buttons.

### WP4: Mobile performance defaults

- **First-run preset** by form factor when there is no saved setting: phone -> `low`, tablet -> `medium`. The user
  can still change it.
- **Cap the device pixel ratio:** create the engine with `adaptToDeviceRatio` and then
  `setHardwareScalingLevel(dpr / min(dpr, cap))`, with `TUNING.graphics.touchDprCap` = 2 for tablets and 1.5 for
  phones. Combined with `renderScale` and `dynamicResolution` (already on in low and medium).
- **Frame cap** option 30 / 60 (`FrameClock` skips frames), with 30 as the phone default, to manage heat and battery.
  Measure first: the sim tick is fixed, so this is render only.
- **Audio on touch:** engine voices for the view car plus the 2 nearest instead of 3, and check the AudioWorklet cost
  on a mid-range Android. Unlock on `touchend` as well as `pointerdown` (iOS).
- **Memory:** iOS Safari kills tabs at about 1.5 GB. Check the peak per map with `textureQuality: low` and the menu
  backdrop plus race scene overlap (`AssetLibrary` reuse). Drop the backdrop scene before a race on phones if needed.
- Check WebGPU on iOS Safari and Android Chrome, keeping WebGL 2 as the fallback. Read the first validation warnings on
  each (the 16-varyings rule applies on mobile GPUs too).
- `__game.perfSweep` runs on a device through remote inspector (Safari Web Inspector, `chrome://inspect`). Record a
  cost card per map for one iPhone and one Android phone in this doc.

### WP5: Feel and polish

- Tune the stick: steering curve and deadzone per class feel (`handling:` scenarios don't cover touch; test by hand
  with a timed lap per map against the keyboard).
- Haptics (Android): short pulse on pickup, hit, landing, drift start. Behind the setting, never in the sim.
- Control opacity drops while nothing is pressed for 3 s and comes back at the next touch.
- Left-handed mirror and S / M / L sizes checked on a 5.4" phone and a 13" tablet.
- Optional, later: drag-to-place custom layout (an edit mode in Settings that stores positions).

### WP6: Verification

- **`unit:`** suites: deviceProfile, touchMath (stick plus reducer), slotView (same output as the current HUD for
  every item), settings parsing of `touch`.
- **`npm run sim`** stays green and deterministic (no sim change). `npm run lint` and `typecheck` pass.
- **Browser, automated:** a Playwright probe (`scripts/probes/touchProbe.ts`) with an `isMobile` / `hasTouch`
  landscape device: boots `?map=test-oval&touch=1`, drives a lap with synthetic multi-touch (stick plus DRIFT plus a
  REAR tap with a Boost given through `__game.giveItem`), and asserts on `__game.snapshot()` (speed, drift, item used).
  Screenshots of the HUD at 844x390, 932x430 and 1180x820 for the record.
- **Built-in browser pane:** `resize_window` emulates touch only below 768 px wide (portrait), so use it to check the
  rotate overlay. Check the landscape layout with `?touch=1`.
- **Real devices:** the dev server must be HTTPS on the LAN (AudioWorklet and WebGPU need a secure context): add
  `@vitejs/plugin-basic-ssl` behind an `npm run dev:lan` script with `--host`. Test on iPhone Safari (browser and home
  screen), iPad Safari and Android Chrome: controls, safe areas, rotate and pause, audio unlock, fps per map, and a
  10-minute thermal run.
- Desktop regression: screenshot the desktop HUD before and after WP2. The two must match.

## Order and sizes

WP0 and WP1 first (playable on a phone with the desktop HUD). Then WP2 (the real touch layout), then WP3 and WP4 in
parallel (they touch separate files: menu CSS / views vs engine / settings / audio), then WP5 and WP6. Rough sizes:
WP0 S, WP1 M, WP2 L, WP3 M, WP4 M, WP5 S, WP6 M.

## Risks

- **Phone GPU cost** is the biggest unknown: the game is draw-call bound on WebGPU already. The `low` preset at
  DPR 1.5 plus a 30 fps cap may still be too heavy on Canal / Skyline. Fallback: a phone-only `mobile` preset (no
  shadows, foliage 0.2, draw distance 0.5).
- **iOS Safari:** no Fullscreen API on iPhone, no orientation lock, no vibrate, strict tab memory, back-swipe from the
  left edge. Mitigated by the manifest, the rotate overlay and the left-edge margin, but not fully solvable.
- **Babylon GUI and DOM HUD split:** the item buttons are DOM while the rest of the HUD is GUI. Mitigated by the
  shared `slotView` and the same icons.
- **Thumb occlusion** of the action in the lower corners: the camera framing may need a small upward offset on touch
  (`CarCamera` target height). Decide on a device.
- **Accidental browser gestures** (pull-to-refresh, pinch, text selection) during play: covered in WP0 and tested on
  each browser.
