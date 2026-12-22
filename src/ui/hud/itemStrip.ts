// The three weapon tiles of the desktop HUD (roof, front, rear): key, icon, charges and name, with the item's name and a short
// hint over the tile for a moment after a pickup. One canvas-drawn control; what a tile shows comes from slotView.ts.
import type { ItemId } from "../../types";
import { TUNING } from "../../config/tuning";
import { ITEM_KIND, KIND_COLORS } from "./icons/glyphs";
import type { Prompt } from "./itemPrompt";
import { drawPrompt, glyphWidth } from "./promptGlyph";
import { ITEM_HINTS, ITEM_NAMES } from "./slotView";
import {
  INK,
  ORANGE,
  RED,
  SLANT,
  STRIP_BG,
  StrikeCanvas,
  TILE_BG,
  TILE_BG_EMPTY,
  plate,
  platePath,
  slantText,
  textWidth,
} from "./strikeDraw";
import type { Ctx } from "./strikeDraw";

export const TILE_W = 102;
export const TILE_H = 112;
export const TILE_GAP = 4;
/** The strip's own box: the first tile's left edge, and the tiles standing on its bottom edge under the label row. */
export const STRIP_W = 900;
export const STRIP_H = 180;
const TILE_X = 18;
const TILE_Y = STRIP_H - TILE_H;
const NAME_H = 27;
const ICON = 56;
const CAP = 26;
const POP_MS = 260;

export interface TileData {
  icon: HTMLImageElement | null;
  /** "" for an empty mount. */
  name: string;
  empty: boolean;
  /** Top right: shots left, a shield's seconds. */
  count: string;
  /** Fuel left (Boost, Smoke), drawn as a level over the whole tile; its colour. */
  fuel: number | null;
  fuelColor: string;
  /** A thin bar over the name: gatling heat, shield strength. */
  bar: { fraction: number; color: string } | null;
  prompt: Prompt | null;
  /** The key cap in orange (the roof weapon). */
  hot: boolean;
  dim: boolean;
  /** The name strip in red (OVERHEAT). */
  alert: boolean;
}

export const EMPTY_TILE: TileData = {
  icon: null,
  name: "",
  empty: true,
  count: "",
  fuel: null,
  fuelColor: "",
  bar: null,
  prompt: null,
  hot: false,
  dim: false,
  alert: false,
};

/** How often each item was announced since the game was opened: the hint stops once it is known. */
const seen = new Map<ItemId, number>();

/** Whether the pickup label still explains the item (the first `hintTimes` pickups), counting this one. */
export function hintDue(id: ItemId, counts: Map<ItemId, number> = seen): boolean {
  const n = counts.get(id) ?? 0;
  counts.set(id, n + 1);
  return n < TUNING.hud.pickupLabel.hintTimes;
}

interface Label {
  tile: number;
  text: string;
  hint: string;
  color: string;
  outline: boolean;
  until: number;
}

export class ItemStrip extends StrikeCanvas {
  private readonly tiles: TileData[] = [EMPTY_TILE, EMPTY_TILE, EMPTY_TILE];
  private readonly popUntil = [0, 0, 0];
  private label: Label | null = null;
  /** "AIM BACK" while Look back is held ("" = not held). */
  private aim = "";
  private now = 0;

  constructor() {
    super("itemStrip", STRIP_W, STRIP_H, (c) => this.draw(c));
  }

  setTile(k: number, t: TileData): void {
    this.tiles[k] = t;
    this.repaint();
  }

  /** The item of tile `k` was just picked up: pop, name plate and (the first times) its hint. */
  announce(k: number, id: ItemId, now: number): void {
    this.popUntil[k] = now + POP_MS;
    this.label = {
      tile: k,
      text: ITEM_NAMES[id],
      hint: hintDue(id) ? ITEM_HINTS[id] : "",
      color: KIND_COLORS[ITEM_KIND[id]].main,
      outline: true,
      until: now + TUNING.hud.pickupLabel.seconds * 1000,
    };
    this.repaint();
  }

  /** A press that did nothing ("NO TARGET"): a red plate over the roof tile. */
  refuse(text: string, now: number): void {
    this.label = { tile: 0, text, hint: "", color: RED, outline: false, until: now + 1100 };
    this.repaint();
  }

  setAim(text: string): void {
    if (text === this.aim) return;
    this.aim = text;
    this.repaint();
  }

  clearLabel(): void {
    this.label = null;
    this.popUntil.fill(0);
    this.repaint();
  }

  /** Advances the pop and the label; repaints only while something moves. */
  tick(now: number): void {
    this.now = now;
    for (let k = 0; k < 3; k++) {
      if (this.popUntil[k] === 0) continue;
      if (now >= this.popUntil[k]!) this.popUntil[k] = 0;
      this.repaint();
    }
    const l = this.label;
    if (!l) return;
    if (now >= l.until) {
      this.label = null;
      this.repaint();
    } else if (l.until - now < TUNING.hud.pickupLabel.fadeS * 1000) this.repaint();
  }

  /** Tiles `from`..`to` inside this control (HUD units), for the tutorial's spotlight. */
  static tileBox(from: number, to: number): { x: number; y: number; w: number; h: number } {
    const lean = (TILE_H / 2) * SLANT;
    return {
      x: TILE_X + from * (TILE_W + TILE_GAP) - lean,
      y: TILE_Y,
      w: (to - from + 1) * (TILE_W + TILE_GAP) - TILE_GAP + 2 * lean,
      h: TILE_H,
    };
  }

