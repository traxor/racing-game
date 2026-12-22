// Physics: loads the Havok WASM and enables Havok physics (HavokPlugin) on the scene.
import { HavokPlugin } from "@babylonjs/core/Physics/v2/Plugins/havokPlugin";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import HavokPhysics from "@babylonjs/havok";
import { TUNING } from "../config/tuning";

type HavokInstance = Awaited<ReturnType<typeof HavokPhysics>>;
const instances = new WeakMap<object, Promise<HavokInstance>>();
let browserInstance: Promise<HavokInstance> | null = null;

/** The WASM module is compiled once (per binary) and shared by every scene's HavokPlugin. */
function loadHavok(wasmBinary?: ArrayBuffer): Promise<HavokInstance> {
  if (wasmBinary) {
    let p = instances.get(wasmBinary);
    if (!p) {
      p = HavokPhysics({ wasmBinary });
      instances.set(wasmBinary, p);
      p.catch(() => instances.delete(wasmBinary));
    }
    return p;
  }
  browserInstance ??= import("@babylonjs/havok/lib/esm/HavokPhysics.wasm?url")
    .then((mod) => {
      const url = mod.default as string;
      return HavokPhysics({ locateFile: () => url });
    })
    .catch((e: unknown) => {
      browserInstance = null; // a failed download must not fail every later race
      throw e;
    });
  return browserInstance;
}

/** Browser boot: starts fetching and compiling the Havok WASM (shared, cached) without waiting for a scene. Never rejects. */
export function warmHavok(): Promise<void> {
  return loadHavok().then(
    () => undefined,
    (e: unknown) => console.warn("[Physics] Havok warm-up failed (a race will try again)", e),
  );
}

/** Browser: pass nothing (the wasm is loaded through a Vite `?url` import).
 *  Node: pass wasmBinary. Physics is enabled but `scene.physicsEnabled` is set false:
 *  the game steps it manually with stepPhysics(). */
export async function initPhysics(scene: Scene, wasmBinary?: ArrayBuffer): Promise<HavokPlugin> {
  const instance = await loadHavok(wasmBinary);
  const plugin = new HavokPlugin(true, instance);
  scene.enablePhysics(new Vector3(0, TUNING.sim.gravity, 0), plugin);
  scene.physicsEnabled = false;
  scene.getPhysicsEngine()!.setTimeStep(TUNING.sim.fixedDt);
  return plugin;
}

/** Advances physics by one fixed step (Havok syncs bodies to their transform nodes). */
export function stepPhysics(scene: Scene, dt: number): void {
  // _step is internal: the scene's own physics stepping is disabled (see initPhysics).
  (scene.getPhysicsEngine() as unknown as { _step(dt: number): void })._step(dt);
}
