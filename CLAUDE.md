# Lane War: Hostile Overtake (racing-game)

Lane War: Hostile Overtake (the repo is still `racing-game`) is a browser 3D combat racing game: kart-racer style gameplay (item boxes, weapons, boosts)
with a more realistic look — realistic cars, realistic weapons, impressive graphics and
solid physics. Think Burnout / Split/Second energy rather than a cartoon kart racer or a sim.

**Status:** the vertical slice and the plans since (v2 to v36, `docs/PLAN-v*.md`) are done, plus the v0.45 kill feed, v37 WP1-WP5 (eight car classes and perks, car looks and avatars; upgrades WP6 is open) and the v0.48 race end:
- **Strike HUD (v0.62.0):** slanted plates and lettering without panels. Canvas-drawn controls (`ui/hud/strikeDraw.ts` base `StrikeCanvas` + helpers: draw inside the control's box, `repaint()` only when a
  value changes): `strikePanels.ts` (position board top left, race clock, speed + rev bars from `HudState.rev`, health bar and number) and `itemStrip.ts` (three weapon tiles, desktop only; name + hint plate after a
  pickup, `TUNING.hud.pickupLabel`; AIM BACK only while Look back is held; refused press). Damage car and health number show only once hurt (always in the tutorial). Icons: `icons/glyphs.ts`, one drawing per item coloured by
  what it does (`ITEM_KIND`: attack orange, protect blue, trap yellow, speed purple). Players read **health**, never "HP" (it could be horsepower). Checks: `unit: hud weapon tiles`.
- **Battle arena (v40, v0.61.0, `docs/PLAN-v40-battle-arena.md`):** Single Player > Mode row (Race / Last standing / KO race, lives or time) on an arena map (`MapDefinition.arena`; Scrapyard, `maps/scrapyardArena.ts`; dev map `arena-test`): no laps or gates (`RaceManager` `noCourse`), `ArenaRules` fed by `RaceSession.onWreckResolved`, lives and respawn at `ArenaSpec.spawns` (`arena/spawnPick.ts`), R costs no life (cooldown). Bots: `ai/arena/` (`ArenaGraph` 2 m grid, `arenaDecide` Roam / Hunt / Fetch / Flee, `ArenaBrain`; `TUNING.ai.arena`). HUD: `ui/hud/arenaBoard.ts` in the position board, Tab scoreboard Lives / Deaths, kill feed ELIMINATED, results via `ui/menu/arenaResultsModel.ts`, no records. Offline only (online = WP5, not built); the arena has no menu entry online. `featurePreview.ts` `arena` is released (false). **Endgame zone (v0.61.0):** Last car standing has a shrinking safe circle (`arena/zone.ts`, `TUNING.arena.zone`: from 1:30 it closes from the corners to radius 34 over 150 s, 6 HP/s outside); bots go back in (`BotRaceView.arenaZone`, `ArenaBrain.retreatIntoZone`), the minimap rings it (`Minimap.setZone`) and the hazard plate warns; checks `unit: arena zone`, `arena: zone`. **Endings (v0.61.4):** `ArenaResult.ending` last / cap / early (End race) / draw (the last cars out on one tick share place 1) / wiped (solo, out of lives); a Restart resets the match in place (`ArenaMatch.restart`). **Spectate and zone sound (v0.61.1):** the spectate bar reads place / lives / KOs in an arena (`ui/hud/spectateText.ts`); cues `zoneWarn` / `zoneClose` / `zoneAlarm` (`RaceAudio.updateZone`). **KO rate (v0.60.1):** arena-only numbers `TUNING.arena.damageScale` (1.5: `CarHealth.scaleDamage` at match setup) and `TUNING.arena.roll` (flat item weights through `GameContext.arenaRoll`), `TUNING.ai.arena.dartConeDeg` / `hurtWeight` / `huntNearM`; probe `scripts/probes/arenaKoRate.ts`, pinned by `arena: KO rate`. Checks: `unit:` arena suites, `sim -- arena`, ui-shots `results-arena`.
- **Gamepad rumble (v41, v0.53, `docs/PLAN-v41-rumble.md`):** presentation only, no wire change. `input/rumbleMix.ts` (pure `RumbleMixer`: one-shot envelopes per kind with
  cooldowns, continuous channels scrape / surface / gatling / boost / incoming, soft clip to a cap, mute while a big pulse starts, output quantised), `input/rumbleEvents.ts` (pure event
  to pulse maps; crash / landing use the audio's `impactCue` / `landingCue`), `input/rumbleDriver.ts` (`RumbleDriver`: first usable pad with `vibrationActuator.playEffect`,
  one 90 ms `dual-rumble` effect every 60 ms or at once on a change, `reset()` / zero effect on stop, never throws, gives up on a pad after 3 failures; the App builds it unless
  `?off=rumble` or no `navigator.getGamepads`), `race/rumbleFeed.ts` (`RumbleFeed`, read-only view of the own car). `RaceSession.setRumble(sink)` / `updateRumble` once per frame,
  one-shots from `showDamageNumber` (own car), `explosionAt` / the `explosion` event, and the feed's own crash / landing read of the view car (`Car.impactSeq` / `lastImpactDv`, air time
  then touchdown; no audio needed). `App.syncRumble` is the only `setActive` caller (race state, tab visible and window focused). Setting `UserSettings.vibration` off / low / high (default high),
  Settings > Controls row with a test pulse (hidden on a phone without a pad). Numbers: `TUNING.input.rumble`. Debug `__game.rumble()`. Checks: `unit:` rumble mix / driver / event mapping / setting.
- **Race progress round the minimap (v0.50):** every round minimap (the radar: touch, grand maps, or the setting), and the square map on a one-lap grand
  map (`showsCourseProgress`; never in the tutorial), draws the race progress on its edge: a line round the rim (square: along the rounded border) from
  12 o'clock clockwise back to a chequered start / finish, the part of the whole race driven in the accent colour, lap lines over several laps else the
  sector starts (`courseTickFractions`, `HudOptions.courseTicks`), the view car as a dot centred on the line (it may draw past the panel edge: `Minimap`
  does not clip and widens its redraw rectangle, `COURSE_OVERFLOW`); "9.4 KM LEFT" (the race, rounded up to 100 m, FINISH at the line) stands in the lap's place on a one-lap race, else just
  outside the minimap (above it, under the radar on touch: `hudLayout.ts` `courseLabelPose`). Pure `ui/hud/courseProgress.ts` (`ringPoint`,
  `roundRectPoint`), drawn by `Minimap.drawCourse` (`setCourse`), shown by `Hud.updateCourse`; `HudState.courseFraction` / `courseLeftM` from
  `RaceSession.hudState`. Checks: `unit:` course progress.
- **Keyboard remapping:** Settings > Controls lists every rebindable action (`input/keymap.ts` `KEY_ACTIONS`: the 10 driving actions, scoreboard, end race) with
  a Key and an Alternative slot: click, press the new key (Esc cancels, Backspace / Delete clears; `ui/menu/keyCapture.ts` takes the press in the window capture
  phase, MenuUi skips it), a key in use moves to the new action ("F moved from Front fire", unbound actions in red), Reset to defaults. Saved as
  `UserSettings.keyBindings` (only the changed actions; `sanitizeKeyBindings`, no version bump), applied at boot and live (`setKeyBindings`). Everything reads the
  active map: `Input.poll` (`keysFor`; a bound key's browser default is prevented in a race), App UI keys, HUD prompts (`promptKey`), tutorial text. Left / right
  modifiers and the two Enters are one key (`canonicalKey`, `matchCodes`); Esc / Meta / F5 / F11 / F12 are reserved; spectate keys follow Primary / Secondary +
  the arrows (`spectateKeys`). `bindings.ts` `KEY_BINDINGS` are the defaults. Gamepad buttons are not rebindable. Checks: `unit:` key remap suites.
- **Race end and the next race (v0.48):** a race with bots ends when every racer, bots included, is done (`RaceSessionOptions.waitForBots`: offline
  single player and every online race; off by default, so sim scenarios keep the old "last human" rule), with a cap of `TUNING.race.botWaitS` (150 s) after
  every human was done. Pure rules in `race/raceEnd.ts` (`onlyBotsLeft`, `humansDone`, `raceDone`, `nextMapId`, `votedNextMap`). The finished player spectates
  (spectate "auto" with waitForBots); once only bots are left the player (offline, `setEndRaceRole("self")`) or the host (online, `"host"`; guests see
  WAITING FOR BOTS) ends it with Enter / pad A (`UI_ACTIONS` `endRace`), the touch END RACE button or the pause menu's End race (`App.endRace`,
  `RaceSession.endRace` / `endRacePrompt`; online the `endRace` message, host only, `ServerRace.endRace`); the bots are placed by progress. Then the next race
  starts by itself on the next map in `MAPS` order with its default laps: offline the results count `TUNING.race.nextRaceSeconds` (Next race / Stay / Restart /
  Back to Menu; `App.nextRaceAt`, `startNextRace`, `cancelNextRace`); online the server arms it at the race end (`server/nextRace.ts` pure plan, `GameServerOptions.nextRaceS`
  (0 = off, netsim rigs default off), `resultsToLobbySeconds`, `waitForBots`), lobby votes move the map until the host picks one, `LobbyInfo.nextRace {inMs}` shows
  "Next race starts in N s" with a host Cancel (`cancelNextRace`); additive protocol, no version bump. Leaving instead of ending it (pause menu: Restart, Quit, Leave cup) once the own car is done
  banks the race first (`App.bankBeforeLeaving`, `RaceSession.settle`): record, cash and cup points; a Restart leaves the cup points to the new run. The results focus
  their primary button (`ui/menu/resultsActions.ts`) and take no key held from the race. Checks: `unit:` race end / next race countdown / results / leaving, `race end:`
  scenarios, netsim `botWaitNet`, `endRaceNet`, `nextRaceNet` (`allIdle` runs with `waitForBots: false`). Online, until the server's loop runs (players still
  loading, `ReplicaSource.waitingForStart` = `NetClient.awaitingStart`) the HUD shows WAITING FOR PLAYERS… instead of a frozen "3" (`HudState.waitingForPlayers`).
- **Car looks and avatars (v37 WP5, v0.47):** `vehicle/carLook.ts` (pure, shared by menu, settings, server and shader): `CarLook` = paint, finish
  (`CAR_FINISHES` gloss / metallic / pearl / matte / satin, `FINISH_PARAMS`), secondary colour, procedural livery drawn in `CarPaintPlugin` from the car's local
  position (`CAR_LIVERIES`: roof, lower, twin, side, checker, camo, hex, roundel with a race number), rim colour, window tint. Cosmetic only. A look per class
  (`UserSettings.carLooks`, `classDefaultLook`, `App.lookFor` / `saveLook`); wire `look` next to the old `color` (`CarLookWire`, additive). Race setup and lobby
  show the car with a **Customize** button (left) and Set as default / Default car (right) that open the garage over the setup (`MenuUi.customizing`, screen key
  `<kind>:customize`); the garage camera follows its framed shot with a critically damped spring (`garageCamera.ts` `followShot` / `stepShot`, `SHOT_SETTLE_S`).
  Menu lists keep their scroll over a re-render (`MenuUi` scroll memory; `data-own-scroll` opts out) and long lists show "▲ / ▼ N more" (`garageView.ts` `scrollingList`).
  **Avatars** (`race/avatars.ts`, pure): 30 round pictures `public/assets/avatars/p01..p30.webp` (20 drivers, 6 animals, 4 masked; cut from one grid image by
  `node scripts/slice-avatars.mjs <grid.png> <outDir> <cols> <rows>`), picked from a dropdown on the own Field row (`UserSettings.avatar`, a random driver on first
  start), shown in the Field list, Tab scoreboard and results. Bots: a fixed avatar per name (`DRIVER_AVATARS`, else `avatarForName` hashes over the drivers);
  offline setup shows the bots' real names from a per-app-start shuffle (`race/botNames.ts`, `RaceSetup.bots.names`, the seeded pick when absent) and a BOT chip.
  Online: `hello.av`, `setAvatar` (validated, rate limited), `LobbyPlayer.av`, `NetRacer.av` (additive, no version bump). Checks: `unit:` car look / avatar /
  bot names / garage camera suites.
- **Eight car classes and perks (v37, v0.46, `docs/PLAN-v37-cars-and-customization.md`):** four more classes: **Hauler** (pickup truck: off-road, tough, open bed with a
  tailgate part), **Torque** (muscle car: the fastest 0-100, the widest powerslide, weak brakes), **Interceptor** (pursuit sedan: second top speed, never the worst at a stat),
  **Courier** (panel van: the most HP (125 / 0.92, 4 missiles to wreck), the slowest 0-100 and tied with the Bulwark for the slowest lap; twin rear doors `rearDoorL` / `rearDoorR`).
  Each has its own `carBody` profile (new optional fields: `bed`, `panels.rearDoors`, `rearMount`, `accents.hoodScoop` / `doors` / `slider` / `roofRack`, `aero.rear.onLid` / kind `"none"`),
  damage parts (`PartDef.hangByBody`) and engine voice. **Perks** (`CarPerk`, `TUNING.carClasses.<id>.perk`, frozen as `car.spec.perk`; item numbers per car from
  `itemMetaFor(id, perk)`): Striker Boost fuel +20%, Bulwark Rear guard 80 HP, Wasp +1 Flares / Smoke, Lance 3 s spawn protection, Hauler +1 drop-item charge, Torque a push
  out of a clean powerslide exit (`driftExitPush`, +3-5 km/h), Interceptor **Takedown** (+25 HP per credited wreck, `RaceSession.applyTakedown` after `emitKill`, HUD "+25 TAKEDOWN"),
  Courier Gatling +30% rounds and a 7-missile Hornet. No wire change (`PROTOCOL_VERSION` 14 is for the class ids). The tutorial runs without perks (`noPerk`). The garage shows a PERK line.
  Balance checks are by role (`carScenarios.ts` `PACE` / `HEAVY`). Drift tables cover all eight (`tune-drift.mjs` takes its classes from `CAR_CLASSES`; `--classes a,b` re-tunes only those and keeps the other entries; a bare `--bake` rebuilds from `node_modules/.cache/tune-drift`, which may hold stale outcomes).
  Checks: `unit:` car perks / sedan and muscle car bodies / panel van body, `perks:`, `cars:`, `balance:`.
