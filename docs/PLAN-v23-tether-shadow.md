# PLAN v23: Tether & Shadow (grapple / harpoon, chain shot, smoke)

Status: **proposal, decisions D1-D4 made** (not started). Goal: items that change how cars *move* and what drivers can *see*, not
only how much HP they lose. Three new items on two new shared systems:

| Item | Mount / button | System | Role |
|---|---|---|---|
| **Grapple** (harpoon mode + anchor mode) | front, **Front fire** (new) | tether | movement + offence |
| **Chain shot** | roof, Primary | tether | offence (pack weapon) |
| **Smoke** | rear, Secondary | concealment | defence |

Roster 13 -> 16. Candidates for a later step, same systems: Tow cable (rear tether), Decoy (concealment), Winch, Anchor
line (see "Later" at the end).

## 1. Shared system A: tethers (`weapons/tether.ts`)

One pure-ish module for every cable: two ends, each a car (local attach point) or a fixed world point (anchor), a rest
length, a stiffness / damping, a max length, a break rule and a TTL.

- **Forces, not Havok constraints.** The game uses no physics constraints today; a spring-damper force applied in the
  per-car step (like the raycast wheels) stays deterministic, is replayed by own-car prediction
  (`RaceSession.stepPredicted`) and is easy to cap. Tension only (a slack cable pushes nothing).
- **Break rules**, checked every tick: tension over `breakN`; the towed car's slip angle over `breakSlipDeg` (a drift
  cuts the line, so `driftModel` is the counterplay); line of sight to the anchor lost (raycast `GROUND_QUERY`
  plus obstacles, every few ticks); either car wrecked / reset / in a tunnel portal; TTL.
- **Render:** one cable mesh per live tether (a sagging catenary of N segments, thin instances, pooled, warmed in
  `RaceSession.warmUp`), a hook / anchor mesh at each end, a snap whip on break.
- **Audio:** winch whine by tension, hook clank, cable snap (new synthesised cues in `audio/sfx/cues.ts`).
- Tuning: `TUNING.weapons.tether` (shared) + per item overrides.

## 2. Shared system B: concealment (`weapons/concealment.ts`)

Volumes that hide things. Pure data like `race/GroundHazards.ts` (a list of spheres / capsules with a phase and a TTL).

- **Locks:** `weapons/locks.ts` skips a target inside a volume, and a homing missile whose target enters one loses the
  lock (same path as Flares). Bots use the same query, so they agree.
- **Bots:** a bot inside or looking through a volume reads an older perception frame and with more noise
  (`ai/Perception.ts` already has a delay line; add a per-car extra delay), and tends to slow down.
- **Players:** a screen effect when the camera is inside or looks through a volume, the own one included (D4: Look back
  over your own trail is veiled) (grey veil, fog distance), the minimap hides cars inside
  the volume, nametags fade out.
- **Visual:** a soft particle volume (pooled), drifting with the car's wake, thinning over its TTL; at night the smoke
  catches headlights (`NightLights`).

## 3. The items

### 3.1 Grapple (front): one item, two modes

Fire aims at the target ahead of the nose (cone ~25 deg, 60 m), and the target type picks the mode.

**Harpoon (a car ahead):** a fast bolt (not instant: it can miss, Flares / Rear guard can stop it). On a hit the bolt
ties you to that car for up to 5 s:
- You get towed: a pull toward the target (slingshot); release the fire button / time out and you keep the speed.
- The target pays a drag force and a small yaw toward you.
- Either driver breaks it with a hard steer / drift (`breakSlipDeg`), or by braking harder than the tension limit.
- On release while close: an optional free ram contact (`weapons/ram.ts`), small HP.

**Anchor (no car in the cone, a solid obstacle to the side / corner inside):** hooks the nearest tree, rock, lamp post or
building (`Track.obstacles`) within ~30 m. While held, the car swings round the anchor point at the rope length: a
high-speed corner without braking. Release to fly off along the tangent. Misjudge it and you whip into the wall (normal
crash damage; the thrown-car rules of v22 apply). The cable can clothesline a car that drives through it (small hit, the
cable breaks).

Counterplay: drift to cut the harpoon, Rear guard blocks the bolt, Flares break the aim lock, Smoke hides you from it.

Starting numbers (to tune in sim): harpoon range 60 m, bolt 90 m/s, pull 9 kN, target drag 5 kN, TTL 5 s, break slip
35 deg; anchor range 30 m, hold up to 3 s, rope 12-30 m. 2 charges.

### 3.2 Chain shot (roof, Primary)

Two weights on a short chain, fired forward, spinning flat, unguided (it wants aiming, like Darts).

- **One car hit:** the chain wraps the wheels: steering locked near centre and grip down for 1.5 s, plus a rear-wheel
  part hit; low HP (~10). A car mid-drift spins out.
