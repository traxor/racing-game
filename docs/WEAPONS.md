# Weapons v3 plan: arsenal, car mounts, deployables

Status: **complete** (phases 1 to 6 done: framework, missile family, gatling + visible roof mounts, bumper shields,
deployables, balance and polish). Decided: every weapon and addon comes from item boxes on the track
(a random item, weighted by race position); there is no garage loadout. Two item buttons, **Primary fire** and
**Secondary fire** (v23 adds a third, **Front fire**). Expands the single homing missile (`weapons/HomingMissile.ts`, `pickups/ItemTypes.ts`)
into a full combat roster: more missile types (homing, dumb-fire, rear-firing, swarm), a gatling cannon, bumper
shields on the car, and rear deployables (oil slick, spike strip, barrier, mine). Read CLAUDE.md, `docs/PLAN.md`
(tick order, conventions) and `docs/AI.md` first.

## Goals and constraints

- **Kart-racer flow, realistic look.** Items still come from item boxes; what changes is that a car now carries
  several items at once, on visible mounts (roof, front bumper, rear bumper).
- **Everything stays in the sim:** deterministic fixed ticks, DOM-free, seeded RNG, every number in
  `config/tuning.ts` (`TUNING.weapons.*`), server-authoritative online. Projectiles stay kinematic like the missile
  (no Havok rigid bodies for bullets/missiles); only the barrier is a physics body.
- **Bots use everything.** No item ships without its AI decision in `ai/Combat.ts` and an `ai:` scenario.
- **Original IP.** Our own names and designs; no item that copies a specific kart-racer item's look or role
  (e.g. no "hits the leader wherever they are" shell).
- **WebGPU varyings budget.** New materials (shield, tracer, oil) use `StandardMaterial`/unlit or small custom
  shaders, never PBR + extra varyings. Test each on WebGPU (CLAUDE.md working rules).

## 1. The roster

Working names; numbers are first drafts for `TUNING.weapons`, tuned by the `weapons:`/`balance:` sims.

### Roof weapons (fired with **Primary fire**)

| Item | Behaviour | Charges | Damage | Counter |
|---|---|---|---|---|
| **Seeker** (existing missile) | Homing, lock cone ahead. Hold **Look back** while firing to launch it backward at the nearest car behind. | 1 | 45 + knock-up, roll (v22) | Flare, rear shield, late dodge |
| **Dart rockets** | Unguided, fast (140 m/s), fly straight along the nose; small blast. Skill shot. | 3 | 22 each, small knock (v22) | Dodge, front shield |
| **Hornet swarm** | 6 micro-missiles in a fan, weak homing (turn rate ~1.4 rad/s), spread over up to 3 locked targets. Fired as one ripple over 0.5 s; if every locked car is wrecked mid-ripple the rest re-lock the next car in the cone (0.26). | 1 (6 rockets) | 10 each, no knock-up, part damage (v22) | Flare breaks all, shields absorb |
| **Tail-gunner** | Rear-firing homing missile: launches backward, locks the nearest car in a rear cone. The "defend the lead" item. | 1 | 38 + knock-up, roll (v22) | Front shield, dodge |
| **Gatling cannon** | Roof turret, auto-aims within a 25° forward cone (Look back = rear cone). Hold Primary to shoot: 20 rounds/s, 4 s of ammo, spin-up 0.3 s, heat limit. Hitscan per round with spread. | 80 rounds | 1.4 per hit (v22), part damage by hit side, no knock | Shields, breaking line of sight (trees, rocks, crests) |
| **Skyhammer** (v26) | The leader-stopper. Climbs straight up, crosses the field high and dives on the best-placed other racer, locked at launch. Never rolled in 1st place. A press with no target or from under a roof does nothing and keeps the charge. | 1 | 45 + a throw straight up (`upFraction` 0.75), splash, landing HP credited to the shooter | Cover (tunnel, bridge or expressway deck), Flares, Smoke. Not steering, not bumper shields |

### Bumper addons (passive, fill the **front** / **rear** mounts)

| Item | Behaviour |
|---|---|
| **Ram plate** (front shield) | 60 shield HP across the front 120° sector. Absorbs missile/rocket/bullet hits and crash damage from the front; ramming another car with it adds an impulse and moves the crash damage to them. Breaks visibly at 0 HP, or falls off after 25 s. |
| **Rear guard** (rear shield) | 60 shield HP across the rear 120° sector: chasing missiles, gatling from behind, rear-end shunts. Same 25 s life. |

### Rear deployables (dropped with **Secondary fire**, fill the **rear** mount)

| Item | Behaviour |
|---|---|
| **Oil slick** | Spreads a 7 m disc on the ground behind the car over 0.3 s; lasts 18 s. A wheel whose contact point is in it gets `gripMul` (0.1) grip and keeps part of the loss for 1.2 s after (`OilyTyres`), so one side in = a clear yaw kick (about 0.17 rad at 30 m/s), all four = a slide. No damage. |
| **Spike strip** | 5 m strip across the road, lasts 15 s or until 3 cars cross it. Each wheel rolling over it takes puncture damage (+45 to that wheel part, reusing the wheel damage handling in `vehicle/Damage.ts`). |
| **Barrier** | A procedural crash barrier block (2.5 × 0.9 × 0.8 m, 1200 kg) dropped behind the car: a dynamic Havok body that stops a car (a 38 m/s hit loses over half the speed) and moves only about 13 m. Despawns after 20 s or when knocked far off the road. Normal crash damage applies. |
| **Proximity mine** (stretch) | Arms after 1 s, triggers when a car is within 2.5 m: blast like a Seeker hit, splash. Lasts 30 s. |
| **Flares** | Countermeasure, not a hazard: breaks the lock of every missile currently homing on the car (they fly on straight), and Hornet rockets still in the ripple do not lock it (nor do they lock a car hidden in smoke). Bots and players fire it when warned. 2 charges. |

## 2. Core model: mounts instead of one held item

Today `CarState.heldItem: ItemId | null` and one `useItem` edge. New model (pure, in a new `src/weapons/loadout.ts`):

```ts
type MountSlot = "roof" | "front" | "rear";
interface MountedItem { id: ItemId; charges: number; heat: number; hp: number; ttl: number; cooldown: number }
interface Loadout { roof: MountedItem | null; front: MountedItem | null; rear: MountedItem | null }
```

- Every `ItemDef` (in `pickups/ItemTypes.ts`, grown into `weapons/items/*.ts`, one file per item) gains `slot`,
  `charges`, and lifecycle hooks: `onPress`, `onHold(dt)`, `onRelease`, `tick(dt)` (shields, heat), plus
  `weight(position, total, loadout)` so the roll prefers items for empty slots.
- **Pickup rule:** the roll is weighted by race position and by which slots are empty. A box gives an item for an
  empty slot if there is one; the same item as already mounted adds charges (capped); since v7 a different item in a mount can be
  replaced (weight x `replaceWeight` 0.5, see "Weapons v7 step 1" below); since 0.26 an empty mount is always filled before
  anything is topped up or replaced. Max three items at once, one per slot.
- **Inputs** (`types.ts` `InputState`): `useItem` stays the field name of **Primary fire** (roof weapon; held, so
  the gatling can use the hold); add `useSecondary` = **Secondary fire** (the rear item: drop a hazard, fire flares)
  and `lookBack` (held: rear camera, and aims the roof weapon backward: Seeker launched backward, gatling rear arc).
  Each `ItemDef` names the button that drives it (`button: "primary" | "secondary"`), so the routing is data, not
  code: roof items are primary, rear items secondary, front shields need no button. Keyboard: Primary E/F/Ctrl
  (unchanged), Secondary Q, Look back C; gamepad: Primary = X/□ (unchanged), Secondary = B/○ or LB, Look back = RB.
  Bots produce the same inputs.
- **Hits go through one function.** `Damage.ts` gets `applyHit({ hp, fromAngleDeg, kind, partGain, impulse })`;
  `Car.onHit` and the existing missile call it. The loadout's shields intercept first by sector
  (`shieldAbsorb(loadout, fromAngleDeg, hp)` — pure, unit-tested); what's left goes to HP and parts. Crash damage
  passes the same sector test using the contact angle already computed for the part hit table.
- **Projectiles generalise `Weapon`:** a `Projectile` base (kinematic pos/dir, prev pose for interpolation, arm time,
  proximity fuse, `netPose`) shared by Seeker, Dart, Hornet, Tail-gunner. `missileLock.ts` grows into `locks.ts`:
  `lockTarget(owner, cars, cone: "front" | "rear", range, coneDeg)` and `multiLock(...)` for the swarm; the AI keeps
  calling the same functions, so bots and weapons always agree.
