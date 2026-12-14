// Window-size tiers of the menu (v30 WP8): a pure function of the CSS-pixel viewport, set as `data-tier` on the menu root.
// compact: a phone in landscape (touch, short) or any window under 900 px wide: tabs instead of columns.
// short: under 640 px tall. ultrawide: wider than 2.1:1 (content is capped, see raceSetup.css). narrow: 900-1199 wide.
export type LayoutTier = "wide" | "ultrawide" | "narrow" | "short" | "compact";

export const TIER_COMPACT_MAX_W = 900;
export const TIER_COMPACT_TOUCH_MAX_H = 500;
export const TIER_SHORT_MAX_H = 640;
export const TIER_NARROW_MAX_W = 1200;
export const TIER_ULTRAWIDE_ASPECT = 2.1;

export function layoutTier(widthCss: number, heightCss: number, touch: boolean): LayoutTier {
  const w = Number.isFinite(widthCss) ? widthCss : 0;
  const h = Number.isFinite(heightCss) ? heightCss : 0;
  if (w < TIER_COMPACT_MAX_W || (touch && h < TIER_COMPACT_TOUCH_MAX_H)) return "compact";
  if (h < TIER_SHORT_MAX_H) return "short";
  if (h > 0 && w / h > TIER_ULTRAWIDE_ASPECT) return "ultrawide";
  if (w < TIER_NARROW_MAX_W) return "narrow";
  return "wide";
}