- **The chain between two cars:** catches both; they are tethered together (short rope, 4-6 m) for up to 3 s. They drag
  each other, and the first to drift / steer hard breaks it. Two cars side by side in the pack become one problem.
- **Ground / scenery hit:** wraps a post or tree and stays as a short low obstacle for a few seconds.

Bots: fire into a pair of cars side by side ahead (that is the payoff), dodge with a steer like a missile.
Starting numbers: speed 70 m/s, span 3.5 m, range 80 m, 2 charges.

### 3.3 Smoke (rear, Secondary)

Tap: a burst cloud behind the car (radius ~8 m, 6 s). Hold: a trail of smaller puffs while held (fuel like Boost,
3 s). Effects from system B: locks break, homing missiles lose the target, bots read late, chase cams inside get the
veil, the minimap hides cars inside. No damage.

Synergies: with Grapple (the chaser cannot aim through it), Oil / Mine dropped inside it (unseen), and at night.
Starting numbers: 2 bursts per pickup or 3 s of trail.

## 4. Decisions (made)

- **D1: a new Front fire button.** The front mount gets its own button (`InputState.front`, `bindings.ts` action
  `front`). Bindings: keyboard **F** (taken out of the Primary aliases; Primary keeps E / Ctrl), pad **LB** (button 4,
  taken out of the Secondary aliases; Secondary keeps B), touch: a third item button FRONT beside ROOF / REAR
  (`input/TouchControls.ts`, `TUNING.input.touch` layout, both schemes). Passive front items (Ram plate) ignore it. Also:
  the HUD front slot gets a button prompt (`ButtonPrompt`, `itemPrompt.ts`), the Controls screen lists it, the tutorial
  gets a step for it (WP6), bots and the autopilot get the field, the wire input gets one more bit (part of protocol v10),
  sandbox scenario inputs accept it. Spectating keeps LB = previous car (separate `UI_ACTIONS`, as today).
- **D2: Grapple is one item.** The mode follows the target: a car in the front cone = harpoon, otherwise the nearest
  solid obstacle in reach = anchor, otherwise the bolt flies and misses. The HUD slot shows which mode a press would
  give right now (a car or an anchor glyph), so the pick never feels random.
- **D3: roll weights.** Grapple offensive-leaning for the back of the pack, Chain shot offensive, Smoke defensive for the
  leader. The bands (leader ~55% defensive, last ~59% offensive) must still hold (unit check).
