# Plan v32: bots that drive round things

Goal: a bot never stands still behind something it could drive round, never drives back into the thing that stopped it,
and never sits in a dead end. Three behaviours carry that:

1. **A blocked lane is passed, not queued behind.** A stopped, wrecked, flipped or stuck car, a barrier, a boulder or a
   container is an obstacle with a way round it. The bot plans that way early and takes it at speed.
2. **A closed road means the other road.** On maps with route branches (Container Port, Iron Gorge, Thames Reach, Five
   Boroughs, The Long Haul) a bot that finds its lane shut switches while it still can, and backs out to the fork when
   it cannot.
3. **Stuck means back off and go round.** The unstuck move is planned from what is actually in the way, and the bot
   remembers the spot so the next attempt goes somewhere else.

The rest of the plan (queues, slow cars, live hazards, the known limits in `docs/AI.md`) uses the same new parts.

Target version: 0.37.0 (minor: player-visible). Not measured yet: every number below marked "target" is a goal for
WP0 to confirm or correct, not a result.

## Where the bots are today (read from the code, 2026-12-15; nothing run)

- **The traffic model is one number.** `Tactics` holds a single lateral offset from the racing line. When the path is
  not clear it scores 8 candidates (`avoidSteps` 3 x `avoidStepM` 1.5 m each way, the current target, the line), all
  clamped to `halfWidth - roadMargin` (1.2 m). So it can never plan "left of the first car, then right of the second",
  and it never uses the drivable run-off although grass is open on most maps.
- **A stopped car becomes a lead to follow.** `findLead` picks the nearest non-soft thing in the lane and `limitFor`
  brakes for it to `stopGapM` (4 m). Mode turns to "follow" and the bot stops. A pass round a standing car exists only
  for the standing start (`stoppedCarTooClose`, `launched` false). A rolling bot that arrives behind a stopped car
  relies on the overtake logic, which wants a pace or closing advantage and room judged at constant velocity.
- **Unstuck is blind.** After `idleSeconds` (3 s) at a standstill, `Recovery.tryUnstuck` reverses for a fixed
  `reverseSeconds` (1.3 s) with the opposite steer, then drives forward on the same line with the same tactics. It knows
  nothing about what blocked it. Three tries in `attemptWindowS` (20 s) press reset; the tuning comment already
  describes the result on Container Port ("a drive-back-into-it cycle of ~5.3 s, nose in to a container stack").
- **Route choice ends 90 m before the fork.** `RouteChooser` re-asks the crane schedule every tick only while
  `b.from - lap > commitM`. Past that the route stands. Between fork and merge the route is whatever road the car is
  on. A bot in a lane whose container lands late (a queue slowed it, a hit, a respawn) reaches a full-width block: the
  lane is 12 m wide (`HW_LANE` 6), the container 12.19 m long across it. There is no behaviour for that; it ends in
  the unstuck cycle and a reset.
- **Known limits already written down** (`docs/AI.md`): a stopped car 3 m off the lane still counts as "in the lane"
  for followers and a wedged car is shoved by the queue (Pinewood seed 4, 6.5 s jam); a hard bot followed a 60 km/h car
  for 30 s on Skyline without passing; the outside pass on Skyline's elevated sweeper can reach the parapet; the
  missile dodge has no scenario. The pack-race jam limit was raised from 8 s to 10 s in v0.36.

## Dynamic maps: what each one needs (audit of `src/maps/`, read from the code)

Six of the twelve menu maps change during a race. The six older maps (Pinewood, Canyon, Canal Quarter, Skyline,
Stockholm) have nothing scheduled; Frostline has ice holes, which bots already steer round as soft hazards.