- **Steady frame rate (v36, v0.44, `docs/PLAN-v36-frame-rate.md`):** fewer draws for the same picture. Depth for atmosphere / snow / rain comes from the main pass's prepass
  (`effects/sceneDepth.ts`; only water has its own small depth pass, `Water.ts` `underWater`), casters are tested per cascade (`effects/shadowCulling.ts`), probe faces are spread
  over frames (`effects/probeSlices.ts`), the motion mask draws one merged outline per class as thin instances, `effects/viewCulling.ts` hands Babylon only enabled meshes and drops
  opted-in small ones (`setViewCull(mesh, { cullSmall, viewRange })`: only for meshes that stand still), idle passes leave the post chain (`effects/postChain.ts`). All culling switches on at the
  end of `RaceSession.warmUp`. **Frame pacer** (`app/framePacer.ts`, pure; setting `steadyFrames`, default on, used while the frame cap is off): locks to an even fraction of the refresh rate
  (120 -> 60 -> 40 -> 30) when the full rate cannot be held. Frame times come from the animation frame's timestamp (`app/frameStamp.ts`): `performance.now()` intervals hide judder.
  The frame dt is snapped to whole refreshes of the display: `FrameClock.next(dt, displayPeriod)` gets the pacer's period (v0.45.1). The clock's own estimate is the lock's interval at 1/3 of the
  refresh rate and under, and cut every late frame to a normal one (camera hitch, catch-up jumps); `smoothness: FrameClock` checks late frames at a lock.
  The pacer's period gets longer only on menu / lobby callbacks (`observe(dt, menu)`, 10 s): slow frames of a race, loading slices and the pause menu look like a slower screen (`unit:` frame pacer display period).
  Warm-up step 4c draws one mesh of every variant (`ViewCulling.warmDraw`): the GPU builds a pipeline at the first draw, a 40-250 ms stall `perfCounters()` does not count (the probe's `drive.pipelines` does).
  The Show FPS readout counts drawn race frames over 0.5 s windows (`app/fpsMeter.ts`, fed by `App.frameBody` with the real elapsed time, `RaceSession.setFps`):
  Babylon's `engine.getFps()` counts every animation frame callback, also those the cap / pacer skip, so it reads the refresh rate (`unit:` fps meter).
  Light shafts are off (`TUNING.graphics.lightShafts.strength` 0: the old pass never showed any). Measure with `node scripts/perf-probe.mjs --dist <build>` (CPU / GPU ms per map at
  12 spots, `--drive`, `--shots`, `--headed --vsync --pacer` for real-display judder); debug `__game.pacer()`. Checks: `unit:` frame pacer / stamps / shadow cascade / view culling / probe / shaft suites.
- **Kill feed (v0.45):** Counter-Strike style "KILLER [icon] VICTIM" lines top right (touch: under the position board; `ui/hud/KillFeed.ts`, DOM, positioned from
  `Hud.killFeedAnchor()`; 5 lines, 6 s, 9 s for lines with the local player, who reads YOU in orange: `TUNING.hud.killFeed`). Pure `race/killFeed.ts`: `resolveKill` decides each wreck once
  in `RaceSession.drainPass` where the sim is authoritative (the wrecking `DamageEvent` is held until `car.wrecked`: it can come a tick earlier), credited like a ledger KO; causes are
  the 17 items (item art) or `ENV_KILL_CAUSES` crash / water / ice / fall / train / aircraft / bridge / container / rockfall / world / wreck (flat glyphs, `ui/hud/icons/killCauses.ts`;
  world hits via `worldHitCause` from `onWorldHit`). Online: the server broadcasts `kill {car, by, c}` (additive, no version bump; `isNetKillEvent`). Off in the tutorial.
  Debug `__game.killFeed()`, `killFeedTest(victim, killer, cause)`. Checks: `unit:` kill feed suites, `events:` / `rockfall:` name the hazard, netsim `worldEventsNet`.
- **Clean road surface (v0.44):** no ground stands in a road and no line runs across a junction. `track/clearRoad.ts` (pure, last step of the terrain heights, the coarse LODs and the ice sheet): terrain
  points sit 6 cm under the road, but the flat triangles between them cut through a road that dips, banks or curves; their corners are lowered until every road sample is clear (only lowers; the collider follows).
  `track/roadOutline.ts` (pure): where a branch forks or merges, or the road crosses itself at street level, edge lines, kerbs and curbs stop where they lie on the other road, so they follow the outside of both
  and meet; taper chevrons and street furniture on another road are dropped. A branch's control points must not lie behind the one before (the road folds over itself) and it must be level with the main road while
  they overlap. Checks: `unit:` clear road, road outline runs, road lines on / ground under the road on every menu map; probe `node scripts/run-ts.mjs scripts/probes/roadClip.ts all` (what covers the road, per mesh).
- **Branches beside a tunnel, jump run-ups (v0.44):** tunnels are on the main road only, and a branch shares its lap distances: `track.inTunnel(distance, piece)` is 0 on a branch
  (pass `NearestResult.piece`: camera depth, car dark, rain / snow, reverb, Skyhammer cover) and `TunnelShape.locate` ignores points more than 10 m outside the tube (the chase camera was
  pulled into Thames Reach's tunnel from the street beside it: a grey screen). A car wrecked on a mandatory jump's run-up respawns at the run-up start like one that fell
  (`Jumps.runUpAt`), and bots throw no harpoon from `TUNING.ai.combat.grappleJumpPadM` before a run-up. Checks: `unit:` a branch beside a tunnel, `jump:` wrecked on the run-up / no harpoon.
- **Rainbow and parked vehicles (v0.44):** `weather.rain.rainbow` (0..1, Thames Reach only) draws a rainbow opposite the sun inside the rain overlay's shader (`effects/Rainfall.ts` `rainbow()`, GLSL + WGSL,
  uniforms `uP8` / `uP9` / `uPA`: no pass, texture or shader variant of its own): a 42 degree ring round the antisolar point plus a faint secondary, hidden by anything nearer than
  `TUNING.weather.rain.rainbow.nearM`, above the horizon only; `rainMath.ts` `rainbowStrength` (rain, tunnel fade, a sun under 40 degrees), `unit:` rainbow strength and rings. The parked taxi, black cab and
  double-decker (`scenery/CityGeometry.ts`) are swept silhouettes with window / lamp panels 3 cm proud of the skin and round wheels (`sweepX`, `sidePanels`, `facePanel`, `wheels`); `Soup.box` takes
  y0 and y1 (not a height): boxes entered as a height turn inside out and flicker.
- **Checkpoint globe and missed watch (v0.43):** the next gate is a big translucent globe resting in the road instead of posts (`race/CheckpointGates.ts`: one unit sphere per road the gate stands on
  plus a spare set for the pop, one small unlit `ShaderMaterial` each, `effects/checkpointGlobeShader.ts` GLSL + WGSL: clear middle, HDR fresnel rim, glow band at the road, rising bands, fades as the camera
  nears or is inside; cyan, yellow on the start / finish line (hidden until its first crossing), red when missed; the passed globe expands and fades; `TUNING.race.checkpoints.globe`; no depth write, built in the constructor before the warm-up). The view car is told
  at once that it drove past the next gate: `race/missedGateWatch.ts` (pure, once per frame from `RaceSession.updateMissedWatch`: 6 m past the gate along the lap for 0.25 s, 1 s after an arc jump, never
  for a gate the car crossed itself, `TUNING.race.checkpoints.missedWatch`) is merged into `HudState.missedCheckpoint` (banner, `missedGate` cue, globe colour; `missedGateDist` / `missedGateAngle` feed the
  banner's arrow and "Go back 85 m", the reset hint names the device's control) and suppresses WRONG WAY while it is up. Presentation only. **Rule change (RaceManager):** the next gate (or a twin)
  is passed in EITHER direction, so a car that ran past it can back up through it; the armed finish line counts one lap backward, the unarmed start line and any gate that is not `next` stay forward only,
  one backward pass per tick, a later forward re-crossing does nothing. Checks: `unit:` missed gate watch, `backwardPass` scenario, netsim `backwardGateNet`.
- **Car damage v35 (`docs/PLAN-v35-car-damage.md`):** cars crumple where they were hit, presentation only (never read by handling, HP or hits). 10 body zones
  (`vehicle/bodyDamage.ts`: 8 sectors of 45 degrees, roof, underbody; `CarHealth.body` 0..100, shown as levels 0..7, packed in 30 bits, `NetCar.bd`, additive), fed by the
  health a hit really cost (`TUNING.damage.body.gain`; level steps `BODY_LEVEL_AT`: one Seeker in the nose takes bumper and hood off). Geometry (`vehicle/carBody/`: `damageBuild.ts` cut and split meshes cached per class, `damageParts.ts` part table with
  hang / crack / gone levels, `innerStructure.ts` bay, beams and cabin behind missing panels, `foldModel.ts` + `deform.ts` the pure deformer): the same meshes and draw calls as an
  undamaged car; a level change rewrites vertex buffers in place (`VertexBuffer.update`, never `updateVerticesData`), one car per frame (`vehicle/damageSchedule.ts`: the viewed
  car first, then the nearest within 60 m; a repaired car at any distance). Wheels, colliders and mounts' physics never move; weapon mounts follow their panel (`damageFollow.ts`).
  Surface (`surfaceWear.ts`, `CarPaintPlugin` `CAR_WEAR`, one uniform array, no texture or varying; `CarLensPlugin`: cracked glass, lamps out, also the night headlight by
  intensity only). Flying parts (`effects/PartDebris.ts`, pure `partDebrisMath.ts`): 12 pooled meshes (6 on low), thrown only for a rise seen live; a wreck (`wreckLevels`)
  throws the rest plus one or two wheels. Setting `GraphicsConfig.carDamage` off / low / high (Graphics > Car damage, `?off=carDamage`): low and touch use the plain mesh density and
  no paint wear. Debug: `__game.damageDemo(level, car)` (0 repairs), `setBodyDamage(zone, level, car)`, `bodyDamageStats()`. The sim and the server build none of the geometry.
  Checks: `unit:` body damage / damage parts / deform / car damage / part debris suites, netsim `bodyDamageNet`.
- **Weapon models v34 (`docs/PLAN-v34-weapon-models.md`):** the garage weapon shapes are the race visuals: `core/geo/` (mesh builder), `weapons/models/` (pure
  `buildWeaponModel(id, "near" | "far")`, projectile and hazard models, per-scene shared geometry `weaponMesh.ts`, near / far switch `detailSwitch.ts`),
  `vehicle/carBody/weaponMounts.ts` (roof / hood / deck mounts, loaded rounds = index ranges), `MissileVisual` and `HazardFx` draw one mesh per
  projectile / hazard. Budgets near <= 3000, far <= 600 triangles (`unit: weapon models`). Headless sim and server build none of it. The gatling's muzzle flash is
  not a mesh: `GunFx.muzzle(car)` draws one HDR billboard pulse per round (halo, core, tapered tongue, 2-4 jets: `SHAPE_FLAME`) at the barrel tips in the rendered
  pose, alive only while `gunFlashActive` holds (`gunFxMath.ts`: no path leaves it lit); night lifts the weapon material in `CarModel.setNight`.
- **Menu backdrop v33 (`docs/PLAN-v4-loading.md`, "Boot splash and the menu backdrop"):** two scenes per menu visit, both built
  behind the splash and kept until a race starts (`ui/menu/Backdrop3D.ts`): the flyover of ONE map (screens without a car) and a
  detailed **garage room** with the player's car on a turntable (`ui/menu/garage/`: `GarageScene`, `garageRoom`, pure
  `garageCamera`; garage, race setup and lobby screens). Picking another map never changes the backdrop, so the visible menu
  builds and compiles nothing. Never hand a scene's environment texture to a car: disposing a car disposes its textures and a
  scene without its environment throws every frame (black screen); use `CubeView` (`Environment.reflectionEnv()`).
  `MAX_LAPS` (`net/protocol.ts`, 6) bounds the lap selector and the server; every map's `defaultLaps` must fit (`unit:` protocol).
