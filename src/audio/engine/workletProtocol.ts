// Names and messages shared by engineWorklet.ts (audio thread) and EngineVoice.ts (main thread). Kept apart because
// importing engineWorklet itself on the main thread would run `registerProcessor`, which only exists in the worklet.
import type { EngineEvent } from "./EngineModel";
import type { EngineProfile } from "./profiles";

export const ENGINE_WORKLET_NAME = "engine-model";

export type EngineWorkletMessage =
  | { t: "profile"; profile: EngineProfile; seed: number }
  | { t: "state"; ignitionCut?: boolean; limiter?: boolean; damage?: number; running?: boolean }
  | { t: "event"; kind: EngineEvent; intensity: number }
  | { t: "dispose" };
