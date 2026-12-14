# PLAN v27: weapons balance and explosions

Status: done (v0.30.0). Deviations: bot rear ranges 80 / 70 m (90 / 80 failed an 8-bot pack race on Frostline); Chain shot hp and wrap
time unchanged (the balance model has no Chain shot source); no scorch decal; no DUMB FIRE HUD note. Version bump: **minor** (player-visible changes to items and effects).

Five player requests:

1. **Chain shot** ("sling shot") feels weak: a wider hit, a launch sound with more punch, a clearer look.
2. **Homing missiles** (Seeker, Tail-gunner, Hornet) lock from further away, above all when fired backward.
3. A homing missile **with no target flies straight** along the launch heading.
4. The **Grapple bolt** looks like a missile (fire and smoke trail). It should look like a harpoon.
5. **Explosions** look much more violent: opaque black smoke thrown in all directions, plus flying debris.

Items 1-3 change gameplay numbers or flight, so they need `npm run sim` / `netsim` coverage and the balance checks. Items 4-5
only change visuals and audio (browser only, never in the sim or the server), so they need the perf / warm-up checks and WebGPU
testing.

---

## Current state (what the code does today)

| Area | Where | Now |
|---|---|---|
| Chain shot hit | `TUNING.weapons.chainshot.spanM` 3.5, `heightWindowM` 1.15; `weapons/chainshot.ts` sweeps the span (`spanHitsFootprint`, lateral test at line ~135: `spanM/2 + car width/2`) | Narrow: a car must be almost on the nose line. Lying chain `radiusM` 1.9 |
| Chain shot sound | `audio/RaceAudio.ts` ~1056: `case "chainshot": break; // the whirl loop is its sound` | **No launch cue at all**, only the `chainWhirl` loop (gain 0.7) and `chainClank` on a wrap |
| Chain shot look | `MissileVisual.ts` `buildChainMeshes`: two 0.34 m dark spheres and thin 7 cm links, `trail: 0`, near-black body | Hard to see in flight, against asphalt and at night |
| Seeker lock | `TUNING.missile.lockRange` 150, `lockConeDeg` 35 | |
| Rear lock (Look back Seeker, Tail-gunner, rear Hornet) | `TUNING.weapons.rearLock` `{ range: 120, coneDeg: 40 }` | Shorter than the front lock |
| Hornet lock | `TUNING.weapons.hornet.lockRange` 100, `lockConeDeg` 30 | |
| Unlocked flight | `HomingMissile.update`: with no target, `desired = dir` but `desired.y = (ground + flyHeight - y) * 0.5`, and the **Seeker and Tail-gunner have `followGround: false`, so `ground` = 0** | An unlocked Seeker steers toward an absolute height of 0.8 m: on any map whose road is not at y = 0 (Pinewood hills, Skyline's expressway, Frostline) it dives into the ground or climbs away instead of flying straight. Same after Flares / smoke clear a lock |
| Grapple bolt | `GrappleBolt.ts` uses `acquireMissileMeshes` (missile tube + nose + glowing exhaust) and `particles.missileTrail(..., trail 0.25)` | Reads as a small rocket: flame + smoke trail |
| Explosion | `Particles.explosion` + `explosionSpecs`: `boomFlash`, `boomFire` (additive), `boomSmoke` (grey, alpha 0.55, rises), `boomSparks` | No dark smoke, no debris; smoke mostly goes up and is see-through |

---

## WP1: Chain shot, wider and clearer

**Gameplay** (`config/tuning.ts` `weapons.chainshot`):
- `spanM` 3.5 -> **5.0** (the flight's hit width; the visual reads `spanM`, so the look widens with it).
- `heightWindowM` 1.15 -> 1.3 (a car on a slight crest is no longer missed).
- `lying.radiusM` 1.9 -> 2.4 (a dropped chain covers more of a lane).
- Pair rule: with a 5 m span two cars side by side are caught more often. Keep `pair` as is, but check in `balance:` that
  the pair share does not dominate (the pair tether is the strong outcome).
- Consider `hp` 10 -> 14 and `wrap.durationS` 1.5 -> 1.8 if the `balance:` under-fire model still shows the Chain shot well
  below the Darts after the width change. Decide from the numbers, not up front.
- Bots: `docs/AI.md` chain rules read `chainPairLatM` / `chainSoloLatM` from the span. Re-derive those from `spanM` (or check
  they already scale) so bots aim with the wider chain, and update the doc row.

**Sound** (`audio/sfx/recipes/weapons.ts`, `sfx/cues.ts`, `RaceAudio.ts`):
- New cue `chainLaunch`: a heavy low thump (a short sine drop ~90 -> 45 Hz with a noise transient, like a mortar), a metal
  rattle of the links paying out, and a short whoosh. Gain ~1, priority 8, ducks the music like the other own launches.
- `RaceAudio` `case "chainshot"`: play `chainLaunch` (positional for others, flat for your own), keep the whirl loop.
- `chainWhirl`: louder (0.7 -> 0.9) and a deeper, faster "wom-wom" that follows `spinRate`, so a chain passing you is heard.
- A clearer hit: `chainClank` gets a heavier impact layer when a car is wrapped (the wrap event already plays it).
- Audition in `?audiolab` (add the cue to `labSfx.ts`).

**Look** (`weapons/MissileVisual.ts` `buildChainMeshes`, `PROJECTILE_LOOKS.chainshot`, `effects/`):
- Bigger weights (0.34 -> 0.45 m), thicker links, a lighter steel body with a faint warm rim so it reads against asphalt.
- A **spin blur disc**: a thin, mostly transparent disc (or two crossed quads) the diameter of the span, spinning with the
  weights, so the swept width is visible from behind. Unlit, a few % alpha, no extra varyings (WebGPU limit).
- A short motion streak per weight (a small trail scale with no flame, grey only; or a ribbon) so the arc reads at speed.
- Muzzle: a short spark + dust puff at the launch (`notePredictedPress` path for online, once per press).
- Check at night (Skyline) and in snow (Frostline).

**Checks:** `unit:` chain shot suites (the span test with the new width; a car at lateral 2.4 m + half width is hit, one at
2.6 m + half width is not), `chainshot:` scenarios, `ai:` chain, `balance:`, `npm run netsim` (`chainWrap` events,
predicted launch).

---

## WP2: Longer homing locks, longest backward

`config/tuning.ts` (all shared by the weapons and the bots through `weapons/locks.ts`, so they stay in agreement):

| Lock | Now | New |
|---|---|---|
| Seeker front `missile.lockRange` | 150 m | **200 m** |
| Seeker front `missile.lockConeDeg` | 35 | 35 (unchanged) |
| Rear `weapons.rearLock.range` (Look back Seeker, Tail-gunner, rear Hornet) | 120 m | **220 m** |
| Rear `weapons.rearLock.coneDeg` | 40 | **50** |
| Hornet front `hornet.lockRange` | 100 m | 140 m |

- Reach: the Seeker and Tail-gunner fly 85 m/s for 4 s (340 m), enough for 220 m behind (the closing speed is the missile's
  plus the chaser's). Check the Hornet (75 m/s, 3.5 s = 262 m) against 220 m rear: fine, but its `turnRate` may need a small
  raise for a target far behind that weaves; check in `weapons:`.
- A longer lock is a stronger item: check `balance:` (expected cost under fire) and the roll shares in `docs/WEAPONS.md`. If the
  Tail-gunner becomes too strong, trim its `hp` rather than its range (the request is about range).
- Bots (`TUNING.ai` combat): `tailRangeM` 50, `rearSeekerRangeM` 45 and `goodDistM` [50, 110] were set against the old
  ranges. Raise them proportionally (e.g. `tailRangeM` 90, `rearSeekerRangeM` 80, `goodDistM` [70, 150]) and update the
  `// the lock range is 150` comment and `docs/AI.md`.
- HUD: the lock indicator / MISSILE warning reads the same queries, so it follows. Check the warning is not shown so early it
  becomes noise (it fires on launch, not on lock, so likely fine).
- Online: lock ranges are tuning, the server is authoritative, no protocol change. Predicted fire (`net/predictedFire.ts`)
  picks the same lock locally: check `predictedFire` netsim.

**Checks:** `unit:` locks (a car at 210 m behind is locked, 230 m is not; cone 50), `weapons:`, `ai:` combat, `balance:`,
`tutorial:` (the Look back step targets a car behind: still found).

---

## WP3: No target = fly straight

In `weapons/HomingMissile.ts`:
- With no target (launched without a lock, or a lock cleared by Flares / smoke), hold a height **above the terrain**, not an
  absolute height: read `ctx.track.heightAt(x, z, y)` for the unlocked case even when `followGround` is false (the Seeker keeps
  its absolute cruise only while locked, so the flat-oval scenario numbers do not move).
- Keep the launch heading in x/z (no yaw change) so it is a straight shot; only the height follows the road. Over a crest
  this reads as straight; over a gap / bridge edge, cap the descent rate so it does not dive into the valley (the
  `heightAt(..., y)` level pick already prefers the deck it is on).
- A launch on a slope: start `dir.y` from the car's pitch so a shot up a hill does not hit the road right in front.
- Flares keep their `deflectDeg` turn, then fly straight the same way.
- Item press: a Seeker press with no lock already fires (it is not refused like the Skyhammer). Keep it that way; the HUD can
  show a small "NO LOCK - DUMB FIRE" note so it is clear the shot is straight on purpose.

**Checks:** a new `weapons:` scenario `seeker dumb fire on a slope` (Pinewood hill and Skyline's expressway: an unlocked Seeker
flies at least 250 m, its height above the road stays in 0.4-2 m, heading change < 1 degree), the same for a rear launch, and
for a Flares-cleared missile; a `unit:` check of the height-hold step if it is pulled into a pure function.

---

## WP4: Grapple bolt looks like a harpoon

- New look in `weapons/MissileVisual.ts`: `buildGrappleMeshes` (like `buildChainMeshes` / `buildSkyhammerMeshes`): a thin steel
  shaft (~1.1 m), a barbed arrow head (a cone and 3-4 thin barbs), a small ring at the tail where the cable attaches. Dull
  metal body, **no glowing exhaust**.
- `PROJECTILE_LOOKS.grapple`: `trail: 0`, no glow; the `exhaust` mesh stays as an invisible anchor (like the chain's hub) so
  replicas that start `missileTrail` on it get none (`trail 0` already means no trail: confirm in `Particles.trailKind`).
- `GrappleBolt.ts`: do not call `particles.missileTrail` (or call it only when the look's trail > 0).
- Flight: the cable from the launcher to the bolt (`effects/TetherFx.ts`) should show while the bolt flies, not only after the
  hit, so it reads as "shot on a line". Check what TetherFx draws before the attach; add a flight cable if it draws none.
- Launch: the existing `grappleFire` pneumatic thump fits; add a cable-reel whine while the bolt is in flight, and a short dry
  puff (no flame) at the launcher.
- Online: `NetProjectile.k` "grapple" already picks the look; predicted fire uses the same mesh. No protocol change.

**Checks:** WebGPU first-load validation warnings, `perf:` / warm-up (`perfCounters()` shows no new compiles after
`raceReady`: add the new meshes to the pool warm-up), lifecycle (no leaked meshes), a screenshot in flight.

---

## WP5: Violent explosions (black smoke + debris)

All in `effects/Particles.ts` (and one new effect module), browser only. Each layer scales with `fxScale` (Seeker 1.2,
Darts / Hornets small, Skyhammer large) so a micro-missile stays small.

1. **Black smoke burst** (new spec `boomBlack`): non-additive, near-black (`[0.03, 0.03, 0.03]`), **opaque core**
   (alpha 0.9 -> 0 over life), thrown **in all directions** from a sphere (`dir` -1..1 on every axis, including down so it
   rolls along the road), high initial power (14-28 m/s) with a strong `velocityGradient` drag (1 -> 0.05) so it punches out
   and then hangs, size grows 0.5 -> 2.2, life 1.5-3.5 s, slight lift. ~40-60 particles at scale 1. Uses the existing
   `pSmoke` blob with a darker, denser variant texture if the soft blob looks too wispy.
2. **Keep `boomSmoke`** (grey) as the slow, rising column after the black burst, a bit longer life, so the blast leaves a
   column that drifts.
3. **Debris** (new `effects/Debris.ts`): real chunks, not sprites.
   - A pool of ~48 thin instances over 3 small low-poly shapes (bent plate, chunk, rod) in one dark metal / charred material;
     one draw call per shape.
   - Per blast 8-16 pieces (scaled by `fxScale`): random direction over the upper hemisphere plus some flat, 10-25 m/s,
     random spin, gravity, a bounce on the ground (`track.heightAt`) with friction, fade and recycle after 2.5-4 s.
   - Each piece emits a thin smoke trail for its first ~0.8 s (a cheap shared particle system fed from the pieces'
     positions, not one system per piece), and a few spark-tipped "burning" pieces.
   - The physics is pure maths in `effects/debrisMath.ts` (ballistic step, bounce) with a `unit:` check; no Havok bodies
     (purely visual, so the sim, the server and determinism are untouched).
4. **Shock ring**: a fast flat dust ring at ground level (reuse `dustRing` at a smaller scale) and a short bright **shockwave
   sphere** (an additive expanding shell, 0.15 s).
5. **Bigger fire**: `boomFire` size and count up ~30%, a brief upward fireball lobe.
6. **Camera**: a stronger `CarCamera` shake scaled by distance to the blast (`explosionAt` already exists: add a
   distance falloff, capped, and respect a "reduce camera shake" setting if one exists; else add one under Settings >
   Graphics or Accessibility).
7. **Scorch decal** (optional, if cheap): a dark scorch on the road that fades over ~10 s, through the skid-mark system's
   decal path.

**Budget and constraints:**
- Particle capacities: count simultaneous blasts in an 8-car pack (the `perf:` "every item active" scenario) and size the
  pools so nothing is built mid-race; add the new kinds to `warmAll` / prefill.
- Non-additive dark smoke is drawn sorted and is the expensive part (overdraw): cap the black smoke's count on `low` /
  phones (`GraphicsConfig` preset or a scale on `gpuParticles`), measure with `passTimes()` and `perfSweep`.
- Night maps: the flash still goes to the `NightLights` pool; black smoke must not glow (unlit, take the lamp light map
  into account or keep it dark).
- Smoke and the `SmokeVeil` post-process are different things: black explosion smoke is cosmetic and does **not** block
  locks or bots (unlike the Smoke item). Note this in `docs/WEAPONS.md`.
- WebGPU: new materials (debris) stay under 16 varyings; test a fresh load and read the first validation warnings.

**Checks:** `npm run sim -- budget` and `perf:`, lifecycle (debris pool disposed with the scene), `unit:` debris maths,
browser screenshots of a Seeker hit, a Skyhammer hit and a Hornet salvo, day and night, WebGPU and WebGL.

---

## Order and effort

| Step | Kind | Size |
|---|---|---|
| WP3 no-target straight flight | bug-like fix | small |
| WP2 lock ranges + bot ranges | tuning | small, then balance runs |
| WP1 chain shot width / sound / look | tuning + audio + visual | medium |
| WP4 grapple harpoon look | visual | small-medium |
| WP5 explosions | visual + perf | largest |
| Docs, version, tutorial text check | | small |

WP3 and WP2 first (both touch `HomingMissile.ts` / `locks.ts` and the same scenarios), then WP1, then the two visual WPs, which
are independent of each other and of the gameplay changes.

Docs to update at the end: `docs/WEAPONS.md` (ranges, chain width, dumb fire, explosion smoke is cosmetic), `docs/AI.md`
(chain and rear ranges), `CLAUDE.md` status line for v27.

## Open question

- "Sling shot" is read as the **Chain shot** (the two spinning weights on a chain), since its span is a hit width. If it meant
  the Grapple's reel-in "slingshot" instead, WP1 moves to the Grapple (wider harpoon cone, a louder reel and release).
