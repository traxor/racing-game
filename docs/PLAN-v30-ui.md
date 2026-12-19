# PLAN v30: UI / UX redesign: new name, stencil type, one race-setup screen, lobby chat

Status: done (v0.33.0). Decisions final after round 4 + follow-up. Explorations: `docs/ui-redesign/explore.html` (open on the dev server at `/docs/ui-redesign/explore.html`;
rounds 1-4: names, type, single player, lobby, chat). Version bump: **minor** (player-visible everywhere).

Player request:

1. A new name: "Velocity Strike" sounds AI-made. Chosen: **Lane War: Hostile Overtake** (a nod to the 2000s Road Wars that inspired the game, without its name; it replaced the earlier pick Tyre Fire). A common main word with a subtitle: the pair is the distinctive name.
2. A less sterile font. Chosen: **Stencil** (Saira Stencil One for display, Saira Condensed for the UI).
3. Single player and the online lobby are cluttered on desktop: the bot settings sit below the fold. Everything important must
   be visible on entry, with an overview of the tracks *while* choosing the car.
4. The track list may grow; scrolling it must never hide the race settings.
5. A working lobby chat (under the track list) and track voting for guests.
6. Every screen and the HUD get the same new style, and every layout holds up at any window size, resolution and aspect ratio,
   including the edge cases.

---

## Decisions (from the exploration rounds)

| Topic | Decision | Explored, not taken |
|---|---|---|
| Name | **Lane War: Hostile Overtake** (wordmark LANE / WAR, subtitle in the tagline slot; first pick Tyre Fire) | Leadfoot, Shunt, Rubberneck, Full Lock, Hard Shoulder, Scrapline, ... |
| Type | **Stencil**: Saira Stencil One (display) + Saira Condensed (UI), both SIL OFL 1.1 | Broadcast (Barlow), Industrial, Livery, Poster |
| Race setup | **F1**: three columns, *tracks* (left, scrolling rail) · *car* (centre turntable) · *race settings above the field* (right) | filmstrip, cover carousel, list + preview, track strip, grid, board, race bar, pinned settings |
| Single player vs online | **One shared view** (`raceSetupView`): single player is an offline lobby; the separate Garage step goes away | separate screens |
| Chat placement | **Under the track rail** (left column, below the scrolling track list); falls back to a **drawer** only when the column is too short for both (rule below) | floating over the stage |
| Garage | **Kept** on the main menu: it sets your **default car** (class + paint, saved in settings). The setup screen starts on it; a change there is for that session only | removing the Garage |
| Voting + chat | **Both in this plan**, with their protocol and server side | UI only, network later |

### Name check: Tyre Fire

A quick search finds **Tire Fire Rally** (indie chaos racer, Steam, April 2025) and **Fire Tyre** (car combat, itch.io). Same genre,
similar words: real risk of confusion in store search, though "Tyre" (British) and the missing "Rally" separate us. Before the rename
ships: a proper check (Steam, itch, app stores, EUIPO / USPTO class 9 and 41, domains, social handles). This is not legal advice;
the rename is one constant plus a few static files (WP2), so switching later stays cheap.

---

## Current state

| Area | Where | Now |
|---|---|---|
| Name | `MenuUi.ts` `GAME_TITLE` ("VELOCITY STRIKE", `document.title` derived), `index.html` (`<title>`, `apple-mobile-web-app-title`, loading wordmark, rotate overlay text), `public/manifest.webmanifest`, `README.md`, `CLAUDE.md` | |
| Menu font | `menu.css` `.menu-root`: `system-ui` stack, 900 italic + skew for titles | Looks different per OS |
| HUD font | `ui/hud/hudFont.ts` `HUD_FONT` = `"Rajdhani", ...` (Babylon GUI, `ButtonPrompt`, `Nametags`, `DamageNumbers`) | Rajdhani is never loaded: falls back to Segoe / Helvetica |
| Other DOM text | `tutorialOverlayCss.ts`, `Scoreboard.ts`, `IdleWarningOverlay.ts`, `input/TouchControls.ts`, `index.html` loading + rotate overlay, `ui/sandbox/sandbox.css` | Each its own stack |
| Single player | `MenuUi.singlePlayerScreen` (2x3 `mapCard` grid, laps / bots / difficulty below it) -> `garageScreen` -> race | Settings below the fold at 1440x900 |
| Lobby | `MenuUi.lobbyScreen`: left panel = bot controls + players + the full track grid + laps (scrolls), centre turntable (`garageStage`), right `garagePicker` + `garageStats` | Left panel scrolls; the grid repeats single player |
| Sizing | Root font `clamp(13px, 1.45vmin + 4.5px, 36px)`, everything in `em`; touch CSS under `html[data-touch="1"]` | No layout tiers; panels just scroll |