- **D4: your own smoke veils your Look back view.** A camera inside or looking through a volume gets the veil, whoever
  dropped it: holding Look back over your own trail hides the chasers. Your forward view is clear unless you drive into
  smoke. Bots follow the same rule (a bot's rear-cone perception through its own smoke reads late too).

## 5. Online

- New item ids, new snapshot lists `tethers` (ends, rest length, state) and `smoke` (volumes): **protocol v10**.
- Events: `tetherHit`, `tetherBreak`, `chainWrap`, `smoke`.
- Prediction: tethers on the own car are part of the predicted step (forces, deterministic); a tether to a near car
  (`net/nearCars.ts`) counts as contact risk, so the joint replay runs while it is live. Instant feedback for the press
  (`net/predictedFire.ts`): bolt / chain visual flies at once, the server's projectile takes it over.
- netsim: `tetherNet` (hit, break by drift, tug of war with ping), `smokeNet` (lock break agrees on both sides).

## 6. AI (`ai/Combat.ts`, `docs/AI.md`)

- Grapple: harpoon a car 20-60 m ahead on a straight; anchor at marked hairpins / squared city corners (a pre-computed
  list per track from the racing line and obstacles, primed at load in `ai/prime.ts`); break a harpoon on itself by
  drifting at a skill-dependent delay.
- Chain shot: prefer pairs; hold fire at dummies and wrecks.
- Smoke: drop when a lock is on it or a car is within 25 m behind; avoid driving into fresh smoke at full speed (soft
  hazard like ice holes).

## 7. Checks

- `unit:` tether maths (spring, break rules, swing radius), concealment queries (lock skip, volume over time), roll
  bands with the new items.
- `weapons:` scenarios: harpoon hits and tows, drift breaks it, anchor swing makes a corner faster than braking, chain
  wraps one car, chain catches a pair, smoke breaks a Seeker lock.
- `ai:` bots use and counter all three; `balance:` per class (Wasp and Lance are light: pulled harder, Bulwark heavy:
  hard to tow); `perf:` with every tether and smoke volume live; the lifecycle leak check (pooled cables and volumes).
- Browser: WebGPU varyings for the cable and smoke materials; draw calls within the map budgets.
- Tutorial: see WP6 (`unit: tutorial ...` script check and the `tutorial:` scenarios run every new step).

## 8. Work packages

1. WP0 Front fire button (D1): input, bindings, touch, HUD prompt, Controls screen, bots, scenarios; no item uses it
   yet except a debug check. Sim + unit checks.
2. WP1 tether system (forces, breaks, render, audio) + Grapple harpoon mode. Sim + unit checks.
3. WP2 Grapple anchor mode (anchor search, swing, bot corner list).
4. WP3 Chain shot (projectile, wrap, pair tether).
5. WP4 concealment system + Smoke (locks, bots, screen effect, minimap).
6. WP5 online (protocol v10, prediction, netsim).
7. WP6 tutorial (below).
8. WP7 roll weights, balance, HUD icons, docs (`WEAPONS.md`, `AI.md`, `PLAN-v16-tutorial.md`, CLAUDE.md). Minor version
   bump.

### WP6: tutorial (`src/tutorial/`, `maps/trainingGrounds.ts`, `docs/PLAN-v16-tutorial.md`)

The tutorial teaches every item on parked dummies and the Rookie, so the three new items and the new button each get
steps in the same style (freeze card, gate on the control, objective with retries, pass anyway).

**Steps** (30 -> ~36; ids are stable keys for `tutorialText`):

| Chapter | Step id | Kind / gate | Give | Objective |
|---|---|---|---|---|
| 3 roof | `chainShot` | freeze, `press("primary")` | chainshot | hit a dummy (`hitDummy`, item chainshot) |
| 3 roof | `chainPair` | freeze, `press("primary")` | chainshot | catch the two dummies parked side by side (new `chainPair`) |
| **new: front** | `frontFire` | freeze, CONFIRM, spot the front slot / FRONT touch button | grapple | none: introduces the button (F / LB / FRONT) and the mode glyph |
| front | `harpoon` | freeze, `press("front")` | grapple | harpoon a parked dummy ahead and get towed to it (new `harpoonTow`) |
| front | `breakFree` | freeze, CONFIRM | none | the Rookie harpoons you (`rookieFire: "grapple"`), drift to cut it (new `tetherBroken`, by drift) |
| front | `anchor` | freeze, `press("front")` | grapple | swing round the marked post through a hairpin without braking (new `anchorSwing`, retry from the entry) |
| 4 rear | `smoke` | freeze, `press("secondary")` | smoke | the Rookie locks a Seeker on you (`rookieFire: "missile"`), break the lock with smoke (new `lockBroken`) |
| 4 rear | `smokeLookBack` | hint | none | a hint: your own smoke veils your Look back view too (D4) |

The Ram plate step moves from chapter 4 to the new front chapter, so all front items are taught together (it stays
passive: the card says the plate needs no button).

**Work:**
- `tutorial/script.ts`: the steps above, a chapter for the front mount (chapter numbers after it shift), `press("front")`
  in the gate kinds.
- `tutorial/objectives.ts`: new objective types `chainPair`, `harpoonTow`, `tetherBroken` (with a `by: "drift"` cause),
  `anchorSwing`, `lockBroken`; pure, with unit checks.
- `tutorial/rookieDriver.ts`: the Rookie can fire a grapple at the player and lock a Seeker from behind (holds until the
  player's objective window opens, so the step is fair).
- `maps/trainingGrounds.ts`: new zones (`TUTORIAL_ZONE_IDS` order, ascending), two dummies parked side by side, a hairpin
  with one solid marked post as the anchor (a painted pole that glows during the step), a straight for the harpoon, a
  stretch for the smoke step; the map grows, so its repair kit / item rows / dummies move with it (`EXPECTED_PLACEMENT`
  if scenery shifts).
- `tutorial/tutorialText.ts`: card words per device (keyboard F, pad LB, PlayStation L1, touch FRONT), the mode glyph
  explained; `ui/hud/promptGlyph.ts` gets the front action.
- Overlay spotlight: the FRONT touch button (`TouchControls.spotlight`) and the HUD front slot (`Hud.screenRect`).
- Returning players: `UserSettings.tutorialDone` stays true for them; the main menu shows a one-time "New items: try them"
  card that starts the tutorial at the front chapter (a `startChapter` on the tutorial `RaceSetup`, saved as
  `UserSettings.tutorialSeen` version so the card shows once per tutorial update).
- Checks: `unit: tutorial` script check (every step reachable, zones ascending, gates valid, the new objective maths),
  `tutorial:` scenarios: a scripted run passes every new step and a "do nothing" run passes each one anyway after the
  retries; the `startChapter` entry point.

## Later (same systems, not in this plan)

- **Tow cable** (rear tether): a dragged hook that snags a chaser and tows it behind you.
- **Decoy** (concealment): a hologram copy that drives your last line and pulls homing locks.
- **Winch** (front tether): a short, hard reel-in with a free ram.
- **Anchor line** (rear tether): a cable left across the road at bumper height.
