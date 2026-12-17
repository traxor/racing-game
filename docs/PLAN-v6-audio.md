# Plan v6: sound, music and an automatic gearbox

Status: **integration done** (see "Integration progress" at the end); mix tuning by ear and WP9 measurements remain. Decisions (2026-12-07): the gearbox does **not** change the driving (no torque curve, no shift
cut: forces stay exactly as today; gears drive the sound and the HUD only), and **every sound and the music is
generated in code** (no sample files, no recordings). Scope: a gearbox with automatic shifting, a tachometer and gear
readout in the HUD, and the game's whole audio layer: engine sound per class driven by RPM, load and gear changes, car
and world effects, weapons, UI and race flow, ambience and music.

## Where we are

- **No audio at all.** `public/assets/audio/` holds only `.gitkeep`, `mapAssets.ts` says audio fetches no files, and
  the Audio settings tab (`ui/menu/settingsView.ts:165`) shows Master / Music / Effects sliders with the hint
  "Placeholder: there is no audio in the game yet". The levels are already saved (`AppState.ts:99`, validated in
  `Settings.ts:59`).
- **No gears.** `RaycastVehicle.update` (`vehicle/RaycastVehicle.ts:435`) pushes a flat `engineForce * mods.drive *
  throttle` until the speed limiter (`fLimitFwd`) takes over near `maxSpeedKmh`. There is no RPM, no torque curve and
  no shift. 0-100 km/h is `~28 / (engineForce / mass)` (Striker: 13000 N / 1200 kg = 2.6 s, `tuning.ts:255`).
- **Effect hooks already exist** for everything audio needs to react to: `ctx.particles?` is null when headless and is
  called at each explosion (`weapons/blast.ts:75`, `RaceSession.explosionAt`), gun impact (`gunFx.impact`), shield
  burst, puncture and so on. Online, the same effects come from replicated events (`RaceSession.ts:1737-1741`) and
  car flags (`CAR_FLAG_BOOSTING`, `DRIFTING`, `BRAKING`, `FIRING`, `OVERHEAT`, ...). Audio hangs off the same places.
- The sim ticks at 60 Hz (`TUNING.fixedDt`); cars render interpolated between ticks. Online clients render snapshots
  (`NetCar`) and have no own-car prediction, so the player's own car is a replica there too.

## Goals

1. Every car has a gearbox that shifts by itself: RPM rises through a gear, the box shifts up near the shift point
   with a short torque cut, kicks down when you floor it at low RPM, holds its gear in a slide and in the air, and has
   reverse. Bots and online cars use the same box.
2. The engine sound follows RPM and load in real time and sounds different per class; a shift is audible (the RPM
   drop, the ignition cut, a mechanical clunk, a blow-off or exhaust pop depending on the class; a throttle blip on a
   downshift). Lifting off sounds different from pulling.
3. Cars, the road, weapons, the race and the menu all make sound; each map has an ambience bed and music.
4. The Master / Music / Effects sliders work (live, in a race and in the menu).
5. `npm run sim` stays green and deterministic. Audio code never runs headless and never touches the sim.

## Design decisions

- **The gearbox is cosmetic state stepped in the sim tick** (`vehicle/gearbox.ts`, pure, deterministic, stored in
  `CarState` so get/set round-trips it). It never feeds back into the forces: `RaycastVehicle`'s maths is unchanged and
  `npm run sim` numbers (laps, balance, AI pace) stay identical. Audio and the HUD only read it. A torque curve / shift
  cut can come later as a separate change with a balance retune.
- **Raw Web Audio, one system.** A thin `audio/` layer over `AudioContext` (buses, panners, an AudioWorklet for the
  engines). Babylon's audio engine is fine for one-shots, but the engine needs direct graph control and two audio
  systems would mean two volume and unlock paths. No new dependency.
- **Audio is a view, like `Particles`.** `RaceSession` gets an optional `audio?` (null headless and in the server); it
  polls car state each frame and receives the same one-shot calls the particles do. Gameplay code stays DOM-free.
- **Everything is synthesised in code.** No sample files: `src/audio/dsp.ts` is a shared pure DSP toolkit (seeded
  noise, biquads, delay lines, envelopes, seamless-loop and WAV helpers) that runs in Node too, so every render is
  unit-testable and can be written to WAV by a probe.
- **Engine sound: real-time synthesis in an AudioWorklet.** A pure `EngineModel` (combustion pulses at the firing
  rate with per-cycle variation, waveguide exhaust per bank, muffler resonances, intake roar, valvetrain, turbo) runs
  per sample. Pitched sample loops would shift the exhaust resonances with RPM (the "chipmunk" sound); a model keeps
  them fixed while the firing rate changes, follows the gearbox exactly (ignition cut on a shift, limiter chop,
  overrun crackle) and needs no load-time bank. The same model renders WAVs in Node probes. Fallback without
  `audioWorklet` (insecure contexts): a ScriptProcessorNode running the same model.
