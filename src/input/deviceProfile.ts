// Touch device detection (pure). The DOM reader lives in deviceProfileDom.ts; main.ts resolves the mode once at boot.

export type TouchMode = "auto" | "on" | "off";
export type FormFactor = "phone" | "tablet" | "desktop";

export interface DeviceCaps {
  /** matchMedia("(pointer: coarse)") */
  coarse: boolean;
  /** matchMedia("(hover: none)") */
  hoverNone: boolean;
  maxTouchPoints: number;
  ua: string;
  /** min(screen.width, screen.height) in css px */
  minScreenSide: number;
}

export interface TouchProfile {
  touch: boolean;
  formFactor: FormFactor;
}

/** Screens narrower than this (short side, css px) are phones. */
export const PHONE_MAX_SIDE = 600;

export function detectTouchProfile(c: DeviceCaps): TouchProfile {
  // iPadOS reports a Mac user agent but has touch points; a real Mac has none.
  const ipadOs = /Macintosh|Mac OS X/i.test(c.ua) && c.maxTouchPoints > 1;
  const touch = (c.coarse && c.maxTouchPoints > 0) || ipadOs;
  if (!touch) return { touch: false, formFactor: "desktop" };
  return { touch: true, formFactor: c.minScreenSide < PHONE_MAX_SIDE ? "phone" : "tablet" };
}

/** URL flag wins ("1" / "0"), then the setting, then detection. */
export function resolveTouchMode(setting: TouchMode, urlFlag: string | null, detected: boolean): boolean {
  if (urlFlag === "1") return true;
  if (urlFlag === "0") return false;
  if (setting === "on") return true;
  if (setting === "off") return false;
  return detected;
}

/** iPhone / iPod / iPad (iPadOS reports a Mac UA but has touch points). WebGPU in iOS Safari breaks the renderer. */
export function prefersWebGLByDefault(c: Pick<DeviceCaps, "ua" | "maxTouchPoints">): boolean {
  if (/iPhone|iPod|iPad/i.test(c.ua)) return true;
  return /Macintosh|Mac OS X/i.test(c.ua) && c.maxTouchPoints > 1;
}

export type RendererChoice = "webgpu" | "webgl";

/** `?engine=webgl|webgpu` wins, then an explicit setting, then "auto" (WebGL on iOS, WebGPU elsewhere when available). */
export function chooseRenderer(o: {
  urlEngine: string | null | undefined;
  setting: "auto" | "webgpu" | "webgl";
  appleMobile: boolean;
  /** A learned GPU workaround says WebGPU is broken on this device (app/gpuQuirks.ts): "auto" then picks WebGL. */
  learnedWebgl?: boolean;
}): RendererChoice {
  if (o.urlEngine === "webgl" || o.urlEngine === "webgpu") return o.urlEngine;
  if (o.setting === "webgl" || o.setting === "webgpu") return o.setting;
  return o.appleMobile || o.learnedWebgl ? "webgl" : "webgpu";
}
