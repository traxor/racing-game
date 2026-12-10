// Stepped fallback after a broken frame (pure): what to turn off next on a WebGPU device whose race frame is a
// white wash. One pass through the steps per page load; a step that would change nothing is skipped.
import type { GraphicsConfig } from "./GraphicsConfig";

export type FallbackAction =
  | { kind: "ok" }
  /** Learn `overrides`, re-apply the graphics live and check the frame again. */
  | { kind: "apply"; step: 1 | 2; overrides: Partial<GraphicsConfig>; reason: string }
  /** Renderer "auto": remember WebGPU is broken here, show the notice and reload on WebGL. */
  | { kind: "switchWebgl" }
  /** The user chose WebGPU explicitly: show a notice with a "Use WebGL" button. */
  | { kind: "offerWebgl" };

export const STEP1_OVERRIDES: Partial<GraphicsConfig> = { renderScale: 1, dynamicResolution: false };
export const STEP2_OVERRIDES: Partial<GraphicsConfig> = { post: false };

/**
 * @param stepsDone steps already taken in this page load (0, 1 or 2)
 * @param broken    the latest check says the frame (or the load) is broken
 * @param current   the effective graphics config of the check
 */
export function nextFallback(
  stepsDone: number,
  broken: boolean,
  current: Pick<GraphicsConfig, "renderScale" | "dynamicResolution" | "post">,
  renderer: "auto" | "webgpu" | "webgl",
): FallbackAction {
  if (!broken) return { kind: "ok" };
  if (stepsDone < 1 && (current.renderScale < 0.999 || current.dynamicResolution))
    return {
      kind: "apply",
      step: 1,
      overrides: STEP1_OVERRIDES,
      reason: "Rendering was broken with a scaled image on this GPU",
    };
  if (stepsDone < 2 && current.post)
    return {
      kind: "apply",
      step: 2,
      overrides: STEP2_OVERRIDES,
      reason: "Rendering was broken with post-processing on this GPU",
    };
  return renderer === "webgpu" ? { kind: "offerWebgl" } : { kind: "switchWebgl" };
}