- **UI v30 (`docs/PLAN-v30-ui.md`):** name **Lane War: Hostile Overtake** (`ui/theme.ts` `GAME_NAME` / `GAME_TAGLINE`; earlier pick Tyre Fire); self-hosted OFL fonts (`public/assets/fonts/`: Saira Stencil One display,
  Saira Condensed UI), tokens `--tf-*` in `src/ui/theme.css` mirrored for Babylon GUI in `src/ui/theme.ts` (the HUD loads the
  faces before it is built: `ui/hud/hudFontReady.ts`). Single player and the online lobby are ONE race-setup screen
  (`ui/menu/raceSetupModel.ts` pure model, `raceSetupView.ts`, `raceSetup.css`): track rail left (chat under it online,
  a drawer only when there is no room: `chatModel.ts` `chatPlacement`), car turntable centre (framed into the free stage,
  `Backdrop3D.frameCar` `centerY`), Race settings above the Field right, footer Back/Leave left, Start right. The car is a
  per-session pick starting from the default car (`App.sessionCar`, "Set as default"); main menu Garage = the default car.
  Window tiers (`ui/menu/layoutTier.ts`, `data-tier`: wide / ultrawide / narrow / short / compact with tabs). Lobby chat and
  track voting (additive protocol: `chat` / `chatHistory`, `vote`, `LobbyPlayer.vote`; `server/chat.ts` cleaning, rate limit,
  history; netsim `chatNet`, `voteNet`); a local chat mute per player (row menu, by id and name: kept over a rejoin, `ChatFeed.syncMuted`). Online results return to the lobby by themselves after `TUNING.race.resultsToLobbySeconds` (8 s). Debug fixtures `?debug&uifixture=<name>` (`ui/menu/uiFixtures.ts`) and the screenshot
  harness `npm run ui-shots` (needs `npm run dev`; `scripts/ui-shots.mjs`, playwright-core, SwiftShader WebGL).
- **Bot brains v32 (`docs/PLAN-v32-bot-brains.md`, `docs/AI.md` "v32: blocked roads"):** bots plan a path round what stands on the
  road (`ai/Obstructions.ts` + `ai/Corridor.ts`, called from `Tactics.planCorridor`: clear / squeeze / shut), plan their unstuck
  (`ai/Escape.ts`: reverse + forward arc on the hazard grid, blocker memory, standing cars as discs; a moving car within 15 m keeps
  the old fixed reverse), change lane up to 30 m before a fork when a crane shuts theirs and back out to the fork when a box lands
  ahead (`ai/routes.ts`, `TUNING.ai.route.lateM`), slow for a flood that a phase starts mid-race (`ai/floodCap.ts`), and pick the
  other pass side when the line swings across the road (`swingSideM`). `RaceManager.isAhead`: a car that runs wide past the finish
  line is now flagged missed. Measurement probe `scripts/probes/aiBlocked.ts` (baseline `docs/bot-baseline-v32.json`; pack sums
  need 72+ races to compare), `aiCrossQueue.ts`, `aiDodge.ts`. Checks: `unit:` corridor / escape suites, `ai:` parked car, two
  parked cars, car across the lane, backs out, crane, flood, slow car.
  **Jams (v0.42, `docs/AI.md` "Jams"):** a bot that stopped mid-race keeps planning (`Tactics.hasRaced`), backs off at once, and the car with its nose on the
  obstacle plans its way out even in traffic (`nosedIn`). Why is a bot slow in a sim race: `node scripts/run-ts.mjs scripts/probes/aiRaceTrace.ts <map> [seeds]`
  (`debug/raceTrace.ts`, `BotDriver.explain`; sim only, read-only; failing pack checks print it).
- **Maps v31 (`docs/PLAN-v31-maps.md`): live hazards and long laps.** Six more menu maps and the systems behind them:
  - **World events** (`MapDefinition.events`: `TrainEventSpec`, `AircraftEventSpec`, `BasculeEventSpec`, `CraneEventSpec`): a pure
    schedule from the world seed and the tick (`race/worldEventMath.ts`: period, jitter, warning and occupied windows), run by
    `race/WorldHazards.ts` (one ANIMATED Havok body per moving part, posed before the physics step; a lethal contact above
    `TUNING.world.lethalSpeedMs` wrecks the car, `HitKind` "world", spawn protection still saves it). Crossings have lights and
    barriers, a horn / jet cue and a HUD warning (`race/hazardWarnings.ts`, `ui/hud/HazardWarning.ts`: `TRAIN 4s`, `AIRCRAFT`,
    `CRANE 2s`). **Rockfall** (`MapDefinition.rockfall`, `race/Rockfall.ts`, pure): rumble + landing reticle, ballistic boulders
    that wreck, then rest as shatterable obstacles; a blast near the cliff (`triggerByBlast`) starts a fall credited to the shooter.
    Nothing is replicated but `worldHit`, `rockfall` and the snapshot `rocks` list. Bots read the schedule like the lights
    (`ai/worldHazards.ts`). Effects `WorldEventFx`, `RockfallFx`, models `effects/worldModels.ts`.
  - **Mandatory jumps** (`MapDefinition.jumps`, `track/jumps.ts` + `race/Jumps.ts`): a kicker and a landing over a gap with a
    fall zone ("fell" wreck, respawn before the run-up); `vDesign` clears the gap for the slowest drivable car (Bulwark, damaged
    engine) with a launch assist on the run-up; bots take the lip as a speed floor; `RampSpec.whileJump` = a ramp that exists only
    while its jump is enabled (Tower Bridge half raised). **Force zones** (`race/ForceZones.ts`: jet blast, wake, crosswind, spray).
    **Rain** (`theme.weather.rain`, `effects/Rainfall.ts` overlay + lens drops `GraphicsConfig.rainLens`, `RainWorld`, wet grip and
    aquaplaning in puddles `vehicle/wetGrip.ts`). **Course phases** (`MapDefinition.phases`, `race/CoursePhases.ts` pure +
    `PhaseRuntime`: lane closures, surface changes and closed branches by leader lap / time / event; net `phase` event + snapshot
    `phases`). **Route branches** (`MapDefinition.branches`, `track/branches.ts`, `RoadNet`, `routeViews`: a second road between two
    lap distances, mapped lap distance so gates / standings / anchors work; bots choose per pass, `ai/routes.ts`; a respawn on a
    closed lane takes the open one, `roadAnchor.openRoute`).
  - **Long maps** (WP7): tiled terrain with per-tile LOD and colliders only near the road (`TerrainSpec.tiles`,
    `track/TerrainTiles.ts`), HUD sectors and an overview (`ui/hud/sectorModel.ts`, `overviewModel.ts`), a sun that sinks over the race
    (`theme.sunSweep`) and a dusk-to-night blend (`effects/nightBlend.ts`); warm-up dedupes by shader variant (`warmVariantKey`).
    Grand maps default to 1 lap; phones use the reduced-detail profile.
  - **Maps:** **Container Port** (~1.6 km, ~55 s, 6 laps: container canyons as two-lane branches, gantry cranes that drop a
    container across a lane, straddle carriers, a figure eight over a container bridge with a half-width kicker);
    **Iron Gorge** (~4.6 km, ~1:57: three level crossings, quarry rockfall and a lap-2 blast that closes a lane (a boulder pile with straight tapers: `"debris"` closures draw as rubble,
    `closeLane.innerEnd` slants the edge), a rock tunnel and a
    mandatory jump over the collapsed bridge; the railway runs level through crossing 3 in cuttings (`TerrainSpec.cuts`) and two
    tunnels whose lit mouths end in a solid dark wall); **Meridian International** (airport, 5.4 km, ~2:11: taxiway crossings with
    airliners, a lethal landing that rolls out along the runway straight (`AircraftEventSpec.rollout`, bots move beside it), jet
    blast and wake zones, open run-off without barriers (`barriers: false`) and hand-placed gates, hangar and terminal sections); **Thames Reach** (London in the
    rain from OSM at 0.85 scale with four strip cuts, ~3:02, 2 laps: Westminster, Trafalgar, the Embankment, Tower Bridge as a
    bascule with a half-raised mandatory jump, Blackfriars branch B, Tooley Street viaducts; 12+ landmark models,
    `scenery/LandmarkModelsLondon.ts`); **Five Boroughs** (Manhattan and DUMBO at dusk from OSM at 0.9 scale, six strip cuts,
    16.7 km, ~6:50, 1 lap: two forks (Madison Square, Times Square), Brooklyn and Manhattan bridges, DUMBO freight crossings, the
    FDR construction-gap jump, night falls over the race; `scenery/landmarks/newYork*.ts`); **The Long Haul** (grand, ~15 km,
    ~5:00-5:10, 1 lap: coast with a flooding road and a headland branch, forest climb into rain, snowy summit with rockfall, ice,
    a tunnel and a gorge jump, valley descent). City data: `node scripts/city-osm.mjs <london|newyork> fetch|build` (configs in
    `scripts/cities/`, ODbL credit).
  - Checks: `unit:` world / events / rain / branches / long map / per-map suites, `events:`, `rockfall:`, `jump:`, `branches:`, `phases:`, `thames:`,
    `meridian:`, `gorge:` scenarios, grand-lap sector checks (`aiLongScenarios.ts`), `balance:` on every menu map (the under-fire
    model counts 3 hits per minute, so long laps weigh like short ones), netsim per map (`worldEventsNet`, `branchNet`,
    `ironGorgeNet`, `longHaulNet`, `container-port-race`, ...). Dev maps `events-test`, `jump-test`, `rain-test`, `branch-test`,
    `long-test`, `nyc-landmarks`.
  - **WP14:** menu map cards show size (Sprint / Circuit / Grand), lap time and hazard icons, and the track rail lists them in a fixed mixed order of sizes and settings (`maps/index.ts` `MAPS`, dev maps last)
    (`ui/menu/mapCard.ts`, `hazardIcons.ts`); tutorial chapter 7 "World hazards" on Training Grounds (a timed level crossing, a
    puddle, a 28 m mandatory jump, a rockfall; `TUTORIAL_VERSION` 4, objective `reach`); `PROTOCOL_VERSION` 13 (the v31 wire
    additions). Known gaps: no dam model on The Long Haul and its lap is short of the 6:30 target; the sun sweep
    does not move the sky image; Tower Bridge only lowers / half raises; no dedicated granite river wall in London.
- **Menu (HTML overlay):** a **What's new** button under the logo opens the release notes (`ui/menu/releaseNotes.ts`, per day: Gameplay, New / Also new, Bug fixes); single player with map selection, then a garage (car class, paint, stat bars, 3D turntable
  preview), online lobby (the same turntable car and stat bars, `garageView` pieces, the camera framed into the stage
  between the panels: `MenuBackdrop.frameCar`), graphics/audio/controls settings, pause and results, and a Credits screen. A map's optional
  `MapDefinition.credit` shows in the map selection and the lobby. The loading screen has Cancel (also Escape / Back).
