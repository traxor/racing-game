# Plan v37: four more car classes, liveries and upgrades

Status: WP1-WP4 done (v0.46.0, PR #49); WP5 done in v0.47.0 without body kits and underglow (paint finishes, procedural liveries,
rims, tint, a look per class, a Customize screen; plus driver avatars); WP6 open. Decisions taken with the owner on 2026-12-18:

- **Classes:** add all four: Pickup truck, Muscle car, Interceptor sedan, Panel van (8 classes in all).
- **Upgrades:** unlock progression: currency earned in races buys real stat upgrades (tyres, engine, nitro, suspension).
- **Nitro:** no new mechanic. The nitro upgrade tunes the existing Boost item and boost pads.
- **Decals:** preset procedural liveries coloured by the player, no image uploads and no free decal editor.

- **Upgrades online:** a lobby setting "Upgrades: on / stock", default **stock** (see "Upgrades online" at the end).

## Why this is several PRs

A class is "data" (CLAUDE.md), but in practice every class touches about 15 places, and every one is checked by the sim:

| Place | What a new class needs |
|---|---|
| `vehicle/CarClass.ts` `CAR_CLASSES` | the id (also the online `isCarClassId` validation) |
| `config/tuning.ts` `carClasses` | handling, gearbox, ice / wet / off-road, boost, damage pool |
| `vehicle/carBody/profiles.ts` | body profile, `mountPoints`, `weaponPlacement` |
| `vehicle/carBody/damageParts.ts` | part table (hang / crack / gone levels) for the v35 damage |
| `audio/engine/profiles.ts` `ENGINE_PROFILES` | engine voice |
| `ai/driftTable.ts` | regenerated with `node scripts/tune-drift.mjs` |
| `TUNING.ai.classGrip` | measured skidpad grip |
| `effects/debrisMath.ts`, `partDebrisMath.ts`, `race/Autopilot.ts` | per-class numbers |
| `ui/menu/menuLogic.ts` `CAR_CLASS_INFO`, garage view | name, tagline, card; the class picker must fit 8 |
| `race/botField` | bots draw from the new classes |
| `npm run sim -- balance` | clean-lap spread <= 5 % per map, under fire <= 6 %, no class dominating |

`PROTOCOL_VERSION` goes up once (WP1): an older client cannot read the new class ids.

## Classes

Roles today: Striker all-rounder, Bulwark tank, Wasp light off-roader, Lance fast and fragile. Each new class gets
a handling identity plus one small **perk**, kept in `TUNING.carClasses.<id>.perk` so that `balance:` can price it.

| Class (working name) | Role | Handling | Perk |
|---|---|---|---|
| **Hauler** (pickup truck) | utility brawler | high ride, long soft travel, best off-road of the heavy cars (between Bulwark and Wasp), loose rear | +1 charge on deployables (Oil, Spikes, Mine, Barrier); the rear item sits visibly in the open bed |
| **Torque** (muscle car) | drift specialist | fastest launch, weakest grip, the largest and easiest powerslide | a short push on a clean drift exit (`driftModel` exit, a fraction of `boostForce`) |
| **Interceptor** (sedan) | hunter | stable, quick, average everywhere | **Takedown** (decided; replaces "Ram plate and Grapple pulls x1.2"): every wreck it is credited with (the kill feed / ledger KO rule, `resolveKill`) repairs 25 HP (capped at the class max; part damage unchanged; no Boost refill: decided). Server-authoritative; online it rides the existing health / loadout replication. HUD: "+25 TAKEDOWN" in the repair style. |
| **Courier** (panel van) | mobile fortress | slow, tall, a higher roll-over risk when thrown | the biggest HP pool; Gatling +30% rounds (80 -> 104, top-up cap 120 -> 156) and Hornet +1 micro-missile (7 instead of 6) (decided; replaces "Smoke lasts 1.5x") |

Perks for the original four (decided), in the same `perk` entry:

| Class | Perk |
|---|---|
| **Striker** | Boost fuel +20% (3 s -> 3.6 s) |
| **Bulwark** | Rear guard shields 60 -> 80 HP |
| **Wasp** | Flares and Smoke +1 charge |
| **Lance** | spawn protection 3 s instead of 2 s (wreck respawn only; Reset still has none) |

All eight perks land together, then `balance:` prices them and the handling numbers are adjusted if a class leaves the
5% clean-lap spread or starts to dominate another.

Names are placeholders: original, no brands.

Body work:

- Torque, Interceptor and Courier fit the existing closed-body generator (body + greenhouse tables). Courier is a
  greenhouse running the full length with no rear side glass; Interceptor is a three-box with a boot lid.
