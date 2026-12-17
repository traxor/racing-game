// sceneDepth: the view-space depth of the opaque scene (z in r, 0 = sky) for everything that reads it AFTER the main pass:
// the atmosphere, the sun glare, the light shafts, snow and rain.
//
// It is not rendered separately: the main pass already writes it. Babylon's PrePassRenderer (on anyway for SSAO and the motion
// blur) has a depth attachment with exactly these values, so a post-process only has to ask for it (`requestPrepassDepth`).
// Up to v0.43 a DepthRenderer drew the whole view a second time for this, ~250 draw calls a frame
// (docs/PLAN-v36-frame-rate.md). What reads depth DURING the main pass (the water) has its own small map: scenery/Water.ts.
//
// Fallback: a device without multiple render targets, and the menu backdrop (its depth of field owns the camera's
// DepthRenderer), keep the separate pass. `sceneDepthTexture` finds whichever exists.
import { Constants } from "@babylonjs/core/Engines/constants";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { DepthRenderer } from "@babylonjs/core/Rendering/depthRenderer";
import type { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import type { Scene } from "@babylonjs/core/scene";

const DEPTH = Constants.PREPASS_DEPTH_TEXTURE_TYPE;

/** Key in scene._depthRenderer of a separate camera-space depth pass (Atmosphere's fallback). */
export const separateDepthKey = (camera: Camera): string => `atmosphere_${camera.uniqueId}`;

/** Whether the main pass can write its depth to a second target. */
export function prepassDepthSupported(scene: Scene): boolean {
  return scene.getEngine().getCaps().drawBuffersExtension;
}

/** Makes the main pass write its view-space depth for as long as `pp` is in a camera's chain. False: not supported. */
export function requestPrepassDepth(scene: Scene, pp: PostProcess): boolean {
  if (!prepassDepthSupported(scene)) return false;
  const prepass = scene.enablePrePassRenderer();
  if (!prepass) return false;
  (pp as unknown as { _prePassEffectConfiguration: object })._prePassEffectConfiguration = {
    enabled: false,
    name: "sceneDepth",
    texturesRequired: [DEPTH],
  };
  prepass.markAsDirty();
  return true;
}

/** The depth texture of this frame's main pass, else of a separate pass, else null. Ask at every bind: it is rebuilt on resize. */
export function sceneDepthTexture(scene: Scene, camera: Camera): BaseTexture | null {
  const prepass = scene.prePassRenderer;
  if (prepass?.enabled) {
    const i = prepass.getIndex(DEPTH);
    const t = i >= 0 ? prepass.defaultRT.textures[i] : undefined;
    if (t) return t;
  }
  const reg = (scene as unknown as { _depthRenderer?: Record<string, DepthRenderer> })._depthRenderer;
  return (reg?.[separateDepthKey(camera)] ?? reg?.[String(camera.uniqueId)])?.getDepthMap() ?? null;
}
