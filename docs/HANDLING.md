# Handling: powerslide and grip feel

The car is a raycast vehicle (`src/vehicle/RaycastVehicle.ts`): per-wheel spring rays, hand-tuned lateral grip and
drive forces on a Havok rigid body. Every number is in `TUNING.car` (`src/config/tuning.ts`), with per-class
overrides in `TUNING.carClasses`. This page covers the powerslide (the drift button) and the grip-feel terms.

## Powerslide

A powerslide is a controllable drift. The car keeps its momentum (the direction of travel) while the body yaws
toward the steering. Holding the steer keeps the nose rotating into the turn at a steady rate, up to the class's
full-steer angle. Centring the steer settles the angle, counter-steer closes it, and sliding friction costs speed in
proportion to the angle. The game controls a **slip angle** β, the heading minus the velocity direction on the ground (+ = nose right
of travel). The drift's side is +1 for right and −1 for left, so β · side > 0 means the nose points into the turn.

### Pure logic (`src/vehicle/driftModel.ts`, `unit: powerslide model`)

**`driftTargetSlip`** sets the angle the drift aims for. Steer into the turn (steer · side) interpolates three
angles:
- `driftSlipCounter` at full counter-steer;
- `driftSlipNeutral` with the steering centred;
- `driftSlipFull` at full steer into the turn.

Then it adds:
- throttle × `driftSlipThrottle` (lifting tightens the angle);
- the off-road share × `driftSlipLoose`;
- rear grip lost to damage × `driftSlipDamage`.

The result is capped at `driftSlipCap`.

**`stepDriftPhase`** runs the phases: idle → entering → holding → exiting → idle.
- **Entry:** the button is held, the speed is above `driftMinSpeedKmh`, 2+ wheels are down, and |steer| >
  `driftEntrySteer` (0.02: any steer past the stick deadzone, so an analog thumb does not need a set deflection; or |β| > `driftEntryBeta`). The side is latched at entry. A brake or a throttle lift within
  `driftFlickWindow` before the entry makes it a flick, with a faster swing (`driftFlickBoost`).
- **Holding:** entering becomes holding at `driftHoldFrac` of the target angle, or after `driftEnterTime`.
- **Side swap (S-bends):** holding the opposite steer (> `driftSwitchSteer`) first shrinks the angle toward the
  counter angle. After `driftSwitchTime` the side re-latches and the car swings to the other side.
- **Exit:** the button is released, the speed drops below the minimum minus `driftExitSpeedMargin`, the car is
  airborne longer than `driftAirTime`, or it spins (|β| > `driftSpinBeta`). The exiting phase ends on a condition:
  |β| < `driftExitDoneDeg` and |yaw rate − grip yaw rate| < `driftExitDoneYaw` after at least `driftExitMinTime`, or at
  `driftExitMaxTime` at the latest (`DriftStepInput.yawErr`). `gripYawRate` is the steady yaw rate the front wheels ask
  for, v·tan(δ)/L capped at a_lat/v, with the sign of the steer (positive = right turn = positive yaw rate about +Y).
- **Re-entry:** pressing the button again while exiting goes back to entering (phase time 0) if the button was up at the
  exit or at some tick since (`DriftPhaseState.exitReleased`, so holding it through a speed/spin exit is not a press),
  the speed is above `driftMinSpeedKmh`, 2+ wheels are down and |β| is below the spin angle. The side is kept unless the
  steer is beyond `driftSwitchSteer` the other way, then it is latched from the steer.

`drifting` (the display flag for HUD, skid marks, smoke and the network flag) is true while entering and holding.

### Forces (`RaycastVehicle.update`, while `driftBlend` > 0)

- **Yaw:** target yaw rate = the path's turn rate + the slip-angle rate. The slip-angle rate is
  `driftYawK` · (β* − β·side) (×`driftEnterBoost` while entering), clamped:
  - it opens at most at `driftSlipRate`, scaled by front damage (`mods.steerSpeed`) and faster with a flick
    (`driftFlickBoost`). This is why the car rotates steadily instead of snapping to its angle;
  - it closes at most at `driftSlipReturnRate`.

  The yaw rate follows that target at `driftYawGain`, capped by `driftYawMaxAccel`. The nose may swing back out at
  most `driftCounterYaw`, so counter-steer shrinks the angle instead of flinging the car the other way.
- **Momentum:**
  - The tyres give up `driftRearRelief` / `driftFrontRelief` of their lateral grip, so they stop fighting the yaw
    control.
  - One centre-of-mass force perpendicular to the velocity turns the path instead:
    `driftTurnShare` × mu × (g + downforce/m), ramped in over the first `driftTurnRampDeg` of slip and scaled by
    off-road grip and rear damage.
  - The speed limiter reads the speed along the velocity while drifting, so a drift can't beat top speed.
