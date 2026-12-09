# Plan v15: nametags and damage numbers

Status: done (v0.14.0). As built: Seeker hits carry item id `"missile"` and the Ram plate `"ramplate"` (the real `ItemId`s), the
server sends `sping` once a second (`server/pingTracker.ts`), and the Tab board is `ui/hud/Scoreboard.ts` over the pure
`ui/hud/scoreboardModel.ts`.

## Goal

1. **Nametags:** the driver's name floats above every other car near the player, so you know who you are fighting.
2. **Damage numbers (MMO style):** when a weapon **you own** hurts another car, the hit points it cost pop up above
   that car, float up and fade. "You own" covers everything you fired or dropped: Seeker, Darts, Tail-gunner, Hornet,
   Gatling, Ram plate, Spikes and **Mines** (credited to whoever dropped them, even after you have driven off).
3. **Damage taken:** the HP **your own car** loses pops up above it too, in red, from any cause: other cars' weapons,
   crashes, spikes, deep water, your own mine.

Both features only change what you see. Nothing feeds back into the physics, so the sim stays deterministic. The only
sim change is that each health loss is recorded, with who caused it.

**No hit points are given away:** nametags never show HP, a health bar or damage state. The only health information
about another car is what your own hits did to it (and the `WRECKED` on the hit that finished it, which you can see
anyway). Other people's hits on other cars show nothing.

## What the player sees

### Nametags
- Above every other car within `range` (default 70 m) and on screen: `P3  Mara Okonkwo` (race position, then name).
  A thin underline in the car's paint colour ties the tag to the car.
- At most `maxTags` (default 6) at a time, nearest first. Your own car never gets one (in Look back too).
- More transparent the further away, so the road and obstacles show through far tags: `nearAlpha` 0.95 at 8 m or closer,
  falling linearly to `farAlpha` 0.3 at 55 m, then fading out completely by `range` (70 m). Shrinks with distance down to a minimum size
  (`minScale`), so close cars don't get huge tags.
- Hidden behind terrain, buildings and tunnel walls: a throttled line-of-sight ray, then a 0.15 s fade.
- Name and position only: no HP bar, class icon or damage state (decided). A wrecked car's tag dims to 40%, which says
  nothing you can't already see (the burning wreck). A finished car's tag shows a flag instead of the position.
- Bots get nametags too (decided). Online: lobby names; bot seats use their bot names. Offline: the `drivers.ts` names.

### Damage numbers
- They spawn above the struck car (just above where the nametag sits), drift up about 1.2 m in world space over 0.9 s,
  pop in (scale 1.4 → 1.0 over 0.12 s) and fade over the last 0.3 s. A little sideways jitter keeps several hits
  from stacking on one spot.
- **Value:** the HP the target actually lost (after shields and armour), rounded.
- **Tiers (colour and size):**
  - Gatling rounds / small hits (< 10): small, pale yellow.
  - Normal hits: white.
  - Big hits (≥ 30: Seeker, mine, a full Darts volley): larger, orange.
  - **The hit that wrecked the car:** red `-42  WRECKED`.
  - **Absorbed by a shield** (Ram plate / Rear guard): the part the shield took shows as a small blue `⛨25` beside the
    number. If the shield took everything: blue `BLOCKED`.
- **Gatling merges** hits on the same target within 0.3 s into one rolling number that counts up and pops again on
  each new hit (`-6 … -18 … -34`). Without that, 20 rounds a second would mean 20 labels a second.
- Hits on cars behind you or off screen (Tail-gunner, mines you dropped) clamp to the nearest screen edge with a small
  chevron pointing at the car, so a mine going off half a lap later still pays off visibly.
- Over other cars: only **your** hits. No numbers for their crashes or for hits other people land on them.
- No credit for Barrier crashes or drownings (decided): a car that crashes into your Barrier, or sinks through an ice
  hole your missile opened, shows no number for you.

### Damage taken (your own car)
- Every health loss of the car you drive shows above it as a red `-12`. The attacker doesn't matter: other cars'
  weapons, crashes, spikes, deep water, your own mine after its owner grace.
