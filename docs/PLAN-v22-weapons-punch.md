# PLAN v22: weapons punch (more wrecks, bigger throws, real flips)

Status: proposal. Goal: weapon hits should *feel* decisive. A Seeker should send a car flying and sometimes onto its roof,
a pack hit should hurt everyone near it, and wrecks should happen about twice as often as today. This is not a sim.

## 1. Where we are (measured / read from `config/tuning.ts`)

| Weapon | HP (direct) | Impulse N*s (up share) | Spin N*m*s | Splash |
|---|---|---|---|---|
| Seeker | 35 (`damage.missileDamage`) | 13500 (0.40) | 1600 | 8 m, x0.5, **push only, 0 HP** |
| Tail-gunner | 30 | 11000 (0.38) | 1300 | 8 m, x0.5, push only |
| Mine | 25 | 10000 (0.45) | 1500 | 6 m, x0.45, push only |
| Darts (x3) | 15 each | 4500 (0.2) | 450 | 3 m, x0.3 |
| Hornet (x6) | 7 each | 1100 (0.1) | 0 | 3 m, x0.3 |
| Gatling | 0.9 / round, 20 rds/s (18 HP/s) | 45 | 0 | - |
| Ram plate | 0.7 x crash HP x 2.3 | 3500 (0.1) | 0 | - |
| Spikes | 3 HP + 45 wheel part / wheel | - | - | - |

Why it feels weak:

1. **Three Seekers to wreck** a Striker, four for a Bulwark (enforced by `cars:` `missiles to wreck: bulwark >= 4`). With
   repair kits fully healing, few cars ever reach 0.
2. **Splash does no damage.** `blast.ts detonate()` only shoves the non-struck cars. A Seeker into a pack moves three
   cars and hurts one.
3. **Being thrown is free.** While the knock grace runs (`damage.knock`, up to 3 s) crash damage is x0.05, so a car blown
   into a tree, a wall or onto its roof loses ~nothing. The best follow-up of a hit (the scenery) is switched off.
4. **Cars cannot flip from a blast by design.** `Car.applyHit` applies the shove at centre-of-mass height and the lift at
   the COM: no roll torque at all. The knock slide (`gripMul` 0.3) was also added in v7 partly to *stop* tyre-trip
   roll-overs. Result: knock-up 0.49-1.2 m, the car lands flat and keeps going.
5. **Wrecks are quiet.** No blast on wreck, so a wreck never causes a second one.
6. Measured rate (WEAPONS.md, WP7): ~4.7 wrecks per 8-car race (~0.6 per car), nearly all from chip damage
   (Gatling, Darts, Hornet), not the Seeker.

Target: **~9-10 wrecks per 8-car race (~1.2 per car)**, a visible share of them from Seeker / Mine throws into scenery or
onto the roof, and a side Seeker hit at speed that rolls the car about half the time (by hit angle, deterministic).

## 2. Proposed changes

### WP1: damage numbers (tuning only)

| Key | Now | Proposed | Effect |
|---|---|---|---|
| `damage.missileDamage` (Seeker) | 35 | **45** | Striker/Wasp/Lance: 3 -> 3 hits but 2 + any chip; with WP2 splash/crash often 2 |
| `weapons.tailgunner.hp` | 30 | **38** | keeps ~0.85x the Seeker |
| `weapons.mine.hp` | 25 | **40** | mines are rare and hard to land: reward them |
| `weapons.darts.hp` | 15 | **18** | full volley 54 |
| `weapons.hornet.hp` | 7 | **8** | full swarm on one car 48 |
| `weapons.gatling.hp` | 0.9 | **1.1** | 22 HP/s, ~66 HP until overheat if every round hits |
| `weapons.ram.damageMul` / `impulse` | 2.3 / 3500 | **3.0 / 6000** | a ram at 14 m/s ~32 HP and a real shove |
| `weapons.spikes.hpPerWheel` | 3 | **6** | |
| `damage.parts.missileGain` | 1.4 | **1.6** | hits break handling sooner (smoke, pull) |

Class pools stay; the `cars:` rule becomes `missiles to wreck: bulwark >= 3` (Bulwark eff. HP 124: 3 Seekers),
`lance <= striker` kept.

### WP2: splash damage and "thrown into things" damage (small code)

- **Splash HP.** `BlastSpec.splashHp` (fraction of the direct hp, falloff like the impulse): Seeker / Tail-gunner 0.4,
  Mine 0.5, Darts / Hornet 0. In `detonate()` the splash branch calls `car.applyHit({ kind: "rocket", hp, ... source, item })`
  instead of a bare `applyImpulse`, so shields intercept by sector, the ledger credits the shooter and online `dmg`
  events flow unchanged. Seeker splash at 4 m from the centre: 45 x 0.4 x 0.5 = 9 HP.