- **Hauler needs new geometry:** the generator only builds a closed shell. Add an optional `bed` to `CarProfile`
  (the cabin ends mid-car; bed floor, side walls and a tailgate), its damage parts (tailgate, bed sides) and a
  `deck` weapon mount inside the bed. This is the largest single piece of art work in the plan.

## Liveries and looks

A per-player `CarLook` replaces the plain `color` in `UserSettings`, `hello` / `car` and `LobbyPlayer` (the server
validates and clamps every field; bots draw one from their seed):

- `paint`: any linear colour (the picker is free: the protocol already carries a clamped triple) + `finish`:
  gloss / metallic / pearl / matte / satin (metallic, roughness and flake values of `CarPaintPlugin`).
- `secondary`: a second colour, used by two-tone and the livery.
- `livery`: none / two-tone roof / two-tone lower / twin stripes / side stripe / checker / camo / hex / race number
  roundel (+ `number` 0..99). Drawn procedurally in `CarPaintPlugin` from the model-space position.
  **WebGPU risk:** the PBR + CSM + SSAO pipeline sits near the 16 inter-stage varyings. First task of WP5: check
  whether the model-space position is already available in the fragment stage or can be rebuilt from the world
  position with a per-car uniform (no new varying). One material over the limit blacks out the frame.
- `kit`: rear (wing / big wing / ducktail / roof spoiler: the `aero.rear.kind` enum exists), front (none / push bar /
  aux lights), mud flaps, roof scoop: the profile `accents` already exist as optional parts. The v35 damage part
  table must follow every kit choice.
- `wheels`: spoke style (count, twin, centre nut: profile `wheel.spokes`), rim colour and finish, caliper colour.
- `tint`: window tint (glass albedo), `underglow`: colour, night maps only (no new light: an emissive strip).

Cosmetics are free (no currency) and never change handling, HP or hits.

## Upgrades (progression)

**Parts** (per class, each 3 stages above stock):

| Part | What a stage changes |
|---|---|
| Tyres | grip (`frontMu` / `rearMu` / grip), wet and ice factors |
| Engine | `engineForce`, top speed |
| Nitro | Boost item fuel (3 s -> up to 4 s) and boost pad force / boost top speed |
| Suspension | spring / damper, off-road factor, landing damage grace |

**Spec:** generalise `CarAssist` (expert bots already carry per-racer multipliers) into a `CarTune` resolved by
`resolveCarSpec(id, tune)`, one cached spec per (class, stages), so spec-keyed caches stay bounded. A full set of
stage 3 parts is capped at about the expert assist (5 % top speed, 6 % engine, 3 % grip), so it never outclasses
the game's own top bots. Nitro adds `boostItem` fuel, which is not in `CarAssist` today.

**Currency** (working name "cash"), earned at the end of every finished race: position, damage dealt, KOs,
clean laps; the tutorial and the sandbox pay nothing. Proposed pacing: about 4 races per stage, about 40 races to
max one class. Stored locally (`app/Progress.ts`, a new localStorage key next to `UserSettings`, versioned).

**Bots:** difficulty picks the bots' upgrade stages (easy stock .. expert all stage 3, on top of today's
assist where that stays inside the cap), so a maxed player still meets matched opposition.

**Checks:** `balance:` runs stock and all-stage-3 (the spread must hold at both); a `unit:` suite for the tune
resolver, cost table and earnings; `cars:` checks each stage moves its stat the right way.

## Work packages

1. **WP1 class plumbing:** 8 ids, `Record<CarClassId, ...>` tables, garage picker for 8, bot field, protocol bump.
   Placeholder bodies reuse the nearest existing profile until WP2-WP4.
2. **WP2 Torque and Interceptor:** profiles, damage parts, engine voices, perks, drift tables, balance.
3. **WP3 Courier:** profile, damage parts, engine, perk, balance.
4. **WP4 Hauler:** the open bed in the body generator, damage parts, bed mount, perk, balance.
5. **WP5 looks:** `CarLook`, paint finishes, liveries (varyings check first), kits, wheels, tint, underglow, garage UI.
6. **WP6 upgrades:** `CarTune`, parts and stages, currency and earnings screen on results, garage Upgrades tab,
   bot stages, balance at both ends.

Each WP is its own PR and a **minor** version bump (player-visible).

## Upgrades online (decided)

Progress is stored locally and there are no accounts, so a client can claim any stage (edit localStorage).
The server can check that stages are in range but not that they were earned. Decision (2026-12-18): a host-only lobby
setting **"Upgrades: on / stock", default stock**. With stock every car runs the plain class spec; with "on" the server
accepts each client's stages, range-checked, and bots take their difficulty's stages. Fair by default, upgrades are
opt-in among friends. Server-side accounts that own the currency stay out of scope.
