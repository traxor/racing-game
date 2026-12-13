# Plan v25: faster, more aggressive bots

Goal: hard and expert bots drive visibly better and harder. They take each corner at the speed its radius, banking and
the car's real grip allow, they powerslide where a slide pays, and they race more aggressively. If driving skill alone
is not enough, expert gets a small declared performance bonus (about 5% top speed). Easy and medium keep their
current lap times.

Target version: 0.28.0 (minor: player-visible).

## Where the bots are today (measured 2026-12-13, `npm run sim -- "ai: pace" -v`)

- Expert already uses 99% of the class's skidpad grip (`gripUsage` 0.99, no fear) and beats the limit-autopilot lap by
  5-25% on every map except Frostline (1.00). Striker best laps: hard 64.4 s on Pinewood, 67.4 Canyon, 55.1 Canal,
  67.2 Skyline, 70.9 Frostline, 65.4 Stockholm. So raising `gripUsage` has nothing left to give.
- What the driving model leaves out (read from `ai/SpeedProfile.ts`, `Controller.ts`, `RacingLine.ts`):
  1. **One grip number per class** (`TUNING.ai.classGrip`, a skidpad value at one speed). The car's real limit rises
     with speed (downforce: Lance most) and changes with banking, crests and dips. The profile is therefore too slow
     in fast and banked corners and has no margin signal on crests.
  2. **The line minimises curvature, not time.** `lateApex` is 0, one line serves all four classes, and the path-length
     weight is a tie-break only.
  3. **No friction circle on the way out.** The forward pass assumes full engine force in any corner; the controller
     then caps the throttle by steer angle (`exitThrottle`, floor 0.35), a crude stand-in that costs exit speed.
  4. **Bots never press drift** (`out.drift = false` everywhere; the slip counter-steer and the adaptive grip drop
     actively fight any slide).
  5. **Racecraft is polite:** overtakes are plain lane changes at 1.5 m/s, no late-braking pass, no ram tactic, the
     follow gap is a time gap.
- There is no cheat of any kind; `ai: no speed cap` only proves nothing holds the bot back.

## Work packages

Each WP ends with `npm run sim` green and its numbers written back into this file. WP1-WP3 are independent after WP0;
WP4 depends on their result; WP-L (launch at GO) is independent of all of them; WP5 closes.

### WP0: corner study probe (no behaviour change)

`scripts/probes/cornerStudy.ts <map> <class> [difficulty]`: per corner of `cornersOf(track)`: radius, turn angle,
banking, entry / apex / exit speed, time through the corner, the lateral acceleration actually reached versus the
budget, and time lost to the throttle cap on the exit. A second mode drives the same corner by script in three ways
(grip at the limit, powerslide, flick) per class and prints time and exit speed.

Output decides WP2's scope: the list of (class, radius, turn angle, speed) cells where a slide is faster, equal
(within 0.1 s) or slower than grip. Expected from the drift numbers (`driftTurnShare` 0.8, `driftSlideFriction` 0.55-0.8):
slides win or tie only in tight corners with a large turn angle (hairpins, squared city corners), Wasp and Bulwark
more than Lance.

### WP1: corner speed from physics, and a time-optimal line

1. **Speed-dependent grip budget.** Replace the constant `aLat` in `cornerSpeed` / `brakeAvailable` with a per-class
   function `aLat(v)` built from the resolved spec (mu, downforce, tyre load sensitivity), calibrated by three skidpad
   speeds per class (extend the `cars:` skidpad check to 60 / 110 / 160 km/h; `classGrip` becomes a small table).
2. **Banking and vertical curvature.** Add the road's cross slope and vertical curvature per line waypoint to
   `RacingLine` (`bank`, `kappaV`). Budget = aLat(v) x (normal load share from crest / dip) + g x sin(bank). Pinewood's
   banked hairpin and Skyline's banked spiral get faster, crests get honest margins.
3. **Friction circle in the forward pass.** Acceleration available = accel x sqrt(1 - (lateral use)^2), like the
   backward pass. Then the controller's steer-based throttle cap is scaled by skill: unchanged for easy / medium,
   mostly replaced by profile tracking for hard / expert (new skill field `exitCommit` 0..1).
4. **Minimum-time line.** Keep the elastic band as the start, then a per-corner search over apex shift (`lateApex`)
   and turn-in distance that minimises `predictedLapTime` for the class. Lines become per class (cache key: layout +
   class; `ai/prime.ts` primes them; budget: load time per map +<= 150 ms, checked in `perf:`).
