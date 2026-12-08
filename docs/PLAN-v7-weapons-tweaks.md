# Plan v7: weapons tweaks (done)

Six changes, ordered so each one lands with `npm run sim` green before the next starts. All numbers go in
`config/tuning.ts`. The values given here are starting points, to be tuned in play.

| # | Change | Size | Risk |
|---|--------|------|------|
| 1 | Item rolls feel random, and a pickup can replace the current item | M | AI detours, the `weapons:` roll bands |
| 2 | Explosions push harder | S | `cars:` knock-up table, `balance:` |
| 3 | Oil spins the car | S-M | `handling:` / `ai:` recovery |
| 4 | Spikes and mines easier to see | S | WebGPU varyings (new materials) |
| 5 | Boost as a rear item | M | new `ItemId` on the wire, AI usage |
| 6 | Repair kits on the map (full repair) | M | map data, wire state, AI detours |

---

## 1. Item rolls that feel random, and pickups that replace

**Why it feels like "always the same items":** `RaceSession.rngFn = mulberry32(TUNING.sim.rngSeed)`, and restart
reseeds it with the same constant (`RaceSession.ts:210`, `:1978`). Every race rolls the same sequence of items in the same
order. The position weights (`TUNING.weapons.roll`) then make the same few items dominate for a given place in the race.

**Changes:**
- **Seed per race.** Add `SessionOptions.rngSeed?: number`. The browser App passes a fresh seed for each race and each
  restart (`Math.random()` is used only in the App, never in gameplay code). The server picks one per race. The sim,
  sandbox scenarios and netsim keep `TUNING.sim.rngSeed`, so they stay deterministic. Sandbox scenarios can pin a seed.
- **Avoid repeats.** Keep the last 2 items each car rolled (`Car.recentRolls`, plain data, reset on respawn or restart).
  Weight multipliers: `TUNING.weapons.repeatPenalty: [0.25, 0.6]` for the last roll and the one before it.
- **Flatter position bias.** Pull each `roll` row toward the mean, for example halfway (leader ~55% defensive, last car
  ~60% offensive). Update the bands in the `unitChecksWeapons` roll check and the table in docs/WEAPONS.md.
- **A pickup can replace the current item.** `rollItem` rolls over the whole roster, not only the items that fit:
  - empty slot: full weight;
  - same item mounted below its cap: full weight (top-up);
  - **a different item in that slot: weight × `TUNING.weapons.replaceWeight` (0.5)**. *Decided: half chance.* When rolled, it replaces the old
    item (new `replaceItem(loadout, id)` in `loadout.ts`);
  - same item at its cap: 0.
  - So a full loadout no longer drives through a box. `canAcceptAny` is only false when every item is capped.
- **Edge cases when an item is replaced:** a gatling being fired calls `resetGun`. A shield goes through the shield
  drop path (`expireShield` debris) but its absorb state is not kept. A Boost being burned stops (see 5). The HUD shows a
  short "SWAPPED" flash on that mount.
- **AI (`ai/Combat.ts` item detours):** bots now go for a box even with a full loadout, but at lower value (scaled by the
  share of slots that are empty). Update docs/AI.md.
- **Online:** loadout replication (`ld`) already carries any change. Nothing to add to the protocol.
- **Checks:** `unit:` `replaceItem` (shield, gatling, same item at cap), the repeat penalty, and seeded variety (with
  different seeds, the first-roll distribution over 200 seeds is close to the weights). `weapons:` a full loadout picks
  up a box and swaps one item.

## 2. Explosions push harder

Today a direct Seeker hit is 9000 N·s with `upFraction` 0.55, so most of the energy goes into knocking the car up. The
tyres then kill the sideways part within a few ticks.

- **Stronger impulses, aimed more sideways:** Seeker 9000 → 13500 (`upFraction` 0.55 → 0.4); Tail-gunner
  7500 → 11000 (0.5 → 0.38); Darts 2700 → 4500 (0.2); Mine 6500 → 10000 (0.55 → 0.45); Hornet 600 → 1100. Splash
  factors stay the same, so the splash grows with the hit.
- **Spin:** a new optional `BlastSpec.spin` (N·m·s), applied as an angular impulse around world up. Its sign comes from
  which side the blast is on (`hitAngle`), and it is larger for hits on the side or rear corner. It yaws the car instead
  of only throwing it up. Seeker 2200, Tail-gunner 1800, Mine 2000, Darts 600.
