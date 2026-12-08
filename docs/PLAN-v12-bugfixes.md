# Plan v12: mobile joystick sticking, white screen in race on WebGPU

Two bugs reported in December 2026.

**Status (2026-12-08): implemented, not yet tested on the affected devices.**
- Bug 1: WP1.1-1.3 done (`touchMath.ts` takeover + `reconcile`, `TouchControls.ts` exit paths, `?touchdebug`).
  Verified with synthetic events in the browser; the iPhone repros still need a real device.
- Bug 2: a likely cause was found and fixed in code: Babylon's FSR1 sharpen (RCAS) divides by `4*mx4` and `4*mn4-4`,
  which gives `0 * Inf = NaN` for black or exactly-1.0 neighbourhoods, and WGSL leaves `min`/`max` with NaN
  undefined (Apple GPUs hide it, others may not). `effects/rcasPatch.ts` clamps both denominators;
  PostProcessing installs it before FSR is built. Desktop WebGPU (Apple) rendered FSR fine before and after, so it
  is unconfirmed on the S26. WP2.2 (frame check + stepped fallback) and WP2.3 (GPU profile, quirk rules, learned
  workarounds, Settings tags) done. One change from the plan: uncaptured WebGPU errors are logged but are not a
  trigger, because Babylon raises a harmless "destroyed texture used in a submit" on every WebGPU load.
- Checked: typecheck, lint, full `npm run sim` (453/453, lifecycle 0 failed). On real WebGPU, the first race frame
  sample was healthy on Pinewood, Frostline (snow) and Skyline (night) at low and ultra, and on WebGL. The fault walk
  with `?gpufault=white` stopped at step 1 and rendered normally. The Settings tags and reset work. Steps 2-3 (post
  off, WebGL switch) are covered by unit checks only.
 Each work package below lists what to change, how to test it, and what counts as done.

---

## Bug 1: touch joystick gets stuck (iPhone)

**What happens:** the on-screen joystick sometimes keeps its last steering or throttle after the thumb is lifted. A new
touch does not fix it. Only pausing and resuming does (`setVisible(false)` calls `releaseAll()`).

### What the code does now (`src/input/TouchControls.ts`, `src/input/touchMath.ts`)

- A pointer is released only when `pointerup` or `pointercancel` reaches `#touch-controls` (listeners on the root, lines
  192-195), or when `window` gets `blur`.
- `pointerDown()` ignores a new touch on the stick zone while the stick already has an owner
  (`if (held(state, "stick")) return state`). So once a pointer goes stale, **nothing can recover it**. That turns
  any missed `pointerup` into a stuck stick. This is the main design gap.
- Ways iOS can lose the `pointerup` / `pointercancel`:
  1. iOS system gestures near the edges (home indicator swipe, Notification Centre / Control Centre pull, app switcher)
     take the touch over. WebKit does not always send `pointercancel` to a captured target, and `window.blur` often
     does not fire (it is especially unreliable in standalone PWA mode).
  2. The pointer capture is lost (`lostpointercapture`, not handled), so the `pointerup` goes to the element under the
     finger, for example the canvas. That event never bubbles through `#touch-controls`.
  3. More than 5 touches, or an incoming call or alert, cancels every touch at once.
  4. `installTouchGuards` (`src/main.ts:147`) calls `preventDefault()` on a quick second `touchend` over
     `#touch-controls`. This is a suspect to check on a device. The overlay already has `touch-action: none`, so the
     guard is not needed there.
- `visibilitychange` / `pagehide` do not release the touch controls (only `blur` does).

### WP1.1: let a new touch recover the stick (pure, `touchMath.ts`)
- `pointerDown(state, id, "stickZone" | "stick")` while another pointer owns the stick: **hand the stick to the new
  pointer** and drop the old one. Only one thumb is ever on the left zone, so an existing owner at that moment is stale.
- Do the same for buttons: a `pointerdown` on a button that another pointer already holds takes it over. A pointer
  whose `pointerdown` repeats an id already in the map replaces its old entry.
- `unit:` checks in a touch suite (`src/debug/unitChecks*.ts`): stale-owner takeover, id reuse, buttons unaffected
  by the stick takeover.

### WP1.2: release from every exit path (`TouchControls.ts`)
- Listen for `pointerup` / `pointercancel` on `window` in the **capture phase** (as well as on the root), so a release
  that lands on the canvas or anywhere else still counts.
- Handle `lostpointercapture` on the root: treat it as a release of that pointer.
- Release everything on `document` `visibilitychange` (hidden) and `pagehide`, as well as `blur`.
- **Reconcile against the TouchEvent list:** add a passive `touchend` / `touchcancel` listener on `document`. If
  `e.touches.length === 0`, release everything. If fewer touches are active than pointers assigned, drop the assigned
  pointers whose last position (`this.pos`) is not near any active touch. WebKit pointerIds are not the same as touch
  identifiers, so match by position. Put the matching in `touchMath.ts` (`reconcile(assignment, positions, activeTouches,
  radius)`) and give it a `unit:` check.
