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
  `driftEntrySteer` (or |β| > `driftEntryBeta`). The side is latched at entry. A brake or a throttle lift within
  `driftFlickWindow` before the entry makes it a flick, with a faster swing (`driftFlickBoost`).
- **Holding:** entering becomes holding at `driftHoldFrac` of the target angle, or after `driftEnterTime`.
- **Side swap (S-bends):** holding the opposite steer (> `driftSwitchSteer`) first shrinks the angle toward the
  counter angle. After `driftSwitchTime` the side re-latches and the car swings to the other side.
- **Exit:** the button is released, the speed drops below the minimum minus `driftExitSpeedMargin`, the car is
  airborne longer than `driftAirTime`, or it spins (|β| > `driftSpinBeta`). The exiting phase lasts `driftExitTime`.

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
- **Exit:** `driftExitAlign` of the remaining slip is closed by turning the velocity toward the nose (its magnitude
  is kept, at most `driftExitMaxTurn`). The rest is closed by the nose, critically damped, at `driftExitK`, swinging
  back at most `driftExitYaw`. You leave the drift going where the
  nose points, with no snap oversteer. The drift forces fade at `driftExitBlendRate`.

### Classes

| | Striker | Bulwark | Wasp | Lance |
|---|---|---|---|---|
| counter / neutral / full (deg) | 6 / 28 / 48 | 5 / 24 / 42 | 7 / 32 / 52 | 5 / 26 / 45 |
| `driftSlipRate` (rad/s) | 0.7 | 0.55 | 0.88 | 0.62 |
| `driftSlideFriction` / `driftEngineCut` | 0.7 / 0.3 | 0.55 / 0.25 | 0.6 / 0.25 | 0.8 / 0.35 |
| character | baseline | slowest rotation, keeps momentum | quickest, biggest angle | scrubs the most |

Bots never press drift (`src/ai/Controller.ts`), so the `ai:` and `balance:` numbers don't depend on the drift.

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

## Checks and tools

- **`npm run sim -- handling -v`** (`src/debug/handlingScenarios.ts`, lead-owned) runs per class:
  - a gradual entry that keeps opening (never wobbling back) up to `driftSlipFull`, within the cap;
  - speed kept with throttle, sliding friction (coasting and deeper slides lose more), path turn;
  - modulation and counter-steer;
  - side swap and clean exit;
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
