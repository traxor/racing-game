// The fixed readouts of the Strike HUD: position board, race clock, speed, health bar and health number. Each is one
// canvas-drawn control that repaints only when what it shows changes.
import { SPEED_BOX_H, SPEED_BOX_W } from "./hudStyle";
import {
  BAR_BG,
  INK,
  ORANGE,
  RED,
  StrikeCanvas,
  healthColor,
  plate,
  slantText,
  softShadow,
  textWidth,
} from "./strikeDraw";
import type { Ctx } from "./strikeDraw";

export const BOARD_W = 360;
export const BOARD_H = 200;
/** Position plate, and the room its lean takes on each side. */
const PLATE_W = 118;
const PLATE_H = 82;
export const BOARD_PAD = 9;

export interface BoardData {
  /** "3" and "RD". */
  rank: string;
  suffix: string;
  /** "LAP 2/3", "9.4 KM LEFT", "LIVES ●●○". */
  top: string;
  /** "OF 8", "5 ALIVE". */
  line: string;
  urgent: boolean;
  /** Grand maps: sector time and gaps, newline separated. */
  extra: string;
}

/** The orange position plate with the lap (or km left) and the field size beside it. */
export class PositionBoard extends StrikeCanvas {
  private key = "";
  private data: BoardData = { rank: "", suffix: "", top: "", line: "", urgent: false, extra: "" };
  private right = false;

  constructor() {
    super("positionBoard", BOARD_W, BOARD_H, (c) => this.draw(c));
  }

  /** Right: the plate at the right edge and the text to its left (the touch layout's top right corner). */
  setSide(right: boolean): void {
    if (right === this.right) return;
    this.right = right;
    this.repaint();
  }

  set(d: BoardData): void {
    const key = `${d.rank}|${d.suffix}|${d.top}|${d.line}|${d.urgent ? 1 : 0}|${d.extra}`;
    if (key === this.key) return;
    this.key = key;
    this.data = d;
    this.repaint();
  }

  private draw(c: Ctx): void {
    const d = this.data;
    const px = this.right ? BOARD_W - BOARD_PAD - PLATE_W : BOARD_PAD;
    plate(c, px, 0, PLATE_W, PLATE_H, ORANGE);
    const w1 = textWidth(c, d.rank, 90);
    const w2 = textWidth(c, d.suffix, 32);
    const x0 = px + (PLATE_W - w1 - w2) / 2;
    slantText(c, d.rank, x0, PLATE_H / 2 + 1, 90, INK);
    slantText(c, d.suffix, x0 + w1 + 6, 22, 32, INK);
    const tx = this.right ? px - 20 : px + PLATE_W + 18;
    const align = this.right ? "right" : "left";
    const maxW = BOARD_W - PLATE_W - 2 * BOARD_PAD - 22;
    slantText(c, d.top, tx + 4, 23, 34, "#ffffff", { align, shadow: true, maxW });
    slantText(c, d.line, tx - 4, 60, 28, d.urgent ? ORANGE : "#ffffff", { align, shadow: true, maxW });
    if (d.extra === "") return;
    const ex = this.right ? BOARD_W - BOARD_PAD - 8 : BOARD_PAD;
    d.extra
      .split("\n")
      .forEach((l, i) => slantText(c, l, ex, 106 + i * 28, 23, "#ffffff", { align, shadow: true, maxW: BOARD_W - 24 }));
  }
}

const CLOCK_SIZE = 46;

/** The race time, "1:24.36": every digit in a cell of the same width, so nothing moves while it runs. */
export class RaceClockText extends StrikeCanvas {
  private txt = "";

  constructor() {
    super("raceClock", 280, 60, (c, w, h) => this.draw(c, w, h));
  }

  /** `time` is "m:ss.mmm" (timeFormat.ts); hundredths are shown. */
  set(time: string): void {
    const t = time.slice(0, -1);
    if (t === this.txt) return;
    this.txt = t;
    this.repaint();
  }

  private draw(c: Ctx, w: number, h: number): void {
    let dw = 0;
    for (let d = 0; d < 10; d++) dw = Math.max(dw, textWidth(c, String(d), CLOCK_SIZE));
    const sep = textWidth(c, ":", CLOCK_SIZE) + 1;
    const cell = (ch: string): number => (ch === ":" || ch === "." ? sep : dw);
    let total = 0;
    for (const ch of this.txt) total += cell(ch);
    let x = (w - total) / 2;
    for (const ch of this.txt) {
      const cw = cell(ch);
      slantText(c, ch, x + cw / 2, h / 2, CLOCK_SIZE, "#ffffff", { align: "center", shadow: true });
      x += cw;
    }
  }
}

/** Rev bars over the speed: how many, and from which one on they are orange. */
export const REV_BARS = 16;
const REV_HOT = 9;

