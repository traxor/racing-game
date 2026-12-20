// The Vibration setting (UserSettings.vibration): off / low / high. Pure.
import { TUNING } from "../config/tuning";

export const VIBRATION_LEVELS = ["off", "low", "high"] as const;
export type VibrationSetting = (typeof VIBRATION_LEVELS)[number];
export const DEFAULT_VIBRATION: VibrationSetting = "high";

/** Unknown / missing values fall back to the default (no settings version bump). */
export function sanitizeVibration(v: unknown): VibrationSetting {
  return typeof v === "string" && (VIBRATION_LEVELS as readonly string[]).includes(v)
    ? (v as VibrationSetting)
    : DEFAULT_VIBRATION;
}

/** The output scale of a setting. */
export function vibrationScale(v: VibrationSetting): number {
  return TUNING.input.rumble.levels[v];
}