---

## Design system (WP1)

### Type

| Role | Face | Use |
|---|---|---|
| Display | Saira Stencil One 400 | Wordmark, screen titles, track and car names in the setup, big HUD position ("1ST"), countdown, results headline. Never below ~1.4em, never for text players typed |
| UI | Saira Condensed 500 / 600 / 700 / 800 | Everything else: buttons, labels, lists, settings, chat, HUD timers (tabular figures) |
| Fallback | `system-ui` stack | Player names and chat in scripts Saira lacks (CJK, Arabic, ...): the browser falls back per glyph, fine |

- **Self-hosted** woff2 in `public/assets/fonts/` (OFL text alongside, a Credits line), Latin + Latin Extended subsets only (~25-40 KB
  each). `@font-face` with `font-display: swap`, `<link rel="preload">` for the two weights the first screen uses, and metric-matched
  fallbacks (`size-adjust`, `ascent-override`) so the swap does not shift layout. No Google Fonts request at runtime (privacy, offline PWA).
- **Babylon GUI draws text into a canvas**: it does not re-render when a web font arrives. The HUD build waits for
  `document.fonts.load(...)` of its faces (with a short timeout, then the fallback) before `raceReady`; this joins the warm-up, nothing
  after `raceReady` (v9 rule). `HUD_FONT` / a new `HUD_DISPLAY_FONT` stay the single source. Sim and server load no fonts.
- One CSS file of tokens, `src/ui/theme.css` (imported by menu, HUD DOM parts, touch, tutorial, scoreboard): colours (today's navy /
  ember / cyan kept), type scale, spacing, radii, panel glass, focus ring, motion durations. Each existing stylesheet switches to tokens.

### Components

Panel, section label, button (primary / secondary / ghost), segmented, stepper, badge (difficulty, host, bot, you), key / pad glyph
(already `promptGlyph.ts`), track outline (the existing `preview.ts` SVG), stat bar, list row, toast, drawer. Built once in
`ui/menu/widgets.ts` (it holds the stepper / segmented today), used by every screen.

---

## Screens

### Race setup: one view for single player and online (WP3, WP4)

