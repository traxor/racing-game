# Plan v36: a steady frame rate on every map

Goal: the same steady frame rate on all twelve maps, anywhere on the map, with the picture unchanged. Measure first, then take
out the biggest costs one by one, and compare screenshots after each step. Presentation only: the sim is untouched.

## 1. How it is measured

`node scripts/perf-probe.mjs` runs a built client in a real Chrome (WebGPU by default):

- **Spots:** 12 places round the lap per map, the player and 7 cars put there, the sim standing still, 60 frames each:
  CPU ms of the frame, GPU ms from timestamp queries (per pass), draw calls, triangles, a screenshot (`--shots`).
- **Drive** (`--drive <s>`): the autopilot with 7 bots. CPU / GPU p50 / p95, what the slow frames spend more on, and every shader
  compile with the mesh that caused it and the define that differs.
- **Real display** (`--headed --vsync`, `--pacer` for the frame pacer): the intervals between the refreshes that drawn frames belong to,
  and **judder**, the share of frames whose interval differs from the one before by more than half a 120 Hz refresh.

Without vsync Chrome runs uncapped and `dt` / fps are only a rough guide: compare CPU and GPU ms. `performance.now()` intervals hide
judder: a late callback runs at once, so they read 12, 12, 12 ms while the screen alternates 8.3 / 16.7 ms. Only the frame timestamp
(`document.timeline.currentTime`) shows it.

## 2. Where the time went

Draw calls (CPU) were the main cost: 1200-1860 per frame. Passes that drew the scene again took more than half of them:

| Cost | Was | Now |
|---|---|---|
| Atmosphere depth map | its own pass over the whole view | the main pass's prepass depth (`effects/sceneDepth.ts`); only water has a small depth pass of its own, for what can lie under water (`underWater`) |
| Light shafts | a full geometry pass that never showed a shaft | not drawn; the x1.1 brightness it did have is kept (section 5) |
| Shadow cascades | every caster in every cascade | per-cascade caster test (`effects/shadowCulling.ts`) |
| Car reflection probe | all 6 faces, every mesh | faces spread over frames (`effects/probeSlices.ts`), per-face culling, nothing under a texel |
| Motion blur car mask | every part of every car | one merged outline per car class, as thin instances (`effects/CarMotionMask.ts`) |
| Water mirror | bushes and rocks up to 3.5 km away | small scenery within 250 m, trees within 900 m |
| Main view | curbs, spanners on repair kits and brake calipers far under a pixel | contribution culling (`effects/viewCulling.ts`): `setViewCull(mesh, {cullSmall, viewRange})`; brakes hidden over 60 m |
| Babylon's active-mesh loop | a ready check on every disabled mesh (over half of them) | only enabled meshes are handed to it (`ViewCulling`) |
| SSAO blur | full resolution | half resolution |
| Chromatic aberration | a full-screen pass at strength 0 | leaves the chain while there is no boost (`effects/postChain.ts`) |

**Stalls of 40-250 ms on first use.** The warm-up compiled every shader but drew only what the grid sees, and the GPU builds a render pipeline at the first *draw* of a
variant: park grass, ramp sides, tunnel lamps, missiles and the first boost flame stalled the race, at the same moment in every race, worst with a cold shader cache.
`perfCounters().compiles` does not see these; the probe lists them (`drive.pipelines`). `RaceSession.warmUp` step 4c now draws one mesh of every variant (`ViewCulling.warmDraw`), one
caster per tree kind into the shadow map, the sun glare pass, and lets one car's particle systems emit (`Particles.warmAll(pos, true)`: a GPU system that never emitted is not drawn).
Two missing shader variants were fixed on the way (lit missile booster, street trees in the shadow map).

## 3. Frame pacing

