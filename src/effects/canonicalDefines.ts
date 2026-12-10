// Canonical material define strings (installed once from babylonSideEffects.ts, browser and sim alike).
//
// Babylon caches compiled shaders by the `MaterialDefines.toString()` string, and that string depended on HISTORY:
//   * its keys come in insertion order, so a draw (mesh x material x render pass) that first saw the tunnel headlights
//     ON lists LIGHT3.. before LIGHTCOUNT, and one that first saw them OFF lists them after: same shader, two strings;
//   * PrepareDefinesForLights resets LIGHTn / SHADOWn of the lights that went away but not LIGHT_FALLOFF_*n, so a draw
//     whose lights were switched off keeps LIGHT_FALLOFF_STANDARD3.. and differs from one that never had them.
// A light toggle (NightLights tunnel mode, Frostline's portals) therefore produced up to five strings per material and
// pass, and no warm-up could compile them all: shader compiles mid-race at every portal. Sorting the keys and dropping
// the stale fall-off defines (they are only read inside `#ifdef LIGHTn`) makes the string a function of the state.
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";

const FALLOFF = /^LIGHT_FALLOFF_(?:PHYSICAL|GLTF|STANDARD)(\d+)$/;

/** True for a LIGHT_FALLOFF_*n define of a light slot the material does not use (n >= LIGHTCOUNT). */
export function isStaleLightDefine(prop: string, lightCount: unknown): boolean {
  if (typeof lightCount !== "number" || prop.charCodeAt(0) !== 76 /* L */ || !prop.startsWith("LIGHT_FALLOFF_"))
    return false;
  const m = FALLOFF.exec(prop);
  return m !== null && Number(m[1]) >= lightCount;
}

interface DefinesInternals {
  _keys: string[];
  rebuild: (this: DefinesInternals) => void;
  [prop: string]: unknown;
}

let installed = false;

/** Patches MaterialDefines (sorted keys, no stale fall-off defines in toString). Idempotent. */
export function installCanonicalDefines(): void {
  if (installed) return;
  installed = true;
  const proto = MaterialDefines.prototype as unknown as DefinesInternals;
  const rebuild = proto.rebuild;
  proto.rebuild = function (this: DefinesInternals): void {
    rebuild.call(this);
    this._keys.sort();
  };
  // Babylon's toString, plus the stale fall-off filter
  (proto as unknown as { toString: () => string }).toString = function (this: DefinesInternals): string {
    const keys = this._keys;
    const lightCount = this["LIGHTCOUNT"];
    let result = "";
    for (let i = 0; i < keys.length; i++) {
      const prop = keys[i]!;
      const value = this[prop];
      const type = typeof value;
      if (type === "number" || type === "string") result += "#define " + prop + " " + String(value) + "\n";
      else if (value && !isStaleLightDefine(prop, lightCount)) result += "#define " + prop + "\n";
    }
    return result;
  };
}
