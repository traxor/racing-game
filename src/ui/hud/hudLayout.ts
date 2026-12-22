// Touch layout of the HUD (pure data, HUD units = 1080p pixels; a landscape phone is about 2340 x 1080 units).
// Zones the layout keeps free of anything informational: the bottom-left 45% x bottom 55% (stick + drift + items) and the
// bottom-right 35% x bottom 70% (item buttons). The lower centre is the one calm place, so speed / gear live there.
import { TUNING } from "../../config/tuning";
import { cornerButtonBoxes, stickCentre } from "../../input/touchLayout";
import type { TouchLayoutOptions, Viewport } from "../../input/touchLayout";
import { HUD_IDEAL_HEIGHT } from "./safeArea";
import type { SafeArea } from "./safeArea";
import { HUD_MARGIN, SPEED_BOX_H, SPEED_BOX_W } from "./hudStyle";

export type HAlign = "left" | "center" | "right";
export type VAlign = "top" | "center" | "bottom";

/** Where one control sits and how it is scaled (the part of its state a layout changes). */
export interface Pose {
  h: HAlign;
  v: VAlign;
  left: number;
  top: number;
  scale: number;
  /** transform centre (0..1) the scale is about */
  cx: number;
  cy: number;
  /** only the controls that resize (the health bar) */
  width?: number;
}

export type PoseKey = "speed" | "health" | "healthText" | "shield" | "damage" | "repair" | "minimap" | "topRight";

export const TOUCH = {
  /** The pause button sits at ~16 css px + safe area with a ~44 css px diameter (about 44..163 HUD units at 390 px tall). */
  minimapLeft: 176,
  minimapTop: 28,
  minimapScale: 0.72,
  /** The rotating radar: 336 HUD units across (the Minimap control is 280 units). */
  radarScale: 1.2,
  speedScale: 0.9,
  /** Health bar width in the top bar. */
  healthWidth: 280,
  /** The wrench and the health left of the bar: the room they take. */
  healthTextWidth: 110,
  damageScale: 1.4,
  topRightScale: 1.2,
  /** the top-right lap / position block (desktop right margin, width) */
  topRightMargin: HUD_MARGIN,
  topRightWidth: 360,
  /** gap between the health bar and the lap / position block */
  barGap: 30,
};

/** Desktop numbers the touch poses derive from. */
export interface DesktopRefs {
  topRightTop: number;
}

/** Half the race clock's width, with some air. */
const CLOCK_HALF_W = 120;

/** Touch: how far the race clock moves down: nothing on a wide screen, under the health row on a narrow one (4:3 tablets),
 *  where the two would overlap. `widthPx` x `heightPx` is the viewport. */
export function touchClockDrop(widthPx: number, heightPx: number, safe: SafeArea): number {
  if (!(heightPx > 0)) return 0;
  const w = (widthPx / heightPx) * 1080;
  const T = TOUCH;
  const healthW =
    T.topRightMargin + T.topRightWidth * T.topRightScale + T.barGap + T.healthWidth + T.healthTextWidth + 8;
  return w / 2 + CLOCK_HALF_W > w - healthW - safe.right ? 60 : 0;
}

/** The pose of each moved control in the touch layout, for the given safe area. */
export function touchPoses(safe: SafeArea, d: DesktopRefs, radar = true): Record<PoseKey, Pose> {
  const T = TOUCH;
  // right edge of the health bar, measured from the right screen edge
  const rb = T.topRightMargin + T.topRightWidth * T.topRightScale + T.barGap + safe.right;
  const speedH = SPEED_BOX_H;
  return {
    // lower centre, a little right of centre so it clears the stick zone (x < 45%)
    speed: {
      h: "center",
      v: "bottom",
      left: 90,
      top: -(40 + safe.bottom - ((1 - T.speedScale) * speedH) / 2),
      scale: T.speedScale,
      cx: 0.5,
      cy: 0.5,
    },
    health: { h: "right", v: "top", left: -rb, top: 40 + safe.top, scale: 1, cx: 0.5, cy: 0.5, width: T.healthWidth },
    healthText: {
      h: "right",
      v: "top",
      left: -(rb + T.healthWidth + 8),
      top: 26 + safe.top,
      scale: 1,
      cx: 0.5,
      cy: 0.5,
      width: T.healthTextWidth,
    },
    // left of the health number, same row
    shield: {
      h: "right",
      v: "top",
      left: -(rb + T.healthWidth + 8 + T.healthTextWidth + 16),
      top: 26 + safe.top,
      scale: 1,
      cx: 0.5,
      cy: 0.5,
    },
    damage: { h: "right", v: "top", left: -rb, top: 64 + safe.top, scale: T.damageScale, cx: 1, cy: 0 },
    repair: { h: "right", v: "top", left: -(rb + 62), top: 90 + safe.top, scale: 1, cx: 0.5, cy: 0.5 },
    minimap: {
      h: "left",
      v: "top",
      left: T.minimapLeft + safe.left,
      top: T.minimapTop + safe.top,
      scale: radar ? T.radarScale : T.minimapScale,
      cx: 0,
      cy: 0,
    },
    topRight: {
      h: "right",
      v: "top",
      left: -(T.topRightMargin + safe.right),
      top: d.topRightTop + safe.top,
      scale: T.topRightScale,
      cx: 1,
      cy: 0,
    },
  };
}

