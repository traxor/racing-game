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
| `ai: pack race ...` (4 variants) | 8 bots: finish, contacts, pile-ups, overtakes, other grid seeds, items off control, determinism |
| `perf: bot cost` | mean ms per bot per tick (fails above 1 ms; ~0.02 measured) |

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

- No slipstream mechanic, so following closely gives no speed gain and the overtake is a plain lane change.
- The missile dodge (a weave when a missile homes close) has no scenario that proves it works.
- Overtakes are chaotic: results depend on the grid seed and small controller changes (the standing start can pile up
  cars on some seeds); the suite checks statistics over several seeds, not any single pass.
- The race ends when the humans finish; bots still racing are cut off (offline with no human, when all finish).