A 9-16 ms frame on a 120 Hz screen cannot hold 120 and, left alone, alternates between one and two refreshes. `app/framePacer.ts`
(pure) locks to an even fraction of the refresh rate (120 -> 60 -> 40 -> 30) when the full rate cannot be held, and tries the faster rate
again after a calm stretch, less often each time it fails. Setting **Graphics > Steady frame rate** (`UserSettings.steadyFrames`, default on;
used while the frame cap is off). It is fed the frame timestamp (`app/frameStamp.ts`), as is the sim's frame time, and it learns the refresh
rate from the light frames of the menu and the loading screen. Debug: `__game.pacer()`.

The dynamic resolution governor no longer lowers the resolution when the CPU is the limit (fewer pixels would not help).

**Late frames at a lock (v0.45.1).** `FrameClock` snaps the frame dt to whole multiples of a period it estimates from the frames it is fed. Locked to
every 3rd or 4th refresh it sees no single-refresh frame, so that period became the lock's interval (25 ms at 40 fps on 120 Hz), and a frame one refresh
late (33.3 ms) was inside its snap tolerance: fed to the sim and the camera as 25 ms. The camera moved 20-25 % too little on every late frame and the
missing time came back slowly or in a jump of two "periods" (about 50 ms). Measured in Chrome at 120 Hz with a forced CPU load: 40 of 40 late frames
cut at the 30 fps lock, and with half the frames late 8 catch-up jumps of 61-67 ms in 12 s. `FrameClock.next(dt, displayPeriod)` now takes the
display's period from the pacer, which sees every callback, drawn or not, and repays its debt per refresh instead of per frame (the pacer's period
is about 0.4 % short, a median of timestamps rounded to 0.1 ms; per frame, that error piled up to a 16 ms step at 30 fps). After: no frame altered,
no jump, the sim at most 2 ms behind the screen.
Locks at 1/1 and 1/2 were never affected (a late frame there is an exact multiple or outside the tolerance).

**The display's period only gets longer in the menu.** The pacer used to believe a longer period after ten unlocked seconds of longer callback
intervals (a window moved to a slower screen). A race whose every frame is slow looks the same when the pacer cannot lock it (Steady frame rate
off, a frame cap the game cannot hold, a screen under 60 Hz), and so does a loading screen (35 ms slices) or the pause menu over a slow race: the
period became the frame interval and the frame clock cut late frames again. Now only callbacks of the menu and the lobby count toward it
(`FramePacer.observe(dt, menu)`); a shorter period is still followed at once, anywhere. Measured with the setting off and 57 s of frames of 2 to 4
refreshes: the period stays 8.3 ms and no frame is altered. The price: a window moved to a slower screen during a race is noticed at the next menu
visit. By the arithmetic (not tried on two screens) 120 to 60 Hz changes nothing, the intervals being whole multiples, and 144 to 60 Hz leaves
the frame times uneven until then. A machine whose menu backdrop never reaches the display's rate for ten seconds can still fool it.

## 4. Results

M4 Pro, 120 Hz screen, Chrome, WebGPU, preset high at 3024x1890 (screen columns: 3024x1720), v0.43 → v0.44. Judder includes the seconds before the pacer
locks (about 3.5 s of the 15 s drive). Medium: the same 6 spots.