- **Effects** are pure recipes rendered once into buffers (variants per cue, lazily, cached); continuous sounds are
  looped buffers driven per frame. **Music** is composed by a seeded composer (theory-aware progressions, arrangement,
  fills) and rendered to three stems per track (base / drive / peak) with `OfflineAudioContext`, then mixed by race
  intensity.
- **Voice budget.** Engine voices for the player plus the 3 nearest cars (others silent); about 32 one-shot voices
  with priority stealing (explosions and warnings beat tyre noise). Distance attenuation and a low-pass by distance in
  `PannerNode`; Doppler done by hand (the engine model's time scale, one-shot `playbackRate`) from the relative velocity (Web
  Audio panners have no Doppler).

## WP1: gearbox model (sim)

New pure module `src/vehicle/gearbox.ts` (`stepGearbox(state, input, spec, dt)`, `rpmForSpeed`), state `{ gear (-1 R,
0 N, 1..n), rpm, shiftLeft, shiftDir, shiftSeq, load, limiter }`, numbers per class in `TUNING` resolved into `CarSpec`.

- **RPM** is wheel-locked: `v / wheelRadius * ratio * finalDrive * 60 / 2π`, clamped to `[idleRpm, limiterRpm]`.
  Below the 1st-gear launch speed it blends toward a launch RPM by throttle (a torque-converter feel). In a slide a
  share of the lateral speed adds to it (the revs flare); in the air (and in N at the grid) it free-revs with inertia;
  past the limiter it bounces.
- **Shift logic:** up at a throttle-dependent shift point, down under `downshiftRpm`, kickdown on a floored throttle at
  low RPM if the lower gear stays under the redline. Hysteresis plus a minimum time in gear stop hunting. No upshift
  while drifting or airborne. A shift takes 0.15-0.28 s during which the RPM eases to the new gear (a blip on a
  downshift); `shiftSeq` counts shifts for the HUD and sound.
- **Per class:** Striker 6 gears (idle 850 / redline 7200), Bulwark 5 tall gears (700 / 6200), Wasp 6 short gears
  (1000 / 8800), Lance 7 close gears (1100 / 9000). Top gear puts `boostMaxSpeedKmh` near the limiter, so a boost
  bounces it there.
- **Wiring:** `Car.update` steps the box after `vehicle.update`; `Car` exposes `gear`, `rpm`, `engineLoad`, `shiftSeq`,
  `shiftDir`, `shifting`, `onLimiter`. Forces untouched.
- **Checks:** `unit:` gearbox (upshift order, RPM drop and continuity at a shift, no hunting on a cruise or a ±1%
  wobble, kickdown, braking downshifts, reverse / neutral, air and drift, wrecked, determinism) plus a sim scenario
  driving a real car through the gears; every other suite unchanged.

## WP2: replication and HUD

- **Protocol (additive, stays v5, the `CAR_FLAG_STUCK` precedent):** `CAR_FLAG_THROTTLE = 256` (on throttle, for
  the on / off-load sound). Since the box has no physical effect, replicas simply step the same gearbox from the
  replicated velocity and that flag; no gear field is needed. `validate.ts` and `npm run netsim` cover the new field.
- **HUD:** a tachometer arc around the speed readout (bottom right, `ui/hud/Hud.ts:371`) with a redline zone, a large
  gear digit (R / N / 1-7) and a short shift flash. Same Babylon GUI primitives as the speed bar; works on replicas.
- **Sandbox:** the racer panel shows gear and RPM; a scenario check type `gear` (e.g. "gear >= 4 at t = 8 s") so
  scenarios can assert shifting.

## WP3: audio core

New folder `src/audio/` (browser only, never imported by the sim, server or `scripts/sim`):

- `AudioSystem.ts`: owns the `AudioContext` and the bus graph `master -> [music, effects -> (engine, sfx, ui),
  ambience]` with a limiter / compressor on master. Volumes from `settings.audio` (live on `updateSettings`);
  effects slider drives engine, sfx and ambience. Unlocks (`resume()`) on the first pointer / key / pad press in the
  menu. Suspends when the tab is hidden; a pause in a race lowpass-filters effects and ducks them.