- **Speed:** sliding-tyre friction of (`driftSlideFriction` + off-road `driftScrub`) × g × |sin β| along −v. The
  further the travel direction is from the nose, the harder the tyres scrub. `driftEngineCut` takes part of the engine
  force away. `driftCoastRelief` removes most of the engine braking; the sliding friction already slows a coasting
  slide. A shallow slide on the throttle holds its speed, a deep one costs speed, and lifting off bleeds it fast.
- **Exit (regrip):** when the rear tyres regain grip, the path turns toward the nose and the yaw rate decays smoothly onto
  the grip yaw rate (`gripYawRate` of the actual smoothed front wheel angle, a_lat = mu · (g + downforce · v² / m)).
  - Yaw target = grip yaw rate + `noseShare` · max(−`driftExitK` · (1 − `driftExitAlign`) · β, −`driftExitYaw`), with
    `noseShare` = 1 − clamp(steer · side, 0, 1). Steer held into the turn: the nose keeps rotating into it and just slows
    to normal cornering, never swinging back. Steer centred: the grip rate is 0, so it decays to 0 and the nose closes
    the slip as before. Counter-steer: the grip rate is negative, the nose may swing back. The yaw follows its target at
    `driftExitYawGain`, at most `driftExitYawMaxAccel` (softer than the drift's own).
  - The velocity is rotated toward the nose (magnitude kept, at most `driftExitMaxTurn`) at `driftExitK` ·
    `alignShare` · β, `alignShare` = `driftExitAlign` + (1 − `driftExitAlign`) · clamp(steer · side, 0, 1): held steer
    closes all of it by the path.
  - The drift forces (tyre relief) hand back with the slip: `driftBlend` targets |β| / `driftExitRegripDeg` (clamped
    0..1), falling at most at `driftExitBlendRate`.
  - Numbers: `driftExitYawGain` 3.5, `driftExitYawMaxAccel` 3, `driftExitRegripDeg` 15, `driftExitDoneDeg` 3,
    `driftExitDoneYaw` 0.15, `driftExitMinTime` 0.15, `driftExitMaxTime` 1.0.

### Classes

| | Striker | Bulwark | Wasp | Lance |
|---|---|---|---|---|
| counter / neutral / full (deg) | 6 / 28 / 48 | 5 / 24 / 42 | 7 / 32 / 52 | 5 / 26 / 45 |
| `driftSlipRate` (rad/s) | 0.7 | 0.55 | 0.88 | 0.62 |
| `driftSlideFriction` / `driftEngineCut` | 0.7 / 0.3 | 0.55 / 0.25 | 0.6 / 0.25 | 0.8 / 0.35 |
| character | baseline | slowest rotation, keeps momentum | quickest, biggest angle | scrubs the most |

Hard and expert bots press drift in the corners the drift plan picks (`src/ai/DriftPlan.ts`, `DriftControl.ts`, docs/AI.md "Powerslides"); easy and medium never do. The `balance:` numbers (the limit autopilot) don't depend on the drift; the `ai:` pace numbers do for hard and expert.

## Grip feel

- **Steering:** the steer angle follows the input at `steerSpeed` when turning in, and at `steerReturnSpeed` when
  unwinding or reversing. Speed-sensitive steering is set by `steerAngleAtTopSpeed` and `steerCurve`.
- **Cornering scrub:** a speed-opposing force of `corneringDrag` × the net lateral tyre force. It needs steer input,
  is full below `corneringDragFromKmh` and eases to `corneringDragFast` above, fades with body slip
  (`corneringDragSlipDeg` + `corneringDragFadeDeg`) and in a drift, and is capped by `corneringDragMaxAccel`.
  Full-lock turns stop gaining speed.
- **Tyre load sensitivity:** `tyreLoadFactor` scales mu by (1 − `loadSensitivity` · (N / N_static − 1)), clamped to
  0.75–1.05. Weight transfer costs a little grip, and braking shifts grip forward.
- **Camera** (`TUNING.camera`): while drifting, the yaw lean blends from `velocityLean` up to `driftLean`, and the
  FOV widens by `driftFovAdd`. Both blend at `driftBlendRate`. The acceleration pull-back follows the travel speed,
  not the forward component. The forward component drops by cos β in a slide and jumps back on the exit, which read
  as a boost.

## Recovery: flipped and stuck

- **Flip-back in place:** upside down / on the side (up.y < 0.35) and under 4 m/s for `flipRecoverTime` (1.2 s):
  `Car.recoverUpright()` puts the car back on its wheels where it is, same heading.
- **Stuck hint:** when that does not free the car (wedged against a wall, falling back over on a slope, high-centred
  on a log or ramp edge with the wheels in the air) `vehicle/stuckDetector.ts` counts the time the car is not drivable
  (up.y < 0.5 or fewer than 3 wheels grounded) without moving more than 1.5 m. After 5 s the HUD shows "STUCK? Press R / Y
  to reset". Being drivable for 0.5 s in a row clears the timer (a bounce does not); a teleport or respawn resets it,
  the in-place flip-back does not. Numbers: `TUNING.car.stuck`. Online the server's detector sets `CAR_FLAG_STUCK` and
  the client shows the hint from the flag (additive, no protocol version bump).
- **Manual reset, any time:** R / pad Y (`InputState.reset`, rising edge) teleports to the last passed checkpoint. The
  game never does it by itself. Bots use the same button (`ai/Recovery.ts`).

## Ice

Frostline Pass (`docs/PLAN-v8-snow.md`) has ploughed ice lanes (`MapDefinition.surfaces`, kind `ice`) and a frozen lake
(`TerrainSpec.frozen`). Each wheel knows its surface (`RaycastVehicle`: `WheelState.surface`, from `surfaceOfHit` over
`markSurfaceBody` WeakSets; ice bodies are in the ICE collision group only, every ground ray and car mask uses
`GROUND_QUERY = GROUND | ICE`). The lake's sheet counts as snow for the surface kind but is flagged `isIceSheetBody`
(its ice-only look is the plain white sheet; only the ploughed lane is grippy-slick ice).

Numbers (`TUNING.car.ice`, per-class overrides in `TUNING.carClasses.<id>.ice`, all asphalt = 1):

| | gripFactor | tractionFactor | driftAngleScale |
|---|---|---|---|
| default / Striker | 0.42 | 0.5 | 1.15 |
| Bulwark | 0.44 | 0.44 | 1.25 |
| Wasp | 0.47 | 0.54 | 1.08 |
| Lance | 0.38 | 0.47 | 1.15 |

Shared: `rollingFactor` 0.6, `driftScrubScale` 0.4, `steerReturnScale` 0.7, `floor` 0.22 (lowest combined ice x oil x knock
grip, `vehicle/iceGrip.ts`). Lateral grip and mu scale by `gripFactor`, drive and brake force by `tractionFactor`, rolling by
`rollingFactor`; drift angle, scrub and steering return blend by the fraction of grounded wheels on ice, so half on ice is
half the effect. Asphalt and grass expressions multiply by exactly 1 (every `handling:` scenario is unchanged).

Snow profile (alpine maps, off-road): `TUNING.car.snow` speed x0.85, grip x0.9, wobble x0.6 (Wasp 0.9 / 0.95, and off-road overrides: Wasp wobble 0.03, driftScrub 0.22 (not snow-scaled: driftScrub is used as is), Lance grip 0.85).

Measured (`npm run sim -- ice -v`, test slab = a 103 x 300 m ICE box 3 cm over the oval infield):

| class | brake 100 to 0, ice / asphalt | lateral g at 60 km/h full lock, ice / asphalt | held slide |
|---|---|---|---|
| Striker | 1.99x (40.7 m vs 20.4 m) | 0.97 / 2.19 (x0.44) | beta 58 deg |
| Bulwark | 2.26x | 0.93 / 2.16 (x0.43) | beta 55 deg |
| Wasp | 1.85x | 1.10 / 2.32 (x0.47) | beta 58 deg |
| Lance | 2.12x | 0.77 / 1.93 (x0.40) | beta 54 deg |

A held slide keeps its angle within 1 degree of spread at about 0.8 of the entry speed; straight throttle on ice has no yaw.
Checks (`handling: <class> ice`): I1 braking ratio 1.8 to 2.4, I2 lateral g 0.6 to 1.3 and ratio 0.3 to 0.6, I3 slide angle and
speed kept, I4 straight line, I5 oil on ice.

Skid marks (`TUNING.skidMarks.ice`): on ice the strips are narrow (x0.55), pale (multiply colour above 1, so the dark ice
brightens), short-lived (x0.25); in snow (`offRoad.color.alpine`) they are deep grey-blue ruts. Alpine off-road wheels throw
white snow spray instead of dust (`Particles`, `snow` option).

## Checks and tools

- **`npm run sim -- handling -v`** (`src/debug/handlingScenarios.ts`, lead-owned) runs per class:
  - a gradual entry that keeps opening (never wobbling back) up to `driftSlipFull`, within the cap;
  - speed kept with throttle, sliding friction (coasting and deeper slides lose more), path turn;
  - modulation and counter-steer;
  - side swap and clean exit (H6: release with the steer centred; H6b: release with the steer held, the yaw rate must
    stay positive and smooth, no opposite slip; H6c: release and press again re-enters on the same side);
  - straight tap and low speed;
  - determinism and state round trip;
  - grass, damage, boost and grip feel (H14).
- **`node scripts/run-ts.mjs scripts/probes/drift.ts [class] [kmh]`** prints yaw rate, slip and speed for grip, drift,
  counter and release runs (`V=1` for a time series).
- **`CarSnapshot.slipAngle` / `yawRate` / `driftPhase`** are in the debug API (`window.__game.snapshot().player`).
- **After a tuning change:**
  - run `handling`, `drift`, `determinism` and `unit`;
  - if the grip changed, also run `cars`, `balance` and `ai:`, and update `TUNING.ai.classGrip` to the measured
    skidpad (ratio 0.97–1.03).