- **Gatling hitscan:** pure ray vs car OBB per round (`weapons/hitscan.ts`, unit-tested) plus one Havok raycast
  against scenery/terrain for line of sight. Spread from the sim RNG. Rounds are batched per tick (20/s = one
  round every 3 ticks), so it is cheap and deterministic.
- **Ground hazards are pure data**, not trigger volumes: `race/Hazards.ts` holds active slicks/strips/mines as
  shapes with a ttl; each tick, each car's four wheel contact points are tested against them (disc / oriented
  rectangle). Oil gives per-wheel grip multipliers into `RaycastVehicle`; spikes give wheel part damage. The barrier
  is the one physics body (`CollisionGroup.PROP`, new bit) and is also registered as a dynamic obstacle for the AI.
- **Tick order** (`docs/PLAN.md`): inputs → item presses/holds (loadout) → car physics prep → Havok step →
  projectiles/hitscan → hazards vs wheels → damage/shields → pickups → race manager. Update `docs/PLAN.md` with it.

## 3. Visuals, HUD and camera

- **Mounts on the car:** each `carBody/` profile exposes `mountPoints` (roof, front, rear) derived from its
  `CarSpec` dimensions. Procedural meshes per item: roof launcher pod (Seeker/Dart/Hornet), turret (gatling, yaws
  toward its aim), rear launch tube, ram plate, rear guard cage, deploy box. Mesh appears on pickup, disappears when
  spent; shields show cracks by HP and break off with debris particles. Showroom/garage can preview them.
- **Effects:** muzzle flash and thin-instance tracers for the gatling, bullet sparks on cars/ground, smaller trails
  for darts/hornets (GPU particles, capped counts), flare burst, shield hit flash (unlit fresnel shell segment,
  short-lived), oil slick as a road decal (same projection as `effects/SkidMarks.ts`, glossy dark, fades out),
  spike strip and barrier meshes, mine with blinking light.
- **HUD:** item slot becomes three slots (roof / front / rear) with charges, a gatling ammo + heat bar, shield HP on
  the damage diagram's front/rear, an **incoming missile** warning with direction (drives flare use), a lock
  indicator for the current target (front or rear while Look back is held). Minimap shows hazards and projectiles.
- **Look back camera:** `CarCamera` gets a rear-view mode while `lookBack` is held (snap, no spring lag).
- **Sound:** there is no audio engine yet; leave event hooks (`fire`, `impact`, `shieldHit`, `deploy`) that a later
  audio pass consumes.

## 4. AI (`ai/Combat.ts`, `docs/AI.md`)

Generalise the missile-only logic into one evaluator per item, all pure and sharing the weapons' lock functions:

- **Seeker / Tail-gunner / Dart:** as today's missile logic, plus rear locks (Tail-gunner, and Seeker + Look back
  when a car sits close behind and none is ahead). Darts fire only with a car on the nose line within ~60 m.
- **Hornet:** fire when ≥ 2 cars are locked, or 1 after patience.
- **Gatling:** hold Primary while a target stays in the cone with line of sight; release on heat; easier difficulties
  start late and stop early.
- **Deployables:** drop when a car is within ~25 m behind on a similar line, preferably entering a braking zone or a
  narrow section (oil/spikes) or on a straight (barrier). Leaders hold them for defence.
- **Flares:** fired when a missile homing on the bot is inside a reaction-delayed range (difficulty-scaled; easy
  bots often forget).
- **Avoidance:** active hazards and barriers enter `Perception` (delayed like traffic) and the Tactics' avoid
  offset, so bots steer around slicks and strips they have seen; easy bots see them later.
- **Pickup detours:** a box is worth more when the bot has empty slots.

## 5. Online (protocol v6 since the Boost item; v5 added the loadout)

- `PROTOCOL_VERSION = 6`; `InputState` gains `useSecondary`, `lookBack` (validate in `server/validate.ts`).
- `NetCar.item` → `ld: [roofId|null, roofCharges, frontId|null, frontHp, rearId|null, rearCharges]` (compact array,
  `net/protocol.ts` `NetLoadout`; heat is added with the gatling). Implemented in phase 1; `NetMissile` is now
  `NetProjectile { id, k, p, q }` (`snapshot.projectiles`).
- `NetMissile` → `NetProjectile { id, k (kind), p, q }`; new `hazards: NetHazard[]` (`{ id, k, p, yaw, ttl }`;
  barrier pose every snapshot, static hazards only on spawn/despawn via events).
- New `NetEvent`s: `gunBurst` (car, tick range, aim side; clients draw tracers), `bulletHit`, `shieldHit`,
  `shieldBreak`, `deploy`, `flare`, `puncture`. Gatling rounds are not replicated one by one.
- Server bot seats run the same Combat logic. Netsim: an online scenario per weapon family.

## 6. Verification

- `unit:` checks: shield sector absorb, pickup slot rule, rear/multi lock, ray-vs-OBB, disc/strip vs wheel tests,
  heat/ammo logic, protocol encode of the new fields.
- `weapons:` scenarios (`src/debug/weaponScenarios.ts`, run by `npm run sim`): one or more per item —
  dart hits a car on the nose / misses one off-axis; hornet splits over 3 dummies; tail-gunner hits a chaser and
  ignores cars ahead; Seeker + Look back; gatling damages a dummy in the cone, not one behind a rock; ram plate
  absorbs a frontal Seeker (and a Tail-gunner, which hits the chaser head-on) but not a rear one; rear guard absorbs a
  chasing Seeker; oil spins a car at
  speed with one side in; spikes damage exactly the wheels that crossed; barrier blocks and can be pushed; flare
  breaks a lock; full loadout ignores a box; determinism with every item active.
- `ai:` additions: each item used by bots in a pack race; bots avoid known hazards; flares on hard/expert.
- `balance:`: extend the expected-cost under-fire model with the new damage sources per class (Bulwark should
  shrug off gatling, Lance fears it); no class or item dominating; position-weighted roll keeps races close.