- **Knock slide:** this is the real lever. During the existing knock grace (`hp.startKnock`, also started for
  `rocket` hits but shorter), the lateral grip multiplier drops to `TUNING.damage.knock.gripMul` (0.3) and recovers
  linearly over `gripRecoverS` (0.7 s). It feeds `RaycastVehicle.update`'s `gripMul`, multiplied with oil. The push then
  carries the car across the road.
- **Feel:** chase-camera shake scaled by the impulse (`CarCamera`), and the impact sound volume scaled the same way.
- **Checks:** update the per-class "missile knock-up (m)" numbers in the `cars:` table (`tuning.ts:256`). New
  `weapons:` scenario: a Seeker hit on a car at 100 km/h moves it ≥ X m sideways within 1 s (today about Y m; measure
  first). Run `balance:`: the expected-cost model reads these impulses, so retune the class armour if a class goes out of
  its band.

## 3. Oil makes the car spin

Today a wheel in oil gets `gripMul` 0.1 for both lateral grip and mu. All four wheels lose grip equally, so the car mostly
slides straight on.

- **Split front and rear:** `oil.gripMulFront` 0.35 and `oil.gripMulRear` 0.06 (`OilyTyres.multiplier(w)` picks by
  wheel). The rear then lets go first, which gives oversteer.
- **Amplified steering yaw:** a new `oil.spinGain`. While any wheel is oily (sum of `OilyTyres.level`), add a yaw torque
  of `steer × spinGain × speedFactor × oilyLevel`, in the direction the player steers (sign from steer and from forward
  or reverse). Give the residual a little `oil.spinResidual` too, so the spin continues just after leaving the slick.
  With no steer input, a small yaw kick from the current yaw rate still unsettles the car.
- **Drift cap:** the powerslide model (`vehicle/driftModel.ts`) caps rotation rate and angle. Skip both caps while
  `oilyLevel > 0.5`, so the spin is not clamped back into a neat drift.
- **AI:** recovery already handles spins and wrong way. Check that `ai:` recovery passes and that bots counter-steer
  instead of feeding the spin (`HumanModel`: counter-steer input on oil with skill-based lag).
- **Checks:** `unit:` the `OilyTyres` front/rear multipliers. `weapons:` scenario: drive through oil at 120 km/h while
  holding a light left steer, and assert a yaw change of ≥ 120° within 2 s (today: measure). The same pass with no steer
  stays under ~45°, so the car is still controllable when driven straight.

## 4. Spikes and mines easier to see

`effects/HazardFx.ts` today: a 4 cm dark bar with small steel cones, and a 0.62 m dark disc with a 14 cm lamp.

- **Spikes:** a thicker base (8 cm) in hazard yellow with black chevrons (procedural dynamic texture, no new file). The
  cones are 50% taller (0.33 m) in bright steel with a light emissive on the edges. Add a short emissive warning strip
  along both long edges that pulses slowly. At night, more emissive (`setNight`, like the pickup boxes).
- **Mines:** a larger disc (0.62 → 0.9 m) in a red/black body, the lamp at 0.25 m with stronger emissive so bloom picks
  it up, plus a flat **ground ring decal** at the trigger radius (2.5 m). The ring is faint while the mine arms and red,
  pulsing with the blink once it is armed. That shows the danger zone, not only the object.
- **Both:** a small particle puff and a "clank" when it is dropped (the deploy event already exists), so the chaser sees
  it land.
- **WebGPU:** use `StandardMaterial` with emissive and a texture, no new plugins. Test on WebGPU and read the first
  validation warnings (16-varying limit). Check draw calls: build each kind once and instance it, as today.
- **Checks:** a screenshot comparison at 30 m, day map and Skyline night. No sim changes (presentation only).

## 5. New rear item: Boost

- **Item:** `boost` in `ITEM_IDS`, rear mount, Secondary fire. Meta: `{ slot: "rear", button: "secondary", charges: 30,
  maxCharges: 45 }`. Charges are fuel in 0.1 s units: 3 s per pickup, 4.5 s at most.
- **Behaviour (`weapons/boostItem.ts`, decided: hold to burn):** **hold** Secondary to burn fuel, release to save the rest. `onPress` and
  `onHold` set `vehicle.boostTimeLeft = max(current, TUNING.weapons.boost.holdTail)` (0.15 s, so it does not stutter)
  and burn fuel by `dt`. It uses the same force and speed cap as the pad (`spec.boostForce`, `boostMaxSpeedKmh`), with
  engine damage applied as today. An optional `forceMul` (1.0) can tone it down later. The slot clears at 0 fuel. The
  boosting flag, FOV, motion blur, sound and replicas all work already, because they read `boosting`.