- **Twelve maps** in the menu: the six below plus the six v31 maps (next entry; dev maps: the flat test oval since v13 and the v31 test maps, debug mode only); Pinewood Ridge (hills, banked hairpin, bridge crossover, lake); Sunset Canyon (sweepers, canyon walls);
  Canal Quarter (city, golden hour: squared corners, old-town alleys, a fountain loop, a plaza chicane, the harbour
  sweeper and a drawbridge jump over a canal: `maps/canalQuarter.ts`, a kicker with a deck gap, `RampSpec.gap`);
  Skyline Loop (city at night, hard: `maps/skylineLoop.ts`, a cloverleaf figure eight: a banked 270 degree spiral climbs
  to an 11 m expressway that crosses over its own feeder street, an elevated sweeper, a kicker at the top of the
  off-ramp, a diagonal avenue and a four-corner zig-zag between towers; elevated decks get parapet lamps, flared
  parapet starts `BridgeSpec.flare`, `TerrainSpec.bridgeFloor`, `CitySpec.reach`);
  Frostline Pass (snow, `maps/frostlinePass.ts`, `docs/PLAN-v8-snow.md`): see the snow map entry below;
  Stockholm (v17, `maps/stockholm.ts`, `docs/PLAN-v17-stockholm.md`): the real city centre from OpenStreetMap at 0.55 scale
  (`scripts/stockholm-osm.mjs fetch|build` -> generated `maps/stockholmData.ts`, ODbL, `credit` "Map data © OpenStreetMap
  contributors"): Stadshuset, Kungsbron, Vasagatan,
  Drottninggatan, through Riksdagshuset, round Gamla Stan (Skeppsbron, Munkbron, Riddarhuset) and back over Vasabron past
  Rosenbad. Route = filleted polyline (`roadDsl` `filletPolyline`), bridges found where it crosses water, coastline land
  mask (`TerrainSpec.land`, quay walls), real building footprints (`CitySpec.footprints`) and modelled landmarks
  (`CitySpec.landmarks`, `track/landmarks.ts` colliders, `scenery/Landmarks.ts` + `LandmarkModels.ts` visuals).
  All six menu maps vary their road width (`RoadSpec.widths`; Pinewood and Canyon: narrow bridge, crest and gorge, wide
  start, hairpin and sweepers) with chevron hatching over each taper (`track/taperMarks.ts`, road shader).
- **Scenery and look:** CC0 photo textures and HDR skies, procedural card trees, simplified CC0 rocks, shrubs and logs
  in per-map foliage biomes (wind, camera fade), lake water shader, atmosphere (aerial perspective), dynamic car
  reflection probe, metallic-flake car paint, fading skid marks (rubber on asphalt, soil ruts on grass/dirt).
- **Snow map (v8, `docs/PLAN-v8-snow.md`):** Frostline Pass, an alpine valley in falling snow. **Ice lane** across a
  frozen lake: `MapDefinition.surfaces` (arc ranges, `track/arcRanges.ts`, `track.surfaceAt`), per-wheel surface ice
  with its own grip / traction / drift numbers (`TUNING.car.ice`, per-class overrides, `vehicle/iceGrip.ts`), an
  ice look (`track/iceLane.ts`, `scenery/IceLookShaders.ts`). The lake is a real ice sheet over water
  (`TerrainSpec.frozen`, `track/IceSheet.ts` + `IceSheetBuilder.ts`; Havok group `CollisionGroup.ICE`, rays and props use
  `GROUND_QUERY`). **Breakable ice:** missiles, mines and rockets punch holes (`race/IceHoles.ts`, pure, phases crack ->
  open -> freezing over 5-10 s -> closed; `TUNING.ice.holes`); a car over an open hole drops `ICE` from its collide mask,
  sinks and is wrecked ("drowned"); bots steer round holes (soft hazard); online: protocol v7 `holes` snapshot + events;
  `effects/IceHoleFx.ts` (rims, floes, splash), dark under-ice water (`createWater(..., underIce)`: no mirror, no depth).
  **Tunnel** through a mountain (`MapDefinition.tunnels`, terrain mounds `TerrainSpec.mounds`, `track/Tunnel.ts` +
  `TunnelBuilder.ts`: carve, tube, cap, portals, per-arc boundary `BoundarySpec.ranges`), lit by a baked light map
  (`track/tunnelLightMap.ts`: sky visibility, lamps, outdoor shade) with eye adaptation at the portals
  (`effects/eyeAdaptation.ts`) and tunnel reverb. **Snowfall** (`effects/Snowfall.ts`, `snowMath.ts`: a one-pass full-screen
  snow overlay post-process, 4/7 depth layers of hashed flakes with streaks, depth-occluded, faded in tunnels; no meshes;
  `theme.weather.snow`, `GraphicsConfig.snowfall`), snow on scenery (`SnowCoverPlugin`,
  `GraphicsConfig.snowCover`), alpine terrain surface and audio (ice/snow tyres, wind, lake creaks). Bots slow for ice
  (`TUNING.ai.ice`). `npm run sim` checks it (`ice:`, `tunnel:` scenarios, ice / tunnel / snow / weather `unit:` suites, `ai:`/`balance:` on Frostline).
- **Graphics settings:** presets low/medium/high/ultra plus per-key overrides (`app/GraphicsConfig.ts`); changes apply
  live in a running race (pause/sandbox too), only the renderer choice needs a reload.
- **City toolkit (`track/City.ts`, `scenery/CityRender.ts`):** maps with `city` get seeded buildings on the street grid
  (box colliders in `Track.obstacles`, AI-aware), visible blockades wherever the boundary would otherwise be an
  invisible wall, concrete city surface with 12 cm curbs, canals (`terrain.channels`), streetlights and other props,
  facades with a night window mask (`scenery.setNight`). Dev test map: `?map=city-test` (not in the menu).
- **Night lighting (WP6b):** maps with `theme.night` (Skyline Loop; dev map `city-test-night`) get a moonlit HDR sky, a baked street-lamp light map
  (`track/lampLightMap.ts`, `scenery/NightLightMap.ts`; sampled by the track and facade shaders, no varyings), lit
  windows / neon / aviation and signal lights, a wet look (medium up), and `effects/NightLights.ts`: headlight spots
  for the nearest cars (`GraphicsConfig.nightCarLights`), an effect light pool (explosions, muzzle, missiles) and fake
  headlight pools. At most `NIGHT_LIGHT_SLOTS` (5) extra lights: WebGPU's 12 uniform buffers per stage; clustered
  lights add a varying and black out the frame. Day maps run none of it. Dev map: `?map=city-test-night`.
- **Car classes:** eight original classes (`vehicle/CarClass.ts`, numbers in `TUNING.carClasses`): Striker
  (all-rounder, = `TUNING.car`), Bulwark (heavy, armoured), Wasp (light, agile, off-road), Lance (fast, fragile,
  downforce), and since v37 Hauler, Torque, Interceptor and Courier (above). Every car reads its resolved `car.spec`, never `TUNING.car`. Each class has its own procedural body
  (`vehicle/carBody/` profiles: arches, wheels with brakes, glass and pillars, lights, aero). `npm run sim` checks
  each class's role (`cars:`) and the balance (`balance:` clean-lap spread ≤ 5% per map, an expected-cost under-fire
  model, no class dominating another); class and paint are saved in settings, chosen per player online, and per
  racer in sandbox scenarios.