- Remove the `#touch-controls` part of the double-tap guard in `installTouchGuards` (keep it for the canvas), once a
  device test shows it is safe.

### WP1.3: a way to see it happen
- `?touchdebug` (browser only): a small on-screen log of the last ~20 pointer / touch / capture / visibility events
  and the current assignment map. This helps confirm on the iPhone which exit path was missing. It stays as a dev tool.

### Testing
- `npm run sim -- unit` for the reducer and reconcile checks.
- Browser pane, mobile preset, `?touch=1&map=test-oval`: use synthetic events to (a) drop a `pointerup`, then touch
  the stick zone again: the stick follows the new thumb; (b) send `pointerup` only to the canvas; (c) fire
  `visibilitychange`. In each case `__game` input must return to neutral.
- On the iPhone (`npm run dev:lan`): swipe up from the home indicator while steering, pull Notification Centre, put 5
  fingers down, and double-tap the stick zone fast. Run with `?touchdebug`.

**Done when** none of the iPhone repros leave the stick stuck, and a stuck state (if one still occurs) clears with the
next touch on the stick.

---

## Bug 2: white / yellowish screen in races until the engine is set to WebGL

**What happens:** the menu backdrop renders correctly, but a race shows only a white / yellowish hue. With the engine set
to WebGL it renders fine.

### What we know
- **Device: Samsung Galaxy S26 Ultra** (Android Chrome, WebGPU over Vulkan; the GPU is Adreno or Xclipse depending on
  the region, so record `GPUAdapterInfo` when testing). Auto picks WebGPU on Android, so `prefersWebGLByDefault` (iOS
  only) does not apply.
- **Prime suspect: FSR1.** A phone's first run starts on the `low` preset (`app/mobilePerf.ts`), and `low` has
  `renderScale: 0.7`. That builds the FSR1 upscale + sharpen pipeline, which only races use: the menu backdrop skips it
  (`renderScale < 0.999 && !backdrop`, `effects/PostProcessing.ts:110`). That code also forces FSR's upscale and sharpen
  targets to half-float through the private `_textureType`, so the pipeline sees HDR values above 1. The FSR shaders
  (EASU / RCAS) are written for 0..1 input, and RCAS with values above 1 can produce Inf or NaN. That matches a
  full-screen white / yellow hue. On `low` almost every other race-only stage (SSAO, bloom, motion blur, TAA, GPU
  particles) is already off, which leaves few other candidates. The others: dynamic resolution, the touch DPR cap
  (`main.ts:211`), and the HUD's Babylon GUI layer.
- First test on the phone: `?engine=webgpu&off=fsr`. On desktop: `?engine=webgpu` with Render scale 0.7 shows whether
  the fault is Adreno-specific or affects every WebGPU device on a scaled render.
- The menu backdrop runs a reduced pipeline (`backdropGraphics` in `src/ui/menu/Backdrop3D.ts`): no SSAO, motion blur,
  GPU particles, TAA / MSAA, SSR / car probe, light shafts or render scale, and only low shadows. So the fault is very
  likely one of the race-only stages under WebGPU on that GPU. A full-screen bright hue is the usual sign of NaN / Inf
  reaching bloom and tone mapping (the same family as the clamped-HDR issue in CLAUDE.md). A varyings overflow would
  show black instead.

### WP2.1: find the cause (the actual fix)
- Connect the phone over USB and open `chrome://inspect` on the desktop to see the phone's console. Note
  `(await navigator.gpu.requestAdapter()).info`, and read the first WebGPU validation warnings of a fresh load.
- With `?engine=webgpu&map=<map>`, bisect with the existing flags: `?off=fsr` first, then render scale 1 (dynamic
  resolution off), then `shadows`, `post`. If the preset was raised, also try `ssao`, `motionBlur`, `taa`, `msaa`, `ssr`,
  `probe`, `lightShafts`, `gpuParticles`.
- If FSR is the cause, the likely fixes are: tone-map / clamp to 0..1 before RCAS (or keep the sharpen stage 8-bit as
  Babylon intends), or fall back to plain hardware scaling when the half-float FSR path is unsafe.
- Fix the stage that is responsible, for example by clamping its output or the NaN source, or by turning it off for
  that adapter through a small capability table in `GraphicsConfig`.

### WP2.2: detect it automatically (safety net, yes, this is doable)
Two independent detectors, both leading to the same fallback:
1. **WebGPU errors:** in `createEngine` (`src/main.ts`), subscribe to the device's `uncapturederror` and `device.lost`.
   Any validation error before `raceReady`, or a lost device, means the renderer is broken.
