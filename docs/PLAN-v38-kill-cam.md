# PLAN v38: Kill cam and highlight replays

> **Cancelled 2026-12-20 by the owner; code removed in this PR.** The wreck wait is 2 s again. `RaceSession.onWreckResolved` stays for the arena. Kept as a record only.

> **Reviewed 2026-12-20:** `docs/PLAN-top5-roadmap.md` answers this plan's open questions, sets the order and the shared contracts (RaceSetup fields, results side column, `onWreckResolved`, rumble mute, cash hook). Where they differ, the roadmap wins.

Status: **plan**. One of five plans written at the same time (upgrades v37 WP6, kill cam (this), Grand Prix, battle arena, rumble).
Every claim about existing code below was read in the code on 2026-12-20; the few that were not are marked "verify".

## 1. Goal

1. When the player's car is wrecked, a short replay of the kill plays from a good camera: a chase of the missile, or the killer's
   view, slow motion at the impact. It cannot be skipped and it **fills the whole wreck wait**: it ends on the respawn tick. The respawn is never delayed or moved by it (`TUNING.damage.wreckSeconds`, raised from 2 s to 3 s by the owner's call, 2026-12-20).
2. After a race, the results screen shows the race's **top 3 moments** (biggest hit, multi-kill, Skyhammer hit, a leader taken
   out) as looping short clips.
3. Works offline and online (no protocol change), is off in the tutorial and in sim / server, costs no draw call and no build while
   it is idle, and can be switched off.

## 2. Decisions

**D1. Record presentation, play it on ghost cars.** A ring buffer of per-frame poses (cars, projectiles) plus a short list of
effect events. Playback moves a small pool of **ghost cars** and one projectile mesh, and a replay camera. Nothing is re-simulated.
- Rejected: **re-simulate from inputs.** Offline the sim is deterministic, but it needs a full Havok state restore (bodies, tethers,
  hazards, bot brains, RNG) and a second sim running beside the live one; online the client has only interpolated snapshots and
  its own prediction, so it can not do it at all. Two code paths, the hard one only works offline.