- **Weapons (weapons v3, complete, `docs/WEAPONS.md`):** item boxes (single boxes plus **item rows** of 3-5 across the
  road, about one row every 350-450 m on Pinewood and Canyon, `MapDefinition.itemRows`; one pass through a row gives one
  item, `TUNING.pickup.rowLockout`; all boxes draw as thin instances of one mesh) roll from a 17-item roster weighted by race position
  (`TUNING.weapons.roll`: the leader rolls ~54% defensive, the last car ~62% offensive; shares in docs/WEAPONS.md; a fresh item seed per race, the last 2 rolls are penalised, a box fills an empty mount first; only with every mount filled can it top up or replace a mounted item: `replaceWeight` 0.5). Cars carry
  items on three visible mounts and drive them with **Primary fire** (E/Ctrl, pad X: roof), **Front fire** (F, pad LB, touch FRONT; v23),
  **Secondary fire** (Q, pad B: rear) and **Look back** (C, pad RB, held: rear camera, roof weapons aim backward). Roof: **Seeker** (homing), **Darts** (3
  unguided rockets), **Tail-gunner** (always backward, homing), **Hornet** (6 weak homing micro-missiles), **Skyhammer** (v26: the leader-stopper), **Gatling**
  (hold: auto-aim turret, 20 hitscan rounds/s, heat/overheat; `weapons/gatling.ts`, `hitscan.ts`), **Chain shot** (v23: 2 unguided weights on a chain; wraps one car's wheels, or
  ties two cars with a rope; a missed chain lies on the road). Front: **Ram plate** and **Grapple** (v23, Front fire: a car in the cone =
  harpoon that tows you in, a solid post = anchor to swing round, else a miss);
  rear: **Smoke** (v23: tap = burst, hold = trail; hides cars from locks, bots and the view), **Rear guard** (both 60 HP shields over a 120 degree sector, 25 s, refreshed by the same pickup; the plate also
  rams, `weapons/ram.ts`), **Flares** and the deployables **Oil** (slick with a residual `OilyTyres` grip loss),
  **Spikes**, **Barrier** (1200 kg physics prop, `weapons/Barrier.ts`) and **Mine** (`race/GroundHazards.ts`), and the **Boost**
  (v7: hold Secondary to burn 3 s of fuel at the pad's force, release to save the rest; `weapons/boostItem.ts`). A full
  loadout still takes a box and swaps one item. One hit entry point (`Car.applyHit`, shields intercept by sector). The HUD shows the
  three mounts with SVG item icons (`ui/hud/icons/`, decoded once by `iconCache.ts`), charges/HP bars, a button
  prompt per slot plus an AIM BACK plate (`ui/hud/itemStrip.ts`, `itemPrompt.ts`; keycap or Xbox/PlayStation glyph
  from the last-used device, `input/InputDevice.ts`; bindings in one table, `input/bindings.ts`) and a red MISSILE
  warning with the side. Bots use and avoid everything (`docs/AI.md`);
  online it is replicated as loadout `ld`, shield seconds `sl`, gatling flags/target/heat, hazard lists and
  `deploy`/`puncture`/`shieldHit`/`shieldBreak`/`bulletHit` events (protocol v6: the Boost id). `npm run sim` checks it (`weapons:`,
  `ai:`, `balance:` with the damage sources per class, `perf:` with every item active), `npm run netsim` the online side.
  **Weapons punch (v22, `docs/PLAN-v22-weapons-punch.md`):** harder hits (Seeker 45 HP), splash damage (`BlastSpec.splashHp`),
  crash damage while thrown and a roof landing credited to the hitter (`damage.knock.crashFactor` 0.35, `roofHp`), a controlled
  roll / pitch tumble that flips cars (`BlastSpec.roll`, `blastRollShare`), and a wreck blast (`damage.wreckBlast`, chain wrecks).
  **Tether & Shadow (v23, `docs/PLAN-v23-tether-shadow.md`):** Grapple, Chain shot and Smoke on two shared systems: tethers (`weapons/tether.ts`
  pure spring maths + `race/Tethers.ts` pool: forces only, no Havok constraints, broken by tension / a drift (slip angle) / line of sight / wreck /
  ttl; a **slipping clutch** `slipN` pays the rope out so a faster target tows instead of snapping it; the harpoon reels to a 6 m hold gap and ends
  as a credited ram; `effects/TetherFx.ts` cables) and concealment (`weapons/concealment.ts`: smoke spheres that break locks, blind bots and veil the
  camera via a post-process, `effects/SmokeVeil.ts`, also over your own Look back view). Items: `weapons/grappleItem.ts` + `GrappleBolt.ts` +
  `grappleMath.ts`, `chainshot.ts` + `ChainWeights.ts`, `smokeItem.ts`; bots swing at `ai/GrappleCorners.ts`. Grapple ram / clothesline and chain
  wrap HP are credited to the shooter. `npm run sim` (`unit:` tether / grapple / chainshot / concealment, `tether:`, `grapple:`, `chainshot:`, `smoke:`).
  **Skyhammer (v26, `docs/PLAN-v26-skyhammer.md`):** the 17th item, roof / Primary, 1 charge, never rolled in 1st place, else as common as an average item at every position (`TUNING.weapons.roll.skyhammer`
  `[0.8, 0.8]`, `rollWeights.ts` `LEADER_NEVER_ROLLS`; ~6% of a non-leader's rolls; after any launch no box gives one to anyone for 20 s: `skyhammer.rollCooldownS`, `GameContext.skyhammerLockS`,
  mounted ones stay usable; measured 4-5 launches per 8-bot race; the last car's offensive band is 57-65%). It climbs 70 m,
  crosses the field and dives on the best-placed other racer, locked at launch (`weapons/Skyhammer.ts` press rules and target pick, `SkyMissile.ts`,
  pure `skyFlight.ts`; `TUNING.weapons.skyhammer`; 3.5-6 s; steering does not dodge it). Damage is the Seeker's (45 HP), the blast its own (impulse x1.3, radius 18 m, harder splash, `fxScale` 2.6), the blast sits under the
  car with `upFraction` 0.75 and a mine-like roll, so the car is thrown up (Striker 6.4 m; every class keeps >= 5 HP at 0-160 km/h). **Cover:**
  downward rays on `WALL | GROUND_QUERY` (`weapons/cover.ts`, `BlastSpec.los`, `track.inTunnel` > 0.5 is a guarantee): a car in a tunnel or under a
  bridge / expressway deck is not hit, the missile bursts on the roof. `HitSpec.fromAbove` skips bumper shield sectors; Flares and Smoke break the lock.
  A press with no target or from under cover is refused and keeps the charge (HUD NO TARGET / NO SKY). Presentation: `effects/SkyReticle.ts` ground
  reticle, `▲ INCOMING` / green `SAFE` warning, dust ring, cues `skyhammerLaunch` / `Whistle` / `Refuse`. Bots: `ai/coverMap.ts`, fire / hold for cover / defend
  (`docs/AI.md`). Online: protocol v11, `NetProjectile.a` aim point, predicted launch and refusals (the NO TARGET / NO SKY note once per press, not with `?predict=0`); `dmg` events name their item (`i`, additive, `dmgItemFromCode`). Tutorial: steps `skyhammer` and `skyDefence`,
  `TUTORIAL_VERSION` 3. `npm run sim` (`unit:` skyhammer suites, `skyhammer:`, `ai:` sky, `tutorial:`), `npm run netsim` (`skyhammerNet`, `skyhammerBots`).
- **Weapons balance (v27, `docs/PLAN-v27-weapons-balance.md`):** longer locks (Seeker 200 m, rear 220 m / 50 degrees, Hornet 140 m); an
  unlocked homing missile flies straight and holds its height over the terrain (`weapons/dumbFire.ts`); Chain shot span 5 m with a launch
  cue and a clearer look; the Grapple is a harpoon on a cable (no trail); explosions add opaque black smoke and visual debris
  (`effects/Debris.ts`, pure `debrisMath.ts`, `violentScale` floor for small blasts; presentation only).
- **Repair kits (weapons v7 step 6, `docs/WEAPONS.md`):** `MapDefinition.repairKits` (the six pre-v31 menu maps 2 each, the dev and
  tutorial maps 1, hand placed, off the racing line, never in item rows / flight zones / on pads): single pickups, much sparser than item boxes,
  that FULLY repair the car (HP to the class max, all part damage 0; `CarHealth.repairKit()`, `pickups/RepairKit.ts`,
  respawn `TUNING.repair.respawnS` 45 s). A full-HP undamaged or wrecked car drives through. HUD green flash + "+REPAIR",
  `repairKit` cue, particles; bots detour when hurt (`Combat.repairNeed`); online `repairs[]` snapshot + `repair` event.
  `npm run sim` checks it (`repair:`, `unit:` maths + placement, `ai:` hurt bot).
- **Gameplay:** the loadout is `weapons/loadout.ts` (`ItemDef` in `pickups/ItemTypes.ts`, meta in `TUNING.weapons`); a
  Seeker fired with Look back launches backward at the nearest car in a rear cone (`weapons/locks.ts`). Each map defines three parked dummy cars, but
  they are test targets only: normal races (menu, `?map`/`?race`, online) have none; `npm run sim` scenarios (session
  default `dummies: true`) and the sandbox's Dummies switch put them in. Sessions take N racers
  (local / autopilot / AI bot / external per-tick inputs) on a two-wide start grid (order from `gridSeed`).
- **AI bots (`src/ai/`, `docs/AI.md`):** a racing-line bot per "ai" racer: minimum-curvature line, per-class speed
  profile, pure-pursuit controller, a human model (lag, rate limits, noise, braking-point errors, mistakes), delayed
  perception of other cars, tactics (follow / overtake / defend / avoid), recovery (rejoin, unstuck, wrong way, flipped,
  missed gate, water), item pickup detours and missile fire/dodge (holds fire at parked dummies and wrecks). Four
  difficulties (easy/medium/hard/expert = `TUNING.ai.difficulty`, seeded jitter per bot). **Bot skill (v25,
  `docs/PLAN-v25-bot-skill.md`):** every bot holds full throttle through the countdown and launches at GO
  (`TUNING.ai.launch`); hard and expert powerslide tight corners from a generated per-corner, per-class table
  (`ai/DriftPlan.ts`, `DriftControl.ts`, `driftTable.ts`; rebuild with `node scripts/tune-drift.mjs` after changing
  handling, a map's road or the expert assist: a `unit:` check flags a stale table) and race harder (skill `push`,
  `TUNING.ai.tactics.push`: earlier and firmer passes, late braking, a Ram plate push, Boost on exits); expert gets a
  small car bonus (`difficulty.expert.assist`: 5% top speed, 6% engine, 3% grip, `resolveCarSpec(id, assist)`, also for
  server bots). Offline: menu Bots counter
  (0..7, default 5) and difficulty; `?racers=N&ai=<difficulty>`; sandbox `"ai"` driver (+ racing-line overlay). Online:
  server-side bot seats (protocol `setBots`, host-only, lobby counter), run inside the authoritative race. `npm run
  sim` `ai:` suites check pace per class/map, difficulty bands, clean laps, human-likeness (steer rate, straight-line
  chatter, lap spread; combat on), recovery, damaged cars, combat, 8-bot pack races (contacts, jams of 3+ cars, overtakes, other
  grid seeds, determinism) and `perf:` bot cost (<= 1 ms per bot per tick, measured ~0.02).
- **Ramps (WP3, `track/Ramps.ts`, `track/rampFlight.ts`):** kickers and tables as map data (`MapDefinition.ramps`):
  static GROUND colliders marked as road + ramp, ramp tops in `heightAt`, air boxes at the design-speed apex
  (`airBox`, appended after the item rows), generated gates shifted out of flight zones. In the air (`TUNING.car.air`)
  cars self-level toward the road and keep only a little yaw; a landing after a ramp within `landingGraceDv` costs no
  damage. Bots avoid ramps off their line and take them for the air box (`docs/AI.md`). Pinewood: kicker (air box) and
  table; Canyon: half-width kicker (air box); oval: one test kicker. `npm run sim` checks it (`ramps:`, `unit:` ramp
  suites, `handling: <class> air control`).
- **Ground guard (v0.62.1, no invisible wall on landing):** Havok looks ahead along a body's fall, and when a landing brings the chassis box
  close to the road it takes the seam of the next road triangle (up to half a metre ahead) for a wall: the car stopped dead on a clear
  road. `RaycastVehicle.guardGround` (after `update`, before the physics step; `TUNING.car.groundGuard`) holds the box's lower corners 3 cm
  over road and terrain with impulses along the ground's normal, and `Car.setGuarded` takes `GROUND_QUERY` out of the chassis' collide mask for that tick.
  Havok keeps the ground when a front corner is on a ramp or moving deck, a corner meets a step or a steep face, or the car is slow or tilted far over.
  New seamed ground needs nothing; a new solid ground shape needs `CollisionGroup.SOLID` + `markSolidGround`. Checks: `landing:` (every menu map with a ramp), wide sweep `scripts/probes/landingWall.ts`.
  **Giving a group back to a body's collide mask is not enough:** Havok filters a pair when it first comes near, so the car stays without contacts on that mesh and
  sinks through it. `Car.restoreGround` swaps in a second, identical box (`spareShape`) when the body is about to touch the ground without the guard
  (`RaycastVehicle.bodyAtGround`, v0.62.5). Not on every release: the swap drops the body's other contacts too, and that alone broke four bot checks. Removing and
  re-adding the body works too but fires every trigger again.
- **Nothing lies under the terrain (v0.62.5):** `RaceSession.rescueFallen` puts a car more than `TUNING.respawn.underM` under it back on the road, as a respawn without a
  wreck (`worldFalls` counts them: 0 in a healthy race). New ground a car can stand on must not be lower than the terrain grid. The boundary wall always closes on the
  terrain square (`computeBoundaryGen` blocks its outermost nodes), so a road may run along the edge of the map. Checks: `ground:`, `unit: boundary wall at the edge`.
- **Open run-off:** no track walls; grass is drivable but slower, trees/rocks are solid, an invisible boundary wall
  surrounds the drivable area, and ordered checkpoint gates stop shortcuts (missed gate / wrong way warnings).
- **Damage:** HP pool (crashes, missiles, deep water) plus per-part damage (4 wheels, front, rear, engine:
  `vehicle/Damage.ts`) that changes handling and shows in a HUD diagram. Crashes are gentle (`TUNING.damage.crash`, `crashLimit`):
  bumps and scrapes cost little, one crash costs at most 55 HP (one budget per 0.4 s window), and only a hard crash (dv >= 20 m/s
  per tick, ~110 km/h head-on) can take a car below 15 HP or destroy the engine, so a crash wrecks only a car that was already low. 0 HP or a destroyed engine wrecks the car;
  it respawns repaired after 2 s **where it last was on the road** (v28, `docs/PLAN-v28-respawn.md`: a per-racer road anchor
  `track/roadAnchor.ts`, `CarState.anchor`, updated while upright on the route inside the edge, in gate order, outside ramp flights / ice holes;
  the spot is `TUNING.respawn.backM` behind it, clear of hazards and cars, never behind the last passed gate; no anchor = the last gate) with
  2 s of **spawn protection** (`CarHealth.protectLeft`, `car.isProtected`: no damage, no knock / wrap / tether / oil / spikes / ice fall-through,
  not a new lock or bot target; collisions still push; IMMUNE damage numbers, a body shimmer `CarPaintPlugin` `carShield`, HUD SHIELD bar;
  online protocol v12 `CAR_FLAG_PROTECTED`, `dmg.im`). Reset (R) still goes to the last passed checkpoint with no protection, and needs a
  **second press within 3 s** (`input/resetConfirm.ts` in `Input.poll`, local only: the sim / server see one press; bypassed while stuck, on a
  tutorial card or with Settings > Controls > Confirm reset off; HUD "Press R again to reset", touch CONFIRM). `npm run sim` checks it
  (`respawn:`, `unit:` respawn / reset confirm), `npm run netsim` (`respawnNet`). A flipped car is turned back in place after 1.2 s nearly still; a flipped car sliding on the ground scrubs off its speed first
  (`RaycastVehicle.scrubFlipped`, `TUNING.car.flipScrubDecel` 10 m/s², spin damping; nothing while tumbling in the air), so a roof slide ends in ~2 s; one that
  stays undrivable and still for 5 s (wedged, beached, wheels in the air) gets a "STUCK? Press R / Y to reset" HUD hint
  (`vehicle/stuckDetector.ts`, `TUNING.car.stuck`; online: `CAR_FLAG_STUCK`, additive). The game never
  resets the player by itself; R / pad Y resets to the last checkpoint at any time. `npm run sim` checks it (`stuck:`).
- **Handling (`docs/HANDLING.md`):** a controllable powerslide (`vehicle/driftModel.ts`): holding the steer keeps the
  nose rotating at a capped rate up to a per-class angle while the path keeps its momentum; sliding friction costs
  speed by the angle; counter-steer shrinks it, held opposite steer swaps sides, clean exit along the nose. Grip feel: steering return speed, cornering scrub, tyre load
  sensitivity; the camera leans further in a slide. `npm run sim` checks it (`handling:` per class).
- **Camera smoothness:** `FrameClock` snaps frame times to the display's vsync, cars and missiles render interpolated
  between sim ticks, the chase camera is a critically damped spring, and `CarMotionMask` keeps cars sharp under motion
  blur. `npm run sim` checks it (`smoothness:` scenarios).
- **Online multiplayer (step 2):** authoritative Node server (`npm run server`) runs the race headless; clients send
  only inputs and render interpolated snapshots. **Own-car prediction (v20, `docs/PLAN-v20-netcode-prediction.md`):** the client
  simulates its own car with the shared per-car step (`RaceSession.stepPredicted`, items spawn nothing while `predicting`) at
  the input tick, reconciles with the server's per-client `me` state (protocol v9, v10 in v23, v11 in v26 (the Skyhammer): a front-fire input bit, snapshot `tethers` / `smoke` / `chains` lists, `NetCar.wr` (chain wrap), `CAR_FLAG_SMOKING`, events `tetherHit` / `tetherBreak` / `smoke` / `grapple` / `chainWrap`, `net/{tether,smoke,chain}Net.ts`; own-car tether pulls are predicted; `net/Prediction.ts`: tolerances, replay
  from the server state with the stored inputs, snap on teleport / wreck / long replays) and fades the drawn difference
  (`net/correctionSmoothing.ts`, `Car.renderCorrection`); remote cars are dead-reckoned proxies for its contacts
  (`net/predictionWorld.ts`). WP3 near cars: the K=3 nearest remote cars (`TUNING.net.prediction.near`, `net/nearCars.ts`, fewer
  on phones) are dynamic bodies stepped with the own car, rebuilt from `NetCar` on each snapshot and run with their repeated last
  input (joint replay, per-car render correction, `near.mode` "deadReckon" = the old behaviour; netsim `nearCars`, `nearContacts`,
  `NETSIM_NEAR_COMPARE=1` adds the A/B). WP4 instant feedback (`net/predictedFire.ts`, `RaceSession.notePredictedPress`): the own
  press plays its flash / drop puff / cue at once (once per tick, never in replays), a predicted `MissileVisual` flies until the server's
  projectile (`NetProjectile.o` owner, additive) takes it over or it fizzles, the gatling spins and fires locally, an item box passed in
  the prediction hides and rolls in the HUD until the server's loadout names the item (netsim `predictedFire`). `?predict=0` (debug) turns it off. `npm run sim` checks it (`predict:`, `unit:` prediction
  suites, lifecycle `predicted replica`), `npm run netsim` (`inputLatency`, `inputLatencyPredicted`, `predictNet`, `forgedState`, WP5: `predictStall`, `predictGatling`, `NETSIM_TUNE=1` `predictTune`). WP5 (v0.23.0): after a stall (hidden tab) the keys the server ran alone are stepped on the repeated last input (`firstReachableKey`, not sent) and an "ahead" jump over `aheadSnapM` (3 m) snaps; a roof gatling's rounds / heat are not compared (the server's value is copied in, `syncGatlingAmmo`); `?netstats` shows corrections/s, replay ms, near cars, late / repeated inputs (`net/netStatsLine.ts`); `me` is ~1.7 KB per snapshot (binary / delta: future work); the numbers are tuned from netsim data, see the plan. **v21 WP1 + WP2 (`docs/PLAN-v21-netcode-client-trust.md`; client trust WP3-WP5 paused):** the predicted car's ticks run off the frame clock (`net/inputClock.ts`, `NetClient.update(dt)`: fixed-step accumulator, fractional lead held by up to 5% time dilation, `TUNING.net.prediction.clock`), and near cars default to `near.mode` "continuous": no joint replay on a match, each snapshot's history error is added to the body (`nearCars.ts` `steerNear`, horizontal only), a joint replay only while a near car may touch the own car (`nearContactRisk`), to re-seed, on entry or on an own mismatch ("forwardSim" = v20). **Fair start (0.24.1):** the server ticks (and counts down) only once every racer is `ready`; until a snapshot or pong shows a tick past `raceStart.startTick` the client's tick estimate stands still (`NetClient.awaitingStart`), and a racer's clock (countdown numbers, GO, race time) is shown at its input position (`NetClient.inputTickNow`, `predictionWorld.clockAtTick`), not at the interpolated render tick, so a press at GO is the same server tick for every ping; spectators keep the render-tick clock (netsim `countdownSync`). Lobby in Multiplayer -> Online. Idle players
  cannot block a race: a client silent to the server's pings for 20 s is dropped (`PING_TIMEOUT_MS`). In the lobby the
  host can hand the host role to another human ("Make host" on a player row; protocol `giveHost`, additive, no version
  bump; netsim `giveHost`).
