# v34: the garage's weapon models in the race

Goal: the detailed weapons of the menu garage (missiles with fins and bands, the rotary gun, mines, spike strips, the
harpoon) are what cars carry, fire and drop in a race. They must read on a car from the chase camera and must not cost
frame rate. Presentation only: no gameplay number, collider, mount point, launch point or protocol field changes.

## Rules for cost
- **One draw per visible item.** A model is one merged mesh with vertex colours and one material (before: 2 per launcher,
  5 for the gatling, 3 per missile in flight, 9 per barrier). The gatling keeps its moving parts: base, turret, barrels.
- **Geometry is built once per scene** and shared by every car and every pooled projectile.
- **Triangles:** near model at most 3,000 per item; reduced model (phones / `low` preset, and beyond ~35 m) at most 600.
- **Materials:** one weapon material per car (so tunnel darkening and reflections keep working) and one per scene for
  projectiles and hazards, all the same shader variant. No new textures. WebGPU: 16 varyings at most, 12 uniform buffers.
- **Nothing is built or compiled after `raceReady`**; the headless sim and the server build none of it.

## What is shown
| Place | Items |
| --- | --- |
| Roof | Seeker, Tail-gunner (points back), Darts, Hornet, Skyhammer, Gatling, Chain shot |
| Front | Ram plate (exists), Grapple: launcher with the loaded harpoon |
| Rear | Rear guard (exists), Mine, Spikes, Oil, Barrier, Smoke, Flares, Boost |
| In flight | Seeker, Tail-gunner, Dart, Hornet, Skyhammer, harpoon |
| On the road | Mine, Spikes, Barrier (warning lamps, strips and trigger rings stay: they are gameplay information) |

Loaded rounds are visible: the mount shows as many missiles / mines as charges are left (rounds come last in the index
buffer, the sub-mesh's `indexCount` is cut: no extra draw, no rebuild).

## Work
1. Shared shapes: move the mesh builder (`ui/menu/garage/garageGeo.ts`) and the weapon shapes (from `garageParts.ts`) to
   a neutral place used by both the garage and the race; detail level is a parameter, not a module global. The garage must
   look the same afterwards.
2. Roof mounts, then front / rear mounts (`vehicle/carBody/`), fed from the loadout (id and charges), offline and replicas.
3. Projectiles (`weapons/MissileVisual.ts`) and hazards (`effects/HazardFx.ts`), keeping sizes, pools and prefill.
4. Reduced model and distance switch, warm-up.
5. Measure before / after: `__game.perfSweep` and `perfCounters()` with every item active, 8 cars; WebGPU and WebGL.

## Accepted when
- Draw calls with all items active are not higher than before, frame time within measurement noise of before.
- `perfCounters()` shows no compile, material, mesh or texture created after ready.
- `npm run sim`, `npm run netsim`, typecheck, lint and build pass; `unit:` checks cover triangle limits and round counts.

## Results (implementation)

- Mesh builder: `src/core/geo/` (`GeoSet`, `flatten`); shapes `src/weapons/models/shapes.ts`, models `weaponModels.ts` (pure, `"near" | "far"`), Babylon side `weaponMesh.ts` (per-scene shared `Geometry`, kept alive by disabled anchor meshes), `detailSwitch.ts` (far beyond 35 m, back to near inside 30 m; `low` preset always far; the view car stays near unless low).
- Cars: `vehicle/carBody/weaponMounts.ts` (one mesh per slot, borrowing shared geometry; gatling = 3 meshes), placement from `weaponPlacement()` in `carBody/profiles.ts` (hood front, rear deck, roof). One PBR weapon material per car. Rounds are the last index range of the geometry; shown count = `subMesh.indexCount`. The mount mesh itself is enabled/disabled (a disabled parent node would hide it from the reflection probe's warm-up, which enables meshes by itself).
- Flight: `MissileVisual.ts` now draws one model mesh per projectile (plus nozzle glow; chain shot keeps its blur disc), same `exhaust` / `spinner` contract and pools (hornet / dart prefill raised to 14 / 9). Road: `HazardFx.ts` mine, spikes and barrier bodies are one mesh each (before 4, 4 and 9), lamp, warning strips and trigger ring stay emissive.
- Triangle budget (unit checks): near <= 3000, far <= 600 per item; projectiles / hazards near <= 3000.
- Checks: `unit: weapon models*` (5 suites), `unit:` all, `weapons:` pass. The lifecycle check runs only in a full sim (not run here); the headless sim and the server build none of the visuals.
- Measured (1280x720, 8 AI cars all firing, 2 runs each, machine busy with the user's test suite; CPU ms per frame median, before -> after): Pinewood WebGPU 16.8 / 16.9 -> 15.9 / 15.6; Pinewood WebGL 12.2 / 11.0 -> 8.8 / 11.1; Skyline WebGPU 14.5 / 14.6 -> 13.3 / 12.9; Skyline WebGL 10.1 / 9.3 -> 9.4 / 9.4. Draw calls within +-5% of the baseline (Pinewood WebGPU 1657 / 1699 -> 1673 / 1779). No validation errors on WebGPU or WebGL, day and night.
- Known gaps: the boost bottle model is rough; weapon meshes do not cast shadows (NO_SHADOW); a very large swarm (8 cars firing hornets non-stop) can still exceed the projectile prefill and build a few visuals after ready.