- Rejected: **video capture** (`captureStream` / `MediaRecorder`, or render-target readback): encode cost on phones, no slow
  motion, no camera change (a kill cam must show the kill from the attacker's side, which the player never saw).
- Rejected: **puppeteer the live cars** (feed recorded poses to the live `Car` objects): zero extra draws, but the victim's visuals
  are live state (wreck smoke, body damage levels, wheels off), so the lead-up would show an already wrecked car. Ghosts are clean.
- Rejected: **picture-in-picture** (second camera on the live scene): a second `scene.render()` per frame. The game is draw-call
  bound (CLAUDE.md, v36) and WebGPU compute particles break with two renders per frame.

**D2. Online and offline use the same recorder.** It samples what the **render side** already has after `applyRenderPose`
(`Car.renderPosition`, the drawn pose `drawnPos` / `drawnRot` including prediction correction, `renderSpeedKmh`, wheel steer / spin
`rCurrLen`). A replica (`RaceSession.replica`) draws interpolated snapshots through the same call, so a clip is built from exactly
what the player saw. It lags the server by the interpolation delay, which is fine for a replay.

**D3. The kill cam plays *inside* the wreck window and fills it exactly.** Its length is `TUNING.damage.wreckSeconds` (3.0 s; was 2.0 s, raised so
the lead-up reads: 2.2 s of it instead of 1.2 s). `replay/replayTiming.ts` derives the clip from that number: the slow-motion span (+-0.2 s of the impact at 0.5x)
adds 0.4 s, the tail after the impact is `TUNING.replay.tailS` (0.4 s), and the lead-up at 1.0x is the rest (`lead = W - tail - 0.4`, never under 0.6 s). The last frame
holds until the car respawns, so the cut back to the chase view is the respawn's own tick: no gap, no overlap. The wait is a **game rule, not a view setting**: the same
with the kill cam on or off, on phones, offline and online, for bots too. The online race can not pause. Spawn protection (2 s) covers the player's first moments back.

**D4. The live car, the live blast and the live world keep running** under the replay. The replay hides the live cars that the
clip also shows (`Car.setShown(false)`, which already exists for the tutorial's far parked cars) so a ghost and its live twin never
overlap; live cars that are not in the clip stay as they are. The real wreck blast is playing at the same place at the start of the
window: the replay starts with a 0.12 s hard cut (a white flash, HUD `Hud` overlay div, no post-process) and the replay's own
blast is replayed from the event list. Accepted: the live smoke column is still visible in the last part of the replay.

**D5. Only wrecks of the local player get a kill cam**, never while spectating (`viewCar !== ownCar`) and never for a wreck on
the last second of the race / finished racer. A **highlight** is any racer's moment, scored (section 3.5).

**D6. No skip.** The replay always plays to the respawn (owner's call, 2026-12-20): no `skipReplay` action, key, pad button, tap or prompt.

## 3. Design

### 3.1 Data (new folder `src/replay/`, pure unless noted)
- `frameRing.ts`: fixed ring of `FRAMES = 240` frames (8 s at 30 Hz) in typed arrays, allocated once at race start (headless: none).
  Per frame: `t` (race seconds), per car slot (max 8 racers + 2 dummies): flags, pos xyz, quat xyzw as Float32, steer, wheel spin
  (4 half-floats packed) = 12 floats; per projectile slot (32 max): kind id, pos, quat, 8 floats. Size: 240 x (10 x 12 + 32 x 8) x 4 B
  = **~360 KB** worst case, about 120 KB with 8 racers and 8 projectiles in use (only used slots are written, a slot count per frame).
- `events`: a second small ring (64 entries) of `{t, kind: blast|hit|wreck|launch|gatling, x,y,z, scale, a, b}` so the ghost
  scene can trigger the same pooled effect (`Particles` blast, `GunFx` tracer) at the right time.
- `clip.ts`: `ReplayClip` = a copied slice (`from`..`to` frames, 4 s max = 120 frames x 5 cars x 12 + projectiles = **~25 KB**), the
  event slice, the damage levels per car at clip start (`CarHealth.body`), the look per car (`CarLook`), cause, victim, killer, item.
- `clipMath.ts`: `sampleClip(clip, t, out)` (Hermite for positions using the stored velocity-free 3-point form, slerp for rotation;
  a pose jump over `TELEPORT_DISTANCE` (12 m, `net/Interpolator.ts`) is not blended), `timeWarp(u, impactU)` (1.0x, eased to 0.5x
  across +-0.2 s of the impact and back).
- `momentScore.ts`: `scoreMoment(events, ctx)` -> number. HP of the hit (`DamageEvent.lost`, 45 for a Seeker), x1.5 a wreck, x2 a
  Skyhammer, +60% per extra wreck of the same attacker within 6 s (multi-kill), x1.5 if the victim was the leader, x1.3 if the
  local player took part, 0 for a self-kill by crash. Top 3 kept with a 4 s minimum gap between clips.
- `killCamShot.ts`: pure shot planner `planShot(clip, cause, t)` -> camera pos / target / fov: `missile` shots (Seeker, Darts, Hornet,
  Tail-gunner, Skyhammer) = 1.0 s a chase camera 7 m behind and 2 m above the projectile, then a cut to a low wide shot of the victim
  at impact; `gatling` / `ram` / `chain` / `grapple` = killer's shoulder camera looking at the victim; environment causes (crash,
  water, ice, fall, train, aircraft, world) = a slow orbit 14 m from the victim. The camera is clamped above `Track.heightAt` + 1.2 m
  and pushed out of city blockers using `Track.obstacles` boxes (pure maths, no Havok ray: replicas have no full world). Smoothing
  uses the critically damped `Spring` of `vehicle/CarCamera.ts` (the `garageCamera.ts` `followShot` pattern).

### 3.2 Recorder (browser only, `RaceSession`)
`replay/ReplayRecorder.ts` has `sample(dt)` called once per rendered frame after the render poses are applied (the same place the
view camera reads them), throttled to 30 Hz. Offline / replica only (`!headless`, no `tut`). The server and the sim never build it.
Cost: 8 cars x 12 floats + projectiles, about 1 microsecond per float, **< 0.05 ms per frame** (to be measured, `perf:` check).
It does not allocate (typed arrays, indices).

Event taps (three existing places, one line each): `drainPass` where `resolveKill` runs (the wreck, with the `KillEvent`: cause,
killer, item), the `DamageEvent` drain (the hit: HP, item, who), the wreck blast push (`wreckBlasts`). Online a replica gets the
same facts from the `kill` net event (all clients) and `dmg` events (own hits only: so online highlights score from `kill` events
and the own player's damage, see section 5).

### 3.3 Playback (`replay/ReplayPlayer.ts`, `replay/GhostCars.ts`, `replay/ReplayCamera.ts`)
- **GhostCars:** a pool of `GHOSTS = 4` (3 on touch) physics-free cars built through the same `CarModel` / `Showroom` path as the
  garage car, created in `RaceSession.warmUp` (after the car models, before `raceReady`) with the racers' `CarLook`s swapped by
  `setLook` per clip; same shader variants as live cars, so **no new compile**. Idle ghosts are disabled (`setEnabled(false)`), so
  `ViewCulling` and the render lists skip them. Which cars are in a clip: the victim, the killer, and the 2 nearest racers to the victim
  at impact.
- **Projectile:** one pooled mesh via `acquireMissileMeshes(scene, kind)` / `releaseMissileMeshes` (the pool is prefilled by
  `prefillMissilePool` already). Boosters / trails are not replayed (a flat flame sprite only).
- **Effects:** the blast and sparks come from the event list through the existing pooled effect entry points (no new particle
  system, no new texture), `PartDebris` for the victim's parts if the clip's wreck event says so.
- **Camera:** `ReplayCamera` takes over the **same** Babylon camera that `CarCamera` drives (no second camera, no second render);
  `CarCamera` is told to hold its state (`hold(true)`) and snaps back on the first frame after (the existing `setViewCar` snap flag).
  Replay slow motion is playback time only: the race clock, the HUD timer and the sim never slow.
- **HUD:** a thin letterbox, a small "REPLAY" strip (`Hud` DOM overlay next to the kill-feed layer;
  a DOM overlay, no input), the kill feed line stays. The race HUD (speed, items) is dimmed. No new
  texture.
- **Audio:** `RaceAudio` ducks to 50% and plays the existing `wreck` cue at the impact; no sample files (all audio is synthesised).
- **States (`replay/replayState.ts`, pure reducer):** `idle -> armed (wreck seen) -> playing -> ending (respawn, 0.15 s) -> idle`;
  `respawned`, `raceEnded`, `spectateStarted` all go to `ending`. A table-driven `unit:` suite covers every edge.

### 3.4 Wreck window timing
`armed` starts on the first frame the own car's `wrecked` flag is true (offline: the sim's wreck; online: the replica's flag, which
can come before the `kill` event: the shot uses the event when it arrives within 0.25 s, else falls back to the last recorded
`dmg` / projectile near the car, else the orbit shot). The clip window is `[t_wreck - lead, t_wreck + tail]` of source (`replayTiming()`); the player
sees the first frame 1 frame after the wreck (the buffer already holds the lead-up, no waiting).

### 3.5 Highlights
`replay/HighlightStore.ts` keeps up to 3 clips plus 1 candidate. On every wreck (any racer) the recorder cuts a clip (cheap copy of
about 25 KB), scores it; it replaces the lowest if better. At the race end `RaceSession` hands the store to `App`; the results
screen (`ui/menu/` results view, **verify** whether the finished scene stays alive behind the results; if not, the session is kept
until Back / Next race) plays the clips in a looped 3-up reel: one big clip at a time (the `ReplayPlayer` and the same ghosts,
the camera of `killCamShot`), a strip of three thumbnails (numbers 1-3 with title "BEST HIT 45 HP", "DOUBLE KILL", "SKYHAMMER") to pick. Titles come
from `momentScore`. Clips are dropped when the next race starts (`nextRaceAt`) or the menu opens; no persistence (not saved to disk, no share).

## 4. Online
No protocol change, `PROTOCOL_VERSION` stays. The client records its own render stream (D2). The server builds none of it
(`headless`). Items needed from the wire already exist: `kill {car, by, c}` to every client (item art cause, so a Skyhammer is known),
`dmg` events to attacker and victim, `NetProjectile` positions in snapshots (`NetProjectile.o` owner). Limits: a remote player's
attacker view only has what the snapshots carried (remote cars are interpolated at 20-30 Hz, the shot's Hermite smoothing covers it);
online highlights contain the moments that happened within the snapshot's relevance range of the **view car**; clips of kills far
from the player are poorer (distant cars are not in snapshots at full rate, **verify** the relevance filter in `server/`). Results
come back to the lobby after `resultsToLobbySeconds` (8 s): the reel plays only the best clip online (open question 3).
Netsim check: `killCamNet` (a forged server wreck of the own car produces `armed -> playing -> idle` within the wreck time, the own
car respawns on the server's tick with no change, no `killCam` bytes on the wire).

## 5. Settings
`UserSettings.killCam: "on" | "off"` and `UserSettings.highlights: "on" | "off"` (Settings > Gameplay, two toggles, additive, no
version bump; `sanitize...` like the other fields). Default **on** desktop, **off** on phones until measured (`app/mobilePerf.ts`
profile). Not a `GraphicsConfig` key. Debug: `?off=killCam`, `__game.killCamTest(victim, killer)`, `__game.replayState()`.

## 6. Performance
- Idle: recorder < 0.05 ms / frame, 120-360 KB, no draw call (ghosts disabled, `ViewCulling` skips disabled meshes).
- Playing: +4 ghost cars (about the draw count of 4 live cars; the live cars they replace are hidden, so a net of +1 or 2) and one
  projectile; one scene render; `RaceSession` budget check `perf:` with a kill cam active must stay inside `TUNING.perfBudget`
  (+10% draws allowed while playing; checked by `npm run sim -- budget` with a scripted wreck).
- Nothing built or compiled after `raceReady`: ghosts and their look swap are made at warm-up (`warmUp` step with the other car
  models); a clip's `setLook` changes uniforms only (`CarPaintPlugin` values), the same as the garage; **no new shader variant**
  (check: `perfCounters()` compiles / new materials stay 0 across a played clip).
- Cuts, not post fades (no new post pass, the chain is idle-pass free since v36). The white flash is a DOM div.
- Memory on phones: 4 ghosts x ~1.5 MB geometry/texture shared with live cars; the ring 120 KB: fine, but ghosts off on `low` until measured.

## 7. Work packages

- **WP1 Pure core (M).** `src/replay/{frameRing,clip,clipMath,momentScore,killCamShot,replayState}.ts`. Checks `unit:` replay ring
  (wrap, no allocation), clip slice, Hermite / slerp / teleport not blended, time warp monotonic and total = the wreck wait, moment score
  (Skyhammer > Seeker, multi-kill, leader bonus, self crash 0), shot planner (never under the terrain, never inside a box, cause ->
  shot table), state machine edges. No game code touched.
- **WP2 Recorder and event taps (S).** `ReplayRecorder` in `RaceSession` (offline and replica), event taps at `drainPass`, damage drain
  and wreck blasts. Checks: `unit:` recorder samples what `applyRenderPose` drew; `perf:` recorder < 0.1 ms / frame and 0 allocations;
  lifecycle: nothing left after dispose; headless (sim, server) builds none (`unit:` + `cars:` untouched).
- **WP3 Offline kill cam (L).** `GhostCars` (warm-up), `ReplayPlayer`, `ReplayCamera`, HUD strip + letterbox + flash,
  settings toggle, `CarCamera.hold`. Check `kill cam:` sim scenario (headless-safe parts: state machine and respawn timing with
  a scripted Seeker wreck: the respawn tick equals the tick without a kill cam; the sim hash is identical with the recorder on),
  `perf:` budget with a playing clip, browser check (dev server, screenshot at impact, console clean, WebGL and WebGPU).
- **WP4 Online (M).** Replica recorder, `kill` event timing, the fall-back shot, `__game.killCamTest`. Netsim `killCamNet` (see section 4)
  plus `predictNet` unchanged; manual two-client check with `?lag=120&loss=3`.
- **WP5 Highlights and the results reel (M).** `HighlightStore`, scoring hooks (all racers), reel view over the results screen
  (`ui/menu/` results), looping, titles, drop on next race. Checks `unit:` store (top 3, min gap, eviction, reset), results view model,
  scenario: an 8-bot race produces 1-3 clips.
- **WP6 Polish, settings, notes, perf (S).** Phone defaults and measurement (`perf-probe.mjs --drive` with a forced wreck), release
  notes (`src/ui/menu/releaseNotes.ts`), `CLAUDE.md` entry, version bump, a Tutorial-off check.

Order: WP1 -> WP2 -> WP3 -> WP4 and WP5 in parallel -> WP6. Each is one PR; WP3 is the player-visible one (minor version).

## 8. Risks
1. **Ghosts overlapping live cars / the live blast** (D4): covered by hiding clip cars and the flash cut; visual verification needed.
2. **Replay camera inside a building / under a deck** on city maps: planner uses box tests, not rays; maps with decks (Skyline
   Loop expressway, Five Boroughs bridges) need a `kill cam:` map sweep; fall back to the orbit shot when more than 30% of a path is blocked.
3. **Online relevance:** remote cars at low rate make the attacker shot poor; fallback to the own-car chase and orbit.
4. **Ghost cost on phones:** off by default there until the probe says it is fine.
5. **Respawn wrongly delayed** by a bug in the state machine: the check "respawn tick identical" is a sim check, and the reducer
   must go to `ending` on `respawned` from any state.
6. **Nausea / annoyance:** setting to turn it off, kill cam only for the own wreck, not for a wreck within 5 s of
   the previous kill cam (cap).

## 9. Interactions with the other four features
- **Upgrades (WP6 v37):** none in code. The replay shows the car's look; upgrade-visible parts would need `CarLook` or part data in
  the clip (it stores the look already). The results screen is shared: the cash earnings panel and the highlight reel must share one
  layout (reel as a tab or below the earnings table). **Coordinate with the upgrades agent on the results view layout.**
- **Grand Prix:** the podium scene can reuse `ReplayPlayer` / clips (the "best moment of the cup" = the best clip per race kept by
  the cup state). That needs the highlight clips to survive the next race, which this plan drops: **v38 stores clips in an
  object that the cup may keep** (`HighlightStore.takeBest(): ReplayClip`, 25 KB each, plain data, no scene reference), and clips
  reference car looks by value, not scene objects. GP must not depend on it for v1.
- **Battle arena:** kills are the whole mode. Kill cam wanted there but the wreck window and respawn rules may differ (no respawn in
  last-man-standing: the replay would be a **spectate-style** kill cam until the end, not skipped by respawn). The state machine has
  an `ending` trigger `respawned`; arena adds `noRespawn` (replay plays fully, then spectate). Needs the arena agent to expose a
  `wreckWindowS` per mode (default `TUNING.damage.wreckSeconds`). A multi-kill moment is natural there (scores per match).
- **Rumble:** a rumble hook on kill cam impact (a strong short pulse at the slow-motion impact) is a nice to have only; **rumble
  must not fire from replayed events** (ghost blasts are presentation only, the replay's effects must not call the rumble system):
  the rumble agent should hook the live `DamageEvent` / landing paths, **not** the effect pool entry points the ghosts reuse.
- **Shared rule:** nobody should change `Car.applyRenderPose` / `Car.drawnPos` semantics without telling WP2.

## 10. Files touched
New: `src/replay/*` (WP1-WP5), `src/debug/unitChecksReplay.ts`, scenarios `kill cam:`, netsim `killCamNet`.
Existing, modified:
- **`src/race/RaceSession.ts` (HOT: recorder, taps in `drainPass`, damage drain, wreck blasts, warm-up ghost pool, camera hold, dispose)**
- **`src/app/App.ts` (HOT: hand highlights to the results, drop them at next race)**
- **`src/ui/menu/MenuUi.ts` + the results view in `src/ui/menu/` (HOT: the reel; shared with upgrades earnings and GP podium)**
- **`src/config/tuning.ts` (HOT: `TUNING.replay` block: frames, rate, clip lengths, slow-mo, ghosts, scores)**
- **`src/app/Settings.ts` / `UserSettings` (HOT: two toggles; shared with rumble toggle and arena settings)**
- **`src/ui/hud/Hud.ts` (HOT: replay strip, letterbox, flash)**
- `src/net/protocol.ts`: **not touched** (no change; stays free of merge conflicts).
- `src/input/bindings.ts`, `src/vehicle/CarCamera.ts` (`hold`), `src/vehicle/Car.ts` (read-only getters at most),
  `src/audio/RaceAudio.ts` (duck), `src/app/mobilePerf.ts` (defaults), `src/ui/menu/releaseNotes.ts`, `CLAUDE.md`, `package.json`.
- Debug: `src/types.ts` `DebugApi` (`killCamTest`, `replayState`) and `src/race/DebugApi.ts`.