- **Knock crash damage.** `damage.knock.crashFactor` 0.05 -> **0.35**, and knock crashes are credited to the hitter:
  `CarHealth` keeps `knockSource` / `knockItem` from `startKnock` and tags crash `DamageEvent`s inside the window with
  them (new ledger item `"knockCrash"` counted under the weapon, so a Seeker-into-tree KO is the shooter's KO). The crash
  limits (`crash.maxHp` 55 per window, `softFloorHp`) still apply, so a throw alone never one-shots a healthy car.
- **Roof landing.** A knocked car that touches down with `up.y < 0` (roof or side) takes a flat **12 HP** once per knock
  (`damage.knock.roofHp`), credited as above. Pure check, `unit:` suite.

### WP3: bigger throws and real flips (tuning + small code)

| Key | Now | Proposed |
|---|---|---|
| `missile.explosionImpulse` | 13500 | **16500** |
| `missile.upFraction` | 0.40 | **0.48** |
| `missile.splashFactor` / `explosionRadius` | 0.5 / 8 | **0.65 / 10** |
| `missile.spin` | 1600 | **2000** |
| `tailgunner.impulse` / `upFraction` | 11000 / 0.38 | **13500 / 0.45** |
| `mine.impulse` / `upFraction` | 10000 / 0.45 | **14000 / 0.6** (mines throw *up*: the flip weapon) |
| `darts.impulse` | 4500 | **5500** |
| `damage.knock.gripMul` | 0.3 | **0.25** (longer slide across the road) |

**New: a deliberate roll impulse.** `BlastSpec.roll` (N*m*s about the car's own forward axis; pitch about its right
axis for front/rear hits), scaled by the hit angle with a `blastRollShare` next to `blastSpinShare`: full on a side hit,
pitch on an end hit, sign = away from the blast. This replaces the tyre-trip roll-overs v7 removed with one we control
per weapon and per class. Starting numbers (roll inertia of a Striker ~ m(w^2+h^2)/12 ~ 530 kg m^2; half a turn during a
~1 s throw needs ~3 rad/s, i.e. ~1600 N*m*s plus damping):

| Weapon | `roll` | intended result (Striker, side hit) |
|---|---|---|
| Seeker | 1500 | onto its side or roof about half the time (depends on angle / speed) |
| Tail-gunner | 1200 | lifts two wheels, sometimes over |
| Mine | 2200 (pitch-biased) | flips end over end or onto the roof most of the time |
| Darts | 250 | a wobble |

Classes: roll scales with the body's inertia automatically (Bulwark rolls least, Wasp most), matching the knock-up order.
Add an optional per-class `damage.rollResist` only if the `balance:` model needs it.

Flip consequences already exist and stay: in-air levelling is off during the knock (the tumble stays), the car is
righted after `flipRecoverTime` 1.2 s when still. With WP2 the roof landing costs 12 HP. Keep 1.2 s: the lost time plus
HP is the punishment; longer just feels stuck.

### WP4: wrecks that cause wrecks (small code + FX)

- **Wreck blast.** When a car wrecks it detonates a small blast at its position (`TUNING.damage.wreckBlast`:
  impulse 7000, up 0.5, radius 7, splash x1, hp 12 to others, roll 600, credited to whoever got the KO). Chain reactions
  in packs, Burnout style. Reuses `detonate()` with `owner` = the wrecked car (owner immunity already holds).
- **Faster back in:** `damage.wreckSeconds` 2.5 -> **2.0**, so twice the wrecks does not mean twice the waiting.
- **Feel:** bigger camera shake on a direct hit / own wreck (`CarCamera.shake` amount by impulse), a short slow-mo-free
  "hit stop" is *not* proposed (breaks determinism / online). Explosion `fxScale` +20% for Seeker / Mine.

## 3. Verification

- `npm run sim -- cars`: new knock-up bands (expect ~+30%), new rows "missile roll (deg)" and "mine flip", order
  wasp > striker > bulwark kept; `missiles to wreck` rules as in WP1.
- `npm run sim -- weapons`: a side Seeker at 100 km/h ends with `upY < 0.3` in a band of hit angles; splash damage on a
  bystander is credited to the shooter; a Seeker throw into a wall is a shooter KO; roof landing costs `roofHp` once;
  wreck blast hurts neighbours and not the wrecked car; the Darts nudge test (`not wrecked or flipped`) still passes.
- `unit:` `blastRollShare`, splash falloff, roof-landing check, knock-source attribution in `DamageLedger`.
- `npm run sim -- ai` (pack races, 3 seeds per map): wrecks per race 9-10 (record the table in WEAPONS.md like WP7),
  bots still recover from flips (`Recovery` flipSeconds 2) and finish; `balance:` expected-cost model re-run with the
  new hp (spreads <= 6%; adjust class `armor` if Lance falls out).
- `npm run netsim`: a server-side flip is a large own-car correction; check `predictNet` / `reseedTiltRad` snaps once
  and does not stutter, and `damageNet` credits splash / knock-crash / wreck-blast damage.
- Browser: Pinewood with 7 expert bots, play a few races; it should feel loud without being a lottery (a healthy car
  still survives one Seeker, flips are a ~50% side-hit outcome, not every hit).

Version: minor bump (player-visible gameplay change).

## 4. Order

WP1 (numbers) -> measure -> WP2 (splash + knock crash) -> WP3 (roll) -> measure -> WP4 -> measure. Item supply (`pickup.respawnTime`) and repair kits stay as they are.
Each step keeps `npm run sim` green; tune against the wrecks-per-race table rather than by feel alone.