- `Listener.ts`: follows the active camera each frame (the chase camera, and the rear camera while Look back is held).
- `sfx/SfxPlayer.ts`: pooled one-shot voices (buffer source + gain + panner) with priorities and stealing (pure
  selection logic in `sfx/voicePolicy.ts` for `unit:` checks), plus looped handles for continuous sounds. `sfx/cues.ts`
  declares each cue (recipe, variants, gain, pitch jitter, priority, distances, cooldown); `sfx/recipes/` render them.
- `RaceAudio.ts`: the per-race view (created by `RaceSession` when not headless, disposed with the scene). Each frame
  it reads the cars (speed, slip, surface, flags, gearbox) and runs the continuous sounds; the one-shot calls come
  from the same places that call `particles`.
- Settings: drop the placeholder hint; add an Engine volume slider only if playtests ask for it.
- Debug: `__game.audioStats()` (voices in use, stolen, buffers, context state), `?off=audio` / `?mute`, and an
  `?audiolab` page to audition the engines, every effect, the ambiences and the music (sliders for RPM / load /
  slip, shift buttons, a full-throttle run, a Doppler drive-by).

## WP4: engine sound

- `audio/engine/EngineModel.ts`: the pure engine model (see Design decisions), parameters smoothed per sample, a
  `timeScale` for Doppler. Profiles per class in `audio/engine/profiles.ts` (Striker: straight six; Bulwark: crossplane
  V8 burble; Wasp: high-revving turbo four with whistle and blow-off; Lance: screaming V10). Original sound, no
  real-car imitation.
- `engineWorklet.ts` wraps it in an AudioWorkletProcessor; `EngineVoice.ts` is the per-car runtime (gearbox state in,
  panner + Doppler for other cars). Events from the gearbox:
  - **Upshift:** ignition cut for the shift's duration, the RPM drop follows the sim, a gear-engagement clunk,
    blow-off valve "pssh" on turbo classes, sometimes an exhaust pop.
  - **Downshift / kickdown:** a throttle blip (RPM flare) and a lower clunk.
  - **Limiter:** fast gain chops at `limiterRpm` (on boost in top gear, or revving in the air).
  - **Lift-off:** crackle / pops on overrun above a set RPM.
  - **Wrecked / engine damage:** misfires and a rattle rising with engine part damage; silence when wrecked, a
    starter + catch on respawn.
  - **Idle at the grid:** revs on throttle during the countdown (the gearbox is in N there).
- The player's engine is mixed near the centre (slight exhaust bias to the rear); other cars are fully spatial with
  Doppler. Only the 4 nearest engines run; the rest are stopped, with a short fade when they enter and leave.
- Garage: the turntable car idles and revs when you change class (the menu preview is the best place to tune it).
- `unit:` checks: firing frequency matches `rpm / 60 * cylinders / 2`, levels and peaks, the ignition cut, determinism,
  render cost per voice-second; a probe writes WAVs and spectrograms of full-throttle runs.

## WP5: car and world sounds

- **Tyres:** squeal by lateral slip and longitudinal slip (braking, launch), scaled per surface; rolling noise per
  surface (asphalt hum, gravel crunch, grass swish, concrete city surface seams). The surfaces are already known for
  the skid marks.
- **Wind** by speed (and in the air); **suspension** thumps on kerbs, curbs and landings; **ramp landings** by impact.
- **Collisions:** a metal crunch scaled by the impact dv already used for damage (light / medium / heavy sets), a
  scrape loop while sliding along a building, barrier or rock, glass on heavy front hits.
- **Boost:** a whoosh on start, a burner loop while boosting, the boost pad trigger.
- **Water:** splash on entry, a muffled underwater filter on deep water.
- **Damage:** puncture pop and a flapping tyre loop, part breaks, the wreck explosion.

## WP6: weapons and items

One cue set per item (`docs/WEAPONS.md` roster), hooked at the same calls as their particles:
- **Pickup:** item box break + a roll "tick" and a reveal sting per item class (offensive / defensive).
- **Seeker / Tail-gunner / Hornet / Darts:** launch, rocket motor loop on each projectile (spatial, Doppler), lock-on
  beeps for the shooter, and the **MISSILE warning** tone for the target (stereo side matches the HUD warning).
- **Gatling:** spin-up, a fire loop at the round rate (not one sample per round), spin-down, overheat hiss and the
  cooled click; bullet impacts on cars and the world (`gunFx.impact`).
- **Shields:** ram plate hit, shield hit, shield break; **flares** pop and fizz; **oil** splat; **spikes** drop and
  the puncture; **barrier** drop thud and impacts; **mine** arm beep, proximity chirp, blast.
