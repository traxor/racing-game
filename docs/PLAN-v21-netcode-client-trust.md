# Plan v21: online driving that feels like single player (local clock, trusted own car, server check)

Status: **WP1 + WP2 in progress; client trust (WP3-WP5) paused** until the play-test gate (owner's decision,
2026-12-11). Branch `feat/netcode-v21-smooth`. Follows v20 (`docs/PLAN-v20-netcode-prediction.md`), whose decision D1 rejected a
client-authoritative car. This plan reverses D1 on the owner's request and says what makes that safe.

## Goal

1. **The own car online runs exactly like offline.** Its clock, its ticks and its camera never depend on the network.
   No correction in normal driving, in a pack or on a bad link.
2. **The server still simulates every car and checks the client against it.** A client inside a tight limit is trusted
   (the server takes its state). Outside it, the server's state wins and the car is dragged back.
3. **A cheat gains almost nothing.** The bound is a number we test (metres per lap), not a hope.
4. **Never worse than v20.** A player who loses trust falls back to today's server-authoritative prediction.

## Why v20 still does not feel smooth (read in the code, not yet measured)

v20's netsim numbers are good (corrections of 1-2 cm, a few a minute), so the corrections are not the main cause.
Three things are, and none of them is in the netsim metrics:

| # | Cause | Where | Effect |
|---|---|---|---|
| 1 | The predicted car is drawn from the **network clock**, not the frame clock. `predictAlpha` is the fraction of `NetClient.serverTick()`, which is `Date.now()` (whole ms, no vsync snap). Offline the car uses `FrameClock` + `SimLoop.alpha`; the camera spring online still uses the frame dt. | `NetClient.update`, `RaceSession.predictAlpha` | 1-3 ms of time noise per frame = 5-15 cm of car-against-camera shake at 200 km/h. This is the shake `FrameClock` was written to remove. |
| 2 | **The lead changes in whole ticks.** `leadTicks = ceil(rtt/2) + margin + leadBonus`. A late input adds 2-5 ticks at once, the decay takes 1 off every 2 s, and an RTT near a tick boundary flips `ceil`. The car then steps 2-6 ticks in one frame or none. | `NetClient.leadTicks`, `onSnapshot` | A jump of 0.9 m per tick at 200 km/h, with no smoothing (it is not a correction). On Wi-Fi this happens every few seconds. |
| 3 | **A joint replay on every snapshot** while a near car exists: own car + 3 cars re-run 10-25 ticks, 30 times a second. | `RaceSession.reconcile` (`replayAt(..., "near")`) | 2.5-4.5 ms per snapshot on a desktop, more on a phone, landing on every second frame. Uneven frame times in exactly the moments that matter (pack racing). |

Also open: v20 never reported the cross-engine drift (Safari / Firefox client against the Node server). If it is
large, those clients replay often.

**Causes 1-3 do not need client trust.** WP1 and WP2 below fix them under today's protocol. They ship first, and
they are likely most of the felt difference. Client trust (WP3-WP5) then removes what is left: corrections from late
inputs, small contact differences and float drift, and the clock coupling as a whole.

## The model: trusted moves with server corrections

This is the "client sends its result, server simulates the same move and compares" model that Unreal's character
movement uses (accept the client's position within a tolerance, else send an adjustment and the client replays). What
makes it tight here is what v20 built: client and server run the same deterministic car step, so an honest client's
result matches the server's to millimetres, one tick at a time.

### A. Client: the own car on its own clock

- The own car is stepped by the frame accumulator (`FrameClock` dt, `SimLoop`), with its own tick counter `ct`. Same
  code path as offline: `stepPredicted`.
- Every tick the client sends `{ct, input}`; every 2nd tick it adds a **claim**: the client-owned part of `CarState`
  after that tick (see C). Redundancy as today (`INPUT_REDUNDANCY`).
- The client never compares itself with the server. It changes its car only when the server says so:
  - `corr {seq, ct, s}`: the server's full state for client tick `ct`. The client restores it, replays its own inputs
    since (the v20 replay, own car only) and blends with `renderCorrection`. Hard cases snap, as today.
  - `own {…}`: server-owned fields that changed without touching the motion (loadout, pickup count, hit points from a
    bullet, repair). Applied directly, no replay.
- Every later claim carries the newest `seq` the client applied.

### B. Server: one queue per human, same joint world

The server keeps running the one authoritative `RaceSession` at 60 Hz. Per human car:

- **De-jitter queue** of client ticks (target depth 2-3, adaptive like `InterpDelay`). Each server tick consumes one
  entry. This replaces the client-side lead: the jitter margin now sits on the server, where adjusting it (skip one
  entry when the queue is too deep, coast one tick when it is empty) is seen only by other players, through their
  interpolation. `off = serverTick - ct` is sent back in the ack; the client keys everything remote by it.
- **Simulate.** The world steps with the consumed input. The result for this car is `S'`. Crash damage, pads, oil,
  gates and everything else come out of this step, as today.
- **Compare and adopt.** If the entry has a claim `C`, classify the tick and compare `C` with `S'` (D below). Inside
  the limit: write `C` into the car (client-owned fields only). Outside: keep `S'`, send `corr`, and ignore this
  client's claims until one carries the new `seq` (the car runs on the inputs meanwhile, which is v20's behaviour).
