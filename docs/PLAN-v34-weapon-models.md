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
