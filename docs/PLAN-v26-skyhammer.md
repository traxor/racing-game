# PLAN v26: Skyhammer (the leader-stopper)

Status: **done** (WP1 to WP6, see "As built" at the end). Goal: one new, rare, powerful roof item whose only job is to stop the car in 1st place. It launches
straight up, flies over the whole field and comes down on the leader from the sky. It hits as hard as a Seeker (same HP,
same impulse size), but the push points up: the car is thrown into the air. A car under a roof (a tunnel, a bridge deck,
anything solid clearly above it) is safe.

Roster 16 -> 17. Working name **Skyhammer** (id `skyhammer`, HUD `SKYHAMMER`); original, no real product name.

## 1. The item

| | |
|---|---|
| Mount / button | roof, **Primary fire**, 1 charge (`maxCharges` 1) |
| Target | the best-placed racer still racing, other than the shooter (so normally 1st place), picked **at launch** |
| Damage | the Seeker's: `TUNING.damage.missileDamage` (45 HP) and `parts.missileGain`, read from the same numbers, not copied |
| Push | the Seeker's impulse size (`TUNING.missile.explosionImpulse`, 16500 N*s), `upFraction` ~0.85 instead of 0.48 |
| Splash | the Seeker's radius, `splashFactor` and `splashHp`, so a car glued to the leader's bumper pays too |
| Flight time | 3.5 to 6 s from the press to the impact, whatever the distance |
| Counters | cover (section 3), Flares, Smoke. Not steering, not bumper shields |

Rules at the press (`weapons/Skyhammer.ts` `pressSkyhammer`):

- **No target** (a solo race, everyone else finished / retired, only parked dummies): nothing fires, the charge stays,
  a short "NO TARGET" blip. Parked dummies never hold a race position (`RaceManager.computePosition`), so they are never
  the target; the sandbox and `sim` scenarios use a second racer.
- **The shooter is under cover** (same test as section 3, at the shooter): nothing fires, the charge stays ("NO SKY").
  Otherwise the missile would just explode on the roof above its owner.
- **The shooter is the leader** (it rolled the item in 2nd and then took the lead): the target is 2nd place. The rule
  "best-placed other racer" covers it with no special case.

## 2. Flight (`weapons/SkyMissile.ts` + pure `weapons/skyFlight.ts`)

Kinematic and deterministic like `HomingMissile` (a `Projectile`, no Havok body), in three phases by age:

1. **Climb** (`climbS` 0.7 s): straight up from the roof mount to `apexM` (70 m) above the launch point, with a thick
   smoke column. Armed only against the world, so a low bridge above the shooter that the press test missed still stops it.
2. **Cruise:** a high arc toward the target's predicted position. Speed = `max(cruiseSpeed 140 m/s, distance / maxCruiseS)`
   with `minCruiseS` 2 s and `maxCruiseS` 4 s, so the leader always gets at least ~3.5 s of warning and a shot from the
   back of an 8-car field still arrives while it matters. The cruise ends `diveHeightM` (60 m) above the target.
3. **Dive** (`diveS` ~0.9 s at 70 m/s): straight down. The x/z tracks the target (velocity lead, lateral rate capped at
   `diveTrackMps` 60 m/s, far above any car), so steering does not dodge it. This is deliberate: the counters are cover
   and countermeasures, and the item is meant to land.

Lock handling:

- **Flares** (`breakLocks`) and **Smoke** (`concealment.hides` for `loseLockS`) clear the lock like for any homing
  projectile: the missile keeps the aim point it had and falls there. `SkyMissile` implements `HomingLike`, so
  `homingOn`, the warning and the bots see it with no new plumbing. Flares fired early in the cruise are a clean miss;
  fired in the last half second the car is still inside the splash radius, which is fair.
- **Target wrecked, reset or finished in flight:** falls on the last aim point.
- **The lead changes in flight:** it stays on the car it locked at launch (readable: the warned car is the one hit).

## 3. Cover: "if something is clearly above you, it misses"

Two layers, both from real geometry, plus one guarantee:

- **The missile is a physical thing on the way down.** Each tick of the dive tests its segment with
  `segmentHitsWorld(ctx, a, b, CollisionGroup.WALL | GROUND_QUERY)`. The tunnel tube and portals are `WALL` boxes
  (`track/TunnelBuilder.ts`), the mountain above a tunnel is terrain (`GROUND`), bridge and expressway decks are `GROUND`.
  The ray travels downward, so it always meets the front faces. A hit above the car = it explodes there, on the
  mountainside or on the deck.
- **The blast does not pass through the roof.** New optional `BlastSpec.los`: with it, `detonate()` skips (no impulse, no
  HP) every car whose centre has no clear ray from the blast point (same mask). Only the Skyhammer sets it; the other
  weapons are unchanged. Without this, a blast on a tunnel roof 4 m above the car would still shove and splash it.
- **Guarantee for tunnels:** a direct hit is refused while `track.inTunnel(arc of the target) > 0.5`, whatever the
  colliders say (a portal lip, a thin spot in the mound).

Pure helper `weapons/cover.ts` `coveredAt(ctx, x, y, z)`: a downward ray from `coverRayM` (40 m) above the point to just
above the car's roof; a hit = covered. Used by the press test (shooter), by the bots and by the HUD ("SAFE" state).

Results per map (to verify in the scenarios, section 7):

| Place | Result |
|---|---|
| Frostline tunnel | safe; the explosion shows on the mountain above |
| Skyline street under the expressway, Pinewood under the bridge crossover | safe; a car on the deck above is in the blast |
| Stockholm / Canal Quarter narrow streets | hit (open sky); a building next to the road is not cover |
| Under a tree canopy, a lamp post, a kicker in flight | hit (not "clearly above": trunks and props are thin) |
| Frostline ice lane | hit, and the blast breaks the ice (`ice: "missile"`): the leader can end up in the lake |

## 4. The hit: up, not sideways

