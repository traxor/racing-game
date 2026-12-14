# Lane War: Hostile Overtake

A browser 3D combat racing game: kart-racer gameplay (item boxes, weapons, boosts) with a realistic look:
realistic cars and weapons, PBR graphics and solid physics. Think Burnout / Split/Second energy rather than a
cartoon kart racer or a sim.

Built with **Babylon.js 9** (WebGPU, WebGL 2 fallback), **Havok** physics, **TypeScript** and **Vite**.

## Features

- **Six maps:** Pinewood Ridge (hills, banked hairpin, bridge, lake), Sunset Canyon, Canal Quarter
  (a city at golden hour with a drawbridge jump), Skyline Loop (a city at night with a spiral climb onto an expressway),
  Frostline Pass (falling snow, a tunnel and a frozen lake whose ice breaks under explosions) and Stockholm (the real
  city centre from OpenStreetMap data). A flat test oval and city test maps are dev maps (debug mode only).
- **Four car classes:** Striker (all-rounder), Bulwark (heavy, armoured), Wasp (light, agile) and Lance (fast,
  fragile). Each has its own handling, procedural body and paint.
- **13 items on three mounts (roof, front, rear):** homing missiles, rockets, a gatling turret, a ram plate, shields,
  flares, oil, spikes, a barrier, mines and a boost. Repair kits and boost pads on the maps.
- **Handling:** a raycast vehicle with a controllable powerslide, per-part damage that changes how the car drives,
  ramps and air control.
- **AI opponents:** racing-line bots with four difficulties that overtake, defend, pick up and use items, and recover
  from crashes.
- **Online multiplayer:** an authoritative Node server, a lobby and server-side bots.
- **Tutorial:** a guided first run on its own training map that teaches driving, handling and every item.
- **Touch controls:** phones and tablets in landscape get an on-screen joystick or pedals, item buttons and a touch HUD.
- **Audio:** every sound and the music is synthesised in code. That includes a real-time engine model per car class.
- **Graphics settings:** low / medium / high / ultra presets with per-feature overrides that apply live, and optional
  dynamic resolution.
- **Debug sandbox:** set up cars, bots and network conditions, record timed steps and checks, and save them as
  scenarios the headless test runner replays.

## Getting started

Requirements: a recent Node.js (developed on Node 26) and a browser with WebGPU or WebGL 2 (a recent Chrome or Edge is best).

```bash
npm install
```

```bash
npm run dev
```

Then open the URL Vite prints (usually http://localhost:5173).

### Controls

| Action | Keyboard | Gamepad |
|---|---|---|
| Throttle / brake | W / S or the arrow keys | RT / LT |
| Steer | A / D or the arrow keys | Left stick |
| Drift | Space or Shift | A |
| Primary fire (roof item) | E, F or Ctrl | X |
| Secondary fire (rear item, boost) | Q | B or LB |
| Look back (aims roof weapons backward) | C (hold) | RB (hold) |
| Reset to the last checkpoint | R | Y |

### Online play

```bash
npm run server
```

This starts the multiplayer server on ws://localhost:8787. Open Multiplayer -> Online in the menu, or use
`?server=ws://host:8787`. To add a bot player that joins the lobby, run `npm run netbot` (add `-- --ai medium` for the
racing-line AI).

### Useful URL flags

- `?map=<id>` or `?race` boots straight into a race. The ids are `pinewood-ridge`, `sunset-canyon`, `canal-quarter`,
  `skyline-loop`, `frostline-pass` and `stockholm`; the dev maps `test-oval`, `city-test` and `city-test-night` need
  debug mode.
- `?tutorial` boots straight into the tutorial.
- `?debug` turns the dev tools on in a production build (`npm run dev` has them on; `?debug=0` turns them off).
  `?racers`, `?sandbox` and `?off` below need it.
- `?car=<class>` picks the car class.
- `?racers=N&ai=easy|medium|hard|expert` sets the number of AI opponents and their difficulty.
- `?engine=webgl` forces WebGL 2.
- `?touch=1` / `?touch=0` forces the touch controls on / off.
- `?sandbox` opens the debug sandbox.
- `?mute` starts muted.
- `?off=bloom,ssao,...` turns graphics features off.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server |
| `npm run build` | Type check and production build |
| `npm run preview` | Serve the production build |
| `npm run typecheck` | Type check only |
| `npm run sim` | Headless test run (Node, NullEngine + Havok): unit checks, map scenarios, handling, weapons, AI, balance, performance budgets and leak checks. `-- <name>` filters, `-- -v` is verbose. |
| `npm run netsim` | Headless network test run plus the saved online scenarios |
| `npm run server` | Multiplayer server |
| `npm run netbot` | A bot client that joins a running server |
| `npm run lint` / `npm run format` | ESLint / Prettier |

## Project layout

```
src/
  app/        App (render loop, state machine), settings, graphics presets
  race/       RaceSession (one race = one scene), sim loop, laps, checkpoints, hazards
  vehicle/    raycast vehicle, drift model, damage, procedural car bodies, camera
  weapons/    projectiles, gatling, shields, deployables
  pickups/    item boxes, boost pads, repair kits
  ai/         racing line, speed profile, controller, tactics, recovery, combat
  maps/       map data (road DSL, scenery biomes, ramps, cities)
  track/      spline track, terrain, ramps, city toolkit, tunnel, ice
  scenery/    instanced scenery, materials, water
  effects/    environment, post-processing, particles, night lights, snowfall
  audio/      synthesised engines, sound effects, ambience and music
  net/        wire protocol, client, interpolation
  server/     authoritative multiplayer server
  ui/         HUD (Babylon GUI), DOM menu, sandbox panel
  debug/      headless scenarios and checks run by `npm run sim`
scenarios/    saved sandbox scenarios (JSON)
docs/         design plans and contracts
public/assets textures, HDR skies and models
```

Design notes and plans live in `docs/`: `PLAN.md` (the vertical slice), `HANDLING.md`, `WEAPONS.md`, `AI.md` and the
versioned plans (maps, loading, audio, snow, performance).

## Assets

The cars, weapons, effects, sounds and music are original and made procedurally in code. The textures, HDR skies and
rock / plant models are CC0 assets from [Poly Haven](https://polyhaven.com). `node scripts/fetch-assets.mjs`
downloads them again, and `node scripts/simplify-models.mjs` rebuilds the game-ready models.
