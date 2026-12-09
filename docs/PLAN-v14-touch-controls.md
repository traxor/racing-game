# Plan v14: touch control schemes (fixed analog joystick + pedals)

Status: done (v0.13.0). Builds on `docs/PLAN-v10-mobile.md` (touch overlay, pointer reducer, settings).

## Goal

Make touch driving smoother and more competitive with two control schemes the player picks in
Settings > Controls > Touch > **Control scheme**:

- **Joystick** (default, easiest): one fixed analog stick does steer + gas + brake/reverse.
- **Pedals** (competitive): the stick only steers (pull down to lift off the gas), the car accelerates by itself, and
  an analog **BRAKE** pedal on the right brakes and reverses. A Pedals-only setting, **Drift**, picks how to
  powerslide: **Brake + steer** (pressing BRAKE while steering at speed starts the slide; no DRIFT button) or
  **Separate button** (a DRIFT button beside the pedal, BRAKE only brakes).

Both write the same `InputState` fields (`throttle`, `brake`, `steer`, `drift`). The vehicle, input merge, sim, bots
and network need no changes: they already take analog values (`RaycastVehicle` scales engine force by `throttle`,
brake force and reverse force by `brake`, the steer angle by `steer`; the protocol sends them at 0.001 resolution).
Tilt steering is out of scope.

## What changes for the player

1. **The stick never moves.** It always sits at its default spot (`defaultStickX/Y`). The floating mode and the
   Floating / Fixed setting are removed.
2. **The thumb may leave the circle.** Once the stick is grabbed, the touch stays on it wherever the thumb goes
   (pointer capture, already in place) until the thumb lifts. Outside the rim the input is full deflection in the
   thumb's direction; the knob stays pinned to the rim, pointing at the thumb.
3. **Analog instead of on/off.** Joystick scheme: gas and brake follow how far the stick is from the centre. Pedals
   scheme: brake follows where the thumb is on the pedal, lift follows how far the stick is pulled down.

## Shared stick (both schemes)

`src/input/touchMath.ts`:

- `stickVector(dx, dy, cfg) -> { nx, ny, r, fromDownDeg }`: the thumb offset scaled to the rim when outside it
  (direction kept), so a thumb far out at 45 degrees gives about 0.71 on each axis, not 1/1 (today X and Y clamp
  separately). `r` is 0..1, `fromDownDeg` 0 = straight down, 180 = straight up.
- `steerFrom(nx, cfg)`: today's deadzone, curve and sensitivity, unchanged.

`src/input/TouchControls.ts`:

- The origin is always `defaultOrigin()`. Remove `floatingOrigin` and its call in `handleMove`, the
  `opts.joystick` branches, and `maxDriftFromCentre`.
- **Grab area**: since the stick no longer comes to the thumb, a touch only grabs it within `grabRadius` (new,
  about 1.6 stick radii) of the centre. Touches in the rest of the old stick zone do nothing (otherwise a stray touch
  far away would be an instant full-lock, full-gas jump). `targetAt` tests the circle instead of the zone rectangle;
  the `.tc-stick-zone` element goes away or becomes the circle's hit area. Left-handed mirroring stays.
- The stick is always drawn at its spot: dimmed when idle (`tc-idle` now applies in every scheme), full opacity while
  held.

## Joystick scheme

`stickToInput(dx, dy, cfg)` (the `gear` argument and `nextGear` go away):

- **Pedal amount** `p` = `r` rescaled past `pedalDeadzone` (about 0.12), then `pedalCurve` (about 1.2).
- **Direction sectors** (from `fromDownDeg`):
  - Forward: within `forwardConeDeg` (100) of straight up, which includes horizontal and a little below, so full lock
    still accelerates. `throttle = p`.
  - Reverse: within `reverseConeDeg` (50) of straight down. `brake = p` (brakes while moving, reverses once
    stopped).
  - The gap between them fades both pedals linearly over `pedalBlendDeg` (15) at each edge: no step anywhere.
- **Auto-accelerate** (existing option, Joystick scheme only): `throttle = 1` except in the reverse cone, where it is
  `brake = p`, `throttle = 0`. No thumb: unchanged (`idleInput`).
- Knob shows the red "R" while `brake > 0`; one haptic tick when the thumb enters or leaves the reverse cone (replaces
  the gear-flip tick).

## Pedals scheme

### Steering stick

Same fixed stick and grab area. X steers as in the Joystick scheme. Y only lifts: pulling down past `pedalDeadzone`
lowers the throttle linearly to 0 at `liftFull` (about 0.8 of the radius); pushing up does nothing. With no thumb on
the stick the throttle is 1 (auto gas). Lifting matters for the powerslide: it tightens the slide angle and opens
the flick window (`driftModel.ts`: `driftSlipThrottle`, `prevThrottle > 0.5 && throttle < 0.3`).