- The blast point is the **ground under the car**, not the missile's nose above it: `detonate(..., at = ground point,
  flying = down, struck)`. Then `away` is ~0 and the horizontal part falls back to a small push; `blastRollShare` already
  treats a blast under the car like a mine (a nose-up pitch), so the tumble comes for free.
- `upFraction` 0.85, `roll` the mine's (4400), `spin` 0. Rough numbers for a Striker: 16500 x 0.85 / mass gives about
  11 m/s upward, a 6 m throw, where the Seeker gives 1.0 to 2.5 m. The landing then costs crash-while-thrown and roof
  HP (`damage.knock.crashFactor`, `roofHp`), credited to the shooter under item `skyhammer` (existing `knockSource`).
- **Budget rule (v22 keeps holding):** a healthy car survives one Skyhammer. `cars: one missile hit never wrecks` gets a
  Skyhammer row; if the throw makes the total cost too high for the Lance or the Wasp, lower `upFraction` first (the
  impulse size and the HP stay the Seeker's, as asked).
- **Shields:** Ram plate and Rear guard cover horizontal sectors. A hit from above is not intercepted (`HitSpec` gets
  `fromAbove`, `applyHit` skips the sector test). Splash on neighbours is a normal sector hit.
- The shooter is immune to its own blast (existing owner rule in `detonate`).

## 5. Supply: rare, and never for the leader

`TUNING.weapons.roll.skyhammer: [0, 0.5]`, and the item's `weight()` returns 0 for position 1 and for `total < 2`.
With the other rows summing to about 12, the last car rolls it about 4% of the time, mid-pack about 2%, 2nd place under
1%. It counts as offensive (`OFFENSIVE_ITEMS`); the `unit:` roll-band check (leader ~54% defensive, last ~62% offensive)
must still hold, with a small correction to another row if needed, and the shares table in `docs/WEAPONS.md` is redone.

Not proposed: a global cooldown or "one in the air at a time". Measure first (pack races, section 7): target at most
about one launch per race on average with 8 cars. If it is more, lower the weight; a cooldown is the fallback.

## 6. What players see and hear

- **Launch:** a vertical launch tube on the roof mount (`vehicle/carBody/mounts`), a loud launch cue heard by the whole
  field (not distance-faded to zero: everyone should know one is up), a tall smoke column.
- **The target:** the existing red MISSILE warning gets an "above" variant (`▲ INCOMING` instead of a side), from launch
  to impact, plus a falling-whistle cue whose pitch tracks the time left. While `coveredAt` is true for the own car the
  warning shows **SAFE** in green: it teaches the tunnel rule without a tutorial.
- **Everyone:** a red ground reticle under the aim point during the dive (a decal like the contact shadow, shrinking to
  the impact), so cars next to the leader can back off from the splash.
- **Impact:** the Seeker's explosion at `fxScale` 1.6, a dust ring, full camera shake on the struck view car; at night an
  effect light from the `NightLights` pool for the exhaust and the blast.
- HUD icon (`ui/hud/icons/`), name in `weapons/itemNames.ts`, damage numbers and the results "per weapon" row come from
  the item id with no extra work.
- Everything is pooled and compiled in `RaceSession.warmUp` (missile mesh, reticle, particles): nothing is built after
  `raceReady` (`__game.perfCounters()` stays clean).

## 7. Other systems

**AI (`ai/Combat.ts`, `docs/AI.md`):**
- Fire: never as the target-less leader of one; easy and medium fire after the usual item patience; hard and expert hold
  it while the leader is under cover or will be within the flight time (they know the track: `inTunnel` and a cached
  per-map list of covered arc ranges built in `ai/prime.ts` from `coveredAt` along the centreline), up to `holdCapS`.
- Defend (as the target): Flares at once if mounted (the cruise leaves time), else Smoke; no weave (it does not help).
  Hard and expert do not slow down for cover; that would cost more than the hit.
- Bots beside the leader: `HazardAwareness` treats the reticle as a short-lived soft hazard (expert only).

**Online (protocol v11):** a new `ItemId` in the loadout `ld` is not decodable by a v10 client, so the version goes up
(same as v6 for the Boost). `NetProjectile.k = "skyhammer"` with the existing `t` (target, drives the warning) and `o`
(owner); the replica flies it from interpolated snapshots like any missile and derives the reticle from `t`. Predicted
fire (`net/predictedFire.ts`): the press plays the launch at once and a predicted `MissileVisual` climbs until the
server's projectile takes over; the "NO TARGET" / "NO SKY" refusals are decided by the server and the prediction mirrors
them with the same pure tests. The hit is an own-car teleport-sized correction for the victim, like a v22 flip (`reseedTiltRad`).

**Tutorial (v16 / v24):** one new step in the roof chapter: the Rookie drives ahead as "the leader", the player fires,
then a card explains the reverse ("when the warning says INCOMING, find a roof or fire Flares"). `TUTORIAL_VERSION` + 1
and the item joins the "New items" short run and the playground box cycle (16 -> 17). Training Grounds has no tunnel;
no map change is planned, the SAFE state is explained in words.

**Balance (`debug/balanceMath.ts`):** the Skyhammer is a new damage source weighted toward whoever leads. Fast classes
lead more often, so the expected-cost model gets a position term for it; `balance: under fire` must stay within 6%.

## 8. Checks

- `unit:` `skyFlight` (phase times, flight time bounds for 30 m and 800 m shots, the dive ends on the aim point), target
  pick (leader, shooter is leader, finished / retired / dummy cars skipped, no target), roll weight 0 for the leader and
  the share bands, `BlastSpec.los` filtering, protocol v11 round trip of the new id and projectile kind.
- `npm run sim -- skyhammer` (new `skyhammer:` scenarios in `debug/weaponScenarios.ts`):
  - open road: the leader loses 45 HP, credited to the shooter; peak height above the road at least 2x a Seeker hit on
    the same class; the car is upright or righted and racing again within a time band; a healthy car is never wrecked;
  - **Frostline tunnel:** leader inside, 0 HP lost, no impulse (speed change under a small limit), explosion recorded
    above the tunnel; leader entering the tunnel during the cruise is also safe; leader leaving it before the dive is hit;
  - **Skyline under the expressway** and **Pinewood under the bridge:** the lower car is safe, a car on the deck is hit;
  - Flares in the cruise: miss, no HP; Smoke: lock lost after `loseLockS`;
  - shooter under cover / no target: no launch, the charge is kept;
  - Rear guard and Ram plate do not absorb the direct hit; the neighbour's splash is credited and sector-shielded;
  - Frostline ice lane: the hole opens, a leader that sinks is a "drowned" wreck credited to the shooter;
  - a kicker: a leader in flight is hit in the air.
- `weapons:` `damageCompleteness` and attribution include the new item; `cars:` the survive-one row; `perf:` with every
  item active; `ai:` combat (bots fire it, hard bots wait out a tunnel, the target fires Flares) and the 8-bot pack races
  (launches per race, wrecks per race, the leader's win share before / after: recorded in `docs/WEAPONS.md`).
- `npm run netsim`: `damageNet` credits it, `predictedFire` covers the launch and both refusals, `predictNet` takes the
  throw with one snap and no stutter.
- Browser (WebGPU and WebGL, a day map, Skyline at night, Frostline in snow): the launch column, the warning states, the
  reticle, the throw; first validation warnings of a fresh load (the reticle material must not add a varying).

## 9. Work packages

| WP | Content | Depends on |
|---|---|---|
| 1 | Sim core: `ItemId`, tuning, `skyFlight.ts`, `SkyMissile.ts`, `cover.ts`, `BlastSpec.los`, `fromAbove`, press rules, roll weight; `unit:` + `skyhammer:` scenarios; `cars:` / `balance:` rows | - |
| 2 | Look and sound: roof mount mesh, missile look, smoke column, reticle, explosion scale, HUD icon, warning variants (INCOMING / SAFE), cues; warm-up and pools | 1 |
| 3 | AI: fire / hold for cover, defend, covered-arc cache, `ai:` scenarios, `docs/AI.md` | 1 |
| 4 | Online: protocol v11, projectile kind, predicted fire, netsim sections | 1 |
| 5 | Tutorial step, `TUTORIAL_VERSION`, playground, tutorial `unit:` counts (16 -> 17) | 1, 2 |
| 6 | Measure and tune (throw height, launches per race, leader win share), `docs/WEAPONS.md`, `CLAUDE.md`, version **0.29.0** (minor) | all |

WP2, WP3 and WP4 touch different files and can run in parallel after WP1. Each WP keeps `npm run sim` green.

## 10. Decisions to confirm

| # | Question | Proposed |
|---|---|---|
| D1 | Name | Skyhammer |
| D2 | Lock moment | at launch; a lead change in flight does not retarget |
| D3 | Can steering dodge it? | no; cover, Flares and Smoke are the counters |
| D4 | Do bumper shields stop the direct hit? | no (it comes from above) |
| D5 | Fired by the leader | targets 2nd place |
| D6 | Rarity | never rolled in 1st, about 4% in last place, no cooldown unless the measurements ask for one |
| D7 | Ice | it breaks the ice like a Seeker (the leader can drown on Frostline) |

## 11. As built

All six work packages are merged on `feat/skyhammer`. The sections above are the plan; this is what shipped and where it differs.

**WP1, sim core.** `weapons/Skyhammer.ts` (target pick, press rules), `SkyMissile.ts` and pure `skyFlight.ts` (climb 0.7 s to 70 m, cruise, dive from
60 m at 70 m/s), `cover.ts`, `BlastSpec.los`, `HitSpec.fromAbove`, `TUNING.weapons.skyhammer` and `weapons.items.skyhammer`. The cover rule is as planned:
rays on `WALL | GROUND_QUERY`, plus the `track.inTunnel` guarantee. Press refusals keep the charge. `unit:` skyhammer suites and `skyhammer:` scenarios
(open road, tunnel, expressway, bridge, Flares, Smoke, refusals, shields, splash, ice, kicker).

**WP2, look, HUD and audio.** A procedural top-attack missile with a heavy smoke trail, a vertical launch tube on the roof mount, an HUD icon, the
`▲ INCOMING` warning for the target from launch to impact and a green `SAFE` while it is under cover, `effects/SkyReticle.ts` (a pool of 2, about the last
0.5 s of the cruise through the dive), a dust ring, cues `skyhammerLaunch` (heard by the whole field), `skyhammerWhistle`, `skyhammerRefuse`, and a NO TARGET /
NO SKY flash. Pools and shaders are warmed before `raceReady`.

**WP3, AI.** `ai/coverMap.ts` (covered arc ranges), bots fire it, hard and expert hold it while the target is or will be covered, a targeted bot uses Flares,
else Smoke, or heads for cover. Details in `docs/AI.md`; `ai:` sky scenarios.

**WP4, online.** Protocol v11, `NetProjectile.a` (the aim point), predicted launch and predicted refusals. Netsim `skyhammerNet` and `skyhammerBots`.

**WP5, tutorial.** Steps `skyhammer` and `skyDefence` in chapter 3: 40 steps in total, `TUTORIAL_VERSION` 3, the playground cycle is 17 items.

**WP6, measure and docs.** `docs/WEAPONS.md` (roster, shares, a v26 section), `CLAUDE.md`, this file.

### Deviations from the plan

- **`upFraction` 0.75, not 0.85.** At 0.85 the landing nearly wrecked a Wasp at 120 km/h (the budget rule of section 4 says to lower `upFraction` first). At 0.75 every
  class keeps at least 5 HP at 0 / 80 / 120 / 160 km/h. The impulse size and the 45 HP are still the Seeker's.
- **The horizontal part of the push is opposite the target's travel direction.** With the blast right under the car the plan's "small push" had no direction, so it now opposes the
  travel direction.
- **Roll weight 0.8 at every position but 1st (changed on request after the first PR review):** it rolls like an average item; the
  leader still never rolls it. 4-10 launches per 8-bot race instead of 0.5-0.7 (`docs/WEAPONS.md`). The entry below is the earlier value.
- **Supply cooldown (on request):** 20 s after any launch during which no box gives a Skyhammer to anyone (`rollCooldownS`); 4-5 launches
  per 8-bot race.
- **Roll weight 0.2, not 0.5** (`skyhammer: [0, 0.2]`). 8-bot pack races on Pinewood and Frostline (6 seeds) launched 0.5 to 0.7
  per race, which is under the plan's target of one, so no cooldown was added.
- **Last-place weights of Seeker, Hornet and Gatling lowered** (1.425 / 1.275 / 1.2 to 1.3 / 1.2 / 1.1) so the offensive / defensive bands hold (leader 53.5% defensive,
  last 61.9% offensive).

### Measured

- Throw height, car parked, Skyhammer vs Seeker: Striker 3.8 m (Seeker 1.6), Bulwark 2.5, Wasp 5.9, Lance 4.5.
- Flight time 3.5 to 6 s. Launches per 8-bot race: 0.5 to 0.7.
- Roll shares over 8 cars (defensive / offensive): leader 53.5 / 46.5, 4th 47.1 / 52.9, 5th 44.9 / 55.1, last 38.1 / 61.9. The Skyhammer's share of one roll: 0% in 1st, 0.2% in 2nd,
  0.7% in 4th, 1.6% in last place.

### Fixed after the first PR review (same PR)

- **`dmg` events name their item:** an additive optional `i` (index in `ITEM_IDS`, read with `dmgItemFromCode`), no protocol bump. The floating
  damage numbers never showed the item (offline or online), so the screen is unchanged; netsim `skyhammerNet` and `damageNet` assert the item.
- **Online refusal flash:** the NO TARGET / NO SKY note and cue play once per press for a predicted own car (`PresentOnce`, never in replays).
- **Tutorial "New items" run:** it plays only the steps added since the version the player has seen (`TutorialStep.since`, `runFrame` for the
  playground and finish, `newItemSteps(seenVersion)`, `RaceSetup.tutorialSince`); the card names the new items.
- **Flip recovery:** a flipped car on the ground scrubs off its speed (`TUNING.car.flipScrubDecel` 10 m/s², `flipScrubSpin`, `flipScrubReach`), so a roof
  slide from 20 m/s downhill ends in 1.8 s (was 4.2 s) and the car is upright after 3.0 s; in the kicker case both Striker and Wasp are upright
  about 4.7 s after the impact (before: still on the roof after 10 s). No new car state, so prediction is untouched.

### Known gaps

- Splash on a neighbour is a normal sector hit: its Rear guard / Ram plate absorbs it from that side (kept on purpose).
- With prediction off (`?predict=0`, a debug flag) an online refused press still shows no flash.
- No browser check of the `SAFE` state or of the night-map lighting (Skyline Loop) was done.
