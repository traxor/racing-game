// The "Strike" look of the in-race HUD: slanted plates, heavy slanted lettering and a soft dark shadow instead of panels.
// Canvas helpers in HUD units (1080p pixels), shared by the controls of strikePanels.ts and itemStrip.ts.
import { Control } from "@babylonjs/gui/2D/controls/control";
import { HUD_FONT } from "./hudFont";

export type Ctx = CanvasRenderingContext2D;

/** Everything leans 12 degrees: the horizontal shift per unit of height. */
export const SLANT = Math.tan((12 * Math.PI) / 180);
export const INK = "#0d0f13";
export const ORANGE = "#ff5a2b";
export const GREEN = "#5be28b";
export const AMBER = "#ffb224";
export const RED = "#ff4d4d";
/** See-through dark plates: tiles, the name strip, empty bar tracks. */
export const TILE_BG = "rgba(13,15,19,0.62)";
export const TILE_BG_EMPTY = "rgba(13,15,19,0.38)";
export const STRIP_BG = "rgba(13,15,19,0.72)";
export const BAR_BG = "rgba(13,15,19,0.7)";

/** Green above half, amber above a quarter, red below. */
export function healthColor(frac: number): string {
  return frac > 0.5 ? GREEN : frac > 0.25 ? AMBER : RED;
}

/** Half the height of a capital letter, as a share of the font size: centres text on a line. */
const HALF_CAP = 0.35;

export const strikeFont = (size: number): string => `800 ${size}px ${HUD_FONT}`;

export function textWidth(c: Ctx, txt: string, size: number): number {
  c.font = strikeFont(size);
  return c.measureText(txt).width;
}

/** The soft dark shadow that keeps white marks readable on sky and snow. */
export function softShadow(c: Ctx): void {
  c.shadowColor = "rgba(0,0,0,0.85)";
  c.shadowBlur = 6;
  c.shadowOffsetX = 0;
  c.shadowOffsetY = 1;
}

/** Slanted text centred on the line `cy`; `maxW` shrinks it to fit. */
export function slantText(
  c: Ctx,
  txt: string,
  x: number,
  cy: number,
  size: number,
  color: string,
  o: { align?: CanvasTextAlign; shadow?: boolean; maxW?: number } = {},
): void {
  if (txt === "") return;
  let s = size;
  if (o.maxW !== undefined) {
    const w = textWidth(c, txt, size);
    if (w > o.maxW) s = (size * o.maxW) / w;
  }
  c.save();
  c.translate(x, cy);
  c.transform(1, 0, -SLANT, 1, 0, 0);
  c.font = strikeFont(s);
  c.textAlign = o.align ?? "left";
  c.textBaseline = "alphabetic";
  c.fillStyle = color;
  if (o.shadow) {
    softShadow(c);
    c.fillText(txt, 0, s * HALF_CAP); // twice: one blurred shadow alone is too faint on snow
  }
  c.fillText(txt, 0, s * HALF_CAP);
  c.restore();
}

/** A slanted plate: the box (x, y, w, h) leaning about its middle. */
export function platePath(c: Ctx, x: number, y: number, w: number, h: number): void {
  const d = (h / 2) * SLANT;
  c.beginPath();
  c.moveTo(x + d, y);
  c.lineTo(x + w + d, y);
  c.lineTo(x + w - d, y + h);
  c.lineTo(x - d, y + h);
  c.closePath();
}

export function plate(c: Ctx, x: number, y: number, w: number, h: number, fill: string): void {
  platePath(c, x, y, w, h);
  c.fillStyle = fill;
  c.fill();
}

/** A canvas-drawn HUD control: `paint` draws in HUD units from the control's top left and runs only after `repaint()`. */
export class StrikeCanvas extends Control {
  constructor(
    name: string,
    w: number,
    private readonly h: number,
    private readonly paint: (c: Ctx, w: number, h: number) => void,
  ) {
    super(name);
    this.width = `${w}px`;
    this.height = `${h}px`;
    this.isHitTestVisible = false;
  }

  protected override _getTypeName(): string {
    return "StrikeCanvas";
  }

  repaint(): void {
    this._markAsDirty();
  }

  override _draw(ctx: unknown): void {
    const c = ctx as Ctx;
    const m = this._currentMeasure;
    const s = m.height / this.h;
    if (!(s > 0)) return;
    c.save();
    c.translate(m.left, m.top);
    c.scale(s, s);
    this.paint(c, m.width / s, this.h);
    c.restore();
  }
}