- **Roll:** `boost: [0.4, 1.2]` (catch-up item, mostly for the back of the pack). Add a third `UTILITY_ITEMS` group to
  `rollWeights.ts` so the defensive/offensive shares stay meaningful. Update the unit check and docs/WEAPONS.md.
- **HUD:** an SVG icon in `ui/hud/icons/`, and a fuel bar on the rear mount (the gatling charges bar can be reused).
  The prompt is "HOLD".
- **AI:** burn on straights. Start when the speed profile has no braking zone within ~`boostClearM` (120 m) and the car is
  below the boost cap. Stop before a braking zone. Also burn after a recovery or a wreck respawn. Save 1 s for a
  last-lap finish when leading. Add to docs/AI.md.
- **Online:** item ids are validated against `ITEM_IDS` (`protocol.ts:176`, `server/validate.ts`). An older client would
  reject `boost`, so bump the protocol to **v6**. Fuel travels as `ld` charges, so nothing else changes.
- **Checks:** `unit:` meta and roll row (the existing "every item has a def and a roll row" check covers it), and fuel
  burn per tick. `weapons:` scenario: hold for 1 s → about 2 s left, top speed above `maxSpeedKmh`, release keeps the
  fuel. `ai:` a bot with a Boost uses it on a straight within a lap. `perf:` unchanged.

## 6. Repair kits on the map

Separate from item boxes: rare, single pickups (never in rows) that heal on contact and do not take a mount.

- **Map data:** `MapDefinition.repairKits?: TrackPlacement[]`, placed by hand. Oval 1, Pinewood 2, Canyon 2, Canal 2,
  Skyline 2. Put them slightly off the racing line (a choice that costs time), never in a row, never in an air box or
  flight zone (reuse the `rampFlight` zone test). Unit check: at least 300 m of track between kits and at least 25 m from
  any item box.
- **Effect (`CarHealth.repairKit()`, pure): a full repair.** HP back to the class maximum and every part's damage to 0
  (the existing `repairAll()` plus the health reset, without the rest of `reset()`). Handling follows (`handlingMods`).
  Oily tyres, shields, the loadout and the stuck timer are not touched. *Decided: full repair.*
- **Pickup (`pickups/RepairKit.ts`):** a trigger volume like `PickupBox`, with its own mesh: a squat white and green
  case with a wrench emblem (original, **not** a red cross, which is a protected emblem). It bobs and glows green. Respawn
  `repair.respawnS` (45 s, against 4 s for item boxes; longer than first planned because a kit now fully repairs). A car at full HP and no part damage drives through and the kit
  stays. A wrecked car cannot take it.
- **Feedback:** a green flash on the HUD damage diagram, "+REPAIR" text, a synthesised ratchet/chime cue in `audio/sfx`,
  and a particle burst.
- **AI:** detour for a kit when HP < 50% or a part is badly damaged (value grows with damage). Leaders take it only when
  it is close to their line. Add it to `Combat` item detours and to docs/AI.md.
- **Online:** snapshot `repairs: boolean[]` next to `pickups` (map order) and a `repair` event (car id) for the
  presentation. Part of the v6 bump in step 5.
- **Prefetch:** no file assets (procedural mesh), so `mapAssets.ts` does not change.
- **Checks:** `unit:` the `repairKit()` maths (full HP, every part at 0, a wrecked car cannot take it) and kit spacing per map. A scenario: a damaged
  car drives through and it comes out at full HP with no part damage, the kit hides, then respawns after 45 s; a full-HP car
  drives through and the kit stays. `ai:` a damaged bot detours to a kit. `EXPECTED_PLACEMENT` changes only if a kit
  location moves scenery (it should not).

---

## Order and finishing

1. Step 1 first: the seed fix alone may already fix most of the "same items" feeling.
2. Steps 2 and 3 (physics feel), tuned in play together, because both touch `gripMul`.
3. Step 4 (visual only).
4. Steps 5 and 6 together, because they share the protocol v6 bump.
5. Finally: `npm run sim`, `npm run netsim`, `npm run lint`, the browser on WebGPU (console clean, screenshots of the
   new hazards, kits and boost HUD), docs/WEAPONS.md and docs/AI.md updated, and the CLAUDE.md status lines (item
   count 12 → 13, repair kits, "a full loadout drives through a box" removed).
