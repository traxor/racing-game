// Shared HUD panel style and spacing (HUD units = 1080p pixels; the GUI scales them with the canvas). Pure constants: the
// glass and line colours mirror --tf-glass / --tf-line-strong in ui/theme.css (Babylon GUI cannot read CSS variables).
export const HUD_MARGIN = 40;
/** Gap between stacked items inside a corner group. */
export const HUD_GAP = 14;
export const PANEL_BG = "rgba(12, 18, 30, 0.72)";
export const PANEL_BORDER = "rgba(255, 255, 255, 0.2)";
export const PANEL_RADIUS = 16;
export const PANEL_THICKNESS = 2;
/** Empty bar track (shield, heat, reset timer). */
export const TRACK_BG = "rgba(255, 255, 255, 0.18)";
/** Bottom-right group: the speed readout's box. */
export const SPEED_BOX_H = 158;
export const SPEED_BOX_W = 300;
/** Bottom-left group (desktop): the map, then the weapon tiles standing on the health bar. */
export const STRIP_LEFT = 304;
export const STRIP_BOTTOM = 46;
export const HEALTH_BAR_W = 314;
export const HEALTH_BAR_H = 12;
