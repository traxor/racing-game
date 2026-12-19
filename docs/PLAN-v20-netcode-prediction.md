# Plan v20: responsive online driving (own-car prediction, server stays authoritative)

Status: **v20 done** (WP0-WP2 v0.20.0, WP3 v0.21.0, WP4 v0.22.0, WP5 v0.23.0, 2026-12-11). This is "step 3" from `docs/PLAN-v2.md` ("predict the own car on the client"). WP2 shipped as
version 0.20.0 (minor: player-visible). Not done (needs hardware): a real-phone / 4G check, see "As built (WP5)".

## Goal

1. **Online steering and pedals feel like offline.** Your own car reacts to your input on the next tick, whatever the
   ping. Today the delay is about 150 ms at 15-20 ms RTT.
2. **Cheating gets no easier.** The server keeps running the race from inputs alone, and the client never sends a
   position. Prediction only changes what the client *draws*.
3. **Corrections are rare and invisible.** In clean driving the client and server agree exactly. After a contact or a
   hit, the shown car blends into the server's answer and never snaps.

## Why it feels sluggish today (checked in the code)

On a client, the own car is a replica proxy like every other car. `RaceSession.updateReplica` places it from snapshots
at `serverTick() - interpDelayTicks()`. Following one steering input at 20 ms RTT (60 Hz ticks):

| Stage | Where | Ticks | ms |
|---|---|---|---|
| Input stamped for a future server tick: `ceil(rtt/2) + 2 + leadBonus` | `NetClient.leadTicks` | 3 | 50 |
| Server runs that tick, a snapshot goes out every 2 ticks | `ServerRace`, `SNAPSHOT_EVERY` | 0-1 | ~8 |
| Own car drawn `interpDelay` behind the estimated server tick (min 6, adaptive up to 30) | `InterpDelay`, `INTERP_BASE_TICKS` | ≥ 6 | ≥ 100 |
| **Sampled input to drawn car** | | **≥ 9** | **≥ 150** |

Offline, the same input acts on the next tick (about 8 ms on average). The RTT is only a small part of the online
delay. Most of it is the fixed input lead margin plus the 100 ms jitter buffer, and both are there to keep the
*remote* cars smooth. That is why it feels slow even on a 15 ms link. At 150 ms RTT it grows to about 300 ms.

Already in place:
- **Bit-exact replay.** `Car.getState/setState` (`vehicle/CarState.ts`, documented as "multiplayer prediction /
  reconciliation") restore a car exactly. Restore + replay is bit-identical in one process (`stateRoundTrip`), and
  netsim replays the server race bit-exactly from the recorded inputs. Only the first tick after a session is created
  differs, by ~1e-5 m.
- **Server and client run the same code.** Server and client run the same `RaceSession`, `Car`, `RaycastVehicle` and
  Havok WASM.
- **Inputs-only protocol with validation.** `server/validate.ts` clamps values, keeps a tick window and a rate limit,
  and kicks after too many violations. `InputQueue` repeats the last input when one is late.
- **Socket and loop.** `setNoDelay(true)` is already set on the socket. The server loop never skips ticks.

## Options considered

| | A. Shorter delay only for the own car | **B. Prediction + reconciliation (recommended)** | C. Client-authoritative own car, server checks it |
|---|---|---|---|
| Idea | Draw the own car at the newest snapshot, extrapolated | The client simulates its own car from its inputs, then rewinds and replays from each server state | The client sends its car state, and the server accepts it if it looks plausible |
| Input delay at 20 ms RTT | ~70 ms | **~0 (one tick, like offline)** | ~0 |
| Cheat surface | unchanged | **unchanged (inputs only)** | Speed and teleport hacks up to the tolerance, "no damage", desync between clients |
| Corrections | none, but jittery | after contacts and hits, blended | none for yourself; other players see your hacks |
| Effort | small | large | large, plus an anti-cheat model |

**C is rejected.** Even "trust but verify" with a small tolerance leaks. A client that always reports +0.25 m ahead of
the server's answer has a speed hack worth +15 m/s at 60 Hz, and it never trips the check. Option B gives the same
local feel and leaves the server as the only source of truth. "Server verification" then comes for free: the server
does not verify the client's physics, it *computes* them. A cheater can only send inputs, which is what an honest
player sends too. Bots that drive through inputs stay possible under every option.

A is a useful first measurement (WP0 can flag it on), but it is not a fix. It still has the lead and RTT delay, and it
jitters.

Not planned:
- **Full-world GGPO-style rollback.** It would mean rolling back Havok with 8 cars, barriers and projectiles. Havok has
  no cheap world snapshot, so this is impractical. We roll back only the own car.
- **Lag-compensated hit detection.** The Gatling auto-aims on the server and missiles home, so there is nothing to
  favour the shooter with. It would also make the server trust the client's time.

## Design

### A. What the client predicts

One car, its own, and only while it races. Spectating, finished, retired and pure-spectator clients stay pure replicas,
as today.

In `RaceSession` replica mode, the own car becomes a **predicted racer**:
- Its Havok body is DYNAMIC instead of ANIMATED (`Car.makeReplicaProxy` is skipped for it).
- Each tick the client runs the same per-car step as the authoritative tick, in the same order: input, rising edges
  (reset), `car.update`, the own car's boost pads and surfaces, physics step, `postPhysics`, oil grip from the
  replicated hazard list (`GroundHazards` is pure data). It also runs the countdown hold, which comes from the snapshot
  clock's GO tick.
- That step is **extracted from `RaceSession.tick()`** into one function that both the authoritative tick and the
  predicted tick call (`stepCarCore` or similar). Sharing it is what makes the two match bit for bit. A copy would
  drift.
- **What stays server-only:** item rolls (server RNG), hits, damage, wrecks and respawns, punctures and mine blasts,
  ice holes breaking, repair kits, gates and laps. The predicted car receives their *results* through the server state
  it is reset to (hp, part damage, knock and slide timers, loadout, all in `CarState`). Damage that changes handling
  therefore carries into the replay.

The predicted tick is `nextInputTick`. The client simulates tick T locally at the moment it samples and sends the input
for T, so `NetClient` and the predictor share one tick counter. The lead stays as it is for the server's sake (inputs
must arrive in time). Its latency is now hidden, so its margin can grow (+2 to +3 or +4 ticks) to cut late inputs, and
with them corrections, at no cost to feel.