- **Server events always win.** A tick in which a server-only system moved the car (`applyHit` impulse, mine, ram,
  wreck, respawn, sink) is never adopted: `corr`.
- **Rate.** A client cannot deliver more than 60 ticks per second of server time (queue cap, then drop and a
  violation), so running the sim fast gains nothing. Fewer than 60 (slow motion, withheld packets) makes the server
  coast; coasted ticks are budgeted (D).
- **Start.** `ct` is anchored during the countdown so that the client's GO tick is consumed at the server's GO tick.
  Latency costs nobody race time. After that the client clock runs free; the server queue absorbs drift.

### C. Who owns what in `CarState`

| Client-owned (in the claim, adopted) | Server-owned (never adopted, sent as `own` / `corr`) |
|---|---|
| `pos`, `rot`, `linVel`, `angVel`, `prevVel` | `hp` (health, parts, wreck, knock / slide timers, crash budget) |
| `vehicle`: steer, drift phase / side / timers, `prevLen`, `airUp`, flipped time | `loadout`, `pick`, `hitCount` |
| `stuck`, `gearbox` (cosmetic) | `oil`, `hz`, `pads`, `vehicle.boostTimeLeft`, gate state |

A `unit:` check pins the split (every `CarState` field is in exactly one column). Adopted fields are range-checked
(finite, steer in [-1, 1], suspension inside its travel, drift angle within the class).

### D. The check (pure module `server/trust.ts`, unit-tested)

Because the server adopts each accepted claim, both sides start every tick from the same state. Honest divergence
then has only three sources, and each gets its own limit:

| Tick class | When | Per-claim limit (start values, set from WP0 data) |
|---|---|---|
| clean | nothing dynamic within 8 m, no coast, no server event | pos 2 cm, vel 0.2 m/s, rot 2e-3 |
| interaction | another car or a barrier within 8 m of the server car | pos 0.5 m, vel 4 m/s |
| coast(k) | k ticks ran without an entry before this claim | what other inputs could have done: pos `a·(k·dt)²/2`, vel `a·k·dt`, a = 25 m/s², k ≤ 15 |
| server event | hit, wreck, respawn, sink | none: server wins |