| Map | CPU ms, 12 spots | worst spot | GPU ms | Draws | Drive CPU p95 | Medium CPU | Medium GPU | Screen fps | Judder |
|---|---|---|---|---|---|---|---|---|---|
| pinewood-ridge | 10.8 → 6.6 | 12.3 → 7.7 | 11.9 → 9.3 | 1609 → 642 | 16.0 → 10.2 | 5.9 → 5.3 | 6.4 → 6.3 | 54 → 62 | 45 % → 10 % |
| sunset-canyon | 9.4 → 5.0 | 11.3 → 5.5 | 11.5 → 8.9 | 1389 → 480 | 12.5 → 7.4 | 5.5 → 4.5 | 6.9 → 6.6 | 60 → 63 | 14 % → 17 % |
| canal-quarter | 10.8 → 6.0 | 11.8 → 6.8 | 10.7 → 8.4 | 1601 → 599 | 14.1 → 8.7 | 5.8 → 5.0 | 5.8 → 6.2 | 65 → 64 | 41 % → 16 % |
| skyline-loop | 9.2 → 6.1 | 11.2 → 7.1 | 10.2 → 9.1 | 1206 → 554 | 13.6 → 8.6 | 6.3 → 5.7 | 6.7 → 7.1 | 66 → 62 | 40 % → 12 % |
| frostline-pass | 10.4 → 6.3 | 11.0 → 6.7 | 14.5 → 11.6 | 1569 → 588 | 14.3 → 8.1 | 6.4 → 5.7 | 9.3 → 9.1 | 50 → 61 | 76 % → 6 % |
| stockholm | 11.8 → 6.5 | 13.9 → 7.3 | 10.5 → 8.2 | 1736 → 658 | 13.2 → 8.4 | 6.0 → 5.1 | 5.8 → 6.0 | 68 → 65 | 53 % → 14 % |
| container-port | 9.7 → 5.6 | 11.7 → 6.5 | 9.8 → 7.3 | 1490 → 553 | 12.5 → 8.1 | 5.5 → 4.9 | 5.1 → 5.5 | 71 → 66 | 67 % → 9 % |
| iron-gorge | 13.6 → 7.4 | 15.4 → 8.5 | 13.0 → 10.2 | 1678 → 648 | 19.6 → 11.4 | 7.2 → 6.2 | 7.4 → 7.3 | 51 → 61 | 66 % → 6 % |
| meridian-international | 8.9 → 4.8 | 10.1 → 5.4 | 10.2 → 7.5 | 1270 → 437 | 18.5 → 12.3 | 5.2 → 4.4 | 5.7 → 5.7 | 64 → 65 | 46 % → 12 % |
| thames-reach | 12.1 → 7.0 | 13.3 → 7.8 | 13.0 → 10.6 | 1864 → 593 | 18.2 → 10.3 | 7.9 → 6.6 | 8.5 → 8.5 | 47 → 60 | 73 % → 7 % |
| five-boroughs | 11.2 → 6.7 | 13.0 → 8.0 | 10.6 → 9.9 | 1366 → 562 | 17.0 → 9.6 | 7.8 → 6.2 | 7.2 → 8.0 | 60 → 62 | 45 % → 11 % |
| long-haul | 13.7 → 7.8 | 16.1 → 9.2 | 12.4 → 9.5 | 1681 → 591 | 20.9 → 12.3 | 8.2 → 6.5 | 7.0 → 6.9 | 58 → 61 | 41 % → 8 % |

Mean over the maps: CPU 11.0 → 6.3 ms, GPU 11.5 → 9.2 ms, draws 1538 → 575. Longest frame on the screen 175 → 33 ms. Load time unchanged.
On medium the GPU time stays about the same (Five Boroughs +0.8 ms): the main pass writes the depth there too, for 1-2 ms less CPU. Screenshots differ by 0.5 to
2.3 grey levels of 255 on average, all of it animation timing (countdown digit, item boxes, rain, swaying trees).

## 5. Open ends

- `TUNING.graphics.lightShafts.strength` is 0: the old effect never drew a visible shaft, so the shipped look has none. `effects/LightShafts.ts`
  can draw real ones from the depth buffer (any strength above 0); that changes the look, so it is off.
- Frostline Pass is the heaviest map for the GPU (p95 ~16 ms on high at this resolution), so the pacer may drop to 40 fps there for a while. Graphics > Dynamic resolution (off on high and ultra) lets
  it lower the resolution instead.
- Thames Reach near 3 % of the lap: two building walls lie in the same plane and flicker (older than this plan).
- What is left on the CPU: the main pass (~4 ms), the probe (1.3-1.7), the cascades (~1), Babylon's active-mesh loop (~1), the HUD texture
  upload (~0.8).
- A new mesh that is small and stands still should get `setViewCull(mesh, { cullSmall: true })`. Never mark one that moves: a culled
  mesh gets no matrix update, so it would not come back.