- **Active racers and spectating (v19, `docs/PLAN-v19-spectate.md`):** an online race stays open while an unfinished human
  keeps driving; a slow player is never cut off. The server retires (DNF) a human who is idle (no fresh non-neutral input
  for 20 s; a repeated last input does not count) or stalled (no new gate for 90 s); the clocks pause while wrecked
  (`race/activity.ts`, `TUNING.race.idle`, `RaceSessionOptions.idleRetire`, server only; bots are never retired; since
  v0.48 they hold the race open until they finish, up to `TUNING.race.botWaitS` after the humans, or the host ends it). The client mirrors the rule and warns 10 s ahead (`race/idleWarning.ts`: HUD banner, and a DOM
  line over the pause / settings menu, because an online race cannot pause). A player who finished or was retired
  spectates the cars still racing (`race/spectate.ts`, `RaceSession.setSpectate` / `updateSpectate`): the camera, audio
  and HUD readouts follow `viewCar`, results and stats stay with `ownCar` (`RaceSession.setViewCar`, nothing is built or
  compiled by a swap); next / previous with E / Right and Q / Left, pad RB / LB, touch arrow buttons (`UI_ACTIONS`
  `spectateNext` / `spectatePrev`); the view moves on 1.5 s after the watched car finishes and returns to the own car at
  the end. Debug: `__game.spectate(true|false|"auto")`, `spectateCycle(±1)`, `spectateState()`, `setViewCar(i)`,
  `viewCars()`. `npm run sim` checks it (`unit:` activity / spectate / idle warning suites, `spectate:`), `npm run netsim`
  (`idleRetire`, `allIdle`, `slowDriver`). **Late joiners** can watch a race in progress: the lobby shows "Spectate race"
  (protocol `spectate {on}`, additive, no version bump; answered with `raceStart.spectate` + a full snapshot, refused with
  `noRace`). A spectator has no seat (no ready gate, idle rule, standings or input) and never holds the race open; the
  replica runs with `myIndex` -1 (`RaceSession.pureSpectator`, `ownCar` null, starts on the leader, holds the last view;
  touch shows only the arrows, pause and the scoreboard). Pause > "Back to Lobby" stops watching without disconnecting; the
  end shows results without a "you" row (`RaceResult.spectator`). Checks: netsim `spectateLate`, `unit:` spectate / lobby /
  protocol suites, lifecycle `spectator replica`.
- **Accounts (v42, `docs/ACCOUNTS.md`, debug mode and `VITE_ACCOUNTS_URL` only, not deployed):** sign-in with Google / Discord, one save on every device; no email address is asked for or kept. Local first:
  `app/playerStore.ts` picks the guest's or the account's `localStorage` keys, `app/localSave.ts` holds the unsent changes, `app/accountSync.ts` sends them and replays them over the server's save with the
  service's own rules (`accounts/saveModel.ts`, pure). A new `UserSettings` field must be classified in `app/settingScope.ts`. Save progress through `playerStore()`, never `localStorage`. Screens
  `ui/menu/accountView.ts`, startup `app/accountBoot.ts`; `app/saveTransfer.ts` carries a save from the `pages.dev` address to a new one. Checks: `accounts:check`, `unit: account ...`, `unit: save transfer`.
- **Debug sandbox:** Menu -> Sandbox / `?sandbox[=<name>]`: set up cars, bots and network conditions, record timed
  steps and checks, save them as `scenarios/{offline,online}/*.json`, which `npm run sim` / `netsim` then run headless.
- **Loading (v4, `docs/PLAN-v4-loading.md`):** heavy map builds are generators (`core/slicing.ts`: `runSync` in the sim,
  `runSliced` in the browser with `MENU_SLICE_MS` / `LOAD_SLICE_MS`), so the menu backdrop keeps animating and the loading
  screen shows real progress (`app/LoadProfiler.ts` phases). Scenery placement and terrain heights are cached in the shared
  `AssetLibrary` (backdrop -> race reuse). Skies load pre-baked `public/assets/env/*.ibl` (Babylon .env bytes; rebake with
  `window.__bakeSkies()` on `?engine=webgl` after changing an HDR), HDR as fallback (a production build ships no `.hdr`: there the fallback is the procedural sky). A shader warm-up runs before
  `raceReady`. `assets/Prefetcher.ts` downloads map assets on hover / menu idle (`assets/mapAssets.ts` mirrors the
  material file lists: keep them in step). Offline restart resets the live session. `__game.loadProfile()` /
  `loadProbe()` / `prefetchStats()` measure it.
- **Audio + gearbox (v6, `docs/PLAN-v6-audio.md`):** every sound and the music is synthesised in code (no sample files). Cars have a cosmetic automatic
  gearbox (`vehicle/gearbox.ts`: gear, RPM, shifts; never feeds the forces; HUD tach + gear; replicas step it from `CAR_FLAG_THROTTLE`).
  `src/audio/`: `AudioSystem` (context, buses, volumes, pause duck), `AppAudio` (owned by the App; UI sounds, music director, garage
  idle engine), `RaceAudio` (per-race view built by `RaceSession` from the injected `AppAudio`: listener, engine voices for the view car
  + the 3 nearest, tyre / surface / wind / boost / wreck / scrape / gatling loops, impacts, landings, item pickups, projectile motors with
  Doppler, race-flow cues, ambience emitters, music intensity), `engine/` (real-time engine model in an AudioWorklet per class),
  `sfx/` (over 100 cues, `sfx/cues.ts`), `ambience/`, `music/` (seeded composer, stems by intensity). Menu sounds come from one delegated listener in
  `ui/menu/MenuUi.ts`. Nothing audio runs in the sim or the server (`RaceSession` loads `RaceAudio` with a dynamic import, only when not headless).
- **Performance (v9, `docs/PLAN-v9-performance.md`):** maps evened out (draw calls within ~1.15x of the median; per-map
  budgets `TUNING.perfBudget` / `perfBudgetByMap`, checked by `npm run sim -- budget`), and nothing is built or compiled
  after `raceReady`. `RaceSession.warmUp` compiles every variant first: prepass on first, effects settled per slice,
  NightLights' light counts flushed, the tunnel-lights-off pass, probe and water-mirror passes in batches
  (`CarReflectionProbe.beginWarm/nextWarmBatch`, `scenery/Water.ts` `waterMirrorWarm`). It also prefills the pools:
  missiles, barrier, hazards, particles, gun and ice effects. Bot caches are primed at load (`ai/prime.ts`), audio cues
  are pre-rendered (`RaceAudio.prepare`, menu idle), and render lists are maintained rather than rebuilt (a push onto an
  empty observed `renderList` marks every mesh light-dirty). There is an optional dynamic resolution
  (`GraphicsConfig.dynamicResolution`). Debug: `__game.perfCounters()` (compiles, new materials / meshes / textures,
  long tasks, light-dirty marks, dirty prepares after ready) and `__game.perfSweep({maps, seconds, bots, weapons})`.
  The motion-blur car mask (`effects/CarMotionMask.ts` `maskCarVisible`) draws only cars in the view frustum within 150 m (every race, not only the tutorial).
- **Mobile (v10, `docs/PLAN-v10-mobile.md`):** touch devices (landscape) are detected by capability
  (`input/deviceProfile.ts`; `?touch=1|0`, Settings > Controls > Touch controls Auto/On/Off) and get `html[data-touch]`,
  a DOM touch overlay (`input/TouchControls.ts`, pure maths + pointer reducer in `input/touchMath.ts`, numbers in
  `TUNING.input.touch`) with two control schemes (v14, `docs/PLAN-v14-touch-controls.md`, `TouchSettings.scheme`): **Joystick**
  (a fixed analog stick grabbed within `grabRadius`: X steers, distance up = gas, distance down = brake / reverse, the thumb
  may leave the rim) and **Pedals** (the stick steers, pull down lifts, auto gas, an analog BRAKE pedal; `pedalDrift`
  "brake" = press while steering at speed powerslides, "button" = a separate DRIFT button), hold buttons DRIFT, ROOF / REAR
  item (tap or hold; REAR reads BOOST with a fuel ring), LOOK BACK, pause, an always-on RESET under pause (plus a big RESET while stuck), plus a first-race
  coach. iOS audio: `AudioSystem` sets `navigator.audioSession.type = "playback"` (silent switch) with a silent media
  primer fallback and resumes `interrupted` contexts on any later gesture. `Input.poll()` merges it like a pad; `InputDevice` has `"touch"`. Corner button and stick positions are one table (`input/touchLayout.ts`: the CSS and the HUD's `fitSpeedPose`, which keeps the speed readout clear of them on tablets). The HUD has a touch layout (`ui/hud/hudLayout.ts`,
  `Hud.setLayout`, safe-area insets; item slots drawn by the overlay from the shared pure `ui/hud/slotView.ts`). The menu
  has touch / phone CSS (`html[data-touch="1"]`, `@media (hover: hover)` for hover rules), garage drag-rotate and touch
  settings (`UserSettings.touch`, `frameCap`). Phones start on `low` + 30 fps cap, tablets `medium`
  (`app/mobilePerf.ts`), DPR capped (`TUNING.graphics.touchDprCap`), fewer engine voices; portrait shows a rotate overlay
  and pauses, page hide pauses; `app/immersive.ts` requests fullscreen + landscape lock; `public/manifest.webmanifest`.
  The drawing buffer follows the canvas box (`app/canvasResize.ts`: a ResizeObserver plus re-checks after an orientation /
  fullscreen change), not only window resizes: after a portrait start the resize event can come before the canvas has its
  landscape size, which left a portrait buffer stretched over a landscape screen (v0.50).
  `npm run dev:lan` serves https on the LAN (port 5443) for phone testing.
- **Deployment (`docs/DEPLOY.md`):** the static client on Cloudflare Pages, the multiplayer server on Fly.io (`Dockerfile`,
  `fly.toml`: one machine, auto stop/start), both deployed by `.github/workflows/ci.yml` on push to `main` after the quick checks
  (server first, then client; PRs get a Pages preview; CI runs the full sim and netsim only on a manual run with "full" ticked). The client's default server is `VITE_GAME_SERVER` at build time
  (`net/defaultServerUrl.ts`; else `ws(s)://<page host>:8787`; a saved loopback URL is ignored on a non-loopback page).
  The server takes `HOST`, `PORT`, `ALLOWED_ORIGINS` (Origin allowlist, `server/origin.ts`, `https://*.x.pages.dev` wildcard)
  and `MAX_CONNECTIONS`, answers `GET /healthz`, and builds each race time-sliced (`RaceSessionOptions.yieldMs`, headless
  opt-in, `ServerRace` sets 25 ms) so a slow or cold host keeps answering pings. Hashed build output lives in `dist/build/`
  (`public/_headers`: immutable), unhashed `public/assets/` under `/assets/`. Raspberry Pi notes: `docs/PLAN-v11-deploy.md`.
  **Files gone after a deploy (v0.62.6):** `public/404.html` makes Pages answer a missing file with an uncached 404 (without it: `index.html`, kept for a year);
  `app/staleBuild.ts` (self-contained, inlined into the built `index.html` by `vite.config.ts`) refetches wrong cached copies and reloads a stale page
  once a minute at most, never during a race (`window.__raceRunning`). Checks: `unit: stale build guard`.
- **Link preview (share card):** Open Graph tags in `index.html` (static, full https URLs: update them with a custom domain) and `public/share/card-v1.jpg`
  (1200 x 630, under 300 KB). The picture is a Blender render of the game's own models, not a screenshot: `node scripts/share-card/build.mjs [out.jpg]` (needs Blender
  and Chrome; `--draft` is quick) runs `scripts/share-card/` `export.ts` (car / weapon / damage geometry), `fire.py`, `scene.py`, `grade.py`, `compose.mjs` (logo). Apps cache
  previews: give a new picture a new file name.
- **Debug mode (v13, `docs/PLAN-v13-release-polish.md`, `app/debugMode.ts`):** one switch for every dev tool. On in a dev build,
  off in a production build; `?debug` / `?debug=1` turns it on in any build and is remembered (`localStorage rg.debug`),
  `?debug=0` turns it off (in a dev build: the player view). `main.ts` resolves it once, `App` gets `AppOptions.debug`
  (`app.debug`). It unlocks: the Sandbox (menu button, panel, scenario library: loaded with dynamic imports only then),
  the dev maps (`DEV_MAPS`: test oval, city test maps; listed after the six with a DEV badge, `menuMaps(debug)`,
  `isDevMap`), `window.__game` and the `debug/*` tools, the debug URL flags (`DEBUG_URL_FLAGS`: `sandbox`, `racers`,
  `ai`, `off`, `pad`, `gpufault`, `lag`, `jitter`, `loss`, `autodrive`, `autostart`, `netstats`, `audiolab`; without debug
  they are ignored with one console note), the FPS readout (else Settings > Graphics > Show FPS) and routine console
  info (`app/devLog.ts`). The default map is Pinewood Ridge (`DEFAULT_MAP_ID`). The server accepts dev maps in the lobby
  only with `--debug` (`GameServerOptions.devMaps`; netsim rigs turn it on).
- **Version (v13 WP6):** semver in `package.json`, injected at build time (`scripts/buildInfo.mjs` -> Vite / server
  `define`s, `src/buildInfo.ts` `BUILD_INFO`, `formatBuildLabel`): the menu shows `v<version>` to players and
  `v<version>+<commit> · <mode> · DEBUG` in debug mode; `/healthz` reports `version` and `commit` (CI passes `GIT_SHA`).
- **Nametags, damage numbers, stats, Tab scoreboard (v15, `docs/PLAN-v15-nametags-damage-numbers.md`):** every health loss
  is recorded with its source and item (`HitSpec.source/item`, pooled `DamageEvent`s in `CarHealth`, drained by
  `RaceSession.drainDamage()`; who is credited: `docs/WEAPONS.md`) into a per-race `DamageLedger` (`race/DamageLedger.ts`:
  dealt, blocked, hits, KOs, taken, self damage, per weapon). HUD (Babylon GUI, built before `raceReady`): nametags
  (`ui/hud/Nametags.ts` + pure `nametagMath.ts`: position + name only, never HP; nearest 6 within 70 m, more transparent the further away (`nearAlpha` 0.6 -> `farAlpha` 0.3), occlusion ray) and
  MMO-style floating numbers (`ui/hud/DamageNumbers.ts` + pure `damageNumberModel.ts`: dealt over the car you hit, red taken
  over yours, shield share / BLOCKED / WRECKED tiers, Gatling / crash / water merging, off-screen edge chevrons); settings
  `UserSettings.nametags`, `damageNumbers` all / dealt / off, `?off=nametags,damageNumbers`. Results screen: DMG / KO
  columns, Most damage badge. **Tab scoreboard** (hold Tab / pad View, touch list button; a `UI_ACTIONS` binding, never
  `InputState`): DOM overlay `ui/hud/Scoreboard.ts` over pure `scoreboardModel.ts` (position, lap, best lap, DMG, KO, ping;
  no HP / taken). Online (protocol v8): `dmg` events only to attacker and victim (`server/dmgEvents.ts`), snapshot `stats`
  and `lat` once a second, server-measured latency (`sping` / `spong`, `server/pingTracker.ts`; -1 bot, -2 left, -3 stale),
  lobby ping. `npm run sim` checks it (`unit:` damage / HUD label / scoreboard suites, `weapons:` attribution and
  `damageCompleteness`), `npm run netsim` (`damageNet`, `latencyNet`).
