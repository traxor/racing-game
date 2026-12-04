// Render scale: maps GraphicsConfig.renderScale onto the engine's hardware scaling level,
// relative to the level the engine started with (which already accounts for adaptToDeviceRatio).
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";

const baseLevels = new WeakMap<AbstractEngine, number>();

/** renderScale 1 = native resolution (the engine's initial level), 0.5 = half resolution. */
export function applyRenderScale(engine: AbstractEngine, renderScale: number): void {
  let base = baseLevels.get(engine);
  if (base === undefined) {
    base = engine.getHardwareScalingLevel(); // first call: nothing has changed the level yet
    baseLevels.set(engine, base);
  }
  const scale = Math.min(Math.max(renderScale, 0.25), 2);
  const level = base / scale;
  if (Math.abs(engine.getHardwareScalingLevel() - level) > 1e-6) engine.setHardwareScalingLevel(level);
}
