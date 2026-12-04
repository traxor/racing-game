// Physics: loads the Havok WASM and enables Havok physics (HavokPlugin) on the scene.
import { HavokPlugin } from "@babylonjs/core/Physics/v2/Plugins/havokPlugin";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import HavokPhysics from "@babylonjs/havok";
import { TUNING } from "../config/tuning";

/** Browser: pass nothing (the wasm is loaded through a Vite `?url` import).
 *  Node: pass wasmBinary. Physics is enabled but `scene.physicsEnabled` is set false:
 *  the game steps it manually with stepPhysics(). */
export async function initPhysics(scene: Scene, wasmBinary?: ArrayBuffer): Promise<HavokPlugin> {
  let instance;
  if (wasmBinary) {
    instance = await HavokPhysics({ wasmBinary });
  } else {
    const mod = await import("@babylonjs/havok/lib/esm/HavokPhysics.wasm?url");
    const url = mod.default as string;
    instance = await HavokPhysics({ locateFile: () => url });
  }
  const plugin = new HavokPlugin(true, instance);
  scene.enablePhysics(new Vector3(0, TUNING.sim.gravity, 0), plugin);
  scene.physicsEnabled = false;
  scene.getPhysicsEngine()!.setTimeStep(TUNING.sim.fixedDt);
  return plugin;
}

/** Advances physics by one fixed step (Havok syncs bodies to their transform nodes). */
export function stepPhysics(scene: Scene, dt: number): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (scene.getPhysicsEngine() as any)._step(dt);
}