- `perf:`: gatling + 8 bots + 10 hazards still within the bot and tick budgets.
- Sandbox: `giveItemTo(car, item)` keeps working (fills the item's slot); scenario JSON gains `loadout` per racer
  and hazard placement; save a scenario per item to `scenarios/offline/`.
- Browser on WebGPU: every new material, first validation warnings of a fresh load, FPS with a full gatling burst.

## 7. Phases

Each phase ends with `typecheck`, `lint`, `sim` and `netsim` green and a browser check on WebGPU.

1. **Framework, no new content (done).** Loadout state and pickup rule, `ItemDef` lifecycle, `Projectile` base,
   `applyHit` + shield hook, `locks.ts`, `useSecondary`/`lookBack` inputs and rear camera, protocol v5 with the
   existing missile only, HUD three slots. All existing scenarios unchanged.
2. **Missile family (done).** Seeker backward, Dart rockets, Tail-gunner, Hornet swarm, Flares; scaled meshes, trails
   and explosions; AI evaluators (`docs/AI.md` "Items"); `weapons:` and `ai:` scenarios. What shipped: items in
   `src/weapons/` (`DartRocket`/`Darts`, `Tailgunner`, `Hornet` + `HornetSwarm`, `flares`), numbers in
   `TUNING.weapons.<item>`, roll weights `TUNING.weapons.roll` (`rollWeights.ts`), `HomingMissile` variants (Seeker,
   Tail-gunner, Hornet micro-missile; `clearTarget()`, flares deflect a freed projectile `deflectDeg` so a timely flare is
   a miss), `blast.ts` (shared hit/blast helpers), `multiLock`/`roundRobin`, `Car.onHit` with a hit spec (`HitKind`
   "rocket" for darts/hornets: HP and part damage through `applyHit`, an impulse, no knock-up), protocol: `NetProjectile.t`
   (homing target racer, drives the incoming warning online), `NetEvent` `flare` and `explosion.s` (blast size), HUD names,
   colours and the red MISSILE side warning (`incomingMissileM`), sandbox item picker. Roof launcher meshes on the car are
   not built yet (the roof mount has no mesh; it comes with the other mounts).
3. **Gatling (done).** `weapons/gatling.ts` (pure `gatlingStep` trigger/heat state machine, `slewAngle`, `gatlingTick` for the sim),
   `weapons/hitscan.ts` (ray vs car OBB, spread), `gatlingTarget` in `locks.ts` (cone pick with an injected line-of-sight
   test). Hold Primary: spin-up 0.3 s, 20 rounds/s (one every 3 ticks), heat +1/60 per round, locks at 1 until cooled to
   0.4; charges = rounds (80 per box, cap 120), the press uses no charge. Each round: one ray per car box plus one Havok
   ray against WALL|GROUND (trees, rocks, crests, terrain block it), spread from `ctx.rng`, hit = `Car.onHit` with
   HitKind `"bullet"` (0.9 HP, side from the hit point, a 45 N*s nudge). `Car.gun` (`GunState`) holds the timing and
   turret yaw; numbers in `TUNING.weapons.gatling`, roll weight `[0.8, 1.2]`. Visible roof mounts: `carBody/mounts.ts`
   (Seeker tube, Tail-gunner tube pointing back, Darts triple tube, Hornet 6-cell box, gatling turret with spinning
   barrels and a muzzle flash), `mountPoints(spec)` in `carBody/profiles.ts`, driven by `Car.updateVisuals` from the
   loadout (also on replicas); the garage showroom never mounts anything. Effects: `effects/GunFx.ts` (pooled thin-instance
   tracers, sparks on cars, dust on ground, unlit). Online: rounds are not replicated; `CAR_FLAG_FIRING` / `AIMBACK` /
   `OVERHEAT` + `NetCar.gt` (aim target racer) and `gh` (heat %) let clients draw the turret, flash and tracers at the gun's
   rate, and one batched `bulletHit` event per snapshot (cap 24) draws sparks/dust. HUD: ammo in the roof slot label, a
   heat bar that flashes red with OVERHEAT. AI: `docs/AI.md` "Items". Scenarios: `weapons:gatling*`, `unit: gatling *`,
   `ai:` pack use and `perf:` with a gatling on every bot.
4. **Bumper shields (done).** Ram plate (front) and Rear guard (rear), both passive (`button: "none"`): 60 shield HP over
   a 120 degree sector (front +-60 of 0, rear +-60 of 180), 25 s life (`TUNING.weapons.items.ramplate/rearguard.shield`).
   Hits go through the existing `loadoutAbsorb` hook (missiles, rockets, bullets and crash damage by contact angle) before
   HP and part damage; a shield at 0 HP breaks, at 0 s falls off (`tickItems`, `Car.expireShield`). The same pickup again
   refreshes HP and life (`canAccept` is true while a shield is below full HP or life); the Rear guard shares the rear
   slot with Flares. Ramming (`weapons/ram.ts`, `Car.ram` via `CarHealth.impact`'s redirect): a car-to-car crash whose
   strongest contact is inside the plate's sector moves `TUNING.weapons.ram.damageShare` (0.7) of its HP onto the other car
   and shoves it `ram.impulse` N*s (3500); the rest hits the plate. Walls and scenery are not rams. Roll weights ramplate
   [0.3, 0.6], rearguard [0.7, 0.3] (leaders favour the guard, the back of the pack the plate; the first draft [0.6, 1.2] /
   [1.4, 0.6] made shields a quarter of all rolls and tipped the 8-bot pack races' pile-up and item checks). Visuals `vehicle/carBody/bumpers.ts` (browser only; intact and dented variants swapped
   below 50% HP, an unlit flash shell, `Particles.shieldBurst` debris on a break). Protocol (still v5): the `ld` rear entry
   carries a shield's HP (Flares keep charges, the front always carries HP); NetEvents `shieldHit` / `shieldBreak`
   `{ car, slot, tick }` (a break event is also sent when the life runs out); a replica counts a shield's remaining seconds
   down itself. HUD: FRONT/REAR slots show the name, an HP bar and the seconds left; the damage diagram outlines the
   front/rear bumper while a shield is mounted (cyan, yellow below half, red below a quarter). AI: `docs/AI.md` "Items".
   Scenarios: `weapons:ramplate*`, `weapons:rearguard*`, `weapons:shieldExpires`, `unit: weapons bumper shields`.
5. **Deployables (done).** Oil, Spikes, Barrier, Mine: rear slot, Secondary fire, 1 charge, dropped behind the car
   (`weapons/deploy.ts` `dropPoint`: behind the rear mount by `dropBackM`, on the ground), numbers in
   `TUNING.weapons.{oil,spikes,barrier,mine,hazards}`, roll weights oil [1.2, 0.5], spikes [1.0, 0.5], barrier [0.8, 0.4], mine
   [0.8, 0.4]. `race/GroundHazards.ts` (pure): the hazard list (cap 24, oldest out), tested after the physics step against
   each car's four wheel contacts (the ray hits of the step, swept from the previous contact so a fast car cannot skip the 0.6 m
   strip), an owner is spared for `ownerGraceS` (1.5 s). **Oil**: a 6 m disc that spreads in over 0.3 s and lasts 18 s; a wheel
   inside gets `oilGripMul` 0.25 on lateral grip and mu, per wheel and per tick (computed after one step, used by the next:
   `Car.oil` -> `RaycastVehicle.update(..., gripMul)`). Spec addition: the same multiplier also scales that wheel's drive and
   brake force (without it a one-sided slick barely yaws the car: lateral forces alone cancel out). Measured on the oval at
   about 30 m/s: a one-sided slick kicks a straight car by 0.015 rad of heading and changes the yaw rate by 0.16 rad/s when
   turning, all four wheels by 0.26 rad/s and 0.013 rad of slip: noticeable, not a spin (the disc is crossed in 0.2 s).
   **Spikes**: 5 x 0.6 m across the heading, 15 s or 3 different cars (the strip goes 1 s after the third); the first contact
   of each wheel per car gives +45 on that wheel's part damage and 3 HP (`Car.puncture`). **Barrier** (`weapons/Barrier.ts`):
   2.5 x 0.9 x 0.8 m, 400 kg, a dynamic Havok body in the new `CollisionGroup.PROP` (collides with cars, ground, walls and
   other props, never with wheel rays; the ground, wall and obstacle shapes now also list PROP in their collide masks), normal
   crash damage (a 38 m/s hit costs about 17 HP; the block weighs a third of a car, so it is shoved far rather than a wall),
   20 s ttl, removed below the ground or beyond `maxOffRoadM` of the road, at most 8 alive. **Mine**: armed after 1 s,
   triggers within 2.5 m of a car centre (owner after the grace), explodes through `blast.ts` like a smaller Seeker (25 HP,
   knock-up, splash on the others), 30 s. Visuals (`effects/HazardFx.ts`, browser only, StandardMaterial with vertex colours, no
   new PBR variants): a terrain-draped oil decal that spreads and fades, a spike bar with cones, a jersey-block barrier with
   orange bands, a mine with a blinking lamp (faster when armed); `Particles.deployPuff`, `punctureBurst`. Protocol (still v5):
   `NetSnapshot.hazards: NetHazard[]` `{ id, k, p, yaw, ttl?, ag?, q? }` every snapshot (statics plus the barrier pose with its
   quaternion, interpolated by `Interpolator.blendHazards`), NetEvents `deploy { car, k }` and `puncture { car, wheel }`, the
   mine reuses `explosion`; `NetClient` drops malformed hazards. HUD: OIL / SPIKES / BARRIER / MINE in the rear slot, minimap
   marks (oil black, spikes grey, barrier white, mine red). AI: `docs/AI.md` "Deployables". Scenarios: `weapons:oilSpinsCar`,
   `oilOwnerGrace`, `spikesPuncture`, `barrierBlocks`, `barrierDespawns`, `mineTriggers`, `hazardsExpire`, all deployables in
   `weapons:determinismAll`; `unit: hazards ...`, `unit: bot hazard awareness`; `ai:` drop / avoid / barrier lap.
6. **Balance and polish (done).**
   - **Roll weights** (`TUNING.weapons.roll`, `rollShares` in `weapons/rollWeights.ts`): defensive = rearguard, flares, oil,
     spikes, barrier, mine, tail-gunner; offensive = missile, hornet, gatling, darts, ramplate. Final weights (leader, last):
     missile [1.075, 1.425], darts [1, 1], tailgunner [0.75, 0.45], hornet [0.825, 1.275], flares [1.075, 0.825],
     gatling [1, 1.2], ramplate [0.725, 0.975], rearguard [1.2, 0.8], oil [0.875, 0.625], spikes [0.7, 0.5],
     barrier [0.487, 0.463], mine [0.475, 0.425] (v7: every row pulled halfway toward its mean, the older rows were
     missile [0.9, 1.6], tailgunner [0.9, 0.3], hornet [0.6, 1.5], rearguard [1.4, 0.6], ...; the shields went back up from [0.3, 0.6] / [0.7, 0.3] once the pack checks stopped depending on one seed). v7 adds the **Boost** [0.6, 1.0] as a third, utility group (`UTILITY_ITEMS`), outside both shares. Share of
     rolls in an 8-car race (`unit: weapons roll shares` holds the bands):

     | Position | Defensive | Offensive |
     |---|---|---|
     | Leader (1st) | 53.5% | 46.5% |
     | Mid-pack (4th/5th) | 45.8% | 54.2% |
     | Last (8th) | 37.8% | 62.2% |

     (v23 numbers: Smoke joined the defensive group, Chain shot and Grapple the offensive one, see "v23: Tether & Shadow"; the
     pre-v23 table was 54.6 / 48.0 / 41.0% defensive.)

     (Superseded: the Skyhammer now rolls at `[0.8, 0.8]` from 2nd place on, see "v26: Skyhammer" > Supply; shares with it: leader 53.5%
     defensive, last 63.8% offensive.) (first v26 numbers, the Skyhammer in the offensive group: leader 53.5 / 46.5, 4th 47.1 / 52.9, 5th 44.9 / 55.1, last 38.1 / 61.9%
     defensive / offensive, so the table above still holds. The Skyhammer's own weight is `[0, 0.2]`: 0% of the leader's rolls, 0.2% in
     2nd, 0.7% in 4th and 1.6% in last place. To keep the bands the last-place weights of the Seeker, Hornet and Gatling went from
     1.425 / 1.275 / 1.2 to 1.3 / 1.2 / 1.1.)

   - **Oil matters now:** radius 3.5 m (7 m across), `gripMul` 0.1 (superseded: split by axle, `gripMulFront` 0.35 / `gripMulRear` 0.06, see below), plus a per-wheel residual (`OilyTyres` in
     `race/GroundHazards.ts`, pure state: a wheel that was in the slick keeps `1 - (1 - gripMul) * level` of its grip, the level
     falls linearly to 0 over `residualS` = 1.2 s after leaving it, `clearOily` on a respawn). Measured at 30 m/s on the oval:
     a one-sided straight pass turns the car by 0.163 to 0.172 rad with no input (was 0.015 with the first slick); all four
     wheels in a turn leave the car 10.7 to 11.1 m off the control path with a heading about 0.25 rad off (yaw rate deviation
     0.31 to 0.59 rad/s). `weapons:oilSpinsCar` thresholds: straight kick > 0.15 rad, one-sided turn yaw dev > 0.25 and path
     dev > 5 m, all four yaw dev > 0.3, slip dev > 0.03, path dev > 8 m, heading dev > 0.2. A radius-4 slick blocked too much
     road in the pack races, hence 3.5.
   - **Barrier blocks now:** 1200 kg, friction 3, restitution 0.05, damping 3 / 4. A 38 m/s hit (throttle held) drops the car
     from about 40.6 to 18.2 m/s at the impact (a 55% loss), costs about 55 HP (a wall hit at that speed would wreck, the
     range check is 15..75 HP) and the block is shoved about 12.8 m in 4 s (the check allows at most 20 m).
     `weapons:barrierBlocks` asserts min speed < 55% of the entry speed, damage 15..75, shove 1..20 m.
   - **Balance** (`balance:` expected cost under fire, `carScenarios.damageSources`, `balanceMath.classAttackCost`): the
     damage sources per class are the Seeker (measured mean hit), darts, hornet, gatling bursts, mines, spikes, barrier and
     ram, weighted by their roll share over an 8-car field (about 4 attacks per lap). Expected lap seconds under fire
     (striker / bulwark / wasp / lance): oval 35.96 / 35.41 / 36.34 / 37.05, Pinewood 79.19 / 80.04 / 81.17 / 79.78, canyon
     81.32 / 82.23 / 84.48 / 80.72 (every spread inside 5%, no class dominates). Cost per attack (s): 29.89 / 26.83 / 27.11 /
     31.12; chip damage (gatling, darts, hornet, spikes, mines) is 82.6% / 64.3% / 90.5% / 83.4% of the HP pool; a gatling
     burst takes 15.1% / 11.9% / 16.3% / 15.3%: the Bulwark shrugs chip damage off, the Lance fears the gatling. Class changes in
     `TUNING.carClasses`: bulwark `maxHealth` 120 -> 112, `armor` 0.9, `partResist` 0.75; wasp `maxHealth` 76 -> 84,
     `armor` 0.88, `partResist` 1.1; lance `maxHealth` 97 -> 103, `armor` 1.25 -> 1.05, `partResist` 1.0 (effective HP
     124 / 100 / 95 / 98 for bulwark / striker / wasp / lance). The saved scenarios `class-roster`, `class-ram` and online
     `class-mixed` follow the new pools.
   - **Pack checks no longer depend on one seed.** A jam is at least 3 racers below 20 km/h continuously for longer than
     `JAM_CONFIG.maxS` (8 s), not counting the 3 s after a weapon hit on any of them (`debug/jamTracker.ts`, `unit: pack
     jam metric`). It runs on several grid seeds per map; the old "cars below 20 km/h at one instant" metric stays in the no-items
     control. A guard proves the metric still catches a genuinely stuck pack (a wall of barriers across the road: a 37.1 s
     jam). In the suite (seeds 4242 / 3 / 4 per map) the longest jam is 0 s on the oval and canyon, 1.3 / 1.5 / 6.5 s on Pinewood
     (the old instant count there: 4 / 3 / 4 cars against a limit of 2, which is what failed on seed 3; seed 4's 6.5 s is
     queued cars shoving a wedged car, see `docs/AI.md` known limits; a wider sample of 26 races also had Pinewood seed 2 at 2.9 s). Real AI bugs fixed on the way (`Tactics`): a stale
     `pullCap` after a despawned barrier left a bot crawling at 8 km/h; a bot standing inside a freshly dropped slick
     emergency-braked to a stop (`hardSep`: only hard obstacles trigger an emergency); `Recovery` idle detection keeps counting
     through a shove smaller than `idleBumpM`; bots do not drop a barrier a racer on the line could not react to
     (`deployBarrierReactS`). A wreck within 5 s of a weapon hit counts as a weapon wreck.
   - **Online:** the shield's remaining seconds are now on the wire (`NetCar.sl`, tenths of a second `[front, rear]`, present
     while a shield is mounted; a replica takes it over and counts down from it only when absent), so a refresh at full
     HP updates the client HUD timer. Netsim scenarios `gatling-replicated`, `shield-replicated`, `shield-refresh-replicated`,
     `hazards-replicated` (the bot clients' `NetProbe` gained `eventsSeen`, `replicaHp/Flags/Loadout/ShieldLeft/Heat/
     Firing/GunTarget`, `replicaHazards`, `replicaBarrierMoveM`; a scenario's `gridSeed` now pins the online grid too).
     Open item (d): `class-mixed` is a start-contact flake of the random grid (lance at 47 and 67 km/h after 6 s in two of 12
     runs, 105 to 122 km/h otherwise); the scenario now pins `gridSeed` 2 (5 reruns at 118 to 120 km/h).
   - **perf:** a new case with 8 bots, gatlings refilled, 10 live ground hazards and 3 barriers on Pinewood for 20 s:
     0.029 ms mean per bot per tick (p99 0.18 ms; limit 1 ms), whole sim tick 0.47 ms mean (budget 16.7 ms).
   - **Docs:** `docs/PLAN.md` tick order rewritten to what `RaceSession.tick` does, `docs/AI.md`, CLAUDE.md status.

## Item rows (docs/PLAN-v3-maps.md WP2)

- **Density:** besides single boxes, maps place `itemRows` (3-5 boxes across the road, `TUNING.pickup.rowSpacing` 3.2 m
  apart), about one row every 350-450 m. A row is expanded into `track.pickupSpots`, so bots, the protocol
  (`pickups: boolean[]`) and the minimap see a flat list. Per map (boxes incl. ramp air boxes, WP7 count):

  | Map | Lap | Rows | Singles | Air boxes | Boxes | Row spacing |
  |---|---|---|---|---|---|---|
  | Test oval | 1.0 km | 0 | 1 | 0 | 1 | (slice scenarios count the single box) |
  | Pinewood Ridge | 3.1 km | 7 | 5 | 1 | 31 (was 3) | ~350-450 m |
  | Sunset Canyon | 3.5 km | 8 | 3 | 1 | 34 (was 3) | ~350-450 m |
  | Canal Quarter | 2.3 km | 7 | 1 (fountain loop) | 1 (drawbridge) | 29 | ~230-430 m (mean 330); 3 boxes at 2.8 m in the alleys, 5 on the quay |
  | Skyline Loop | 2.9 km | 8 | 0 | 1 (kicker) | 31 | ~300-450 m; 3 in the spiral and zig-zag, 5 on the expressway |
- **One item per pass:** a car straddling two boxes of a row overlaps both triggers; after a pickup the same car takes
  no other box for `TUNING.pickup.rowLockout` (0.8 s), so one pass through a row gives one item.
- **Bots:** `Combat` treats spots within `TUNING.ai.combat.rowTieM` (4 m) along the road as one row and keeps the box
  nearest its current aim, so it takes the cheapest box and does not flip sides. Boxes in bends tighter than
  `boxCurvature` are still skipped (a bot driving its line through such a row usually takes one anyway).
- **Balance run** (8 AI bots, 3 laps; `ai: pack race`, seeds 4242 / 3 / 4). Before the rows (seed 4242): Pinewood 6
  items picked, 1 wreck; Canyon 7 picked, 1 wreck. With the rows:

  | Map | Items picked | Shots fired | Wrecks (weapon) | Car-contact wrecks |
  |---|---|---|---|---|
  | Pinewood Ridge | 29 / 40 / 28 | 33 / 48 / 28 | 5 / 4 / 4 | 0 |
  | Sunset Canyon | 28 / 33 / 36 | 23 / 49 / 48 | 5 / 6 / 4 | 0 |

  Wrecks went from about 1 to about 5 per race (0.6 per car per race), all from weapons. Most of the damage is Gatling
  rounds and Darts/Hornet rockets, not the Seeker. `TUNING.weapons` is unchanged, for two reasons. The `balance:`
  expected-cost model was designed for about 4 attacks per car per lap, and the rows bring the bots to about 1.5, so
  the old 3-box maps were item-starved against the design. Also, two candidate tunes did not move wrecks beyond the
  race-to-race noise: weight moved from the Seeker to Darts (share-neutral; it also breaks `unit: weapons item roll`,
  which keeps Darts flat), and Gatling 0.9 -> 0.6, Darts 15 -> 11, Hornet 7 -> 5 HP (6 / 7 and 4 / 5 wrecks on two
  seeds). Next levers if playtests find races too wreck-heavy: `TUNING.pickup.respawnTime` (4 s), then Gatling damage.
- **WP7 re-measure with the city maps** (same suite, seeds 4242 / 3 / 4): wrecks per race Pinewood 4 / 6 / 2, Canyon
  6 / 6 / 4, Canal Quarter 4 / 4 / 4, Skyline Loop 6 / 3 / 7, car-contact wrecks 0 everywhere; items picked 19-37 and
  shots 22-61 per race on every map. The city rows give the same wreck rate as the open maps (mean 4.7 per race, ~0.6
  per car), so `TUNING.weapons` stays unchanged.

## Decisions

- **Item boxes only.** Every weapon and addon is a random item from a box on the track; no garage loadout.
- **Two item buttons:** Primary fire (roof weapon) and Secondary fire (rear item), plus Look back as the aim
  modifier for roof weapons that can fire backward.
- **Full loadout:** (v7) a full loadout takes a box and swaps one item; the box only passes a car when every item is capped.

## Weapons v7 step 1: seeds, repeats, flatter rolls, replacement

- **Seed per race:** `RaceSessionOptions.rngSeed` (default `TUNING.sim.rngSeed`). The browser App passes a fresh seed per race and per
  in-place restart (`restartInPlace(seed)`), the online server one per race (`ServerRaceOptions.rngSeed`); sim, sandbox scenarios
  and netsim keep the constant (netsim replays pass the server race's seed).
- **Repeat avoidance:** `Car.recentRolls` (last 2 rolls, newest first, reset on restart, kept over a respawn); weight x
  `TUNING.weapons.repeatPenalty` [0.25, 0.6].
- **Replacement:** empty mounts come first (0.26): while any mount is empty, `rollItem` rolls only items for the empty
  mounts (`pickupFactor` 0 for a top-up or a replacement then). With every mount filled it rolls over the whole roster: a
  top-up weight x 1, a different item in that mount weight x `TUNING.weapons.replaceWeight` (0.5), the same item at its cap 0. `pickUpItem` (`pickups/ItemTypes.ts`) adds or swaps with
  the pure `replaceItem` (`weapons/loadout.ts`): a replaced gatling is reset, a replaced shield drops as debris (`expireShield`), a replaced Grapple's throw ends at the next item tick (cable let go, bolt gone).
  The HUD tags the mount SWAPPED for 0.9 s. Checks: `unit: weapons replace and repeats`, `fullLoadoutSwapsAtBox`.
- **Own hazards:** they can hit their owner 1.5 s after the drop.

## Weapons v7 step 6: repair kits

Separate from item boxes (`docs/PLAN-v7-weapons-tweaks.md` section 6): single pickups, no mount, no roll.

- **Map data:** `MapDefinition.repairKits?: TrackPlacement[]` (`Track.repairKitSpots`). Oval 1, Pinewood 2, Canyon 2,
  Canal Quarter 2, Skyline Loop 2 (and the city dev maps 1), by hand, 2-4 m off the racing line, never in an item row, a
  ramp flight zone or on a boost pad. `unit: repair kit placement`: at least 300 m of track between kits, 25 m from any
  box, 20 m from any pad, clear of every flight zone, on the road with room.
- **Effect:** `CarHealth.repairKit()` (pure): HP to the class maximum and every part to 0 (`Car.repairKit()` then refreshes
  `handlingMods`). Oily tyres, shields, loadout, ramp/knock grace and the stuck timer are untouched. A wrecked car (or one at
  0 HP, which wrecks next tick) cannot take it, and a car with full HP and no part damage drives through and the kit stays
  (`needsRepair`).
- **Pickup:** `pickups/RepairKit.ts`, a trigger volume like `PickupBox` (also takes effect on the next tick when a car is
  hurt while sitting in it); respawn `TUNING.repair.respawnS` = 45 s. The mesh is procedural (white case, green band and
  wrench emblem, a green glow column and ground ring, bobbing; one shared material set, brighter on night maps). Headless
  builds no mesh.
- **Feedback:** the HUD damage diagram flashes green and "+REPAIR" floats up beside it (`Hud.repairFlash`), `repairKit` cue
  (`audio/sfx/recipes/car.ts`: ratchet clicks, then a two-note chime), `Particles.repairBurst`.
- **AI:** `Combat` wants a kit when HP < `kitHpFrac` (50%) or a part >= `kitPartBad` (60%); the detour grows with
  the damage (`repairNeed`, `kitDetourM`), the race leader only takes one within `kitLeaderDetourM` of its line.
- **Online:** snapshot `repairs: boolean[]` next to `pickups`, `repair` event (racer index) for the presentation; no version
  bump of its own (v6 comes with the Boost item).
- **Checks:** `unit: car classes` (the `repairKit()` maths), `unit: repair kit placement`, `repair:` scenarios (a hurt car
  comes out at full HP with zero part damage, the kit hides and respawns after 45 s; full HP drives through; a wrecked car
  cannot take it; hurt inside the volume), `ai: a hurt bot detours to a repair kit`.

## Working notes

- Work happens on branch `weapons-v3` (not merged, not pushed), one commit per phase: implementation brief to a cheaper
  subagent, then the lead reviews the diff, runs the checks, verifies on WebGPU in the browser and commits.
- Testing by script in a hidden/background browser pane: the game runs at ~2–30 FPS there, so hold synthetic key presses
  for at least 300 ms.
- `npm run sim` memory: Babylon unregisters observers on dispose through `setTimeout(0)`, which keeps disposed scenes
  alive until the event loop runs. A headless `RaceSession.create` now yields once first, so the sim's peak memory is
  ~1.3 GB instead of running out of heap at 4 GB. Any new headless loop that creates many scenes without
  `RaceSession.create` must yield the same way.

## Weapons v7, steps 2-3: explosion push and oil spin (`docs/PLAN-v7-weapons-tweaks.md`)

- **Blast impulses** (N*s, share up): Seeker 13500 (0.4), Tail-gunner 11000 (0.38), Darts 4500 (0.2), Mine 10000 (0.45),
  Hornet 1100; was 9000 (0.55), 7500 (0.5), 2700, 6500 (0.55), 600. The shove acts at the blast point's side and end but at the
  centre-of-mass height, the lift at the centre (`Car.applyHit`): an impulse above the COM rolled fast cars over once it was
  this strong. `BlastSpec.spin` (Seeker 1600, Tail-gunner 1300, Mine 1500, Darts 450 N*m*s, `blastSpinShare` by hit angle)
  swings the nose into the blast side, tail out. Side Seeker hit at 100 km/h: 6.9 m sideways in 1 s before, 9.1 m now.
- **Knock slide** (`TUNING.damage.knock`): a missile-kind hit drops the lateral grip of all tyres to `gripMul` 0.3, recovering
  linearly over `gripRecoverS` 0.7 s (counted on the ground); rocket-kind hits (darts, hornet) 0.55 over 0.35 s. It is a separate
  `RaycastVehicle.knockGrip` factor (lateral grip and mu only, not drive or brake). It also stops the high-speed roll-overs.
  `knock.crashFactor` 0.1 -> 0.05 (the landing after a harder throw is not a second crash). The missile knock-up height
  (`cars:` table) is now about half (0.76 m Striker) because the blast shoves more than it lifts.
- **Oil**: `oil.gripMulFront` 0.35 / `gripMulRear` 0.06 (wheels 0, 1 front; 2, 3 rear; `oilGripMul`), and a steering yaw
  torque `steer x spinGain (14 rad/s^2) x speedFactor x oilyLevel` (`RaycastVehicle`; `spinResidual` 0.5 after leaving the
  slick; reversing flips it). While the mean oily level is above `driftCapOff` 0.5 the powerslide model is off. Through a slick at
  120 km/h with 0.25 steer the car turns 143 deg in 2 s (37 deg before); with no steer it holds its line.

## v7: Boost (rear item)

`boost`: rear mount, Secondary fire, **hold to burn, release to save**. Meta `{ slot: "rear", button: "secondary", charges: 30,
maxCharges: 45 }`: charges are fuel in 0.1 s units (3 s per pickup, 4.5 s at most). `weapons/boostItem.ts`: while the button is
held (press and hold both) the car's `boostTimeLeft` is kept at its full-force plateau (`spec.boostFadeTime`), so the force and
the speed cap are the pad's (`spec.boostForce`, `boostMaxSpeedKmh`, engine damage as today), and fuel goes down by `dt`
(`item.charges` is a float; the slot clears at 0). On release the boost runs on for `TUNING.weapons.boost.holdTail` (0.15 s) only. A
replaced Boost (a box rolled another rear item) simply stops. Roll row `boost: [0.6, 1.0]` (catch-up item), group `UTILITY_ITEMS`.
HUD: icon, fuel bar on the rear mount, seconds left in its label, prompt "HOLD". Online: fuel travels in `ld` (rounded up), protocol v6.
Checks: `unit: boost item fuel`, `weapons:boostHoldAndSave`, `ai:` boost burst in a pack race.

## v15: hit attribution, damage numbers and stats (`docs/PLAN-v15-nametags-damage-numbers.md`)

Every health loss is recorded once, in `CarHealth` (`vehicle/Damage.ts`): a pooled `DamageEvent { source, item?, lost,
absorbed, kind, wrecked }`, drained per tick by `RaceSession.drainDamage()` into the `DamageLedger` (`race/DamageLedger.ts`),
the HUD numbers and the online `dmg` events. Who is credited:

- Seeker / Tail-gunner / Hornet / Darts: the shooter (`detonate`'s `BlastSpec.source`, default the owner).
- Mine: the car that dropped it (even long after), not the struck car `detonate` gets as "owner". Your own mine after
  the owner grace: source = target, counted as damage taken (`selfDamage`), never dealt.
- Gatling: the firing car. Ram plate: the rammer (the share it keeps is a plain crash on itself). Spikes: the dropper.
- Crashes, Barrier crashes, deep water: the world (`-1`). Drowning (ice holes) produces no event and no credit.
- Oil, Flares, Boost, Rear guard: no damage.

Ledger rules: dealt only racer -> other racer (dummies ignored), KO = the credited hit that wrecked the car, nothing
counts after a racer's own finish, repairs subtract nothing. Results: `Standing.stats`, `RaceResult.myStats` /
`mostDamage`; live: `RaceSession.liveDamage(racer)` (online from the snapshot `stats`, once a second). Damage taken is
never replicated during a race. Online (protocol v8): a `dmg` event goes only to the attacker and the victim;
bullet / crash / water events are summed per snapshot (`server/dmgEvents.ts`).

## v22: weapons punch (`docs/PLAN-v22-weapons-punch.md`)

- **Damage:** Seeker 45 (was 35), Tail-gunner 38, Mine 40, Darts 22, Hornet 10, Gatling 1.4 / round, Spikes 6 HP / wheel, ram
  `damageMul` 3.0 / `impulse` 6000, `parts.missileGain` 1.6. Every class wrecks in three Seekers (the Bulwark took four).
- **Splash damage:** `BlastSpec.splashHp` (Seeker / Tail-gunner 0.4, Mine 0.5 of the direct hp, x the 1 - d / radius falloff),
  a "rocket"-kind hit credited to the shooter; shields intercept by sector (`splashHpAt` in `weapons/blast.ts`).
- **The throw hurts:** `damage.knock.crashFactor` 0.35 (was 0.05): a car blown into scenery loses HP, credited to the hitter
  under the weapon (`CarHealth.knockSource` / `knockItem`); a knocked car coming down on its roof or side pays `knock.roofHp`
  12 once (`roofLanding`). The crash limits still apply: one Seeker never wrecks a healthy car.
- **Flips:** `BlastSpec.roll` (Seeker 3000, Tail-gunner 2800, Mine 4400, Darts 500 N*m*s) about the car's own forward axis (side
  hit) or right axis (end hit), `blastRollShare`; shields soak it by their absorbed share. A Seeker side hit puts a Striker on
  its side or roof on ~42% of the hit angles, a mine flips most cars. Blasts push harder: Seeker 16500 N*s / 0.48 up, radius 10.
- **Wreck blast:** a wrecking car explodes (`damage.wreckBlast`: 7000 N*s, 7 m, 12 HP splash), credited to the KO; chain wrecks
  explode on the next tick. `damage.wreckSeconds` 2.0 (was 2.5). Full camera shake on a direct hit / own wreck.
- **Measured:** 8-bot pack races, 3.6 -> 7.3 wrecks per race and 0.2 -> 2.6 flips per race (table in the plan). Class pools:
  Bulwark 110 HP (118 since v28: a respawn in place makes a wreck cheaper; 114 since v29), Lance 104 HP, 100 HP with part damage x1.15 since v29 (balance: under fire).

## v23: Tether & Shadow (`docs/PLAN-v23-tether-shadow.md`)

Three items on two shared systems (tethers: `weapons/tether.ts` pure maths + `race/Tethers.ts` pool; concealment:
`weapons/concealment.ts`), roster 13 -> 16, and a third item button.

- **Front fire** (`InputState.front`): keyboard **F**, pad **LB**, touch **FRONT**. Primary is now E / Ctrl / pad X, Secondary
  Q / pad B. Passive front items (Ram plate) ignore it; the HUD front slot shows a prompt.
- **Tethers:** a spring-damper cable applied as forces at both ends (tension only, cap 24 kN, no Havok constraints), broken by
  tension (48 kN), an end's slip angle over 35 degrees (a drift cuts it), a blocked line of sight (anchors), a wreck / reset, or its
  time. A **slipping clutch** (`slipN`) lets the rope pay out above a set pull so a faster target tows the owner instead of snapping
  the line.
- **Roll weights** (leader, last): chainshot [0.55, 0.7], grapple [0.4, 0.65], smoke [0.85, 0.3]; Smoke counts as defensive, Chain shot
  and Grapple as offensive. Shares of rolls over 8 cars: leader 53.5% defensive, mid-pack 54.2% offensive, last 62.2% offensive (the
  table above).
- **Attribution (hit entry point `Car.applyHit` as always):** Grapple's ram (end of a harpoon reel-in), clothesline and bolt hit are
  credited to the owner (item `grapple`); a Chain shot wrap's HP (direct, pair and lying chain) is credited to the shooter (item
  `chainshot`; a lying chain's to whoever threw it); Smoke does no damage. Rear guard / Ram plate intercept the bolt and the chain by
  sector.

### Grapple (front, Front fire, 2 charges)

`weapons/grappleItem.ts`, `GrappleBolt.ts`, `grappleMath.ts`; `TUNING.weapons.grapple`. One item; the probe (cone and range) picks the
mode and the HUD slot shows it before the press. A charge goes at the press whatever happens.

- **Harpoon (a car within 60 m in a 25 degree half cone):** a steered bolt (90 m/s, turns 0.9 rad/s, hit radius 1.7 m) hooks the car; the cable pulls both cars 9 kN (clutch at 7 kN), TTL 5 s. Holding Front reels in at 14 m/s (a tap reels at least 1.2 s);
  the reel stops at a **6 m bumper gap** (the draft), release keeps your speed. A line that ends with you within 11 m of the target is a
  small ram (7 HP, credited to you). Bolt hp 3 against a shield. Counter: drift (cuts at 35 degrees), Rear guard / Ram plate (the bolt
  is blocked), Flares clear the aim, Smoke hides the car (no probe through it).
- **Anchor (no car, a solid obstacle 4-30 m, 100 degree half cone):** the bolt (170 m/s) hooks it, the rope is 12-30 m, 3 s, break slip
  75 degrees; hold Front to swing round it without braking, release to fly off along the tangent. A car that drives through the live
  cable is clotheslined (8 HP, credited to the owner) and the cable breaks. Misjudged, the swing is a normal wall crash.
- **Miss:** the bolt flies 60 m at 90 m/s and nothing hooks.
- **Bots:** harpoon a car 20-60 m ahead on a straight, swing at listed anchor corners (`ai/GrappleCorners.ts`), break a harpoon on
  themselves by drifting after a skill delay (`docs/AI.md`).

### Chain shot (roof, Primary, 2 charges)

Details in the next section. Counter: dodge the unguided throw, drift to cut the pair tether, Rear guard / Ram plate by sector;
Flares and Smoke do nothing to it. Online it replicates `NetCar.wr` (the wrap), the `chains` list and `chainWrap` events.

### Smoke (rear, Secondary, fuel 30 = 3 s, max 45)

`weapons/smokeItem.ts` (fuel like the Boost), clouds in `weapons/concealment.ts`; `TUNING.weapons.smoke`. A press drops a burst at once
(radius 12 m: one burst covers the whole road width, dense opaque puffs; 6 s, 15 fuel: two per pickup); holding on past 0.2 s lays a trail of 5 m puffs (4 s each, 10 fuel/s, 0.25 s apart);
release keeps the fuel. No damage. A target in enough smoke (density 0.35, or 0.65 of the way occluded) cannot be locked; a homing
missile whose target stays hidden 0.2 s loses its lock; the Gatling's auto-aim and the Grapple probe skip it; bots read cars through
smoke late and noisy. The view through smoke gets a grey screen veil (`effects/SmokeVeil.ts`), your own cloud included when you Look back
(your forward view is clear for 1.5 s after a drop); the minimap and nametags hide cars in it. Counter: drive round it (bots slow into
fresh smoke). Synergy: oil / mines dropped inside it, night maps.

### Chain shot details (`docs/PLAN-v23-tether-shadow.md` 3.2)

Roof item, Primary, 2 charges (`TUNING.weapons.chainshot`, `weapons/chainshot.ts` maths, `weapons/ChainWeights.ts` the projectile
and the chain lying on the road). Two iron weights on a chain (`spanM` 5.0 m, was 3.5 before v27) spin flat across the flight and fly unguided along the
nose at 85 m/s (backward with Look back, like Darts), 150 m of range, a little gravity drop, skimming 0.45 m over the ground. Each tick
the span's sweep is tested against every car's footprint (an oriented rectangle, +-1.3 m of height; was 1.15): flares and smoke do nothing.

- **One car in the span: WRAP.** `Car.applyWrap`: 10 HP through `applyHit` (kind `bullet`, item `chainshot`, credited to the shooter;
  Rear guard / Ram plate intercept by the sector the chain came from, and a fully blocked hit wraps nothing), then
  `CarHealth.startWrap` (state in `CarState.hp` `wrapLeft` / `wrapSteer` / `wrapGrip`): for 1.5 s the steering is clamped to +-0.15
  and the lateral grip is x0.6; 30 HP of part damage on the two rear wheels; a car that was powersliding gets a yaw impulse in its
  drift direction and spins out (slip 66 degrees against 52 for the same drift).
- **Two cars in the span: PAIR.** Both are wrapped lightly (0.8 s, steer +-0.5, grip x0.8, 4 HP each) and tied with a `"chain"`
  tether (`race/Tethers.ts`: hooks on the facing flanks, rest length the distance clamped to 4-6 m, stiff 14 kN/m, 3 s, owner = the
  shooter, breaks at 35 degrees of slip: a drift is the counterplay).
- **Scenery or the end of the range:** the chain lies on the road for 4 s (`LyingChain`, at most 8 in the world) and wraps the first
  car whose centre comes within 2.4 m (was 1.9; 0.6 s, steer +-0.4, grip x0.75, 2 HP, from below: no shield sector); the shooter's own car is
  free to cross it for the first second.
- **Presentation (browser):** a pooled chain visual (`MissileVisual` kind `chainshot`), chain links round the rear wheels of a wrapped
  car (`effects/ChainWrapFx.ts`, thin instances sized for every car, warmed before the race), sparks, a whirling whoosh loop on the
  projectile and a clank on the wrap (`chainWhirl`, `chainClank` cues).
- **Online (protocol v10):** the projectile (kind `chainshot`) goes through the generic list; a wrapped car carries `NetCar.wr`
  (seconds left, steer clamp, grip: replicas draw the links, near cars in the prediction steer by it), lying chains travel in the snapshot
  `chains` list, the pair rope in `tethers` (kind `chain`), the strike as a `chainWrap` event. The own press predicts the chain's flight.
- **Checks:** `npm run sim -- chainshot` (`unit:` span / wrap / pair rope / roll bands, 16 scenarios), `-- weapons`, `-- ai`; netsim `chainNet`.


### Booster: the homing missiles accelerate (`weapons/boosterFlight.ts`)

At a constant 85 m/s a Seeker gained only ~130 m on a car at top speed (53 m/s) in its whole life, the Hornet ~77 m: both far less than
their lock range. Now they launch at that speed, the booster lights, and they accelerate to a limit; `rangeM` of flight ends them (no blast).

| Missile | Launch | Booster after | Acceleration | Top speed | Range |
| --- | --- | --- | --- | --- | --- |
| Seeker, Tail-gunner | 85 m/s | 0.3 s | 40 m/s² | 150 m/s | 400 m |
| Hornet | 75 m/s | 0.25 s | 40 m/s² | 130 m/s | 300 m |

- A car at top speed is caught from the full lock range; one that burns a Boost can still outrun a Seeker locked at the edge of it.
- The turn rate grows with the speed (same turning circle), so does the terrain look-ahead. `lifetime` stays as a backstop.
- The nozzle flame and trail grow and the motor winds up when the booster lights. An online client's predicted shot flies the same curve.
- Darts (140 m/s, unguided) and the Skyhammer (its own flight, no range limit) are unchanged.
- Checks: `unit: weapons booster flight`, `weapons:seekerCatchesFastCar`.

### v27: lock ranges, dumb fire, wider chain (`docs/PLAN-v27-weapons-balance.md`)

- **Lock ranges** (one query, `weapons/locks.ts`, shared by the weapons, the bots and the HUD): Seeker front 200 m (was 150, cone 35
  unchanged); rear lock (Look back Seeker, Tail-gunner, rear Hornet) 220 m / 50 degrees (was 120 / 40); Hornet front 140 m (was 100).
  (The reach is now set by the booster, next section.)
- **Dumb fire:** a homing missile with no target (a press with no lock, or a lock cleared by Flares / smoke) flies straight along its
  launch heading (x/z never change) and holds `flyHeight` over the TERRAIN (`weapons/dumbFire.ts`, `TUNING.missile.dumbFire`: descent
  capped at 0.25 so a bridge edge is not a dive into the valley, climb at 0.6). It leaves along the owner's nose pitch (clamped), so a
  shot up a hill clears the road ahead. Locked, a missile measures the ground under it the same way (until v0.62.5
  a locked Seeker / Tail-gunner took y = 0 for the ground and blew up at the launch where the road runs lower). Checks: `unit:
  weapons dumb fire height hold`, `weapons:dumbFireSlopePinewood / Skyline / Rear / AfterFlares` (250 m, 0.4-2 m over the road, < 1 degree), `weapons:lockedBelowZero`.
- **Arming** (`armTime`) is for scenery and the ground only: a homing missile hits a car from its first tick, never its owner
  (`weapons:homingPointBlank`, `weapons:homingPastNeighbour`).
- **Chain shot:** `spanM` 5.0, `heightWindowM` 1.3, lying `radiusM` 2.4. The balance model has no Chain shot source, so `hp` (10) and the
  wrap time (1.5 s) are unchanged. Presentation: a `chainLaunch` cue (low thump, link rattle, whoosh), a louder `chainWhirl`, a heavier
  `chainClank`, bigger lighter weights and a faint spin disc the width of the span, a dust puff at the launch.
- **Grapple look:** a barbed harpoon (`buildGrappleMeshes`) on a cable from the launcher (`TetherFx` flight cable), no exhaust, no trail, no
  night launch flash (NightLights skips `grapple` and `chainshot`).
- **Explosions (presentation only, never in the sim or the server):** every blast (Seeker, Tail-gunner, Hornet, Darts, mine, wreck,
  Skyhammer) adds one big opaque black smoke cloud (`boomBlack`: a single CPU particle with a billowy texture, drawn after the grey smoke, a round soft silhouette; the aerial-perspective post-process
  gets each live cloud as a soft sphere, `setAtmosphereClouds`, and blends toward the haze at the cloud's distance by its coverage, so the
  cloud is not hazed like the sky behind it and has no hard edge); a blast on a car starts its cloud (90%) and debris (50%) with the struck car's velocity, the cloud then drags to a hang, so a hit at
  speed is not left behind the camera, visual debris (`effects/Debris.ts` + pure
  `debrisMath.ts`: thin-instanced chunks with a ballistic step, ground bounce and a shared smoke trail), a shock shell and a ground dust
  ring, and a distance-scaled camera shake. Small blasts keep a floor (`violentScale`: Hornet 0.3 -> 0.69). Low preset and touch halve the
  counts. The black smoke is cosmetic: it does NOT block locks, bots or the view the way the Smoke item does.

### v23 checks

`unit:` tether (spring, breaks, reel, clutch, sag, swing, anchor search), grapple, chainshot, concealment (volumes, lock skip, smoke
item, veil), v23 wire / replica pools; scenarios `tether:`, `smoke:`, `chainshot:`, `grapple:`; netsim `tetherNet`, `smokeNet`,
`grappleNet`, `chainNet`.

### Explosion flash (`effects/blastFlash.ts`)

Every explosion goes off with a white-hot pop (~0.1 s) that falls into an orange glow: one pure curve for the light on the
surroundings (`NightLights` at night, peak `NL.blastPeak`, reach ~60-135 m; the pooled `explosionLight` of `Particles` by day) and an HDR
sprite at the blast (`GunFx.blast`, the muzzle flash's billboards). Strength and length follow `fxScale`. No light is added: the
pools are the same. Check: `unit: explosion flash`.

## v26: Skyhammer (`docs/PLAN-v26-skyhammer.md`)

The 17th item and the first one aimed at a place in the race, not at a car in front of you: a rare roof missile that stops the
leader. Roof mount, **Primary fire**, 1 charge (`TUNING.weapons.items.skyhammer`, flight numbers in `TUNING.weapons.skyhammer`).

- **Target:** the best-placed other racer still racing (not finished, retired, wrecked or a parked dummy), picked at the press
  (`weapons/Skyhammer.ts` `pickSkyTarget`). A lead change in flight does not retarget. Fired by the leader, it takes 2nd place.
- **Flight (`weapons/SkyMissile.ts`, pure `weapons/skyFlight.ts`):** kinematic like the Seeker. Climb 0.7 s straight up 70 m,
  cruise on a high arc (at least 140 m/s, raised to distance / 4 s; never under 2 s), dive from 60 m straight down at 70 m/s. The dive
  tracks the target's x/z (up to 60 m/s), so steering does not dodge it. About 3.5 to 6 s from the press to the impact.
- **Locks:** Flares and Smoke clear the lock like for any homing projectile: it keeps its last aim point and falls there. A target
  that is wrecked, reset or moves over 15 m in one tick loses the lock too.
- **Cover (`weapons/cover.ts`, `BlastSpec.los`):** downward rays on `CollisionGroup.WALL | GROUND_QUERY`. The missile's dive is tested
  against the world, so it bursts on a tunnel mountain or a deck above the car. The blast skips every car without a clear ray from the
  blast point. A target with `track.inTunnel` over 0.5 is never hit, whatever the colliders say. Covered: the Frostline tunnel, the
  street under Skyline's expressway, Pinewood under the bridge crossover (a car on the deck is hit). Not covered: tree canopy, lamp
  posts, a kicker in flight, a building beside the road.
- **The hit:** the Seeker's 45 HP, with a blast of its own (2026-12; before, the Seeker's numbers): impulse x1.3 (`impulseK`), radius 18 m
  (`blastRadius`, the Seeker's 10), `splashFactor` 0.75, `splashHp` 0.6 (a car 6 m away loses ~18 HP, was ~7). The blast is placed
  under the car with `upFraction` 0.75 (the plan said 0.85, which nearly wrecked a Wasp at 120 km/h; the Seeker's is 0.48), the mine's
  roll 4400, no spin. The horizontal part of the push is opposite the target's travel direction. Measured throw heights, parked:
  Striker 6.4 m (Seeker 1.6), Bulwark 4.2, Wasp 10.1, Lance 7.6. Every class keeps at least 5 HP at 0 / 80 / 120 / 160 km/h. The landing HP
  (`crashFactor`, `roofHp`) is credited to the shooter under item `skyhammer`. On Frostline's ice it breaks the ice like a Seeker: a
  leader over the hole is "drowned".
- **Shields:** `HitSpec.fromAbove`: the direct hit skips the bumper shield sectors, so Rear guard and Ram plate do not stop it.
  Splash on neighbours is a normal sector hit. The shooter is immune to its own blast.
- **Refusals:** no target ("noTarget") or the shooter under cover ("covered"): nothing fires and the charge stays. The HUD flashes
  NO TARGET / NO SKY.
- **Supply:** roll weight `[0.8, 0.8]`: the same at every position and about the mean of the other 16 items (~0.78), so a non-leader
  rolls it like any average item (~6% of rolls into an empty mount). The leader never rolls it and nobody does below 2 racers
  (`weapons/rollWeights.ts` `LEADER_NEVER_ROLLS`, applied inside `rollWeight`, so `rollShares` sees it too). Measured over 3 grid seeds of
  an 8-bot 3-lap race (`scripts/probes/aiSky.ts`): Pinewood 10.0 launches per race (6-15), Frostline 3.7 (2-6); about 80% are aimed at
  the leader and about 80% hit. **Supply cooldown:** after any launch no item box gives a
  Skyhammer to anyone for `TUNING.weapons.skyhammer.rollCooldownS` (20 s; `RaceSession.skyhammerLockS`, `GameContext.skyhammerLaunched`,
  read by `rollItem`; server-side online, a refused press does not start it, a Skyhammer already mounted stays usable). With it:
  Pinewood 5.0 launches per race, Frostline 4.0 (the numbers before are without the cooldown). (Until 0.29.0's review the weight was `[0, 0.2]`: 0.5 to 0.7 launches per race.) The last car's
  offensive share is 63.8% with it, so that band in the `unit:` roll checks is 57-65%.
- **Look and sound (`effects/SkyReticle.ts`, `weapons/MissileVisual.ts`):** a procedural top-attack missile with a heavy smoke trail, a
  vertical launch tube on the roof mount, an HUD icon, the red `▲ INCOMING` warning for the target from launch to impact (a green `SAFE`
  while its car is under cover), a ground reticle under the aim point (a pool of 2, about the last 0.5 s of the cruise through the
  dive), the biggest explosion in the game (`fxScale` 2.6: three stacked bursts, `Particles.boom`, more and bigger debris, a wider shock
  shell, light and camera shake, a deeper boom), a dust ring on the blast, and the cues `skyhammerLaunch` (heard by the whole field), `skyhammerWhistle`, `skyhammerRefuse`.
- **Bots (`docs/AI.md`):** they fire it. Hard and expert hold it while the target is or will be covered (`ai/coverMap.ts`, covered arc
  ranges built at load), up to a cap. A targeted bot answers with Flares, else Smoke, a little late on easy.
- **Online (protocol v11):** the item id in `ld`, projectile kind `skyhammer` with `NetProjectile.a` (the aim point), owner `o` and
  target `t`. The press is predicted (flash, cue, a climbing visual until the server's projectile takes over, and the refusals). The
  throw is a teleport-sized correction for the victim, like a v22 flip. `dmg` events carry their item as an
  additive `i` (index in `ITEM_IDS`), for every weapon.
- **Checks:** `npm run sim` `unit:` skyhammer suites (flight, cover, roll, presentation, wire, AI cover map), `skyhammer:` scenarios,
  `ai:` sky scenarios, `tutorial:`; `npm run netsim` `skyhammerNet`, `skyhammerBots`.

## v28: spawn protection (`docs/PLAN-v28-respawn.md`)

For `TUNING.respawn.protectS` (2 s) after a **wreck** respawn (not after a Reset) a car is protected: every hit entry point
(`CarHealth.applyHit`, `puncture`, `impact`) removes nothing and records an `immune` damage event (no credit, no KO, shown as a grey
IMMUNE number; online `dmg.im`). No knock, blast shove, spin or tumble, no chain wrap, no tether attach, no oil residual or spike
puncture, no ice fall-through. Homing locks, the Skyhammer pick and the gatling auto-aim do not pick a protected car as a new target
(a missile already locked keeps flying and bursts harmlessly). Car-to-car and car-to-world contacts still push.

## v31: world hazards (`docs/PLAN-v31-maps.md`)

- A train, aircraft, bascule leaf, crane container or falling boulder that touches a car above `TUNING.world.lethalSpeedMs`
  (8 m/s relative) deals `TUNING.world.killHp`: a wreck whatever the armour. `HitKind` "world" skips shield sectors; spawn
  protection still saves the car (it is pushed, not wrecked). Ledger kind "world" (`DMG_KINDS`); a chasm fall is "fell".
- **Credit:** a scheduled hazard credits nobody. A blast within `rockfall.blastRadiusM` (28 m) of a `triggerByBlast` cliff starts a
  fall credited to the shooter (`FallPlan.owner`, `worldHit.o`), so a boulder wreck counts as the shooter's KO. Blasts (45 HP by
  default) and gatling rounds (6 HP) damage a resting boulder (150 HP) until it shatters. A zone can be re-triggered after
  `retriggerS` (25 s).
- Mandatory-jump run-ups refuse deployable drops (the drop point slides forward) and carry no item rows.
- The `balance:` under-fire model counts Seeker hits per minute (`MODEL_HITS_PER_MIN` 3, `src/debug/carScenarios.ts`), not per lap,
  so a 6-minute lap takes five times the fire of a 75 s one and every menu map weighs the same in the class order.
