// IceHoleData: the hole array the ice shaders read (TrackShadingPlugin, docs/PLAN-v8-snow.md WP2b), one Float32Array per
// scene. IceHoleFx writes it every frame (race/IceHoles.ts packIceHoles); the ice-lane and ice-sheet materials bind it.
// A scene without ice never creates one (the plugin then binds a shared all-zero array: radius 0 = an empty slot).
import type { Scene } from "@babylonjs/core/scene";
import { ICE_HOLE_SLOTS, ICE_HOLE_STRIDE } from "../race/IceHoles";

const stores = new WeakMap<Scene, Float32Array>();
const EMPTY = new Float32Array(ICE_HOLE_SLOTS * ICE_HOLE_STRIDE);

/** The scene's packed hole data (created on first use). */
export function iceHoleUniforms(scene: Scene): Float32Array {
  let a = stores.get(scene);
  if (!a) {
    a = new Float32Array(ICE_HOLE_SLOTS * ICE_HOLE_STRIDE);
    stores.set(scene, a);
  }
  return a;
}

/** What a material binds: the scene's data, or zeros when nothing ever wrote any. */
export function boundIceHoleUniforms(scene: Scene): Float32Array {
  return stores.get(scene) ?? EMPTY;
}