### B. Reconciliation

The pure module `net/Prediction.ts` is DOM-free and unit-tested:
- **History.** A ring buffer per predicted tick t holds the input for t and the `CarState` after t. It keeps about 2 s
  (`INPUT_FUTURE_WINDOW` + RTT headroom).
- **Server state.** Each snapshot carries, *for the receiving client only*, its car's full `CarState` at tick S. It also
  carries the input the server actually applied at S (it differs from ours when ours was late and the server repeated
  the last one) and the own racer's gate state (`RaceManager.getCarState`, needed to predict a reset to the last
  checkpoint).
- **Compare.** Compare it with `history[S]`. If the two agree within ε (position 1 mm, velocity 1 cm/s, the discrete
  fields equal: drift phase, wrecked, loadout, gear), drop the history up to S and stop. **No replay in clean
  driving.**
- **Replay.** Otherwise: remember the drawn pose, `setState(server@S)`, swap in the server's applied input for S if it
  differs, and re-run ticks S+1 … now from the stored inputs. Before each replayed tick, place the remote-car proxies at
  their poses for that tick (see C). Each replayed tick is a Havok step in which only the own car is dynamic, so it is
  cheap. Replay is capped (`MAX_REPLAY_TICKS`, ~30). Past the cap, or on a teleport (respawn, reset over 12 m), the car
  is set and snaps.
- **Visual smoothing.** The difference between the old drawn pose and the replayed pose becomes a render offset
  (position and rotation) that decays with a ~120 ms half-life, faster for small errors. It snaps above
  `TELEPORT_DISTANCE`. The physics body is always exactly at the replayed state. Only the mesh and camera target carry
  the offset, through the existing interpolated-render path (`restorePhysicsPose`). `CarCamera`'s spring absorbs the
  rest.

**Determinism across browsers.** The server runs on Node (V8). Clients run V8, JavaScriptCore or SpiderMonkey. WASM
floats are deterministic, but JS `Math.sin/cos/exp/pow/atan2` are not guaranteed to round identically across engines.
Safari and Firefox clients may therefore drift by a few ULPs a tick. The ε threshold absorbs that: when the drift
crosses ε, one replay re-aligns the car with a sub-millimetre correction. WP1 measures it. If it is large, the fix is a
small deterministic maths shim (`core/dmath.ts`) for the handful of calls in the car step.

### C. Remote cars on the own car's timeline (forward simulation, the Rocket League model)

The own car is now drawn about `lead + rtt/2 + interpDelay` ticks *ahead* of the interpolated remote cars: ~9 ticks at
low ping, 8 m apart at 200 km/h. Without a fix, a car alongside you would look a car length behind, and contacts would
be computed against cars that are no longer there.

The industry answer for vehicles (Rocket League, Jared Cone, GDC 2018 "It IS Rocket Science!") is to **simulate the
nearby remote cars forward** to the own car's tick with the real car physics, assuming each one keeps its last known
input. Our client already has the full `Car` sim, so we do the same, in two tiers:

