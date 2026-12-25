# AI bots

Racing-line bots for "ai" racers (`RacerControl "ai"`, `RacerSpec.ai.difficulty`), offline and online (server-side seats).
Code in `src/ai/`; session wiring in `src/race/RaceSession.ts`, field building in `src/race/botField.ts`.

## Pipeline

Precomputed per track (cached per `TrackLayout`) or per class:

1. `RacingLine`: minimum-curvature elastic band over the waypoints (fixed iteration count), capped near parked dummies.
2. `SpeedProfile`: per-class speed along the line: corner limit from grip, a forward pass (real engine, drag, slope) and a
   backward pass (real brakes, friction circle).
3. `Hazards`: uniform grid of solid scenery, the jump ramps beside the line and boundary segments for recovery.
4. `Combat` item spots: boxes and boost pads as (arc length, offset from the line).

Per bot, per tick (`BotDriver.input`):

1. `Recovery.begin/step`: a state machine (racing, rejoin, unstuck, wrongWay, flipped, wrecked, missed, water). In any
   state but racing it returns its own input and the rest is skipped. A bot that stays out of racing for
   `TUNING.ai.recovery.giveUpSeconds` (25 s) in a row, cycling rejoin / wrong way / unstuck in a spot the attempts cannot get
   it out of, presses reset (v22: harder blasts throw bots into such spots; Stockholm grid seed 4 showed it).
   The wrongWay turn is for the road only: a car past the road edge with no wheel on asphalt (`RecoverySense.pastRoad`: also one
   thrown onto a slope with its wheels in the air) rejoins instead (Sunset Canyon grid seed 4 shuffled on the slope for 14 s).
2. `HumanModel.pre`: the corner plan (braking-point shift, line error, a seeded mistake) as `DriveMods`.
   Line errors stay `entryEdgeMargin` inside the road edge (a wide exit `mistakeEdgeMargin`); between bridge parapets
   (`TrackLayout.bridges`, from `wallLeadM` before them) both keep `wallEdgeMargin`, the line's own margin, from the
   wall. The bound is the tightest over the next 2 x `offsetBlendS` of road (the error follows its target with that lag).