| Map | What changes | Bots today | Needed |
|---|---|---|---|
| Container Port | Crane closes one lane of each canyon; straddle carriers cross (non-lethal, slow, they push) | Route choice up to 90 m before the fork; carriers are not `hazardous`, so no bot reacts to them | Reroute (WP4); carriers as moving obstructions (WP6) |
| Iron Gorge | From lap 2 rubble closes the right lane of the ledge for good; 2 trains x 3 crossings; 2 rockfall zones, also started by blasts | Line narrowed by the closure; crossings read; landing points are obstacles from the rumble on | A bot beside the closure when it fires (mid-span) has no plan: corridor (WP2). Queue at a crossing: nobody stops on the rails (WP5) |
| Thames Reach | Tower Bridge bascule (half-raised mandatory jump); tide from lap 2 puts puddles across the Embankment; Blackfriars branch | Jump floor and branch choice exist | Flood: see the gap below (WP6) |
| Five Boroughs | DUMBO freight crossings; two forks; construction-gap jump; steam force zones | Crossings, forks and the jump are handled; force zones are not read | Force zones (WP6) |
| Meridian | Airliners on taxiway crossings; a lethal landing rolling out along the straight; jet blast and wake zones | Crossings and the rollout lane are handled; blast and wake zones are not read | Force zones (WP6) |
| The Long Haul | Tide floods 680 m of coast road at 75 s; high tide at 300 s closes a lane with debris; headland branch; railway; rockfall; gorge jump | Closure, branch, crossing, rockfall and jump are handled | Flood: see the gap below (WP6) |

Two gaps found that are not about blocked roads:

- **A flood that starts mid-race is probably invisible to the speed profile.** A phase's `surface` change goes into
  `Track.surfaceOverrides`, but the racing line's puddle mask is built once and cached per layout
  (`RacingLine.ts` `lines`), and only a lane closure makes a new route view. So after the tide comes in, bots would
  keep dry-road speeds through the puddles on The Long Haul and Thames Reach and aquaplane. Read from the code, not
  run: WP0 confirms it with one lap after the phase fires.
- **No bot reads a force zone** (`race/ForceZones.ts`: jet blast, wake, crosswind, steam). Nothing in `src/ai`
  mentions them. Whether that costs anything is a WP0 measurement (off-road time and hits inside the zones).

A general rule for all of them, used by WP6: a scheduled change is known ahead (the schedule is pure), so the bot
should see it coming with the same reaction-time rule as a crossing, not discover it by hitting it.

## Design

Three new pure modules in `src/ai/`, all deterministic, DOM-free, with no per-tick allocation (typed scratch arrays
like `Tactics`), and inside the `perf: bot cost` limit.

### `Obstructions`: one list of what is in the way

Today cars, deployables and world obstacles reach `Tactics` as one scratch list but with different rules, and Recovery
sees none of it. `ai/Obstructions.ts` builds one per-bot list per decision (every `tactics.period` ticks) of **things
that will not get out of the way**:

- a car that is wrecked, flipped, flagged stuck (`stuckDetector`), in a recovery state other than racing, or slower
  than `stationaryMs` for `stillS` (target 0.7 s; a car launching off the grid or braking for a crossing is not one:
  a car held by `worldSpeedCap` or by the countdown is excluded by reason, not by time);
- barriers, resting boulders, crane containers, closed-lane rubble (`"debris"` closures), a chain lying on the road;
- **blocker memory**: spots where this bot got stuck (position, radius, expiry), see `Escape` below.