### BRAKE pedal

- Sits in the DRIFT button's corner, as a vertical pill (width = the drift button diameter, height about 1.4x).
  Layout per Drift setting:
  - **Brake + steer**: no DRIFT button. ROOF and BACK move up by the extra height; REAR stays beside the pedal.
  - **Separate button**: DRIFT (drift size) sits left of the pedal on the bottom row; REAR moves above DRIFT, ROOF
    above the pedal, BACK top left of the cluster.
  - Check the fit of both on a small phone in landscape (667 x 375) at all three button sizes; if the separate layout
    does not fit at size L, DRIFT drops to item size there.
- **Analog**: `brake` = the thumb's height on the pedal, bottom = `pedalMin` (about 0.35), top = 1. The pedal keeps
  the touch while the thumb slides off it (clamped to the ends), like the stick.
- While the pedal is held, `throttle = 0` (the vehicle only reverses with the throttle at 0), so: brake while moving,
  reverse once stopped, steering works while reversing.
- **Press while steering = powerslide** (Drift setting **Brake + steer** only; with **Separate button** every press
  is a brake press). Decided once, at touch-down, and kept until release:
  - `|steer| >= pedalDriftSteer` (about 0.3) **and** the car is faster than its class's `driftMinSpeedKmh`: this
    press is a **drift press**: `drift = true`, `brake = 0`. The drift model handles counter-steer, side swaps and
    the exit as with the DRIFT button.
  - Otherwise it is a **brake press**: analog brake / reverse as above. Steering into a corner afterwards does not
    turn it into a drift; lift and press again.
  - The speed check keeps a low-speed press with steering as brake / reverse (backing out of a wall while
    steering must not become a dead drift press).
- Visual: the pill fills with the brake amount; it turns orange with a DRIFT label during a drift press.
- The pedal joins the right cluster's slide group: a thumb on REAR / ROOF / DRIFT can slide onto BRAKE, but a thumb on
  BRAKE only lets go onto DRIFT (pressing harder moves the thumb up the pedal; overshooting onto ROOF must neither drop
  the brake nor fire the item).

### Separate DRIFT button (Drift setting **Separate button**)

- The existing DRIFT hold button (`drift = true` while held), unchanged in behaviour; BRAKE only brakes / reverses.
- Because BRAKE and DRIFT sit side by side in the slide group, one thumb can trail-brake and slide onto DRIFT: the
  brake opens the drift model's flick window (`brake > 0.3`), so brake-then-drift entries work as on a gamepad.
  Sliding back onto BRAKE ends the drift and brakes.
- No car speed is needed in this mode (`setVehicleSource` is still set; it is just not read).

### Car speed for the drift decision

`TouchControls` is input-only and does not know the car. Add `setVehicleSource(fn: (() => { speedKmh: number;
driftMinSpeedKmh: number }) | null)`. `App` sets it when a race starts and clears it when the race ends, reading the
view car (the local player). Without a source (menu, sandbox without a local car) every press is a brake press.

## Pure logic (`touchMath.ts`)

- `stickVector`, `steerFrom`, `stickToInput` (Joystick), `pedalsStickToInput(dx, dy, cfg)` (steer + lift).
- `pedalPressKind(steer, speedKmh, driftMinKmh, driftMode, cfg): "brake" | "drift"` (always `"brake"` when
  `driftMode` is `"button"`).
- `pedalAmount(thumbY, pedalTop, pedalBottom, cfg)`: the clamped 0..1 position mapped to `pedalMin..1`.
- `combinePedals(stick, press, amount)`: the final `{ steer, throttle, brake, drift }` for the Pedals scheme.
- The pointer reducer gains a `"pedal"` control (in `SLIDE_GROUP`) and a `"stick"` target from the grab circle; the
  `stickZone` target goes away.

## Settings and menu

- `TouchSettings` (`app/AppState.ts`, `app/Settings.ts`): add `scheme: "joystick" | "pedals"` (default `"joystick"`),
  and `pedalDrift: "brake" | "button"` (default `"brake"`), drop `joystick`. Loading ignores an old `joystick`
  value; no settings version bump.
- `ui/menu/settingsView.ts`: a **Control scheme** segmented control (Joystick / Pedals) with a one-line hint each,
  in place of the Joystick row. The Auto-accelerate row is shown only for Joystick; a **Drift** segmented control
  (Brake + steer / Separate button) only for Pedals.
- `TouchControls.setOptions` switches the layout live (in a paused race too): the pedal, the DRIFT button or both,
  the stick mapping, the coach legend.
- First-race coach (`COACH_LEGEND`): one legend per scheme. Pedals: `BRAKE: HOLD, HIGHER = HARDER`,
  `STEER + BRAKE: POWERSLIDE` (Separate button: `DRIFT: HOLD: POWERSLIDE`), `STICK DOWN: LIFT OFF`. Changing the
  scheme or the Drift setting shows the coach again once (`coachSeen` reset on the change).