  private draw(c: Ctx): void {
    for (let k = 0; k < 3; k++) this.drawTile(c, k);
    this.drawLabel(c);
  }

  private drawTile(c: Ctx, k: number): void {
    const t = this.tiles[k]!;
    const x = TILE_X + k * (TILE_W + TILE_GAP);
    const y = TILE_Y;
    const cy = y + TILE_H / 2;
    /** The lean's shift at height `at`. */
    const lean = (at: number): number => (cy - at) * SLANT;
    const base = c.globalAlpha;
    c.save();
    const pop = this.popUntil[k]! > 0 ? Math.max(0, (this.popUntil[k]! - this.now) / POP_MS) : 0;
    if (pop > 0) {
      const s = 1 + 0.12 * Math.sin(pop * Math.PI);
      c.translate(x + TILE_W / 2, cy);
      c.scale(s, s);
      c.translate(-x - TILE_W / 2, -cy);
    }
    plate(c, x, y, TILE_W, TILE_H, t.empty ? TILE_BG_EMPTY : TILE_BG);
    c.save();
    platePath(c, x, y, TILE_W, TILE_H);
    c.clip();
    if (t.fuel !== null) {
      c.fillStyle = t.fuelColor;
      const fh = TILE_H * t.fuel;
      c.fillRect(x - 20, y + TILE_H - fh, TILE_W + 40, fh);
    }
    if (t.dim) c.globalAlpha = base * 0.45;
    if (t.icon) {
      if (t.empty) c.globalAlpha = base * 0.6;
      const iy = y + (t.empty ? 34 : 25);
      c.drawImage(t.icon, x + (TILE_W - ICON) / 2 + 3, iy, ICON, ICON);
      c.globalAlpha = t.dim ? base * 0.45 : base;
    }
    if (t.name !== "") {
      const ny = y + TILE_H - NAME_H;
      c.fillStyle = t.alert ? RED : STRIP_BG;
      c.fillRect(x - 20, ny, TILE_W + 40, NAME_H);
      const mid = ny + NAME_H / 2;
      slantText(c, t.name, x + TILE_W / 2 + lean(mid), mid, 21, t.alert ? INK : "#ffffff", {
        align: "center",
        maxW: TILE_W - 10,
      });
      if (t.bar) {
        c.fillStyle = "rgba(255,255,255,0.2)";
        c.fillRect(x - 20, ny - 5, TILE_W + 40, 5);
        c.fillStyle = t.bar.color;
        c.fillRect(x - 20, ny - 5, 20 + lean(ny) + TILE_W * t.bar.fraction, 5);
      }
    }
    c.restore();

    if (t.prompt) {
      c.globalAlpha = base * (t.dim || t.prompt.dim ? 0.45 : 1);
      this.drawKey(c, t.prompt, x + lean(y + CAP / 2), y, t.hot);
      c.globalAlpha = base;
    }
    if (t.count !== "")
      slantText(c, t.count, x + TILE_W - 8 + lean(y + 14), y + 14, 22, "#ffffff", { align: "right", shadow: true });
    if (this.label?.outline && this.label.tile === k) {
      c.globalAlpha = base * this.labelAlpha();
      platePath(c, x + 1.5, y + 1.5, TILE_W - 3, TILE_H - 3);
      c.strokeStyle = this.label.color;
      c.lineWidth = 3;
      c.stroke();
    }
    if (pop > 0) {
      c.globalAlpha = base * 0.5 * pop;
      plate(c, x, y, TILE_W, TILE_H, "#ffffff");
    }
    c.restore();
  }

  /** The key cap in the tile's top left corner: a slanted square for a key, the pad's own glyph for a pad. */
  private drawKey(c: Ctx, p: Prompt, x: number, y: number, hot: boolean): void {
    if (p.kind === "passive") return;
    if (p.kind === "key") {
      const w = Math.min(64, Math.max(CAP, textWidth(c, p.label, 22) + 12));
      plate(c, x, y, w, CAP, hot ? ORANGE : "#ffffff");
      slantText(c, p.label, x + w / 2, y + CAP / 2, 22, INK, { align: "center", maxW: w - 8 });
      return;
    }
    const s = Math.min(1, 60 / glyphWidth(p, CAP));
    c.save();
    c.translate(x + 2, y + 3);
    c.scale(s, s);
    drawPrompt(c, { ...p, hold: false }, CAP);
    c.restore();
  }

  private labelAlpha(): number {
    const l = this.label;
    return l ? Math.max(0, Math.min(1, (l.until - this.now) / (TUNING.hud.pickupLabel.fadeS * 1000))) : 0;
  }

  /** The plate over a tile: a refused press or a pickup, else AIM BACK while Look back is held. */
  private drawLabel(c: Ctx): void {
    const l: Label | null =
      this.label ??
      (this.aim === "" ? null : { tile: 0, text: this.aim, hint: "", color: ORANGE, outline: false, until: 0 });
    if (!l) return;
    c.save();
    if (this.label) c.globalAlpha *= this.labelAlpha();
    const h = 42;
    const y = TILE_Y - 10 - h;
    const x = TILE_X + 22 + l.tile * (TILE_W + TILE_GAP);
    const w = textWidth(c, l.text, 34) + 32;
    plate(c, x, y, w, h, l.color);
    slantText(c, l.text, x + w / 2, y + h / 2, 34, INK, { align: "center" });
    slantText(c, l.hint, x + w + 14, y + h / 2, 25, "#ffffff", { shadow: true });
    c.restore();
  }
}