2. **Frame sanity check after warm-up:** at the end of `RaceSession.warmUp()`, render one frame and read back a small
   downsampled copy of the final output (for example 16x9, `engine.readPixels` / a tiny render target). If it is almost
   uniform (low variance) and near white, or contains NaN, the frame is broken. A real race frame always has contrast
   between sky, road and scenery. Keep the classifier pure (`effects/frameSanity.ts`) with a `unit:` check
   (uniform white is bad, a real frame is fine, a dark night frame is fine).

**Fallback, in steps** (each step records a learned quirk, WP2.3, and rebuilds the race; no reload until the last step):
1. Turn off the usual suspects for this adapter: FSR (`renderScale: 1`, no dynamic resolution), then check the frame again.
2. Still broken: turn off the post pipeline (`post: false`), and check again.
3. Still broken: switch renderer. If `renderer` was `auto`, store `webgpuBroken` for this adapter key (WP2.3), show a
   one-line notice ("Switched to WebGL for this device") and reload with `?engine=webgl`; `chooseRenderer` reads the
   flag for `auto`. If the user explicitly chose WebGPU, show the notice with a "Use WebGL" button instead of switching
   silently. Settings shows "Auto (WebGL: WebGPU failed on this device)".

Steps 1 and 2 must happen behind the loading screen (the check runs before `raceReady`), and give up after one pass
through the steps so a false positive can never loop.

### WP2.3: GPU quirks (per-adapter feature switches)
A layer in the graphics config chain that turns features off for GPUs known (or learned) to break them:

```
preset -> user overrides -> GPU quirks -> ?off= URL flags -> GraphicsConfig
```

- **Adapter description:** in `createEngine` (`src/main.ts`) read `navigator.gpu.requestAdapter()`'s `info` (vendor,
  architecture, device, description), `features` and `limits` into a plain `GpuProfile` (WebGL: the
  `WEBGL_debug_renderer_info` strings plus the engine caps). It is known before any scene is built, so quirks apply to
  the menu and the first race without a reload. Expose it as `__game.gpuInfo()` and log it once at startup.
- **Static rules, `app/gpuQuirks.ts` (pure):** `{ match, overrides, reason }` entries. `match` can test info
  (`vendor: "qualcomm"`, `architecture: /adreno-8/`), limits (`maxUniformBuffersPerShaderStage < 12` ->
  `nightCarLights: 0`; too few `maxInterStageShaderVariables` -> `ssao: false`) and features (no `shader-f16`).
  `resolveQuirks(profile, rules, learned)` returns the overrides and the reasons. Start with only the rules confirmed by
  WP2.1 (for the S26, likely FSR off, unless the FSR HDR path is fixed instead).
- **Learned quirks:** WP2.2's fallback stores what it had to turn off, keyed by vendor + architecture + browser major
  version (so a browser update tries again), in `UserSettings` (sanitised in `Settings.ts`). They go through the same
  `resolveQuirks`.
- **Precedence:** a quirk wins over the preset, and an explicit user choice wins over a quirk. Settings shows a
  quirked option as "Off on this GPU" with the reason, plus a way to force it back on (with a warning) and a "Reset GPU
  workarounds" button that clears the learned quirks.
- **Limits of the approach:** Chrome often leaves `device` / `description` empty, so rules match on vendor and
  architecture. Limits and features describe what the spec allows, not driver bugs: the frame check (WP2.2) stays the
  detector for new problems.
- **Checks:** `unit:` for rule matching (info / limits / features), precedence (preset < quirk < user < URL flag), the
  learned-quirk key and the settings sanitiser. In the browser pane: a fake `GpuProfile` via a URL flag
  (`?gpu=qualcomm/adreno-8xx`) shows the quirk applied, the label in Settings and the override.

### Testing
- `unit:` for the frame classifier, the fallback step sequence (pure: broken / fine -> next step) and `chooseRenderer`
  with the broken flag.
- Browser pane: force a broken frame (a debug hook that sets exposure to 1e6 under `?engine=webgpu`, optionally only
  while FSR is on) and check that each step, the stored quirk, the notice and the reload all work. Check that a normal WebGPU load does not trip it on
  every map (day, night, Frostline snow / tunnel).

**Done when** the affected device renders races on Auto, either because WP2.1 fixed the stage or because WP2.2 / WP2.3
turned off what breaks (switching to WebGL only as a last resort), and no normal device trips the check.

---

## Order
WP1.1 + WP1.2 (small, high value) -> WP1.3 alongside the iPhone test. For bug 2, try `?off=fsr` on the S26 Ultra and the
desktop render-scale repro first. Then WP2.1 and WP2.3 (GpuProfile + rules) can run in parallel; WP2.2 builds on WP2.3's learned quirks. Keep `npm run sim` green throughout.