On top, so that staying just under a limit does not add up (v20's "+0.25 m a tick" objection):

- **Residual bucket.** Everything above the clean limit is charged to a leaky bucket (capacity 2 m, leak 0.2 m/s).
  Overflow rejects.
- **Forward-gain budget.** The residual along the server car's velocity is summed with its sign. Honest residuals
  average zero. More than +1.5 m in 10 s rejects. This caps a speed hack at about 0.15 m/s (0.3% at 180 km/h).
- **Hard limits** whatever the class: speed under the class maximum with boost + 10%, inside the boundary, above the
  terrain.
- **Strikes.** 3 rejections without a server event in 10 s: trust off for 30 s (strict mode = v20: `me` every
  snapshot, claims ignored). A second time: off for the race, logged. Extreme rates count as violations
  (`validate.ts`, kick). An honest player on a terrible link ends up with today's game, not a ban.

Car-to-car contacts: each client solves the bump against its local picture of the other car, and the server adopts
both results when they fit the interaction limit. Small bumps are then never corrected, and they need not be exactly
equal and opposite. Hard hits exceed the limit and the server's result wins for that car. Most arcade racers work
this way.

### E. Remote cars: is the near-car simulation still needed?

**Yes, the simulation. No, the joint replay.**

- Trust changes how the own car is confirmed. It does not make remote data newer. A snapshot shows another car as
  the server had it `rtt + queue` ago relative to the tick our current claim will be consumed at: 10-16 ticks, 9-15 m
  at 200 km/h. Drawn interpolated, a car beside you appears two lengths behind, and you bump a ghost.
- It matters more than before: the local contact result is now what the server adopts, so the local picture of the
  other car has to be right and has to be a body with mass. v20 measured dead-reckoned proxies at 0.83 m (p95) body
  error against 0.09 m for simulated ones, and a kinematic proxy is an immovable wall.
- What goes away is the per-snapshot rewind. The own car is no longer reset by snapshots, so near cars are simulated
  **continuously** (one normal step per tick, last input repeated) and steered by **history delta**: keep each near
  car's local pose per tick; when a snapshot for tick S arrives, `error = server(S) - local(S - off)` is added to the
  body over a few ticks. O(1) per snapshot instead of 40-100 car steps. A hard re-seed (rebuild from the wire) only
  on entry, on a flag mismatch that lasts (drift, wreck) or an error over ~3 m.
- This part does not depend on trust and is WP2.

The far tier (interpolated drawing, dead-reckoned collision proxy), tier blending, incoming-missile advance and all
of WP4's instant feedback stay; their tick keys become `ct + off`.

### F. Protocol v10

- Client to server: `input` entries gain `ct` semantics (no server-tick stamp) and an optional claim (~35 numbers,
  ~350 bytes of JSON at 30 Hz, about 10 KB/s up) plus `seq`.
- Server to client: `ack {ct, off, depth, seq}` on every snapshot; `corr` and `own` when needed. `me` every snapshot
  is sent only in strict mode, which saves about 50 KB/s down per trusted client.
- Removed on the client in trusted mode: lead, lead bonus, late-input handling, `firstReachableKey`, the per-snapshot
  compare. `Prediction.ts` stays for `corr` replays and strict mode.

## Work packages

- **WP0: measure (no behaviour change).** A frame-pacing probe: per rendered frame, the own car's drawn step against
  speed x frame dt, online against offline, on a real link and in the browser (`?netstats` line and
  `__game.pacingProbe()`). Count lead changes and replay ms per frame. Record honest residuals per tick class over
  netsim pack races on every map and class (they set D's limits). Measure Safari and Firefox drift against Node.
- **WP1: own car on the frame clock (v20 protocol, patch release).** Step the predicted car from the `FrameClock`
  accumulator and draw it with that alpha. Keep the input lead with a time-dilation controller (sim rate ±1-2%)
  instead of tick jumps; jump only after a stall. Check: pacing probe within 1 mm of offline at RTT 20 / 150 with
  jitter; `predictNet`, `predictStall`, `inputLatency` unchanged.
- **WP2: near cars without the joint replay.** Continuous simulation + history-delta steering + re-seed rules.
  Check: `nearCars` and `nearContacts` bounds hold (A/B against the replay with `NETSIM_NEAR_COMPARE=1`), replay
  count per minute drops from ~1800 to the mismatch count, `perf:` cost per snapshot.
- **Gate: play-test after WP1 + WP2.** If it now feels like single player, WP3-WP5 become optional.
- **WP3: protocol v10 and the server side.** Claim codec and validation, per-human queue, `trust.ts` (classes,
  limits, bucket, gain budget, strikes), adopt / `corr` / `own`, strict mode. `unit:` suites for the classifier, the
  budgets, the owner split and the queue. Trust is off by default behind a server flag.
- **WP4: client side.** Own clock and `ct`, start anchoring, apply `corr` / `own`, remote keys by `off`, idle
  warning, spectate and WP4-of-v20 feedback on the new keys, `?trust=0` debug flag.
- **WP5: cheat bots and release.** Netsim protocol bots, each with a bound that must hold:

  | Bot | Must end as |
  |---|---|
  | `cheatSpeed` (claims a little further each tick) | gain ≤ 2 m a lap, then strict mode |
  | `cheatTeleport`, `cheatWall` (through scenery) | rejected at once |
  | `cheatNoKnock` (ignores `corr` after a hit) | server state stands, claims ignored |
  | `cheatSlowmo` / `cheatFastmo` / `cheatWithhold` | no gain; strict mode or violation |

  Plus `trustClean` (no rejection in clean laps, all maps and classes, three browsers' drift injected),
  `trustPack` (8 cars: rejections per minute, own corrections), `trustLink` (jitter, loss, stalls: no strict mode for
  an honest client up to 3% loss). `forgedState` is rewritten (it asserts the opposite today). Tune from data, docs,
  minor version.

Order: WP0 → WP1 → WP2 → gate → WP3 → WP4 → WP5.

## As built: WP1 + WP2 (netsim numbers, 2026-12-11)

**WP1, input clock** (`net/inputClock.ts`, `NetClient.update(dt)`, `TUNING.net.prediction.clock`): the predicted car's ticks
come from a fixed-step accumulator fed by the frame clock's dt; the lead is fractional and held by running the clock up to
5% fast or slow (error low-passed 0.15 s, gain 0.02); a stall (> 12 ticks behind) samples the due keys at once; more than 18
ticks ahead holds. Drawn step error against speed, per frame (`predictNet` pacing lines):

| Case | v20 p95 / max | v20 jump frames | v21 p95 / max | v21 jump frames |
|---|---|---|---|---|
| Solo, RTT 20 ms | 78 mm / 2.8 m | 5 | 16-20 mm / 23-29 mm | 0 |
| Solo, RTT 150 ms | 78 mm / 1.7 m | 5 | 11-19 mm / 26-31 mm | 0 |
| Pack of 8, RTT 80 ms | 78 mm / 2.2 m | 6 | 15-18 mm / 25-29 mm | 0 |

**WP2, near mode "continuous"** (the default; `near.mode` "forwardSim" is v20): near cars are never rewound on a match. Each
snapshot's error of the car's history at its tick is added to the body (`nearCars.ts` `steerNear`: horizontal position,
velocity, yaw and yaw rate only; height, roll and pitch stay with the car's own ground contact, because a vertical nudge made
the contact solver launch cars), with the server's steer, HP and part damage copied in. A real joint replay runs only

- while a near car may touch the own car (`nearContactRisk`: centres within `contactM` 5.5 m, or after closing for 0.3 s):
  without this rule the own car got ~1.4 m corrections after bumps at 150 ms RTT (p95 1.19 m, bound 0.5);
- to re-seed: error over `reseedM` 3 m, vertical / tilt limits, flags disagreeing for more than 4 snapshots, not finite;
- on entry and on an own-car mismatch (as before).

`nearCars`, 40 s in a pack (A/B with `NETSIM_NEAR_COMPARE=1`):

| RTT | Mode | Replays / min | Near body error p95 | Near drawn error p95 | Own correction p95 |
|---|---|---|---|---|---|
| 20 ms | forwardSim | ~1570 | 0.18 m | 0.31 m | 0.05 m |
| 20 ms | continuous | 313 | 0.28 m | 0.51 m | 0.003 m |
| 150 ms | forwardSim | ~1810 | 0.35-0.45 m | 0.58-0.66 m | 0.001 m |
| 150 ms | continuous | 433 | 1.08 m | 1.61 m | 0.16 m |

`nearContacts` (continuous, 4 races per RTT): post-contact own correction p95 0.04 m (20 ms) and 0.19 m (150 ms), bound 0.6.
The cost: near cars sit about 2-3 times further from the server's pose than with a replay per snapshot, and a tight pack
still replays most snapshots (the contact rule). The largest single near-car correction was 8.5 m (forwardSim: 0.9 m): rare, but a visible slide. Open: grid cars overlap-depenetrate before GO (the first re-seeds).

## Decisions for the owner

- **D1: go past the gate?** Recommended: decide after playing WP1 + WP2. They are small, safe, and fix the three
  causes found above.
- **D2: what a lost-trust player gets.** Recommended: strict mode (v20), a log line, no automatic kick.
- **D3: claim content.** Recommended: the full client-owned state every 2nd tick as JSON; binary only if the uplink
  on phones needs it.
- **D4: bumps need not be symmetric** between two trusted cars (within the interaction limit). Recommended: accept.

## Risks

- **Two clients claim the same space** (each sees itself ahead). The server bodies overlap, Havok pushes them apart,
  both exceed the limit and both are corrected. Near-car accuracy keeps this to tight side-by-side racing; the bucket
  stops it lasting. Measured in `trustPack`.
- **The limits are guesses until WP0.** Too tight: honest players drop to strict mode. Too loose: more cheat room.
  Both are measured by named scenarios.
- **The cheat surface is real, though small.** Inputs were unforgeable; a claim is not. The bound is what `cheat*`
  proves, and aim or item cheats are unchanged (still server-side).
- **Slow devices.** A client that cannot hold 60 ticks a second falls behind real time; the server coasts, and past
  the coast budget the car is corrected forward. Same outcome as v20's stall rule.
- **Hidden state in the split.** A field the claim lacks but the step reads shows up as a steady clean-class residual.
  WP0's residual log finds it.
- **History-delta steering is first-order.** Large errors need the re-seed; the A/B in WP2 says whether it holds
  v20's contact numbers. Fallback: keep the replay, but only every 4th snapshot.
- **More modes to keep working** (trusted, strict, `?predict=0`). Strict mode is exercised by every cheat scenario
  and by `trustLink`, so it cannot rot.