5. Grid cache: `profileKey` / `classProfiles` take the new inputs; profiles stay precomputed (no per-tick cost).

Checks: `unit: ai racing line` (line inside margins, ramps, parapets as today, per class), `unit:` grip function
against the skidpad table (ratio 0.97-1.03 at each speed), `ai: clean laps` unchanged limits, `ai: pace` re-measured.
Expected gain: 1.5-3% per lap for expert, most on Pinewood, Skyline and for Lance.

### WP2: powerslides

1. **`ai/DriftPlan.ts` (pure, per track and class, primed):** for each corner decide grip or slide from the WP0
   table, stored as data in `TUNING.ai.drift` (per class: max radius, min turn angle, speed window). A slide plan has an
   entry point, side, target slip angle, and a release point chosen so the regrip (`driftExit*`) ends along the line
   at the exit.
2. **Controller drift mode:** while a plan is active the bot holds drift and steers to control the slip angle, using
   the inverse of `driftTargetSlip` (more steer = deeper angle = tighter path, more scrub); the throttle holds the
   planned speed; a brake tap or lift inside `driftFlickWindow` gives the flick entry on tight corners. The slip
   counter-steer and the adaptive grip drop are gated off while `car.driftPhase` is not idle.
3. **Who slides:** new skill fields `driftUse` (easy 0, medium 0.15, hard 0.7, expert 1) and `driftStyleLossS` (time a
   bot will give away for a slide that only ties: hard 0.1 s, expert 0.05 s, so slides are seen but never slow them
   much). A seeded draw per corner and lap, like the anchor rule. Medium sometimes botches (overshoots the angle:
   an existing "wide exit" mistake).
4. **Save move:** a bot that arrives too fast or runs wide (late-brake mistake, a shove, damage) flicks into a
   slide to rotate instead of understeering onto the grass (hard / expert).
5. **Never slide:** beside parapets and in tunnels, within ramp zones, with a car alongside within 3 m, on a
   punctured or badly damaged rear, with a harpoon the bot wants to keep; on the ice lane only expert, with
   `driftAngleScale` in the plan.
6. `HumanModel.post` already passes `drift` through; add the reaction delay and a minimum hold time.

Checks: `unit: ai drift plan` (plan geometry, determinism, forbidden zones), new `ai: bots powerslide` (expert and
hard, each class, Pinewood hairpin + a Canal squared corner + Frostline: drift held, peak slip within the class cap,
no spin, wheels stay on the road, corner time <= grip time + `driftStyleLossS`), `ai: human-likeness` (steer-rate
limit excludes ticks in a drift), pack races. `docs/HANDLING.md` "Bots never press drift" is removed.

### WP3: aggression

All scaled by `aggression`, so easy barely changes.

- **Braking:** expert / hard brake later and trail deeper (`brakeBiasM` +1 / +0.3 m, `trailBraking` by skill).
- **Late-braking pass:** an overtake may start in a braking zone on the inside when the bot's own profile allows a
  later braking point than the car ahead is using (uses the existing `shiftM` path); it must make the apex or give up.
- **Faster, firmer moves:** lateral rate 1.5 -> up to 2.5 m/s at expert, shorter follow gap, earlier overtake start,
  the pass holds its side through the corner; defence blocks once and holds the inside.
- **Contact tolerance:** `keepSep` smaller for expert (door-to-door), no deliberate hits except:
- **Ram tactic:** with a Ram plate (or a healthy Bulwark) and a slower car straight ahead on a straight, hard /
  expert close at full throttle instead of following. Closes the "no ram tactic" gap in docs/AI.md.
- **Boost:** burned on corner exits as soon as the profile shows no braking within the burn time, not only on long
  straights.

**Done (see docs/AI.md "Racecraft").** Measured with 8-bot packs, 6 menu maps x seeds 4242, 3, 4 (mean per race; before -> after):
expert no items overtakes 6.9 -> 9.1, contacts per bot-lap 0.011 -> 0.045, winner 189.4 -> 189.0 s; expert items 11.0 -> 12.7 overtakes,
winner 195.8 -> 191.6 s; hard items 12.7 -> 13.6, no items 8.4 -> 8.7; mixed items 13.2 -> 14.7, no items 10.2 -> 13.8. Contacts stay far under
the limit (1 per bot-lap); touches rise. Not done: Bulwark nudge; the "defends once" logic already existed.