- **Tutorial (v16, `docs/PLAN-v16-tutorial.md`):** Main menu > Tutorial (also a one-time "New here?" card on Single Player,
  Settings > Controls > Play tutorial, `?tutorial`). An offline `RaceSetup.mode "tutorial"` on the hidden map Training Grounds
  (`maps/trainingGrounds.ts`: in `ALL_MAPS` via `TUTORIAL_MAPS`, in neither menu list; `MapDefinition.tutorialZones`). The 45 steps in 7 chapters
  (chapter 4 = front items: Front fire, harpoon, break free, anchor on a marked post `MapDefinition.posts`, Ram plate)
  live in `src/tutorial/script.ts` as data. They teach driving, handling, all 17 items on parked dummies, and survival. A player who finished it
  earlier sees a one-time "New items" card on the main menu (`UserSettings.tutorialSeenVersion` < `TUTORIAL_VERSION`) that starts the short
  `RaceSetup.tutorialRun "newItems"` (only the steps added since the version the player has seen: `TutorialStep.since`, `newItemSteps(seenVersion)`, `RaceSetup.tutorialSince`; v23 steps = 2, Skyhammer = 3, v31 World hazards = 4). Rear items
  are used on the Rookie, an unarmed sparring car (racer 1, `RacerSpec.noPickups`, `tutorial/rookieDriver.ts`) that follows the
  player's own path.
  `tutorial/TutorialDirector.ts` runs in the sim tick. A freeze (`RaceSession.setFrozen`, separate from pause; eased time scale
  in the browser) holds the card until the player presses the gate control. Gates count only presses that start during the
  freeze, and the press carries into the first tick. Objectives can retry, then pass anyway. `session.itemRollOverride` and
  `grantItem` hand out the scripted items. The DOM `ui/hud/TutorialOverlay.ts` (text from `tutorial/tutorialText.ts`, glyphs
  from `ui/hud/promptGlyph.ts`, shared with `ButtonPrompt`) spotlights the touch control (`TouchControls.spotlight`) or the HUD
  part (`Hud.screenRect`). `Hud.setTutorial` hides position, laps, timer, GO and checkpoint splits. v24 round 3: a Reset / respawn teleport mounts the step's item fresh, and after the last step a **playground** (paved area before the finish, boxes
  give all 17 items in turn, parked cars, the Rookie as a target; `TutorialView.playground`, `tutorial/playground.ts`). The run ends on the
  `tutorialDone` screen; `UserSettings.tutorialDone`. `npm run sim` checks it (`unit: tutorial ...`, `tutorial:` scenarios).
  **Fool-proofing (v24, `docs/PLAN-v24-tutorial-foolproof.md`):** every step runs in attempts (`TutorialDirector.beginAttempt`: a fresh
  full-charge item, dummies and Rookie reset via `TutorialHost.resetTargets` / `restorePlayer`). The step's item is never locked: it
  **refills by itself** 1 s after it is used up (`REFILL_DELAY_S`; before the card, during the objective, a broken shield), and the card
  tops it up. Every step has a **checkpoint** (`script.ts` `stepCheckpoint`: the retry point, else its zone - 60 m, else where the last
  step ended): Reset and a wreck respawn fade to the current step's checkpoint and the step starts again (between steps: where the
  last step ended); a failed objective and driving backward do the same (`restartAttempt`; only failures and wrecks count toward
  "pass anyway", Reset is free). Every card continues with Enter / Space (a fresh Drift press) / pad A / tap (not Flares / Smoke,
  `GateSpec.only`: a missile is inbound); `aim` steps (Darts, Chain shot, Grapple, Look back) never fire from the card and cap the
  speed on resume (`Car.capSpeed`: no crash read). `lockedButtons` is only a release mask (the Drift press that continued, an item
  button held through Continue). Item timeouts run from the item's use (a reminder pulse before it); the Rookie re-fires
  (`rookieRefire`) and Rear guard ends with a scripted shield hit (`strike`). Fool students in `tutorial:` (button masher, resetter,
  continue only, bad aim, swerve, wreck, never presses, continueNoDamage).
  **Live progress and the parked-car pool (v0.41):** the objective strip shows live progress for every objective
  (`tutorial/objectives.ts` `objectiveProgress` -> `{progress, target, fraction, tone, aux}`; `fraction` -1 = no bar; `tone` normal / good / warn),
  from the same thresholds as the verdict (`speedIsLow`, `DRIFT_GRACE_S`), so strip and verdict cannot disagree; "stay on the road" counts metres
  to go and the time left off road. A new objective type needs its progress there and its words in `objectiveText` / `doneObjectiveText` (`unit:` strip suite).
  The brake step asks for half the speed the car arrived with (`slowDown`, `slowDownTarget`; board 100 m before the hairpin), done the moment it is lost. The parked targets are a **pool of 10 cars**
  (`tutorial/parkedPool.ts`, pure; `RaceSession.updateDummyWindow`) moved on to the spots ahead as the player drives; add spots freely, but no
  more than 10 may be needed at once. Cars over 320 m away are hidden (shown again at 300 m, `Car.setShown`).