- **Explosions over distance (2026-12):** the sound travels at 343 m/s and plays when it reaches the (moving) listener
  (`RaceAudio.updateBlasts`, `soundArrived`); from 50 to 260 m the close recording blends into the distant one at constant power, with a
  falling lowpass and up to 45% lower pitch (`mixLogic.ts` `explosionLayers`). The level falls only 1.8 dB per doubling of the distance
  (other sounds: 6 dB) and fades out over the last 30% of the range (`blastCarry`).
- **Explosions** in sizes by `fxScale`, a distant variant (low-passed) and a short slap-back in canyons and between
  city towers (a per-map reverb send).

## WP7: race flow and UI

- Countdown beeps 3-2-1 and GO (the race clock already times it), lap complete, best lap, final lap, finish, place
  gained / lost (quiet), wrong way, missed gate, stuck hint, respawn.
- Menu: hover, select, back, slider tick, garage class / paint change, a start-race whoosh. Lobby join / ready.
- Pause: effects duck and low-pass, music stays (softer).

## WP8: music and ambience

- **Music:** a menu theme, one race track per map (or per theme: day / canyon / city day / city night), a results
  sting. Race tracks come as 2-3 stems (base, drive, peak) crossfaded by intensity: race start, close fight (a car
  within ~1 s), final lap, under fire. Music ducks under the countdown and big explosions.
- **Ambience** beds per map: forest (birds, wind in pines, lake lapping), canyon (dry wind, distant echo), city day
  (distant traffic hum, harbour gulls, canal water near the fountain and drawbridge), city night (low hum, distant
  sirens, neon buzz near signs). Point emitters on scenery data where it exists (the fountain, the canal, the lake).
- All generated: a seeded composer (key, tempo, progressions, arrangement, fills, risers) and an `OfflineAudioContext`
  renderer (drums, bass, supersaw pads, arps, lead, distorted power-chord synth, procedural reverb, sidechain pump).
  One track per map with its own tempo, key and style, a menu theme and a results sting. Ambience beds are long
  seamless synthesised loops plus randomly scheduled details (birds, gusts, horns, sirens).

## WP9: integration pass

- Mix: loudness targets per bus, a priority order (warnings > weapons > own engine > tyres > other engines >
  ambience), check it on laptop speakers and headphones.
- Performance: audio CPU in the frame (AudioWorklet off the main thread where used), voice counts in an 8-car pack race
  with every weapon active; the sim's `perf:` numbers don't change (audio isn't in the sim).
- Lifecycle: every race's nodes disconnected on dispose (`__game.audioStats()` back to zero between races; the
  browser-side counterpart of the leak check).
- Docs: `CLAUDE.md` (status, layout, URL flags), `docs/HANDLING.md` (gearbox section), `mapAssets.ts` comment.

## Order and dependencies

The gearbox (WP1-2), the engine model (WP4 core), the audio core and effects (WP3, WP5-7, ambience) and the music
(WP8) are independent and built in parallel against `src/audio/dsp.ts`. Then the integration: `RaceAudio` in
`RaceSession` (engines of the 4 nearest cars from the gearbox, continuous car sounds, the one-shot hooks next to the
particle calls), the App (volumes, unlock, pause, menu music and UI sounds, garage idle) and WP9.

## Decided

1. The gearbox doesn't change the driving (forces identical; it drives the HUD and the sound).
2. Every sound and the music are generated in code; no sample files.
3. Out of scope: manual shifting (the pad bumpers are taken: LB secondary, RB look back).


## Integration progress (2026-12-07)

Done: `AppAudio` (App-owned: system, volumes incl. `?mute`, unlock, suspend-when-hidden, UI player, music director, garage idle engine
with a rev blip), pause lowpass (`onAppState`), `?off=audio`, `__game.audioStats()`; `RaceAudio` per race (listener, engines, car loops,
one-shots, projectile motors, race flow, ambience emitters, music intensity); menu sounds (delegated hover / click / slider listeners,
garage, lobby join / ready, start); music wired (menu theme, race track prepared during the load and started under the countdown at
-6 dB duck, final lap, results sting); ignition cut now leaves about -9 dB; unit suite `race audio logic`.
Event -> cue map: see the header comments of `src/audio/RaceAudio.ts`. Not hooked: lock-on beeps (no shooter-side lock signal exists),
the mine proximity chirp, hornet motor loops (the swarm only plays its launch cue), the MISSILE warning's stereo side (the warning is flat).
Replicas have no crash size: online impacts are inferred from a sudden velocity loss (`RaceAudio.replicaCrash`). Metal scrape uses
`Car.inContact` (a chassis contact within 0.15 s), offline only.
Still to do: loudness / mix pass by ear, WP9 performance numbers on real hardware, `docs/HANDLING.md` gearbox section.