```
┌ ‹ Back   SINGLE PLAYER / ONLINE LOBBY ───────────────────────────────────────────────┐
│ TRACKS · 6        LB RB │                                    │ RACE                      │
│ ▌[outline] PINEWOOD     │        3D car turntable            │ Laps        1 2 [3] 4 5   │
│ ▌ medium · 3.1 km · best│        (drag / right stick)        │ Bots        − 5 +         │
│ ▌ blurb ...             │                                    │ Difficulty  E [M] H X     │
│  [o] Sunset Canyon  easy│                                    ├───────────────────────────┤
│  [o] Canal Quarter   med│         ‹  STRIKER  ›              │ FIELD · 6 of 8  / PLAYERS │
│  ... (scrolls alone)    │         ● ● ● ● ● ● ●              │ You / Hilda (host) ...    │
│─────────────────────────│         speed ▬▬▬▬ handling ▬▬▬    │ Bot · Kestrel  medium     │
│ CHAT (online only)      │                                    │ + Add bot · 2 open        │
│ › Juno joined           │                                    │                           │
│ Marek  pinewood again?  │                                    │                           │
│ [GG][Ready!][One more?] │                                    │                           │
│ [Say something…      ↵] │                                    │                           │
├─────────────────────────┴────────────────────────────────────┴───────────────────────────┤
│ [Back/Leave]                                                    [ START RACE / READY ]    │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

- `ui/menu/raceSetupView.ts` builds it from a pure model (`raceSetupModel.ts`: mode offline / host / guest / spectator-joining,
  selected map, settings, field rows, what is editable, the Start button's state and label). `singlePlayerScreen`, `garageScreen` and the
  lobby showroom part of `lobbyScreen` go; the racing-phase lobby (no car change, "Spectate race") becomes a mode of the same model.
- **Track rail**: one row per map (outline, name, difficulty, length); the selected row opens (blurb, best time, map credit). The rail
  scrolls by itself; the selection is scrolled into view on change. The race settings live in the right column, so they never scroll away.
- **Field**: compact rows; empty slots show "+ Add bot" (host / offline) or "Open". Bots get their difficulty badge; humans their
  ping. The bot stepper adds or removes rows right below it.
- **Car column**: class arrows (pad LB / RB already page tracks, so the car uses the right column focus or bumpers while focused there),
  paint swatches, the stat bars. It opens on the **default car** (below); a change here holds for the session (the next race, "Race
  again", the next lobby race) but does not overwrite the default. Online it keeps today's pending-pick logic.
- **Guest**: settings read-only (lock glyph, "chosen by the host"); the track rail stays clickable for **voting** (below). Start becomes
  "Waiting for the host" in the footer (a ready state is not part of this plan).

### Garage: the default car (WP3)

The main menu keeps **Garage**: today's turntable screen (`garageView` pieces), reached from the menu only, with **Save as default**
(class + paint into `UserSettings`, as today's saved pick). Every setup screen and an online `hello` start from it. The setup screen's
car column shows a small "Default" tag when its car equals the default, and "Set as default" when it does not, so a player who likes a
pick can keep it without going back to the Garage. `?car=<class>` keeps overriding it for one boot.

### Track voting (WP5)

- Online only. Every human (host included) can vote for one track by clicking its row in the rail; clicking it again removes the vote.
  The host's click still *selects* the track (as today) and does not vote; a guest's click only votes. Bots do not vote.
- Each rail row shows the voters as small dots in their player colours (max 8; a tooltip / long press lists the names), and the row with
  the most votes gets a "Most votes" tag. The host gets one action, **Pick most voted** (ties: the first in rail order); nothing changes
  the track by itself.
- Votes live in the lobby state: `LobbyPlayer.vote?: string` (a map id), set by a new client message `vote {mapId | null}`. The server
  validates the id against the maps it allows (dev maps only with `--debug`), clears a player's vote when they leave, and clears all
  votes when a race starts. Spectating late joiners may vote for the next race.
- A vote shows as a dot on the rail, not as a chat line (since v0.49.1 the chat only gets event lines: join, leave, host, track, race).

### Lobby chat (WP5)

- **Placement: under the track rail** in the left column (online only; single player has no chat). The rail keeps its own scroll above;
  the chat panel shows the newest lines at the bottom and scrolls back on its own.
- **Split of the column**: the chat gets what is left after the rail's minimum, up to about 40% of the column; the rail always keeps at least
  the selected row + 3 more rows visible (in the round-4 mock-up the chat was too tall and left only 2: fix that). The split is fixed while
  the lobby is open (no jumping when lines arrive).
- **Fallback to a drawer** when the left column cannot hold both: if the column is shorter than *rail minimum* (the selected row + 3
  collapsed rows) + *chat minimum* (4 lines + chips + input), the chat becomes a `💬 Chat` button beside Leave with an unread badge
  (99+ cap) that opens a panel over the lower left; while closed, a new line pops as a toast above the button for 4 s. The rule is a pure
  function (`chatPlacement(columnHeightEm)`, unit-tested) re-run on resize; switching keeps the lines, the draft text and focus.
  In practice: the `short` and `narrow` tiers can fall back, the `compact` tier (phones) always uses a full-height sheet.
- Lines: player messages (name in the player's colour) and **system lines** (joined, left, host changed, track / laps / bots changed,
  car changed, vote, race started / ended), derived on the client from consecutive `LobbyInfo` states (`chatModel.ts`: pure diff ->
  lines), so nobody can fake one: system lines have their own style and never come from a player message.
- Quick-chat chips (GG, Ready!, One more?, Nice shot, Wait for me) for pad and touch players; a pad button (View) focuses the chat input
  or the chips.
- **Protocol** (additive, as `giveHost` / `spectate` were: no version bump; an older server answers `error` and the client hides the
  input): client `chat {t}`; server broadcast `chat {id, from, name, t, at}` to everyone in the lobby, spectators included. The server keeps
  the last 50 lines and sends them to a player who joins (`chatHistory {lines}`), so a late joiner sees the conversation.
- **Server rules** (`server/chat.ts`, pure, unit-tested): trim, collapse whitespace, strip control and bidi-override characters, 1-200
  chars after cleaning, rate limit per player (a burst of 5, then 1 per 2 s; over the limit the message is dropped and the sender gets an
  `error` code `chatRate`, shown as a grey line only to them), the sender's name taken from the server's lobby record (never from the
  message). No links are made clickable; long words wrap (`overflow-wrap: anywhere`).
- **Client rules**: per-player **mute** (local, from the player row's menu; a muted player's lines and votes' system lines are hidden);
  the last 100 lines kept; the draft survives a re-render, a host change and a race (kept until the next lobby).
- **Focus**: while the input has focus, menu shortcuts, arrow-key track paging and pad navigation are off; Enter sends, Esc leaves the
  input (a second Esc is Back / closes the drawer); IME composition (`isComposing`) never sends; a toast never steals focus.
- During a race the lobby chat is not shown (no in-race overlay in this plan); lines that arrive then are there when the lobby returns.

### Restyle of everything else (WP6, WP7)

Every surface moves to the tokens and the two faces, same panels, buttons and spacing:

| Surface | Change |
|---|---|
| Loading boot screen (`index.html`), rotate overlay | New wordmark (inline SVG / CSS, no font wait for the first paint), tokens |
| Main menu | New wordmark + tagline; buttons restyled; "New items" card restyled; Garage entry kept (default car) |
| Multiplayer / connect, Credits | Panels, fonts; Credits gains the font licences |
| Settings (graphics / audio / controls / touch) | Tokens; long option rows checked at narrow widths |
| Loading screen (map load) | Track outline + name in Stencil, progress bar, hints |
| Pause, results, tutorial done | Results table in Saira Condensed tabular figures; headline in Stencil; badges unified |
| HUD (Babylon GUI) | `HUD_FONT` = Saira Condensed, `HUD_DISPLAY_FONT` = Stencil for position / countdown / GO / FINISH; colours from the same palette (mirrored as TS constants for the GUI, which cannot read CSS variables) |
| HUD DOM parts | Scoreboard, idle warning, tutorial overlay, touch controls, button prompts: tokens + faces |
| Sandbox (debug only) | Tokens for colour only; keeps its monospace readouts |

---

## Window sizes, resolutions and edge cases (WP8)

### Layout tiers

A pure `layoutTier(widthCss, heightCss, touch)` (unit-tested) sets `data-tier` on the menu root; CSS does the rest. Columns also use
**container queries** so a panel adapts to its own width, not just the window.

| Tier | When | Race setup |
|---|---|---|
| `wide` | width >= 1200 and height >= 640 (CSS px) | Three columns as drawn |
| `ultrawide` | aspect > 2.1 (21:9, 32:9) | Content capped at ~2:1 (`max-width: 200vh`), centred; the backdrop fills the rest |
| `narrow` | 900-1199 wide (4:3, small laptops, 150-200% zoom) | Rail and field shrink to compact rows; car stats show 3 bars; chat may fall back to the drawer |
| `short` | height < 640 (laptop with toolbars, 1366x600) | Rail rows tighter, the turntable smaller, the race panel in two columns; chat falls back to the drawer when the column is too short |
| `compact` | touch phone landscape (height < 500) or width < 900 | Three tabs (Track · Car · Field) under the title, plus Chat online (unread badge on the tab); Start and the chosen track + car summary stay in the footer |
| portrait | touch portrait | Existing rotate overlay |

- **Scale**: keep the root font tied to the short side, but re-tune the clamp so 1280x720 and 3840x2160 (DPR 1 and 2) match the mock-ups;
  above 1440 px tall the UI stops growing in em and gains margin instead (no giant buttons on 4K TVs). All outlines are SVG; the turntable
  uses the render scale of the backdrop.
- **Browser zoom** is just a smaller CSS viewport: covered by the tiers. Live resize (dragging the window, rotating a tablet, entering
  fullscreen) re-tiers without losing state, focus or the rail's scroll position.
- **Safe areas**: the existing `safeArea.ts` insets for notches and home bars, on every screen, not only the HUD.

### Edge cases (each one gets a fixture, see Checks)

- **Tracks**: 1 map; 20+ maps (rail scrolls, selection in view, keyboard / pad paging, scroll position kept on re-render); long names
  (ellipsis + `title`); no best time ("—"); debug mode with dev maps (DEV badge, after the six); map credit present; a map removed while
  selected (falls back to the default).
- **Field**: 0 bots; 8 racers (Add bot disabled with a reason); humans joining push bots out (the server already caps; the UI never shows
  9 rows); long, duplicate, emoji and non-Latin player names (truncate, fallback font, no layout jump); bot difficulty mixed.
- **Lobby states**: host vs guest; host hands over mid-edit (controls lock without losing the drawer / input text); host leaves; a race
  running (late joiner: Spectate); not enough players (Start disabled with a reason); a refused car pick (pending pick reverts);
  disconnect / server errors (notice inside the view, never under the fold); version mismatch.
- **Chat**: 100+ lines, a 200-char word, spam bursts (rate-limit line), typing when the lobby closes or a race starts (draft kept),
  RTL text, paste with newlines, a muted player, the window shrinking below the fallback height mid-typing (moves to the drawer with the
  draft and focus), unread count while the drawer is closed, a late joiner's history, an older server without chat (input hidden).
- **Voting**: a voter leaves; the voted map is removed or is a dev map on a non-debug server (vote refused); everyone votes for different
  tracks (tie); the host changes the track while votes point elsewhere; votes reset at race start.
- **Input conflicts**: Enter in the chat input never starts the race; arrows in the input never page tracks; a pad focus ring always
  visible and never lands on a hidden tab or a closed drawer; touch keyboard opening does not push the footer off screen (`visualViewport`).
- **Fonts**: fonts slow or blocked (fallback metrics, no layout shift), fonts missing in the HUD (timeout then fallback, logged once in
  debug), `prefers-reduced-motion` (no toast slide, no rail animation), high contrast / forced colours (borders stay visible).

---

## Work packages

| WP | Content | Size |
|---|---|---|
| 1 | Fonts (woff2 subsets, `@font-face`, preload, fallback metrics), `theme.css` tokens, shared components, `HUD_FONT` wait before `raceReady` | M |
| 2 | Rename to Tyre Fire after the name check: `GAME_TITLE`, `index.html`, manifest, icons' title, README, CLAUDE.md; new wordmark (CSS + inline SVG for the boot screen); tagline. `localStorage` keys (`rg.*`), the package name and the server stay as they are, so no settings are lost | S |
| 3 | `raceSetupModel` + `raceSetupView` for single player (rail, settings, field, car column), the Garage step removed from the race flow; the main-menu Garage becomes the default-car screen (Save as default, "Set as default" in the setup) | L |
| 4 | Lobby on the same view (host / guest / racing / spectate modes), today's lobby features kept (Make host, pending car pick, pings, bot seats) | M |
| 5a | Chat + voting protocol and server: `chat` / `chatHistory` / `vote` messages, `LobbyPlayer.vote`, `server/chat.ts` (clean, rate limit, history), vote validation and clearing, netsim scenarios | M |
| 5b | Chat panel under the rail + drawer fallback (`chatPlacement`), `chatModel` (system lines from lobby diffs, limits, mute, unread), quick chips; voting dots, "Most votes", "Pick most voted" | M |
| 6 | Restyle: main menu, connect, settings, credits, loading, pause, results, tutorial done, boot and rotate screens | M |
| 7 | Restyle the HUD (GUI fonts + palette) and its DOM parts (scoreboard, idle warning, tutorial overlay, touch controls, prompts) | M |
| 8 | Layout tiers, container queries, scale re-tune, safe areas; edge-case fixtures; screenshot harness | M |
| 9 | Keyboard / pad / touch navigation across the three columns and the drawer; focus rules; tutorial spotlight targets updated | M |
| 10 | Docs: CLAUDE.md (name, layout, menu files), this plan's status | S |

Order: 1 -> 2 -> 3 -> 4 -> 5b, with 5a (server + protocol) in parallel from the start, 6 and 7 in parallel after 1 (different files),
8 and 9 last over everything. WP2 waits only for the name check.

---

## Checks

- `unit:` suites for the pure parts: `layoutTier`, `raceSetupModel` (modes, editability, Start state and reasons, field rows with 0 / 8
  racers), `chatModel` (lobby diff -> system lines, limits, unread, mute), `chatPlacement`, server `chat.ts` (cleaning, length, rate limit,
  history), vote validation, protocol validation of the new messages, rail paging and keep-in-view maths.
- **UI fixtures** (debug only): `?uifixture=<name>` renders the menu in a fixed state with fake data (`setup-offline`, `lobby-host-8`,
  `lobby-guest`, `lobby-racing`, `maps-20`, `names-long`, `chat-busy`, ...), no server needed.
- **Screenshot harness** `scripts/ui-shots.mjs` (Playwright, the pre-installed Chromium): every fixture x sizes 1280x720, 1366x768,
  1440x900, 1920x1080, 2560x1440, 3840x2160 @2x, 3440x1440, 1024x768, 1180x820 touch, 844x390 touch, 740x360 touch. It asserts: no
  document scroll on the setup screens, Start / race settings / the selected track inside the viewport, no element overflowing its panel,
  no text clipped by `overflow: hidden` without an ellipsis; and writes the images to a folder for review.
- `npm run netsim` new sections: `chatNet` (broadcast to all incl. spectators, history on join, cleaning, rate limit + `chatRate`,
  name from the server), `voteNet` (vote / unvote, leave clears, race start clears, invalid and dev-map ids refused, the host's pick). The
  existing sections must not change (additive messages only).
- `npm run sim` stays green (gameplay untouched; the HUD font wait runs only in the browser). Browser check on WebGL and WebGPU, plus a
  phone on `npm run dev:lan`.

## Open questions

1. Name check for Lane War: Hostile Overtake (search stores / trademarks before a public launch; Tyre Fire is the back-up).
2. Later, not here: a host kick / report for chat abuse, an in-race chat overlay, and a ready state for guests.

## Screenshot harness: how to run

`scripts/ui-shots.mjs` (devDependency `playwright-core` 1.65.2, pinned because its Chromium build 1255 is the one cached in
`~/Library/Caches/ms-playwright`; a different version wants a different build and a `npx playwright-core install chromium`).

```
npm run dev                       # a dev server must be running (default http://localhost:5173)
npm run ui-shots                  # every fixture x every size (~9 x 12 shots)
npm run ui-shots -- --only lobby-host-8,setup-offline --size 1280x720,844x390-touch
                                  # also: --url http://localhost:5180, --headed, --out <dir>
```

- Output: `ui-shots/<fixture>/<size>.png` (git-ignored) and `ui-shots/report.md` (fixture x size table, failures, console errors); exit 1
  on any failed assertion. Sizes are named `WxH`, `WxH@2x` (3840x2160 is 1920x1080 at DSF 2) and `WxH-touch`.
- Browser: headless Chromium with WebGL through SwiftShader (`?engine=webgl`, `--use-angle=swiftshader`); no GPU needed. The first
  load of a fixture takes ~40 s (software WebGL builds the backdrop), later sizes of the same fixture reuse the page and only
  resize (~3-7 s), so a full run is long: filter while iterating. A fresh page is loaded per fixture (and when DSF / touch changes).
- Assertions: no document scroll; Start / Spectate or the wait note, Back / Leave, race panel, selected track row (compact: the tab bar)
  inside the viewport and not covered; no horizontally overflowing clipped / scrolling element in `.menu-root`; 8 player rows visible on
  `lobby-host-8` at >= 720 px high; chat placement reported (`panel` / `drawer` / `tab`, from the chat element's parent) and `panel`
  required at >= 1280x720 non-touch. Selectors live in one table (`SEL`) at the top of the script; a missing one is reported as
  "selector missing", not a crash.