Each entry is a footprint in track coordinates (arc position, lateral centre, half extents, route piece, level) plus a
`passable` flag and, for scheduled things, the time it goes away (a crane's container: from `worldEventMath`). Seen
through the bot's delayed perception like everything else (`Perception`, `HazardAwareness`), so easy bots notice late.

Moving cars stay in the existing constant-velocity model. The `findLead` margin is fixed here: an obstruction is "in my
lane" by its real footprint against the planned path, not by `laneMargin` round the line.

### `Corridor`: a path through the free space

`ai/Corridor.ts` replaces the 8-candidate avoid whenever an obstruction is within the look-ahead.

- **Grid:** stations every 4 m over `max(60 m, 4 s x speed)` (capped at 160 m), lateral cells of 0.5 m over the whole
  drivable width: the road, plus run-off that the `Hazards` grid shows free of scenery, boundary, water, parapets,
  tunnel walls, jump gaps and ice holes. Off-road cells cost more (slower surface) but are allowed.
- **Blocked cells:** every obstruction footprint grown by the car's half width plus a clearance that shrinks with
  aggression (`sideClearM`).
- **Search:** one forward dynamic-programming pass. Cost = distance from the line + lateral rate (limited by what the
  car can do at its speed, so a late swerve is not offered) + off-road cells + a bonus for the side already chosen
  (hysteresis, so the bot does not flip sides between decisions).
- **Output:** the lateral target along the next stations (fed to the controller as the offset, slewed as today), a
  speed cap from the tightest gap and the sharpest lateral move, and one of three verdicts: `clear`, `squeeze`
  (a gap narrower than `squeezeM` is taken at a crawl) or `shut` (no path at any speed).
- **Cost:** about 40 stations x 30 cells x 3 transitions at 10 Hz; target under 0.01 ms per bot tick on top of the
  measured ~0.02.

Skill still matters: look-ahead length, clearance and the reaction delay come from `BotSkill`, so an easy bot starts
its move later and slower. No difficulty stops and waits behind a parked car.

### `Escape`: the planned unstuck

`ai/Escape.ts` replaces the fixed reverse in `Recovery`'s "unstuck" state.

- **Breadcrumbs:** each bot keeps its last ~80 m of driven path (a ring of points every 2 m, recorded while racing).
- **Plan:** on a stuck detection, sample a small fan of reverse moves (straight, left, right; 3 to 10 m) checked
  against the `Hazards` grid and the obstruction list. Take the shortest one after which `Corridor` reports a path
  forward. None found: reverse along the breadcrumbs (always drivable: the car came that way) until one exists.
- **Blocker memory:** the stuck spot goes into the obstruction list for `memoryS` (target 20 s) with a radius, so the
  forward path afterwards goes round it instead of into it again.
- **Earlier trigger for the obvious case:** `Corridor` says `shut` or `squeeze` failed and the bot is at a standstill
  with something solid within 2 m of its nose: escape starts after `blockedS` (target 0.8 s) instead of 3 s.
- **Ladder:** planned reverse, breadcrumb reverse, the existing three-point turn, reset. Reset stays the last step and
  keeps `giveUpSeconds`.

### `Reroute`: a shut road

Extends `ai/routes.ts` and adds one recovery state.

- **Late lane change:** the route may change up to the physical divider nose, not `commitM` before the fork, when
  `Corridor` shows the lateral move fits at the current speed (it caps the speed if needed). Asked with the bot's real
  arrival estimate, as now.
- **Stop short:** a bot in a lane that will be shut when it arrives slows to stop `holdM` before the block, in the
  open, rather than drive up to the container.
- **Wait or back out:** the obstruction carries its end time. The bot compares waiting with backing out to the fork
  (distance / reverse speed + the lane again) and with a reset (respawn delay + distance lost), and takes the cheapest.
  On Container Port the fork is about 60 m behind the drop point: backing out along the breadcrumbs at a raised
  reverse speed (target 35 km/h on a known path) takes roughly 8 s, against most of a lap for the crane.
- **State `reroute`:** reverse along the breadcrumbs to the fork mouth (where both roads lie side by side,
  `route.mouthM`), switch `piece`, drive on. Cars coming up the lane are obstructions to the reversing bot too: it
  keeps to one side and stops for them. Gates and standings are unaffected (lap distance is already mapped per branch).
- **Maps without a second road** (a full block from a barrier wall, rubble, a wreck pile): wait when the end time is
  known and short, else `Escape`'s ladder; the bot fires at a shatterable block when it has something to fire.

## Work packages

Each is a PR that keeps `npm run sim` and `npm run netsim` green. New `ai:` scenarios go into `AI_SCENARIO_NAMES`.
Limits are set from the WP0 numbers and tightened by the WP that earns it; none is loosened ahead of a real CI failure.

### WP0: measure

- Probe `scripts/probes/aiBlocked.ts` and a **lost-time metric** in the pack races next to the jam metric: per bot,
  seconds below 10 km/h (outside the 3 s after a weapon hit, a crossing wait, the countdown), resets pressed, unstuck
  attempts, with the cause (lead kind) of each stop.
- Run 8-bot packs on all 12 menu maps x 3 grid seeds x hard and easy, plus forced cases: a parked car on the line at 6
  arc positions per map, a wreck in a corner, two parked cars with a gap, a container forced down (`forceEvent`) at
  several distances ahead of a bot in each Container Port lane.
- Output: the baseline table in this file, and the real ranking of causes. Reorder WP1 to WP6 if it disagrees with
  the reading above.

### WP1: obstructions

`ai/Obstructions.ts`, the stopped-car rule, footprint-based `findLead`, the session feed (`TrafficFrame` gains the
stuck / recovering state). No behaviour change beyond the `findLead` fix. `unit:` suite; Pinewood seed 4 jam re-measured.

### WP2: corridor planner

`ai/Corridor.ts`, wired into `Tactics` for obstructions; the old avoid candidates stay for moving cars only. Run-off
cells from the `Hazards` grid. Scenarios: `ai: parked car in the lane` (every menu map, 4 classes, 4 difficulties:
passed without dropping below 30 km/h on a straight, no contact), `ai: wreck in a corner`, `ai: slalom of parked cars`,
`ai: barrier wall with one gap`. `stoppedCarTooClose` is kept only for the true standing start; `ai: idle car on the
grid` must stay green.

### WP3: escape

Breadcrumbs, `ai/Escape.ts`, blocker memory, the early trigger. Scenarios: `ai: nose into a wall` (20 spots across
city and container maps: racing again within 6 s, no second contact with the same spot, no reset), `ai: boxed in on
three sides`, the existing `ai: recovery scenarios` unchanged.

### WP4: reroute

Late lane change, stop short, wait-or-back-out, the `reroute` state. Scenarios on Container Port and `branch-test`:
`ai: container lands ahead` at 150 / 80 / 40 / 10 m (switches lane, or backs out; target: racing again within 15 s, no
reset in at least 95% of 40 seeded runs), `ai: both lanes queued`, and `branches:` unchanged. Netsim
`container-port-race` with server bots.

### WP5: queues and slow cars

- Followers of a stopped car pass it too, one side per obstruction (the first bot's side is visible to the rest as its
  path), and nobody shoves a wedged car: the stop gap to an obstruction is kept, the path goes round.
- A reversing or rerouting bot is given room.
- A slow moving car (the 60 km/h case): after `followPatienceS` the corridor planner is asked with the slow car as an
  obstruction moving at its own speed; any difficulty may pass, the rate still scales with `push`.
- Target: jam limit back to 8 s, then lower if the numbers allow; the Skyline 30 s follow becomes a scenario
  (`ai: passes a slow car`, target under 8 s on a straight).

### WP6: live hazards and the written-down limits

- Rockfall reticles, a crane's drop zone and a closing phase lane enter the obstruction list **before** they are
  solid (with their start time), so a bot does not stop under a falling thing or commit to a lane about to close.
- **Phase surfaces:** the puddle mask and the speed profile follow the surface overrides (a line variant keyed by the
  phase state, like `closureKey`), and a bot slows for a flood from the moment the phase fires. Scenario
  `ai: tide` on The Long Haul and Thames Reach: no aquaplane spin in the flooded range.
- **Force zones:** a steady zone gives a lateral lead (steer into the push) and, where WP0 shows hits, a speed cap.
- **Straddle carriers** (Container Port) and any non-lethal mover: moving obstructions, passed or waited for.
- **Crossing queues:** a bot does not enter a crossing unless there is room to clear it on the far side.
- Parapet margin on fast decks (Skyline sweeper), using the corridor's wall cells instead of the offset clamp.
- A scenario that proves the missile dodge.

### WP7: integration

Pace, clean-lap and human-likeness suites on all maps (the planner must not change a lap with nothing in the way:
clean laps within 0.2% of today), `perf: bot cost` with 8 bots and 20 obstructions, `balance:`, determinism, netsim,
`docs/AI.md` rewritten for the new pipeline, the known-limits list updated, version 0.37.0.

## Not in this plan

- A slipstream mechanic, rubber-banding or any new car bonus: bots get smarter, not faster.
- Item strategy beyond firing at a shatterable block (WP4) and the dodge check (WP6).
- Predicting human drivers by intent. Moving cars stay constant-velocity; revisit if WP5's numbers call for it.

## Risks

- **Pack races are chaotic** (seed-sensitive, x64 / arm64 differ on long races). The new checks are statistics over
  seeds, like the existing ones; single-seed results are reported, not asserted.
- **Side flipping** between decisions: handled by the hysteresis term, checked by counting side changes per pass.
- **Run-off use on city maps:** sidewalks and curbs are off-road with solid props; the grid must come from real
  colliders. The unexplained Skyline boulevard hits (something not in `Track.obstacles`) need finding in WP2 first.
- **Reversing up a lane into traffic** can make a new jam; `ai: both lanes queued` exists for that, and backing out is
  skipped when the cost comparison says wait.
- **Online:** server bots run the same code; nothing new on the wire. Prediction proxies are unaffected.

## Results (measured 2026-12-16, `scripts/probes/aiBlocked.ts all`, baseline `docs/bot-baseline-v32.json`)

Built: WP1 + WP2 (obstructions, corridor), WP3 (planned unstuck, also beside standing cars), WP4 (late lane change, back
out to the fork), the flood speed cap, the slow-car side choice (`swingSideM`), and a fix to the missed finish line rule
(`RaceManager.isAhead`). Tried and removed: an earlier stuck trigger (0.7 s when pressed against something seen).

| Case | Baseline | Now |
|---|---|---|
| One parked car, hard (23 spots): touched / unstuck / resets | 3 / 5 / 1 | 2 / 3 / 0 |
| One parked car, easy: not passed / unstuck / resets | 1 / 16 / 2 | 0 / 6 / 0 |
| Two parked cars, gap right, hard: not passed / unstuck / resets | 5 / 46 / 14 | 0 / 2 / 0 |
| Two parked cars, gap right, easy | 4 / 38 / 10 | 0 / 4 / 0 |
| Two parked cars, gap left, hard | 1 / 10 / 3 | 0 / 1 / 0 |
| Two parked cars, gap left, easy | 1 / 15 / 5 | 0 / 2 / 0 |
| Two parked cars, gap in the middle, easy | 1 / 12 / 4 | 0 / 4 / 1 |
| Car across the lane, hard: not passed / touched / unstuck / resets | 1 / 1 / 14 / 3 | 0 / 4 / 6 / 0 |
| Car across the lane, easy | 1 / 1 / 11 / 2 | 0 / 4 / 8 / 0 |
| Wall (19 runs): recovered / s to 40 km/h mean, worst | 16 / 7.0, 16.3 | 15 / 6.5, 7.9 |
| Container Port, crane closure 40 / 30 m before the fork (C2) | stop, 1 reset, +27.8 s | lane change, +0.5 s |
| Container Port C1, closure 150 to 30 m before the fork | +17 s to never merges | lane change, +0 s |
| Container Port C1, box lands 40 m / 10 m ahead in the lane | reset, never merges | backs out +13.4 s / still 1 reset +32 s |
| Flood (Long Haul, expert): s above the aquaplane onset | 12.35 | 0 |
| Flood (Thames Reach, expert) | 3.53 | 0 |
| Slow car (60 km/h) on Skyline from 357 m: s following, hard / medium | 12.1 / 21.1 | 4.7 / 4.5 |
| 8-bot pack races, hard, 108 races (grid seeds 1-9): s standing per race, new minus old | | +1.1 (standard error 2.3: no difference) |
| 8-bot pack races, hard, seeds 1-3 only (36): s standing / resets / finishers | 1147 / 95 / 113 | 1299 / 90 / 117 |
| 8-bot pack races, easy (12): s standing / resets | 393 / 33 | 348 / 26 |

Notes:

- **Pack races are neutral, not better.** The seeds 1-3 sum looked 13% worse; six more grid seeds on old and new code
  (72 races) differ by -0.4 s per race. The mix changed: less standing in follow / overtake, more in the unstuck itself (a
  planned unstuck takes ~1.8 s against 1.3 s and, for a bot alone in a pack race, is not more often right first time).
- **Worse:** bots touch a car parked across the lane at 4 of 23 spots (was 1); one more wall run ends in a reset (4, was 3).
- **Not fixed:** a container that lands 10 m ahead of the car; slow-car follows of 6-8 s at Skyline 595 / 833 / 2499 m.
- **Measured and left alone:** force zones, straddle carriers and crossing queues cost bots nothing; the missile dodge
  does nothing (hit rate equal with it on and off, `scripts/probes/aiDodge.ts`) and was not reworked.
- **Not built:** WP5's queue rules (one side per obstruction for followers, room for a reversing bot), pre-solid
  obstructions (rockfall reticle, crane drop zone), the parapet margin on fast decks.