- Same motion as the dealt numbers, but anchored above your car, slightly left of centre, so dealt and taken numbers
  never overlap when you ram someone.
- Tiers: small (< 10, dim red), normal (red), big (≥ 30, bright red, larger). A shield's share shows as the blue
  `⛨25` sub-label or `BLOCKED`, just as on dealt hits. The hit that wrecks you shows no number (the wreck screen
  already says it).
- **Merging,** so frequent small losses don't spam labels: crash damage merges within the crash window
  (`TUNING.damage.crash.windowS`, 0.4 s), deep water ticks merge into one rolling number for as long as you are in
  the water, and Gatling rounds merge as on dealt hits. Losses under 0.5 HP are dropped, but they still add to a
  merged number.
- In Look back your car is behind the camera, so the taken numbers pin to a fixed spot at the bottom centre of the
  screen instead.

## Design

### 1. Hit attribution (sim, the only gameplay-side change)

`vehicle/Damage.ts`
- `HitSpec.source?: number`: the index of the car credited with the hit (`-1` / undefined = the world: crashes, debug).
- `CarHealth.applyHit` returns `{ lost, absorbed }` instead of the HP that got past the shields: `lost` = the health
  actually removed (armour and the clamp at 0 applied), `absorbed` = what the shields took. The current return value
  has callers: update them.
- `CarHealth.damage(hp)` returns the health it removed (so `puncture` can report it too).
- Every health loss is recorded in **one** place, `CarHealth`, so none can be missed (hits, crashes through `impact`,
  punctures through `damage`, deep water at `Damage.ts` ~533). `CarHealth` keeps `damageEvents: DamageEvent[]` +
  `drainDamageEvents(out)`, following the `shieldEvents` pattern: `{ source, lost, absorbed, kind: HitKind | "spikes"
  | "water", wrecked: boolean }`. Pushed whenever `lost + absorbed > 0`, whatever the source (`-1` = the world).
  Deep water pushes one event per tick (tiny values; the presentation merges them). Preallocate and reuse the entries:
  no allocation per Gatling round.

`vehicle/Car.ts`
- `drainDamageEvents` passes through to `CarHealth`.
- `onHit(impulse, point, hit?, spin, source?)` passes `source` on to `applyHit`.
- `puncture(wheel, part, hp, source?)` records a `"spikes"` event.
- Ram plate (`Car.ts` ~750, `other.applyHit(... kind: "crash" ...)`): pass `source: this index`. That is the one
  "crash" that counts, because it comes from your Ram plate.

Where each weapon gets its source:

| Weapon | Path | Source |
|---|---|---|
| Seeker, Tail-gunner, Hornet | `HomingMissile` → `detonate(ctx, owner, …)` | `owner` |
| Darts | `DartRocket` → `detonate` | `owner` |
| Mine | `deploy.ts` `mineBlast` → `detonate(ctx, struck, …)` (struck is passed as "owner" so it isn't splashed) | **`BlastSpec.source = dropper`** (new field; `detonate` defaults it to `cars.indexOf(owner)`, so the mine needs it set explicitly) |
| Gatling | `gatling.ts` `bestCar.onHit(...)` | the firing car |
| Ram plate | `Car.ram` → `other.applyHit` | the rammer |
| Spikes | `GroundHazards` puncture event → `RaceSession.stepHazards` → `car.puncture` | the hazard's `owner` (add `owner` to the puncture `HazardEvent`) |
| Oil, Flares, Boost, Rear guard | no damage | none |
| Barrier | crash damage through `CarHealth.impact` | `-1`: a crash, never credited (decided). Still shows as damage taken for the car that hit it |
| Crash, deep water | `CarHealth.impact` / water tick | `-1` (shows as damage taken only) |

Detonate's splash only shoves cars (no damage today), so it creates no events. If splash damage comes later, it
passes the same `source`.

`race/RaceSession.ts`
- `drainDamage()` runs next to `drainShields()` in the post-step drain. For each event it (a) pushes a net event
  (online, see 3) and (b) hands it to the presentation when the session is not headless and the event is
  **dealt** (`source === local && target !== local`) or **taken** (`target === local`). An event with
  `source === target === local` (your own mine) counts as taken.
- The local player: the car the local input drives (`racers[localIndex]`), **not** the view car. That matters when
  spectating after the finish, and in the sandbox with an autopilot-driven view.

### 2. Presentation (browser only, `ui/hud/`)

Both pieces live in the existing fullscreen HUD `AdvancedDynamicTexture` (`Hud.ts`), built when the HUD is built
(before `raceReady`, so no compiles or new textures mid-race: v9 rule) and positioned by hand every frame. That is
cheaper than `linkWithMesh`, which also can't do the fade, occlusion or edge clamp.

**Pure logic (unit-tested, no Babylon GUI):**
- `ui/hud/nametagMath.ts`
  - `selectTags(cars, viewIndex, camPos, maxTags, range) -> indices`: nearest first, skips the view car.
  - `tagAlpha(dist, range, fade, occludedFade, wrecked)` and `tagScale(dist, near, far, minScale)`.
  - `projectAnchor(worldPos, viewProj, viewport) -> { x, y, behind }`.
- `ui/hud/damageNumberModel.ts`
  - `DamageNumberPool` (fixed capacity, default 16, recycles the oldest): `spawn(ev, nowS)`,
    `step(dt) -> live entries` with age, rise, scale, alpha.
  - `merge` rule: the same target, the same side (dealt / taken) and a mergeable kind within that kind's window adds to
    the live entry and restarts its pop. Mergeable kinds and windows: bullet and rocket `mergeWindowS`, crash
    `TUNING.damage.crash.windowS`, water for as long as the ticks keep coming (a gap > 0.2 s ends it).
  - `tierOf(side, lost, absorbed, wrecked, kind) -> "small" | "normal" | "big" | "wreck" | "blocked"` (`side` picks
    the white/orange or red palette; `wreck` only on the dealt side).
  - `edgeClamp(x, y, behind, viewport, margin) -> { x, y, angle | null }`.

**Views:**
- `ui/hud/Nametags.ts`: a pool of `maxTags` (Rectangle + TextBlock + underline). Per frame: select cars, project
  each car's **interpolated render position** + `up * (spec.height + nametagLift)` with the active camera (so Look
  back works), set position, alpha and scale. Text only changes when the name or position changes (cache it, so GUI
  text isn't re-measured every frame).
- Occlusion: a Havok ray with `GROUND_QUERY` plus the city obstacles, from the camera to the tag anchor. One tag per
  frame, round-robin, so 6 tags get rechecked every 6 frames. The result drives a 0.15 s fade.
- `ui/hud/DamageNumbers.ts`: a pool of TextBlocks (plus a shield sub-label and an edge chevron). It is fed by
  `RaceSession` (`hud.damageNumber(ev, targetCar)`) and anchors each entry to its target car's live position every
  frame, so the number rides along with a fast car instead of being left behind. Taken numbers use the same pool
  (`side: "taken"`), anchored to your car with `takenOffsetPx`. When your car projects behind the camera (Look back),
  they use the fixed bottom-centre spot.
- `Hud.setLayout`: the touch layout uses smaller fonts (`TUNING.hud.nametags.touchScale`) and keeps tags clear of
  the touch overlay's safe areas. Hidden on the pause and results screens like the rest of the HUD.

**Numbers:** a new `TUNING.hud.nametags` (`range` 70, `fade` 15, `maxTags` 6, `minScale` 0.6, `lift` 0.6,
`occlusionFadeS` 0.15, `touchScale` 0.85) and `TUNING.hud.damageNumbers` (`lifeS` 0.9, `riseM` 1.2, `popScale` 1.4,
`popS` 0.12, `fadeS` 0.3, `mergeWindowS` 0.3, `bigAt` 30, `smallBelow` 10, `minShowHp` 0.5, `pool` 20,
`maxDistM` 200, `takenOffsetPx` -40).

### 3. Online (protocol v8)

- New event: `{ type: "dmg"; tick; car; src; hp; ab; k; w? }` (`hp` lost and `ab` absorbed, both rounded to 0.1;
  `k` = kind code; `w: 1` = this hit wrecked the car).
- **Only the attacker and the victim get it:** `ServerRace` builds the snapshot per slot already, so it keeps only the
  `dmg` events with `src === s.index || car === s.index` (other events unchanged). No bytes are spent on bot seats or
  on uninvolved players, and nobody learns about hits they weren't part of.
- Coalescing on the server: within one snapshot, `dmg` events with the same (`src`, `car`, kind) sum into one entry
  for the mergeable kinds (bullet, crash, water). That keeps bandwidth flat during Gatling fire, a long scrape or deep
  water.
- The client (`RaceSession` replica path) feeds received `dmg` events into the same `hud.damageNumber`.
- `PROTOCOL_VERSION = 8` (the version check already rejects mismatched clients cleanly); `validate.ts` needs nothing
  new (it validates client→server messages only).
- Nametags need no protocol change: names come from the lobby / `racers` list. Check that replica `Car.name` is the
  lobby name, not a placeholder.

### 4. Settings

- `UserSettings.nametags: boolean` (default on) and `UserSettings.damageNumbers`, sanitised in
  `Settings.ts`, under Settings > Graphics > HUD next to Show FPS / Minimap (or a new HUD group). Both apply live
  (`Hud` reads them like `minimapSetting()`). `damageNumbers` is `"all" | "dealt" | "off"` (default `"all"`), so a
  player who finds the red numbers on their own car noisy can keep only the dealt ones.
- `?off=nametags,damageNumbers` for bisecting (add them to the `?off` list).

### 5. Damage stats per racer (scoreboard)

**What the player sees.** The results screen standings get two new columns: **DMG** (total damage dealt) and **KO**
(cars you wrecked). The top damage dealer gets a "Most damage" badge. Below the table, your own line adds damage taken
and your most damaging weapon ("Seeker 212"). The Tab scoreboard during the race (section 6) shows the same data
live.

**Hit points stay hidden during the race.** The live data shows only dealt and KO. Damage *taken* is never
replicated during a race, because a running total of what a car has absorbed hints at its current HP. It appears only
on the results screen, once the race is over.

**One source of truth: the damage events from WP1.** No second counting path. `RaceSession.drainDamage()` already sees
every health loss with its source. It feeds each event into a ledger before handing it to the net and the HUD. The
"completeness" check in WP1 (summed `lost` = actual health loss) therefore also proves the stats are right.

`race/DamageLedger.ts` (pure, DOM-free, deterministic, unit-tested):
```ts
interface RacerDamageStats {
  dealt: number;        // HP other racers lost to your weapons (after shields and armour)
  blocked: number;      // of your hits, what their shields absorbed
  hits: number;         // credited hit events (a merged Gatling burst counts each round)
  wrecks: number;       // KOs: your hit was the one that wrecked the car
  taken: number;        // HP you lost, from any cause (crashes, water, other cars, your own mine)
  selfDamage: number;   // part of `taken` caused by your own weapons
  wrecked: number;      // times you were wrecked, any cause (drowning included)
  byWeapon: Partial<Record<ItemId, number>>; // dealt per item
}
class DamageLedger {
  constructor(racerCount: number);
  record(target: number, ev: DamageEvent): void;
  noteWreck(target: number): void;     // every wreck, including non-damage ones (drowning, deep water)
  stats(racer: number): Readonly<RacerDamageStats>;
  reset(): void;                       // offline restart
}
```
Rules (all in `record`, all covered by unit checks):
- `dealt` / `hits` / `byWeapon` / `wrecks` are credited only when `source >= 0`, `source !== target`, and **both are
  racers**. Damage to the parked dummies (sim scenarios, sandbox) is ignored. Racers come first in `cars`, so racer
  index = car index. Verify this and assert it in the ledger constructor.
- `blocked` adds `absorbed` on credited hits. `taken` adds `lost` on every event aimed at the racer, and
  `selfDamage` adds it again when `source === target`.
- KO: the event with `wrecked: true` and a credited source. Drowning and Barrier crashes give no KO (decided),
  because they arrive as `-1` / no event.
- Repairs and respawns subtract nothing. Accumulate floats and round only for display.
- Counting stops at the racer's own finish. A finished racer is out of the fight, and bots still driving after the
  humans finish shouldn't inflate the board. The ledger checks `RaceManager.finishTime(racer) === null` for the
  attacker (dealt) and the target (taken).

**Per-weapon credit needs the item, not just the hit kind:** `HitKind` lumps Seeker + Tail-gunner ("missile") and
Darts + Hornet ("rocket"). WP1 adds `item?: ItemId` next to `source` on `HitSpec`, `BlastSpec`, `onHit`, `puncture`
and `DamageEvent`. Each weapon in the attribution table passes its own id (`"missile"` = Seeker, `"tailgunner"`, `"hornet"`,
`"darts"`, `"gatling"`, `"ramplate"`, `"spikes"`, `"mine"`). It's cheap and keeps "most damaging weapon" possible.

**Where it lives and how it reaches the scoreboard:**
- Offline and on the server: the authoritative `RaceSession` owns the ledger (`this.damage = new DamageLedger(n)`).
  Restart resets it. Replicas never fill one: they see only their own filtered `dmg` events, so they can't.
- `Standing` (`app/AppState.ts`) gets `stats?: StandingStats { dealt, wrecks, taken, hits }`, rounded integers. It
  is optional, so old stored results and records still parse. `RaceResult` gets `myStats?: RacerDamageStats` for
  your own detail line and `mostDamage?: number` (the standings index of the badge holder; ties go to the higher
  position).
- `RaceSession.buildResult` fills them from the ledger. Online, the server already sends each slot its own
  `resultFor(s.index)`, so the stats reach every client with **no new message**. `RaceResult` changes shape, and the
  v8 protocol bump (section 3) covers that.
- `__game.snapshot()` gains `damage: RacerDamageStats[]` (all racers, debug only) so scenarios and the sandbox can
  check it. The sandbox gets a `stat` check type (`racer`, `field`, `op`, `value`).
- The results screen (`ui/menu/MenuUi.ts` `resultsScreen`): DMG and KO columns, the badge, your detail line. On phone
  CSS the DMG column stays and KO folds into it as a superscript (`212²`), keeping the table to its current width.

**Live data for the Tab scoreboard (section 6):**
- Offline: read `session.damage` directly.
- Online: snapshot field `stats?: [dealt, wrecks][]` (rounded ints, one pair per racer), sent only with the full race
  states (`FULL_RACE_EVERY`, about once a second). It deliberately does **not** go into `RaceCarState`: its `serial`
  change detection would then resend race state on every hit. Cost: about 8 × 2 small ints per second.
- `NetClient` keeps the latest pair per racer and exposes it the same way as the offline ledger
  (`liveDamage(racer) -> { dealt, wrecks }`), so the board view doesn't care whether the race is online.

**Not stored in records.** `Records.ts` stays times-only. "Most damage in a race" records are a "Later" item.

### 6. Tab scoreboard with latency

**What the player sees.** Hold **Tab** (pad: **View / Back**, button 8; touch: a small list button next to pause,
tap to toggle) and a translucent board appears over the race, centred and above the HUD. It closes on release. The
race keeps running: it is not a pause.

| Pos | Driver | Lap | Best lap | DMG | KO | Ping |
|---|---|---|---|---|---|---|
| 1 | ▮ Mara Okonkwo | 2/3 | 1:02.418 | 212 | 1 | ▂▄▆█ 38 ms |
| 2 | ▮ **You** | 2/3 | 1:03.050 | 140 | 0 | ▂▄▆_ 74 ms |
| 3 | ▮ Dex Harlan | 1/3 | — | 0 | 0 | BOT |

- Rows sort by race position. Each row starts with a paint swatch (the car's colour, as on the nametag). Your row is
  highlighted, and so is the row of the car you're viewing if that is a different car (spectating).
- A finished racer shows a flag and their final time in place of the lap. A wrecked car's row is dimmed only while
  its wreck is visible on track anyway; no HP, no damage taken (decided: nothing that gives hit points away).
- **Ping column (online only; hidden offline and in the sandbox):** four bars plus milliseconds. Tiers
  (`TUNING.hud.scoreboard.pingTiers`): < 60 ms green 4 bars, < 120 yellow 3, < 200 orange 2, ≥ 200 red 1. Bots show
  `BOT`. A player who left shows a grey `LEFT` (their car's row stays, with its stats), and one with no fresh
  measurement for 5 s shows a grey `?`.
- Countdown and race: available. After the finish, the results screen replaces it.

**Latency measured by the server.** Today only clients measure RTT (their own `ping` → `pong`), so the server can't
report anyone else's. Clients reporting their own number would work, but it can be faked and arrives late. Instead:
- New server → client message `{ type: "sping"; t }` (server clock, ms), sent to each connected client every 1 s in
  the lobby and in the race. The client answers at once with `{ type: "spong"; t }`, before anything else in its
  queue.
- `GameServer` keeps a `RttFilter` (the existing `net/RttFilter.ts`: windowed minimum, robust to bursts) per client
  and accepts only a `spong` echoing an outstanding `t` (at most 4 in flight). Unknown or stale echoes are ignored,
  repeated bad ones count as a violation, as other malformed messages do. `validate.ts` learns `spong` (it validates
  client → server messages).
- The race: snapshot field `lat?: number[]` (one per racer: ms rounded to 1, `-1` bot, `-2` left, `-3` no fresh
  sample), sent with the full race states and `stats` (about once a second).
- The lobby: `LobbyPlayer.rttMs?` gets the same value, so the lobby list shows ping too. That costs only one more field
  in a message the server already sends.
- Your own row uses the server's number like everyone else's, so the column is consistent. (It also includes the
  server's send queue, which is what you actually experience.)
- `netsim`'s `BotClient` answers `sping` (otherwise netsim bots show `?`), and the `probe()` debug output fills its
  existing `rttMs` from the server filter (today `-1`).

**Architecture:**
- Standings during the race come from the same code as the results. Refactor `RaceSession.buildResult`'s standings
  part into `buildStandings(ref)`, which `buildResult` and `liveStandings()` both call. Replicas have the race states
  (`snapshot.race`), so it works online on the client. Verify that best laps and finish times are in the replicated
  `RaceCarState`; add them there if not (they change rarely, so `serial` resends stay rare).
- `ui/hud/scoreboardModel.ts` (pure, unit-tested): `buildScoreboardRows(standings, damage, latency, viewIndex,
  online) -> ScoreboardRow[]` with sort, formatting (`1:02.418`, `—`, `2/3`, flag), ping tier and label
  (`pingTier(ms) -> 0..4 | "bot" | "left" | "unknown"`). There is no HP field anywhere in the row type, so the "no HP"
  rule holds by construction.
- `ui/hud/Scoreboard.ts`: a **DOM** overlay (like `TouchControls`), not Babylon GUI. A table is far simpler in DOM,
  and DOM costs nothing when it's hidden. The rows are rebuilt at most 5 times a second while the board is open,
  diffed by key so nodes are reused, and not at all while it's closed. Styles go in the menu CSS, sharing the results
  table's classes. Phone CSS drops the Best lap column.
- **Input:** opening the board is a **UI action, not driving input.** It goes into `input/bindings.ts` as a separate
  `UiAction` table (`scoreboard: ["Tab"]`, pad `{ button: 8 }`), read by `App` like Escape / pause, and **never** put
  into `InputState`. It is never sent to the server and can't touch the sim. Tab's `keydown` gets `preventDefault()`
  during a race (otherwise the browser moves focus). The Controls screen lists it, and the HUD prompt glyphs come from
  the same table. Touch: `TouchControls` adds the list button (`TUNING.input.touch.scoreboardButton` placement) that
  toggles.
- `Hud` hides the nametags and damage numbers under the board (they would show through the translucent panel).

**Tests:**
- `unit:` scoreboardModel (sort, your row and view row, finished / wrecked / left / bot rows, ping tier edges at
  59/60/119/120/199/200, offline hides ping, formatting). Bindings: the `scoreboard` action exists, it isn't an
  `InputState` key, and no other action uses Tab or pad button 8.
- `unit:` the server ping bookkeeping as a pure helper (`server/pingTracker.ts`: outstanding `t`s, accept or reject,
  timeout to "no fresh sample").
- `netsim`: with the link simulation's `lag=100`, every human's `lat` reads about 200 ms (±25%) within 3 s. Bot seats
  read `-1`. A client that disconnects mid-race reads `-2` while its car stays on the board. `lat` and `stats`
  arrive at most once a second. A forged `spong` is ignored.
- Browser: hold Tab on desktop (focus doesn't move, release closes it), pad button 8, touch toggle, phone width,
  online with `npm run netbot` + `?lag=80`. Screenshots of an offline board and an online board with ping bars.

## Tests (`npm run sim` / `netsim`)

`unit:` (new `src/debug/unitChecksHudLabels.ts`)
- nametagMath: selection order and cap, view car skipped, fade edges, scale clamp, behind-camera flag.
- damageNumberModel: lifetime and expiry, pool recycling, gatling merge inside / outside the window, merge only on
  the same target, tiers (small / normal / big / wreck / blocked), edge clamp angles.
- `CarHealth.applyHit` `{ lost, absorbed }`: armour, shield partial and full block, clamp at 0 HP, wrecked car → 0.

`weapons:` (attribution, offline, against the dummies)
- Seeker hit: one event, `source` = shooter, `lost` = the measured health drop.
- Gatling burst: the events' `lost` adds up to the health drop.
- Mine dropped by A, triggered by B after A drove away: `source = A`. A triggers its own mine after the grace:
  `source = target = A` (shown as taken, never as dealt).
- Spikes: `source` = the dropper, `kind "spikes"`.
- Ram plate into a car: `source` = rammer on the victim, and the rammer's kept share is a `-1` crash on the rammer.
  A plain crash, or one into a Barrier: `source -1`.
- Deep water: `kind "water"` events whose `lost` adds up to the health drop.
- Completeness: over an 8-bot combat race, every car's summed `lost` equals its total health loss (repairs and
  respawns excluded), so no damage path is missed.
- A Rear guard absorbs a Darts hit: `absorbed > 0`, `lost` reduced. The killing blow: `wrecked: true`.
- Determinism: an existing pack race gives the same result with the events on (they never feed back).

`unit:` DamageLedger
- Credit only racer → other racer. Self damage goes to `taken` + `selfDamage`, never `dealt`. A `-1` source goes to
  `taken` only. Damage to dummies is ignored. `blocked` comes from `absorbed`. KO only on a credited `wrecked` event.
  `byWeapon` sums equal `dealt`. Nothing counts after the racer's finish. `reset()` clears everything.
- `Standing.stats` optional: a stored result without it still loads (Records / results parsing).

`weapons:` / `ai:` stats
- Seeker kill on a racer: shooter `dealt` = victim's credited `taken`, shooter `wrecks` = 1, `byWeapon.seeker` = `dealt`.
- 8-bot combat race (the existing pack scenario): the sum of everyone's `dealt` equals the sum of `taken` minus
  self damage minus world (`-1`) damage. Every `Standing.stats` matches the ledger. Deterministic across two runs of
  the same seed.
- Offline restart: the ledger resets to zero.

`netsim` stats
- The `result` each client receives carries the same `stats` as the server's ledger. Live `stats` arrive about once a
  second, carry no `taken`, and match the server's ledger at that tick.

`netsim`
- An attack between two players: both get the `dmg` event and a third player doesn't. A player's crash reaches only
  that player. A Gatling burst arrives coalesced (≤ 1 `dmg` per target per snapshot). A protocol v7 client is
  rejected with `version`.

`perf:` / `budget`
- No new materials, meshes or textures after `raceReady` (`__game.perfCounters()`). The HUD frame cost with 7 bots +
  6 tags + a Gatling burst stays under +0.2 ms CPU (`perfSweep`).

Browser check (CLAUDE.md rule): WebGPU and WebGL, a day map and Skyline Loop (night), the Frostline tunnel (occlusion
fade), Look back, touch layout on `?touch=1`, online with `npm run netbot`. Screenshots of a Seeker hit, a Gatling
rolling number, `BLOCKED`, `WRECKED`, an edge-clamped mine hit, a taken crash number and a taken number in Look back.

## Work packages

1. **WP1 Attribution:** `HitSpec.source` + `item`, the `applyHit` return value, `Car.damageEvents`, the source plumbing for
   every weapon in the table, `RaceSession.drainDamage`, the `weapons:` + `unit:` attribution checks.
2. **WP2 Damage numbers offline:** `damageNumberModel` + unit checks, the `DamageNumbers` view, tuning, wired to
   the drain. Browser verify.
3. **WP3 Nametags:** `nametagMath` + unit checks, the `Nametags` view with occlusion, touch layout. Browser verify.
4. **WP4 Online:** protocol v8 `dmg`, per-slot filter, gatling coalescing, replica wiring, netsim checks.
5. **WP5 Damage stats:** `DamageLedger` + unit checks, `HitSpec.item` plumbing (if not already done in WP1),
   `Standing.stats` / `RaceResult.myStats` / `mostDamage`, `buildResult`, the results-screen columns, badge and
   detail line, `__game.snapshot().damage` + the sandbox `stat` check, the live `stats` snapshot field, and the
   `weapons:` / `netsim` stats checks.
6. **WP6 Tab scoreboard + latency:** server pings (`sping`/`spong`, `pingTracker`, per-client `RttFilter`), the `lat`
   snapshot field and `LobbyPlayer.rttMs`, `buildStandings` refactor + `liveStandings`, `scoreboardModel` + unit
   checks, the DOM `Scoreboard` overlay, the `UiAction` binding (Tab / pad 8 / touch button), netsim latency checks.
   Needs WP5's live `stats` (for DMG / KO); the board can land first with those columns empty.
7. **WP7 Settings + docs + version:** the two settings, `?off` keys, `CLAUDE.md` status entry, `docs/WEAPONS.md` (who is
   credited for what, and the stats rules), `docs/PLAN.md` protocol notes (v8: `dmg`, `stats`, `lat`, `sping`/`spong`),
   `npm version minor --no-git-tag-version` -> 0.14.0.

WP1 comes first (include `item` alongside `source` there, so WP5 doesn't reopen every weapon). After it, WP2, WP3,
WP4, WP5 and WP6 touch mostly separate files and can run in parallel. The shared spots: small hooks in `Hud.ts` /
`RaceSession.ts`, and WP4, WP5 and WP6 all touch `protocol.ts` / `ServerRace.ts`, so land those three one after
another (WP4, then WP5, then WP6). WP7 comes last.

## Decisions

1. **Nametag contents:** position + name only. No HP bar or anything else that gives hit points away.
2. **Who gets a nametag:** every other car within 70 m, at most 6, bots included.
3. **Damage taken:** yes, red numbers above your own car, from every cause.
4. **Barrier credit:** no. Crashes into a Barrier are plain crashes.
5. **Drowning credit:** no.
6. **Tab scoreboard:** in scope, with a server-measured ping per player (bars + ms), bots marked `BOT`.

## Later (out of scope)

- A live gap column on the Tab board ("+1.2 s" at the last common checkpoint; needs per-gate pass times replicated).
- A kill feed (the KO events are already in the ledger).
- "Most damage" personal records in `Records.ts`.
- A hit-confirm sound (`hitConfirm` cue) to go with the numbers.
