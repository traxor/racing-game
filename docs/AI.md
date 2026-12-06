# AI bots

Racing-line bots for "ai" racers (`RacerControl "ai"`, `RacerSpec.ai.difficulty`), offline and online (server-side seats).
Code in `src/ai/`; session wiring in `src/race/RaceSession.ts`, field building in `src/race/botField.ts`.

## Pipeline

Precomputed per track (cached per `TrackLayout`) or per class:

1. `RacingLine`: minimum-curvature elastic band over the waypoints (fixed iteration count), capped near parked dummies.
2. `SpeedProfile`: per-class speed along the line: corner limit from grip, a forward pass (real engine, drag, slope) and a
   backward pass (real brakes, friction circle).
3. `Hazards`: uniform grid of solid scenery and boundary segments for recovery.
4. `Combat` item spots: boxes and boost pads as (arc length, offset from the line).

Per bot, per tick (`BotDriver.input`):

1. `Recovery.begin/step`: a state machine (racing, rejoin, unstuck, wrongWay, flipped, wrecked, missed, water). In any
   state but racing it returns its own input and the rest is skipped.
2. `HumanModel.pre`: the corner plan (braking-point shift, line error, a seeded mistake) as `DriveMods`.
3. `Combat.step`: fire decision, wanted item offset (rate limited, smoothed), dodge weave.
4. `Tactics.step`: every 6 ticks decide follow / overtake / defend / avoid from the delayed view of the traffic
   (`Perception`); every tick slew the lateral offset (1.5 m/s, faster to avoid) and apply the speed cap.
5. `Controller.drive`: pure pursuit on the line (look-ahead point interpolated between waypoints) + yaw-rate loop +
   pedals tracking the profile.
6. `HumanModel.post`: lag, rate limits and noise on steer and pedals.

`RaceSession.tick` order: traffic capture (one frame of every car in track coordinates, shared by all bots), then
per racer the input (bots call `BotDriver.input`), then physics. The bot reads frames `reactionMs` old.

## Determinism rules

- No `Math.random`, no wall clock, no DOM in `src/ai`. Each bot owns a `mulberry32` RNG from `TUNING.sim.rngSeed`
  mixed with its racer index (`BotDriver.setSeed` in tests); the session's RNG is never used.
- Nothing is allocated per tick except the `nearest` results; outputs are scratch objects the session copies.
- Timing is measured only by the harness: `RaceSession.botTimer` is injected by `sim` and the server; unset, nothing is read.
- Same grid seed + same racers => identical inputs and positions (`ai: determinism`, `pack determinism`).
- Server bots: seat k is the same whatever the count (the class/paint deal is prefix-stable); the grid seed is random per race.

## Tuning difficulty

All numbers: `TUNING.ai` (`config/tuning.ts`).

- `difficulty.<easy|medium|hard|expert>`: `gripUsage` (share of the grip the speed profile uses: sets pace),
  `reactionMs`, `steerNoise`, `mistakeRate`, `brakeJitterM`, `brakeBiasM`, `aggression` (overtake and fire eagerness),
  `itemPatienceS`, rate limits and lags, `lineErrorM`, `highSpeedFear`. `skillJitter` is the seeded per-bot spread.
- `classGrip`: per-class reference lateral acceleration; `control`, `human`, `tactics`, `combat`: the stages above.
- Change `gripUsage` first for pace, then re-run `npm run sim -- ai:` and read the pace and band tables. Bands are
  checked per difficulty against the expert reference lap; the order easy > medium > hard > expert must hold.

## Items (`Combat`, weapons v3 phase 2)

`Combat.step` reads the roof item and decides per item; everything uses the weapons' own lock functions
(`weapons/locks.ts`), so what a bot believes it can lock is what the weapon will lock. A bot never shoots at a parked
dummy or a wreck. Every shot is a real press (`pressTicks` ticks down, then up), after the reaction time (`reactionMs`).

