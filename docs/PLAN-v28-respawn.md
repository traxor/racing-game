# PLAN v28: wreck respawn on the last road spot, with spawn protection

Status: done (v0.31.0). Deviations: the anchor has no tick stamp (bit-identical replays); a predicting client leaves the anchor out of
the exact replay comparison (the server's arrives in `me`); the reset confirmation uses a module singleton (`sharedResetConfirm()`) instead of a
per-Input context, so the offline session and the online `netInput` share it. Side fixes: Bulwark armour buff (the cheaper wreck made armour worth
less in the balance model) and a bot stall in Tactics `evalSep` (a still hazard already overlapping the bot scored every escape the same).
Version bump: **minor** (a player-visible change to a mechanic).

Player request:

1. A wrecked car comes back **where it last was on the road**, not at the last passed checkpoint gate, which can be far back.
   If the car went off the road before it was wrecked, it comes back at the last road spot it held.
2. After a **wreck** respawn the car is **invulnerable for 2 s**: it takes no damage, but it still collides with cars and the world.
3. **Reset (R / pad Y / touch RESET) is unchanged**: last passed checkpoint, no protection.
4. **Reset needs a confirmation**: the first press only arms it; a second press of the same button within **3 s** resets.
   This stops accidental resets.

---

## Current state (what the code does today)

| Area | Where | Now |
|---|---|---|
| Wreck respawn | `RaceSession.respawnWrecked` (~3574) -> `resetToTrack` | Racers go to `track.checkpoints[raceManager.lastPassedCheckpoint(car)]` (grid slot before gate 1), dummies to `car.spot`; then `car.restore()`, oil cleared, tethers released |
| Reset press | `RaceSession` ~2682: `raw.reset && !prevReset` -> `resetToTrack(car)` | Same spot as a wreck, no `restore()` |
| Gate state | `RaceManager.respawned(car)` | Keeps `next`, clears missed / wrong-way, sets the previous position (no crossing counted) |
| Tutorial | `tut.onPlayerRespawn()` after the respawn | Moves the player to the step's checkpoint again (v24) |
| Damage | `CarHealth.applyHit` (one entry point: shields, HP, parts, damage events), `CarHealth.puncture` (spikes), `CarHealth.impact` (crashes), ice `sunk` -> "drowned" wreck | No immunity state anywhere |
| Road query | `track.nearest(pos, hint)` (3D: the deck the car is on wins at crossovers), `halfWidthAt`, `distanceToRoad`, `spotAt(distance, lateral)`, `rampFlight` flight / landing zones, `IceHoles.holeAt` | |
| Netcode | snapshot `me` (`NetMe`: full `CarState` + gate state) for own-car prediction; `respawnWrecked` runs inside predicted steps too | A respawn is a teleport for `Interpolator`, `Prediction`, `nearCars`, locks (`teleportM`) |

---

## Design

### Where a wrecked car comes back: the road anchor

Each racer keeps a **road anchor**: the last place where it was properly on the race route. Updated in the per-car tick
(after physics, before the wreck check), stored as plain data so it can be saved / restored with the car state.

```ts
interface RoadAnchor { dist: number; lateral: number; y: number; tick: number } // lap distance, offset from centreline, deck height
```

A tick **updates** the anchor only when all of these hold (pure function `track/roadAnchor.ts` `anchorSample(...)`, unit-tested):

- not wrecked, not sunk / falling through ice, at least 3 wheels grounded and `up.y > 0.8` (upright on the ground, not tumbling);
- on the route: `nearest(pos, hint)` lateral offset `|lat| <= halfWidthAt(i) - margin` (`TUNING.respawn.edgeMarginM`, ~1.5 m)
  and the height within ~2 m of that waypoint (the deck the car is on, so the street under Skyline's expressway is its own level);
- **in gate order**: the anchor's lap distance lies between the last passed gate and the next gate (+ a small slack). This is
  the anti-shortcut rule: a car that cuts across the infield and wrecks there cannot come back ahead of its gate state, and the
  existing missed-gate / wrong-way logic still holds;
- not in a ramp flight / landing zone (`rampFlight`), not on an open ice hole, not in open water.

So a car that leaves the road keeps the anchor from the moment it left; a car on the road gets the spot it was at.

**Respawn spot** (pure `respawnSpot(anchor, track, occupied)`):

1. Start at the anchor, moved **back** along the road by `TUNING.respawn.backM` (~8 m) so the car does not land in the
   blast, fire or barrier that wrecked it, and the lateral offset clamped to `halfWidth - edgeMarginM` (never on the kerb).
2. Heading = the road direction there (`spotAt`), so the car always faces the right way.
3. Reject and step further back (in `backM` steps, at most `maxBackM` ~60 m, never behind the last passed gate) while the spot is:
   in a ramp flight / landing zone, on an ice hole (open or cracking, with margin), on a ground hazard (mine, spikes, oil,
   barrier), or within `clearM` (~4 m) of another car (try lateral offsets -/0/+ first, then step back).
4. If nothing passes, or the car has no anchor yet (wrecked before it ever drove on the route), fall back to **today's
   behaviour** (last passed gate / grid slot). Never worse than now.
5. Speed 0, as today.

Bots get the same rule (fair races; `ai/Recovery` already detects a respawn by `wasWrecked` / the jump).
Dummies keep their spot. The tutorial keeps its own step checkpoints (`onPlayerRespawn` still runs after).

### Reset stays as it is

`resetToTrack` stays the reset path (gate / grid slot, no protection). The wreck path calls a new `respawnOnRoad(car)`.
A reset also **clears** any spawn protection left (a reset 1 s after a wreck respawn must not carry the shield to the gate).

### Reset confirmation (press twice within 3 s)

The reset rule above stays; only *when* a reset fires changes.

- **Where:** in the local player's input path, not in the sim. A pure reducer `input/resetConfirm.ts`
  (`step(state, pressed, nowS) -> { state, fire }`, unit-tested) filters the `reset` bit of the **local** racer's `InputState`
  before it reaches `RaceSession` (offline) or `NetClient` (online). The server, bots, netbot, sandbox scenarios and the
  protocol do not change: the sim still sees one `reset` press, and the server, sandbox scenarios and netsim need no change.
- **Rule:** a fresh press (pressed after a release) with nothing armed **arms** it for `TUNING.input.resetConfirmS` = 3 s. A
  fresh press while armed **fires** the reset and disarms. The window runs out after 3 s with nothing happening. Holding the
  button does not count twice. Every source counts as "the same button": R, pad Y and both touch RESET buttons. Press R and
  then Y within 3 s and it resets.
- **Cancelled** by pause, a wreck (the car respawns by itself anyway), the race ending, a spectate switch, and a reset that
  already happened.
- **Window time:** real (frame) time, not sim ticks, so a hidden tab or a stall cannot make the window last longer.
- **When stuck** (the `STUCK? Press R to reset` hint is showing, `vehicle/stuckDetector.ts`): one press resets with no
  confirmation. Nobody hits reset by accident there, and the stuck hint already asks for it. (Default; see open questions.)
- **Tutorial:** a freeze card whose gate is the Reset button (step `reset`) takes the first press as its gate, as today. The
  card text says "press twice to reset". Resets inside the tutorial (`onPlayerReset`) need the confirmation like everywhere else.
  The `tutorial:` fool students (resetter, button masher) press twice.

**Presentation:**
- While armed, the HUD shows a centre-low prompt **"Press [glyph] again to reset"** with a draining 3 s bar. The glyph comes
  from `promptGlyph` / `ButtonPrompt`, so it shows the keycap or pad glyph of the last-used device.
- On touch, the small RESET button turns into a pulsing **CONFIRM** with a ring timer.
- A soft `resetArm` cue plays on the first press. Nothing new happens on the second press: the existing respawn feedback is the
  confirmation.
- Settings > Controls gets **"Confirm reset"** (On by default, `UserSettings.resetConfirm`) for players who want the old single press.



`CarHealth` gets `protectLeft` (seconds, `TUNING.respawn.protectS` = 2.0), set by the wreck respawn after `restore()`,
counted down per tick, part of `HealthState` (so save / restore and prediction carry it).

While `protectLeft > 0`:

- **No damage of any kind**: `applyHit`, `puncture`, `impact` (crashes) and `damage` return 0 before touching HP or parts.
  Damage events are still recorded with `lost: 0` and a new `immune` flag so the damage numbers can show **IMMUNE**
  instead of nothing (attacker gets feedback that it hit, no credit, no KO).
- **No weapon status effects**: no missile knock / slide / blast tumble or impulse, no chain wrap, no harpoon or chain tether
  attaches to it, no oil residual, no spike puncture. Otherwise a 2 s window where you can still be flipped onto your roof is
  pointless. Car-to-car and car-to-world **collisions stay** (rigid-body contacts are untouched; only the crash damage is 0).
- **Ice**: a protected car does not fall through an ice hole (the hole check skips it until the timer ends; the respawn spot
  already avoids holes).
- **Locks**: homing weapons do not pick a protected car as a new target (`weapons/locks.ts`, Skyhammer target pick); a missile
  already in flight keeps flying and bursts harmlessly. Bots do not fire at or ram a protected car (`Combat`).
- It does **not** stop the car from picking up items, boosting or firing. Firing a weapon does **not** end protection
  (simple, 2 s is short; revisit if it is abused).

Presentation (browser only): a translucent shimmer / blink on the car body while protected (a `CarPaintPlugin` uniform, no new
varyings: WebGPU 16-varying limit), a small shield icon + countdown ring next to the HP bar, a soft `respawnShield` cue start
and end. Nametag unchanged. Damage numbers: grey **IMMUNE**.

### Online

- `HealthState.protectLeft` rides in `NetMe` (own car, already the full `CarState`) and a new `CAR_FLAG_PROTECTED` (1024) for
  every car (shimmer on remote cars, lock filtering on the client's predicted fire). Additive, **protocol v12**.
- The road anchor is part of the car's own state (`CarState.anchor?`, absent = none) so a predicting client respawns the
  own car where the server does; the server's value wins on reconcile (a respawn is already a teleport there).
- `dmg` events gain `im: 1` (immune hit) — additive.

---

## Work packages

**WP1: road anchor (pure + per-car state)**
- `track/roadAnchor.ts`: `anchorSample`, `respawnSpot` (pure, take the track queries and the blocker list as arguments).
- `TUNING.respawn`: `edgeMarginM`, `backM`, `maxBackM`, `clearM`, `gateSlackM`, `protectS`.
- `Car.anchor` updated in the tick; in `CarState` get/set; cleared on race reset; reset to the grid slot at the start.
- `RaceSession.respawnOnRoad(car)` for wrecks; `resetToTrack` unchanged for R; `RaceManager.respawned` is already correct
  (the next gate stays, the anchor never passes it).

**WP2: spawn protection**
- `CarHealth.protectLeft`, tick, `HealthState` field; guards in `applyHit` / `puncture` / `impact` / `damage`; `immune` damage events.
- Status-effect guards: `Car.applyHit` (knock, impulse, roll), `applyWrap`, `Tethers` attach, `GroundHazards` (oil, spikes),
  ice hole fall-through.
- Lock / target filters (`locks.ts`, Skyhammer pick, gatling auto-aim), bot `Combat` target filter.
- Reset clears protection.

**WP3: presentation**
- Car shimmer, HUD shield + timer, IMMUNE damage number tier, cue. Test on WebGPU (first validation warnings of a fresh load).

**WP4: online**
- Protocol v12: `CAR_FLAG_PROTECTED`, `CarState.anchor`, `dmg.im`. Replica shimmer; prediction carries both.

**WP5: reset confirmation**
- `input/resetConfirm.ts` (pure) + `TUNING.input.resetConfirmS`; apply it to the local racer's input (offline session and
  `NetClient`); stuck bypass; cancel on pause / wreck / finish / spectate.
- HUD armed prompt (Babylon GUI, built before `raceReady`), touch CONFIRM state, `resetArm` cue, `UserSettings.resetConfirm`
  in Settings > Controls.
- Tutorial: Reset card text, fool students updated.

**WP6: docs**
- CLAUDE.md damage paragraph (respawn rule, double-press reset), `docs/WEAPONS.md` (immune hits, lock filter), `docs/AI.md` (bots skip protected cars).

---

## Checks

`npm run sim`:
- `unit:` respawn suite: anchor update rules (off road keeps the old anchor, kerb margin, gate-order rule, flight zone, ice hole,
  deck level at a crossover), `respawnSpot` (back-off, clamping, car / hazard avoidance, never behind the last gate, fallback).
- `unit:` protection: every damage entry point returns 0 while protected and works again after 2 s; reset clears it.
- `respawn:` scenarios (new section, listed where the runner needs it):
  - wreck mid-straight with a debug hit -> respawn within ~10 m behind the wreck point, facing forward, on the road;
  - drive off the road onto grass 60 m, wreck -> respawn at the road spot where it left;
  - shortcut across an infield (Pinewood hairpin), wreck -> respawn not ahead of the gate state, next gate unchanged;
  - wreck on Skyline's expressway above the feeder street -> respawn on the deck, and the reverse;
  - Frostline: drown in an ice hole -> respawn on the road / shore, not on a hole;
  - wreck right after a kicker -> no respawn in the flight zone;
  - second car parked on the anchor -> no overlap;
  - missile at a protected car: 0 HP, no tumble, IMMUNE event; 2.1 s later the same hit costs HP; car-to-car contact still pushes;
  - R press (confirmed): gate spot, no protection (today's behaviour unchanged); R 1 s after a wreck respawn clears the protection.
- `unit:` reset confirmation: one press only arms; a second fresh press at 2.9 s fires and one at 3.1 s only re-arms; a held
  button never fires; R then pad Y fires; pause and wreck cancel; a stuck car fires on the first press; the setting Off fires
  on the first press.
- `ai:` pack races / `balance:` stay green (bots also respawn closer; check the pace and the jam metric).
- `tutorial:` stays green (the tutorial still moves the player to its own checkpoint).

`npm run netsim`: `respawnNet` (server and predicting client agree on the respawn spot; protection replicated; a client hit during
protection gets an IMMUNE `dmg`), plus the existing prediction / spectate sections.

Browser: press R once (prompt shows, then times out), twice (reset), and on touch tap RESET then CONFIRM. Wreck yourself on Pinewood, Skyline and Frostline (WebGPU and WebGL), screenshot the shimmer and HUD timer, read the
console after a fresh load.

---

## Open questions (defaults chosen above)

1. **Back-off distance** `backM` 8 m: enough to leave the wreck's fire / barrier, small enough to feel "where I was".
2. **Firing while protected** does not end protection. Alternative: firing cancels it (stops "respawn and spam" play).
3. **Homing locks** skip protected cars. Alternative: allow the lock and only zero the damage (simpler, but wastes the shooter's item).
4. **Stuck bypass:** with the STUCK hint showing, one press resets. Alternative: always ask for confirmation.
5. **"Confirm reset" setting** (default On) lets players switch it off. Alternative: no setting, always on.

---

## Follow-up in the same PR: class balance ("v29" in the tuning comments)

Player request: the Lance is too strong in expert hands (slightly more fragile); the Wasp handles better and is faster off-road;
Bulwark and Striker adjusted to match.

| Class | Change | Why |
|---|---|---|
| Lance | maxHealth 104 -> 100, partResist 1.0 -> 1.15 (armor 1.05) | More fragile; still 3 Seekers to wreck (94.5 < 100). 97 put the oval under-fire spread over 6% |
| Wasp | off-road grip 0.82 -> 0.90, top 125 -> 135 km/h, wobble 0.04 -> 0.03, driftScrub 0.3 -> 0.22 | The off-road specialist (0.025 wobble tipped an 8-bot pack race into a jam) |
| Bulwark | off-road top 115 -> 118 km/h; maxHealth 118 -> 114 | Off-road ladder wasp > bulwark > striker > lance; with the weaker Lance the oval spread needed the Bulwark lower (still the most effective HP, 127, and second under fire) |
| Striker | unchanged | No check or role needed it |

Under-fire spreads: oval 6.0% (the tight one), the other maps 2.3-4.4%. Order striker < bulwark < wasp < lance. Clean laps unchanged.