Checks: pack-race suites keep the jam limit (8 s) and wreck limits; the contact limit is re-measured and raised only
for expert fields, with the new number recorded; overtakes per race must go up for hard / expert; new
`ai: late-braking pass` (expert passes a medium bot into a hairpin within 2 laps, no contact above 5 HP).

### WP4: expert bonus (only if WP1-WP3 fall short)

Decision gate: after WP3, compare expert laps with a human reference (record a few strong laps per map with
`__game`, or use the user's personal bests). If expert is already faster than a strong human, skip this WP.

Otherwise: `TUNING.ai.difficulty.expert.assist = { topSpeed: 1.05, engine: 1.03 }` (grip stays 1: extra grip looks
like cheating, extra straight-line speed reads as a strong car). Implementation:

- `resolveCarSpec(classId, assist?)` returns a scaled spec for that racer; everything already reads `car.spec`
  (physics, `longitudinalModel`, the profile), so the bot plans with its real car. Profile cache key gains the assist.
- Online: the server's bot seats carry the assist in the racer list (additive field, no protocol bump); clients
  build bot proxies and near cars from it, else prediction corrects on every straight.
- Not applied to hard or below, never to humans, not in `balance:` (autopilot laps) or `cars:`.
- `ai: no speed cap` becomes two checks: nothing holds a bot back, and expert top speed is within 1.03-1.05 x the
  class value while every other level is <= 1.00.

Rejected: rubber-banding (speed by race position). It feels unfair in both directions and breaks determinism checks.

**Done (the product owner asked for it explicitly, so the decision gate was skipped).** Numbers used:
`TUNING.ai.difficulty.expert.assist = { topSpeed: 1.05, engine: 1.06, grip: 1.03 }`, every other level 1 / 1 / 1 (not
jittered). Unlike the draft above it also gives 3% tyre grip (`frontMu`, `rearMu`, `frontGrip`, `rearGrip`; the bot's cornering
budget `aLatBase` carries the same factor) and the cosmetic gearbox `finalDrive` is divided by `topSpeed` so the tach reads as before.
Where: `resolveCarSpec(classId, assist)` (one cached scaled spec per pair, identity = the plain object), `Car` option
`assist`, `RacerSpec.assist` (default for an `"ai"` racer: `botAssist(difficulty)`; the online replica sets it from
`NetRacer.bot`, which already carries the difficulty, so no protocol change), `BotDriver.spec` / `aLatBase`, profile
cache keyed by the spec object, `Combat` / `Tactics` take the spec. docs/AI.md "Expert assist".

Measured (striker seed 0, best of laps 2-3, `ai: pace`): expert lap before -> after, all four classes within these
ranges: test-oval 21.4 -> 20.8 s (2.4-3.0%), Pinewood 62.7 -> 60.2 (3.9-4.3%), Canyon 66.7 -> 63.6 (4.7%), Canal 53.4 ->
51.6 (2.8-3.7%), Skyline 65.4 -> 63.3 (2.5-3.3%), Frostline 68.6 -> 65.9 (3.3-4.1%), Stockholm 64.2 -> 62.6 (2.3-2.7%); about
3.4% on average, a bit above the 1.5-2.5% estimate (corners gain from grip and engine too, not only straights). Top speed on
a flat lap 1.046-1.050 x the class value (limit 1.05); other levels <= 1.005. Bands (mean best lap / expert, 3 seeds) moved by
+0.03 to +0.04: hard 1.011-1.035 -> 1.045-1.077, medium 1.044-1.081 -> 1.095-1.122, easy 1.097-1.147 -> 1.151-1.185; the
`PACE_BAND` limits were shifted with the same widths (hard 1.05-1.07, medium 1.09-1.12, easy 1.14-1.20, +-0.01 tolerance).
`ai: clean laps` unchanged and green. Known fallout: the 8-bot pack control without items (`ai: pack race without items`)
reaches 3 (Pinewood) and 4 (Frostline) cars under 20 km/h at once with the expert in the pack (limit 2): a knot of slow bots
in the 'avoid' state at the first corner / on the ice lane that the faster expert runs into; the 8 s jam check and every other
pack variant pass. Chaos-sensitive (it moves with any one of the three assist numbers), traffic tuning is not part of WP4.

### WP-L: launch at GO (all difficulties; independent, can ship first)

Every bot, easy included, is at full throttle the tick the countdown ends.

What the code does today: during the countdown `RaceSession` replaces every racer's input with full throttle + full
brake (`COUNTDOWN_HOLD_INPUT`, the vehicle's hold state), so every car, human or bot, already sits "revved" and the
engine audio already plays the launch RPM. What a bot loses is after GO, in its own pipeline, which is not checked
today (unmeasured; step 1 measures it). Likely sources:

- `HumanModel.post`: the pedal lag and rate limit (easy: 160 ms lag, 4 /s, so about 0.4 s to full throttle) if the
  filtered throttle is not already at 1 when GO comes; throttle noise on top.
- `Tactics`: the car on the grid slot ahead is seen `reactionMs` late (easy 380 ms), so for that long it still looks
  parked and the follow / stop cap holds the bot; a `boxedIn` hold (cap 0) at GO.
- `Controller`: the speed-error integral starts at 0, and the steer-based throttle cap applies if the first aim is
  off the nose.

Steps:

1. Probe + check first: per bot, time from GO to throttle >= 0.95 and to 30 km/h, per difficulty and grid slot,
   8-bot grid on the oval and Pinewood, 8 grid seeds.
2. `BotRaceView` gains `countdown` (true before GO). While it is true the bot's own output is throttle 1, steer 0,
   and the human model's pedal filters are held saturated (`throttleLag` = `throttleRL` = 1, no noise, no lift
   mistake), so the first racing tick already outputs 1.
3. For `launchS` (about 1 s) after GO: no throttle noise, no lift, no exit-throttle cap, and `Tactics` treats the
   other grid cars as launching with it (predicted at the bot's own acceleration, not as parked), so the delayed
   view of the row ahead does not cap it. A car that really stays put (an idle human) is handled as today by the
   stopped-car logic once it has stood still for `pullOutStillS` after GO.
4. No reaction time at GO for any difficulty (the countdown is anticipated, as a human anticipates it).

Checks: new `ai: launch` (every bot of every difficulty: throttle >= 0.95 on the first racing tick with a clear slot
ahead; time to 30 km/h within 0.05 s of a scripted full-throttle car of the same class; no contact in the first 5 s
over the 8 seeds), `ai: idle car on the grid` unchanged (it is the case most at risk), pack races re-run.
Risk: all eight cars launching in step makes the first corner tighter; the pack-race jam and contact numbers decide.

### WP5: bands, docs, release

- Re-measure references and retune rows so that: easy and medium best laps stay within +-0.5% of today's numbers
  (lower their `gripUsage` to cancel WP1's gain); hard / expert stays in the 1.02-1.04 band; `PACE_BAND` and the
  Frostline reference (the expert's own lap) are updated.
- `npm run sim` (all), `npm run netsim` (`server-bots`, `city-race`, `botMsPerTick`), `perf: bot cost` <= 1 ms.
- Browser check on WebGPU: watch an 8-bot expert race per map (spectate), skid marks and smoke from bot slides.
- Update `docs/AI.md` (pipeline, new skill fields, drift, ram tactic, assist), `docs/HANDLING.md`, `CLAUDE.md`.

## Expected result

| | today | after WP1-WP3 | with WP4 |
|---|---|---|---|
| expert lap | reference | 2-4% faster | a further 1.5-2.5% on fast maps |
| hard lap | expert + 2-4% | same band behind the new expert | unchanged |
| medium / easy lap | | unchanged (+-0.5%) | unchanged |
| slides per lap (expert) | 0 | 2-6, map dependent | |

These are estimates until WP0 and WP1 produce numbers.

## Risks

- **Pack races are chaotic** (docs/AI.md "Known limits"): faster closing speeds and slides in traffic will move the
  jam and contact numbers on some grid seeds. WP2 rule 5 and WP3's checks exist for this; budget time for it.
- **Slides may not be faster anywhere.** Then they run only under `driftStyleLossS` (show, tiny cost) and as the save
  move. Changing the drift physics to make slides pay would change player handling: out of scope here.
- **Per-class lines** multiply line and profile caches by 4; keep priming inside the loading budget.
- **Skyline parapets and tunnel walls** have little margin; the banking term must not raise speed where the limit is
  the wall, not grip (keep `wallEdgeMargin`, re-run the WP7 damage probe).

## Open decisions

1. Expert bonus on by default for "Expert" (recommended, if the gate says it is needed), or a fifth level "Expert+"?
2. May expert fields trade more paint (higher contact limit in the pack checks), or must contact stay at today's level?