| Item | Bot rule |
|---|---|
| Seeker | as before (forward lock: good shot at once, else after `itemPatienceS`). With no lock ahead and a car that has stayed within `rearSeekerRangeM` behind for `reaction + patience/2`: press Primary with Look back held (`Combat.lookBack` -> `InputState.lookBack`) |
| Darts | a car on the nose line: within `dartConeDeg` of the heading and `dartRangeM`; one shot per `weapons.darts.cooldown`, the next shot needs no new reaction while the car stays on the nose |
| Tail-gunner | the rear lock finds a car within `tailRangeM` behind (reaction time only) |
| Hornet | `hornetLockTargets` finds >= `hornetMinTargets` cars at once, or one car after `itemPatienceS` |
| Gatling (hold Primary) | `gatlingTarget` (the turret's own pick: nearest car in the 25 degree cone ahead, with line of sight through the session's `WorldView.los`, the same physics ray the weapon uses) inside `gatlingRangeM` (lerp by `aggression`: easy 45 m, expert 85 m, once firing the gun's 90 m). The target must stay in the cone for max(reaction, `gatlingStartDelayS`: easy 0.5 s, expert 0.15 s); the bot then holds Primary and keeps holding `gatlingKeepS` after the target left (easy 0.2 s, expert 1 s, so easy bots stop early). It lets go at `gatlingHeatStop` heat (or the lock) and starts again once heat <= 0.7. Never at dummies or wrecks. It never uses Look back. `counts.gunTicks` = ticks held |
| Flares (rear, Secondary) | a homing projectile aimed at the bot (`WorldView.mTarget`, Seekers, Tail-gunner missiles and Hornets alike) is approaching and closer than `flareRangeM` (lerp by `aggression`: easy 30 m, expert 56 m) for the reaction time; one press per `flareCooldownS` |

Bumper shields (Ram plate front, Rear guard rear; phase 4) are passive: no button, no decision. The only AI effect is the
pickup rule (`canAcceptAny`: a box is worth a detour while any of the three mounts is empty, a worn shield counts as
refreshable), so a bot with a fresh plate and guard plus a roof item drives through boxes like a full one. Bots ram by
accident only (the plate absorbs and moves crash damage by itself); there is no ram tactic.

Easy bots are late by construction (small range, 380 ms reaction): they usually press after the missile has passed the point
where a flare still helps. Knobs: `TUNING.ai.combat` (`dartRangeM`, `dartConeDeg`, `tailRangeM`, `rearSeekerRangeM`,
`hornetMinTargets`, `flareRangeM`, `flareCooldownS`, `gatlingStartDelayS`, `gatlingKeepS`, `gatlingRangeM`, `gatlingHeatStop`) and the difficulty rows (`reactionMs`, `aggression`, `itemPatienceS`).
`Combat.counts.byItem` (presses per item), `counts.backward` and `counts.flares` are what the `ai:` scenarios read.

## Deployables (`Combat`, `HazardAwareness`, `Tactics`; weapons v3 phase 5)

Rear items on Secondary fire: oil, spikes, barrier, mine (they share the rear slot with Flares and the Rear guard).

**Dropping** (`Combat.deployItem`, reaction time first): a racer (not a dummy or a wreck) is behind the bot within
`deployRangeM` (lerp by `aggression`: easy 18 m, expert 30 m; at least `deployMinM`) with a lateral offset from it of at
most `deployLineM` ("a similar line"). Where: oil and spikes want a braking zone (inside a corner or a turn-in within
`deployCornerM` ahead) or a narrow road (`deployNarrowHalfM`); the barrier wants a straight (|steer| < `straightSteer`, no
corner near); the mine goes at once. After `itemPatienceS` plus the reaction time any of them goes anyway. The leader keeps the
item until a chaser shows up; a bot further back also unloads it at a racer within `deployFarM` behind after `deployHoldCapS`
(so a held item does not sit for the whole race). A barrier is only dropped when a racer on the line could not reach it within `deployBarrierReactS` (1.2 s at its speed, at
least `deployBarrierMinSpeedMs`): a block dropped on a chaser is a wall, not a hazard; the unload path obeys the same
rule. The press is the Secondary button (`pressingSecondary`, shared with
flares); `counts.deployed` and `counts.byItem[id]` count the drops.

**Avoiding** (`HazardAwareness`, `WorldView` hazard arrays, `Tactics.addHazards`): the session fills the world view with
every live hazard in track coordinates (a barrier every tick, as it moves; static ones once by id). A bot does not know
a hazard at once: it must have been inside the see range (`TUNING.ai.hazards.seeRangeM`, lerp by aggression: easy 40 m,
expert 130 m) for the reaction time plus an extra delay (`extraDelayS`: easy 0.5 s, expert 0), and some are missed outright
until `closeNoticeM` (8 m: too late to steer round) with a chance `missChance` (easy 35%, expert 0) decided by a seeded
hash of bot index and hazard id (no RNG, same outcome every run). A bot knows its own drops. Known hazards enter the
Tactics scratch as stopped virtual cars (id `count + k`, the footprint of the hazard as extents: oil radius 3.5 m, mine
2.5 m, spikes 0.3 x 2.5 m, barrier 2.5 x 0.8 m by its yaw to the road), so the existing path check (`evalSep`) and avoid
search steer round them with no new logic. Oil, spikes and mines are "soft": never a follow lead, never an emergency, never a
stopped car for the pull-out logic (the bot steers round and otherwise drives on, even through one if the road has no
room). A bot standing inside a soft hazard (a slick dropped under it) is not in an emergency: `Tactics` tracks the hard
separation (`hardSep`) apart, so only a hard obstacle (a car, a barrier) brakes it to a stop. `pullCap` is reset whenever
the lead is gone, so a barrier that despawns leaves no stale crawl speed. A barrier is hard, like a parked car (follow cap, overtake round it on either side: both sides are tried, and the
pass is given up when a later-noticed neighbour blocks the chosen side). A bot that hits a barrier it missed recovers by
the existing `Recovery` (unstuck / rejoin). Known limit: three barriers side by side across half the road with the middle
one missed make a hard bot stop, creep and recover for about 80 s (the lap is still finished); a realistic single or
double drop costs nothing.

Checks: `ai: bots drop the rear deployables` (8 hard bots refilled with each: drops > 0), `bots steer round a known slick`
(expert and hard: wheels never in the oil, centre at least 3.5 m from the slick, no spin; easy is reported: it drives
through), `a bot gets past barriers and finishes the lap` (a row of three on the racing line, hard and easy finish).

## Checks

| Suite (`npm run sim -- <filter>`) | Guards |
|---|---|
| `unit:` ai / line / recovery / bots | line geometry, profile, perception delay, tactics, state machine, field building, lock test |
| `ai: pace`, `pace by difficulty`, `difficulty order and bands` | lap times vs the autopilot limit lap per class/map; difficulty ordering |
| `ai: clean laps` | no hits, wrecks, recovery or off-road beyond small limits (combat off: pure driving) |
| `ai: human-likeness` | steer rate <= skill limit, steer sign flips on straights < 2/s, partial throttle, lap spread (combat ON) |
| `ai: determinism`, `no speed cap`, `reaction to a car dropped ahead` | repeatability; no cheating; reaction time and a safe stop |
| `ai: recovery scenarios`, `damaged cars` | each recovery state gets back racing; damaged laps stay near the undamaged one |
| `ai: idle car on the grid` | one parked external car + 3 hard bots, 24 grid seeds on the oval (every one that used to jam) + 8 on Pinewood, started with the countdown like the server: every bot > 40 km/h at 8 s, no contact, no wreck |
| `ai: combat`, `lone bot takes boxes and pads` | fires only with a lock (never at dummies or wrecks), boxes and pads taken |
| `ai: pack race ...` (5 variants) | 8 bots: finish, contacts, overtakes, other grid seeds, determinism. Jam metric (`debug/jamTracker.ts`): at least 3 racers under 20 km/h for longer than 8 s (the 3 s after a weapon hit do not count) fails; max and mean slow cars and the longest jam are reported per seed. The no-items control keeps the old instant pile-up count; the barrier-wall control proves the metric catches a stuck pack (37.1 s jam) |
| `ai: bots drop the rear deployables`, `steer round a known slick`, `gets past barriers` | see "Deployables" |
| `ai: weapons v3 items`, `flares against an incoming Seeker` | 8 hard bots refilled with each roof item use it within 60 s (Seeker, Darts, Tail-gunner, Hornet, Gatling: presses, hold ticks and hits all > 0); a bot with Flares presses Secondary against a Seeker fired from 90 m behind (hard and expert, and the Seeker misses; easy and medium reported) |
| `perf: bot cost` (3 cases) | mean ms per bot per tick (fails above 1 ms): plain ~0.02, gatling on every bot ~0.03, every item kind active (gatlings, 10 hazards, 3 barriers) ~0.03 with the whole sim tick ~0.5 ms |

The pace, band, damage and clean-lap runs set `BotDriver.combatOff` so a box detour or a boost does not blur the lap
time; human-likeness and all pack races run with combat on. Online: `netsim` covers `setBots`, server bots and `botMsPerTick`.
Manual tools: `scripts/probes/racingLine.ts` (line stats, SVG), `aiTrace.ts` (one bot, per tick), `aiPack.ts` (pack).

## Standing start behind a stopped car

A slot 3.5 m behind a parked car (a human who never moves) cannot be steered round: the stop gap holds the bot, and the
lane-change time to the car (rate x time to arrive) never lets the lane clear while the bot stands. The handling lives in
`Tactics.stoppedCarTooClose` and covers any car that has stood still for at least `pullOutStillS`, within `pullOutRangeM`:
- **Pass side:** `stillPassSide` picks it: the side the racing line takes, unless the road has no room there. It is kept in
  `stillSide` for the whole approach, so the back-off, the pass and the overtake logic (which never crosses to the other
  side of a stopped car) agree.
- **Hold and back off:** on a standing start, when the clearance plus what the turning circle can still gain in the gap is
  short of the pass clearance, the bot holds (cap 0, `boxedIn`). `Tactics.boxedSide` then makes `Recovery` back off after
  `boxedInSeconds`, with the nose swinging to the pass side. A back-off also drops any overtake in progress
  (`Tactics.releaseOvertake`), so the side is chosen afresh once the car rolls.
- **Approach limit:** a rolling car that is still too close is limited to a crawl (`pullCrawlMs`). Otherwise the approach
  speed is capped so that it arrives no sooner than the lateral move takes (`pullCap`).
- **Standing start again:** `launched` (above `pullOutMs`) ends the standing start, but standing still again for
  `pullOutStillS` starts it once more, so a bot that backed off and stopped beside the parked car is not left in "avoid".
- **Slow lane changes:** below `slowMs` the lane-change time may be `slowHorizonS` long.

Sessions without dummy cars (every normal race) build the `Track` with `dummies: false`, so the racing line has no
dummy lane changes; the checks run on those lines. The pack races are sensitive to a start-grid change: check
`npm run sim -- pack` after touching any of it.
Probe: `node scripts/run-ts.mjs scripts/probes/aiIdleStart.ts <map> <seedFrom> <seedTo> [traceSeed]`.

## Known limits

- A wedged car is shoved by the cars queued behind it, and a stopped car 3 m off the lane still counts as "in the lane" for
  the followers (`findLead` margin): Pinewood grid seed 4 shows a 6.5 s jam (limit 8 s) after a barrier drop. Not fixed.

- No slipstream mechanic, so following closely gives no speed gain and the overtake is a plain lane change.
- The missile dodge (a weave when a missile homes close) has no scenario that proves it works.
- Overtakes are chaotic: results depend on the grid seed and small controller changes (the standing start can pile up
  cars on some seeds); the suite checks statistics over several seeds, not any single pass.
- The race ends when the humans finish; bots still racing are cut off (offline with no human, when all finish).