## Tuning (`TUNING.input.touch`)

- Remove: `gearSelect`, `gearFlip`, `flipConeDeg`, `maxDriftFromCentre`, `stickZoneWidth`, `stickZoneTopBand`.
- Add: `grabRadius` (1.6, in stick radii), `pedalDeadzone` (0.12), `pedalCurve` (1.2), `forwardConeDeg` (100),
  `pedalBlendDeg` (15), `liftFull` (0.8), `pedalMin` (0.35), `pedalDriftSteer` (0.3), `pedalHeight` (1.4, drift
  diameters).
- Keep: `stickRadius`, `deadzone`, `steerCurve`, `reverseConeDeg`, `sensitivityRange`, the sizes and the rest.

## Work packages

1. **touchMath** (pure): stick vector, Joystick mapping, Pedals mapping, pedal press kind and amount, reducer
   changes. `unit:` checks first (below).
2. **Fixed stick + grab circle** in `TouchControls` and CSS; remove floating; Joystick scheme wired to the new mapping;
   knob "R" and reverse-cone haptic.
3. **Pedals scheme**: pedal element, both layouts (Brake + steer / Separate button) and CSS, slide group, vehicle source from `App`, drift/brake press,
   visuals.
4. **Settings + menu + coach**: `scheme` and `pedalDrift` settings, the two segmented controls, live switch, per-scheme coach.
5. **Docs + version**: this file to done, `PLAN-v10-mobile.md` joystick section and option list, the Mobile entry in
   `CLAUDE.md`; `npm version minor --no-git-tag-version` (player-visible).

1 comes first; 2 and 4 can follow in parallel; 3 needs 1 and 2.

## Checks

`unit:` (`src/debug/unitChecksTouch.ts`), replacing the gear-latch checks:

- Stick vector: inside the rim unchanged; outside the rim same as on the rim in that direction; 45 degrees far out is
  about 0.71 / 0.71.
- Joystick: centre is all zero (auto-accelerate off); inside the pedal deadzone no pedal; throttle rises steadily
  with distance going up; full sideways lock throttles 1; straight down brakes 1, throttle 0; no jump across the
  blend bands (sweep the angle at r = 1, steps under 0.1 per degree); auto-accelerate throttles 1 except in the
  reverse cone.
- Pedals: no thumb anywhere gives throttle 1; stick down lifts linearly to 0 at `liftFull`; stick up does nothing;
  pedal amount from the bottom (`pedalMin`) to the top (1) and clamped outside; a press with steer 0.5 above the drift
  speed is a drift press (drift on, brake 0, throttle 0); with steer 0.1 or below the drift speed it is a brake press;
  the press kind stays until release; with `pedalDrift: "button"` a press with steer 0.5 at speed is a brake press,
  and DRIFT held gives drift on with brake 0.
- Reducer: a touch inside the grab circle grabs the stick, one outside it does nothing; the pedal takes part in the
  slide group; a thumb sliding BRAKE -> DRIFT -> BRAKE re-targets each time.
- Settings: an old `joystick` value loads; an unknown `scheme` falls back to `joystick`, an unknown `pedalDrift` to
  `brake`.
- `unitChecksHudTouch.ts` / `unitChecksMenuTouch.ts`: update for the removed zone and the new settings row.

Whole suite: `npm run sim` stays green (the sim never reads touch input; this guards the shared settings and
reducer code). `npm run typecheck`, `npm run lint`.

Browser (`npm run dev`, `?map=pinewood-ridge&touch=1`, synthetic pointer events, both schemes):

- The stick does not move; touching outside the grab circle does nothing; dragging far past the rim keeps the
  stick, the knob pins to the rim.
- Joystick: `__game.snapshot()` / the input sample shows throttle rising with distance, brake turning into reverse
  once stopped, full lock still throttling.
- Pedals, Brake + steer: auto gas, lift by pulling down, analog brake by pedal height, reverse with steering, a
  powerslide from steer + press at speed, none at low speed.
- Pedals, Separate button: BRAKE never slides; DRIFT slides; a thumb slid from BRAKE onto DRIFT enters a slide.
- Live switch between schemes and Drift settings in a paused race; left-handed layout (both Pedals layouts mirrored);
  console free of errors.

Phone (`npm run dev:lan`, iPhone and Android, landscape): tune `pedalDeadzone`, `pedalCurve`, `forwardConeDeg`,
`liftFull`, `pedalMin` and `pedalDriftSteer` by hand on Pinewood and Canal Quarter, and check the right cluster's fit
at all button sizes.

## Later (not in this plan)

- Tilt steering.
- A "controller connected" tip on mobile (the overlay already hides when a gamepad is used).