3. `Combat.step`: fire decision, wanted item offset (rate limited, smoothed), dodge weave.
4. `Tactics.step`: every 6 ticks decide follow / overtake / defend / avoid from the delayed view of the traffic
   (`Perception`), and plan a path round anything standing on the road (v32, `Obstructions` + `Corridor`, see "v32: blocked
   roads" below); every tick slew the lateral offset (1.5 m/s, faster to avoid) and apply the speed cap. Beside bridge
   parapets (and `wallLeadM` before them) the traffic offset is clamped so that line + human offset + traffic offset
   stays inside `wallEdgeMargin` of the wall over the next 2 x `offsetBlendS` (WP7, `HumanModel.wallLimits`): the
   offset is relative to the line, and on Skyline's spiral entry the line swings ~10 m across the road in 75 m, so an
   overtake offset kept through the swing put cars into the flared inner parapet (60-77 HP hits on every lap).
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
  `itemPatienceS`, rate limits and lags, `lineErrorM`, `highSpeedFear`, `assist` (expert only, see below). `skillJitter` is the seeded per-bot spread.
- `classGrip`: per-class reference lateral acceleration; `control`, `human`, `tactics`, `combat`: the stages above.
- Change `gripUsage` first for pace, then re-run `npm run sim -- ai:` and read the pace and band tables. Bands are
  checked per difficulty against the expert reference lap; the order easy > medium > hard > expert must hold.

### Expert assist (v25 WP4)

**A deliberate handicap for the human, on purpose:** expert bots drive a slightly better car than the class. The product
owner asked for it (a real challenge); easy, medium and hard get none and humans never do. `TUNING.ai.difficulty.<level>.assist =
{ topSpeed, engine, grip }` (not jittered): expert 1.05 / 1.06 / 1.03, every other level 1 / 1 / 1.

- Mechanism: `resolveCarSpec(classId, assist)` (`vehicle/CarClass.ts`) returns a scaled, frozen spec, one cached instance
  per (class, assist) (an identity assist returns the plain cached spec itself): `maxSpeedKmh` and `boostMaxSpeedKmh` x
  `topSpeed`, `engineForce` x `engine`, `frontMu` / `rearMu` / `frontGrip` / `rearGrip` x `grip`, and the cosmetic gearbox
  `finalDrive` / `topSpeed` (the HUD tach reads the same at the higher top speed). Nothing else changes (mass, brakes,
  steering, damage, drift numbers are the class's).
- Applied where: any `"ai"` racer of difficulty expert, offline (menu bots, `?racers=N&ai=expert`, sandbox `"ai"` driver) and
  on the server's bot seats. `RaceSession` passes `botAssist(difficulty)` to the `Car`; the bot (`BotDriver.spec`,
  `aLatBase` = `classGrip` x `gripUsage` x `assist.grip`) plans with that same spec: the speed profile
  (`SpeedProfile.classProfiles` is keyed by the spec object, so assisted and plain profiles never mix), `longitudinalModel`,
  `Combat` / `Tactics` braking numbers, `prime.ts`. Local, external and autopilot racers, protocol test clients
  (`BotAutopilot` passes `IDENTITY_ASSIST`) and the `cars:` / `balance:` / `handling:` suites never get it.
- Online: the `raceStart` racer list already names a bot's difficulty (`NetRacer.bot`, validated in `net/lobbyInfo.ts`), so
  no protocol change: the replica session builds every bot's car (and so the near-car prediction bodies) with the same
  assist. An older client ignores the difference and mispredicts expert bots a little.
- Checks: `unit: ai expert assist` (identity, scaled fields exactly, caches), `ai: no speed cap` (expert reaches 1.02-1.055 x
  the class top speed on the flat maps, the other levels <= 1.005 x), pace bands, clean laps.

## Items (`Combat`, weapons v3 phase 2)

`Combat.step` reads the roof item and decides per item; everything uses the weapons' own lock functions
(`weapons/locks.ts`), so what a bot believes it can lock is what the weapon will lock. A bot never shoots at a parked
dummy or a wreck. Every shot is a real press (`pressTicks` ticks down, then up), after the reaction time (`reactionMs`).

| Item | Bot rule |
|---|---|
| Seeker | as before (forward lock: good shot at once, else after `itemPatienceS`). With no lock ahead and a car that has stayed within `rearSeekerRangeM` behind for `reaction + patience/2`: press Primary with Look back held (`rearSeekerRangeM` 70 m, was 45; `goodDistM` [70, 150] against the 200 m lock, was [50, 110] against 150) (`Combat.lookBack` -> `InputState.lookBack`) |
| Darts | a car on the nose line: within `dartConeDeg` of the heading and `dartRangeM`; one shot per `weapons.darts.cooldown`, the next shot needs no new reaction while the car stays on the nose |
| Tail-gunner | the rear lock (220 m / 50 degrees since v27) finds a car within `tailRangeM` (80 m, was 50) behind (reaction time only) |
| Hornet | `hornetLockTargets` finds >= `hornetMinTargets` cars at once, or one car after `itemPatienceS` |
| Chain shot (v23) | `Combat.fireChain`: cars (not dummies or wrecks, in line of sight, on the bot's level) `chainMinM`..`chainMaxM` ahead whose predicted line (v27: the span is 5 m wide, so `chainSoloLatM` 1.8 (was 1.2), `chainPairLatM` 3.0 (was 2.2), `chainDodgeMul` 2.8 (was 2.2); the chain flies at its own 70 m/s along the nose, so the car's lateral speed over the flight time counts, and a car that outruns the chain is skipped) is inside `chainPairLatM`. **Two cars side by side** (within `chainPairAlongM` along the road, the pair centred on the nose within `chainSoloLatM` + 0.8 m) are the payoff: shot at the reaction time. A lone car only within `chainSoloLatM` of the nose line and after `chainSoloWaitS` more. One shot per `weapons.chainshot.cooldown`. A chain in flight that would catch the bot (`chainThreatened`, listed in the world's missile arrays with the target = the threatened car and `mWeave` = `chainDodgeMul`) is dodged like a missile (hard / expert only, the weave `dodgeWeaveM` x `chainDodgeMul`); flares and smoke ignore it (it is unguided) |
| Gatling (hold Primary) | `gatlingTarget` (the turret's own pick: nearest car in the 25 degree cone ahead, with line of sight through the session's `WorldView.los`, the same physics ray the weapon uses) inside `gatlingRangeM` (lerp by `aggression`: easy 55 m, expert 81 m, once firing the gun's 90 m). The target must stay in the cone for max(reaction, `gatlingStartDelayS`: easy 0.41 s, expert 0.19 s); the bot then holds Primary and keeps holding `gatlingKeepS` after the target left (easy 0.4 s, expert 0.92 s, so easy bots stop early). It lets go at `gatlingHeatStop` heat (or the lock) and starts again once heat <= 0.7. Never at dummies or wrecks. It never uses Look back. `counts.gunTicks` = ticks held |
| Flares (rear, Secondary) | a homing projectile aimed at the bot (`WorldView.mTarget`, Seekers, Tail-gunner missiles and Hornets alike) is approaching and closer than `flareRangeM` (lerp by `aggression`: easy 30 m, expert 56 m) for the reaction time; one press per `flareCooldownS` |

Bumper shields (Ram plate front, Rear guard rear; phase 4) are passive: no button, no decision. The only AI effect is the
pickup rule: a box is still wanted with a full loadout (it swaps one item, `TUNING.weapons.replaceWeight`), but the lateral
detour it is worth is scaled by `fullLoadoutBoxValue` (default 0: a bot with a full loadout takes no detour, though it swaps when its line crosses a box; 0.1 to 0.35 made some pack-race jam or contact check fail, a different map and seed each time) up to 1 as the empty share of the three mounts grows (`emptySlotShare`;
a worn shield or a top-up counts as half empty). Ramps for an air box stay conditional on a mount that can be filled
(`canFillAny`: an empty mount, a top-up or a worn shield). Bots ram by
accident only (the plate absorbs and moves crash damage by itself), except the plate push of hard and expert bots (see "Racecraft" below).

Easy bots are late by construction (small range, 380 ms reaction): they usually press after the missile has passed the point
where a flare still helps. Knobs: `TUNING.ai.combat` (`dartRangeM`, `dartConeDeg`, `tailRangeM`, `rearSeekerRangeM`,
`hornetMinTargets`, `flareRangeM`, `flareCooldownS`, `gatlingStartDelayS`, `gatlingKeepS`, `gatlingRangeM`, `gatlingHeatStop`) and the difficulty rows (`reactionMs`, `aggression`, `itemPatienceS`).
`Combat.counts.byItem` (presses per item), `counts.backward` and `counts.flares` are what the `ai:` scenarios read.

## Grapple (`Combat.grappleItem`, `ai/GrappleCorners.ts`, v23)

The bot reads the same probe as the item and the HUD (`weapons/grappleMath.ts`), so it never throws a mode it did not intend.

- **Harpoon.** A racer (never a dummy or a wreck) 20-55 m ahead while the racing line over the next 70 m is straight-ish
  (`grappleStraightKappa`): the condition must hold for the bot's reaction delay, then it presses Front and holds it while the line reels.
  It lets go when the cable is shorter than `grappleReleaseM`, or a corner (`grappleCornerKappa`) is within `grappleReleaseLookM`.
  Never from `grappleJumpPadM` before a mandatory jump's run-up to the end of its landing zone, and a harpoon still on at the run-up is let go:
  reeled onto a slower car, both reach the kicker too slow to clear the gap.
- **Anchor.** `grappleCorners(track)` is a per-track list of corners with a turn of at least `grappleAnchorMinTurnDeg` and a solid post
  near the inside of the apex (computed once, `ai/prime.ts` primes it). At a listed corner's entry (`grappleAnchorLeadM` ahead, above
  `grappleAnchorMinSpeedMs`, and only when the probe says "anchor") a seeded draw per corner and lap decides: the use chance is
  `(aggression - grappleAnchorUseLo) / grappleAnchorUseSpan`, so easy rarely, expert nearly always. It holds Front through the corner and
  lets go at the corner's exit.
- **Being harpooned.** A bot with someone else's harpoon on it waits a skill-dependent delay (`grappleFreeDelayS`, expert 0.25 s, easy 1.7 s),
  then steers hard with the drift button for `grappleFreeS` (`Combat.breakFreeSteer`, applied by `BotDriver` over the controller's output): the
  slip rule cuts the line.
- Holds fire at wrecks; a dummy is a legal target for the probe but the bot does not harpoon one (the other weapons' convention).
- Checks: `grapple:` (a bot harpoons, an expert bot anchors at a listed Pinewood corner, a harpooned bot breaks free).

## Skyhammer (`Combat.fireSkyhammer`, `ai/coverMap.ts`, v26, docs/PLAN-v26-skyhammer.md)

The leader-stopper (roof item; it locks the best-placed racer still racing and falls on it 3.5-6 s after the press unless something solid is
overhead). The bot picks the target from its view of the race positions (`WorldView.racerLive` = still racing, as `racerActive`). In an
arena there is no race position: `TrafficFrame.racePos` and `RaceSession.racePosition` are the place by score there, shared by level racers
(`arena/standings.ts` `arenaPlace`), and of the racers who share the best one the nearest is the target. Checks: `arena: Skyhammer`.

- **Fire.** No target (a solo race, everyone else finished or wrecked) or the bot itself under a roof: no press, no waiting (the game would
  refuse it; `lockTicks` stays 0). Otherwise easy and medium press after the usual item patience plus reaction time.
- **Hold for cover (hard and expert: skill `push >= skyHoldMinPush`).** Bots know the track. `coverMap(track)` (`ai/coverMap.ts`, primed at load by
  `ai/prime.ts`, cached per track) lists the arc ranges of the centreline that lie under a roof, **derived from the track data, not from
  physics rays**: inside a road tunnel (`track.inTunnel > 0.05`, the portal ramp too) or under another stretch of the same road
  that passes over it 2.7-40 m higher within its half width (a bridge deck, Skyline's expressway over its feeder street; the waypoints are
  bucketed in a 24 m grid). It needs no physics world, so it can be primed with the other caches (~1 ms per map). Ranges are padded by
  `skyCoverPadM` and joined within `skyCoverJoinM`. `scripts/probes/skyCover.ts` compares it with the real `coveredAt` rays along every menu
  map's centreline: no missed arc but one 2 m sample at a portal; Pinewood's bridge, Skyline's crossing and Frostline's tunnel are the only
  ranges. The bot holds while the target's arc now, or its arc at impact (its arc + along-road speed x the flight time of the shot,
  `skyFlightTime` = `planFlight`'s total, widened by `skyImpactSlackM`), is in a covered range. At most `holdCapS` of holding the item; then
  it fires anyway. It does not hold for a target it cannot see to be covered (a roof outside the ranges costs the shot, as in the game).
- **Defend (the bot is the target).** The session lists live Skyhammers in `WorldView.sky*` (the climb / cruise / dive phase and who it is aimed
  at; the homing-missile list is untouched, so nothing weaves). After the reaction time plus `skyDefendLateS` (easy 0.6 s late, expert none) a
  bot with Flares presses Secondary, else a bot with Smoke taps a burst (same triggers as against a Seeker, `Combat.skyAnswer`). The cruise
  lasts at least 2 s, so every difficulty has time. Nobody brakes or detours for cover (it would cost more than the hit).
- **Bystanders (expert only).** A Skyhammer in its dive adds its aim point as a soft, moving hazard (`HZ_SKY`, footprint `skyBystanderRadiusM`,
  owned by the car it falls on) to the world's hazard list; expert bots steer round it like a slick (`Tactics.addHazards`), the car it falls on
  and everyone below expert ignore it. It lasts about a second.
- Checks: `unit: ai skyhammer ...` (range merge / lookup, hold decision, flight time = the missile's plan, cover map of a synthetic track, world
  view) and `ai: skyhammer` (a pack: the bot at the back fires and the leader is hit; Frostline: easy fires at once, hard and expert hold while
  the leader is in the tunnel and fire after it is out; every difficulty answers with Flares or Smoke and the shot misses, the no-item control
  is hit; a solo bot never presses).

## Repair kits (`Combat.repairNeed`, weapons v7 step 6)

A repair kit (`MapDefinition.repairKits`) fully repairs the car that takes it. `repairNeed(car)` is 0 while HP is at least
`kitHpFrac` (50%) of the class maximum and no part is damaged `kitPartBad` (60) percent; below that it is the larger of the
HP lost and the worst part (at least 0.2). The kit joins the box and pad candidates of `Combat.offsets`: an active kit
(`WorldView.repairActive`) within `boxRangeM` ahead, in no tight bend, becomes a wanted offset when its distance from the
line is within `lerp(kitDetourM, aggression) * need`; the race leader (`racePos` 1) only when that is within
`kitLeaderDetourM`. A bot with a little damage does not move for it (it still repairs if its line crosses the kit). The item
box pull is separate (a full loadout wants no box, so only the kit pulls then). Check: `ai: a hurt bot detours to a repair kit`.

## Deployables (`Combat`, `HazardAwareness`, `Tactics`; weapons v3 phase 5)

Rear items on Secondary fire: oil, spikes, barrier, mine (they share the rear slot with Flares and the Rear guard).

**Dropping** (`Combat.deployItem`, reaction time first): a racer (not a dummy or a wreck) is behind the bot within
`deployRangeM` (lerp by `aggression`: easy 21 m, expert 29 m; at least `deployMinM`) with a lateral offset from it of at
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
a hazard at once: it must have been inside the see range (`TUNING.ai.hazards.seeRangeM`, lerp by aggression: easy 62 m,
expert 121 m) for the reaction time plus an extra delay (`extraDelayS`: easy 0.38 s, expert 0.05 s), and some are missed outright
until `closeNoticeM` (8 m: too late to steer round) with a chance `missChance` (easy 26%, expert 3.5%) decided by a seeded
hash of bot index and hazard id (no RNG, same outcome every run). A bot knows its own drops. Known hazards enter the
Tactics scratch as stopped virtual cars (id `count + k`, the footprint of the hazard as half extents along x across: oil radius 3.5 m, mine
2.5 m, spikes 0.3 x 2.5 m, barrier 0.4 x 1.25 m by its yaw to the road), so the existing path check (`evalSep`) and avoid
search steer round them with no new logic. Oil, spikes and mines are "soft": never a follow lead, never an emergency, never a
stopped car for the pull-out logic (the bot steers round and otherwise drives on, even through one if the road has no
room). A bot standing inside a soft hazard (a slick dropped under it) is not in an emergency: `Tactics` tracks the hard
separation (`hardSep`) apart, so only a hard obstacle (a car, a barrier) brakes it to a stop. `pullCap` is reset whenever
the lead is gone, so a barrier that despawns leaves no stale crawl speed. A barrier is hard, like a parked car (follow cap, overtake round it on either side: both sides are tried, and the
pass is given up when a later-noticed neighbour blocks the chosen side). A bot that hits a barrier it missed recovers by
the existing `Recovery` (unstuck / rejoin). Known limit: three barriers side by side across half the road with the middle
one missed make a hard bot stop, creep and recover for about 80 s (the lap is still finished); a realistic single or
double drop costs nothing. Also: in a narrow city street (Skyline Loop) a single barrier can collect a pile of 3-4 bots that
back out one by one (`unstuck`) in 6-9 s (the pack race's jam limit is 10 s since v0.36, was 8 s); which grid seed shows it moves with the item
sequence (weapons v7: the Skyline and Canal repair kit spots were nudged so the checked seeds stay under the limit).

Boost (rear item, hold Secondary): `Combat.boostItem` burns while the bot's own speed profile shows no big drop (the pad rule,
`padBrakeDropMs` over `padBrakeLookM`) within `TUNING.ai.combat.boostClearM` ahead (120 m at skill push 0, 60 m at push 1: an expert burns on a corner exit onto a short straight; v25 WP3) and the car is below `boostCapFrac`
(0.97) of its boost cap; it lets go before a braking zone (the fuel is kept). A bot with push >= 0.4 that is passing a car (Tactics overtake) burns on `boostPassClearM` (35 m) of clear road (`Combat.passing`, counts `boostPass`). For `boostRushS` (3 s) after a respawn or recovery
(`forget()`) it burns whatever the road ahead. No RNG. Check: `ai: bots burn the Boost on the straights`.

Checks: `ai: bots drop the rear deployables` (8 hard bots refilled with each: drops > 0), `bots steer round a known slick`
(expert and hard: wheels never in the oil, centre at least 3.5 m from the slick, no spin; easy is reported: it drives
through), `a bot gets past barriers and finishes the lap` (a row of three on the racing line, hard and easy finish).

## Ramps (`Ramps`, WP3)

Jump ramps (`TrackLayout.ramps`, maths in `track/rampFlight.ts`) are a feature of the track, planned once per layout in
`ai/Ramps.ts` (`rampPlan`). All numbers: `TUNING.ai.ramps`.

- **Which side:** per ramp, the room the line has left and right of its footprint (road half-width less the line margin,
  less `clearanceM` = 2.2 m from the side edge to a car centre). The side with more room is where the line passes
  (`side` +1 / -1); with no room on either side the line goes over it (`side` 0, the city maps' full-width ramps).
- **Racing line:** a passed ramp is a wall like a parked dummy: the bound `edge + clearanceM` holds in full from
  `alongMarginM` before the run-up to `alongMarginM` past the end (a table's whole length), then opens at `openRate`
  (a smooth lane change, not a step). A ramp on the line pins the line to its centre line from the run-up to the end of
  the landing zone (at 1.3x design speed): straight in the air.
- **Speed profile:** only a ramp on the line changes it (`rampZones`): from `approachM` before the run-up to the end of
  the landing zone the profile is one constant speed (no braking into the lip, none in the air), what the free profile
  reaches there but within `lineMinSpeed`..`lineMaxSpeed` x `TUNING.ramps.designSpeed`, and the landing zone counts as
  straight. A passed ramp leaves the profile alone.
- **Traffic lanes (`Tactics`):** every lane offset (overtake, defend, avoid candidates, the item offset) is kept inside the
  ramp band of the next max(30 m, 2.5 s) of road (`rampPlan.lo/hi`, the same bound as the line's), so no lane crosses a
  footprint; the line itself is always inside. An offset already inside a footprint (a given-up take, a late move) leaves
  at the avoid rate. `HumanModel` clamps its line errors to the same band and calms the steering noise beside a ramp.
- **Air boxes (`Combat`):** an air box (the last `pickupSpots`, one per ramp with `airBox`) is never a ground detour. At
  `decideM` (plus the run the lateral move needs at line speed) before the lip the bot decides once per approach:
  only when it wants an item (any mount empty, as for ground boxes), the box is up and its own line speed at the lip is at
  least `minProfile` x design; then with a seeded chance (`takeChance` by aggression, x `takeOtherMounts` when the roof
  is full; a hash of bot seed, racer, ramp and approach, never the bot's RNG). Taking it: the bot follows the road at
  an absolute lateral (`DriveMods.centreActive`/`centreLat`: the controller's pursuit, damping and feed-forward
  referenced to the centreline, since the racing line swings across the road there) that moves to the ramp's centre
  line at `lateralRateMps`; the speed is capped to `takeSpeed` x design from `approachM` before the run-up (braking
  planned with `brakeShare`); no overtake or defence starts. By `commitM` before the lip the car must be within
  `alignTolM` of the centre line, else the jump is given up (also when the box goes, the item is no longer wanted, or
  the move cannot finish in time); then the ramp is a wall again. The take ends past the landing zone.
- **Drawbridge leaves (`RampSpec.gap`, Canal Quarter):** the passed solid runs from the run-up start on to the far end of
  the deck gap (`to` = lip + gap) and out to the road edge on the gap's side (`left`/`right`, also `rampObstacles`), so
  the line and every lane keep `clearanceM` off the leaf's inner edge until the far bank (no swing back into the gap
  after the lip); the gap's side never counts as room, so the line passes on the deck half. A take of a leaf's air box is
  given up (`rampAborts`, the leaf is a wall again) while still `GAP_ABORT_M` (30 m) before the run-up when full
  throttle from the current speed (the longitudinal model, drive scaled by damage) cannot reach `GAP_MIN_LIP` (0.85) x
  design at the lip; after that the car is committed (too slow = the canal; Recovery's water exit).
- **Controller in the air:** with no wheel grounded the steer and throttle of the last grounded tick are held and the
  brake is off (the car only yaws in the air, `TUNING.car.air`; a constant input is no steer-rate spike).
- **Recovery:** passed ramps are solid boxes in the hazard grid, so a rejoin never steers into a ramp side or the
  kicker's lip face; a missed landing is the usual off-road rejoin or water exit.
- **City maps (WP5/WP6):** a full-width ramp or a drawbridge jump over a canal is `side` 0: the line goes straight over
  its centre line and the profile holds one speed of at least 0.8x design over run-up, flight and landing; nothing
  else changes (the unit suite proves it on a full-width kicker placed on each map). A table at the end of an elevated
  expressway is the same if it fills the road; if it leaves a lane, the line passes it like the Pinewood table. Check
  that the landing zone of a ramp on the line is straight and that the drop is within the landing grace, and that the
  run-up is not right after a corner whose exit speed is below `lineMinSpeed` (the profile then jumps up at the zone).

Checks: `unit: ai racing line` (per ramp: the line's clearance from the side edge over the ramp, the ramp is solid in
the hazard grid, the air box over its centre line, no braking zone ending at a lip for any class; a full-width ramp on
each map: line on its centre line, one zone speed within the band), `unit: ai bots` (ramp draws: share vs chance,
deterministic), `ai: bots that want an item take the air box ramp` (Pinewood kicker and Canyon kicker: a lone bot with
an empty loadout 650 m before the lip, the decision forced: expert/hard/medium and every class line up, jump at about
the design speed, collect the box, no damage, no recovery; easy is reported; without the decision the bot passes on
the ground and leaves the box). The `ramps:` suite (`debug/rampScenarios.ts`) covers the flights themselves.

## Ice and tunnels (Frostline Pass, docs/PLAN-v8-snow.md WP7)

- **Speed profile.** `RacingLine.ice` marks the waypoints on the ploughed ice lane (`TrackLayout.surfaceAt`), `hasIce` short-circuits
  dry maps (their profiles are bit-identical). On those waypoints `SpeedProfile` uses the class's own ice numbers from the
  resolved spec (`spec.ice`, so `TUNING.car.ice` / `TUNING.carClasses.<id>.ice` stay the one place to tune): the cornering budget
  x `gripFactor`, drive and brake force x `tractionFactor`, rolling x `rollingFactor` (`longitudinalModel(spec, true)`). The backward
  pass therefore brakes earlier for the ice S. `Controller` uses the ice brake model while the car's waypoint is ice.
- **Hands.** `TUNING.ai.ice`: the steering rate limit x `steerRateScale`, the exit throttle cap tightened (`exitThrottleScale`), and
  corners whose braking zone, turn-in or exit touch the lane roll bigger braking-point errors and more mistakes (`brakeJitterScale`,
  `mistakeRateScale`; same number of RNG draws), so a bot sometimes runs wide onto the snow and recovers.
- **Recovery.** Wheels on the lane are road (`Car.wheelsOffRoad` does not count them): no rejoin trigger. Snow off the lane is off-road
  as usual (the lake sheet is deep snow, slower).
- **Tunnel.** The tube walls end 2.5 m outside the road edge, and the traffic tactics, human-model errors and mistakes keep the car
  centre inside the road edge, so nothing pushes a bot into the wall; `ai: clean laps` checks the car never goes further than
  `TUNNEL_EDGE_M` beyond the edge inside the tunnel, and the pack race counts jams there like anywhere else.
- **Limit autopilot** (`race/Autopilot.ts`, the `balance:` laps) reads the same `car.spec.ice` for its corner speeds and brake
  decel on the lane (only on maps with ice).

## Powerslides (v25 WP2, `ai/DriftPlan.ts`, `ai/DriftControl.ts`, `ai/driftParams.ts`, `ai/driftTable.ts`)

Hard and expert bots hold the drift button in some corners (skill `driftUse`: easy and medium 0, hard 1, expert 2). A
powerslide keeps the momentum while the nose rotates, and the exit rotation turns the velocity faster than grip can:
a higher entry speed plus a shorter corner. How much it pays differs a lot per corner (approach speed, entry point, flick
or not, slide throttle, release point), so the numbers are not global: they are found offline per (map, class, zone) and
baked as data.

Pipeline: `driftPlan(track)` (pure, cached per track, primed in `prime.ts`) lists the **candidate zones** generously: any
corner with at least 25 degrees of net turning (hairpins included), a line radius below 400 m, a grip corner speed below
260 km/h, a half width of at least 4 m, none of it on a bridge (plus a 60 m lead-in), in a tunnel, on ice or near a ramp.
A candidate is **used** only when `DRIFT_TABLE[mapId][class]` has an entry (keyed by the corner's start waypoint) with
numbers for the bot's tier (`e` expert, `h` hard); no entry means grip driving exactly as without a zone, and the speed
profile there is the drift-off one bit for bit (`unit: ai drift plan`). The per-zone numbers (`DriftParams`): `gain`
(the zone's cornering-budget multiplier in the speed profile = the entry speed, `SpeedProfile` `DriftBudget`; zone sets with
equal gains share the profile caches), the press point `leadM + leadS x speed` before the corner start, the flick (none /
brake tap / throttle lift, and its length), the hold steer (and a late steer once less than `lateDeg` of turn is left), the
slide throttle (or the pedal loop's), the release rule (`releaseK` x slip angle + `releaseBiasDeg`), the exit steer and the
turn left that allows a second press. `driftControl` stays closed loop: it releases on the car's own state (the turn still
needed vs the slip angle), the edge guard brakes when the car would reach the outside road edge within `guardS`, nothing
slides in traffic (`mods.driftBlock`), with a recovery aim, a ramp take or ice, and the slip counter-steer and adaptive grip
drop are off while a slide runs. `BotDriver.driftOff` is the test switch, `BotDriver.setDriftZones(zoneSet)` replaces the
table (the tuner and tests).

### The tuner (`scripts/tune-drift.mjs`, `src/debug/driftTuner.ts`)

    node scripts/tune-drift.mjs                       # every menu map x class (about 17 min on 8 performance cores)
    node scripts/tune-drift.mjs <map> [class]         # restartable per map / class
    node scripts/tune-drift.mjs --bake                # rewrite src/ai/driftTable.ts from the saved outcomes
    options: -j N, --force (ignore saved outcomes), --random N (24), --rounds N (3)

Phase 1, one work item per (map, class, candidate zone) in worker processes (`scripts/workerPool.mjs`): a lone expert bot
(combat off) is teleported on its line 330 m before the corner at its profile speed; the clock runs from 260 m before the
corner start to 150 m after its end (identical for the grip baseline and every candidate, so a better exit speed is credited
and a wide or slow exit is punished). A run is **valid** when the car centre stays inside the road edge (`tune.edgeMarginM`, or
no closer than the grip baseline got + `edgeSlackM`), no wheel is off the road beyond the baseline, no HP is lost, the slip
stays under the class cap, the recovery is never entered and the car is not wrecked. The search is seeded and deterministic:
random + three default starts, then coordinate descent (3 rounds) from the best three (an invalid start is descended too,
its severity leads it back to the road); the objective is 0.6 x the worst + 0.4 x the mean gain over four runs (bot seeds
0..3, start speeds +-3%). The winner is checked on nine runs (those four plus seeds 4-6 and 4 at +-3%), all valid and
sliding, mean gain >= `tune.minGainS` (0.08 s) and worst >= `tune.minWorstS` (0.04 s), else its hardened variants (a
lower gain, a softer steer) are tried; then the same set (or milder gains) is validated on the hard skill. Phase 2, per
(map, class, tier): the kept zones were tuned one at a time, but on a lap they follow each other (a zig-zag: the exit of one is
the entry of the next), so the set is pruned on full laps (3 seeds, a zone is dropped when the lap is faster without it or
invalid with it) and the gains re-fitted; the lap must stay clean (no HP lost, no recovery, wheels off the road no more than
the grip lap's + 3 ticks). Outcomes are saved in `node_modules/.cache/tune-drift/`, the table is rewritten from all of
them. **Rerun it after** changing a map's road or items on it, `TUNING.car` / `carClasses` drift or grip numbers, the speed
profile or the drift law (`DriftControl`), or the bot skill rows; `unit: ai drift plan` fails on a stale table (an entry that
is not a candidate zone any more, or whose turning changed), but a table that is only out of date numerically shows up as
`ai: bots powerslide` failures or lost time. Probes: `scripts/probes/tuneOne.ts` (one item), `tuneSeg.ts` (one segment run),
`tuneReport.mjs` (summary of the saved outcomes), `driftCorners.ts` (every corner and why it is or is not a candidate).

Measured (3-lap means over seeds 0-2, combat off, from the phase-2 lap runs; expert WITH the expert assist, drift on vs the
drift-off lap of the same assisted car). Expert, per map (canal / skyline / stockholm / pinewood / frostline / canyon):
canal -1.7% (Striker -0.6, Bulwark -1.7, Lance -1.7, Wasp -2.2) / skyline -2.2% (Striker -2.2, Bulwark -1.4, Lance -2.2,
Wasp -2.6) / stockholm Bulwark -2.1%, the other classes 0 / pinewood Bulwark -1.0%, Lance -1.0%, Striker and Wasp 0 /
frostline 0 / canyon 0. Hard: canal -1.0..-1.3%, skyline -1.2..-2.1%, pinewood Bulwark -1.1%, stockholm 0, the rest 0.
Zones used after the lap validation: 57 of 108 tuned zones kept in phase 1; 1-2 per class on Canal, 4-5 on Skyline,
6 (Bulwark only) on Stockholm. Dropped by the lap validation (waypoints): Canal Striker 201, Frostline Bulwark 301, Wasp 301
and 346, Pinewood Wasp 124, Skyline Bulwark 139 / 196 (expert) and 523 (hard), Skyline Lance 168, Stockholm Bulwark 271,
all of Stockholm Lance / Striker / Wasp (expert and hard). The tuner always drives the bot's own car (`bot.spec`, `bot.aLatBase`),
so the expert tier is tuned on the assisted car; every saved outcome records the assist numbers (`assist`) and `--force`
is needed after changing them; the baked table carries `DRIFT_TABLE_ASSIST`, which `unit: ai drift plan` compares with the
live assist. The phase-2 validation also runs the sim's "ai: clean laps" conditions (seeds 0-2, combat off) beside the nine
seeds (half with combat on). The headroom is small: the grip racing line is already close to the limit, a
slide wins 0.1-0.65 s per 90 degree corner (the tight Canal corner is the best), and fast sweepers (Canyon, Frostline,
most of Pinewood) gain nothing. Rejected corners: "no valid parameter set" (edge / slip / HP, e.g. the Frostline hairpins),
"no gain over the grip line", "not robust" (a seed leaves the road). Stockholm drops to ~0 mostly because the validation
runs half the seeds with combat on, where entry speeds without a slide (blocked by traffic or an item detour) crash; while a
slide is blocked the bot now uses the grip profile (`Controller` `profileGrip`). Rerun the tuner after improving that.
The phase-2 lap validation uses 6-lap runs on 9 seeds. A full tune takes about 17-21 min on 8 cores.

Checks: `ai: bots powerslide` (every (map, class) of the table), `unit: ai drift plan`.

## Launch at GO (v25 WP-L)

Every bot of every difficulty is at full throttle on the first racing tick. `BotRaceView.countdown` is true before
GO: the bot's output is throttle 1 and nothing else, and the human model's pedal filters are held saturated
(`HumanModel.holdLaunch`: lag and rate limit at 1, no rng draw), so no lag or rate limit has to be climbed after GO.
For `TUNING.ai.launch.launchS` (1 s) after GO (`DriveMods.launch` / `goT`): no throttle noise, no lift mistake, no
exit-throttle cap in `Controller.drive`. `Tactics` handles the delayed view of the grid, which shows launching cars as
parked: for the view delay plus `viewS` it applies no follow cap beyond `minGapM`, no stopped-car "too close" hold, no
overtake start; for the whole window the follow / stop gap is `gapM` (rows are 3.5 m apart bumper to bumper), there
is no emergency brake, and a car that already moves in the view is taken as still accelerating (`accelMs2`). A car that
really stays parked is handled by the usual stopped-car logic once the assumption ends (`ai: idle car on the grid`
is the guard, limits unchanged).

After the window, for `settleS` (4 s) the wanted follow gap blends from `gapM` to the normal gap and the follow cap never
drops below the leader's own speed unless the gap is under `gapM`: a follower holds station behind an accelerating
leader and lets the gap open by itself instead of braking to open it. A leader that stands or brakes still gets the stop
term. (Before this, the followers braked right after the window to open the 5 m gap: easy bots took up to 4 s to
reach 30 km/h. What still slows the slowest bots: the follow cap behind the car ahead, and the overtake pull-out
that starts once the view shows the grid moving.)

Measured (`node scripts/run-ts.mjs scripts/probes/aiLaunch.ts`, 8 bots of one difficulty, classes cycling, 8 grid seeds,
oval and Pinewood; `ai: launch`): every bot has throttle 1 on the first tick (0.017 s), a clear slot is at most 0.033 s
behind a scripted full-throttle car, and over all bots the mean time to 30 km/h is 0.90-0.98 s (scripted mean 0.80 s)
and the worst 1.22-1.50 s (slowest scripted class 0.92 s). Before WP-L the numbers were mean 1.5-2.0 s, worst up to 4.5 s.

## Racecraft (v25 WP3: `push`, `Tactics`, `Combat`, `Recovery`)

One skill number, `BotSkill.push` (`TUNING.ai.difficulty` rows: easy 0, medium 0, hard 0.5, expert 1; not jittered), scales every
racecraft number: `TUNING.ai.tactics.push.<key> = [value at push 0, value at push 1]`, linearly interpolated (`Tactics.cacheSkill`).
Push 0 is exactly the pre-WP3 number, so easy and medium are bit-identical (a pack of easy and medium bots gave identical finish
times before and after). No new RNG draws.

- **Overtaking:** a pass starts on a smaller pace advantage (`fasterMarginMs` 1 -> 0.3, `closingMs` 1 -> 0.4) and from further back
  (`startBaseM` 25 -> 36 m); the lane change is faster (`rate` 1.5 -> 1.8 m/s); the follow gap is 0.72 x the time gap and the corner
  widening 1.6 -> 1.3 (less lifting); the path check allows 0.1 m instead of 0.35 m between cars (`keepSep`) and a predicted overlap of
  0.3 m is no emergency (`touchTolM`: no brake for a touch). A bot that has trailed the same car for `followPatienceS / push` s (push >=
  0.4) tries the pass without a pace advantage. `swingComp`: the lane-change rate is applied over the road, not over the racing
  line (a line that swings sideways at 3-4 m/s in a sweeper carried a bot along with it, so it never got clear).
- **Late-braking pass:** a bot passing on the inside of a corner within `lateBrakeRangeM` (160 m), nose level with the passed car (or
  within `lateAheadM` of its tail), adds `lateBrakeM` (0 -> 3 m) to `shiftM` until the corner is entered (`Tactics.lateBrakePass`,
  latched, `counts.lateBrakes`). The profile's corner speed is never raised, only the braking point moves; the profile's backward pass
  assumes full braking, so more than a few metres is a crash (measured), hence 3 m.
- **Defending:** unchanged logic (one move per approach for aggression >= 0.7); the reach `defendBehindM` is 25 -> 38 m and the move
  faster (`rate`). No weaving was added.
- **Ram:** a bot with a live Ram plate, push >= `ram.minPush`, health >= 40%, closing by >= 3 m/s on a moving (>= 8 m/s) real car
  straight ahead in its lane on a straight (no corner within 150 m) does not lift for it (follow limit and emergency brake off,
  `Tactics.ramPush`, `counts.rams`). Never at a parked car, wreck or hazard. A Bulwark nudge / "close the door" was not built.
- **Boost:** see Combat (Boost above).
- **Wedge (Recovery):** a crawl watchdog treats a bot that wants to move and stays within `recovery.crawlM` (5 m) at <= `crawlMaxKmh`
  (20) for `crawlSeconds` (3 s) as stuck, however the queue behind shoves it (micro-creeps reset the idle and stuck counters). It
  cleared the no-items pack knot on Pinewood (a Wasp wedged beside a parked dummy cycling through unstuck); `PILE_MAX_CONTROL` is back
  at 2. A side flip after backing out was tried and dropped (it broke "idle car on the grid").
- **Checks:** `ai: racecraft ...` (an expert passes a 160 km/h autopilot lead on 5 of 6 maps and earlier than a medium; passes cost
  the passer <= 5 HP), `unit: ai racecraft knobs (push)`, `unit: ai recovery state machine` (crawl). Probes: `scripts/probes/aiPass.ts`,
  `aiPackStats.ts`, `aiKnot.ts`.

## Checks

| Suite (`npm run sim -- <filter>`) | Guards |
|---|---|
| `unit:` ai / line / recovery / bots | line geometry, profile, perception delay, tactics, state machine, field building, lock test |
| `ai: pace`, `pace by difficulty`, `difficulty order and bands` | lap times vs the autopilot limit lap per class/map; difficulty ordering |
| `ai: clean laps` | no hits, wrecks, recovery or off-road beyond small limits (combat off: pure driving) |
| `ai: human-likeness` | steer rate <= skill limit, steer sign flips on straights < 2/s, partial throttle, laps vary: the largest lap-2/lap-3 spread over the 3 seeds >= 0.01% per difficulty and map (expert canyon, the tightest, 0.049%), expert spread <= 2% (combat ON) |
| `ai: determinism`, `no speed cap`, `reaction to a car dropped ahead` | repeatability; no cheating; reaction time and a safe stop |
| `ai: recovery scenarios`, `damaged cars` | each recovery state gets back racing; damaged laps stay near the undamaged one |
| `ai: idle car on the grid` | one parked external car + 3 hard bots, 24 grid seeds on the oval (every one that used to jam) + 8 on Pinewood, started with the countdown like the server: every bot > 40 km/h at 8 s, no contact, no wreck |
| `ai: combat`, `lone bot takes boxes and pads` | fires only with a lock (never at dummies or wrecks), boxes and pads taken |
| `ai: pack race ...` (5 variants) | 8 bots: finish, contacts, overtakes, other grid seeds, determinism. Jam metric (`debug/jamTracker.ts`): at least 3 racers under 20 km/h for 10 s or longer (was 8 s until v0.36: knots of 6-9 s on a few seeds, and the long races differ between x64 and arm64; the 3 s after a weapon hit do not count) fails; a stretch of 4 s or more prints a trace under the pack line (race time, slow cars with position and bot state, barriers and dummies near them); max and mean slow cars and the longest jam are reported per seed. The no-items control keeps the old instant pile-up count; the barrier-wall control proves the metric catches a stuck pack (37.1 s jam) |
| `ai: bots drop the rear deployables`, `steer round a known slick`, `gets past barriers` | see "Deployables" |
| `ai: bots that want an item take the air box ramp` | see "Ramps" |
| `ai: weapons v3 items`, `flares against an incoming Seeker` | 8 hard bots refilled with each roof item use it within 60 s (Seeker, Darts, Tail-gunner, Hornet, Gatling: presses, hold ticks and hits all > 0); a bot with Flares presses Secondary against a Seeker fired from 90 m behind (hard and expert, and the Seeker misses; easy and medium reported) |
| `ai: skyhammer` | see "Skyhammer" |
| `perf: bot cost` (4 cases) | mean ms per bot per tick (fails above 1 ms): plain ~0.02, gatling on every bot ~0.03, every item kind active (gatlings, 10 hazards, 3 barriers) ~0.03 with the whole sim tick ~0.5 ms, on Pinewood and on Skyline Loop (city buildings, parapets: 0.033 ms, tick 0.50 ms) |

The pace, band, damage and clean-lap runs set `BotDriver.combatOff` so a box detour or a boost does not blur the lap
time; human-likeness and all pack races run with combat on. Online: `netsim` covers `setBots`, server bots and `botMsPerTick`
(`server-bots` on the oval, `city-race` on Skyline Loop).

**City maps (WP5/WP6/WP7).** Every `ai:` suite runs on Canal Quarter and Skyline Loop too (`MAPS` in
`debug/aiScenarios.ts`): pace refs per class, clean laps (hard/expert and medium/easy: 0 hits, 0 hard recoveries, 0%
off-road on both), human-likeness and pack races on three grid seeds. City-specific behaviour: buildings, blockades and
fountains are boxes in the `Hazards` grid (recovery never steers into a facade); squared corners are ordinary
`cornersOf` corners (R18-R30); kerbs are 12 cm city curbs (the line keeps its margin, sidewalks count as off-road);
bridge parapets get the wall margin above (human model and tactics). Lessons: keep barrier ends, parapet ends and sim
dummies away from corner exits and narrow alleys; parapet starts at street level need a flare beyond the boundary
distance with the deck still level (docs/PLAN-v3-maps.md WP6). Probe for damage on a map:
`node scripts/run-ts.mjs scripts/probes/aiPackDamage.ts <map> [seed] [items 1|0]` (every non-weapon HP loss and wreck with
lap distance, lateral offset, nearest car and speed).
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

## v32: blocked roads (`docs/PLAN-v32-bot-brains.md`)

What a bot does when something is in its way and will not move. Measured numbers are in the plan's Results section.

- **Obstructions** (`ai/Obstructions.ts`): once per tactics decision, a list of footprints in the bot's track frame: a car that
  has stood still (`TUNING.ai.corridor.parkedS` 0.7 s for a car that has not moved in this race, `stillS` 4 s for one that
  was racing: a queue or a bot backing out stands for a moment and then moves), a stopped wreck, a barrier on the road. Moving
  cars are not in it; they stay in the constant-velocity model of the tactics.
- **Corridor** (`ai/Corridor.ts`, `Tactics.planCorridor`): one forward dynamic-programming pass over stations ahead and lateral
  cells, planned as an offset from the racing line. Verdict `clear` (a full-clearance path), `squeeze` (a narrow gap at a
  crawl, with a speed cap) or `shut` (nothing fits: stop short, `Tactics.shut` / `blockDistM`). The lateral rate is bounded by
  what the car can do at its speed, so a late swerve is never planned: the plan brakes first. The human model's line error is
  cancelled only in a squeeze or below `carefulMs` (15 m/s), so fast laps past a parked car still differ. When the planned path
  would meet moving traffic, the plan is dropped for that decision and the old avoid rule takes over.
- **Planned unstuck** (`ai/Escape.ts`, `Recovery.escapeStep`): a stuck bot plans a reverse (five steering choices, stepped
  0.5 m with a three-disc car on the hazard grid) and a forward arc out, takes the shortest reverse after which an arc is clear,
  and re-plans every few ticks. It remembers where it was pressed (`escapeMemoryM`, 20 s), so a second attempt reverses further
  and goes round. Standing cars within `escapeCarsM` (15 m) that have stood `escapeStandS` (1 s) are planned round like solid
  things (`EscapePlanner.addCar`, three discs each); a MOVING car that close means a jam, and the old fixed reverse
  (`reverseSeconds`) is used so that bots do not plan reverses into each other. The room behind (`rearGap`) bounds the reverse.
  Beside a standing car the forward leg runs until the car points within `escapeFwdDoneRad` of the aim (handed back turned
  across the road, the corridor read shut and the bot stopped again: the idle-car grid start). There is no earlier stuck trigger: the stuck rule is still `stuckSeconds` (1.2 s) below `stuckKmh` on the throttle.
- **Closed lanes** (`ai/routes.ts`, `BotDriver.rerouteCheck`): a crane closure moves the bot to the other route up to
  `TUNING.ai.route.lateM` (30 m) before the fork (was 90 m). A bot stopped in a lane a container has shut, with the other lane
  open for `rerouteAheadS`, backs out along its breadcrumb trail to `rerouteBackM` past the fork mouth and takes the open lane.
- **Floods that start mid-race** (`ai/floodCap.ts`): the racing line's puddle mask and the speed profiles are built before the
  race, so a phase that floods a road (The Long Haul, Thames Reach) was invisible. The bot now reads the live surface along its
  line (`BotRaceView.surfaceKey`, `TUNING.ai.flood`) and caps its speed to the class's puddle speed before the water.
- **Slow car on a swinging line** (`Tactics`, `swingSideM` / `swingSideGainM` / `swingSideRatio` / `swingSideLeadMs`): the pass
  side is the inside of the next corner by default; when that side needs more than 6 m of offset from the line at the lead (the
  line swings across the road, Skyline 357 m) and the other needs 2 m less, the other side is tried first. Only against a
  moving car below 0.6 x the bot's speed. Check `ai: passes a slow car`.
- **Measured, no work needed:** force zones (jet blast, wake, steam) cost bots nothing (no off-road time, contacts or HP in
  the zoned runs against the control); straddle carriers on Container Port hit no bot in three pack races; in 12 pack races on
  the four maps with lethal crossings no bot was wrecked on a crossing and no queue stood on one
  (`scripts/probes/aiCrossQueue.ts`).
- **Checks:** `unit:` corridor / obstruction / escape suites, `ai: parked car in the lane`, `ai: gap beside two parked cars`,
  `ai: car across the lane`, `ai: backs out and drives round`, `ai: a crane shuts the lane late`, `ai: bots slow for a flood that
  starts mid-race`. The measurement probe is `node scripts/run-ts.mjs scripts/probes/aiBlocked.ts all --json <file>` (baseline
  `docs/bot-baseline-v32.json`; `pack --seeds 4,5,6` adds grid seeds: pack sums differ by ~10% between seed sets, compare at
  least 72 races).

## Jams (v0.42)

A pack that met a Barrier or a parked car could stand for 10 s: the bots that had stopped went on as if on a starting grid.
Measured on 144 pack races (seven maps, 8 bots): total time in jams 275 s -> 131 s, jams of 5 s or more 19 -> 8.

- **A stopped car keeps planning.** The corridor was off below `corridor.minSpeedMs` (3 m/s); it now is only for a car that has not
  raced since the start or its last respawn (`Tactics.hasRaced`), so a car that stopped mid-race sees the free road beside it.
- **No grid wait in a race.** Too close behind something that stands, a car that has raced backs off after
  `recovery.boxedInRacedSeconds` (0.3 s; a grid slot still `boxedInSeconds`, 1.6 s).
- **The head of the jam plans its way out.** A moving car within `escapeCarsM` still means the fixed reverse, except for the car with its
  nose against something that will not move (`Tactics.nosedIn`): it alone can open the road. Barriers are in the escape planner now
  (they are on no hazard grid: it planned ways out through them).
- **The fixed reverse stops turning** at `recovery.reverseSwingRad` (20 degrees); it left cars 45 degrees across the only gap.
- Tried and dropped: a least reverse of 1.5 m for the head, nudging the car behind it (no gain over the pack races).
- **Check:** `ai: a barrier drops in front of a column`.

### Debugging a sim race: the race trace

`src/debug/raceTrace.ts` says why each bot is slow: every speed limit in force (`behind`, `shut`, `squeeze`, `crawl`, `standing-start`,
`emergency`, `item`) with the car or hazard it follows, the recovery leg (planned or fixed) and what started it, offsets, pedals. It
reads the session between ticks (`BotDriver.explain`) and changes nothing; real races never build one. A pack check prints the
longest jam of 4 s or more with it. By hand:

```bash
node scripts/run-ts.mjs scripts/probes/aiRaceTrace.ts canal-quarter 4
```

`--window 46-62 --cars 1,3 --every 0.5` gives the rows of chosen cars over any stretch, `--events` adds state changes, hits, wrecks and resets,
`--summary` with a list of seeds (`1,2,3`) only the jams and the car-seconds by reason.

## Known limits

- v32, blocked roads: a car parked across the lane is still touched at 4 of 23 measured spots; a container landing 10 m ahead
  of a bot still ends in a reset; a bot alone that plans its unstuck in a pack race takes longer than the old fixed reverse and
  is not right first time more often (pack totals are unchanged over 108 races).
- A wedged car is shoved by the cars queued behind it, and a stopped car 3 m off the lane still counts as "in the lane" for
  the followers (`findLead` margin): Pinewood grid seed 4 shows a 6.5 s jam (limit 10 s) after a barrier drop. Not fixed.

- City streets (WP7): online, a hard bot sometimes followed a 60 km/h autopilot client through Skyline's boulevard and
  first corners for 30 s without passing; `city-race` parks the client instead. v32 fixed the worst spot (357 m: 12-21 s
  down to under 5 s); from 595, 833 and 2499 m (medium) the follow is still 6-8 s (the pass starts late and swaps sides).
- Skyline solo hits not fixed (WP7 probe): at the end of the elevated sweeper (lap ~2226 m) a pass on the outside plus
  the line swinging out can still carry an expert into the left parapet at ~170 km/h (one wreck in the old no-items
  control; gone from the suite seeds since the tactics clamp, cause not removed: a wider margin on fast decks would);
  and at the boulevard start (~134-150 m, right side, the 9 -> 7 m taper) cars running 0.4-2 m beyond the road edge take 2-68 HP hits, mostly on laps 2-3, from something
  that is not in `Track.obstacles` (curb, prop or blockade collider: not investigated).
- No slipstream mechanic, so following closely gives no speed gain and the overtake is a plain lane change.
- The missile dodge (a weave when a missile homes close) does nothing measurable (v32, `scripts/probes/aiDodge.ts`, `Combat.dodgeOff`
  as the control): a Seeker fired from 40-80 m hits a hard bot 32 of 48 times on Pinewood and 43 of 48 on the oval with the dodge on
  and with it off, the same shots each time; the weave adds 0-0.8 m of offset before the impact. Flares and Smoke are what stop a
  missile. Not fixed: a dodge that works would have to start earlier and use cover or a corner.
- Overtakes are chaotic: results depend on the grid seed and small controller changes (the standing start can pile up
  cars on some seeds); the suite checks statistics over several seeds, not any single pass.
- The race ends when the humans finish; bots still racing are cut off (offline with no human, when all finish).

## v28: spawn-protected cars

A car in its 2 s spawn protection (`TrafficFrame.protect`, `car.isProtected`) is never a fire target (`Combat.shootable`, the
Skyhammer press) and never a Ram plate push target (`Tactics.ramPush`); bots still drive round it like any car. Bots respawn by the
same road-anchor rule as players. `Tactics.evalSep`: a still ground hazard that already overlaps the bot is scored by its separation at
the end of the horizon (else every escape scored the same and the bot stood still in "avoid").

## v31: world hazards, jumps, branches and course phases (`docs/PLAN-v31-maps.md`)

- **Crossings** (`ai/worldHazards.ts`, `TUNING.world.ai`): a bot reads a crossing's schedule the way a driver reads the
  lights. It reacts only once the warning has started (or the window opens within `warnS + warnLookS`). It predicts its own
  arrival on the crossing and, when that overlaps the occupied window plus its margin (`marginBaseS` 0.3 s for an expert,
  growing with the reaction time), caps its speed to stop `holdM` (16 m) before the zone and waits. A seeded roll per (event,
  cycle) at `mistakeRate x misjudgeScale` makes it ignore the warning (easy ~12%, experts almost never). The cap feeds
  `Tactics.itemSpeedCap`. A resting boulder or a crane's container is a solid obstacle (`obstacleHalfPadM`).
- **Mandatory jumps:** the speed profile treats the kicker's lip as a floor (`Ramps.jumpFloor` = `vDesign x aiFloorFactor`), not a
  cap; a disabled jump (`Jumps.isEnabled`, e.g. Tower Bridge down) has no floor (v33: the profile now follows the jump's live state, see
  "v33" below). Bots drop no rear deployables on a run-up, and
  recovery never rejoins into the gap. The `ramps:` "line passes beside a ramp" check skips a mandatory jump's kicker.
- **Route branches** (`ai/routes.ts`, `TUNING.ai.route`): `decideM` (220 m) before a fork a bot picks the route with the shorter
  predicted lap plus a seeded preference (`prefJitterS`) and a repair-kit bonus when hurt (`hurtS`); it commits `commitM` before the
  fork and stays on a branch to the merge (v33: `ai/forks.ts` `onOtherRoad`, see below). A branch closed by a course phase, or a crane lane that will be shut when the bot arrives
  (`entryAheadM`, `closePadS`, `arriveSlackS`), is never chosen. Item boxes, kits, pads, hazards and cars on the other lane of a fork are ignored (the Container Port
  pack-race jam), but only between the fork's mouths and inside its lap range: see "v33".
- **Course phases:** a closed lane span narrows the racing line (`RacingLine`, `TUNING.phases.lineClearM`); bots read the same
  `CoursePhases.effects()` as the scene.
- **Checks:** `events:` (expert bots lose at most 1 wreck per 20 crossings), `jump:` and the 8-bot pack races on the new maps,
  `branches:` (route choice, merges), the grand-lap sector checks (`aiLongScenarios.ts`).

## v33: bot fixes (respawn awareness, fork roads, conditional jumps, route priming)

- **Hazard awareness after a respawn.** `HazardAwareness.first` stamps a hazard with the tactics clock (`Tactics.tick`). `Tactics.forget()`
  (a respawn, a teleport over `teleportJumpM`, leaving a wreck) starts that clock at 0 again; the old stamps then lay in the future for as
  long as the race had run and `tick - first >= delay` never held: the bot drove into a slick it had seen. `forget()` now clears the
  awareness. `Combat` and `HumanModel` hold no absolute-tick stamps (`ai: a bot that respawns behind a hazard it had seen`).
- **Which road an object or car is on** (`ai/forks.ts`, `onOtherRoad(track, s, piece, route)`). `RouteChooser.piece` is the branch a bot
  chose `decideM` before the fork, while a box, hazard or car on the shared trunk has piece 0, so comparing the pieces alone dropped
  everything on the trunk ahead of the fork (a stopped car, an oil slick, a box). Now an object counts as "on another road" only when
  its lap distance lies inside a fork's range (`from..to`, the lap wrap and consecutive forks handled per fork), outside the first and last
  `TUNING.ai.route.mouthM` (40 m: both roads overlap there and `nearest` is a toss-up), and its piece differs from the road the bot drives
  there (its branch when it chose that one, else the main road). `Tactics.addHazards`, the corridor / car loop of `Tactics.decide`
  and `Combat` (boxes, kits, pads, `stoppedBesideBox`, the smoke and deploy chasers) use it. `TrafficFrame.piece` records each car's road
  (`Perception.capture`, full track). A spot's piece is `truePiece` (nearest of every road), not the route view's `nearest`.
  Checks: `unit: ai forks`, `ai: a bot on a branch avoids an oil slick ... takes a box`, `ai: a stopped car on the other road of a fork`.
- **Conditional jumps** (Tower Bridge, `JumpPlan.conditional`). The ramp zone used to be pinned at the jump floor even while the bridge was
  down, so bots crossed a flat deck at 132 km/h (and the lap time included it). Design: a `rampsOff` bitmask per bot (`LineRamp.condBit`;
  0 = every ramp pinned, the old behaviour; a set bit = that conditional jump is taken free). The speed profile has a cached variant per
  mask (`profileKey` / the grid key include `rampsOff`; `rampZones(line, rampsOff)`: a kicker that exists only with its jump,
  `RampSpec.whileJump`, has no zone at all in the free variant, any other ramp keeps its zone without the floor). All variants are primed
  at load for every route view and closure variant (`prime.ts` `primeRoute`), never computed in a race tick. Each tick `BotDriver` picks the
  mask from `BotRaceView.jumpOn(jumpIndex, aheadS)` (`ai/jumpState.ts` `rampsOffMask`): the jump is pinned if it is on now, or the pure bascule
  schedule (`scheduledJumpOn`, `basculeAt` of the world seed and tick, `RaceSession.jumpOnAt`) says it will be on at any time from now until
  the bot has left the landing zone (sampled every `TUNING.ai.jump.sampleS`, plus `slackS`), within `horizonM`; else free. A pinned profile
  never raises a speed before the zone, so a bot that is wrongly free is still at or above the floor; the lookahead exists to avoid flying
  the half-raised bridge too fast. `Tactics.rampBand`, the corridor band and the `HazardGrid` ramp obstacle (`Recovery` escape planner)
  skip a kicker that is gone with the jump. Server races use the same `BotRaceView`. Known gap: the racing line itself (centred over the kicker)
  and `HumanModel`'s zone cache still use the static plan. Measured: solo lap on Thames Reach ~1.5 s faster, every class and difficulty crosses
  the closed bridge at 175-213 km/h and the half-raised one at 130 km/h (needs 114) with no fall (`ai: bots cross Tower Bridge`).
- **Route-time priming.** `RouteChooser.lapTimes` computed three speed profiles lazily in the first fork window (three race ticks in
  `perf:`). `RouteChooser.prime` (called from `primeBotCaches`) fills exactly those grid points and the lap times at load; values are the
  ones the lazy path computes, so a primed run is bit-identical (`unit: ai routes`).
