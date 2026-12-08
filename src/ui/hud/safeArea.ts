// Safe-area insets (notch, rounded corners, home indicator) in HUD units. The pure part is Node-importable; the probe
// is browser only.
export interface SafeArea {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const NO_SAFE_AREA: SafeArea = { left: 0, right: 0, top: 0, bottom: 0 };

/** The HUD is authored at this height; HUD units per css px = HUD_IDEAL_HEIGHT / viewport height. */
export const HUD_IDEAL_HEIGHT = 1080;

/** Converts css px insets to HUD units for a viewport `viewportH` css px tall (bad inputs give no insets). */
export function safeAreaToHud(css: SafeArea, viewportH: number): SafeArea {
  if (!(viewportH > 0)) return { ...NO_SAFE_AREA };
  const k = HUD_IDEAL_HEIGHT / viewportH;
  const c = (v: number): number => (Number.isFinite(v) && v > 0 ? Math.round(v * k) : 0);
  return { left: c(css.left), right: c(css.right), top: c(css.top), bottom: c(css.bottom) };
}

/** Measures env(safe-area-inset-*) with a hidden probe element, in css px. Null without a DOM. */
export function measureSafeAreaCss(): SafeArea | null {
  if (typeof document === "undefined" || !document.body) return null;
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)";
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const out: SafeArea = {
    top: parseFloat(cs.paddingTop) || 0,
    right: parseFloat(cs.paddingRight) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0,
    left: parseFloat(cs.paddingLeft) || 0,
  };
  probe.remove();
  return out;
}

/** The safe area in HUD units for the current window (no insets without a DOM). */
export function measureSafeAreaHud(): SafeArea {
  const css = measureSafeAreaCss();
  if (!css || typeof window === "undefined") return { ...NO_SAFE_AREA };
  return safeAreaToHud(css, window.innerHeight);
}