/** How many of the rev bars are lit at `rev` (0..1 of the limiter). */
export function revBars(rev: number): number {
  return Number.isFinite(rev) ? Math.round(Math.max(0, Math.min(1, rev)) * REV_BARS) : 0;
}

/** Speed with the gear plate, the unit and the rev bars. */
export class SpeedReadout extends StrikeCanvas {
  private key = "";
  private speed = "0";
  private gear = "N";
  private hot = false;
  private boost = false;
  private bars = 0;

  constructor() {
    super("speedReadout", SPEED_BOX_W, SPEED_BOX_H, (c, w, h) => this.draw(c, w, h));
  }

  /** `hot`: a shift just happened (the gear plate flashes white). */
  set(speed: string, gear: string, hot: boolean, boost: boolean, bars: number): void {
    const key = `${speed}|${gear}|${hot ? 1 : 0}|${boost ? 1 : 0}|${bars}`;
    if (key === this.key) return;
    this.key = key;
    this.speed = speed;
    this.gear = gear;
    this.hot = hot;
    this.boost = boost;
    this.bars = bars;
    this.repaint();
  }

  private draw(c: Ctx, w: number, h: number): void {
    // rev bars: right-aligned, growing to the right
    for (let i = 0; i < REV_BARS; i++) {
      const bh = 8 + i * 1.5;
      const fill = i < this.bars ? (i >= REV_HOT ? ORANGE : "#ffffff") : "rgba(13,15,19,0.55)";
      plate(c, w - 6 - (REV_BARS - i) * 17 + 5, 32 - bh, 12, bh, fill);
    }
    const col = w - 58;
    slantText(c, "KM/H", w - 30, h - 11, 24, "#ffffff", { align: "center", shadow: true, maxW: 56 });
    plate(c, w - 53, h - 80, 46, 52, this.hot ? "#ffffff" : ORANGE);
    slantText(c, this.gear, w - 30, h - 54, 46, INK, { align: "center" });
    slantText(c, this.speed, col - 8, h - 53, 144, this.boost ? ORANGE : "#ffffff", { align: "right", shadow: true });
  }
}

/** The slanted health bar (its width follows the layout). */
export class HealthBar extends StrikeCanvas {
  private frac = -1;

  constructor(w: number, h: number) {
    super("healthBar", w, h, (c, cw, ch) => {
      const d = (ch / 2) * 0.25;
      plate(c, d, 0, cw - 2 * d, ch, BAR_BG);
      if (this.frac > 0) plate(c, d, 0, (cw - 2 * d) * this.frac, ch, healthColor(this.frac));
    });
  }

  set(frac: number): void {
    const f = Math.round(frac * 200) / 200;
    if (f === this.frac) return;
    this.frac = f;
    this.repaint();
  }
}

export const HEALTH_NUM_W = 150;
export const HEALTH_NUM_H = 84;
/** The wrench: health, never "HP" (it could be read as horsepower). 24 x 24 box. */
const WRENCH =
  "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z";

/** A wrench and the health left; at a quarter or less a red REPAIR tag. */
export class HealthNumber extends StrikeCanvas {
  private key = "";
  private value = 100;
  private frac = 1;
  private flash = false;
  private tag = false;
  private atTop = false;
  private wrench: Path2D | null = null;

  constructor() {
    super("healthNumber", HEALTH_NUM_W, HEALTH_NUM_H, (c, _w, h) => this.draw(c, h));
  }

  /** `atTop`: the number in the first row and the tag under it (touch: the block hangs from the top edge). */
  setAtTop(on: boolean): void {
    if (on === this.atTop) return;
    this.atTop = on;
    this.repaint();
  }

  set(value: number, frac: number, flash: boolean, tag: boolean): void {
    const key = `${value}|${healthColor(frac)}|${flash ? 1 : 0}|${tag ? 1 : 0}`;
    if (key === this.key) return;
    this.key = key;
    this.value = value;
    this.frac = frac;
    this.flash = flash;
    this.tag = tag;
    this.repaint();
  }

  private draw(c: Ctx, h: number): void {
    const cy = this.atTop ? 18 : h - 16;
    c.save();
    softShadow(c);
    c.translate(2, cy - 13);
    c.scale(26 / 24, 26 / 24);
    c.fillStyle = healthColor(this.frac);
    c.fill((this.wrench ??= new Path2D(WRENCH)));
    c.restore();
    slantText(c, String(this.value), 38, cy, 40, this.flash ? RED : "#ffffff", { shadow: true });
    if (!this.tag) return;
    const ty = this.atTop ? 42 : 4;
    plate(c, 6, ty, 92, 30, RED);
    slantText(c, "REPAIR", 52, ty + 15, 24, INK, { align: "center", maxW: 82 });
  }
}
