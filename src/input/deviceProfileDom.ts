// Browser reader for deviceProfile.ts (matchMedia / navigator / screen). Browser only.
import { detectTouchProfile } from "./deviceProfile";
import type { TouchProfile } from "./deviceProfile";

export function readTouchProfile(): TouchProfile {
  if (typeof window === "undefined" || typeof navigator === "undefined") return { touch: false, formFactor: "desktop" };
  const mq = (q: string): boolean => typeof window.matchMedia === "function" && window.matchMedia(q).matches;
  return detectTouchProfile({
    coarse: mq("(pointer: coarse)"),
    hoverNone: mq("(hover: none)"),
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    ua: navigator.userAgent ?? "",
    minScreenSide: Math.min(window.screen?.width ?? 1024, window.screen?.height ?? 1024),
  });
}