/** The speed readout between the thumbs: its smallest scale and the air it keeps from a control once it has moved. */
export const SPEED_FIT = { minScale: 0.6, clearancePx: 4 };

/**
 * The touch speed readout clear of the controls on the bottom row. `base` (touchPoses' speed: just right of the centre)
 * stays as it is while it touches neither a button nor the stick's rim; else it moves into the free gap between the two,
 * as near its usual place as it can, and shrinks (down to SPEED_FIT.minScale) only if the gap is still too narrow.
 * `view` is the canvas in css px, `safe` the insets in HUD units (as for touchPoses).
 */
export function fitSpeedPose(base: Pose, view: Viewport, safe: SafeArea, touch: TouchLayoutOptions): Pose {
  if (!(view.width > 0) || !(view.height > 0)) return base;
  const k = view.height / HUD_IDEAL_HEIGHT; // css px per HUD unit
  const css = { left: safe.left * k, right: safe.right * k, bottom: safe.bottom * k };
  // the readout stands on this line at every scale (see touchPoses: `top` cancels the scale about the centre)
  const bottom = view.height - (HUD_MARGIN + safe.bottom) * k;
  const top = bottom - SPEED_BOX_H * base.scale * k;

  // the free span of the readout's row: from the stick's rim to the innermost button that reaches into the row
  let lo = css.left;
  let hi = view.width - css.right;
  for (const b of cornerButtonBoxes(view, css, touch)) {
    if (b.bottom <= top || b.top >= bottom) continue;
    if (touch.leftHanded) lo = Math.max(lo, b.right);
    else hi = Math.min(hi, b.left);
  }
  const stick = stickCentre(view, touch.leftHanded);
  const r = TUNING.input.touch.stickRadius;
  const dy = Math.max(0, top - stick.y, stick.y - bottom);
  if (dy < r) {
    const half = Math.sqrt(r * r - dy * dy);
    if (touch.leftHanded) hi = Math.min(hi, stick.x - half);
    else lo = Math.max(lo, stick.x + half);
  }

  const centre = view.width / 2 + base.left * k;
  const usual = SPEED_BOX_W * base.scale * k;
  if (centre - usual / 2 >= lo && centre + usual / 2 <= hi) return base;

  const pad = SPEED_FIT.clearancePx;
  const room = hi - lo - 2 * pad;
  const scale = Math.min(base.scale, Math.max(SPEED_FIT.minScale, room / (SPEED_BOX_W * k)));
  const w = SPEED_BOX_W * scale * k;
  const at = w < room ? Math.min(Math.max(centre, lo + pad + w / 2), hi - pad - w / 2) : (lo + hi) / 2;
  return {
    ...base,
    left: (at - view.width / 2) / k,
    top: base.top + ((base.scale - scale) * SPEED_BOX_H) / 2,
    scale,
  };
}

/** The "5.8 KM LEFT" label of the course progress (one-lap grand maps), as wide as the minimap and at its scale: right above
 *  it when the minimap sits at the bottom (desktop), right under it when it sits at the top (touch: the radar's top is the
 *  screen's). */
export function courseLabelPose(minimap: Pose, minimapSize: number, gap: number): Pose {
  const below = minimap.v === "top";
  const span = (minimapSize + gap) * minimap.scale;
  return {
    h: minimap.h,
    v: minimap.v,
    left: minimap.left,
    top: below ? minimap.top + span : minimap.top - span,
    scale: minimap.scale,
    cx: 0,
    cy: below ? 0 : 1,
  };
}