- **Near tier: forward-simulated.** The K nearest remote cars (K = 3 at first, within ~60 m, entering and leaving with
  hysteresis) are DYNAMIC bodies in the client world, stepped by the same shared car step as the own car.
  - On each snapshot S, each one is reset to its server state at S and re-simulated S+1 … now with its **last applied
    input repeated**, in the same Havok steps as the own car's replay.
  - Contacts between your car and theirs are then solved locally, roughly where the server will solve them, and with
    the same physics.
  - A forward-simulated car follows the road, the banking and its own powerslide. Dead reckoning drives straight off a
    corner.
  - Their predictions change at every snapshot (players change inputs), so each near car gets its own visual offset
    (B's smoothing, a slightly longer half-life) and never jumps on screen.
- **Far tier: interpolated, as today.** Every other remote car stays an ANIMATED proxy, drawn interpolated (smooth,
  correct shape of the line) and placed by **dead reckoning** at the predicted tick for collisions (position + velocity,
  rotation + angular velocity, the same maths as `BotAutopilot.input`, horizon capped). Nobody is close enough to touch
  them within one RTT, so their timeline does not matter for feel.
- **Tier changes.** A car moving between tiers blends its drawn pose over ~250 ms (interpolated ↔ forward-simulated),
  rate-limited, so it does not slide when it crosses the radius.
- **Joint replay.** With a near car active, the own car's ε shortcut (B) no longer applies alone: a replay steps the own
  car *and* the near cars together from S, because they can touch. With no near car, the own-car-only path (replay only
  on mismatch) stays. Wrecked, respawning and finished remote cars are never in the near tier.
- **What a near car needs.** "Last input" = what the server applied to that car at S (snapshot field `in` per car, see
  E). Its starting state is built from `NetCar` (`p`, `q`, `v`, `w`, `st`, the drift and boost flags, `hp`, `dm`). The
  vehicle internals `NetCar` lacks (drift phase timers, suspension `prevLen`, boost time left) are approximated from
  the flags. If WP3 measures that the approximation costs too much accuracy, the server sends the full `CarState` of
  each client's K nearest cars (a per-client field, like `me`). That is decision D4.
- Missiles fired by others at you are drawn on your timeline too (extrapolated along their velocity, homing toward the
  shown target). A homing missile's impact event then lines up with where you see it.

### D. Instant feedback for the rest of the controls

Only the result of these is server-decided. The feel is local:
- **Firing.** On the fire press: muzzle flash, launch sound and a *predicted* projectile visual (`MissileVisual`,
  pooled) at once. When the server's projectile appears it is matched by (owner, kind, fire tick ±2) and the visual
  blends into it. If no match arrives within RTT + 100 ms (out of ammo, wrecked), it fizzles. Explosions and hits stay
  event-driven.
- **Gatling.** Spin-up, tracers and sound start locally on press. Bullet hits come from the server's `bulletHit`
  events, as today.
- **Mount charges.** The HUD decrements a charge locally on use and reconciles with the snapshot `ld`.
- **Item boxes.** When the predicted car passes a box, the box hides and the pickup sound plays at once. The HUD slot
  shows a short roll animation until the server's `ld` names the item (the roll stays server RNG).
- **Boost pads, ramps, surfaces, ice grip.** Already covered by the shared car step.
- **Reset (R / pad Y).** Predicted from the replicated gate state.

### E. Protocol (v9)

- Snapshot field `me` (per client, only to its own racer, every snapshot while it races): `{ s: CarState (compact
  arrays, rounded to 1e-5), in: NetInput (applied at tick), rm: own gate state }`. That is about 400-600 bytes of JSON
  at 30 Hz. If size matters, a binary encoding is a later, separate step. `ServerRace` already builds the per-client
  `ack`, so there is a hook for it.
- `NetCar.in` (every car, every snapshot): the input the server applied at that tick, packed small (steer and throttle
  to 1/100, brake / drift / aim-back bits: ~15 bytes of JSON). The near tier repeats it forward (C).
- Optional, only if WP3 needs it (D4): `near` (per client): full compact `CarState` of that client's K nearest racers.
- `PROTOCOL_VERSION` 9. Old clients get `versionMismatch` as usual.
- No new client → server messages. The input stream is unchanged.

### F. Cheat resistance (unchanged surface, and the checks we keep)

- The server never reads a client position, speed or hit claim. Inputs stay clamped, tick-windowed (past 8 / future
  30), rate-limited and counted as violations (`validate.ts`).
- **Speed hack.** Inputs are keyed by server tick. Sending more inputs only fills future slots, and anything over the
  window or the rate is dropped.
- **Time manipulation.** The client's clock only chooses *which* tick an input claims. A late claim is dropped, an
  early claim is capped by the window. Neither moves the car faster.
- New in v20, only for the netsim, not for players: an assertion that the server never applies a client field other
  than inputs (a protocol bot sends forged `me` and position fields and must see no effect: `forgedState`).

## Work packages

### WP0: measure first (client + netsim, no behaviour change)
- An **input-to-display latency probe**: netsim and the sandbox inject a steering step at a known local time and
  measure when the own car's drawn yaw rate responds. Add it to `?netstats` together with RTT, lead, interp delay and
  late inputs.
- Netsim baseline at 20 / 80 / 150 ms RTT with jitter. Expected: ~150 / ~210 / ~300 ms.
- Optional `?netown=latest` debug flag (option A) as a comparison point.

### WP1: shared car step + determinism (sim, no behaviour change)
- Extract the per-car stages of `RaceSession.tick()` into one step that the authoritative tick calls. `npm run sim`
  must stay bit-identical (`EXPECTED_*` hashes, netsim replay).
- A headless check, `predict: replay` (sim): an authoritative session and a second session that runs only the own car
  from the same inputs, with other cars as kinematic proxies at the true poses. Divergence over a clean lap on every map
  and class must be 0 without contacts.
- Measure cross-engine drift: run the same recorded input in Node and in Chrome, Safari and Firefox
  (`__game.predictProbe()`) and compare. Decide on the `dmath` shim from the numbers.
- Measure replay cost per tick (desktop and phone), for 1 car and for 1 + 3 cars stepped together. Budget: a joint
  replay of 4 cars × 15 ticks ≤ 4 ms on a mid phone, 30 times a second only when near cars are active.

### WP2: predicted own car + reconciliation (client + server + protocol v9)
- Snapshot `me` and protocol v9. `net/Prediction.ts` (history, compare, replay decision, smoothing offset) with `unit:`
  suites.
- `RaceSession` replica: a DYNAMIC own car stepped at `nextInputTick` by the shared step, replay on mismatch, the visual
  offset, and prediction switched off while spectating, finished or retired.
- **Correction smoothing in `Car`** (render only):
  - **Where it lives.** A position and rotation offset (`renderCorrection`) that `applyRenderPose` adds on top of its
    Hermite / slerp pose between ticks. The physics body and `rCurrPos` / `rCurrRot` never carry it.
  - **How reconciliation restores.** It uses a restore that keeps the render history, for example
    `setState(s, { keepRender: true })`, and returns the old drawn pose minus the new one. That becomes the offset.
    Today `setState` calls `resetRenderHistory()`, which would snap. Respawns, resets, wreck respawns and teleports
    over `TELEPORT_DISTANCE` keep the hard reset and clear the offset.
  - **How it fades.** Exponential decay per rendered frame (wall time, not ticks): half-life ~120 ms, shorter below
    5 cm. Rotation decays by slerp toward identity.
  - **Order.** The offset is applied before anything reads the drawn pose: `CarModel` / wheels, `CarCamera`, skid
    marks, particles, nametags, reflection probe, audio listener. They then all move together.
  - **Pure maths.** The decay and snap rules live in `net/correctionSmoothing.ts` with `unit:` checks (fade curve,
    snap threshold, stacking of a new correction on a still-fading one, rotation offset normalised).
- `?predict=0` turns it off (debug) for A/B testing.
- Checks:
  - netsim `predictNet` at 20 / 150 ms RTT with jitter and loss: own-car input latency ≤ 1 tick + 1 frame, no
    corrections over 1 mm in clean solo laps, max correction and replays per minute in an 8-bot pack race.
  - netsim `forgedState`.
  - lifecycle: no leaked bodies.
  - `perf:` replay cost.

### WP3: remote cars on the own car's timeline (near tier forward-simulated, far tier interpolated)
- `NetCar.in`. Near-tier selection (K nearest, radius, hysteresis), DYNAMIC near cars stepped by the shared car step,
  joint replay from each snapshot with repeated last inputs, a smoothing offset per car, and the tier blend.
- Far tier: dead-reckoned collision proxies at the predicted tick, interpolated drawing (today's path).
- Incoming missiles on the own car's timeline.
- netsim metrics, before / after, at 20 and 150 ms RTT in an 8-bot pack race:
  - contact position error (where the client solved a car-to-car contact vs where the server did);
  - drawn-pose error of near cars against the server's truth at the same tick;
  - correction size of the own car after bumps.
  Each is measured with three variants: dead reckoning only; forward sim from `NetCar` + `in`; forward sim from full
  `near` states. The cheapest variant that meets the numbers wins (D4).
- `perf:` joint-replay cost with 3 near cars. Fallback when over budget: K drops to 1-2 on phones (`mobilePerf`).
- A two-player playtest: side-by-side racing, bumping, a ram-plate hit.

### WP4: instant feedback for weapons and pickups
- Predicted muzzle and launch FX with a projectile visual matched to the server projectile, Gatling spin-up and
  tracers, local charge decrement, box hide + pickup sound + roll animation.
- netsim: every predicted projectile is matched or fizzled within RTT + 100 ms, and no duplicate visuals.

### WP5: tuning, polish, docs and release (done, v0.23.0: "As built (WP5)" below)
- A graceful catch-up for a client that fell behind its own lead, the gatling's rounds out of the comparison, the lead margin, the
  eps and the smoothing half-life checked against netsim data (changed only where the data said so), the `?netstats` overlay, the
  size of `me`, docs, 0.23.0. A phone check (`npm run dev:lan`, real 4G) needs a device: not done.

## Order

WP0 → WP1 → WP2 (the big win: own-car input delay goes from ~150 ms to one tick) → WP3 → WP4 → WP5. WP3 is the biggest
piece after WP2. WP3 and WP4 are independent of each other after WP2.

## Decisions for the owner

- **D1: server-authoritative prediction (B), not a client-authoritative car (C).** Recommended. C trades a little less
  correction for a real cheat surface.
- **D2: replay only on mismatch (ε), or every snapshot.** Recommended: on mismatch. It is cheaper, and in clean driving
  it never runs. "Always" is the fallback if WP1 shows frequent cross-engine drift.
- **D3: remote cars.** Recommended: **near cars forward-simulated with their last input, far cars interpolated** (C,
  the Rocket League model). The alternatives were interpolated everywhere (today: wrong contacts) and dead reckoning
  everywhere (simpler, worse in corners).
- **D4: bandwidth.** `me` is ~15 KB/s per client down, and `NetCar.in` adds ~4 KB/s for 8 cars. Full `near` states
  would add ~45 KB/s. Recommended: ship `me` + `in` in JSON, add `near` only if WP3's numbers need it, and move to a
  binary encoding if the Fly.io bandwidth or phones need it.

## Risks

- **Contacts between the predicted car and remote cars** are where corrections will show. Forward-simulating the near
  cars (C) is the industry answer, and it still guesses their inputs. A rival who swerves the moment you arrive
  corrects both cars. The smoothing offsets keep this short. It is measured, not guessed.
- **Joint replay cost:** up to 4 cars every snapshot while racing in a pack. Capped by K, with a lower K on phones.
- **Near-car state approximated from `NetCar`** (missing drift timers, suspension) may make the forward sim wander. If
  so, the full `near` states fix it (D4).
- **Cross-engine float drift** (Safari, Firefox vs Node) could make replays frequent. It is measured in WP1, and the
  `dmath` shim fixes it.
- **Replay cost on phones** at high RTT (30 ticks). The replay is capped, the world holds one dynamic body, and it runs
  only on a mismatch.
- **Hidden state outside `CarState`** (anything the car step reads that a snapshot does not restore: pad cooldowns,
  `OilyTyres`, surface timers) shows up as constant mismatches. WP1's replay check finds every one before players do. A
  missing field gets added to `CarState` (its round-trip contract already demands it).
- **The `RaceSession` refactor** touches the tick order. The sim and netsim bit-exact checks guard it, and WP1 changes
  no behaviour.

## As built (WP0-WP2)

- Measured own-car input to drawn heading (netsim, median): before 234 / 271 / 339 ms at RTT 20 / 80 / 150; with
  prediction ~88 ms at both RTT 20 and 150; offline reference ~77 ms (the probe includes the car's steering ramp).
- Restore + replay is not bit-exact: Havok's `setAngularVelocity` loses ~2 float32 ulps. Typical replay error 3-5e-5 m,
  worst clean case 2.6 cm. Tolerances (`TUNING.net.prediction`): position 5 mm, velocities 5 cm/s, angular 0.05,
  rotation 1e-3, other fields 0.01; the cosmetic gearbox is not compared.
- Hidden car state found and added to `CarState`: oil grip (`oil`), hazard memory (`hz`), boost pad membership (`pads`).
  A predicting session decides pad overlap from poses (`pickups/boxOverlap.ts`), because Havok's trigger memory cannot be
  rewound; it matched Havok's events on every measured tick.
- `me` is ~1.7 KB of JSON per snapshot (≈ 50 KB/s at 30 Hz), more than the plan's estimate: a binary or delta encoding is
  a WP5 candidate.
- Remote cars are dead-reckoned kinematic proxies within 90 m (`proxyReachM`); WP3 replaces this for the nearest cars.
- Known: a client running at a few fps (a hidden tab) falls behind its own lead, the server runs those ticks on repeated
  input and big corrections follow (reason "ahead"). WP5: replay with the server's applied inputs (`me.in`) for those ticks (done in WP5, differently: see "As built (WP5)").
  `iceState` is not in `CarState` (mitigated); a server-granted item causes one replay (WP4).

## As built (WP3)

- **Near tier** (`net/nearCars.ts`, `RaceSession.updateNearSet / doReplay / resetNear`, numbers in `TUNING.net.prediction.near`):
  the K = 3 nearest remote cars (enter 60 m, leave 75 m, measured on the newest snapshot carried to the own car's tick; never
  wrecked / finished / retired / just teleported; `RaceSessionOptions.nearCars`, 2 on tablets and 1 on phones through
  `app/mobilePerf.nearCarLimit`) are DYNAMIC bodies (`Car.makePredicted`) stepped by `stepPredicted([own, ...near])`.
  Their input is `NetCar.in` of the snapshot they were reset to, repeated (the reset press is dropped). `near.mode`
  `"deadReckon"` is the WP2 behaviour (A/B for netsim; `?predict=0` still turns everything off, and spectating / finished
  racers drop every near car back to a proxy).
- **Joint replay:** with a near car active every snapshot with `me` re-runs from its tick (reason `near`, or `enter` when a car
  joined between snapshots): the own car back to `me.s`, each near car to `carStateFromNet(NetCar, template, ..., previous NetCar)`
  and on to the newest predicted tick together. The template is the car's own last state (gearbox, hazard memory, timers); the
  wire gives pose, velocities, steer, hp, part damage, loadout and the drift / boost flags; the wheels are probed at the new
  pose for the suspension memory (`Car.settleSuspension`); a drift that began, ended or ran on is told from the previous
  snapshot's flag; the boost left is assumed 0.6 s. Without near cars the WP2 path (replay only on a mismatch) is unchanged.
- **Smoothing:** every near car has its own `renderCorrection` (half-life x1.5) and is drawn tick-interpolated from its
  simulated pose (`applyRenderPose`); its items / shields / gun still come from the interpolated snapshot
  (`Car.applyNetPresentation`). A tier change blends over ~250 ms with the same offset at a shorter half-life (x0.5): entering
  starts from the pose it was drawn at, leaving blends from the simulated pose into the interpolated one (`applyNetState` now adds
  the car's correction).
- **Incoming missiles:** a homing missile locked on the own car is drawn up to 24 ticks on along its snapshot velocity,
  never past the own car (`incomingMissileAdvance`). Missiles aimed at others are unchanged.
- **Checks:** `unit: near cars ...`; `predict: near-car state from the wire` (sim: how far a car rebuilt from `NetCar` strays
  from the real one); `perf:` joint replay; lifecycle `predicted replica near tier switching`; netsim `nearCars` (below).
- **Measured** (netsim `nearCars`, 8-car pack on the test oval, 40 s, jitter + 1% stalls; position errors of the near cars against
  the server's pose at the own car's tick; same machine as the server and 7 bots, so the replay costs are pessimistic):

  | RTT | variant | body p50 / p95 / max (m) | drawn p50 / p95 (m) | own corrections (max, p95) | replays/min |
  |---|---|---|---|---|---|
  | 20 | deadReckon | 0.26 / 0.83 / 6.9 | 9.8 / 17.1 | 0.87 m, 0.87 m | 27 |
  | 20 | forwardSim | 0.007 / 0.088 / 1.07 | 0.016 / 0.22 | 0.067 m, 1.6e-5 m | 1780 (3 mismatch) |
  | 150 | deadReckon | 4.0 / 6.9 / 15.2 | 13.4 / 22.2 | 1.45 m, 1.32 m | 70 |
  | 150 | forwardSim | 0.054 / 0.60 / 1.72 | 0.12 / 0.84 | 0.031 m, 2.2e-5 m | 1839 (4 mismatch) |

  "body" = what the contacts see (the dead-reckoned proxy, or the simulated car); "drawn" = the drawn pose against the truth at
  the own car's tick (an interpolated car is drawn ~10-20 ticks behind it by design). Near-car corrections hidden by the
  per-car smoothing: p95 0.21 m at 20 ms and 0.77 m at 150 ms, at most 7 m (a car entering the tier). A joint replay (own car + 3
  near cars, 10-25 ticks) costs 3.3 ms at 20 ms RTT and 4.5 ms at 150 ms in the netsim process, 2.5 ms for 20 ticks in the
  headless sim (`perf:`). It runs once per snapshot (30 / s) while a near car exists.
- **Approximation:** `predict: near-car state from the wire`: a car rebuilt from the wire state and run with the true inputs is
  within 0.1 m (p95) after 10 ticks and 1.7 m after 30 (the slides amplify the guessed drift timers; with the true vehicle state
  it would be 1 cm and 3 cm); repeating the last input adds 0.15 m after 10 ticks. Because every snapshot resets the cars, the
  horizon that matters is 10-20 ticks. The full `near` states (D4) were not needed.
- **Contacts** (netsim `nearContacts`: the human steers into the nearest car from the grid on; the pack outruns it after ~10 s, so
  several short 14 s races; contacts counted on the server: a car within 3.5 m after 6 m apart, or the human's crash counter
  moving with a car within 5 m). Own-car corrections in the 1 s after a contact, and the partner's drawn error from 0.2 s before
  to 1 s after (8 races per variant, `NETSIM_NEAR_COMPARE=1`):

  | RTT | variant | contacts | post-contact corrections n, p50 / p95 / max (m) | partner drawn p50 / p95 / max (m) | hard replays |
  |---|---|---|---|---|---|
  | 20 | deadReckon | 8 | 100, 0.093 / 1.57 / 4.26 | 1.0 / 9.4 / 11.8 | 0 |
  | 20 | forwardSim | 16 | 422, 0.005 / 0.065 / 0.161 | 0.035 / 0.20 / 0.41 | 0 |
  | 150 | deadReckon | 11 | 91, 0.605 / 2.48 / 3.71 | 1.1 / 11.8 / 12.6 | 0 |
  | 150 | forwardSim | 15 | 432, 0.009 / 0.189 / 0.476 | 0.22 / 0.82 / 1.25 | 0 |

  An earlier run with only 4 races per variant FAILED the relative check at 150 ms (forwardSim p95 1.147 m with 6 contacts, max
  2.49 m; deadReckon 0.343 m with 4 contacts, max 3.94 m): with a handful of contacts the p95 over the 1 s windows is set by one
  or two big corrections, and deadReckon's fell outside its p95. With 8 races forwardSim is better at both RTTs. The relative
  check is therefore a comparison tool, not a gate: **`NETSIM_NEAR_COMPARE=1`** runs both variants (8 races, `nearContacts`;
  and the deadReckon variant of `nearCars`) and asserts forwardSim is not worse. By default (CI) `nearContacts` runs forwardSim
  only, 4 races per RTT, with absolute bounds (contacts >= 3, post-contact own correction p95 <= 0.6 m and max <= 2.5 m, partner
  drawn error p95 <= 2 m, no NaN, hard replays bounded) and `nearCars` forwardSim only with absolute near-car error bounds.
- **Tier selection bug found by the contact diagnostics (fixed):** the 150 ms contact tail (corrections up to 4 m) was a car in
  contact that was NOT in the near tier. `selectNear` let cars already in keep their slots, so three cars 17-60 m away held all K
  slots against a car 3-5 m from the own car (a pack on the grid). The own car then hit a dead-reckoned proxy. Fix: a newcomer
  takes the farthest member's place when it is `TUNING.net.prediction.near.swapM` (15 m) nearer. After it, 3 default
  `nearContacts` runs (4 races per RTT): post-contact own correction max 0.09-0.42 m, p95 0.02-0.25 m, no large events whose
  nearest car was outside the tier. Diagnostics: `NEAR_DIAG=1` prints every replay that moved the own car > 0.5 m with its
  classification (the offset of an earlier correction decays over several snapshots and is counted again by every replay: those
  chains are "carry"). Other classes seen before the fix: partner input changed, partner predicted right and contact differed
  (these were contacts with a non-simulated car).
- **Bump metric fix:** `nearCars` first read `session.ownCar`, which is null in the replica frame there, so its after-bump counts
  were always 0 (the first report's "no bumps" was wrong); it now reads `session.racers[net.myIndex]` and sees a few bumps
  (own corrections within 0.35 s: up to 0.4-0.6 m).
- **Replay cost per snapshot:** with a near car a joint replay (own car + up to 3 near cars, 10-25 ticks) runs on every snapshot:
  3.0-4.6 ms at 20-150 ms RTT in the netsim process (which also hosts the server and 7 bots), 2.5 ms for 20 ticks in the
  headless sim; ~1800 replays a minute. Without a near car the WP2 path (replay only on a mismatch) runs.
- **Known:** the replay cost per snapshot (above) is the price; a phone runs K = 1. The tier blend is an exponential fade, so a
  car that enters 7 m behind its simulated place visibly catches up within ~0.25 s. Predicted crash damage on a near car shows
  as a wreck for at most one frame (the car is dropped from the tier and the server's flags come back).

## As built (WP4)

- **Pure side** (`net/predictedFire.ts`, numbers in `TUNING.net.prediction.fire`): `PresentOnce` (a press is presented the first time
  its tick is stepped: the key is `predStepTick`, replays find it taken), `PredictedShots` (the own car's predicted projectiles),
  `PendingFx` (flare burst / drop puff already played, so the server's event of the own car is swallowed once), `grantedItem` /
  `resolvePickup` (what the server's loadout and the box flag say about a predicted box pass).
- **Protocol:** `NetProjectile.o` (the firing racer, optional, additive: stays v9; an old server sends none and the client then simply
  shows the server's projectile as before). `blendProjectiles` now keeps `t` and `o` of an interpolated projectile (it dropped `t`
  before, so WP3's incoming-missile advance only ran for an un-interpolated one).
- **Firing:** `ItemTypes.predictedPress` calls `GameContext.notePredictedPress` (own car only). Flares: burst + sound; oil / spikes /
  barrier / mine: the drop puff + cue at `dropPoint`; Seeker / Tail-gunner / Darts / Hornet: a pooled `MissileVisual` (the launch cue
  comes from the audio's own "a projectile appeared" diff, so the predicted visual makes it) and a muzzle spark burst. The visual flies
  straight from the launch pose at the projectile's speed on the own timeline (the drawn predicted tick). A Hornet press has six
  shots, launched at the ripple's ticks.
- **Matching:** every frame the new snapshots' projectiles with `o` = own racer are matched with the oldest unmatched shot of the same
  kind whose launch tick is within [-1, `matchTicks` 4] of the snapshot's tick (the server spawns the projectile in the tick that ran
  the press; the snapshot of tick S shows the state after tick S - 1). A matched shot's visual then follows the server projectile of
  the NEWEST snapshot carried along its velocity to the own timeline (capped at the target's drawn position for a homing one), with the
  difference to where the predicted visual was fading with a 45 ms half-life; nothing is built or re-keyed, so there is no second launch
  cue or visual. When the server projectile is gone from the newest snapshot the visual waits up to 0.35 s at its last pose (the
  explosion is drawn when the render tick gets there). A shot with no match fizzles (spark puff, no explosion) when a snapshot
  `fizzleTicks` 3 past its launch shows none, or after `fizzleMaxS` with no snapshot at all.
- **Gatling:** the own car's gun is driven locally (`updateOwnGun`): spin-up from the press, firing at full spin, stop at the release, target
  from the cone; only the overheat lock and the heat / rounds left are the server's. The server's flags are not applied to the own car, so
  there are no double tracers. Bullet hits stay `bulletHit` events. Boost: the predicted car's own boost state already drives its flame and
  sound (`burnBoost` is car-local), nothing to change.
- **Mount charges:** the HUD reads the predicted car's loadout, which decrements at the press (WP1); an older snapshot is compared with the
  predicted state of ITS tick, so a charge never comes back. A gatling's rounds are server-side only (the predicted charges lag; WP5 takes them out of the comparison and copies the server's value in).
- **Item boxes:** `RaceSession.predictBoxes` (once per newly stepped tick, from the poses: `PickupBox.overlapsCar`, the boost pad's
  margin) hides a box the own car enters (`PickupBox.predictHide`, burst), starts the HUD roll (`HudState.rolling`: the roof slot flicks
  through icons) and `RaceAudio.pickupStarted` (box break + roll ticks). A pass is answered by the server's pickup count: `CarState.pick` (`{n, id}`: boxes taken and the last item, set by `pickUpItem`) — each box the server's car took that our predicted state of that tick has not answers one roll, so a top-up the loadout cannot show (a gatling's rounds, part of a boost charge) still reads granted. The row lockout (`TUNING.pickup.rowLockout`) and "a car with
  every item capped drives through" are mirrored. `resolveRolls` runs on every snapshot with `me`: a server loadout that has an item our
  predicted state of that tick lacks is "granted" (reveal sting, the roll ends, the box stays hidden until the rendered flag says taken);
  box taken and nothing granted = "lost" (another car first: the box stays hidden); the box still there `rollGraceTicks` past the press =
  "refused" (the box comes back at once). Repair kits stay server-driven: the heal is decided by the server's hit points and part
  damage, and a wrong guess would show a green flash and "+REPAIR" for nothing.
- **Known:** a row of three boxes: the client hides the first box it overlaps; if the server gave the item from a neighbour, the box we hid
  comes back and the neighbour hides when its flag arrives. A fizzled shot is a puff and gone (no fade). The projectile of a predicted
  press flies straight (no lock, no ground following) for the ~RTT/2 until the server's takes over. A missile is not drawn past its
  target's drawn position; an un-guided one is carried at most to the own timeline (a wall in between: it is a few metres inside it).

## As built (WP5)

- **Catch-up after a stall** (a hidden or throttled tab, a very long frame; netsim `predictStall`: `runPredictedDrive({stalls})` skips
  every client frame for 300 / 600 / 1000 / 2500 ms while the link keeps delivering, at RTT 20 and 150). What went wrong before: (1)
  the server ran the missing ticks on the repeated last input, but on resume the client sampled fresh inputs for all of them and
  stepped those, so the next snapshots disagreed and a chain of replays followed (RTT 150, 300 ms stall: 7 corrections, 2.1 m
  then 1.1, 0.94, 0.81 ... 0.57 m); (2) the "ahead" jump (the server state is past our newest tick: `Prediction.decide` rebases on
  it, nothing is replayed) is the lost time, up to 11 m, slid in over a half-life. Fixes: `NetClient.update` does not sample the
  keys below `firstReachableKey(serverTick, rtt)` (a message sent now reaches the server after them): the prediction steps the
  repeat of the last sent input for them, as the server does, and nothing is sent (`stats().repeated` counts them); an "ahead"
  replay whose jump is above `TUNING.net.prediction.aheadSnapM` (3 m) clears the render correction and snaps the camera
  (`aheadJumpSnaps`, `predictionStats().aheadSnaps`), below it the jump blends as any correction (more than 12 m was already a snap).
  The client is back ahead of the server (predicted tick >= server tick + lead - 1) in the first frame after the stall: the pending
  keys are all stepped in that frame (3-6 ms of replay; it was already so, and is measured now).

  | RTT | stall | before: corrections drawn | after |
  |---|---|---|---|
  | 20 | 300 ms | 6.7 m (ahead), 3.4 m (linVel.2 replay) | snapped, no follow-up replay |
  | 20 | 600 ms | 11.0 m | snapped |
  | 20 | 1000 / 2500 ms | snapped (> 12 m) | snapped |
  | 150 | 300 ms | 2.1, 1.1, 0.94, 0.81, 0.70, 0.61, 0.57 m (8 replays) | 2.2 m, then 0.41 m (1 more replay: a throttle ramp) |
  | 150 | 600 ms | 8.0 m | snapped |
  | 150 | 1000 / 2500 ms | snapped | snapped |

  The "late input case" of the plan (the server applied another input than we sent) was already covered by WP2: a replay restores the
  server's state of tick S and `setPreviousInput(me.in)` seeds the edge memory with the input the server applied for key S - 1, so
  the replay starts from what the server really did. Whether a key >= S will arrive late is unknowable to the client; the
  stall case above is the one that is known in advance, and the lead bonus (`late` acks) handles the rest.
- **Gatling rounds** (netsim `predictGatling`: grant over the debug channel, hold Primary for 3 s): a predicted tick does not fire the
  gun (`tickItems` skips `tick` while predicting, no RNG, no hits), so the predicted roof item never agreed with the server's rounds
  and heat: before, every snapshot with `me` was a replay (reason `loadout.roof.charges`): **17.3 / s at RTT 20 (295 replay ticks in
  3 s) and 16.7 / s at RTT 150 (708 ticks in 3 s)**; now 0. `stateMismatch` skips `charges` and `heat` of a roof item when both
  sides are the gatling (the server's value is authoritative); `RaceSession.syncGatlingAmmo` copies the newest server value into the
  predicted car's gatling on every `me`, so the HUD still counts down (a replay restores it too). Predicting the count car-locally was
  rejected: the rounds come from `GunState` (spin-up, interval clock, lock), which is not part of `CarState`, and a hit-less local gun
  would need it restored on every replay for a number the HUD shows well enough from the server. The sim stays deterministic (nothing in
  the shared per-car step changed). When the last round is fired the server's roof is null while ours is still the gatling: one
  replay, as before.
- **Tuning from data** (`NETSIM_TUNE=1 npm run netsim -- predictTune`, ~16 min, not in CI: the margin `TUNING.net.prediction.leadMarginBonus`
  swept over -2 .. 4 ticks (lead = ceil(RTT/2 in ticks) + 2 + bonus + the late-input bonus) at RTT 20 / 80 / 150 ms with jitter 4 / 10 /
  20 ms and 1% 150 ms stalls, 30 s solo on the test oval, one run each; the steering-step probe for the input latency):

  | RTT | margin bonus | late inputs | max late bonus | mismatch replays/min | corrections n / p95 / max (cm) | input latency |
  |---|---|---|---|---|---|---|
  | 20 | -2 | 12 | 10 | 5 | 5 / 1.7 / 1.7 | 88 ms |
  | 20 | 0 | 10 | 8 | 3 | 3 / 1.4 / 1.4 | 87 ms |
  | 20 | **2 (now)** | 10 | 9 | 3 | 3 / 6.2 / 6.2 | 83 ms |
  | 20 | 4 | 7 | 4 | 3 | 3 / 6.3 / 6.3 | 90 ms |
  | 80 | -2 | 15 | 10 | 4 | 4 / 2.2 / 2.2 | 88 ms |
  | 80 | 0 | 13 | 11 | 3 | 3 / 6.8 / 6.8 | 83 ms |
  | 80 | **2 (now)** | 11 | 7 | 5 | 5 / 4.0 / 4.0 | 87 ms |
  | 80 | 4 | 9 | 8 | 3 | 3 / 6.4 / 6.4 | 86 ms |
  | 150 | -2 | 21 | 15 | 5 | 5 / 41 / 41 | 88 ms |
  | 150 | -1 | 18 | 12 | 5 | 5 / 19 / 19 | 86 ms |
  | 150 | 0 | 11 | 9 | 5 | 5 / 2.5 / 2.5 | 89 ms |
  | 150 | **2 (now)** | 8 | 8 | 4 | 4 / 10 / 10 | 87 ms |
  | 150 | 4 | 8 | 7 | 3 | 3 / 22 / 22 | 86 ms |

  Reading: a larger margin lowers the late-input count (21 -> 8 at RTT 150, 12 -> 7 at RTT 20) and the own input-to-display latency does
  not move with it (83-90 ms everywhere: the predicted car does not wait for the lead). Past +2 the late count stops falling (8 / 8 at
  150, 10 -> 7 at 20) and the corrections do not improve (the p95 over 3-5 corrections is one or two events; 22 cm at +4 against 10 cm
  at +2 is noise, not a trend). Most late inputs here are the injected 150 ms stalls (the lead bonus climbs 4-15 ticks after them), which
  no margin avoids. **No number changed**: margin 2, eps (a clean-driving replay is a real divergence: `pos.2` / `linVel.2` / `prevThrottle`
  after a stall or a late input, never restore noise: 3-7 replays a minute in total, 0 hard) and the half-lives stay. The smoothing
  half-life has no data to move it: the corrections are 1-2 cm in clean driving and at most 0.5 m in contacts; a 0.19 m one (the
  150 ms contact p95) is under 1 cm after 4.2 half-lives = 0.5 s at 0.12 s, and a longer half-life would only trail the truth longer.
- **`?netstats`**: two lines (`net/netStatsLine.ts`, pure and unit-tested): RTT, lead (+ late bonus), interpolation delay, snapshots / s,
  tick; then `predicted corr <n>/s (last <cm> cm) replays <total> (<n>/s, hard, ahead snaps) replay <last> ms (avg <ms>) near <sim>/<selected>
  late <server's count> (repeated <keys stepped on the repeat>)`. The counters are `predictionStats()`: `correctionCount`, `lastCorrection`,
  `lastReplayMs`, `aheadSnaps` (+ `nextKey`).
- **`me` size** (`node scripts/run-ts.mjs scripts/probes/meSize.ts`, netsim `forgedState`): a snapshot with two cars is 1549 bytes of JSON without
  and 3285 with the v9 additions; `me` is 1698 of them (`s` 1217 after the 6-decimal rounding, 1578 raw, the rest `in` + `rm`), so ~51 KB/s
  down at 30 Hz, about half of a two-car snapshot. Candidates measured, none taken (every one touches what the replay restores, with
  more risk than the 51 KB/s asks for): omitting zero / false / null fields -43% (700 bytes for `s`; needs a client-side template of the
  state's shape and a full state now and then, or a `Car.setState` that fills defaults); dropping the cosmetic `gearbox` -18% (a
  replay then has to keep the car's own gearbox instead of the server's); rounding to 4 decimals -5% (and a coarser replay start). The
  bigger lever is a binary / delta encoding (the state is ~100 numbers, most of them unchanged tick to tick) or permessage-deflate on
  the socket (the `ws` server has none today): future work if Fly.io bandwidth or a phone's data plan asks for it.
- **Not done:** a real phone on 4G (`npm run dev:lan`): the numbers above are a simulated link on one machine (the server, the bots and the
  replica share a CPU: replay costs are pessimistic). The finished-car cool-down lap time bug is out of scope.

## Open: light cars in contacts (noted 2026-12-19, v0.46)

The netsim `nearContacts` check "partner drawn error around contacts p95" at 150 ms RTT was raised from 2 m to 3 m when the
eight car classes landed (PR #49; 2.5 m first, then CI x86_64 measured 2.52-3.39 m over 3-5 contacts, so the test now also races
on until it has 8 contacts, `NEAR_MIN_CONTACTS`). Measured: on the eight-class branch 1.6-2.6 m per run (7-9 contacts), on main 1.1-1.25 m;
per partner class the errors are the same on both, but the Wasp (light: the hardest car to forward-simulate through a bump)
has a long tail (single samples up to 5 m on main) and is now the human's usual start-grid partner, so its tail sets the
p95. Nothing in the netcode regressed; the old limit only held because Bulwark / Striker contacts diluted the Wasp's.

Long-term fix: make a near car's contact response closer to the server's for light cars, then bring the limit back to 2 m.
Leads: the repeated-last-input assumption through a bump (a bot steers out of it on the server, the client keeps its old
input), the contact-risk joint replay window (`nearContactRisk`) for low-mass partners, and the per-car render correction
fade after a contact. Measure per partner class (log the class with each contact sample; `NEAR_DIAG=1` lists the replays),
with `NETSIM_NEAR_COMPARE=1` for the A/B.