- **Visual polish (v29):** ACES tonemapper (`TUNING.graphics.toneMapping`, every exposure x `acesExposure` 1.2) with dithering. A real
  sun on day maps (`effects/SunGlare.ts`, pure `sunGlareMath.ts`, `TUNING.graphics.sun`, per-map `EnvironmentTheme.sun` disc / glare scale):
  an HDR billboard sprite (analytic profile, no texture; rendering group 1 with group 0's depth kept, so scenery hides it) that is also the
  light-shaft source, plus a glare post-process (HDR, before the bloom; needs the atmosphere depth map) with depth-tested visibility, halo,
  starburst, anamorphic streak, lens ghosts, lens dirt and a veiling glare; detached from the chain while the sun is off screen. A small
  exposure dip looking into the sun. The atmosphere leaves very bright sky pixels unhazed (`sun.skyKeep`). Light shafts skip meshes with
  `metadata.noLightShaftOccluder`. Gatling FX are soft HDR billboards (`effects/billboardPool.ts` + `billboardShader.ts`, thin-instance data in
  the matrix buffer, pure `gunFxMath.ts`): tracers, ground ricochet sparks reflected off the road, flash, dust puff, chips; car-hit sparks.
  `unit:` sun / gunfx suites. PCSS shadows (`SHADOW_SETTINGS.contactHardening`) exist but are off: on ultra they cost ~60-70% of the fps.
- **Race flow:** 3-2-1-GO countdown, race/lap timer, lap splits, finish then scoreboard with personal bests, minimap: static north-up on desktop, a rotating player-centred radar on touch (`UserSettings.minimap` auto / rotating / fixed, `ui/hud/minimapMode.ts`).

Contracts: `docs/PLAN.md` (slice: tick order, conventions, debug API), `docs/PLAN-v2.md` (app, maps, track, settings),
`docs/PLAN-v4-loading.md` (loading: slicing, caches, prefetch, warm-up, measured numbers) and
`docs/PLAN-v3-maps.md` (done: road widths, item rows, ramps, city toolkit, Canal Quarter, night lighting, Skyline Loop and the
WP7 integration pass with its measured numbers); `docs/HANDLING.md`, `docs/AI.md`, `docs/WEAPONS.md` and `docs/DEPLOY.md`.

## Stack
- **Babylon.js 9** (`@babylonjs/core`, `gui`, `loaders`), ES module imports
- **Havok physics** (`@babylonjs/havok`, WASM) via Babylon's Physics V2 `HavokPlugin`
- **TypeScript** (strict) + **Vite**
- Assets as **glTF/GLB** in `public/assets/`

## Commands
- `npm run dev` — dev server
- `npm run dev:lan` — https dev server on the LAN (port 5443, self-signed) for testing on phones
- `npm run typecheck` — type check only
- `npm run build` — type check + production build
- `npm run preview` — serve the production build
- `npm run sim` — headless (Node, NullEngine + Havok): `unit:` pure-logic suites (`src/debug/unitChecks*.ts`), map
  scenarios, `smoothness:` checks, `scenarios/offline/*.json`, then a leak/lifecycle check (Havok bodies and shapes; skipped when filtered); `-- <name>` filters, `-- -v` verbose.
  Sections (unit suites, map groups, suites, each ai scenario, files, lifecycle) run in worker processes, one per performance core
  (`scripts/workerPool.mjs`, longest first by `node_modules/.cache/sim-timings.json`, reported in order; workers get
  `RACING_TIME_SCALE` 1.5 for wall-clock checks); `-- -j N` sets the count, `-j 1` = one process (strict time limits); a
  narrow filter runs in-process. New ai scenarios must be listed in `AI_SCENARIO_NAMES` (shared-lap groups: `AI_SECTION_GROUPS`)
- `npm run build:server` — bundles the server into `dist-server/server.mjs` (+ Havok wasm; what the Docker image runs:
  `node dist-server/server.mjs`, cold start ~0.3 s instead of a Vite SSR load)
- `npm run server` — multiplayer server from source via Vite SSR (`src/server/cli.ts`; ws://localhost:8787; env `HOST`, `PORT`, `ALLOWED_ORIGINS`, `MAX_CONNECTIONS`; `-- --debug` enables the sandbox debug channel for
  loopback clients); `npm run netsim` — headless network acceptance run plus `scenarios/online/*.json`, one worker process per scenario
  (2 per core, at most 14: they mostly wait on the clock; `-- -j N`, `-j 1` = one process). Each section's server is seeded
  from its name (same grid / item / bot draws every run; `NETSIM_SEED=random|<n>`), each runs under a stall probe, and a
  section that fails on a run the host stalled (`hostDisturbed`: any stall the probe recorded, 20 ms+ late while not busy) is played again alone, up
  to `NETSIM_ATTEMPTS` (3) plays; a failure on an undisturbed run is final. Checks stay strict (no per-check stall excuses);
  `NETSIM_REPORT=<file>` writes every play's checks (value + limits) and host record;
  `npm run netbot [-- <url> [name] [speedKmh] [class] [--ai <difficulty>]]` — autopilot bot (`--ai`: the racing-line
  AI bot) that joins a running server's lobby (default ws://localhost:8787, name Bot) and drives every race the host starts
- `npm run accounts` / `accounts:check` / `build:accounts` — the accounts service (`src/accounts/`, sign-in and cloud saves, `docs/ACCOUNTS.md`); `update:check` — the home updater (`deploy/home/update.sh`)
- `npm run lint` / `npm run format` — ESLint (typescript-eslint) / Prettier
- `node scripts/fetch-assets.mjs` — re-download the CC0 assets (sources listed there; HDRs get peak-clamped)
- `node scripts/simplify-models.mjs` — rebuild the game-ready GLBs from `assets-src/models/`

## Layout
```
src/
  main.ts                 entry: engine, settings, URL flags, App, menu
  babylonSideEffects.ts   Babylon side-effect imports (we never import the barrel)
  types.ts                shared gameplay contracts (InputState, GameContext, DebugApi, ...)
  app/                    App (render loop + state machine), appStateMachine (pure reducer), AppState/GraphicsConfig
                          (contracts), Settings (localStorage, presets), FrameClock, SandboxController, Records (bests)
  net/                    protocol (wire contract), NetClient, Transport, replica contract, Interpolator, InterpDelay, tetherNet / smokeNet / chainNet (v23 wire lists),
                          RttFilter, testing/ (protocol bot clients and link simulation for netsim and server-side bots)
  server/                 GameServer (lobby), ServerRace (headless authoritative race), wsServer, validate, main
  race/                   RaceSession (one race = one Scene), SimLoop, RaceManager (laps, finish), Tethers (tether pool + forces), RaceClock,
                          CheckpointGates, GroundHazards (oil/spikes/mines as pure data, `OilyTyres` residual grip), InputQueue, drivers (names), Autopilot, DebugApi, grid (two-wide grid
                          order from gridSeed), botField (seeded bot names/classes/paints, count/difficulty sanitizers)
  ai/                     BotDriver (one bot's brain, own seeded RNG), RacingLine (min-curvature line per track),
                          SpeedProfile (per-class speed along the line), Controller (pure pursuit + pedals),
                          HumanModel (lag, noise, corner plans, mistakes), Perception (delayed traffic frames),
                          Tactics (follow/overtake/defend/avoid), coverMap (covered arc ranges for the Skyhammer), HazardAwareness (what a bot has seen on the road), Recovery (state machine), Hazards (scenery/boundary
                          grid), Combat (fire, item detours, dodge), skill (difficulty -> BotSkill), types
  core/                   Physics (Havok WASM, cached; physics stepping), rng (seeded RNG), slicing (generator time slicing)
  maps/                   MapDefinition data (types.ts contract), roadDsl (straights/arcs/elevation),
                          pinewoodRidge, sunsetCanyon, canalQuarter, skylineLoop, frostlinePass, stockholm (+ generated stockholmData), testOval (dev map since v13), cityTest (dev map `?map=city-test`),
                          cityTestNight (dev map `?map=city-test-night`), trainingGrounds (tutorial), index (registry:
                          MAPS in the menu, DEV_MAPS, TUTORIAL_MAPS, ALL_MAPS; getMap searches ALL_MAPS)
  track/                  TrackLayout (query contract), Track (spline track), TrackSpline, TrackBuilder (road, kerbs or
                          city curbs, bridges, colliders), Ramps (jump ramp colliders + visuals), rampFlight (pure flight
                          maths, air boxes, landing/flight zones), lampLightMap (night lamp pools, pure), taperMarks (width tapers for the road chevrons), roadLevel (which
                          road level a car placed by x/z/heading belongs on at a crossover: debug teleport), Terrain (heightfield, canal channels), RoadSurface (paved
                          areas with holes), Boundary, Checkpoints, Obstacles, City (city maps: buildings as box
                          obstacles, blockades where the boundary cuts a side street, street stubs, props; pure)
                          arcRanges (surface / tunnel arc ranges), Posts (marked tutorial posts), iceLane, IceSheet + IceSheetBuilder (frozen lake),
                          Tunnel + TunnelBuilder, tunnelLightMap (baked tunnel light, pure), landmarks (landmark colliders)
  scenery/                Scenery (seeded thin-instance placement in chunks), Placement, card trees (TreeGeometry,
                          MeshData), SceneryMaterials, TrackMaterials + TrackShadingPlugin (road/terrain/water PBR),
                          Water, FoliageWindPlugin, OccluderFadePlugin, CityRender + CityGeometry + CityFacadePlugin
                          (city buildings per chunk with a world-space window grid and night emissive, props, blockades,
                          neon / aviation lights), NightLightMap (lamp light-map texture shared per scene), Landmarks +
                          LandmarkModels (modelled landmark visuals)
  assets/AssetLibrary.ts  GLB/texture loading + cache shared across scenes
  vehicle/                Car, CarClass (class ids, CarSpec), RaycastVehicle, driftModel (powerslide logic), CarCamera, CarModel (assembly + materials),
                          carBody/ (per-class profiles + mountPoints, body shell, wheels, details, mounts = roof launcher/gatling meshes), Showroom (physics-free preview
                          car), restPose, paintSwatches, Damage, CarState, CarPaintPlugin,
                          ContactShadow
  pickups/, weapons/      item boxes, boost pads, item roll + fire-button routing (ItemTypes), loadout (mounts, shield
                          sectors), tether (pure cable maths), concealment (smoke volumes), grappleItem / GrappleBolt / grappleMath,
                          chainshot / ChainWeights, smokeItem, Skyhammer + SkyMissile + skyFlight + cover (v26 top-attack missile), Projectile base, HomingMissile (Seeker / Tail-gunner / Hornet variants), DartRocket, HornetSwarm, flares,
                          gatling + hitscan, ram, Barrier (physics prop), deploy (drop point), blast (shared hit helpers),
                          rollWeights (roll + defensive/offensive shares), MissileVisual (look per kind), locks (single / rear / multi)
  audio/                  browser only (never imported by the sim / server): AudioSystem, AppAudio, RaceAudio, mixLogic (pure decisions),
                          Listener, dsp, engine/, sfx/, ambience/, music/, lab/ (`?audiolab`)
  effects/                Environment (theme, HDR sky + IBL, sun, CSM), PostProcessing, Particles, Atmosphere,
                          CarReflectionProbe, CarMotionMask, RenderScale, SkidMarks, GunFx (gatling tracers/sparks),
                          NightLights (night maps: headlight spots, effect light pool, fake headlight pools), TetherFx (cables), SmokeVeil (grey screen post-process), ChainWrapFx, SkyReticle (Skyhammer ground reticle)
  ui/hud/                 Hud (in-race, Babylon GUI), strikePanels + itemStrip (canvas-drawn readouts), Minimap, DamageDiagram, Nametags, DamageNumbers, Scoreboard (DOM)
  ui/menu/                DOM menu screens, settings view, garageView (class/paint picker), garage/ (the 3D garage room), Backdrop3D (menu flyover
                          scene + garage turntable)
  ui/sandbox/             sandbox panel (DOM view over app/SandboxController)
  tutorial/               the tutorial: script (curriculum data), TutorialDirector (sim side), gates / objectives / zones /
                          rookieDriver / scriptCheck (pure), tutorialText (card words per device), types (view contract)
  input/Input.ts          keyboard + gamepad mapping
  config/tuning.ts        handling/gameplay numbers (map layouts live in maps/)
  debug/                  scenarios (+ headless runner), carScenarios (cars:/balance:), handlingScenarios (handling:), rampScenarios (ramps:), balanceMath (damage-source cost model), jamTracker (pack-race jam metric), unitChecks*, weaponScenarios (weapons:),
                          smoothness, lifecycle (leak checks), netScenarios, benchmark, aiScenarios/aiCombatScenarios/aiRecoveryScenarios (ai:, perf:)
  sandbox/                scenario file contract, ScenarioRunner, offline/online targets, library (scenarios/*.json)
scenarios/{offline,online}/  saved sandbox scenarios (JSON), run by sim / netsim
scripts/                  sim, netsim, server, build-server, buildInfo, netbot, replica-probe, run-ts, clamp-hdr, hdr-sun,
                          fetch-assets, simplify-models, stockholm-osm (.mjs); probes/*.ts are manual module tools (node scripts/run-ts.mjs <file>;
                          AI ones: racingLine, aiTrace, aiPack)
public/assets/            CC0 textures, HDRs, simplified GLBs (from Poly Haven)
assets-src/models/        source models for simplify-models (not shipped)
```

## Design decisions
- **Car handling = raycast vehicle**, not a pure rigid-body sim: one ray per wheel acting as
  a spring/damper, plus hand-tuned lateral grip, drift and boost forces applied to a Havok
  rigid body. "Realistic but fun" comes from tuning, so keep every number in `config/tuning.ts`.
- **Use Havok for everything else**: car-vs-car and car-vs-world collisions, projectiles,
  explosion impulses, trigger volumes for pickups and boost pads.
- **Graphics**: PBR materials with an HDR environment (`public/assets/env/`) for reflective
  car paint; post-processing via `DefaultRenderingPipeline`; GPU particles for effects.
  Prefer WebGPU when available, fall back to WebGL 2.
- **Original IP only**: no Nintendo names, characters, item designs or tracks, and no real
  car brands/logos. Genre and mechanics are fine; the content must be our own.

## First milestone (vertical slice)
Done (`docs/PLAN.md`).

## Working rules
- Every PR bumps `package.json` `version` (`npm version patch|minor --no-git-tag-version`): **patch** for fixes and
  tuning, **minor** for a feature or any player-visible change (map, mechanic, mode, setting, menu entry); major stays
  0 until the game is declared released (1.0.0 is a deliberate decision).
- **Agents: every PR updates the release notes** (`src/ui/menu/releaseNotes.ts`, the main menu's **What's new** dialog under the
  logo), in the same PR, before opening it:
  - Add what a player would notice to the entry of the day the PR is made (YYYY-MM-DD; a new entry at the top on a new day):
    `gameplay` (rules, cars, items, bots), `other` (menus, HUD, looks, settings, performance) or `fixes` (was broken, now works).
  - Set that entry's `version` to the PR's new `package.json` version (it is not shown; it ties the notes to the build).
  - Player words only: no version numbers, file names, internals, CI / tooling or small details. A line can be merged with a
    similar line of the same day. A PR with nothing a player would notice adds no line and only sets the newest entry's `version`.
  - `unit: release notes` fails while the newest entry's `version` is not `package.json`'s version.
- **CI does not run the full suites:** run `npm run sim` and `npm run netsim` (both whole, not filtered) locally before merging
  any PR, and say in the PR that they passed.
- Gameplay changes must keep `npm run sim` green (`src/debug/scenarios.ts`); add a scenario for
  new mechanics, and a `unit:` check for new pure logic (parsing, validation, maths). The sim runs in fixed ticks and
  must stay deterministic and DOM-free. Changing scenery placement on purpose means updating `EXPECTED_PLACEMENT`.
- Gameplay code is DOM-free; the menu is a view over `App`. Graphics flags are a `GraphicsConfig`
  passed into each scene (preset + user overrides + URL flags), never a global.
- In the browser (debug mode only), `window.__game` is the current race's debug API (`src/types.ts` `DebugApi`; `snapshot()` carries `heldItem` = the roof item and the full `loadout`; `giveItem`/`giveItemTo` fill the item's mount, null clears all; `teleport(x, z, heading)` lands on the road level running along `heading`, so under Skyline's expressway it is the street) plus
  `runScenarios(filter?)` (scenarios of the current map), `benchmark(seconds?)` (autopilot lap, real frame
  stats; needs a visible pane), `passTimes(seconds?)` (CPU ms per frame per render pass: depth, shadow, mirror, probe), `renderNow()`, `scene` and `app`.
- URL flags (debug-only ones listed under Debug mode above; a dev map id in `?map` also needs `?debug`): `?debug[=0]`, `?tutorial` boots straight into the tutorial, `?map=<id>` or `?race` boot straight into a race (skips the menu; `?car=<class>` picks the player's car class there, unknown ids ignored), `?engine=webgl|webgpu` (forces the renderer; Settings "Auto" means WebGL on iPhone / iPad, whose WebGPU breaks the renderer, WebGPU elsewhere), `?touch=1|0` (force touch controls on / off; default: detection, then Settings),
  `?racers=N`
  (autopilot bots; `&ai=easy|medium|hard|expert` makes them AI bots), `?sandbox[=name]` (+ `&online`), online: `?server=ws://host:8787`, `?name=`, `?autodrive`, `?autostart`,
  `?lag=&jitter=&loss=`, `?netstats`; `?pad=xbox|playstation|generic|kbm|touch` forces the HUD button-prompt device (`__game.setInputDevice(device|null, style?)` does the same at runtime; bindings live in `input/bindings.ts`, the last-used device in `input/InputDevice.ts`).
- `?audiolab` opens the audio lab page (audition engines, cues, ambience, music); `?mute` starts with master volume 0 (not saved); `?off=audio` builds no audio at all. Debug: `__game.audioStats()` (context state, voices, buffers, engine voices, race loops, music).
- `?off=a,b` turns graphics features off (bisecting): any boolean key (`ssao`, `bloom`, `motionBlur`,
  `lightShafts`, `atmosphere`, `gpuParticles`, `skidMarks`, `post`), `shadows`, `carLights` (night headlight spots), `aa`, `msaa`, `taa`,
  `reflections`/`probe`, `ssr`, `water`, `scenery` (foliage + grass), `foliage`, `grass`, `textures`, `fsr`.
- WebGPU allows only 16 inter-stage varyings (incl. front_facing). PBR + CSM + the SSAO prepass sit
  near the limit; one material over it invalidates the pipeline and blacks out the whole frame. Test
  every material change on WebGPU and read the first validation warnings of a fresh load.
- HDR skies must be peak-clamped (`scripts/clamp-hdr.mjs`): the raw sun disc overflows half-float
  cubemaps and turns the IBL into NaN on WebGPU.
- Babylon is imported per module (`@babylonjs/core/Maths/math.vector`, never the barrel, which
  pulls in all of Babylon). Scene components and engine extensions the barrel used to register
  live in `src/babylonSideEffects.ts`; a "not a function" / silently missing feature usually means
  an import is missing there.
- WebGPU + GPU particles: more than one `scene.render()` per engine frame breaks compute particles;
  `Particles.guardMultiRender()` flushes in that case. When driving frames by hand, leave real async
  gaps (e.g. 16 ms) between `renderNow()` calls so pipelines can compile.
- Render targets: a `renderListPredicate` builds the list from every scene mesh and skips frustum culling (the
  pass draws what is behind the camera too). To filter a depth/shadow-style pass, filter the camera's culled list with
  `getCustomRenderList` (`Atmosphere.skipLowPlantsInDepth`); keep predicates for small fixed lists (the water mirror).
  Scenes are draw-call (CPU) bound on WebGPU: count draws per pass before cutting instances or triangles.
- Motion blur is screen-based (`isObjectBased = false`): object-based blur exceeds WebGPU's 16
  fragment-input limit together with PBR + CSM + SSAO.
- Environment: each map's theme names an HDR sky (`public/assets/env/*.hdr`) used as skybox and
  IBL, with the sun light aligned to the sun in the image (`scripts/hdr-sun.mjs` measures it).
  The procedural sky is the fallback when no HDR is set.
- Cars are procedural by design (`vehicle/CarModel.ts` + `vehicle/carBody/`); a GLB model, if ever added, must keep the
  `CarModel` contract and take its dimensions from the class's `CarSpec`, so visuals match the physics.
- A new class is data: an entry in `CAR_CLASSES`, `TUNING.carClasses` and a `carBody` profile; then `npm run sim --
  balance` must still pass (it tunes nothing by itself: adjust the numbers until it does).
- Lint runs typescript-eslint against a TypeScript 5 copy (`typescript5` + `eslint.shim.js`, plus
  `.npmrc` legacy-peer-deps) because typescript-eslint doesn't support TS 7 yet; remove both then.
- Verify changes in the browser (run the dev server, screenshot, check console errors),
  not just with the type checker.
- Placeholder geometry (boxes/cylinders) is fine until real GLB assets are added.
